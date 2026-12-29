package handler

// 「本行业常用」推荐端点（GET /api/admin/assets/recommended），按分类分三组：
// icon（行业词）+ cover / poster（风格场景词，按视觉调性分组打的产品选型词）。
//
// 这组用例守的是一个很容易「看起来正常」的失败：推荐位**静默为空**。
// 关键词来自企业绑定的行业包，而包是编译内置的、企业可能没开包、包可能已下线、
// 关键词可能在素材库里一条都命中不到（第一版的 posterTags/coverKeywords 就是全军覆没）。
// 这些情况前端只能整条不渲染，界面上看不出任何异常，所以必须在这里钉住每一条分支：
// 该出推荐的时候确实出了、并且出的确实是「本行业 / 本分类」的，而不是把整个库倒出来。

import (
	"strings"
	"testing"

	"weichuan/internal/assets"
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

// requireHitsAny 断言每个素材来自指定分类，且名称或标签命中至少一个关键词。
//
// 独立算一遍（不复用 assets.matchKeyword）：要抓的正是「过滤条件没生效」，
// 用被测方的匹配函数来验，等于让它自己证明自己。
func requireHitsAny(t *testing.T, items []interface{}, category string, keywords []string) {
	t.Helper()
	for _, raw := range items {
		it := raw.(map[string]interface{})
		require.Equal(t, category, it["category"], "推荐项必须来自 %s 分类", category)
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

// TestPackAssetKeywords 守住「关键词为空不能走到 List」这条线的前半段。
//
// 空串 / 全空白 / 不存在的包 code 都必须回空，调用方据此整条不渲染。
// 三组关键词按分类分别取，互不串味。
func TestPackAssetKeywords(t *testing.T) {
	for _, field := range []string{"icon", "cover", "poster"} {
		require.Empty(t, packAssetKeywords("", field), "没有行业包就没有关键词")
		require.Empty(t, packAssetKeywords("no-such-pack", field), "包已下线不是故障，但也没有推荐")
	}

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	for _, tc := range []struct {
		field string
		want  []string
	}{
		{"icon", pack.Assets.IconKeywords},
		{"cover", pack.Assets.CoverKeywords},
		{"poster", pack.Assets.PosterKeywords},
	} {
		got := packAssetKeywords(packCode, tc.field)
		require.Equal(t, tc.want, got, "有包时原样给出包里 %s 的关键词", tc.field)
		require.NotEmpty(t, got, "量尺自检：首发包 %s 必须有关键词，否则后面的断言恒真", tc.field)
	}
}

func TestAssetRecommendedForCompanyWithPack(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	require.NotEmpty(t, pack.Assets.IconKeywords, "首发包必须给图标关键词，否则推荐位永远是空的")
	require.NotEmpty(t, pack.Assets.CoverKeywords, "首发包必须给封面关键词")
	require.NotEmpty(t, pack.Assets.PosterKeywords, "首发包必须给海报关键词")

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
	require.NotContains(t, rec, "category", "顶层单组兼容字段已移除")

	// groups 恒三组，按分类逐组校验：关键词原样回、素材命中本分类关键词。
	groupByCat := map[string]map[string]interface{}{}
	for _, raw := range rec["groups"].([]interface{}) {
		g := raw.(map[string]interface{})
		groupByCat[g["category"].(string)] = g
	}
	require.Len(t, groupByCat, 3, "必须回 icon/cover/poster 三组")
	for _, tc := range []struct {
		category string
		want     []string
	}{
		{"icon", pack.Assets.IconKeywords},
		{"cover", pack.Assets.CoverKeywords},
		{"poster", pack.Assets.PosterKeywords},
	} {
		g, ok := groupByCat[tc.category]
		require.True(t, ok, "缺 %s 组", tc.category)
		kws := g["keywords"].([]interface{})
		require.Len(t, kws, len(tc.want), "%s 关键词要原样回给前端", tc.category)
		for i, kw := range tc.want {
			require.Equal(t, kw, kws[i])
		}
		items := g["items"].([]interface{})
		require.NotEmpty(t, items, "%s 的关键词在素材库里有真实命中，推荐位不能是空的", tc.category)
		require.LessOrEqual(t, len(items), RecommendIconLimit, "%s 推荐一次不超过一屏两排", tc.category)
		requireHitsAny(t, items, tc.category, tc.want)
	}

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
	groups := data["groups"].([]interface{})
	require.Len(t, groups, 3, "无包时仍回三组空推荐")
	for _, raw := range groups {
		g := raw.(map[string]interface{})
		require.Empty(t, g["keywords"])
		require.Empty(t, g["items"])
	}

	// 开通一家不带包的企业：同样空，但仍是正常态
	opened := openCompany(t, plat, map[string]interface{}{"name": "无包企业"})
	cid := openedCompanyID(t, opened)
	tenant := newTestClient(r, t)
	loginCompanyAdmin(t, tenant, db, cid, "rec-admin-b")

	_, body = tenant.doWithCookie("GET", "/api/admin/assets/recommended", nil)
	require.EqualValues(t, 0, body["code"])
	data = body["data"].(map[string]interface{})
	groups = data["groups"].([]interface{})
	require.Len(t, groups, 3, "包下线时仍回三组空推荐")
	for _, raw := range groups {
		g := raw.(map[string]interface{})
		require.Empty(t, g["items"])
		require.Empty(t, g["keywords"])
	}
}

// TestAllPacksRecommendDistinctStyles 守住「包配风格词 → 推荐区分度真正拉开」。
//
// 内置包的封面/海报关键词若都退回通用词（商务/服务），推荐出的素材集合会
// 完全一样——界面有图、能点、能采用，没人报错，但行业包在素材推荐上等于没接线。
// 这里断言：每个包的关键词命中面都非空，且任意两个包的「封面+海报」命中集合
// 两两不同（区分度），同时每个包命中的素材确实带自己的关键词（不串味）。
// 注意比较组合集合而不是单比封面：首批包里有封面词相同、区分度落在海报上的组合。
func TestAllPacksRecommendDistinctStyles(t *testing.T) {
	list, err := industrypack.All()
	require.NoError(t, err)
	require.GreaterOrEqual(t, len(list), 8, "量尺自检：应覆盖首批 3 包与扩展 5 包")
	// 命中集合按素材 id 记，同时累计「封面+海报」整体集合。
	comboSets := map[string]map[string]bool{}
	codes := make([]string, 0, len(list))
	for _, p := range list {
		codes = append(codes, p.Code)
		comboSets[p.Code] = map[string]bool{}
		for _, tc := range []struct {
			category string
			keywords []string
		}{
			{"cover", p.Assets.CoverKeywords},
			{"poster", p.Assets.PosterKeywords},
		} {
			require.NotEmpty(t, tc.keywords, "%s 的 %s 关键词不能为空（否则推荐位恒空）", p.Code, tc.category)
			set := map[string]bool{}
			for _, it := range assets.All(tc.category) {
				for _, kw := range tc.keywords {
					if strings.Contains(strings.ToLower(it.Name), strings.ToLower(kw)) {
						set[it.ID] = true
						break
					}
					for _, tag := range it.Tags {
						if strings.Contains(strings.ToLower(tag), strings.ToLower(kw)) {
							set[it.ID] = true
							break
						}
					}
				}
			}
			require.NotEmpty(t, set, "%s 的 %s 关键词 %v 在素材库零命中", p.Code, tc.category, tc.keywords)
			for id := range set {
				comboSets[p.Code][id] = true
			}
		}
	}

	// 量尺自检 + 区分度：任意两包的「封面+海报」命中集合不能相同。
	// 若都退回通用词（商务/服务），各包集合完全相同——这就是要抓的半接线。
	for i := 0; i < len(codes); i++ {
		for j := i + 1; j < len(codes); j++ {
			require.NotEqual(t, comboSets[codes[i]], comboSets[codes[j]],
				"包 %s 与 %s 的推荐素材集合相同（封面+海报）：风格词没有拉开区分度", codes[i], codes[j])
		}
	}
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
	groups := data["groups"].([]interface{})
	require.Len(t, groups, 3, "包下线时仍回三组空推荐")
	for _, raw := range groups {
		g := raw.(map[string]interface{})
		require.Empty(t, g["items"])
		require.Empty(t, g["keywords"])
	}
}
