package handler

import (
	"encoding/json"
	"strconv"
	"testing"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/model"
	"weichuan/internal/pii"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 0103：企业微信自建应用定向提醒。
//
// 钉住五件事：
//  1. 配置接口：CorpID / AgentID / Secret 校验、secret 加密落库、只回掩码、启停 / 解除 / 审计；
//  2. 成员映射：按企业隔离、只更新 wecom_userid 单列（不破坏员工姓名等 PII 密文列）；
//  3. 定向投递：管理员待办只发已绑定 userid 的管理员；线索提醒只发 n.StaffID 一位；
//  4. 降级：未配置 / 停用 / 成员未映射时静默跳过，发送失败只落 last_error 不影响业务；
//  5. 文案：消息只有事项与条数，不含访客姓名 / 手机号（锁屏可见）。

const (
	testWecomAppCorp  = "wwcorp1234567890"
	testWecomAppAgent = "1000002"
	testWecomAppSec   = "app-secret-value-123456"
)

// stubWecomAppSend 把真实企微 HTTP 发送替换成记录器（与 stubWecomSend 同口径）。
type wecomAppSent struct {
	companyID int64
	corpID    string
	agentID   string
	userIDs   []string
	content   string
}

func stubWecomAppSend(t *testing.T, err error) *[]wecomAppSent {
	t.Helper()
	got := []wecomAppSent{}
	oldSend, oldInterval := sendWecomApp, wecomMinInterval
	sendWecomApp = func(companyID int64, corpID, agentID, secret string, userIDs []string, content string) error {
		got = append(got, wecomAppSent{
			companyID: companyID, corpID: corpID, agentID: agentID,
			userIDs: append([]string{}, userIDs...), content: content,
		})
		return err
	}
	wecomMinInterval = 0
	t.Cleanup(func() {
		sendWecomApp, wecomMinInterval = oldSend, oldInterval
		wecomGate.Lock()
		wecomGate.next = map[int64]time.Time{}
		wecomGate.Unlock()
	})
	return &got
}

func seedWecomApp(t *testing.T, db *gorm.DB, companyID int64, enabled bool) {
	t.Helper()
	enc, err := pii.Encrypt(testWecomAppSec)
	require.NoError(t, err)
	require.NoError(t, db.Create(&model.CompanyWecomApp{
		CompanyID: companyID, CorpID: testWecomAppCorp, AgentID: testWecomAppAgent,
		SecretEnc: enc, Enabled: enabled,
	}).Error)
}

func TestWecomAppConfigCRUDAndUseridMappings(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	username := leadCompanyAdmin(t, db, 1, "wecomapp-boss")
	require.NoError(t, db.Create(&model.Company{ID: 2, Name: "别家企业", ShortName: "别家", Status: "enabled"}).Error)
	otherAdmin := leadCompanyAdmin(t, db, 2, "wecomapp-other")
	c := newTestClient(r, t)
	tok := leadLogin(t, c, username)
	tok2 := leadLogin(t, c, otherAdmin)

	staff := mkStatEmployee(t, db, 1, "定向员工", "经理", "13800001234")
	otherStaff := mkStatEmployee(t, db, 2, "别家员工", "经理", "13800005678")

	// 未配置：configured=false，名单只含本企业成员
	_, body := c.do("GET", "/api/admin/wecom-app", nil, tok)
	require.EqualValues(t, 0, body["code"])
	d := body["data"].(map[string]interface{})
	require.Equal(t, false, d["configured"])
	require.Equal(t, "", d["secretMasked"])
	require.Len(t, d["admins"], 1)
	require.Len(t, d["employees"], 1)
	require.EqualValues(t, staff, d["employees"].([]interface{})[0].(map[string]interface{})["id"])

	// 凭据校验：CorpID / AgentID / Secret 非法一律拒绝
	for _, bad := range []map[string]interface{}{
		{"corpId": "bad corp!", "agentId": testWecomAppAgent, "secret": testWecomAppSec},
		{"corpId": testWecomAppCorp, "agentId": "abc", "secret": testWecomAppSec},
		{"corpId": testWecomAppCorp, "agentId": testWecomAppAgent, "secret": "short"},
		{"corpId": testWecomAppCorp, "agentId": testWecomAppAgent},
	} {
		_, body = c.do("PUT", "/api/admin/wecom-app", bad, tok)
		require.EqualValues(t, 1, body["code"], "应拒绝：%v", bad)
	}

	// 跨企业成员映射必须拒绝
	_, body = c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{
		"staffUserids": map[string]string{strconv.FormatInt(otherStaff, 10): "zhangsan"},
	}, tok)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "不属于当前企业")

	// 保存配置 + 成员映射：响应里绝不出现 secret 原文
	_, body = c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{
		"corpId": testWecomAppCorp, "agentId": testWecomAppAgent, "secret": testWecomAppSec,
		"staffUserids": map[string]string{strconv.FormatInt(staff, 10): "sales.zhang"},
		"adminUserids": map[string]string{strconv.FormatInt(int64(d["admins"].([]interface{})[0].(map[string]interface{})["id"].(float64)), 10): "boss.wang"},
	}, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	d = body["data"].(map[string]interface{})
	require.Equal(t, true, d["configured"])
	require.Equal(t, true, d["enabled"])
	require.Equal(t, testWecomAppCorp, d["corpId"])
	require.Equal(t, testWecomAppAgent, d["agentId"])
	require.Equal(t, "app-****3456", d["secretMasked"])
	raw, _ := json.Marshal(body)
	require.NotContains(t, string(raw), testWecomAppSec, "响应不能出现 secret 原文")
	require.Equal(t, "sales.zhang", d["employees"].([]interface{})[0].(map[string]interface{})["wecomUserid"])
	require.Equal(t, "定向员工", d["employees"].([]interface{})[0].(map[string]interface{})["name"], "员工姓名密文列不能被破坏")

	// 库里必须是密文
	var row model.CompanyWecomApp
	require.NoError(t, db.Where("company_id = ?", 1).First(&row).Error)
	require.True(t, pii.IsEncrypted(row.SecretEnc))
	plain, err := pii.Decrypt(row.SecretEnc)
	require.NoError(t, err)
	require.Equal(t, testWecomAppSec, plain)

	// 只改开关（secret 留空）：不覆盖已存 secret
	_, body = c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{"enabled": false}, tok)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, false, body["data"].(map[string]interface{})["enabled"])
	require.Equal(t, "app-****3456", body["data"].(map[string]interface{})["secretMasked"])
	require.NoError(t, db.Where("company_id = ?", 1).First(&row).Error)
	require.Equal(t, false, row.Enabled)

	// 企业 2 看不到企业 1 的配置与映射
	_, body = c.do("GET", "/api/admin/wecom-app", nil, tok2)
	require.EqualValues(t, 0, body["code"])
	d2 := body["data"].(map[string]interface{})
	require.Equal(t, false, d2["configured"])
	require.Len(t, d2["employees"], 1)
	require.Equal(t, "别家员工", d2["employees"].([]interface{})[0].(map[string]interface{})["name"])

	// 解除绑定：删配置行，但保留成员映射以便重新启用
	_, body = c.do("DELETE", "/api/admin/wecom-app", nil, tok)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, false, body["data"].(map[string]interface{})["configured"])
	require.Equal(t, "sales.zhang", body["data"].(map[string]interface{})["employees"].([]interface{})[0].(map[string]interface{})["wecomUserid"])
	var cnt int64
	db.Model(&model.CompanyWecomApp{}).Where("company_id = ?", 1).Count(&cnt)
	require.EqualValues(t, 0, cnt)

	var saveAudits, mapAudits, delAudits int64
	db.Model(&model.AuditLog{}).Where("action = ?", "wecom.app.save").Count(&saveAudits)
	db.Model(&model.AuditLog{}).Where("action = ?", "wecom.app.userids").Count(&mapAudits)
	db.Model(&model.AuditLog{}).Where("action = ?", "wecom.app.delete").Count(&delAudits)
	require.EqualValues(t, 2, saveAudits)
	require.EqualValues(t, 1, mapAudits)
	require.EqualValues(t, 1, delAudits)
}

