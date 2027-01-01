package handler

// 平台门户首页的守门（方向 2 + 3）：
//   - 企业入口列表只放「平台后台勾白名单」的企业，不把正式站那 100 个空占位企业漏出去；
//   - 公开接口只回白名单字段（身份四项 + 0117 门户卡片展示三项），不泄露 login_code / status / 管理员等；
//   - 白名单里填不存在 / 停用的企业，保存时就被拒——否则门户点进去全是空页。
//   - 平台介绍文案通过公开设置下发，运营改文案不用重发小程序。

import (
	"net/http"
	"strconv"
	"testing"

	"weichuan/internal/model"
	"weichuan/internal/setting"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestPortalCompaniesWhitelist(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)

	require.NoError(t, db.Create(&model.Company{ID: 2, Name: "甲公司", ShortName: "甲", Status: "enabled", MPMode: MPModePlatform}).Error)
	require.NoError(t, db.Create(&model.Company{ID: 3, Name: "乙公司", ShortName: "乙", Status: "disabled", MPMode: MPModePlatform}).Error)
	// 门户的 shortName / logo 与 /api/company 同源，取自 company_info 而非 company
	require.NoError(t, db.Create(&model.CompanyInfo{CompanyID: 2, ShortName: "甲", FullName: "甲公司"}).Error)

	// 1) 白名单未配 → 空列表（不是回落缺省租户，更不能列全部企业）
	code, body := c.do("GET", "/api/public/portal-companies", nil, "")
	require.Equal(t, http.StatusOK, code)
	require.EqualValues(t, 0, body["code"])
	require.Empty(t, body["data"], "未配白名单时不应列出任何企业：%v", body)

	// 2) 白名单里混入停用企业 → 保存被拒
	_, body = c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_ids": "2,3"}, admin)
	require.EqualValues(t, 1, body["code"], "停用企业不能进白名单：%v", body)
	require.Contains(t, body["msg"], "停用")

	// 3) 白名单里混入不存在的企业 → 保存被拒
	_, body = c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_ids": "2,999"}, admin)
	require.EqualValues(t, 1, body["code"], "不存在企业不能进白名单：%v", body)

	// 4) 合法白名单：带空格也归一化，只列白名单内且启用的企业
	_, body = c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_ids": " 2 , 2 "}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)

	code, body = c.do("GET", "/api/public/portal-companies", nil, "")
	require.Equal(t, http.StatusOK, code)
	require.EqualValues(t, 0, body["code"])
	list, ok := body["data"].([]interface{})
	require.True(t, ok, "data 应为数组：%v", body)
	require.Len(t, list, 1, "重复 ID 应去重，停用/未入白名单的企业不应出现")
	row := list[0].(map[string]interface{})
	require.EqualValues(t, 2, row["id"])
	require.Equal(t, "甲公司", row["name"])
	require.Equal(t, "甲", row["shortName"])

	// 字段白名单：身份四项 + 0117 门户卡片展示三项，其余一律不许出现
	require.ElementsMatch(t, []string{"id", "name", "shortName", "logo", "industry", "tagline", "address"}, keysOfMap(row))
	for _, k := range []string{"loginCode", "status", "mpMode", "industryPackCode"} {
		_, leaked := row[k]
		require.False(t, leaked, "公开接口泄露了 %s", k)
	}
}

