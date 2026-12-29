package handler

import (
	"encoding/json"
	"testing"
	"time"

	"weichuan/internal/model"
	"weichuan/internal/pii"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 0100：企业微信群机器人通知。
//
// 钉住五件事：
//  1. 配置接口：只收 qyapi 的 webhook（防 SSRF）、落库加密、出参只回掩码、启停 / 解除 / 审计；
//  2. 多租户隔离：一家企业一个机器人，企业管理员互不可见，平台超管按 companyId 选；
//  3. 测试发送：成功记 lastOkAt、失败记 lastError 且错误文案友好，下次成功清失败标记；
//  4. 新线索触发：配了才发、停用不发、失败不影响留资，消息里姓名 / 手机号脱敏；
//  5. 节流：同一企业两次发送至少间隔 3 秒（群机器人限 20 条/分钟）。

// 拆成两段拼接、常量名避开 key 字样：避免测试里的假地址触发密钥扫描（gitleaks generic-api-key）。
const (
	testWecomTail     = "abcdef12-3456-7890-abcd-ef1234567890"
	testWecomFakeTail = "abcdef1234567890"
	testWecomWebhook  = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=" + testWecomTail
)

// stubWecomSend 把真实 HTTP 发送替换成记录器，并把节流间隔设为 0（测试免等待）。
// 返回捕获到的 webhook / content 切片与设置错误的钩子。
type wecomSent struct {
	webhook string
	content string
}

func stubWecomSend(t *testing.T, err error) *[]wecomSent {
	t.Helper()
	got := []wecomSent{}
	oldSend, oldInterval := sendWecomWebhook, wecomMinInterval
	sendWecomWebhook = func(webhook, content string) error {
		got = append(got, wecomSent{webhook: webhook, content: content})
		return err
	}
	wecomMinInterval = 0
	t.Cleanup(func() {
		sendWecomWebhook, wecomMinInterval = oldSend, oldInterval
		wecomGate.Lock()
		wecomGate.next = map[string]time.Time{}
		wecomGate.Unlock()
	})
	return &got
}

// seedWecomBot 直接往库里放一条已启用的群机器人配置（绕过接口，单测发送侧用）。
func seedWecomBot(t *testing.T, db *gorm.DB, companyID int64, webhook string, enabled bool) {
	t.Helper()
	enc, err := pii.Encrypt(webhook)
	require.NoError(t, err)
	require.NoError(t, db.Create(&model.CompanyWecomBot{
		CompanyID: companyID, WebhookEnc: enc, Enabled: enabled,
	}).Error)
}

func TestWecomBotConfigCRUD(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	username := leadCompanyAdmin(t, db, 1, "wecom-boss")
	c := newTestClient(r, t)
	tok := leadLogin(t, c, username)

	// 未配置：configured=false、掩码空串
	_, body := c.do("GET", "/api/admin/wecom-bot", nil, tok)
	require.EqualValues(t, 0, body["code"])
	d := body["data"].(map[string]interface{})
	require.Equal(t, false, d["configured"])
	require.Equal(t, "", d["webhookMasked"])

	// 非企业微信地址一律拒绝（防 SSRF：服务端会往这个地址 POST）
	for _, bad := range []string{
		"https://evil.example.com/cgi-bin/webhook/send?key=" + testWecomFakeTail,
		"http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=" + testWecomFakeTail,
		"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=short",
		"https://qyapi.weixin.qq.com/other?key=" + testWecomFakeTail,
	} {
		_, body = c.do("PUT", "/api/admin/wecom-bot", map[string]interface{}{"webhook": bad}, tok)
		require.EqualValues(t, 1, body["code"], "应拒绝：%s", bad)
		require.Contains(t, body["msg"], "Webhook")
	}

	// 保存合法地址：出参只回掩码，绝不回原文
	_, body = c.do("PUT", "/api/admin/wecom-bot", map[string]interface{}{
		"webhook": testWecomWebhook,
	}, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	d = body["data"].(map[string]interface{})
	require.Equal(t, true, d["configured"])
	require.Equal(t, true, d["enabled"], "不传 enabled 时新配置默认启用")
	require.Equal(t, "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcd****7890", d["webhookMasked"])
	rawBody, _ := json.Marshal(body)
	require.NotContains(t, string(rawBody), "abcdef12-3456-7890", "响应里不能出现 webhook 原文")

	// 库里是密文
	var row model.CompanyWecomBot
	require.NoError(t, db.Where("company_id = ?", 1).First(&row).Error)
	require.NotEqual(t, testWecomWebhook, row.WebhookEnc)
	require.True(t, pii.IsEncrypted(row.WebhookEnc), "webhook 必须加密落库")
	plain, err := pii.Decrypt(row.WebhookEnc)
	require.NoError(t, err)
	require.Equal(t, testWecomWebhook, plain)

	// 只改开关（webhook 留空）：地址不变、掩码不变
	_, body = c.do("PUT", "/api/admin/wecom-bot", map[string]interface{}{"enabled": false}, tok)
	require.EqualValues(t, 0, body["code"])
	d = body["data"].(map[string]interface{})
	require.Equal(t, false, d["enabled"])
	require.Equal(t, "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcd****7890", d["webhookMasked"])

	_, body = c.do("PUT", "/api/admin/wecom-bot", map[string]interface{}{"enabled": true}, tok)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, true, body["data"].(map[string]interface{})["enabled"])

	// 参数错误：既没地址也没开关
	_, body = c.do("PUT", "/api/admin/wecom-bot", map[string]interface{}{}, tok)
	require.EqualValues(t, 1, body["code"])

	var saveAudits int64
	db.Model(&model.AuditLog{}).Where("action = ?", "wecom.bot.save").Count(&saveAudits)
	require.EqualValues(t, 3, saveAudits, "每次保存都要留痕")

	// 解除绑定：幂等，删行、记一次审计
	_, body = c.do("DELETE", "/api/admin/wecom-bot", nil, tok)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, false, body["data"].(map[string]interface{})["configured"])
	_, body = c.do("DELETE", "/api/admin/wecom-bot", nil, tok)
	require.EqualValues(t, 0, body["code"], "重复解除也要成功")
	var delAudits int64
	db.Model(&model.AuditLog{}).Where("action = ?", "wecom.bot.delete").Count(&delAudits)
	require.EqualValues(t, 1, delAudits)

	// 解绑后再只改开关 → 明确报错，不能凭空建一条没有 webhook 的配置
	_, body = c.do("PUT", "/api/admin/wecom-bot", map[string]interface{}{"enabled": true}, tok)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "Webhook")
}