func TestWecomAppDirectedLeadNotifications(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	sent := stubWecomAppSend(t, nil)
	stubSubscribe(t, nil) // dispatch 同步执行，便于确定性断言

	// 管理员 + 员工映射；另放一名未绑定 userid 的员工作为诱饵
	admin := leadCompanyAdmin(t, db, 1, "app-admin")
	require.NoError(t, db.Model(&model.Admin{}).Where("username = ?", admin).
		UpdateColumn("wecom_userid", "admin.wecom").Error)
	owner := mkStatEmployee(t, db, 1, "负责人", "经理", "13800001111")
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", owner).
		UpdateColumn("wecom_userid", "owner.wecom").Error)
	decoy := mkStatEmployee(t, db, 1, "无关员工", "经理", "13800002222")

	// 未配置应用：静默跳过
	dispatchAdminTodo(db, config.Config{}, adminTodoNotice{
		CompanyID: 1, Subject: "收到新访客线索", Summary: "1 条线索待联系", Remark: "点开查看",
	})
	dispatchEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: owner, Subject: "收到新访客线索", Summary: "1条新线索", Remark: "点开查看",
	})
	require.Empty(t, *sent)

	seedWecomApp(t, db, 1, true)
	dispatchAdminTodo(db, config.Config{}, adminTodoNotice{
		CompanyID: 1, Subject: "线索到点跟进", Summary: "3 条线索待跟进", Remark: "点开访客线索",
	})
	dispatchEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: owner, Subject: "跟进提醒", Summary: "2 条线索到点跟进", Remark: "点开记录跟进",
	})
	require.Len(t, *sent, 2)
	require.Equal(t, []string{"admin.wecom"}, (*sent)[0].userIDs)
	require.Equal(t, []string{"owner.wecom"}, (*sent)[1].userIDs)
	require.Equal(t, testWecomAppCorp, (*sent)[0].corpID)
	require.Equal(t, testWecomAppAgent, (*sent)[1].agentID)
	require.Contains(t, (*sent)[0].content, "线索到点跟进")
	require.Contains(t, (*sent)[1].content, "跟进提醒")
	require.NotContains(t, (*sent)[1].content, "13800001111")

	// 未绑定 userid 的员工不收（绝不按 company_id 群发）
	*sent = (*sent)[:0]
	dispatchEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: decoy, Subject: "收到新访客线索", Summary: "1条新线索", Remark: "点开查看",
	})
	require.Empty(t, *sent)

	// 停用应用：静默跳过
	require.NoError(t, db.Model(&model.CompanyWecomApp{}).Where("company_id = ?", 1).
		UpdateColumn("enabled", false).Error)
	dispatchAdminTodo(db, config.Config{}, adminTodoNotice{CompanyID: 1, Subject: "线索超时未联系", Summary: "1 条"})
	require.Empty(t, *sent)
}

