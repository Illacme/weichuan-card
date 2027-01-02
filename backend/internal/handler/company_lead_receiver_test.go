package handler

// 0123 企业门户页留资承接人：
//   - 门户页没有员工上下文，线索必须落到具体员工才能进既有「访客线索 → 跟进 / 提醒 / 撤回」闭环；
//   - 优先用「默认进入员工」，否则取本企业第一个启用员工，停用员工绝不承接；
//   - 沿用 home_layouts.show_lead_entry / lead_promise_days / lead_entry_title 口径，关闭即不下发；
//   - 只出 staffId / name / title / promiseDays / entryTitle，不带手机号等 PII，也不泄露员工名单。

import (
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

func TestCompanyLeadReceiver(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)

	team := func(query string) map[string]interface{} {
		t.Helper()
		_, body := c.do("GET", "/api/team"+query, nil, "")
		require.EqualValues(t, 0, body["code"], "%v", body)
		return body
	}
	receiver := func(query string) map[string]interface{} {
		t.Helper()
		v := team(query)["leadReceiver"]
		if v == nil {
			return nil
		}
		return v.(map[string]interface{})
	}

	// 1) 没有员工时没有承接人，门户页不显示留资入口（不造无主线索）
	require.Nil(t, receiver("?companyId=1"))

	// 2) 建两名启用员工 + 一名停用员工；缺省取 staff_id 最小的启用员工
	require.NoError(t, db.Create(&model.Employee{
		StaffID: 9001, CompanyID: 1, Name: "甲员工", Title: "销售经理", Phone: "13900000001", Status: "enabled",
	}).Error)
	require.NoError(t, db.Create(&model.Employee{
		StaffID: 9002, CompanyID: 1, Name: "乙员工", Title: "客户经理", Phone: "13900000002", Status: "enabled",
	}).Error)
	require.NoError(t, db.Create(&model.Employee{
		StaffID: 9000, CompanyID: 1, Name: "已停用", Phone: "13900000000", Status: "disabled",
	}).Error)
	got := receiver("?companyId=1")
	require.NotNil(t, got)
	require.EqualValues(t, 9001, got["staffId"])
	require.Equal(t, "甲员工", got["name"])
	require.Equal(t, "销售经理", got["title"])
	require.EqualValues(t, 0, got["promiseDays"])
	require.Equal(t, "", got["entryTitle"])
	// 只出承接人必要信息，绝不带手机号
	_, hasPhone := got["phone"]
	require.False(t, hasPhone)
	_, hasMobile := got["mobile"]
	require.False(t, hasMobile)
	// 员工名片墙关闭也不影响承接人下发（不暴露名单）
	require.NoError(t, db.Create(&model.HomeLayout{CompanyID: 1, ShowTeamWall: false, ShowLeadEntry: true}).Error)
	require.Equal(t, false, team("?companyId=1")["showTeamWall"])
	require.EqualValues(t, 9001, receiver("?companyId=1")["staffId"])

	// 3) 配「默认进入员工」后优先由他承接，并带出承诺天数
	_, body := c.do("PUT", "/api/admin/mp-entry", map[string]interface{}{
		"mode": "staff", "staffId": 9002,
	}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id = ?", 1).
		Updates(map[string]interface{}{"show_lead_entry": true, "lead_promise_days": 3, "lead_entry_title": " 获取工程报价 "}).Error)
	got = receiver("?companyId=1")
	require.EqualValues(t, 9002, got["staffId"])
	require.Equal(t, "乙员工", got["name"])
	require.EqualValues(t, 3, got["promiseDays"])
	require.Equal(t, "获取工程报价", got["entryTitle"])

	// 4) 默认进入员工被停用 → 回落到首个启用员工，不给停用员工派线索
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", 9002).
		Update("status", "disabled").Error)
	got = receiver("?companyId=1")
	require.EqualValues(t, 9001, got["staffId"])

	// 5) 关闭留资入口 → 不下发承接人（既有开关同时管员工名片页与企业门户页）
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id = ?", 1).
		Update("show_lead_entry", false).Error)
	require.Nil(t, receiver("?companyId=1"))
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id = ?", 1).
		Update("show_lead_entry", true).Error)

	// 6) 跨企业隔离：另一家企业的员工不会成为本企业的承接人
	require.NoError(t, db.Create(&model.Company{ID: 2, Name: "乙公司"}).Error)
	require.NoError(t, db.Create(&model.Employee{
		StaffID: 9101, CompanyID: 2, Name: "乙公司员工", Phone: "13900000009", Status: "enabled",
	}).Error)
	require.EqualValues(t, 9001, receiver("?companyId=1")["staffId"])
	require.EqualValues(t, 9101, receiver("?companyId=2")["staffId"])
}
