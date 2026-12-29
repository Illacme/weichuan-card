package handler

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"sync"
	"testing"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/model"
	"weichuan/internal/pii"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 0103：企业微信自建应用定向提醒；0104 扩展钉钉企业内部应用。
//
// 钉住六件事：
//  1. 配置接口：CorpID/AppKey、AgentID/AgentId、Secret/AppSecret 校验、secret 加密落库、只回掩码、启停 / 解除 / 审计；
//  2. 成员映射：按企业隔离、按 provider 只更新对应单列（不破坏员工姓名等 PII 密文列，也不混改另一厂商映射）；
//  3. 定向投递：管理员待办只发已绑定 userid 的管理员；线索提醒只发 n.StaffID 一位；
//  4. 降级：未配置 / 停用 / 成员未映射时静默跳过，发送失败只落 last_error 不影响业务；
//  5. 文案：消息只有事项与条数，不含访客姓名 / 手机号（锁屏可见）；
//  6. 双厂商协议：企微 touser + | 与钉钉 userid_list + , 各自的参数名与请求体正确。

const (
	testWecomAppCorp  = "wwcorp1234567890"
	testWecomAppAgent = "1000002"
	testWecomAppSec   = "app-secret-value-123456"
	testDingCorp      = "dingapp0000000001"
	testDingAppAgent  = "3000003"
	testDingAppSec    = "ding-app-secret-789012"
	testFeishuAppID   = "cli_a1b2c3d4e5f6g7h8"
	testFeishuAppSec  = "feishu-app-secret-123456"
)

// stubWecomAppSend 把真实 HTTP 发送替换成记录器（与 stubWecomSend 同口径）。
type wecomAppSent struct {
	companyID int64
	provider  string
	corpID    string
	agentID   string
	userIDs   []string
	content   string
}

func stubWecomAppSend(t *testing.T, err error) *[]wecomAppSent {
	t.Helper()
	got := []wecomAppSent{}
	oldSend, oldInterval := sendDirectedApp, wecomMinInterval
	sendDirectedApp = func(companyID int64, provider, corpID, agentID, secret string, userIDs []string, content string) error {
		got = append(got, wecomAppSent{
			companyID: companyID, provider: provider, corpID: corpID, agentID: agentID,
			userIDs: append([]string{}, userIDs...), content: content,
		})
		return err
	}
	wecomMinInterval = 0
	t.Cleanup(func() {
		sendDirectedApp, wecomMinInterval = oldSend, oldInterval
		wecomGate.Lock()
		wecomGate.next = map[string]time.Time{}
		wecomGate.Unlock()
	})
	return &got
}

func seedWecomApp(t *testing.T, db *gorm.DB, companyID int64, enabled bool) {
	t.Helper()
	seedDirectedAppWithProvider(t, db, companyID, directedWecom, testWecomAppCorp, testWecomAppAgent, testWecomAppSec, enabled)
}

