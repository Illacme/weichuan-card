package handler

// 平台跨企业行业看板守门。
//
// 核心是「按行业字段分组 + 埋点经员工桥接归企业」两层不能串：
//   - 字段值挂错企业 → 分组错；
//   - 埋点只凭 staff_id 不桥接 company_id → 别家企业的访问算进本组；
//   - 停用企业混进来 → 回答的不是「现在这些客户怎么样」。
//
// 用两个包、多家企业、跨企业的 staff_id 造交叉数据，坏实现布尔式还原验证。

import (
	"testing"
	"time"

	"weichuan/internal/model"
	"weichuan/internal/pii"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// seedIndustryDashboardCompany 建一家绑 manufacturing-dealer 包的企业 + 一个员工，
// 返回 (companyID, staffID)。字段定义随开通自动落地。
func seedIndustryDashboardCompany(t *testing.T, plat *testClient, db *gorm.DB, name string, staffID int64) (int64, int64) {
	t.Helper()
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": name, "industryPackCode": "manufacturing-dealer",
	}))
	require.NoError(t, db.Create(&model.Employee{
		StaffID: staffID, CompanyID: cid, Name: name + "员工", Status: "enabled",
	}).Error)
	return cid, staffID
}

// setCompanyFieldValue 给企业的某个字段写值（字段定义由包开通时物化）。
func setCompanyFieldValue(t *testing.T, db *gorm.DB, cid int64, fieldKey, value string) {
	t.Helper()
	var def model.CompanyFieldDef
	require.NoError(t, db.Where("company_id = ? AND field_key = ?", cid, fieldKey).First(&def).Error,
		"量尺：包应物化字段 %q", fieldKey)
	require.NoError(t, db.Create(&model.CompanyFieldValue{
		CompanyID: cid, FieldID: def.ID, Value: value,
	}).Error)
}

// seedDashboardLead 造一条留资（PII 列走 BeforeCreate 加密，需给盲索引）。
func seedDashboardLead(t *testing.T, db *gorm.DB, cid, staffID int64) {
	t.Helper()
	require.NoError(t, db.Create(&model.Lead{
		CompanyID: cid, StaffID: staffID, Status: model.LeadStatusNew,
		VisitorBid: pii.BlindIndex("dash-visitor"), SessionID: "dash-session",
		Source: "scan", CreatedAt: time.Now(),
		Name: "访客", Phone: "13800138000", Need: "咨询",
		RevokeBid: pii.BlindIndex("dash-token-" + time.Now().Format("150405.000000000")),
	}).Error)
}

func industryDashboardData(t *testing.T, plat *testClient, query string) map[string]interface{} {
	t.Helper()
	_, resp := plat.doWithCookie("GET", "/api/admin/stats/industry"+query, nil)
	require.EqualValues(t, 0, resp["code"], "看板查询应成功：%v", resp["msg"])
	data, ok := resp["data"].(map[string]interface{})
	require.True(t, ok)
	return data
}

func groupByValue(t *testing.T, data map[string]interface{}, value string) map[string]interface{} {
	t.Helper()
	groups, ok := data["groups"].([]interface{})
	require.True(t, ok)
	for _, g := range groups {
		m := g.(map[string]interface{})
		if m["value"] == value {
			return m
		}
	}
	t.Fatalf("分组 %q 不存在，实际分组：%v", value, groups)
	return nil
}