// 只有 company 基础行、没建 company_infos 的企业（正式站易来米/锦耀即是），
// 门户卡片不能因此退化成「全称 + 空 LOGO」。company.short_name 本来就写作
// 「公司信息简称的初始值」，缺扩展行时拿它回退是同一事实的另一个落点，
// 不是另造一套简称。Logo 仍来自 company_infos——缺行时留空，端上文字占位
// 用这个简称显示，因此简称对了 Logo 位也就跟着对了。
// 门户企业范围三档（all / platform / custom）：无论哪一档都只列运营中的企业。
// 这是运营在后台主动选的范围，不能靠「白名单保存时校验过」来兜底——
// 企业后来被停用、或范围从白名单切成 all 后，接口每次都要自己卡 enabled。
func TestPortalCompanyScope(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)

	// 1 号是 loginAdmin 自带的平台企业；正式库 mp_mode 有 DEFAULT 'platform'，
	// 测试夹具显式补成 platform 以对齐线上数据形态。
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", 1).Update("mp_mode", MPModePlatform).Error)
	require.NoError(t, db.Create(&model.Company{ID: 2, Name: "甲公司", ShortName: "甲", Status: "enabled", MPMode: MPModePlatform}).Error)
	require.NoError(t, db.Create(&model.Company{ID: 3, Name: "乙公司", ShortName: "乙", Status: "enabled", MPMode: MPModeIndependent}).Error)
	require.NoError(t, db.Create(&model.Company{ID: 4, Name: "丙公司", ShortName: "丙", Status: "disabled", MPMode: MPModePlatform}).Error)
	// mp_mode 空串既不是 platform 也不是 independent：all 档照列，platform 档不列
	require.NoError(t, db.Create(&model.Company{ID: 5, Name: "丁公司", ShortName: "丁", Status: "enabled", MPMode: ""}).Error)

	idsOf := func() []float64 {
		_, body := c.do("GET", "/api/public/portal-companies", nil, "")
		require.EqualValues(t, 0, body["code"], "%v", body)
		list, ok := body["data"].([]interface{})
		require.True(t, ok, "data 应为数组：%v", body)
		ids := make([]float64, 0, len(list))
		for _, item := range list {
			ids = append(ids, item.(map[string]interface{})["id"].(float64))
		}
		return ids
	}

	// 缺省（未配置）→ custom，且白名单未配 → 空列表，不能偷偷回落 all
	require.Empty(t, idsOf(), "缺省范围必须保持原行为：只列白名单")

	// all：所有运营中的企业，含独立版；停用企业（4）一律不出现。
	// 1 号是 loginAdmin 自带的平台企业，也算在内。
	_, body := c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_scope": "all"}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	require.Equal(t, []float64{1, 2, 3, 5}, idsOf())

	// platform：只列 mp_mode=platform 的运营中企业；独立版（3）、停用（4）、空串（5）都不出现
	_, body = c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_scope": "platform"}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	require.Equal(t, []float64{1, 2}, idsOf())

	// custom：只列白名单，不混入白名单外的企业
	_, body = c.do("PUT", "/api/admin/settings", map[string]string{
		"portal_company_scope": "custom",
		"portal_company_ids":   "2,3",
	}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	require.Equal(t, []float64{2, 3}, idsOf())

	// custom 也不能靠「保存时校验过」兜底：白名单里的企业后来被停用要当场跳过
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", 3).Update("status", "disabled").Error)
	require.Equal(t, []float64{2}, idsOf())

	// 未知值保存时被拒，不能让拼错的 scope 静默变成「列全部」
	_, body = c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_scope": "everything"}, admin)
	require.EqualValues(t, 1, body["code"], "非法范围应被拒：%v", body)
}

func TestPortalCompanyShortNameFallback(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)

	// 企业 7：只有基础行（有 short_name），刻意不建 company_infos
	require.NoError(t, db.Create(&model.Company{ID: 7, Name: "易来米数字科技有限公司", ShortName: "易来米", Status: "enabled", MPMode: MPModePlatform}).Error)
	// 企业 8：有 company_infos 行且简称与基础行不同，应以 company_infos 为准（不覆盖真值）
	require.NoError(t, db.Create(&model.Company{ID: 8, Name: "锦耀科技", ShortName: "锦耀", Status: "enabled", MPMode: MPModePlatform}).Error)
	require.NoError(t, db.Create(&model.CompanyInfo{CompanyID: 8, ShortName: "锦耀科技(资料)", FullName: "锦耀科技"}).Error)

	_, body := c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_ids": "7,8"}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)

	_, body = c.do("GET", "/api/public/portal-companies", nil, "")
	require.EqualValues(t, 0, body["code"])
	list := body["data"].([]interface{})
	require.Len(t, list, 2)
	byID := map[float64]map[string]interface{}{}
	for _, item := range list {
		row := item.(map[string]interface{})
		byID[row["id"].(float64)] = row
	}
	// 缺扩展行：回退到 company.short_name，而不是空串（空串会让端上退回全称）
	require.Equal(t, "易来米", byID[7]["shortName"], "缺 company_infos 时应回退 company.short_name")
	require.Equal(t, "", byID[7]["logo"], "无资料行时 logo 为空，端上以简称文字占位兜底")
	// 有扩展行：以 company_infos 的简称为准，不能被基础行覆盖
	require.Equal(t, "锦耀科技(资料)", byID[8]["shortName"], "有资料行时不得被 company.short_name 覆盖")
}

func TestPortalCompanyIDsValidation(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)

	for _, bad := range []string{"abc", "2,x", "-1", "0", "2,,3", "1.5"} {
		_, body := c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_ids": bad}, admin)
		require.EqualValues(t, 1, body["code"], "非法白名单 %q 应被拒：%v", bad, body)
	}
	// 清空 = 门户不显示企业入口，合法
	require.NoError(t, setting.Upsert("portal_company_ids", ""))
}