func seedDirectedAppWithProvider(t *testing.T, db *gorm.DB, companyID int64, provider, corpID, agentID, secret string, enabled bool) {
	t.Helper()
	enc, err := pii.Encrypt(secret)
	require.NoError(t, err)
	require.NoError(t, db.Create(&model.CompanyWecomApp{
		CompanyID: companyID, Provider: provider, CorpID: corpID, AgentID: agentID,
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
		{"provider": directedWecom, "corpId": "bad corp!", "agentId": testWecomAppAgent, "secret": testWecomAppSec},
		{"provider": directedWecom, "corpId": testWecomAppCorp, "agentId": "abc", "secret": testWecomAppSec},
		{"provider": directedWecom, "corpId": testWecomAppCorp, "agentId": testWecomAppAgent, "secret": "short"},
		{"provider": directedWecom, "corpId": testWecomAppCorp, "agentId": testWecomAppAgent},
	} {
		_, body = c.do("PUT", "/api/admin/wecom-app", bad, tok)
		require.EqualValues(t, 1, body["code"], "应拒绝：%v", bad)
	}

	// 跨企业成员映射必须拒绝
	_, body = c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{
		"provider":     directedWecom,
		"staffUserids": map[string]string{strconv.FormatInt(otherStaff, 10): "zhangsan"},
	}, tok)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "不属于当前企业")

	// 保存配置 + 成员映射：响应里绝不出现 secret 原文
	_, body = c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{
		"provider": directedWecom,
		"corpId":   testWecomAppCorp, "agentId": testWecomAppAgent, "secret": testWecomAppSec,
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
	require.Equal(t, "", d["employees"].([]interface{})[0].(map[string]interface{})["dingtalkUserid"])
	require.Equal(t, "wecom", d["provider"])
	require.Equal(t, "定向员工", d["employees"].([]interface{})[0].(map[string]interface{})["name"], "员工姓名密文列不能被破坏")

	// 库里必须是密文
	var row model.CompanyWecomApp
	require.NoError(t, db.Where("company_id = ?", 1).First(&row).Error)
	require.True(t, pii.IsEncrypted(row.SecretEnc))
	plain, err := pii.Decrypt(row.SecretEnc)
	require.NoError(t, err)
	require.Equal(t, testWecomAppSec, plain)

	// 只改开关（secret 留空）：不覆盖已存 secret
	_, body = c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{"provider": directedWecom, "enabled": false}, tok)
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
	old := sendDirectedApp
	sendDirectedApp = func(int64, string, string, string, string, []string, string) error {
		return wecomAppAPIError{Provider: directedWecom, Code: 60011, Msg: "no privilege"}
	}
	_, body = c.do("POST", "/api/admin/wecom-app/test", map[string]interface{}{"userid": "tester.wecom"}, tok)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "通讯录可见范围")
	require.NoError(t, db.Where("company_id = ?", 1).First(&row).Error)
	require.Contains(t, row.LastError, "通讯录可见范围")
	require.NotNil(t, row.LastErrorAt)
	sendDirectedApp = old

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
	m, ids, err := parseWecomUseridMap(map[string]string{"1": " zhang.san ", "2": ""}, directedWecom)
	require.NoError(t, err)
	require.Equal(t, map[int64]string{1: "zhang.san", 2: ""}, m)
	require.Len(t, ids, 2)
	_, _, err = parseWecomUseridMap(map[string]string{"1": "bad userid"}, directedWecom)
	require.Error(t, err)
	_, _, err = parseWecomUseridMap(map[string]string{"abc": "zhang.san"}, directedWecom)
	require.Error(t, err)

	require.Contains(t, wecomAppErrText(wecomAppAPIError{Provider: directedWecom, Code: 40001, Msg: "invalid"}), "Secret 无效")
	require.Contains(t, wecomAppErrText(wecomAppAPIError{Provider: directedWecom, Code: 81013, Msg: "denied"}), "可见范围")
	require.Contains(t, wecomAppErrText(wecomAppAPIError{Provider: directedWecom, Code: 99999, Msg: "other"}), "99999")
	require.Contains(t, wecomAppErrText(wecomAppAPIError{Provider: directedDingtalk, Code: 40001, Msg: "invalid"}), "AppKey / AppSecret")
	require.Contains(t, wecomAppErrText(wecomAppAPIError{Provider: directedDingtalk, Code: 60011, Msg: "denied"}), "可见范围")
	require.Contains(t, wecomAppErrText(wecomAppAPIError{Provider: directedDingtalk, Code: 99999, Msg: "other"}), "钉钉返回错误 99999")

	require.Equal(t, "wecom_userid", directedUseridColumn(directedWecom))
	require.Equal(t, "dingtalk_userid", directedUseridColumn(directedDingtalk))
	require.Equal(t, "feishu_userid", directedUseridColumn(directedFeishu))
	p, ok := validDirectedProvider("wecom")
	require.True(t, ok)
	require.Equal(t, directedWecom, p)
	p, ok = validDirectedProvider("feishu")
	require.True(t, ok)
	require.Equal(t, directedFeishu, p)
	_, ok = validDirectedProvider("")
	require.False(t, ok)
	_, ok = validDirectedProvider("slack")
	require.False(t, ok)
	require.Contains(t, wecomAppErrText(wecomAppAPIError{Provider: directedFeishu, Code: 10003, Msg: "invalid"}), "App ID / App Secret")
	require.Contains(t, wecomAppErrText(wecomAppAPIError{Provider: directedFeishu, Code: 99991663, Msg: "token"}), "access_token")
	require.Contains(t, wecomAppErrText(wecomAppAPIError{Provider: directedFeishu, Code: 230013, Msg: "denied"}), "可用范围")
	require.Contains(t, wecomAppErrText(wecomAppAPIError{Provider: directedFeishu, Code: 99999, Msg: "other"}), "飞书返回错误 99999")
	// 飞书凭据两件套即可完整，企微 / 钉钉仍需 AgentId
	require.True(t, directedCredentialComplete(&model.CompanyWecomApp{Provider: directedFeishu, CorpID: "cli_app", SecretEnc: "x"}))
	require.False(t, directedCredentialComplete(&model.CompanyWecomApp{Provider: directedFeishu, CorpID: "cli_app"}))
	require.False(t, directedCredentialComplete(&model.CompanyWecomApp{Provider: directedDingtalk, CorpID: "k", SecretEnc: "x"}))
	require.True(t, directedCredentialComplete(&model.CompanyWecomApp{Provider: directedWecom, CorpID: "c", AgentID: "1", SecretEnc: "x"}))

	// 缓存按企业失效：换凭据 / 解绑不能继续复用旧 token
	wecomAppTokenCache.invalidateCompany(98765)
	wecomAppTokenCache.Lock()
	wecomAppTokenCache.items["98765|wecom|corp|sec"] = wecomAppTokenEntry{Token: "old", Expires: time.Now().Add(time.Hour)}
	wecomAppTokenCache.items["11111|wecom|corp|sec"] = wecomAppTokenEntry{Token: "keep", Expires: time.Now().Add(time.Hour)}
	wecomAppTokenCache.Unlock()
	wecomAppTokenCache.invalidateCompany(98765)
	wecomAppTokenCache.Lock()
	_, gone := wecomAppTokenCache.items["98765|wecom|corp|sec"]
	_, kept := wecomAppTokenCache.items["11111|wecom|corp|sec"]
	wecomAppTokenCache.Unlock()
	require.False(t, gone)
	require.True(t, kept)
	delete(wecomAppTokenCache.items, "11111|wecom|corp|sec")
}

