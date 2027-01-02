package handler

// 0124 企业门户页访客留资承接方：
//   - 默认 admin：门户页留资只进管理员待办与后台「访客线索」，不派给任何员工；
//   - 管理员显式选「指定员工」后，线索派给 portal_lead_staff_id 这位在职员工；
//   - 指定员工停用 / 跨企业 / 未指定时不下发入口，既不造无主线索也不偷偷改派。
//   - /api/team.leadEntry 只出 staffId / name / title / promiseDays / entryTitle，
//     不带手机号等 PII，也不因它泄露员工名单。

import (
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

func TestPortalLeadEntry(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)

	team := func(query string) map[string]interface{} {
		t.Helper()
		_, body := c.do("GET", "/api/team"+query, nil, "")
		require.EqualValues(t, 0, body["code"], "%v", body)
		return body
	}
	entry := func(query string) map[string]interface{} {
		t.Helper()
		v := team(query)["leadEntry"]
		if v == nil {
			return nil
		}
		return v.(map[string]interface{})
	}
	putLayout := func(payload map[string]interface{}) map[string]interface{} {
		t.Helper()
		_, body := c.do("PUT", "/api/admin/home-layout", payload, admin)
		return body
	}

	// 1) 默认发给管理员，即使尚无员工也能显示入口（staffId=0，无承接人姓名 / PII）
	got := entry("?companyId=1")
	require.NotNil(t, got)
	require.Equal(t, "admin", got["target"])
	require.EqualValues(t, 0, got["staffId"])
	require.EqualValues(t, 0, got["promiseDays"])
	require.Equal(t, "", got["entryTitle"])
	for _, k := range []string{"name", "title", "phone", "mobile"} {
		_, exists := got[k]
		require.False(t, exists, "管理员承接时不应下发 %s", k)
	}

	// 2) 建两名启用员工 + 一名停用员工 + 另一家企业员工
	require.NoError(t, db.Create(&model.Employee{
		StaffID: 9001, CompanyID: 1, Name: "甲员工", Title: "销售经理", Phone: "13900000001", Status: "enabled",
	}).Error)
	require.NoError(t, db.Create(&model.Employee{
		StaffID: 9002, CompanyID: 1, Name: "乙员工", Title: "客户经理", Phone: "13900000002", Status: "enabled",
	}).Error)
	require.NoError(t, db.Create(&model.Employee{
		StaffID: 9000, CompanyID: 1, Name: "已停用", Phone: "13900000000", Status: "disabled",
	}).Error)
	require.NoError(t, db.Create(&model.Company{ID: 2, Name: "乙公司"}).Error)
	require.NoError(t, db.Create(&model.Employee{
		StaffID: 9101, CompanyID: 2, Name: "乙公司员工", Phone: "13900000009", Status: "enabled",
	}).Error)

	// 默认仍是管理员，不因为企业有员工就悄悄派给谁
	got = entry("?companyId=1")
	require.Equal(t, "admin", got["target"])
	require.EqualValues(t, 0, got["staffId"])

	// 3) 后台回显默认承接方，并校验非法配置
	_, body := c.do("GET", "/api/admin/home-layout?companyId=1", nil, admin)
	require.EqualValues(t, 0, body["code"])
	d := body["data"].(map[string]interface{})
	require.Equal(t, "admin", d["portalLeadTarget"])
	require.EqualValues(t, 0, d["portalLeadStaffId"])
	require.Equal(t, "访客留资承接方式不受支持", putLayout(map[string]interface{}{"portalLeadTarget": "anyone"})["msg"])
	require.Equal(t, "请先选择承接员工", putLayout(map[string]interface{}{"portalLeadTarget": "staff"})["msg"])
	require.Equal(t, "所选员工不存在或已停用", putLayout(map[string]interface{}{
		"portalLeadTarget": "staff", "portalLeadStaffId": 9000,
	})["msg"])
	require.Equal(t, "所选员工不存在或已停用", putLayout(map[string]interface{}{
		"portalLeadTarget": "staff", "portalLeadStaffId": 9101,
	})["msg"])

	// 4) 指定员工 + 承诺天数 + 入口标题 + 员工名片墙关闭
	body = putLayout(map[string]interface{}{
		"showLeadEntry": true, "showTeamWall": false,
		"leadPromiseDays": 3, "leadEntryTitle": " 获取工程报价 ",
		"portalLeadTarget": "staff", "portalLeadStaffId": 9002,
	})
	require.EqualValues(t, 0, body["code"], "%v", body)
	require.Equal(t, false, team("?companyId=1")["showTeamWall"])
	got = entry("?companyId=1")
	require.Equal(t, "staff", got["target"])
	require.EqualValues(t, 9002, got["staffId"])
	require.Equal(t, "乙员工", got["name"])
	require.Equal(t, "客户经理", got["title"])
	require.EqualValues(t, 3, got["promiseDays"])
	require.Equal(t, "获取工程报价", got["entryTitle"])
	_, hasPhone := got["phone"]
	require.False(t, hasPhone)
	_, hasMobile := got["mobile"]
	require.False(t, hasMobile)

	// 5) 指定员工停用 → 收起入口，不回落到别的员工
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", 9002).
		Update("status", "disabled").Error)
	require.Nil(t, entry("?companyId=1"))

	// 6) 切回管理员时强制清空员工编号（避免界面说管理员、库里还留着员工）
	body = putLayout(map[string]interface{}{
		"portalLeadTarget": "admin", "portalLeadStaffId": 9001,
	})
	require.EqualValues(t, 0, body["code"], "%v", body)
	_, dbBody := c.do("GET", "/api/admin/home-layout?companyId=1", nil, admin)
	dd := dbBody["data"].(map[string]interface{})
	require.Equal(t, "admin", dd["portalLeadTarget"])
	require.EqualValues(t, 0, dd["portalLeadStaffId"])
	got = entry("?companyId=1")
	require.Equal(t, "admin", got["target"])
	require.EqualValues(t, 0, got["staffId"])

	// 7) 关闭留资入口 → 不下发（既有开关同时管员工名片页与企业门户页）
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id = ?", 1).
		Update("show_lead_entry", false).Error)
	require.Nil(t, entry("?companyId=1"))
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id = ?", 1).
		Update("show_lead_entry", true).Error)

	// 8) 跨企业隔离：乙公司仍按自己的默认管理员承接
	require.Equal(t, "admin", entry("?companyId=2")["target"])
	require.EqualValues(t, 0, entry("?companyId=2")["staffId"])
}

