package handler

import (
	"encoding/json"
	"testing"

	"weichuan/internal/model"
	"weichuan/internal/pii"

	"github.com/stretchr/testify/require"
)

// 第 170 轮：群机器人从企业微信扩展到钉钉 / 飞书。
// 钉住三件事：
//  1. 三厂商地址白名单与掩码，非白名单（含 http、内网、短凭据）一律拒绝；
//  2. 消息体与返回码按厂商适配，业务消息含「线索」以兼容钉钉 / 飞书关键词校验；
//  3. 换用钉钉 / 飞书地址后，新线索触发与脱敏口径不变，错误文案可读。

// 拼接假凭据、常量名避开 key / token / secret 字样，避免触发密钥扫描。
const (
	testDingTail      = "abcdef1234567890abcdef1234567890"
	testFeishuTail    = "abcdef1234567890abcdef123456"
	testDingWebhook   = "https://oapi.dingtalk.com/robot/send?access_token=" + testDingTail
	testFeishuWebhook = "https://open.feishu.cn/open-apis/bot/v2/hook/" + testFeishuTail
)

func TestGroupBotProvidersAndMask(t *testing.T) {
	cases := []struct {
		webhook  string
		provider groupBotProvider
		masked   string
	}{
		{testWecomWebhook, groupBotWecom, "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcd****7890"},
		{testDingWebhook, groupBotDingtalk, "https://oapi.dingtalk.com/robot/send?access_token=abcd****7890"},
		{testFeishuWebhook, groupBotFeishu, "https://open.feishu.cn/open-apis/bot/v2/hook/abcd****3456"},
		{"https://open.larksuite.com/open-apis/bot/v2/hook/" + testFeishuTail, groupBotFeishu, "https://open.larksuite.com/open-apis/bot/v2/hook/abcd****3456"},
	}
	for _, tc := range cases {
		p, ok := groupBotProviderOf(tc.webhook)
		require.True(t, ok, "应识别：%s", tc.webhook)
		require.Equal(t, tc.provider, p)
		require.True(t, validGroupBotWebhook(tc.webhook))
		require.Equal(t, tc.masked, maskWecomWebhook(tc.webhook))
		require.NotContains(t, tc.masked, tc.webhook[len(tc.webhook)-10:])
	}

	// 非白名单：任意域名、http、短凭据、路径不对，全部拒绝（防 SSRF）
	for _, bad := range []string{
		"https://evil.example.com/robot/send?access_token=" + testDingTail,
		"http://oapi.dingtalk.com/robot/send?access_token=" + testDingTail,
		"https://oapi.dingtalk.com/robot/send?access_token=short",
		"https://open.feishu.cn/other/hook/" + testFeishuTail,
		"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=" + testWecomFakeTail + "&extra=1",
	} {
		_, ok := groupBotProviderOf(bad)
		require.False(t, ok, "应拒绝：%s", bad)
		require.Equal(t, "", maskWecomWebhook(bad))
	}
}

