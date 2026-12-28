package handler

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"weichuan/internal/audit"
	"weichuan/internal/middleware"
	"weichuan/internal/model"
	"weichuan/internal/pii"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// 企业微信群机器人通知（0100）：增长项 1「线索提醒可靠触达」的外部通道。
//
// 为什么是群机器人而不是自建应用消息：群机器人只需要管理员在企微群里加一个
// 机器人、把 webhook 贴进后台，零通讯录权限、零成员映射，最快能跑起来；
// 自建应用要 corpId / agentId / secret / IP 白名单 / userid 映射，留作二期。
// 现有站内未读红点与微信一次性订阅继续保留，群机器人是「多一条更可靠的通道」，
// 不是替代——发送失败绝不影响留资成功。
//
// 安全边界：
//   - webhook 地址里的 key 等于往这个群发消息的凭据：落库用 pii.Encrypt 加密，
//     接口只回掩码（前 4 后 4），审计不记原文；
//   - 发送目标严格限制为 qyapi.weixin.qq.com 的 webhook/send（正则校验 + 保存时
//     拒绝其它地址），防止管理员把服务端当跳板打内网（SSRF）；
//   - 消息里访客姓名 / 手机号脱敏，完整联系方式回后台 / 小程序查看——群消息
//     同样会出现在手机锁屏通知上，口径与订阅消息一致。

// wecomWebhookRe 企业微信群机器人 webhook 的合法形态。
// key 实际是 UUID 形态（36 位十六进制 + 连字符），这里放宽到 8~128 位
// 字母数字下划线连字符，兼容企业微信可能调整长度；主机与路径必须精确匹配。
var wecomWebhookRe = regexp.MustCompile(`^https://qyapi\.weixin\.qq\.com/cgi-bin/webhook/send\?key=[A-Za-z0-9_-]{8,128}$`)

// wecomBotPayload 后台页读到的配置（绝不回 webhook 原文）。
type wecomBotPayload struct {
	Configured    bool       `json:"configured"`
	Enabled       bool       `json:"enabled"`
	WebhookMasked string     `json:"webhookMasked"`
	LastOKAt      *time.Time `json:"lastOkAt"`
	LastError     string     `json:"lastError"`
	LastErrorAt   *time.Time `json:"lastErrorAt"`
	CompanyID     int64      `json:"companyId"`
}

// maskWecomWebhook 只保留 key 的前 4 位与后 4 位，中间打码。
// 连掩码都只回给已登录的企业管理员——它仍然是「这个群有机器人」的标识碎片。
func maskWecomWebhook(webhook string) string {
	const prefix = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key="
	if !strings.HasPrefix(webhook, prefix) {
		return ""
	}
	key := strings.TrimPrefix(webhook, prefix)
	if len(key) <= 8 {
		return prefix + "****"
	}
	return prefix + key[:4] + "****" + key[len(key)-4:]
}

// wecomBotPayloadOf 把配置行转成接口出参。
func wecomBotPayloadOf(row *model.CompanyWecomBot, companyID int64) wecomBotPayload {
	if row == nil {
		return wecomBotPayload{CompanyID: companyID}
	}
	masked := ""
	if plain, err := pii.Decrypt(row.WebhookEnc); err == nil {
		masked = maskWecomWebhook(plain)
	}
	return wecomBotPayload{
		Configured:    row.ID > 0 && masked != "",
		Enabled:       row.Enabled,
		WebhookMasked: masked,
		LastOKAt:      row.LastOKAt,
		LastError:     row.LastError,
		LastErrorAt:   row.LastErrorAt,
		CompanyID:     companyID,
	}
}

