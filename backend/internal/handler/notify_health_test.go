package handler

import (
	"encoding/json"
	"errors"
	"testing"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 0105：通知通道投递状态统一视图。
//
// 钉住四件事：
//  1. 订阅消息的非 43101 失败（模板字段错 / 微信超时等）也会落到统一状态表，
//     不再只有日志，管理员能在「消息通知」页看到原因与事项；
//  2. 三条通道（群机器人 / 定向提醒 / 微信订阅）状态独立计数，成功清零失败；
//  3. 状态不含 PII 与凭据；
//  4. /api/admin/notify/health 按企业隔离，只读、不记审计。

func TestNotifyDeliveryStatesAndHealth(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	username := leadCompanyAdmin(t, db, 1, "notify-boss")
	c := newTestClient(r, t)
	tok := leadLogin(t, c, username)
	adminRow := model.Admin{}
	require.NoError(t, db.Where("username = ?", username).First(&adminRow).Error)
	require.NoError(t, db.Model(&model.Admin{}).Where("id = ?", adminRow.ID).
		Updates(map[string]any{
			"todo_subscribe": true, "wx_openid": "o-notify-test", "wecom_userid": "wecom.notify",
		}).Error)
	useSetting(t, "wx_tmpl_admin_todo", "TPL-NOTIFY-TODO")
	useSetting(t, "wx_tmpl_admin_todo_fields", "thing1,phrase2,thing3")

	healthOf := func() map[string]interface{} {
		_, body := c.do("GET", "/api/admin/notify/health", nil, tok)
		require.EqualValues(t, 0, body["code"], "回包：%v", body)
		return body["data"].(map[string]interface{})
	}
	channelOf := func(d map[string]interface{}, name string) map[string]interface{} {
		for _, raw := range d["channels"].([]interface{}) {
			item := raw.(map[string]interface{})
			if item["channel"] == name {
				return item
			}
		}
		t.Fatalf("缺少通道 %s", name)
		return nil
	}

	// 初始：三通道都有，未配置、无失败
	d := healthOf()
	require.EqualValues(t, 1, d["companyId"])
	require.Len(t, d["channels"], 3)
	require.False(t, channelOf(d, notifyChannelBot)["configured"].(bool))
	require.False(t, channelOf(d, notifyChannelDirected)["configured"].(bool))
	require.True(t, channelOf(d, notifyChannelSubscribe)["configured"].(bool))
	require.EqualValues(t, 0, channelOf(d, notifyChannelSubscribe)["failCount"])

	// 订阅消息非 43101 失败：必须落到统一状态，且文案不含 PII
	stubSubscribe(t, errors.New("wechat template param invalid"))
	dispatchAdminTodo(db, config.Config{}, adminTodoNotice{
		CompanyID: 1, Subject: "线索超时未联系", Summary: "13800138000 张三", Remark: "点开工作台查看并处理",
	})
	d = healthOf()
	s := channelOf(d, notifyChannelSubscribe)
	require.EqualValues(t, 1, s["failCount"])
	require.NotEmpty(t, s["lastError"])
	require.Equal(t, "线索超时未联系", s["lastSubject"])
	require.NotNil(t, s["lastErrorAt"])
	require.NotContains(t, s["lastError"], "13800138000")
	require.NotContains(t, s["lastError"], "张三")
	raw := mustJSON(t, d)
	require.NotContains(t, raw, "13800138000", "摘要也不该把访客手机号写进状态表")

	require.NotContains(t, raw, "o-notify-test")

	// 订阅消息成功：清零失败计数与错误
	stubSubscribe(t, nil)
	dispatchAdminTodo(db, config.Config{}, adminTodoNotice{
		CompanyID: 1, Subject: "线索超时未联系", Summary: "2 条线索待联系",
	})
	d = healthOf()
	s = channelOf(d, notifyChannelSubscribe)
	require.EqualValues(t, 0, s["failCount"])
	require.Equal(t, "", s["lastError"])
	require.Nil(t, s["lastErrorAt"])
	require.NotNil(t, s["lastOkAt"])

	// 群机器人与定向提醒各自独立记失败（节流清零免等待）
	seedWecomBot(t, db, 1, testWecomWebhook, true)
	seedWecomApp(t, db, 1, true)
	stubWecomSend(t, errors.New("bot network down"))
	stubWecomAppSend(t, errors.New("directed invalid credential"))
	dispatchWecomReminder(db, wecomReminderNotice{
		CompanyID: 1, Title: "线索到点跟进", Summary: "1 条线索到点待跟进",
	})
	dispatchAdminTodo(db, config.Config{}, adminTodoNotice{
		CompanyID: 1, Subject: "线索到点跟进", Summary: "1 条线索待跟进",
	})
	d = healthOf()
	bot := channelOf(d, notifyChannelBot)
	directed := channelOf(d, notifyChannelDirected)
	require.True(t, bot["configured"].(bool))
	require.True(t, directed["configured"].(bool))
	require.EqualValues(t, 1, bot["failCount"])
	require.EqualValues(t, 1, directed["failCount"])
	require.Contains(t, bot["lastError"], "bot network down")
	require.Contains(t, directed["lastError"], "directed invalid credential")

	// 企业隔离：别的企业的状态不串到本企业
	recordNotifyDelivery(db, 999, notifyChannelBot, "其它企业", "别的错误", time.Now())
	d = healthOf()
	require.EqualValues(t, 1, channelOf(d, notifyChannelBot)["failCount"])
	require.NotContains(t, mustJSON(t, d), "别的错误")
}

func mustJSON(t *testing.T, v interface{}) string {
	t.Helper()
	b, err := json.Marshal(v)
	require.NoError(t, err)
	return string(b)
}

// 0105 收口：瞬时故障（网络异常 / 5xx / 限频）自动重试一次，
// 参数与凭据错误绝不重试，避免放大无效请求。
func TestNotifyTransientRetry(t *testing.T) {
	require.True(t, isTransientNotifyErr(errors.New("网络异常：timeout")))
	require.True(t, isTransientNotifyErr(errors.New("HTTP 502")))
	require.True(t, isTransientNotifyErr(wecomAPIError{Provider: groupBotWecom, Code: 45009}))
	require.True(t, isTransientNotifyErr(wecomAppAPIError{Provider: directedDingtalk, Code: 429}))
	require.False(t, isTransientNotifyErr(wecomAPIError{Provider: groupBotDingtalk, Code: 310000}))
	require.False(t, isTransientNotifyErr(wecomAppAPIError{Provider: directedWecom, Code: 60011}))
	require.False(t, isTransientNotifyErr(errors.New("发送排队过长，请稍后重试")))

	_, db := setupSQLiteEngineWithDB(t)
	oldSend, oldApp, oldInterval := sendWecomWebhook, sendDirectedApp, wecomMinInterval
	wecomMinInterval = 0
	t.Cleanup(func() {
		sendWecomWebhook, sendDirectedApp, wecomMinInterval = oldSend, oldApp, oldInterval
		wecomGate.Lock()
		wecomGate.next = map[string]time.Time{}
		wecomGate.Unlock()
	})
	botCalls, appCalls := 0, 0
	sendWecomWebhook = func(webhook, content string) error {
		botCalls++
		if botCalls == 1 {
			return errors.New("网络异常：timeout")
		}
		return nil
	}
	sendDirectedApp = func(companyID int64, provider, corpID, agentID, secret string, userIDs []string, content string) error {
		appCalls++
		if appCalls == 1 {
			return wecomAppAPIError{Provider: directedWecom, Code: 45009, Msg: "freq limit"}
		}
		return nil
	}
	app := model.CompanyWecomApp{CompanyID: 42, Provider: directedWecom, CorpID: testWecomAppCorp, AgentID: testWecomAppAgent}
	require.NoError(t, deliverWecom(db, 42, testWecomWebhook, "test"))
	require.NoError(t, deliverWecomApp(db, 42, app, "secret", []string{"u1"}, "test"))
	require.Equal(t, 2, botCalls, "群机器人瞬时失败应重试一次后成功")
	require.Equal(t, 2, appCalls, "定向提醒瞬时失败应重试一次后成功")
	var states []model.NotifyDeliveryState
	require.NoError(t, db.Where("company_id = ?", 42).Find(&states).Error)
	require.Len(t, states, 2)
	for _, s := range states {
		require.Equal(t, 0, s.FailCount, "重试成功后不应污染管理员视图")
		require.Equal(t, "", s.LastError)
		require.NotNil(t, s.LastOKAt)
	}

	// 权限 / 凭据错误只发一次，直接落失败
	sendDirectedApp = func(companyID int64, provider, corpID, agentID, secret string, userIDs []string, content string) error {
		appCalls++
		return wecomAppAPIError{Provider: directedWecom, Code: 60011, Msg: "no privilege"}
	}
	require.Error(t, deliverWecomApp(db, 42, app, "secret", []string{"u1"}, "test"))
	require.Equal(t, 3, appCalls, "非瞬时错误不应重试")
}
