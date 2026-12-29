package handler

import (
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"weichuan/internal/middleware"
	"weichuan/internal/model"
	"weichuan/internal/setting"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// 通知通道投递状态（0105）：把群机器人、企微/钉钉定向提醒、微信一次性订阅
// 三条外部通道的最近成功 / 失败结果汇总到同一张表，供「消息通知」页一眼看清。
//
// 为什么需要：此前只有 43101（订阅额度用尽 / 未授权）会落「补充授权」标记，
// 模板字段错、无效 openid、微信超时等其它失败只写日志——管理员看到的现象
// 是「明明配好了却收不到」，无从判断是没触发、没配模板还是接口报错。
// 群机器人与定向提醒虽有各自的 last_error，却分散在两个页签里。
//
// 严格边界：
//   - 只记受控中文提示与固定事项标题，绝不写 webhook / Secret / openid /
//     访客姓名与手机号（锁屏与管理后台都不扩大 PII 面）；
//   - 写状态失败只记日志，不阻断业务通知，也不改变任何发送决策；
//   - 成功时清零失败计数与错误，避免历史错误长期误导管理员。

const (
	notifyChannelBot       = "bot"
	notifyChannelDirected  = "directed_app"
	notifyChannelSubscribe = "wx_subscribe"
)

// recordNotifyDelivery 记录一次通道投递结果。errText 为空表示成功，非空表示失败。
func recordNotifyDelivery(db *gorm.DB, companyID int64, channel, subject, errText string, now time.Time) {
	if db == nil || companyID < 0 || channel == "" {
		return
	}
	var row model.NotifyDeliveryState
	err := db.Where("company_id = ? AND channel = ?", companyID, channel).First(&row).Error
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		log.Printf("[NOTIFY-HEALTH] 查询投递状态失败 company=%d channel=%s err=%v", companyID, channel, err)
		return
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		row = model.NotifyDeliveryState{
			CompanyID: companyID, Channel: channel, CreatedAt: now, UpdatedAt: now,
		}
		if e := db.Create(&row).Error; e != nil {
			log.Printf("[NOTIFY-HEALTH] 初始化投递状态失败 company=%d channel=%s err=%v", companyID, channel, e)
			return
		}
	}
	vals := map[string]any{"updated_at": now}
	if errText == "" {
		vals["last_ok_at"] = now
		vals["last_error"] = ""
		vals["last_error_at"] = nil
		vals["fail_count"] = 0
		vals["last_subject"] = ""
	} else {
		vals["last_error"] = clipRunes(errText, 200)
		vals["last_error_at"] = now
		vals["last_subject"] = clipRunes(subject, 60)
		vals["fail_count"] = gorm.Expr("fail_count + 1")
	}
	if e := db.Model(&model.NotifyDeliveryState{}).
		Where("company_id = ? AND channel = ?", companyID, channel).Updates(vals).Error; e != nil {
		log.Printf("[NOTIFY-HEALTH] 更新投递状态失败 company=%d channel=%s err=%v", companyID, channel, e)
	}
}

// isTransientNotifyErr 判断是否为「重试一次有机会成功」的瞬时故障。
// 只覆盖网络异常、HTTP 5xx 与厂商限频（企微 / 钉钉 45009 / 429，飞书 11232 / 99991400）；
// 凭据错、参数错、成员不在可见范围、订阅 43101 一律不重试，避免放大无效请求。
func isTransientNotifyErr(err error) bool {
	if err == nil {
		return false
	}
	var botErr wecomAPIError
	if errors.As(err, &botErr) {
		return botErr.Code == 45009 || botErr.Code == 429
	}
	var appErr wecomAppAPIError
	if errors.As(err, &appErr) {
		if appErr.Code == 45009 || appErr.Code == 429 {
			return true
		}
		return appErr.Provider == directedFeishu && (appErr.Code == 11232 || appErr.Code == 99991400)
	}
	msg := err.Error()
	return strings.HasPrefix(msg, "网络异常") || strings.HasPrefix(msg, "HTTP 5")
}

type notifyHealthItem struct {
	Channel     string     `json:"channel"`
	Label       string     `json:"label"`
	Tab         string     `json:"tab"`
	Configured  bool       `json:"configured"`
	Enabled     bool       `json:"enabled"`
	LastOKAt    *time.Time `json:"lastOkAt"`
	LastError   string     `json:"lastError"`
	LastErrorAt *time.Time `json:"lastErrorAt"`
	FailCount   int        `json:"failCount"`
	LastSubject string     `json:"lastSubject"`
}

type notifyHealthPayload struct {
	CompanyID int64              `json:"companyId"`
	Channels  []notifyHealthItem `json:"channels"`
}

// RegisterNotifyHealthAdmin 暴露本企业三通道投递状态，按 targetCompanyID 隔离。
// 只读接口，不记审计；失败文案已在写入侧脱敏，这里直接原样回给本企业管理者。
func RegisterNotifyHealthAdmin(r *gin.Engine, db *gorm.DB) {
	admin := middleware.AuthMiddleware(db, "admin")
	r.GET("/api/admin/notify/health", admin, func(c *gin.Context) {
		companyID := targetCompanyID(c)
		var states []model.NotifyDeliveryState
		if err := db.Where("company_id = ?", companyID).Find(&states).Error; err != nil {
			dbWriteFailed(c, "读取通知投递状态", "读取失败，请稍后重试", err)
			return
		}
		stateOf := func(channel string) (model.NotifyDeliveryState, bool) {
			for _, s := range states {
				if s.Channel == channel {
					return s, true
				}
			}
			return model.NotifyDeliveryState{}, false
		}
		items := []notifyHealthItem{
			{Channel: notifyChannelBot, Label: "群机器人", Tab: "bot"},
			{Channel: notifyChannelDirected, Label: "定向提醒", Tab: "app"},
			{Channel: notifyChannelSubscribe, Label: "微信订阅消息", Tab: ""},
		}
		var bot model.CompanyWecomBot
		if err := db.Where("company_id = ?", companyID).First(&bot).Error; err == nil {
			items[0].Configured = bot.WebhookEnc != ""
			items[0].Enabled = bot.Enabled
		}
		var app model.CompanyWecomApp
		if err := db.Where("company_id = ?", companyID).First(&app).Error; err == nil {
			items[1].Configured = directedCredentialComplete(&app)
			items[1].Enabled = app.Enabled
		}
		items[2].Configured = setting.GetString("wx_tmpl_admin_todo", "") != "" ||
			setting.GetString("wx_tmpl_lead_notify", "") != ""
		items[2].Enabled = items[2].Configured
		for i := range items {
			if s, ok := stateOf(items[i].Channel); ok {
				items[i].LastOKAt = s.LastOKAt
				items[i].LastError = s.LastError
				items[i].LastErrorAt = s.LastErrorAt
				items[i].FailCount = s.FailCount
				items[i].LastSubject = s.LastSubject
			}
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": notifyHealthPayload{
			CompanyID: companyID, Channels: items,
		}})
	})
}