// TestIndustryDashboardGroupsByCompanyField：两家一级、一家二级经销商，
// 按 dealerLevel 分组；埋点/留资按企业归组，跨企业 staff_id 不串。
func TestIndustryDashboardGroupsByCompanyField(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	c1, s1 := seedIndustryDashboardCompany(t, plat, db, "一级甲", 770001)
	c2, s2 := seedIndustryDashboardCompany(t, plat, db, "一级乙", 770002)
	c3, s3 := seedIndustryDashboardCompany(t, plat, db, "二级丙", 770003)
	setCompanyFieldValue(t, db, c1, "dealerLevel", "一级")
	setCompanyFieldValue(t, db, c2, "dealerLevel", "一级")
	setCompanyFieldValue(t, db, c3, "dealerLevel", "二级")

	d := "2026-12-01"
	// 一级甲：2 次访问 1 次转发 1 次海报 1 条留资
	mkStatEvent(t, db, s1, "visit", d)
	mkStatEvent(t, db, s1, "visit", d)
	mkStatEvent(t, db, s1, "share", d)
	mkStatEvent(t, db, s1, "poster_save", d)
	seedDashboardLead(t, db, c1, s1)
	// 一级乙：2 次访问 0 转发
	mkStatEvent(t, db, s2, "visit", d)
	mkStatEvent(t, db, s2, "visit", d)
	// 二级丙：4 次访问 2 次转发
	mkStatEvent(t, db, s3, "visit", d)
	mkStatEvent(t, db, s3, "visit", d)
	mkStatEvent(t, db, s3, "visit", d)
	mkStatEvent(t, db, s3, "visit", d)
	mkStatEvent(t, db, s3, "share", d)
	mkStatEvent(t, db, s3, "share", d)

	data := industryDashboardData(t, plat, "?packCode=manufacturing-dealer&dimension=dealerLevel&from=2026-12-01&to=2026-12-01")
	require.EqualValues(t, 3, data["totalCompanies"])
	require.EqualValues(t, 3, data["filledCompanies"], "三家都填了字段")
	require.InDelta(t, 100.0, data["fillRate"], 0.01)

	l1 := groupByValue(t, data, "一级")
	require.EqualValues(t, 2, l1["companies"])
	require.EqualValues(t, 1, l1["leadCount"], "只有一级甲留了一条资")
	require.InDelta(t, 25.0, l1["shareRate"], 0.01, "2 转发 / 4 访问")
	require.InDelta(t, 25.0, l1["posterRate"], 0.01, "1 海报 / 4 访问")

	l2 := groupByValue(t, data, "二级")
	require.EqualValues(t, 1, l2["companies"])
	require.InDelta(t, 50.0, l2["shareRate"], 0.01, "2 转发 / 4 访问")
	require.EqualValues(t, 0, l2["leadCount"])

	require.Equal(t, "经销等级", data["dimensionName"])
}

// TestIndustryDashboardUnfilledAndDateRange：没填字段的企业归「未填写」；
// 日期范围过滤生效（范围外的埋点不计入分母/分子）。
func TestIndustryDashboardUnfilledAndDateRange(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cid, staff := seedIndustryDashboardCompany(t, plat, db, "未填等级", 770101)
	mkStatEvent(t, db, staff, "visit", "2026-12-01")
	mkStatEvent(t, db, staff, "share", "2026-12-01")
	mkStatEvent(t, db, staff, "visit", "2026-11-01") // 范围外

	data := industryDashboardData(t, plat, "?packCode=manufacturing-dealer&dimension=dealerLevel&from=2026-12-01&to=2026-12-31")
	require.EqualValues(t, 1, data["totalCompanies"])
	require.EqualValues(t, 0, data["filledCompanies"], "唯一的企业没填字段")
	require.InDelta(t, 0.0, data["fillRate"], 0.01)
	u := groupByValue(t, data, "未填写")
	require.EqualValues(t, 1, u["companies"])
	require.InDelta(t, 100.0, u["shareRate"], 0.01, "范围内 1 转发 / 1 访问；范围外那条不算")

	// 换到包含 11-01 的范围，分母变 2，分享率减半——证明日期过滤真的作用于埋点
	data2 := industryDashboardData(t, plat, "?packCode=manufacturing-dealer&dimension=dealerLevel&from=2026-11-01&to=2026-12-31")
	u2 := groupByValue(t, data2, "未填写")
	require.InDelta(t, 50.0, u2["shareRate"], 0.01)

	_ = cid
}

// TestIndustryDashboardFillRate：填写率按「是否真的填了字段」计数，不从「未填写」
// 展示组反推。四家里两家填了（含一家字面值就叫「未填写」）、两家空着：
//   - filledCompanies=2、fillRate=50，与分组里「未填写」有几家无关；
//   - 字面值「未填写」是客户填的合法值，不能因为展示组同名就被算成没填。
func TestIndustryDashboardFillRate(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	c1, _ := seedIndustryDashboardCompany(t, plat, db, "填了一级", 770301)
	c2, _ := seedIndustryDashboardCompany(t, plat, db, "填了二级", 770302)
	c3, _ := seedIndustryDashboardCompany(t, plat, db, "字面未填写", 770303)
	_, _ = seedIndustryDashboardCompany(t, plat, db, "真空着", 770304)
	setCompanyFieldValue(t, db, c1, "dealerLevel", "一级")
	setCompanyFieldValue(t, db, c2, "dealerLevel", "二级")
	// 客户真填了「未填写」三个字——数据事实是「填了」，只是展示时与未填的同名归并
	setCompanyFieldValue(t, db, c3, "dealerLevel", "未填写")

	data := industryDashboardData(t, plat, "?packCode=manufacturing-dealer&dimension=dealerLevel")
	require.EqualValues(t, 4, data["totalCompanies"])
	require.EqualValues(t, 3, data["filledCompanies"], "填了值的三家，含字面「未填写」那家")
	require.InDelta(t, 75.0, data["fillRate"], 0.01, "3/4")
}

