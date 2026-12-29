package handler

import (
	"testing"

	"weichuan/internal/auth"
	"weichuan/internal/config"
	"weichuan/internal/model"
	"weichuan/internal/pii"

	"github.com/stretchr/testify/require"
)

// 0106：按人通道偏好。
// 钉住五件事：
//  1. 缺省 true：存量绑定 userid 的人行为完全不变；
//  2. 本人可关闭 / 恢复定向提醒，且只更新 directed_notify 单列，不碰 userid 与 PII 密文；
//  3. 关闭定向提醒后微信订阅开关与投递不受影响；
//  4. 管理员待办同样按本人偏好过滤；
//  5. PUT 不接受 wxSubscribed，不能绕过微信授权流程。

func TestNotifyPreferenceEmployeeAndAdmin(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	adminName := leadCompanyAdmin(t, db, 1, "pref-boss")
	var adminRow model.Admin
	require.NoError(t, db.Where("username = ?", adminName).First(&adminRow).Error)
	adminTok := leadLogin(t, c, adminName)
	staff := mkStatEmployee(t, db, 1, "偏好员工", "经理", "13800006666")
	var emp model.Employee
	require.NoError(t, db.First(&emp, "staff_id = ?", staff).Error)
	hash, err := auth.HashPassword("pass123456")
	require.NoError(t, err)
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", staff).Update("password_hash", hash).Error)
	_, body := c.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": emp.Phone, "password": "pass123456",
	}, "")
	require.EqualValues(t, 0, body["code"], "员工登录：%v", body)
	empTok := body["token"].(string)

	// 配钉钉定向提醒 + 两人映射
	enc, err := pii.Encrypt("pref-app-secret-1234")
	require.NoError(t, err)
	require.NoError(t, db.Create(&model.CompanyWecomApp{
		CompanyID: 1, Provider: directedDingtalk, CorpID: "dingappkey12345678",
		AgentID: "3000003", SecretEnc: enc, Enabled: true,
	}).Error)
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", staff).
		Updates(map[string]any{"dingtalk_userid": "ding.pref.staff", "lead_notify": true}).Error)
	require.NoError(t, db.Model(&model.Admin{}).Where("id = ?", adminRow.ID).
		UpdateColumn("dingtalk_userid", "ding.pref.admin").Error)

	// 缺省偏好：两人都是 true，配置与绑定可见
	_, body = c.do("GET", "/api/me/notify-preference", nil, empTok)
	require.EqualValues(t, 0, body["code"])
	d := body["data"].(map[string]interface{})
	require.Equal(t, "employee", d["role"])
	require.Equal(t, true, d["directedNotify"])
	require.Equal(t, directedDingtalk, d["directedProvider"])
	require.Equal(t, true, d["directedConfigured"])
	require.Equal(t, true, d["directedBound"])
	require.Equal(t, true, d["wxSubscribed"])
	require.Equal(t, "新线索提醒", d["wxLabel"])

	// 本人关闭定向提醒；试图夹带 wxSubscribed 不影响微信订阅开关
	_, body = c.do("PUT", "/api/me/notify-preference", map[string]interface{}{
		"directedNotify": false, "wxSubscribed": false,
	}, empTok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	require.Equal(t, false, body["data"].(map[string]interface{})["directedNotify"])
	require.Equal(t, true, body["data"].(map[string]interface{})["wxSubscribed"])
	require.NoError(t, db.First(&emp, "staff_id = ?", staff).Error)
	require.False(t, emp.DirectedNotify)
	require.True(t, emp.LeadNotify, "微信订阅开关不能被偏好接口改动")
	require.Equal(t, "ding.pref.staff", emp.DingtalkUserid, "userid 映射不能被清空")
	require.Equal(t, "偏好员工", emp.Name, "员工姓名密文不能被破坏")

	stubSubscribe(t, nil)
	sent := stubWecomAppSend(t, nil)
	dispatchEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: staff, Subject: "收到新访客线索", Summary: "1条新线索",
	})
	require.Empty(t, *sent, "本人关闭定向提醒后不再收到定向消息")

	// 恢复后又能收到
	_, body = c.do("PUT", "/api/me/notify-preference", map[string]interface{}{"directedNotify": true}, empTok)
	require.EqualValues(t, 0, body["code"])
	dispatchEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: staff, Subject: "收到新访客线索", Summary: "1条新线索",
	})
	require.Len(t, *sent, 1)
	require.Equal(t, []string{"ding.pref.staff"}, (*sent)[0].userIDs)

	// 管理员待办同样尊重本人偏好
	*sent = (*sent)[:0]
	_, body = c.do("GET", "/api/me/notify-preference", nil, adminTok)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "admin", body["data"].(map[string]interface{})["role"])
	_, body = c.do("PUT", "/api/me/notify-preference", map[string]interface{}{"directedNotify": false}, adminTok)
	require.EqualValues(t, 0, body["code"])
	dispatchAdminTodo(db, config.Config{}, adminTodoNotice{
		CompanyID: 1, Subject: "线索超时未联系", Summary: "2 条线索待联系",
	})
	require.Empty(t, *sent, "管理员关闭定向提醒后不再收到待办定向消息")
	_, body = c.do("PUT", "/api/me/notify-preference", map[string]interface{}{"directedNotify": true}, adminTok)
	require.EqualValues(t, 0, body["code"])
	dispatchAdminTodo(db, config.Config{}, adminTodoNotice{
		CompanyID: 1, Subject: "线索超时未联系", Summary: "2 条线索待联系",
	})
	require.Len(t, *sent, 1)
	require.Equal(t, []string{"ding.pref.admin"}, (*sent)[0].userIDs)
}