func TestPortalIntroPublicSetting(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)

	_, body := c.do("GET", "/api/public/settings", nil, "")
	require.EqualValues(t, 0, body["code"])
	pub := body["data"].(map[string]interface{})
	v, present := pub["portal_intro_desc"]
	require.True(t, present, "门户介绍文案应随公开设置下发：%v", pub)
	require.Equal(t, "", v, "缺省介绍文案为空，端上自有兜底")
}

// 企业多起来时不能让白名单逐 ID db.First + 每家再查 company_infos 退化成 2N+1 次 SQL。
// 这里用 8 家非连续白名单验证「按白名单顺序返回」且「整次请求只发 2 条 SELECT」。
func TestPortalCompaniesBatchQueries(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)

	ids := []int64{12, 7, 25, 3, 18, 9, 31, 14}
	for _, id := range ids {
		require.NoError(t, db.Create(&model.Company{
			ID: id, Name: "企业" + strconv.FormatInt(id, 10), ShortName: "简" + strconv.FormatInt(id, 10),
			Status: "enabled", MPMode: MPModePlatform,
		}).Error)
	}
	// 部分企业有资料行，部分没有，覆盖简称回退与 LOGO 拼装
	for _, id := range []int64{7, 18, 31} {
		require.NoError(t, db.Create(&model.CompanyInfo{
			CompanyID: id, ShortName: "资料" + strconv.FormatInt(id, 10), FullName: "资料全称",
		}).Error)
	}

	_, body := c.do("PUT", "/api/admin/settings", map[string]string{
		"portal_company_scope": "custom",
		"portal_company_ids":   "12,7,25,3,18,9,31,14",
	}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)

	queries := 0
	require.NoError(t, db.Callback().Query().After("gorm:query").Register("count_portal_queries", func(_ *gorm.DB) {
		queries++
	}))

	code, body := c.do("GET", "/api/public/portal-companies", nil, "")
	require.Equal(t, http.StatusOK, code)
	require.EqualValues(t, 0, body["code"])
	list, ok := body["data"].([]interface{})
	require.True(t, ok)
	got := make([]float64, 0, len(list))
	for _, item := range list {
		row := item.(map[string]interface{})
		got = append(got, row["id"].(float64))
		if row["id"].(float64) == 7 || row["id"].(float64) == 18 || row["id"].(float64) == 31 {
			require.Equal(t, "资料"+strconv.Itoa(int(row["id"].(float64))), row["shortName"])
		} else {
			require.Equal(t, "简"+strconv.Itoa(int(row["id"].(float64))), row["shortName"])
		}
	}
	require.Equal(t, []float64{12, 7, 25, 3, 18, 9, 31, 14}, got, "custom 必须保持白名单展示顺序")
	require.Equal(t, 2, queries, "8 家企业只应发 2 条 SELECT（companies + company_infos），不得 N+1")
}

// 门户企业列表可挂 CDN 缓存，改范围 / 白名单 / 企业启用状态后必须自动递增
// public_cache_version，端上下次请求带新 ?cv=N 绕过旧副本（不必等 TTL 到期）。
func TestPortalCacheVersionBumpsOnScopeAndCompanyStatus(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)
	require.NoError(t, setting.Init(db))
	before := setting.GetInt(setting.KeyPublicCacheVersion, 1)
	t.Cleanup(func() { require.NoError(t, setting.Upsert(setting.KeyPublicCacheVersion, "1")) })

	// 无关设置不动版本号
	_, body := c.do("PUT", "/api/admin/settings", map[string]string{"portal_intro_desc": "汇聚好企业，连接新机遇"}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	require.EqualValues(t, before, setting.GetInt(setting.KeyPublicCacheVersion, 1))

	// 改门户范围 → +1
	_, body = c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_scope": "all"}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	require.EqualValues(t, before+1, setting.GetInt(setting.KeyPublicCacheVersion, 1))
	require.EqualValues(t, before+1, body["data"].(map[string]interface{})["cacheVersion"])

	// 改白名单 → +1
	_, body = c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_ids": "1"}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	require.EqualValues(t, before+2, setting.GetInt(setting.KeyPublicCacheVersion, 1))

	// 停用 / 启用企业 → 各 +1（all / platform 两档都按 status=enabled 过滤）
	for _, status := range []string{"disabled", "enabled"} {
		_, body = c.do("POST", "/api/admin/companies/1/status", map[string]string{"status": status}, admin)
		require.EqualValues(t, 0, body["code"], "%v", body)
	}
	require.EqualValues(t, before+4, setting.GetInt(setting.KeyPublicCacheVersion, 1))
}