// 0104：企业微信 / 钉钉双厂商定向提醒。
func TestDirectedAppDingtalkCRUDAndDispatch(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	username := leadCompanyAdmin(t, db, 1, "dingtalk-boss")
	c := newTestClient(r, t)
	tok := leadLogin(t, c, username)
	staff := mkStatEmployee(t, db, 1, "钉钉员工", "经理", "13800003333")
	adminRow := model.Admin{}
	require.NoError(t, db.Where("username = ?", username).First(&adminRow).Error)

	// 非法厂商拒绝
	_, body := c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{
		"provider": "slack", "corpId": testDingCorp, "agentId": testDingAppAgent, "secret": testDingAppSec,
	}, tok)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "厂商不支持")

	// 首次配置钉钉：文案按 AppKey / AgentId / AppSecret，映射只写 dingtalk_userid
	_, body = c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{
		"provider": directedDingtalk,
		"corpId":   testDingCorp, "agentId": testDingAppAgent, "secret": testDingAppSec,
		"staffUserids": map[string]string{strconv.FormatInt(staff, 10): "ding.staff"},
		"adminUserids": map[string]string{strconv.FormatInt(adminRow.ID, 10): "ding.admin"},
	}, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	d := body["data"].(map[string]interface{})
	require.Equal(t, directedDingtalk, d["provider"])
	require.Equal(t, testDingCorp, d["corpId"])
	require.Equal(t, "ding****9012", d["secretMasked"])
	emp := d["employees"].([]interface{})[0].(map[string]interface{})
	require.Equal(t, "ding.staff", emp["dingtalkUserid"])
	require.Equal(t, "", emp["wecomUserid"])
	require.Equal(t, "钉钉员工", emp["name"])
	require.Equal(t, "ding.admin", d["admins"].([]interface{})[0].(map[string]interface{})["dingtalkUserid"])
	raw, _ := json.Marshal(body)
	require.NotContains(t, string(raw), testDingAppSec)

	var row model.CompanyWecomApp
	require.NoError(t, db.Where("company_id = ?", 1).First(&row).Error)
	require.Equal(t, directedDingtalk, row.Provider)
	require.True(t, pii.IsEncrypted(row.SecretEnc))
	plain, err := pii.Decrypt(row.SecretEnc)
	require.NoError(t, err)
	require.Equal(t, testDingAppSec, plain)

	// 两套 userid 共存且互不串用
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", staff).
		UpdateColumn("wecom_userid", "wecom.staff").Error)
	require.NoError(t, db.Model(&model.Admin{}).Where("id = ?", adminRow.ID).
		UpdateColumn("wecom_userid", "wecom.admin").Error)

	sent := stubWecomAppSend(t, nil)
	stubSubscribe(t, nil)
	dispatchAdminTodo(db, config.Config{}, adminTodoNotice{
		CompanyID: 1, Subject: "到点跟进", Summary: "2 条线索待跟进", Remark: "点开查看",
	})
	dispatchEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: staff, Subject: "收到新访客线索", Summary: "1条新线索", Remark: "点开查看",
	})
	require.Len(t, *sent, 2)
	require.Equal(t, directedDingtalk, (*sent)[0].provider)
	require.Equal(t, []string{"ding.admin"}, (*sent)[0].userIDs)
	require.Equal(t, directedDingtalk, (*sent)[1].provider)
	require.Equal(t, []string{"ding.staff"}, (*sent)[1].userIDs)
	require.Equal(t, testDingCorp, (*sent)[0].corpID)
	require.Equal(t, testDingAppAgent, (*sent)[1].agentID)
	require.Contains(t, (*sent)[1].content, "线索")
	require.NotContains(t, (*sent)[1].content, "13800003333")

	// 测试接口默认发给已绑定管理员的钉钉 userid
	*sent = (*sent)[:0]
	_, body = c.do("POST", "/api/admin/wecom-app/test", map[string]interface{}{}, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	require.Equal(t, []string{"ding.admin"}, (*sent)[0].userIDs)
	require.Contains(t, (*sent)[0].content, "钉钉企业内部应用")

	// 切回企微但不给齐凭据：拒绝，防止沿用钉钉凭据误发
	_, body = c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{"provider": directedWecom}, tok)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "同时填写")

	// 给齐企微凭据切换成功：provider 更新、发送结果清空
	_, body = c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{
		"provider": directedWecom,
		"corpId":   testWecomAppCorp, "agentId": testWecomAppAgent, "secret": testWecomAppSec,
	}, tok)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, directedWecom, body["data"].(map[string]interface{})["provider"])
	require.NoError(t, db.Where("company_id = ?", 1).First(&row).Error)
	require.Equal(t, directedWecom, row.Provider)
	require.Nil(t, row.LastOKAt)
	require.Equal(t, "", row.LastError)
	// 两套映射都还在
	require.Equal(t, "ding.staff", body["data"].(map[string]interface{})["employees"].([]interface{})[0].(map[string]interface{})["dingtalkUserid"])
	require.Equal(t, "wecom.staff", body["data"].(map[string]interface{})["employees"].([]interface{})[0].(map[string]interface{})["wecomUserid"])
}