func TestWecomAppTestEndpointAndErrorState(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	username := leadCompanyAdmin(t, db, 1, "wecomapp-test")
	c := newTestClient(r, t)
	tok := leadLogin(t, c, username)
	sent := stubWecomAppSend(t, nil)

	// 未配置不能测试
	_, body := c.do("POST", "/api/admin/wecom-app/test", map[string]interface{}{}, tok)
	require.EqualValues(t, 1, body["code"])

	seedWecomApp(t, db, 1, true)
	// 没填测试 userid 也没绑定管理员 → 明确提示
	_, body = c.do("POST", "/api/admin/wecom-app/test", map[string]interface{}{}, tok)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "userid")

	// 指定 userid 发送成功：回 lastOkAt、记审计
	_, body = c.do("POST", "/api/admin/wecom-app/test", map[string]interface{}{"userid": "tester.wecom"}, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	require.Len(t, *sent, 1)
	require.Equal(t, []string{"tester.wecom"}, (*sent)[0].userIDs)
	require.Contains(t, (*sent)[0].content, "线索")
	var row model.CompanyWecomApp
	require.NoError(t, db.Where("company_id = ?", 1).First(&row).Error)
	require.NotNil(t, row.LastOKAt)
	require.Equal(t, "", row.LastError)

	// 发送失败：code=1 + 友好文案，落 last_error，不影响后续重试
	old := sendWecomApp
	sendWecomApp = func(int64, string, string, string, []string, string) error {
		return wecomAppAPIError{Code: 60011, Msg: "no privilege"}
	}
	_, body = c.do("POST", "/api/admin/wecom-app/test", map[string]interface{}{"userid": "tester.wecom"}, tok)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "通讯录可见范围")
	require.NoError(t, db.Where("company_id = ?", 1).First(&row).Error)
	require.Contains(t, row.LastError, "通讯录可见范围")
	require.NotNil(t, row.LastErrorAt)
	sendWecomApp = old

	// 再次成功清掉失败标记
	_, body = c.do("POST", "/api/admin/wecom-app/test", map[string]interface{}{"userid": "tester.wecom"}, tok)
	require.EqualValues(t, 0, body["code"])
	var fresh model.CompanyWecomApp
	require.NoError(t, db.Where("company_id = ?", 1).First(&fresh).Error)
	require.Equal(t, "", fresh.LastError)
	require.Nil(t, fresh.LastErrorAt)
}