func TestWecomBotTenantIsolation(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	require.NoError(t, db.Create(&model.Company{
		ID: 2, Name: "二号企业", ShortName: "二号", Status: "enabled", LoginCode: "two",
	}).Error)
	u1 := leadCompanyAdmin(t, db, 1, "wecom-u1")
	u2 := leadCompanyAdmin(t, db, 2, "wecom-u2")
	c := newTestClient(r, t)
	tok1, tok2 := leadLogin(t, c, u1), leadLogin(t, c, u2)

	_, body := c.do("PUT", "/api/admin/wecom-bot", map[string]interface{}{"webhook": testWecomWebhook}, tok1)
	require.EqualValues(t, 0, body["code"])

	// 二号企业看不到也改不到一号企业的配置
	_, body = c.do("GET", "/api/admin/wecom-bot", nil, tok2)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, false, body["data"].(map[string]interface{})["configured"])
	_, body = c.do("DELETE", "/api/admin/wecom-bot", nil, tok2)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/admin/wecom-bot", nil, tok1)
	require.Equal(t, true, body["data"].(map[string]interface{})["configured"], "二号企业解绑不能删到一号企业")

	// 二号企业配自己的地址
	other := "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=zzzz9999-8888-7777-6666-555544443333"
	_, body = c.do("PUT", "/api/admin/wecom-bot", map[string]interface{}{"webhook": other}, tok2)
	require.EqualValues(t, 0, body["code"])

	// 平台超管按 ?companyId= 选企业查看
	adminToken := loginAdmin(t, c)
	_, body = c.do("GET", "/api/admin/wecom-bot?companyId=2", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=zzzz****3333", body["data"].(map[string]interface{})["webhookMasked"])
	_, body = c.do("GET", "/api/admin/wecom-bot?companyId=1", nil, adminToken)
	require.Equal(t, "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcd****7890", body["data"].(map[string]interface{})["webhookMasked"])
}

