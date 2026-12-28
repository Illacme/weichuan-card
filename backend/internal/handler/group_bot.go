package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// 群机器人 Webhook 通道（0100 起于企业微信，第 170 轮扩展到钉钉 / 飞书）。
//
// 一家企业仍只绑一条群机器人（沿用 company_wecom_bots 表与 /api/admin/wecom-bot
// 接口，零迁移），厂商由 webhook 域名自动识别，消息体与返回码按厂商适配：
//   - 企业微信：markdown，`errcode` 判错；
//   - 钉钉自定义机器人：markdown，`errcode` 判错；
//   - 飞书 / Lark 自定义机器人：text，`code` / `StatusCode` 判错。
//
// 安全边界与企业微信版一致：保存时严格校验域名白名单（防 SSRF）、pii.Encrypt
// 加密落库、接口只回掩码、按企业节流、消息里访客姓名 / 手机号脱敏。
// 钉钉 / 飞书自定义机器人若开了「关键词」安全校验，建议把关键词设为「线索」——
// 这里所有业务消息（含测试消息）都含「线索」二字；加签 / IP 白名单则无需关键词。

type groupBotProvider string

const (
	groupBotWecom    groupBotProvider = "wecom"
	groupBotDingtalk groupBotProvider = "dingtalk"
	groupBotFeishu   groupBotProvider = "feishu"
)

func (p groupBotProvider) label() string {
	switch p {
	case groupBotDingtalk:
		return "钉钉"
	case groupBotFeishu:
		return "飞书"
	default:
		return "企业微信"
	}
}

type groupBotRule struct {
	provider groupBotProvider
	re       *regexp.Regexp
}

// 精确匹配主机与路径：绝不接任意公网地址，避免把服务端当跳板打内网。
// 凭据段放宽到 8~128 位字母数字下划线连字符，兼容各厂商调整长度。
var groupBotRules = []groupBotRule{
	{groupBotWecom, regexp.MustCompile(`^https://qyapi\.weixin\.qq\.com/cgi-bin/webhook/send\?key=[A-Za-z0-9_-]{8,128}$`)},
	{groupBotDingtalk, regexp.MustCompile(`^https://oapi\.dingtalk\.com/robot/send\?access_token=[A-Za-z0-9_-]{8,128}$`)},
	{groupBotFeishu, regexp.MustCompile(`^https://open\.(feishu\.cn|larksuite\.com)/open-apis/bot/v2/hook/[A-Za-z0-9_-]{8,128}$`)},
}

// wecomWebhookRe 保留原名供既有调用方使用（现仅匹配企业微信）。
var wecomWebhookRe = groupBotRules[0].re

func groupBotProviderOf(webhook string) (groupBotProvider, bool) {
	for _, r := range groupBotRules {
		if r.re.MatchString(webhook) {
			return r.provider, true
		}
	}
	return "", false
}

func validGroupBotWebhook(webhook string) bool {
	_, ok := groupBotProviderOf(webhook)
	return ok
}

// groupBotCredentialSplit 拆出「固定前缀 + 凭据段」，供掩码与错误文案使用。
func groupBotCredentialSplit(webhook string, provider groupBotProvider) (prefix, cred string) {
	switch provider {
	case groupBotWecom:
		prefix = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key="
		cred = strings.TrimPrefix(webhook, prefix)
	case groupBotDingtalk:
		prefix = "https://oapi.dingtalk.com/robot/send?access_token="
		cred = strings.TrimPrefix(webhook, prefix)
	case groupBotFeishu:
		const tail = "/hook/"
		i := strings.LastIndex(webhook, tail)
		if i < 0 {
			return "", ""
		}
		prefix, cred = webhook[:i+len(tail)], webhook[i+len(tail):]
	}
	return prefix, cred
}

// maskWecomWebhook 只保留凭据前 4 位与后 4 位，中间打码。
// 函数名沿用历史命名；连掩码都只回给已登录的企业管理员。
func maskWecomWebhook(webhook string) string {
	provider, ok := groupBotProviderOf(webhook)
	if !ok {
		return ""
	}
	prefix, cred := groupBotCredentialSplit(webhook, provider)
	if len(cred) <= 8 {
		return prefix + "****"
	}
	return prefix + cred[:4] + "****" + cred[len(cred)-4:]
}

// groupBotRequestBody 按厂商构造发送消息体。
func groupBotRequestBody(provider groupBotProvider, content string) ([]byte, error) {
	switch provider {
	case groupBotDingtalk:
		return json.Marshal(map[string]any{
			"msgtype":  "markdown",
			"markdown": map[string]string{"title": "微传名片提醒", "text": content},
		})
	case groupBotFeishu:
		return json.Marshal(map[string]any{
			"msg_type": "text",
			"content":  map[string]string{"text": content},
		})
	default:
		return json.Marshal(map[string]any{
			"msgtype":  "markdown",
			"markdown": map[string]string{"content": content},
		})
	}
}

// parseGroupBotResp 解析各厂商的业务错误（它们都是 HTTP 200 + 业务码）。
func parseGroupBotResp(provider groupBotProvider, body []byte) error {
	if provider == groupBotFeishu {
		var out struct {
			Code          int    `json:"code"`
			Msg           string `json:"msg"`
			StatusCode    int    `json:"StatusCode"`
			StatusMessage string `json:"StatusMessage"`
			Status        string `json:"status"`
		}
		if err := json.Unmarshal(body, &out); err != nil {
			return errors.New("响应无法解析")
		}
		code, msg := out.Code, out.Msg
		if code == 0 && out.StatusCode != 0 {
			code, msg = out.StatusCode, out.StatusMessage
		}
		if code != 0 || (out.Status != "" && out.Status != "success") {
			return wecomAPIError{Provider: provider, Code: code, Msg: msg}
		}
		return nil
	}
	var out struct {
		Errcode int    `json:"errcode"`
		Errmsg  string `json:"errmsg"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return errors.New("响应无法解析")
	}
	if out.Errcode != 0 {
		return wecomAPIError{Provider: provider, Code: out.Errcode, Msg: out.Errmsg}
	}
	return nil
}

// groupBotErrorText 把厂商错误翻成管理员看得懂的一句话（落 last_error 用）。
// 不包含 webhook 原文，避免把凭据写进错误列或日志。
func groupBotErrorText(err error) string {
	var apiErr wecomAPIError
	if errors.As(err, &apiErr) {
		switch apiErr.Provider {
		case groupBotDingtalk:
			if apiErr.Code == 310000 {
				return "钉钉安全校验未通过，请检查关键词 / 加签 / IP 白名单设置"
			}
		case groupBotFeishu:
			if apiErr.Code == 19021 || apiErr.Code == 19024 {
				return "飞书安全校验未通过，请检查关键词 / 加签 / IP 白名单设置"
			}
		default:
			switch apiErr.Code {
			case 93000:
				return "Webhook 地址无效，请重新复制群机器人地址"
			case 45009:
				return "发送过于频繁（企业微信群机器人限 20 条/分钟）"
			case 40001, 40014, 41001:
				return "Webhook 校验失败，请重新复制群机器人地址"
			}
		}
		return fmt.Sprintf("%s返回错误 %d：%s", apiErr.Provider.label(), apiErr.Code, clipRunes(apiErr.Msg, 40))
	}
	return clipRunes(err.Error(), 80)
}

// groupBotWebhookHint 返回前端提示里展示的三厂商地址示例。
const groupBotWebhookHint = "企业微信 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=… / " +
	"钉钉 https://oapi.dingtalk.com/robot/send?access_token=… / " +
	"飞书 https://open.feishu.cn/open-apis/bot/v2/hook/…"