func TestDirectedAppProtocolPayloads(t *testing.T) {
	oldWecomTok, oldWecomSend := wecomAppTokenEndpoint, wecomAppSendEndpoint
	oldDingTok, oldDingSend := dingtalkAppTokenEndpoint, dingtalkAppSendEndpoint
	wecomAppTokenCache.invalidateCompany(777)
	t.Cleanup(func() {
		wecomAppTokenEndpoint, wecomAppSendEndpoint = oldWecomTok, oldWecomSend
		dingtalkAppTokenEndpoint, dingtalkAppSendEndpoint = oldDingTok, oldDingSend
		wecomAppTokenCache.invalidateCompany(777)
	})

	var gotWecomQuery url.Values
	var gotWecomBody map[string]any
	wecom := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/gettoken" {
			gotWecomQuery = r.URL.Query()
			_, _ = io.WriteString(w, `{"errcode":0,"errmsg":"ok","access_token":"tok-wecom","expires_in":7200}`)
			return
		}
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &gotWecomBody)
		_, _ = io.WriteString(w, `{"errcode":0,"errmsg":"ok"}`)
	}))
	defer wecom.Close()
	wecomAppTokenEndpoint, wecomAppSendEndpoint = wecom.URL+"/gettoken", wecom.URL+"/send"

	var gotDingQuery url.Values
	var gotDingBody map[string]any
	ding := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/gettoken" {
			gotDingQuery = r.URL.Query()
			_, _ = io.WriteString(w, `{"errcode":0,"errmsg":"ok","access_token":"tok-ding","expires_in":7200}`)
			return
		}
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &gotDingBody)
		_, _ = io.WriteString(w, `{"errcode":0,"errmsg":"ok","task_id":1}`)
	}))
	defer ding.Close()
	dingtalkAppTokenEndpoint, dingtalkAppSendEndpoint = ding.URL+"/gettoken", ding.URL+"/asyncsend_v2"

	require.NoError(t, postDirectedAppMessage(777, directedWecom, testWecomAppCorp, testWecomAppAgent,
		testWecomAppSec, []string{"a", "b"}, "企微消息"))
	require.Equal(t, testWecomAppCorp, gotWecomQuery.Get("corpid"))
	require.Equal(t, testWecomAppSec, gotWecomQuery.Get("corpsecret"))
	require.Equal(t, "a|b", gotWecomBody["touser"])
	require.EqualValues(t, 1000002, gotWecomBody["agentid"])
	require.Equal(t, "企微消息", gotWecomBody["text"].(map[string]any)["content"])

	require.NoError(t, postDirectedAppMessage(777, directedDingtalk, testDingCorp, testDingAppAgent,
		testDingAppSec, []string{"d1", "d2"}, "钉钉消息"))
	require.Equal(t, testDingCorp, gotDingQuery.Get("appkey"))
	require.Equal(t, testDingAppSec, gotDingQuery.Get("appsecret"))
	require.EqualValues(t, 3000003, gotDingBody["agent_id"])
	require.Equal(t, "d1,d2", gotDingBody["userid_list"])
	require.Equal(t, "钉钉消息", gotDingBody["msg"].(map[string]any)["text"].(map[string]any)["content"])
}