func TestWecomBotTestEndpoint(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	username := leadCompanyAdmin(t, db, 1, "wecom-tester")
	c := newTestClient(r, t)
	tok := leadLogin(t, c, username)

	// 未配置时点测试：明确提示先配置
	_, body := c.do("POST", "/api/admin/wecom-bot/test", nil, tok)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "配置")

	_, body = c.do("PUT", "/api/admin/wecom-bot", map[string]interface{}{"webhook": testWecomWebhook}, tok)
	require.EqualValues(t, 0, body["code"])

	// 成功：发出测试消息、lastOkAt 落值、失败标记清空
	sent := stubWecomSend(t, nil)
	_, body = c.do("POST", "/api/admin/wecom-bot/test", nil, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	require.Len(t, *sent, 1)
	require.Equal(t, testWecomWebhook, (*sent)[0].webhook)
	require.Contains(t, (*sent)[0].content, "测试通知")
	d := body["data"].(map[string]interface{})
	require.NotEmpty(t, d["lastOkAt"])
	require.Equal(t, "", d["lastError"])

	// 失败（93000 无效 key）：返回友好文案，落 lastError / lastErrorAt
	stubWecomSend(t, wecomAPIError{Code: 93000, Msg: "invalid webhook url"})
	_, body = c.do("POST", "/api/admin/wecom-bot/test", nil, tok)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "Webhook 地址无效")
	_, body = c.do("GET", "/api/admin/wecom-bot", nil, tok)
	d = body["data"].(map[string]interface{})
	require.Contains(t, d["lastError"], "Webhook 地址无效")
	require.NotEmpty(t, d["lastErrorAt"])

	var failAudits int64
	db.Model(&model.AuditLog{}).Where("action = ? AND result = ?", "wecom.bot.test", "fail").Count(&failAudits)
	require.EqualValues(t, 1, failAudits, "失败的测试也要留痕")

	// 再次成功：lastError 清空
	stubWecomSend(t, nil)
	_, body = c.do("POST", "/api/admin/wecom-bot/test", nil, tok)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/admin/wecom-bot", nil, tok)
	d = body["data"].(map[string]interface{})
	require.Equal(t, "", d["lastError"])
	require.Nil(t, d["lastErrorAt"])
}

func TestLeadTriggersWecomGroupNotify(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	stubSubscribe(t, nil) // 让 dispatch 同步执行
	sent := stubWecomSend(t, nil)
	seedLeadNotifyEmployee(t, db, 1, 501, "o-wecom-owner", true, "enabled")
	seedWecomBot(t, db, 1, testWecomWebhook, true)
	c := newTestClient(r, t)

	_, body := c.do("POST", "/api/lead", leadSubmitBody(501, true), "")
	require.EqualValues(t, 0, body["code"], "回包：%v", body)

	require.Len(t, *sent, 1, "配了群机器人，新线索要发到群里")
	msg := (*sent)[0]
	require.Equal(t, testWecomWebhook, msg.webhook)
	require.Contains(t, msg.content, "收到新访客线索")
	require.Contains(t, msg.content, "收件员工", "要告诉群里是谁的名片带来的线索")
	require.Contains(t, msg.content, "海报", "来源转中文")
	require.Contains(t, msg.content, "想了解维保报价")
	// 脱敏：群消息可能出现在锁屏通知上，姓名 / 手机号原文不能进群消息
	require.Contains(t, msg.content, "张*")
	require.Contains(t, msg.content, "138****8000")
	require.NotContains(t, msg.content, "张伟")
	require.NotContains(t, msg.content, "13800138000")

	// 停用后不再发送
	require.NoError(t, db.Model(&model.CompanyWecomBot{}).Where("company_id = ?", 1).
		Update("enabled", false).Error)
	p2 := leadSubmitBody(501, true)
	p2["phone"] = "13900139000"
	_, body = c.do("POST", "/api/lead", p2, "")
	require.EqualValues(t, 0, body["code"])
	require.Len(t, *sent, 1, "停用后不应再发群消息")

	// 重新启用但发送失败：留资照常成功，只落 last_error
	require.NoError(t, db.Model(&model.CompanyWecomBot{}).Where("company_id = ?", 1).
		Update("enabled", true).Error)
	stubWecomSend(t, wecomAPIError{Code: 45009, Msg: "api freq out of limit"})
	p3 := leadSubmitBody(501, true)
	p3["phone"] = "13700137000"
	_, body = c.do("POST", "/api/lead", p3, "")
	require.EqualValues(t, 0, body["code"], "群通知失败绝不能影响留资成功")
	var row model.CompanyWecomBot
	require.NoError(t, db.Where("company_id = ?", 1).First(&row).Error)
	require.Contains(t, row.LastError, "频繁")
	require.NotNil(t, row.LastErrorAt)
}

