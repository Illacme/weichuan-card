package handler

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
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

// 群机器人通知（0100 起于企业微信，第 170 轮扩展到钉钉 / 飞书）：
// 增长项 1「线索提醒可靠触达」的外部通道，厂商适配见 group_bot.go。
//
// 为什么先做群机器人：群机器人只需要管理员在群里加一个机器人、把 webhook 贴进
// 后台，零通讯录权限、零成员映射，最快能跑起来；按 userid 定向派单的自建应用
// 通道已在 0103（wecom_app.go）补齐，两条通道并存、互不替代。
// 现有站内未读红点与微信一次性订阅继续保留，群机器人是「多一条更可靠的通道」，
// 不是替代——发送失败绝不影响留资成功。
//
// 安全边界：
//   - webhook 地址里的凭据等于往这个群发消息的钥匙：落库用 pii.Encrypt 加密，
//     接口只回掩码（前 4 后 4），审计不记原文；
//   - 发送目标严格限制为企微 / 钉钉 / 飞书官方 webhook 域名（正则校验 + 保存时
//     拒绝其它地址），防止管理员把服务端当跳板打内网（SSRF）；
//   - 消息里访客姓名 / 手机号脱敏，完整联系方式回后台 / 小程序查看——群消息
//     同样会出现在手机锁屏通知上，口径与订阅消息一致。

// wecomBotPayload 后台页读到的配置（绝不回 webhook 原文）。
type wecomBotPayload struct {
	Configured    bool       `json:"configured"`
	Enabled       bool       `json:"enabled"`
	Provider      string     `json:"provider"`
	WebhookMasked string     `json:"webhookMasked"`
	LastOKAt      *time.Time `json:"lastOkAt"`
	LastError     string     `json:"lastError"`
	LastErrorAt   *time.Time `json:"lastErrorAt"`
	CompanyID     int64      `json:"companyId"`
}

// wecomBotPayloadOf 把配置行转成接口出参。
func wecomBotPayloadOf(row *model.CompanyWecomBot, companyID int64) wecomBotPayload {
	if row == nil {
		return wecomBotPayload{CompanyID: companyID}
	}
	masked, provider := "", ""
	if plain, err := pii.Decrypt(row.WebhookEnc); err == nil {
		masked = maskWecomWebhook(plain)
		if p, ok := groupBotProviderOf(plain); ok {
			provider = string(p)
		}
	}
	return wecomBotPayload{
		Configured:    row.ID > 0 && masked != "",
		Enabled:       row.Enabled,
		Provider:      provider,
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
		if webhook != "" && !validGroupBotWebhook(webhook) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请填写企业微信 / 钉钉 / 飞书群机器人 Webhook 地址：" + groupBotWebhookHint})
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
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请先填写群机器人 Webhook 地址"})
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
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请先配置群机器人"})
			return
		}
		webhook, decErr := pii.Decrypt(row.WebhookEnc)
		if decErr != nil || webhook == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "Webhook 配置无法读取，请重新填写地址"})
			return
		}
		content := "### 微传名片 · 线索测试通知\n> 群机器人已接通，新访客线索、到点跟进与超时提醒会发到这个群。\n> 访客手机号与姓名在群消息中脱敏，完整信息请登录管理后台或小程序查看。"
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
	StaffName string // 承接方（员工姓名或「企业管理员」，同事之间可见）
	Source    string // 来源键，转中文标签
	Need      string // 访客填的需求原文（可能夹带联系方式，按原文截断）
	Name      string // 访客姓名（消息里脱敏）
	Phone     string // 访客手机号（消息里脱敏）
}

// wecomAPIError 群机器人业务错误（HTTP 200 但业务码非 0）。Provider 为空时按企业微信处理。
type wecomAPIError struct {
	Provider groupBotProvider
	Code     int
	Msg      string
}

func (e wecomAPIError) Error() string {
	return fmt.Sprintf("errcode=%d errmsg=%s", e.Code, e.Msg)
}

// sendWecomWebhook 可测替换点（同 sendSubscribe）：测试里换成记录器，
// 不依赖外网也不触发真实群消息。
var sendWecomWebhook = postWecomWebhook

// wecomHTTPClient 单独一个带超时的客户端：厂商卡住时不能把通知 goroutine 永远挂住。
var wecomHTTPClient = &http.Client{Timeout: 5 * time.Second}

// postWecomWebhook 按 webhook 域名识别厂商，构造消息体并 POST 到群机器人。
func postWecomWebhook(webhook, content string) error {
	provider, ok := groupBotProviderOf(webhook)
	if !ok {
		return errors.New("群机器人地址不受支持")
	}
	payload, err := groupBotRequestBody(provider, content)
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
	return parseGroupBotResp(provider, body)
}

// wecomErrText 把发送错误翻成管理员看得懂的一句话（落 last_error 用）。
// 不包含 webhook 原文，避免把凭据写进库里的错误列或日志。
func wecomErrText(err error) string {
	return groupBotErrorText(err)
}