// 0107：飞书自建应用定向提醒（两件套凭据、feishu_userid 独立映射、逐人单发协议）。
func TestDirectedAppFeishuCRUDAndDispatch(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	username := leadCompanyAdmin(t, db, 1, "feishu-boss")
	c := newTestClient(r, t)
	tok := leadLogin(t, c, username)
	staff := mkStatEmployee(t, db, 1, "飞书员工", "经理", "13800007777")
	decoy := mkStatEmployee(t, db, 1, "未绑定员工", "经理", "13800008888")
	adminRow := model.Admin{}
	require.NoError(t, db.Where("username = ?", username).First(&adminRow).Error)

	// 首次配置飞书：缺 Secret 或带 AgentId 一律拒绝
	_, body := c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{
		"provider": directedFeishu, "corpId": testFeishuAppID, "secret": testFeishuAppSec, "agentId": "3000003",
	}, tok)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "无需填写 AgentId")

	_, body = c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{
		"provider": directedFeishu, "corpId": testFeishuAppID,
	}, tok)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "App ID 与 App Secret")

	// 两件套齐全：保存成功，映射只写 feishu_userid，响应不含 secret 原文
	_, body = c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{
		"provider": directedFeishu, "corpId": testFeishuAppID, "secret": testFeishuAppSec,
		"staffUserids": map[string]string{strconv.FormatInt(staff, 10): "fs.staff"},
		"adminUserids": map[string]string{strconv.FormatInt(adminRow.ID, 10): "fs.admin"},
	}, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	d := body["data"].(map[string]interface{})
	require.Equal(t, directedFeishu, d["provider"])
	require.Equal(t, testFeishuAppID, d["corpId"])
	require.Equal(t, "", d["agentId"], "飞书没有 AgentId")
	require.Equal(t, "feis****3456", d["secretMasked"])
	emp := d["employees"].([]interface{})[0].(map[string]interface{})
	require.Equal(t, "fs.staff", emp["feishuUserid"])
	require.Equal(t, "", emp["wecomUserid"])
	require.Equal(t, "", emp["dingtalkUserid"])
	require.Equal(t, "飞书员工", emp["name"], "员工姓名密文列不能被破坏")
	require.Equal(t, "fs.admin", d["admins"].([]interface{})[0].(map[string]interface{})["feishuUserid"])
	raw, _ := json.Marshal(body)
	require.NotContains(t, string(raw), testFeishuAppSec)

	var row model.CompanyWecomApp
	require.NoError(t, db.Where("company_id = ?", 1).First(&row).Error)
	require.Equal(t, directedFeishu, row.Provider)
	require.Equal(t, "", row.AgentID)
	require.True(t, pii.IsEncrypted(row.SecretEnc))
	plain, err := pii.Decrypt(row.SecretEnc)
	require.NoError(t, err)
	require.Equal(t, testFeishuAppSec, plain)

	// 另两家映射共存且绝不串用
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", staff).
		Updates(map[string]any{"wecom_userid": "wecom.staff", "dingtalk_userid": "ding.staff"}).Error)
	require.NoError(t, db.Model(&model.Admin{}).Where("id = ?", adminRow.ID).
		Updates(map[string]any{"wecom_userid": "wecom.admin", "dingtalk_userid": "ding.admin"}).Error)

	sent := stubWecomAppSend(t, nil)
	stubSubscribe(t, nil)
	dispatchAdminTodo(db, config.Config{}, adminTodoNotice{
		CompanyID: 1, Subject: "到点跟进", Summary: "2 条线索待跟进", Remark: "点开查看",
	})
	dispatchEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: staff, Subject: "收到新访客线索", Summary: "1条新线索", Remark: "点开查看",
	})
	require.Len(t, *sent, 2)
	require.Equal(t, directedFeishu, (*sent)[0].provider)
	require.Equal(t, []string{"fs.admin"}, (*sent)[0].userIDs)
	require.Equal(t, directedFeishu, (*sent)[1].provider)
	require.Equal(t, []string{"fs.staff"}, (*sent)[1].userIDs)
	require.Equal(t, testFeishuAppID, (*sent)[0].corpID)
	require.Equal(t, "", (*sent)[1].agentID)
	require.Contains(t, (*sent)[1].content, "线索")
	require.NotContains(t, (*sent)[1].content, "13800007777")

	// 未绑定 feishu_userid 的员工不收（即使绑了企微 / 钉钉 userid）
	*sent = (*sent)[:0]
	dispatchEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: decoy, Subject: "收到新访客线索", Summary: "1条新线索", Remark: "点开查看",
	})
	require.Empty(t, *sent)

	// 测试接口默认发给已绑定管理员，文案标明飞书；提示里使用 user_id 称呼
	*sent = (*sent)[:0]
	_, body = c.do("POST", "/api/admin/wecom-app/test", map[string]interface{}{}, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	require.Equal(t, []string{"fs.admin"}, (*sent)[0].userIDs)
	require.Contains(t, (*sent)[0].content, "飞书自建应用")
	require.Contains(t, body["data"].(map[string]interface{})["provider"], "feishu")

	// 切到钉钉但不给齐三件套：拒绝
	_, body = c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{"provider": directedDingtalk}, tok)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "AppKey、AgentId 与 AppSecret")

	// 给齐钉钉凭据切换成功；飞书映射保留
	_, body = c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{
		"provider": directedDingtalk, "corpId": testDingCorp, "agentId": testDingAppAgent, "secret": testDingAppSec,
	}, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	require.Equal(t, directedDingtalk, body["data"].(map[string]interface{})["provider"])
	require.Equal(t, "fs.staff", body["data"].(map[string]interface{})["employees"].([]interface{})[0].(map[string]interface{})["feishuUserid"])
	require.NoError(t, db.Where("company_id = ?", 1).First(&row).Error)
	require.Equal(t, testDingAppAgent, row.AgentID)
	require.Nil(t, row.LastOKAt)

	// 切回飞书：两件套即可，旧 AgentId 必须被清空，不残留钉钉值
	_, body = c.do("PUT", "/api/admin/wecom-app", map[string]interface{}{
		"provider": directedFeishu, "corpId": testFeishuAppID, "secret": testFeishuAppSec,
	}, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	require.Equal(t, "", body["data"].(map[string]interface{})["agentId"])
	require.NoError(t, db.Where("company_id = ?", 1).First(&row).Error)
	require.Equal(t, directedFeishu, row.Provider)
	require.Equal(t, "", row.AgentID, "切到飞书不能残留上一家厂商的 AgentId")
}