func TestWecomAppHelpers(t *testing.T) {
	require.Equal(t, "****", maskWecomSecret("12345678"))
	require.Equal(t, "app-****3456", maskWecomSecret(testWecomAppSec))
	m, ids, err := parseWecomUseridMap(map[string]string{"1": " zhang.san ", "2": ""})
	require.NoError(t, err)
	require.Equal(t, map[int64]string{1: "zhang.san", 2: ""}, m)
	require.Len(t, ids, 2)
	_, _, err = parseWecomUseridMap(map[string]string{"1": "bad userid"})
	require.Error(t, err)
	_, _, err = parseWecomUseridMap(map[string]string{"abc": "zhang.san"})
	require.Error(t, err)

	require.Contains(t, wecomAppErrText(wecomAppAPIError{Code: 40001, Msg: "invalid"}), "Secret 无效")
	require.Contains(t, wecomAppErrText(wecomAppAPIError{Code: 81013, Msg: "denied"}), "可见范围")
	require.Contains(t, wecomAppErrText(wecomAppAPIError{Code: 99999, Msg: "other"}), "99999")

	// 缓存按企业失效：换凭据 / 解绑不能继续复用旧 token
	wecomAppTokenCache.invalidateCompany(98765)
	wecomAppTokenCache.Lock()
	wecomAppTokenCache.items["98765|corp|sec"] = wecomAppTokenEntry{Token: "old", Expires: time.Now().Add(time.Hour)}
	wecomAppTokenCache.items["11111|corp|sec"] = wecomAppTokenEntry{Token: "keep", Expires: time.Now().Add(time.Hour)}
	wecomAppTokenCache.Unlock()
	wecomAppTokenCache.invalidateCompany(98765)
	wecomAppTokenCache.Lock()
	_, gone := wecomAppTokenCache.items["98765|corp|sec"]
	_, kept := wecomAppTokenCache.items["11111|corp|sec"]
	wecomAppTokenCache.Unlock()
	require.False(t, gone)
	require.True(t, kept)
	delete(wecomAppTokenCache.items, "11111|corp|sec")
}