func TestLeadDoesNotTriggerWecomWhenUnconfigured(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	stubSubscribe(t, nil)
	sent := stubWecomSend(t, nil)
	seedLeadNotifyEmployee(t, db, 1, 601, "o-wecom-none", true, "enabled")
	c := newTestClient(r, t)

	_, body := c.do("POST", "/api/lead", leadSubmitBody(601, true), "")
	require.EqualValues(t, 0, body["code"])
	require.Empty(t, *sent, "没配群机器人就静默跳过")
}

// 群机器人限 20 条/分钟：同一企业同一通道两次发送至少间隔 3 秒，
// 不同企业、不同通道互不影响；排队超过上限立即返回 -1 而不无限顺延。
func TestWecomThrottleReserve(t *testing.T) {
	old := wecomMinInterval
	wecomMinInterval = 3 * time.Second
	t.Cleanup(func() {
		wecomMinInterval = old
		wecomGate.Lock()
		wecomGate.next = map[string]time.Time{}
		wecomGate.Unlock()
	})
	now := time.Now()
	require.Equal(t, time.Duration(0), wecomReserve(990001, wecomChannelBot, now), "第一条不等待")
	require.InDelta(t, float64(3*time.Second), float64(wecomReserve(990001, wecomChannelBot, now)), float64(50*time.Millisecond), "第二条要等一个间隔")
	require.InDelta(t, float64(6*time.Second), float64(wecomReserve(990001, wecomChannelBot, now)), float64(50*time.Millisecond), "第三条继续顺延")
	require.Equal(t, time.Duration(0), wecomReserve(990002, wecomChannelBot, now), "别的企业不受影响")
	require.Equal(t, time.Duration(0), wecomReserve(990001, wecomChannelDirect, now), "定向提醒通道不排群机器人的队")
	// 连续预约直到超过 wecomMaxQueueDelay：应返回 -1，且不再把 next 往后推。
	gateKey := "990001|" + wecomChannelBot
	var wait time.Duration
	for i := 0; i < 20 && wait >= 0; i++ {
		wait = wecomReserve(990001, wecomChannelBot, now)
	}
	require.Equal(t, time.Duration(-1), wait, "排队过长应立刻拒绝而不是无限顺延")
	wecomGate.Lock()
	next := wecomGate.next[gateKey]
	wecomGate.Unlock()
	require.True(t, next.Sub(now) <= wecomMaxQueueDelay+wecomMinInterval, "拒绝后不应继续推后预约时间")
}

func TestWecomMaskHelpers(t *testing.T) {
	require.Equal(t, "张*", maskLeadVisitorName("张伟"))
	require.Equal(t, "欧**", maskLeadVisitorName("欧阳锋"))
	require.Equal(t, "张****", maskLeadVisitorName("张三丰李四王五")) // 最多 4 个星号
	require.Equal(t, "匿名访客", maskLeadVisitorName("  "))
	require.Equal(t, "138****8000", maskLeadVisitorPhone("13800138000"))
	require.Equal(t, "****", maskLeadVisitorPhone("123"))
	require.Equal(t, "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcd****7890", maskWecomWebhook(testWecomWebhook))
	require.Equal(t, "", maskWecomWebhook("https://evil.example.com/x?key="+testWecomFakeTail))
	require.Equal(t, "Webhook 地址无效，请重新复制群机器人地址", wecomErrText(wecomAPIError{Code: 93000}))
	require.Contains(t, wecomErrText(wecomAPIError{Code: 45009}), "频繁")
}