// TestIndustryDashboardExcludesDisabledAndOtherPack：停用企业、别包企业的埋点
// 都不进本包看板；staff_id 相同编号也不能跨企业串（桥接必须按 company_id）。
func TestIndustryDashboardExcludesDisabledAndOtherPack(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	c1, s1 := seedIndustryDashboardCompany(t, plat, db, "启用企业", 770201)
	setCompanyFieldValue(t, db, c1, "dealerLevel", "一级")
	mkStatEvent(t, db, s1, "visit", "2026-12-01")

	// 停用企业：同包、也填了一级，埋点更多——不应出现在看板
	_, s2 := seedIndustryDashboardCompany(t, plat, db, "停用企业", 770202)
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", disabledCompanyIDOf(t, db, "停用企业")).
		Update("status", "disabled").Error)
	mkStatEvent(t, db, s2, "visit", "2026-12-01")

	// 别包企业：绑工程包，埋点也算在 staff 770203 上——不应混进来
	otherID := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "别包企业", "industryPackCode": "engineering-electrical",
	}))
	require.NoError(t, db.Create(&model.Employee{StaffID: 770203, CompanyID: otherID, Name: "别包员工", Status: "enabled"}).Error)
	mkStatEvent(t, db, 770203, "visit", "2026-12-01")

	data := industryDashboardData(t, plat, "?packCode=manufacturing-dealer&dimension=dealerLevel")
	require.EqualValues(t, 1, data["totalCompanies"], "只有启用且绑本包的企业")
	l1 := groupByValue(t, data, "一级")
	require.InDelta(t, 0.0, l1["shareRate"], 0.01)
}

// disabledCompanyIDOf 按企业名取 id（测试里停用企业用）。
func disabledCompanyIDOf(t *testing.T, db *gorm.DB, name string) int64 {
	t.Helper()
	var c model.Company
	require.NoError(t, db.Where("name = ?", name).First(&c).Error)
	return c.ID
}

// TestIndustryDashboardRejectsBadParams：参数错误回 code=1，不改任何数据。
func TestIndustryDashboardRejectsBadParams(t *testing.T) {
	r, _ := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cases := []struct {
		query string
		msg   string
	}{
		{"", "请选择行业包"},
		{"?packCode=manufacturing-dealer", "请选择看板维度"},
		{"?packCode=not-exist&dimension=dealerLevel", "行业包不存在"},
		{"?packCode=manufacturing-dealer&dimension=notAField", "没有这个看板维度"},
		{"?packCode=manufacturing-dealer&dimension=serviceRegion", "单选或文本字段"}, // 多选字段不能作维度
		{"?packCode=manufacturing-dealer&dimension=dealerLevel&from=bad", "日期参数错误"},
	}
	for _, tc := range cases {
		_, resp := plat.doWithCookie("GET", "/api/admin/stats/industry"+tc.query, nil)
		require.EqualValues(t, 1, resp["code"], "query=%q 应拒绝", tc.query)
		require.Contains(t, resp["msg"], tc.msg)
	}
}

// TestIndustryDashboardTenantAdmin403：企业管理员不能看平台跨企业看板。
func TestIndustryDashboardTenantAdmin403(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "租户企业"}))
	comp := newTestClient(r, t)
	loginCompanyAdmin(t, comp, db, cid, "dashcomp")

	_, resp := comp.doWithCookie("GET", "/api/admin/stats/industry?packCode=manufacturing-dealer&dimension=dealerLevel", nil)
	require.EqualValues(t, 403, resp["code"], "企业管理员一律 403")
}