// RegisterWecomBotAdmin 注册企业微信通知配置接口：
//
//	GET    /api/admin/wecom-bot       本企业配置（未配置时 configured=false）
//	PUT    /api/admin/wecom-bot       保存 / 启停（webhook 留空表示不改地址）
//	DELETE /api/admin/wecom-bot       解除绑定（删掉配置行）
//	POST   /api/admin/wecom-bot/test  往已绑定的群发一条测试消息
//
// 按 targetCompanyID 隔离（企业管理员固定本企业，平台超管按 ?companyId= 选企业），
// 与海报模板同口径：刻意不用 scopeCond，避免平台超管下误伤其它租户。
func RegisterWecomBotAdmin(r *gin.Engine, db *gorm.DB) {
	admin := middleware.AuthMiddleware(db, "admin")

	loadRow := func(companyID int64) (*model.CompanyWecomBot, error) {
		var row model.CompanyWecomBot
		err := db.Where("company_id = ?", companyID).First(&row).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		return &row, nil
	}

	r.GET("/api/admin/wecom-bot", admin, func(c *gin.Context) {
		companyID := targetCompanyID(c)
		row, err := loadRow(companyID)
		if err != nil {
			dbWriteFailed(c, "读取企业微信通知配置", "读取失败，请稍后重试", err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": wecomBotPayloadOf(row, companyID)})
	})

	r.PUT("/api/admin/wecom-bot", admin, func(c *gin.Context) {
		companyID := targetCompanyID(c)
		var req struct {
			Webhook string `json:"webhook"`
			Enabled *bool  `json:"enabled"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		webhook := strings.TrimSpace(req.Webhook)
		if webhook != "" && !wecomWebhookRe.MatchString(webhook) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请填写企业微信群机器人 Webhook 地址（https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…）"})
			return
		}
		if webhook == "" && req.Enabled == nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		row, err := loadRow(companyID)
		if err != nil {
			dbWriteFailed(c, "保存企业微信通知配置", "保存失败，请稍后重试", err)
			return
		}
		if row == nil && webhook == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请先填写企业微信群机器人 Webhook 地址"})
			return
		}
		if row == nil {
			row = &model.CompanyWecomBot{CompanyID: companyID}
		}
		now := time.Now()
		webhookChanged := webhook != ""
		if webhookChanged {
			enc, encErr := pii.Encrypt(webhook)
			if encErr != nil {
				dbWriteFailed(c, "保存企业微信通知配置", "保存失败，请稍后重试", encErr)
				return
			}
			row.WebhookEnc = enc
			// 换了地址等于换了机器人：旧的发送结果不再适用，清掉免得误导。
			row.LastOKAt = nil
			row.LastError = ""
			row.LastErrorAt = nil
		}
		if req.Enabled != nil {
			row.Enabled = *req.Enabled
		} else if row.ID == 0 {
			row.Enabled = true
		}
		row.CompanyID = companyID
		row.UpdatedAt = now
		if row.ID == 0 {
			row.CreatedAt = now
			if err := db.Create(row).Error; err != nil {
				dbWriteFailed(c, "保存企业微信通知配置", "保存失败，请稍后重试", err)
				return
			}
		} else if err := db.Save(row).Error; err != nil {
			dbWriteFailed(c, "保存企业微信通知配置", "保存失败，请稍后重试", err)
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionWecomBotSave, TargetType: "company",
			TargetID: strconv.FormatInt(companyID, 10),
			Detail:   map[string]any{"enabled": row.Enabled, "webhookChanged": webhookChanged},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": wecomBotPayloadOf(row, companyID)})
	})

	r.DELETE("/api/admin/wecom-bot", admin, func(c *gin.Context) {
		companyID := targetCompanyID(c)
		res := db.Where("company_id = ?", companyID).Delete(&model.CompanyWecomBot{})
		if res.Error != nil {
			dbWriteFailed(c, "解除企业微信通知绑定", "解除失败，请稍后重试", res.Error)
			return
		}
		if res.RowsAffected > 0 {
			audit.Record(db, c, audit.Entry{
				Action: audit.ActionWecomBotDelete, TargetType: "company",
				TargetID: strconv.FormatInt(companyID, 10),
			})
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": wecomBotPayloadOf(nil, companyID)})
	})

	r.POST("/api/admin/wecom-bot/test", admin, func(c *gin.Context) {
		companyID := targetCompanyID(c)
		row, err := loadRow(companyID)
		if err != nil {
			dbWriteFailed(c, "测试企业微信通知", "发送失败，请稍后重试", err)
			return
		}
		if row == nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请先配置企业微信群机器人"})
			return
		}
		webhook, decErr := pii.Decrypt(row.WebhookEnc)
		if decErr != nil || webhook == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "Webhook 配置无法读取，请重新填写地址"})
			return
		}
		content := "### 微传名片 · 测试通知\n> 企业微信通知已接通，新访客线索、到点跟进与超时提醒会发到这个群。\n> 访客手机号与姓名在群消息中脱敏，完整信息请登录管理后台或小程序查看。"
		if err := deliverWecom(db, companyID, webhook, content); err != nil {
			audit.Record(db, c, audit.Entry{
				Action: audit.ActionWecomBotTest, TargetType: "company",
				TargetID: strconv.FormatInt(companyID, 10),
				Detail:   map[string]any{"ok": false}, Result: audit.ResultFail,
			})
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "发送失败：" + err.Error()})
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionWecomBotTest, TargetType: "company",
			TargetID: strconv.FormatInt(companyID, 10),
			Detail:   map[string]any{"ok": true},
		})
		// 回最新状态（含 lastOkAt / lastError 已清），前端直接刷新页面状态。
		fresh, _ := loadRow(companyID)
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": wecomBotPayloadOf(fresh, companyID)})
	})
}

// ---- 发送侧 ----

// wecomLeadNotice 一条新访客线索的群通知素材（明文只在内存里流转）。
type wecomLeadNotice struct {
	CompanyID int64
	StaffName string // 名片主人（员工姓名，同事之间可见）
	Source    string // 来源键，转中文标签
	Need      string // 访客填的需求原文（可能夹带联系方式，按原文截断）
	Name      string // 访客姓名（消息里脱敏）
	Phone     string // 访客手机号（消息里脱敏）
}

// wecomAPIError 企业微信业务错误（HTTP 200 但 errcode != 0）。
type wecomAPIError struct {
	Code int
	Msg  string
}

func (e wecomAPIError) Error() string {
	return fmt.Sprintf("errcode=%d errmsg=%s", e.Code, e.Msg)
}

// sendWecomWebhook 可测替换点（同 sendSubscribe）：测试里换成记录器，
// 不依赖外网也不触发真实企微群消息。
var sendWecomWebhook = postWecomWebhook

// wecomHTTPClient 单独一个带超时的客户端：企业微信卡住时不能把通知 goroutine 永远挂住。
var wecomHTTPClient = &http.Client{Timeout: 5 * time.Second}

// postWecomWebhook 把 markdown 消息 POST 到群机器人 webhook。
func postWecomWebhook(webhook, content string) error {
	payload, err := json.Marshal(map[string]any{
		"msgtype":  "markdown",
		"markdown": map[string]string{"content": content},
	})
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, webhook, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := wecomHTTPClient.Do(req)
	if err != nil {
		return fmt.Errorf("网络异常：%v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var out struct {
		Errcode int    `json:"errcode"`
		Errmsg  string `json:"errmsg"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return errors.New("响应无法解析")
	}
	if out.Errcode != 0 {
		return wecomAPIError{Code: out.Errcode, Msg: out.Errmsg}
	}
	return nil
}

// wecomErrText 把发送错误翻成管理员看得懂的一句话（落 last_error 用）。
// 不包含 webhook 原文，避免把 key 写进库里的错误列或日志。
func wecomErrText(err error) string {
	var apiErr wecomAPIError
	if errors.As(err, &apiErr) {
		switch apiErr.Code {
		case 93000:
			return "Webhook 地址无效，请重新复制群机器人地址"
		case 45009:
			return "发送过于频繁（企业微信群机器人限 20 条/分钟）"
		case 40001, 40014, 41001:
			return "Webhook 校验失败，请重新复制群机器人地址"
		}
		return fmt.Sprintf("企业微信返回错误 %d：%s", apiErr.Code, clipRunes(apiErr.Msg, 40))
	}
	return clipRunes(err.Error(), 80)
}

// wecomMinInterval 同一企业两次发送的最小间隔。
// 群机器人限 20 条/分钟，3 秒一条刚好压在限频内；短时间内连续来线索时
// 后续消息顺延发送（不丢、不触发 45009）。测试里可改为 0 免等待。
var wecomMinInterval = 3 * time.Second

// wecomGate 按企业预约下一次可发送时刻。
// 单独抽 wecomReserve 返回「还要等多久」：测试能确定性地断言间隔，不用真 sleep。
var wecomGate = struct {
	sync.Mutex
	next map[int64]time.Time
}{next: map[int64]time.Time{}}

func wecomReserve(companyID int64, now time.Time) time.Duration {
	wecomGate.Lock()
	defer wecomGate.Unlock()
	at := wecomGate.next[companyID]
	if at.Before(now) {
		at = now
	}
	wecomGate.next[companyID] = at.Add(wecomMinInterval)
	if d := at.Sub(now); d > 0 {
		return d
	}
	return 0
}

// deliverWecom 往指定 webhook 发一条消息并回写最近一次发送结果。
// 发送失败只落 last_error（供后台页提示），返回错误给调用方决定日志或接口回包。
func deliverWecom(db *gorm.DB, companyID int64, webhook, content string) error {
	if wait := wecomReserve(companyID, time.Now()); wait > 0 {
		time.Sleep(wait)
	}
	err := sendWecomWebhook(webhook, content)
	now := time.Now()
	if err != nil {
		msg := wecomErrText(err)
		if db != nil {
			if e := db.Model(&model.CompanyWecomBot{}).Where("company_id = ?", companyID).
				Updates(map[string]any{"last_error": msg, "last_error_at": now}).Error; e != nil {
				log.Printf("[WECOM] 记录发送失败状态失败 company=%d err=%v", companyID, e)
			}
		}
		return errors.New(msg)
	}
	if db != nil {
		if e := db.Model(&model.CompanyWecomBot{}).Where("company_id = ?", companyID).
			Updates(map[string]any{"last_ok_at": now, "last_error": "", "last_error_at": nil}).Error; e != nil {
			log.Printf("[WECOM] 记录发送成功状态失败 company=%d err=%v", companyID, e)
		}
	}
	return nil
}

// wecomWebhookOf 取企业当前生效的 webhook；未配置 / 停用 / 解密失败都回 false（静默跳过）。
func wecomWebhookOf(db *gorm.DB, companyID int64) (string, bool) {
	if db == nil || companyID <= 0 {
		return "", false
	}
	var row model.CompanyWecomBot
	if err := db.Where("company_id = ? AND enabled = ?", companyID, true).First(&row).Error; err != nil {
		return "", false
	}
	plain, err := pii.Decrypt(row.WebhookEnc)
	if err != nil || plain == "" {
		log.Printf("[WECOM] Webhook 解密失败 company=%d err=%v", companyID, err)
		return "", false
	}
	return plain, true
}

// maskLeadVisitorName 访客姓名脱敏：只留姓氏，其余每个字一个星号（最多 4 个）。
func maskLeadVisitorName(name string) string {
	r := []rune(strings.TrimSpace(name))
	if len(r) == 0 {
		return "匿名访客"
	}
	if len(r) == 1 {
		return "*"
	}
	n := len(r) - 1
	if n > 4 {
		n = 4
	}
	return string(r[0]) + strings.Repeat("*", n)
}

// maskLeadVisitorPhone 手机号脱敏：保留前 3 后 4，中间 ****。
func maskLeadVisitorPhone(phone string) string {
	s := strings.TrimSpace(phone)
	if len(s) == 11 {
		return s[:3] + "****" + s[7:]
	}
	if len(s) <= 4 {
		return "****"
	}
	return s[:2] + "****" + s[len(s)-2:]
}

// buildWecomLeadMarkdown 组装新线索群通知。
// 刻意不带姓名 / 手机号原文：群消息会出现在手机锁屏预览上，口径与订阅消息一致。
func buildWecomLeadMarkdown(n wecomLeadNotice) string {
	var b strings.Builder
	b.WriteString("### 收到新访客线索\n")
	b.WriteString("> 名片主人：" + clipRunes(n.StaffName, 12) + "\n")
	if label := leadSourceLabels[n.Source]; label != "" {
		b.WriteString("> 来源：" + label + "\n")
	}
	b.WriteString("> 访客：" + maskLeadVisitorName(n.Name) + " " + maskLeadVisitorPhone(n.Phone) + "\n")
	if need := strings.TrimSpace(n.Need); need != "" {
		b.WriteString("> 需求：" + clipRunes(need, 40) + "\n")
	}
	b.WriteString("\n完整联系方式请登录管理后台或小程序「访客线索」查看。")
	return b.String()
}

// dispatchWecomLead 异步把新线索发到企业销售群（未配置 / 停用直接跳过）。
// 与订阅消息一样走 dispatch：发送失败绝不能影响留资结果，测试里可同步执行。
func dispatchWecomLead(db *gorm.DB, n wecomLeadNotice) {
	dispatch(func() {
		webhook, ok := wecomWebhookOf(db, n.CompanyID)
		if !ok {
			return
		}
		if err := deliverWecom(db, n.CompanyID, webhook, buildWecomLeadMarkdown(n)); err != nil {
			log.Printf("[WECOM] 新线索群通知发送失败 company=%d err=%v", n.CompanyID, err)
		}
	})
}

// wecomReminderNotice 一条跟进类群提醒的素材（第一百六十六轮）。
// 与 wecomLeadNotice 刻意分开：到点跟进 / SLA 超时的聚合提醒只有条数，
// 不带任何访客姓名、手机号或跟进内容——群消息会出现在手机锁屏预览上。
type wecomReminderNotice struct {
	CompanyID int64
	Title     string // 事项标题，如「线索到点跟进」「线索超时未联系」
	Summary   string // 汇总条数说明
	Hint      string // 引导动作
}

// buildWecomReminderMarkdown 组装无 PII 的群提醒 markdown。
func buildWecomReminderMarkdown(n wecomReminderNotice) string {
	var b strings.Builder
	b.WriteString("### " + clipRunes(n.Title, 20) + "\n")
	b.WriteString("> " + clipRunes(n.Summary, 60) + "\n")
	if hint := strings.TrimSpace(n.Hint); hint != "" {
		b.WriteString("\n" + clipRunes(hint, 60))
	}
	return b.String()
}

// dispatchWecomReminder 异步把一条跟进类提醒发到企业销售群。
// 为什么复用到同一条群机器人：微信一次性订阅「同意一次只发一条」，配额很快耗尽；
// 群机器人按企业聚合发脱敏提醒，不占用户订阅额度，是新线索通知之外的可靠补充。
// 未配置 / 停用静默跳过；失败只记日志与 last_error，绝不影响扫描与业务状态。
func dispatchWecomReminder(db *gorm.DB, n wecomReminderNotice) {
	dispatch(func() {
		webhook, ok := wecomWebhookOf(db, n.CompanyID)
		if !ok {
			return
		}
		if err := deliverWecom(db, n.CompanyID, webhook, buildWecomReminderMarkdown(n)); err != nil {
			log.Printf("[WECOM] 群提醒发送失败 company=%d title=%q err=%v", n.CompanyID, n.Title, err)
		}
	})
}