// 0107：飞书自建应用下本人偏好与绑定判断走 feishu_userid，配置完整性不要求 AgentId。
func TestNotifyPreferenceFeishuProvider(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	adminName := leadCompanyAdmin(t, db, 1, "feishu-pref-boss")
	var adminRow model.Admin
	require.NoError(t, db.Where("username = ?", adminName).First(&adminRow).Error)
	adminTok := leadLogin(t, c, adminName)
	staff := mkStatEmployee(t, db, 1, "飞书偏好员工", "经理", "13800009999")
	var emp model.Employee
	require.NoError(t, db.First(&emp, "staff_id = ?", staff).Error)
	hash, err := auth.HashPassword("pass123456")
	require.NoError(t, err)
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", staff).Update("password_hash", hash).Error)
	_, body := c.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": emp.Phone, "password": "pass123456",
	}, "")
	require.EqualValues(t, 0, body["code"], "员工登录：%v", body)
	empTok := body["token"].(string)

	enc, err := pii.Encrypt("feishu-pref-secret-1234")
	require.NoError(t, err)
	require.NoError(t, db.Create(&model.CompanyWecomApp{
		CompanyID: 1, Provider: directedFeishu, CorpID: "cli_a1b2c3d4e5f6g7h8",
		SecretEnc: enc, Enabled: true, // 飞书无 AgentId
	}).Error)
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", staff).
		UpdateColumn("feishu_userid", "fs.pref.staff").Error)
	require.NoError(t, db.Model(&model.Admin{}).Where("id = ?", adminRow.ID).
		UpdateColumn("feishu_userid", "fs.pref.admin").Error)

	// 飞书配置不需要 AgentId 也视为已配置；本人绑定看 feishu_userid
	_, body = c.do("GET", "/api/me/notify-preference", nil, empTok)
	require.EqualValues(t, 0, body["code"])
	d := body["data"].(map[string]interface{})
	require.Equal(t, directedFeishu, d["directedProvider"])
	require.Equal(t, true, d["directedConfigured"])
	require.Equal(t, true, d["directedBound"])
	require.Equal(t, true, d["directedNotify"])

	// 关闭后不再投递，且只改 directed_notify 单列
	_, body = c.do("PUT", "/api/me/notify-preference", map[string]interface{}{"directedNotify": false}, empTok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	stubSubscribe(t, nil)
	sent := stubWecomAppSend(t, nil)
	dispatchEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: staff, Subject: "收到新访客线索", Summary: "1条新线索",
	})
	require.Empty(t, *sent)
	require.NoError(t, db.First(&emp, "staff_id = ?", staff).Error)
	require.Equal(t, "fs.pref.staff", emp.FeishuUserid, "关闭偏好不能清空飞书 user_id")
	require.Equal(t, "飞书偏好员工", emp.Name)

	// 恢复后按飞书 user_id 投递；管理员同理
	_, body = c.do("PUT", "/api/me/notify-preference", map[string]interface{}{"directedNotify": true}, empTok)
	require.EqualValues(t, 0, body["code"])
	dispatchEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: staff, Subject: "收到新访客线索", Summary: "1条新线索",
	})
	require.Len(t, *sent, 1)
	require.Equal(t, directedFeishu, (*sent)[0].provider)
	require.Equal(t, []string{"fs.pref.staff"}, (*sent)[0].userIDs)

	_, body = c.do("GET", "/api/me/notify-preference", nil, adminTok)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, directedFeishu, body["data"].(map[string]interface{})["directedProvider"])
	require.Equal(t, true, body["data"].(map[string]interface{})["directedBound"])
}