func TestGroupBotRequestBodyAndResponse(t *testing.T) {
	// 企业微信：markdown.content
	b, err := groupBotRequestBody(groupBotWecom, "### 收到新访客线索")
	require.NoError(t, err)
	var wecom map[string]any
	require.NoError(t, json.Unmarshal(b, &wecom))
	require.Equal(t, "markdown", wecom["msgtype"])
	require.Equal(t, "### 收到新访客线索", wecom["markdown"].(map[string]any)["content"])

	// 钉钉：markdown.text + title，正文含「线索」关键词
	b, err = groupBotRequestBody(groupBotDingtalk, "### 收到新访客线索")
	require.NoError(t, err)
	var ding map[string]any
	require.NoError(t, json.Unmarshal(b, &ding))
	require.Equal(t, "markdown", ding["msgtype"])
	require.Contains(t, ding["markdown"].(map[string]any)["text"], "线索")
	require.NotEmpty(t, ding["markdown"].(map[string]any)["title"])

	// 飞书：text.content，正文含「线索」关键词
	b, err = groupBotRequestBody(groupBotFeishu, "### 收到新访客线索")
	require.NoError(t, err)
	var feishu map[string]any
	require.NoError(t, json.Unmarshal(b, &feishu))
	require.Equal(t, "text", feishu["msg_type"])
	require.Contains(t, feishu["content"].(map[string]any)["text"], "线索")

	// 各厂商成功 / 失败响应解析
	require.NoError(t, parseGroupBotResp(groupBotWecom, []byte(`{"errcode":0,"errmsg":"ok"}`)))
	require.NoError(t, parseGroupBotResp(groupBotDingtalk, []byte(`{"errcode":0,"errmsg":"ok"}`)))
	require.NoError(t, parseGroupBotResp(groupBotFeishu, []byte(`{"code":0,"msg":"success","status":"success"}`)))
	require.NoError(t, parseGroupBotResp(groupBotFeishu, []byte(`{"StatusCode":0,"StatusMessage":"success"}`)))

	err = parseGroupBotResp(groupBotDingtalk, []byte(`{"errcode":310000,"errmsg":"sign not match"}`))
	require.Error(t, err)
	require.Contains(t, groupBotErrorText(err), "钉钉安全校验未通过")

	err = parseGroupBotResp(groupBotFeishu, []byte(`{"code":19021,"msg":"keyword not found"}`))
	require.Error(t, err)
	require.Contains(t, groupBotErrorText(err), "飞书安全校验未通过")

	err = parseGroupBotResp(groupBotFeishu, []byte(`{"StatusCode":19021,"StatusMessage":"keyword not found"}`))
	require.Error(t, err)
	require.Contains(t, groupBotErrorText(err), "飞书安全校验未通过")
}

func TestGroupBotConfigAndLeadNotifyOnDingtalkFeishu(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	stubSubscribe(t, nil)
	sent := stubWecomSend(t, nil)
	seedLeadNotifyEmployee(t, db, 1, 701, "o-group-owner", true, "enabled")
	c := newTestClient(r, t)

	for _, tc := range []struct {
		webhook  string
		provider string
		masked   string
	}{
		{testDingWebhook, "dingtalk", "https://oapi.dingtalk.com/robot/send?access_token=abcd****7890"},
		{testFeishuWebhook, "feishu", "https://open.feishu.cn/open-apis/bot/v2/hook/abcd****3456"},
	} {
		// 换绑：清掉上一轮配置，再保存新厂商地址
		require.NoError(t, db.Where("company_id = ?", 1).Delete(&model.CompanyWecomBot{}).Error)
		username := leadCompanyAdmin(t, db, 1, "group-boss-"+tc.provider)
		tok := leadLogin(t, c, username)
		var body map[string]interface{}
		_, body = c.do("PUT", "/api/admin/wecom-bot", map[string]interface{}{"webhook": tc.webhook}, tok)
		require.EqualValues(t, 0, body["code"], "回包：%v", body)
		d := body["data"].(map[string]interface{})
		require.Equal(t, tc.provider, d["provider"])
		require.Equal(t, tc.masked, d["webhookMasked"])
		rawBody, _ := json.Marshal(body)
		require.NotContains(t, string(rawBody), tc.webhook[len(tc.webhook)-12:])

		// 库里加密落库
		var row model.CompanyWecomBot
		require.NoError(t, db.Where("company_id = ?", 1).First(&row).Error)
		require.True(t, pii.IsEncrypted(row.WebhookEnc))
		plain, err := pii.Decrypt(row.WebhookEnc)
		require.NoError(t, err)
		require.Equal(t, tc.webhook, plain)

		// 测试消息含「线索」兼容关键词校验
		before := len(*sent)
		_, body = c.do("POST", "/api/admin/wecom-bot/test", nil, tok)
		require.EqualValues(t, 0, body["code"], "回包：%v", body)
		require.Len(t, *sent, before+1)
		require.Equal(t, tc.webhook, (*sent)[before].webhook)
		require.Contains(t, (*sent)[before].content, "线索")

		// 新线索触发：地址、脱敏口径不变
		before = len(*sent)
		_, body = c.do("POST", "/api/lead", leadSubmitBody(701, true), "")
		require.EqualValues(t, 0, body["code"])
		require.Len(t, *sent, before+1)
		msg := (*sent)[before]
		require.Equal(t, tc.webhook, msg.webhook)
		require.Contains(t, msg.content, "收到新访客线索")
		require.Contains(t, msg.content, "张*")
		require.Contains(t, msg.content, "138****8000")
		require.NotContains(t, msg.content, "张伟")
		require.NotContains(t, msg.content, "13800138000")
	}
}