// wecomMinInterval 同一企业同一通道两次发送的最小间隔。
// 群机器人限 20 条/分钟，3 秒一条刚好压在限频内；短时间内连续来线索时
// 后续消息顺延发送（不丢、不触发 45009）。测试里可改为 0 免等待。
var wecomMinInterval = 3 * time.Second

const (
	wecomChannelBot    = "bot"
	wecomChannelDirect = "directed_app"

	// wecomMaxQueueDelay 单条消息在节流队列里最多顺延 15s。
	// 再长就立即落一次失败而不挂住 goroutine：突发几百条线索时，无限顺延会让
	// 异步通知协程堆积数十分钟，重启后又集中补发触发厂商限频。
	wecomMaxQueueDelay = 15 * time.Second
)

// wecomGate 按「企业 + 通道」预约下一次可发送时刻。
// 群机器人与自建应用定向提醒各有独立的厂商限频，绝不共用一把锁互相拖慢。
// 单独抽 wecomReserve 返回「还要等多久」：测试能确定性地断言间隔，不用真 sleep。
var wecomGate = struct {
	sync.Mutex
	next map[string]time.Time
}{next: map[string]time.Time{}}

// wecomReserve 预约下一次可发送时刻；队列已满（顺延超过上限）返回 -1。
func wecomReserve(companyID int64, channel string, now time.Time) time.Duration {
	key := strconv.FormatInt(companyID, 10) + "|" + channel
	wecomGate.Lock()
	defer wecomGate.Unlock()
	at := wecomGate.next[key]
	if at.Before(now) {
		at = now
	}
	d := at.Sub(now)
	if d > wecomMaxQueueDelay {
		return -1
	}
	wecomGate.next[key] = at.Add(wecomMinInterval)
	if d > 0 {
		return d
	}
	return 0
}

// wecomWaitForSlot 按预约等待可发送时刻；排队过长时直接返回错误，不堆积协程。
func wecomWaitForSlot(companyID int64, channel string) error {
	wait := wecomReserve(companyID, channel, time.Now())
	if wait < 0 {
		return errors.New("发送排队过长，请稍后重试")
	}
	if wait > 0 {
		time.Sleep(wait)
	}
	return nil
}

// deliverWecom 往指定 webhook 发一条消息并回写最近一次发送结果。
// 发送失败只落 last_error（供后台页提示），返回错误给调用方决定日志或接口回包。
func deliverWecom(db *gorm.DB, companyID int64, webhook, content string) error {
	err := wecomWaitForSlot(companyID, wecomChannelBot)
	if err == nil {
		err = sendWecomWebhook(webhook, content)
	}
	// 瞬时故障（网络抖动 / 5xx / 限频）自动重试一次：重试也走节流预约，
	// 既顺便退避又不突破厂商限频；只把最终结果落 last_error 与统一状态表。
	if err != nil && isTransientNotifyErr(err) {
		log.Printf("[WECOM] 瞬时失败，重试一次 company=%d err=%v", companyID, err)
		if waitErr := wecomWaitForSlot(companyID, wecomChannelBot); waitErr == nil {
			err = sendWecomWebhook(webhook, content)
		} else {
			err = waitErr
		}
	}
	now := time.Now()
	if err != nil {
		msg := wecomErrText(err)
		if db != nil {
			if e := db.Model(&model.CompanyWecomBot{}).Where("company_id = ?", companyID).
				Updates(map[string]any{"last_error": msg, "last_error_at": now}).Error; e != nil {
				log.Printf("[WECOM] 记录发送失败状态失败 company=%d err=%v", companyID, e)
			}
		}
		recordNotifyDelivery(db, companyID, notifyChannelBot, "", msg, now)
		return errors.New(msg)
	}
	if db != nil {
		if e := db.Model(&model.CompanyWecomBot{}).Where("company_id = ?", companyID).
			Updates(map[string]any{"last_ok_at": now, "last_error": "", "last_error_at": nil}).Error; e != nil {
			log.Printf("[WECOM] 记录发送成功状态失败 company=%d err=%v", companyID, e)
		}
	}
	recordNotifyDelivery(db, companyID, notifyChannelBot, "", "", now)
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
	b.WriteString("> 承接方：" + clipRunes(n.StaffName, 12) + "\n")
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
// Summary 上限 80 字（第二百零八轮从 60 放开）：经营周报的聚合计数一行已经
// 到 64 字（访客/线索/跟进/成交/海报保存/发起分享），60 会把「发起分享 N 次」
// 截掉尾。其余提醒（跟进/SLA/线索）都远低于 60，不受影响。
func buildWecomReminderMarkdown(n wecomReminderNotice) string {
	var b strings.Builder
	b.WriteString("### " + clipRunes(n.Title, 20) + "\n")
	b.WriteString("> " + clipRunes(n.Summary, 80) + "\n")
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
