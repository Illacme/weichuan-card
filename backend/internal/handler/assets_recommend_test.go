package handler

// 「本行业常用图标」推荐端点（GET /api/admin/assets/recommended）。
//
// 这组用例守的是一个很容易「看起来正常」的失败：推荐位**静默为空**。
// 关键词来自企业绑定的行业包，而包是编译内置的、企业可能没开包、包可能已下线、
// 关键词可能在素材库里一条都命中不到（第一版的 posterTags/coverKeywords 就是全军覆没）。
// 这些情况前端只能整条不渲染，界面上看不出任何异常，所以必须在这里钉住每一条分支：
// 该出推荐的时候确实出了、并且出的确实是「本行业」的，而不是把整个图标库倒出来。

import (
	"strings"
	"testing"

	"weichuan/internal/auth"
	"weichuan/internal/industrypack"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// loginCompanyAdmin 给指定企业造一个管理员并登录。
//
// 不用 loginTenantAdmin：那个写死 companyId=1，而这里的用例要拿开通接口返回的
// 真实企业 id（第一条企业未必是 1，也可能被别的用例先占用）。
func loginCompanyAdmin(t *testing.T, c *testClient, db *gorm.DB, cid int64, username string) {
	t.Helper()
	hash, err := auth.HashPassword("tenant-pass-123")
	require.NoError(t, err)
	require.NoError(t, db.Create(&model.Admin{
		CompanyID: cid, Username: username, PasswordHash: hash,
	}).Error)
	_, body := c.do("POST", "/api/admin/login", map[string]interface{}{
		"username": username, "password": "tenant-pass-123",
	}, "")
	require.EqualValues(t, 0, body["code"], "企业管理员登录失败：%v", body["msg"])
}

// requireIconHitsAny 断言每个素材的名称或标签命中至少一个关键词。
//
// 独立算一遍（不复用 assets.matchKeyword）：要抓的正是「过滤条件没生效」，
// 用被测方的匹配函数来验，等于让它自己证明自己。
func requireIconHitsAny(t *testing.T, items []interface{}, keywords []string) {
	t.Helper()
	for _, raw := range items {
		it := raw.(map[string]interface{})
		require.Equal(t, "icon", it["category"], "推荐项必须来自图标分类")
		hay := strings.ToLower(it["name"].(string))
		for _, tg := range it["tags"].([]interface{}) {
			hay += "|" + strings.ToLower(tg.(string))
		}
		hit := false
		for _, kw := range keywords {
			if strings.Contains(hay, strings.ToLower(kw)) {
				hit = true
				break
			}
		}
		require.True(t, hit, "推荐项 %q 与关键词 %v 都无关——关键词过滤没生效", it["name"], keywords)
	}
}

// TestPackIconKeywords 守住「关键词为空不能走到 List」这条线的前半段。
//
// 包里没有关键词的包当前不存在（首发包有），所以最后一种情况只能在函数层验：
// 空串 / 全空白 / 不存在的包 code 都必须回空，调用方据此整条不渲染。
func TestPackIconKeywords(t *testing.T) {
	require.Empty(t, packIconKeywords(""), "没有行业包就没有关键词")
	require.Empty(t, packIconKeywords("no-such-pack"), "包已下线不是故障，但也没有推荐")

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	got := packIconKeywords(packCode)
	require.Equal(t, pack.Assets.IconKeywords, got, "有包时原样给出包里的关键词")
	require.NotEmpty(t, got, "量尺自检：首发包必须有关键词，否则后面的断言恒真")
}

func TestAssetRecommendedForCompanyWithPack(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	require.NotEmpty(t, pack.Assets.IconKeywords, "首发包必须给图标关键词，否则推荐位永远是空的")

	data := openCompany(t, plat, map[string]interface{}{
		"name": "廊坊市推荐位机电有限公司", "industryPackCode": packCode,
	})
	cid := openedCompanyID(t, data)

	// 未登录：鉴权先于业务，不能把别家企业的行业关键词漏出去
	anon := newTestClient(r, t)
	_, body := anon.do("GET", "/api/admin/assets/recommended", nil, "")
	require.EqualValues(t, 401, body["code"])

	tenant := newTestClient(r, t)
	loginCompanyAdmin(t, tenant, db, cid, "rec-admin-a")

	_, body = tenant.doWithCookie("GET", "/api/admin/assets/recommended", nil)
	require.EqualValues(t, 0, body["code"])
	rec := body["data"].(map[string]interface{})
	require.Equal(t, "icon", rec["category"], "当前只有图标有行业关键词")

	kws := rec["keywords"].([]interface{})
	require.Len(t, kws, len(pack.Assets.IconKeywords), "关键词要原样回给前端（便于提示「按 工程/配电 推荐」）")
	for i, kw := range pack.Assets.IconKeywords {
		require.Equal(t, kw, kws[i])
	}

	items := rec["items"].([]interface{})
	require.NotEmpty(t, items, "首发包的关键词在素材库里有真实命中，推荐位不能是空的")
	require.LessOrEqual(t, len(items), RecommendIconLimit, "推荐位一次不超过一屏两排")
	requireIconHitsAny(t, items, pack.Assets.IconKeywords)

	// 量尺自检：图标库总量远大于推荐条数，否则「<= 上限」这条断言恒真
	_, body = tenant.doWithCookie("GET", "/api/admin/assets/library?type=icon&size=60", nil)
	require.EqualValues(t, 0, body["code"])
	iconTotal := int(body["data"].(map[string]interface{})["total"].(float64))
	require.Greater(t, iconTotal, RecommendIconLimit*3, "图标库应远多于推荐位条数，否则上限断言没有意义")
}

func TestAssetRecommendedWithoutPackIsEmpty(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	// 平台超管没有所属企业（companyId=0），也就没有行业包
	_, body := plat.doWithCookie("GET", "/api/admin/assets/recommended", nil)
	require.EqualValues(t, 0, body["code"], "平台超管应正常返回空推荐，而不是报错")
	data := body["data"].(map[string]interface{})
	require.Empty(t, data["keywords"])
	require.Empty(t, data["items"])

	// 开通一家不带包的企业：同样空，但仍是正常态
	opened := openCompany(t, plat, map[string]interface{}{"name": "无包企业"})
	cid := openedCompanyID(t, opened)
	tenant := newTestClient(r, t)
	loginCompanyAdmin(t, tenant, db, cid, "rec-admin-b")

	_, body = tenant.doWithCookie("GET", "/api/admin/assets/recommended", nil)
	require.EqualValues(t, 0, body["code"])
	data = body["data"].(map[string]interface{})
	require.Empty(t, data["items"])
	require.Empty(t, data["keywords"])
}

// TestAssetRecommendedRetiredPackIsEmpty：包从二进制里下线后，老企业仍记着这个 code。
// 这种情况是「本版本不认识这个包」，不是故障：回空推荐，不能 500、也不能把整个图标库倒出来。
func TestAssetRecommendedRetiredPackIsEmpty(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	opened := openCompany(t, plat, map[string]interface{}{"name": "包已下线企业"})
	cid := openedCompanyID(t, opened)
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid).
		Update("industry_pack_code", "engineering-electrical-v0").Error)

	tenant := newTestClient(r, t)
	loginCompanyAdmin(t, tenant, db, cid, "rec-admin-c")

	_, body := tenant.doWithCookie("GET", "/api/admin/assets/recommended", nil)
	require.EqualValues(t, 0, body["code"], "包已下线不是请求错误")
	data := body["data"].(map[string]interface{})
	require.Empty(t, data["items"])
	require.Empty(t, data["keywords"])
}