func TestDirectedAppFeishuProtocolPayloads(t *testing.T) {
	oldTok, oldSend := feishuAppTokenEndpoint, feishuAppSendEndpoint
	wecomAppTokenCache.invalidateCompany(778)
	t.Cleanup(func() {
		feishuAppTokenEndpoint, feishuAppSendEndpoint = oldTok, oldSend
		wecomAppTokenCache.invalidateCompany(778)
	})

	var mu sync.Mutex
	tokenCalls := 0
	var gotTokenBody map[string]any
	var gotTokenMethod string
	var sendAuths []string
	var sendQueries []url.Values
	var sendBodies []map[string]any
	invalidOnce := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/token" {
			mu.Lock()
			tokenCalls++
			gotTokenMethod = r.Method
			body, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(body, &gotTokenBody)
			mu.Unlock()
			_, _ = io.WriteString(w, `{"code":0,"msg":"ok","tenant_access_token":"tok-feishu","expire":7200}`)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		sendAuths = append(sendAuths, r.Header.Get("Authorization"))
		sendQueries = append(sendQueries, r.URL.Query())
		body, _ := io.ReadAll(r.Body)
		var parsed map[string]any
		_ = json.Unmarshal(body, &parsed)
		sendBodies = append(sendBodies, parsed)
		if invalidOnce {
			invalidOnce = false
			_, _ = io.WriteString(w, `{"code":99991663,"msg":"invalid token"}`)
			return
		}
		_, _ = io.WriteString(w, `{"code":0,"msg":"success","data":{"message_id":"om_1"}}`)
	}))
	defer srv.Close()
	feishuAppTokenEndpoint, feishuAppSendEndpoint = srv.URL+"/token", srv.URL+"/messages"

	require.NoError(t, postDirectedAppMessage(778, directedFeishu, testFeishuAppID, "",
		testFeishuAppSec, []string{"fs.u1", "fs.u2"}, "飞书消息"))

	mu.Lock()
	defer mu.Unlock()
	// token 失效自动清缓存重取一次：初始 1 次 + 重取 1 次
	require.Equal(t, 2, tokenCalls)
	require.Equal(t, http.MethodPost, gotTokenMethod)
	require.Equal(t, testFeishuAppID, gotTokenBody["app_id"])
	require.Equal(t, testFeishuAppSec, gotTokenBody["app_secret"])

	// 第一次发送遇 token 失效，重取后重发同一条，再发第二条：共 3 次请求
	require.Len(t, sendBodies, 3)
	require.Equal(t, "user_id", sendQueries[0].Get("receive_id_type"))
	require.Equal(t, "Bearer tok-feishu", sendAuths[0])
	require.Equal(t, "fs.u1", sendBodies[0]["receive_id"])
	require.Equal(t, "fs.u1", sendBodies[1]["receive_id"])
	require.Equal(t, "fs.u2", sendBodies[2]["receive_id"])
	require.Equal(t, "text", sendBodies[0]["msg_type"])
	contentStr, ok := sendBodies[0]["content"].(string)
	require.True(t, ok, "飞书 content 必须是 JSON 字符串")
	var contentObj map[string]string
	require.NoError(t, json.Unmarshal([]byte(contentStr), &contentObj))
	require.Equal(t, "飞书消息", contentObj["text"])

	require.True(t, isFeishuTokenErr(wecomAppAPIError{Provider: directedFeishu, Code: 99991663}))
	require.False(t, isFeishuTokenErr(wecomAppAPIError{Provider: directedFeishu, Code: 230013}))
	require.True(t, isTransientNotifyErr(wecomAppAPIError{Provider: directedFeishu, Code: 11232}))
	require.True(t, isTransientNotifyErr(wecomAppAPIError{Provider: directedFeishu, Code: 99991400}))
	require.False(t, isTransientNotifyErr(wecomAppAPIError{Provider: directedFeishu, Code: 99991663}))
}