// q 搜索 + page/size 服务端分页，始终遵循 pagination.go 的统一信封
// { code, data:[...], total, page, size, hasMore }；缺省 page=1 / size=20。
func TestPortalCompaniesSearchAndPagination(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)

	// 1 号是 loginAdmin 自带的平台企业；再建 5 家，含资料行简称覆盖与英文名
	seeded := []struct {
		id        int64
		name      string
		shortName string
		ciShort   string
	}{
		{2, "甲公司", "甲", ""},
		{3, "乙公司", "乙", "乙资料"}, // ci.ShortName 覆盖基础行
		{4, "Alpha 科技", "Alpha", ""},
		{5, "beta 智能", "beta", ""},
		{6, "星辰科技", "星辰", ""},
	}
	for _, s := range seeded {
		require.NoError(t, db.Create(&model.Company{
			ID: s.id, Name: s.name, ShortName: s.shortName, Status: "enabled", MPMode: MPModePlatform,
		}).Error)
		if s.ciShort != "" {
			require.NoError(t, db.Create(&model.CompanyInfo{CompanyID: s.id, ShortName: s.ciShort}).Error)
		}
	}
	_, body := c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_scope": "all"}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)

	get := func(path string) ([]float64, map[string]interface{}) {
		t.Helper()
		code, body := c.do("GET", path, nil, "")
		require.Equal(t, http.StatusOK, code)
		require.EqualValues(t, 0, body["code"], "%v", body)
		list, ok := body["data"].([]interface{})
		require.True(t, ok, "%v", body)
		ids := make([]float64, 0, len(list))
		for _, item := range list {
			ids = append(ids, item.(map[string]interface{})["id"].(float64))
		}
		return ids, body
	}

	// 不传分页参数：按缺省 page=1 / size=20 返回第一页，仍带分页元信息
	ids, body := get("/api/public/portal-companies")
	require.Equal(t, []float64{1, 2, 3, 4, 5, 6}, ids)
	require.EqualValues(t, 6, body["total"])
	require.EqualValues(t, 1, body["page"])
	require.EqualValues(t, 20, body["size"])
	require.EqualValues(t, false, body["hasMore"])

	// 分页：按 id 升序切页，total 始终是全量命中数
	ids, body = get("/api/public/portal-companies?page=2&size=2")
	require.Equal(t, []float64{3, 4}, ids)
	require.EqualValues(t, 6, body["total"])
	require.EqualValues(t, 2, body["page"])
	require.EqualValues(t, 2, body["size"])
	require.EqualValues(t, true, body["hasMore"])

	ids, body = get("/api/public/portal-companies?page=3&size=2")
	require.Equal(t, []float64{5, 6}, ids)
	require.EqualValues(t, false, body["hasMore"])

	ids, body = get("/api/public/portal-companies?page=4&size=2")
	require.Empty(t, ids)
	require.EqualValues(t, 6, body["total"])
	require.EqualValues(t, false, body["hasMore"])

	// size 超上限按 pageParams 截断到 100
	_, body = get("/api/public/portal-companies?page=1&size=500")
	require.EqualValues(t, 100, body["size"])

	// 搜索：匹配简称（含 company_infos 覆盖值）、全称、ID，大小写不敏感
	ids, body = get("/api/public/portal-companies?q=%E4%B9%99") // 乙
	require.Equal(t, []float64{3}, ids, "应命中 ci.ShortName 覆盖值「乙资料」")
	require.EqualValues(t, 1, body["total"])

	ids, _ = get("/api/public/portal-companies?q=ALPHA")
	require.Equal(t, []float64{4}, ids, "英文搜索应大小写不敏感")

	ids, _ = get("/api/public/portal-companies?q=5")
	require.Equal(t, []float64{5}, ids, "数字应命中企业 ID")

	// 搜索 + 分页叠加：total 是搜索命中数，不是全量企业数
	ids, body = get("/api/public/portal-companies?q=%E7%A7%91%E6%8A%80&page=2&size=1") // 科技
	require.Equal(t, []float64{6}, ids)
	require.EqualValues(t, 2, body["total"], "Alpha 科技/星辰科技 共 2 家")
	require.EqualValues(t, false, body["hasMore"])
}

func keysOfMap(m map[string]interface{}) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}