func TestPortalLeadAdminSubmission(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)

	submit := func(payload map[string]interface{}) map[string]interface{} {
		t.Helper()
		_, body := c.do("POST", "/api/lead", payload, "")
		return body
	}
	valid := func(extra map[string]interface{}) map[string]interface{} {
		p := map[string]interface{}{
			"name": "访客甲", "phone": "13800138000", "need": "想了解报价",
			"visitor": "11111111-1111-4111-8111-111111111111",
			"sessionId": "22222222-2222-4222-8222-222222222222",
			"consent": true, "source": "company",
		}
		for k, v := range extra {
			p[k] = v
		}
		return p
	}

	// 1) 缺 companyId / 不存在的企业 / 同时带 staffId 均拒绝
	require.EqualValues(t, 1, submit(valid(map[string]interface{}{"target": "admin"}))["code"])
	require.EqualValues(t, 1, submit(valid(map[string]interface{}{"target": "admin", "companyId": 999}))["code"])
	require.EqualValues(t, 1, submit(valid(map[string]interface{}{
		"target": "admin", "companyId": 1, "staffId": 9001,
	}))["code"])
	require.EqualValues(t, 1, submit(valid(map[string]interface{}{"target": "bogus"}))["code"])

	// 2) 发给管理员：写库 staff_id=0、company_id=1，凭 token 可撤回
	body := submit(valid(map[string]interface{}{"target": "admin", "companyId": 1}))
	require.EqualValues(t, 0, body["code"], "%v", body)
	data := body["data"].(map[string]interface{})
	leadID := data["leadId"]
	token := data["revokeToken"].(string)
	var row model.Lead
	require.NoError(t, db.First(&row, "id = ?", leadID).Error)
	require.EqualValues(t, 1, row.CompanyID)
	require.EqualValues(t, 0, row.StaffID)
	require.Equal(t, "company", row.Source)

	// 后台线索可见；员工线索列表看不到（staff_id=0 不归属任何员工）
	_, adminBody := c.do("GET", "/api/admin/leads", nil, admin)
	require.EqualValues(t, 0, adminBody["code"])
	found := false
	for _, item := range adminBody["data"].([]interface{}) {
		m := item.(map[string]interface{})
		if m["id"] == leadID {
			found = true
		}
	}
	require.True(t, found, "管理员后台应能看到门户留资线索")

	// 3) 关闭留资入口后不再收新线索
	// GORM 对带 default:true 的 bool 零值会走数据库缺省，故显式用 map 写 false
	require.NoError(t, db.Create(&model.HomeLayout{
		CompanyID: 1, PortalLeadTarget: model.PortalLeadTargetAdmin,
	}).Error)
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id = ?", 1).
		Updates(map[string]interface{}{"show_lead_entry": false, "show_team_wall": false}).Error)
	resp := submit(valid(map[string]interface{}{"target": "admin", "companyId": 1}))
	require.EqualValues(t, 1, resp["code"])
	require.Equal(t, "该企业暂未开放留资", resp["msg"])

	// 4) 撤回凭据仍可删除这条管理员线索
	_, revoke := c.do("DELETE", "/api/lead", map[string]interface{}{"token": token}, "")
	require.EqualValues(t, 0, revoke["code"], "%v", revoke)
	require.Error(t, db.First(&model.Lead{}, "id = ?", leadID).Error)

	// 5) 老客户端 staffId 路径不受影响
	require.NoError(t, db.Create(&model.Employee{
		StaffID: 9001, CompanyID: 1, Name: "甲员工", Phone: "13900000001", Status: "enabled",
	}).Error)
	body = submit(valid(map[string]interface{}{"staffId": 9001}))
	require.EqualValues(t, 0, body["code"], "%v", body)
	var staffRow model.Lead
	require.NoError(t, db.First(&staffRow, "id = ?", body["data"].(map[string]interface{})["leadId"]).Error)
	require.EqualValues(t, 9001, staffRow.StaffID)
	require.EqualValues(t, 1, staffRow.CompanyID)
}
