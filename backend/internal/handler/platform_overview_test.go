package handler

import (
	"testing"
	"time"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 平台超管跨企业运营看板（platform_overview.go）守门：
//  1. 各企业区间访客（dedupe / 只看 visit）、线索 / 成交 / 放弃、比率口径正确；
//  2. 静态档案（员工 / 管理员 / 存储 / 授权剩余天数）与企业管理列表一致；
//  3. 汇总口径（启用停用、活跃企业、到期与 30 天内到期）正确；
//  4. 区间过滤（from/to、缺省=不限）与默认排序（线索降序 → 访客降序 → 编号升序）；
//  5. 权限：未登录 401、企业管理员 403；非法日期 code=1；空库 companies 为 []。

func TestPlatformOverview(t *testing.T) {
	r, db := setupStatEngine(t)
	c := newTestClient(r, t)

	s1 := mkStatEmployee(t, db, 1, "张三", "销售", "13800000011")
	s2 := mkStatEmployee(t, db, 1, "李四", "销售", "13800000012")
	s3 := mkStatEmployee(t, db, 2, "王五", "销售", "13800000013")

	today := time.Now().Format("2006-01-02")
	yesterday := time.Now().AddDate(0, 0, -1).Format("2006-01-02")

	const (
		v1   = "21111111-1111-4111-8111-111111111101"
		v2   = "21111111-1111-4111-8111-111111111102"
		vOld = "21111111-1111-4111-8111-111111111103"
		v3   = "21111111-1111-4111-8111-111111111104"
	)
	// 公司 1 今日：张三看 v1 / v2，李四也看 v2（跨员工去重后 2 位访客）
	mkStatEventWithVisitor(t, db, s1, "visit", today, v1, "scan")
	mkStatEventWithVisitor(t, db, s1, "visit", today, v2, "poster")
	mkStatEventWithVisitor(t, db, s2, "visit", today, v2, "scan")
	// 非 visit 事件不计访客
	mkStatEventWithVisitor(t, db, s1, "save", today, "21111111-1111-4111-8111-111111111199", "scan")
	// 公司 1 昨日：1 位访客
	mkStatEventWithVisitor(t, db, s1, "visit", yesterday, vOld, "scan")
	// 公司 2 今日：1 位访客
	mkStatEventWithVisitor(t, db, s3, "visit", today, v3, "scan")

	now := time.Now()
	// 公司 1 今日线索 3 条：new / won / lost；另昨日 1 条（区间外）
	mkFunnelLead(t, db, 1, s1, "scan", model.LeadStatusNew, v1, now, nil)
	mkFunnelLead(t, db, 1, s1, "scan", model.LeadStatusWon, v2, now, nil)
	mkFunnelLead(t, db, 1, s2, "poster", model.LeadStatusLost, v1, now, nil)
	mkFunnelLead(t, db, 1, s1, "scan", model.LeadStatusNew, vOld, now.AddDate(0, 0, -1), nil)
	// 公司 2 今日线索 1 条：won
	mkFunnelLead(t, db, 2, s3, "scan", model.LeadStatusWon, v3, now, nil)

	// 存储用量与授权：公司 1 10 天后到期（试用），公司 2 已过期 3 天；公司 3 停用且未配置授权
	require.NoError(t, db.Create(&model.StorageUsage{CompanyID: 1, Bytes: 2048, Files: 2}).Error)
	require.NoError(t, db.Create(&model.StorageUsage{CompanyID: 2, Bytes: 1024, Files: 1}).Error)
	exp1 := time.Now().AddDate(0, 0, 10)
	require.NoError(t, db.Create(&model.TenantLicense{
		CompanyID: 1, Edition: "trial", Seats: 5, ExpiresAt: exp1,
	}).Error)
	exp2 := time.Now().AddDate(0, 0, -3)
	require.NoError(t, db.Create(&model.TenantLicense{
		CompanyID: 2, Edition: "platform", Seats: 0, ExpiresAt: exp2,
	}).Error)
	require.NoError(t, db.Create(&model.Company{
		ID: 3, Name: "丙公司", ShortName: "丙", Status: "disabled",
	}).Error)

	// 公司 1 有一个企业管理员（用于 admins 计数与 403 断言）
	leadCompanyAdmin(t, db, 1, "overview-comp1")
	loginAdmin(t, c)

	_, body := c.doWithCookie("GET", "/api/admin/platform/overview?from="+today+"&to="+today, nil)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	data := body["data"].(map[string]interface{})
	require.Equal(t, today, data["from"])
	require.Equal(t, today, data["to"])

	rows := data["companies"].([]interface{})
	require.Len(t, rows, 3)
	// 默认排序：线索降序 → 访客降序 → 编号升序
	order := make([]int64, 0, 3)
	for _, it := range rows {
		order = append(order, int64(it.(map[string]interface{})["companyId"].(float64)))
	}
	require.Equal(t, []int64{1, 2, 3}, order)

	find := func(id int64) map[string]interface{} {
		for _, it := range rows {
			m := it.(map[string]interface{})
			if int64(m["companyId"].(float64)) == id {
				return m
			}
		}
		t.Fatalf("未找到企业 %d", id)
		return nil
	}

	c1 := find(1)
	require.Equal(t, "廊坊市朗汇机电设备有限公司", c1["name"])
	require.Equal(t, "enabled", c1["status"])
	require.Equal(t, MPModePlatform, c1["mpMode"], "空 mp_mode 归一为 platform")
	require.EqualValues(t, 2, c1["employees"])
	require.EqualValues(t, 1, c1["admins"], "公司 1 有一个企业管理员")
	require.EqualValues(t, 2, c1["visitors"], "v1 / v2 两位独立访客（v2 跨员工去重）")
	require.EqualValues(t, 3, c1["leads"])
	require.EqualValues(t, 1, c1["won"])
	require.EqualValues(t, 1, c1["lost"])
	require.InDelta(t, 1.5, c1["leadRate"], 0.001, "线索 / 访客 = 3/2")
	require.InDelta(t, 1.0/3.0, c1["wonRate"], 0.001, "成交 / 线索 = 1/3")
	require.EqualValues(t, 2048, c1["storageBytes"])
	require.Equal(t, false, c1["wxConfigured"])
	require.Equal(t, true, c1["licenseExists"])
	require.Equal(t, "trial", c1["licenseEdition"])
	require.EqualValues(t, 5, c1["licenseSeats"])
	require.Equal(t, exp1.Format("2006-01-02"), c1["licenseExpiresAt"])
	require.EqualValues(t, 10, c1["licenseDaysLeft"])
	require.Equal(t, false, c1["licenseExpired"])

	c2 := find(2)
	require.EqualValues(t, 1, c2["visitors"])
	require.EqualValues(t, 1, c2["leads"])
	require.EqualValues(t, 1, c2["won"])
	require.EqualValues(t, 0, c2["lost"])
	require.InDelta(t, 1.0, c2["leadRate"], 0.001)
	require.InDelta(t, 1.0, c2["wonRate"], 0.001)
	require.EqualValues(t, 1, c2["employees"])
	require.EqualValues(t, 1024, c2["storageBytes"])
	require.Equal(t, true, c2["licenseExpired"])
	require.EqualValues(t, -3, c2["licenseDaysLeft"], "已过期给出负数剩余天数")
	require.Equal(t, exp2.Format("2006-01-02"), c2["licenseExpiresAt"])

	c3 := find(3)
	require.Equal(t, "disabled", c3["status"])
	require.EqualValues(t, 0, c3["visitors"])
	require.EqualValues(t, 0, c3["leads"])
	require.InDelta(t, 0.0, c3["leadRate"], 0.001, "分母为 0 时比率回 0")
	require.InDelta(t, 0.0, c3["wonRate"], 0.001)
	require.Equal(t, false, c3["licenseExists"])
	require.Nil(t, c3["licenseDaysLeft"], "未配置授权 / 不过期的剩余天数为 null")
	require.Equal(t, "", c3["licenseExpiresAt"])

	sm := data["summary"].(map[string]interface{})
	require.EqualValues(t, 3, sm["companies"])
	require.EqualValues(t, 2, sm["enabled"])
	require.EqualValues(t, 1, sm["disabled"])
	require.EqualValues(t, 2, sm["activeCompanies"], "今日有访问或线索的企业 2 家")
	require.EqualValues(t, 3, sm["visitors"])
	require.EqualValues(t, 4, sm["leads"])
	require.EqualValues(t, 2, sm["won"])
	require.EqualValues(t, 1, sm["licenseExpired"])
	require.EqualValues(t, 1, sm["licenseExpiring30"], "10 天后到期的公司 1")
	require.EqualValues(t, 3072, sm["storageBytes"])

	// 区间收窄到昨日：只剩公司 1 的 1 位访客 / 1 条线索
	_, body = c.doWithCookie("GET", "/api/admin/platform/overview?from="+yesterday+"&to="+yesterday, nil)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	data = body["data"].(map[string]interface{})
	rows = data["companies"].([]interface{})
	require.Len(t, rows, 3)
	order = order[:0]
	for _, it := range rows {
		m := it.(map[string]interface{})
		order = append(order, int64(m["companyId"].(float64)))
		if int64(m["companyId"].(float64)) == 1 {
			require.EqualValues(t, 1, m["visitors"])
			require.EqualValues(t, 1, m["leads"])
			require.EqualValues(t, 0, m["won"])
			require.InDelta(t, 1.0, m["leadRate"], 0.001)
		}
	}
	require.Equal(t, []int64{1, 2, 3}, order, "昨日只有公司 1 有数据，其余按编号升序")

	// 缺省区间 = 不限：公司 1 含昨日访客与线索
	_, body = c.doWithCookie("GET", "/api/admin/platform/overview", nil)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	data = body["data"].(map[string]interface{})
	find = func(id int64) map[string]interface{} {
		for _, it := range data["companies"].([]interface{}) {
			m := it.(map[string]interface{})
			if int64(m["companyId"].(float64)) == id {
				return m
			}
		}
		t.Fatalf("未找到企业 %d", id)
		return nil
	}
	require.EqualValues(t, 3, find(1)["visitors"], "不限区间时含昨日访客 v_old")
	require.EqualValues(t, 4, find(1)["leads"], "不限区间时含昨日线索")
	sm = data["summary"].(map[string]interface{})
	require.EqualValues(t, 4, sm["visitors"])
	require.EqualValues(t, 5, sm["leads"])
	require.EqualValues(t, 2, sm["activeCompanies"])

	// 非法日期：code=1（HTTP 仍 200）
	code, body := c.doWithCookie("GET", "/api/admin/platform/overview?from=2026-13-01", nil)
	require.Equal(t, 200, code)
	require.EqualValues(t, 1, body["code"])
	require.Equal(t, "日期参数错误", body["msg"])
	_, body = c.doWithCookie("GET", "/api/admin/platform/overview?from=2026-12-31&to=2026-12-30", nil)
	require.EqualValues(t, 1, body["code"])

	// 权限：企业管理员 403，未登录 401
	compClient := newTestClient(r, t)
	tok := leadLogin(t, compClient, "overview-comp1")
	_, body = compClient.do("GET", "/api/admin/platform/overview", nil, tok)
	require.EqualValues(t, 403, body["code"], "企业管理员不得查看跨企业运营看板：%v", body)
	anon := newTestClient(r, t)
	_, body = anon.do("GET", "/api/admin/platform/overview", nil, "")
	require.EqualValues(t, 401, body["code"])
}

func TestPlatformOverviewEmptyCompanies(t *testing.T) {
	r, db := setupStatEngine(t)
	c := newTestClient(r, t)
	loginAdmin(t, c)

	// 清空企业后仍应稳定返回空数组（不是 null），汇总全 0
	require.NoError(t, db.Exec("DELETE FROM company").Error)

	_, body := c.doWithCookie("GET", "/api/admin/platform/overview", nil)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	data := body["data"].(map[string]interface{})
	rows, ok := data["companies"].([]interface{})
	require.True(t, ok, "companies 必须是数组")
	require.Len(t, rows, 0)
	sm := data["summary"].(map[string]interface{})
	require.EqualValues(t, 0, sm["companies"])
	require.EqualValues(t, 0, sm["visitors"])
	require.EqualValues(t, 0, sm["leads"])
	require.EqualValues(t, 0, sm["storageBytes"])
}
