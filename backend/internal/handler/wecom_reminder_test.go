package handler

import (
	"testing"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 企业微信群机器人跟进提醒（第一百六十六轮）守门：
//  1. 到点跟进与 SLA 超时扫描都会按企业汇总推群，不占微信一次性订阅配额；
//  2. 群消息只有条数与动作，绝不带访客姓名 / 手机号（锁屏可见）；
//  3. 企业未配置 / 停用机器人时静默跳过，重复扫描不重发群消息。

func TestWecomGroupRemindersOnDueFollowAndSLA(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	sent := stubSubscribe(t, nil)
	wecomSent := stubWecomSend(t, nil)
	seedWecomBot(t, db, 1, testWecomWebhook, true)
	seedLeadNotifyEmployee(t, db, 1, 1, "o-wecom-emp", true, "enabled")
	seedTodoAdmin(t, db, 1, "o-wecom-admin", true)
	enableAdminTodoTemplate(t, "")
	enableLeadNotifyTemplate(t, "")
	useSetting(t, "lead_sla_days", "3")

	now := time.Now()
	due := now.Add(-time.Hour)
	seedFollowReminderLead(t, db, 1, 1, "wecom-due", model.LeadStatusFollowing, &due, nil)
	stale := model.Lead{
		CompanyID: 1, StaffID: 1, Status: model.LeadStatusNew,
		VisitorBid: "v-wecom-sla", SessionID: "s-wecom-sla", Source: "scan",
		CreatedAt: now.AddDate(0, 0, -5),
		Name:      "王五", Phone: "13700137000", Need: "老需求",
		RevokeBid: "revoke-wecom-sla",
	}
	require.NoError(t, db.Create(&stale).Error)

	// 到点跟进提醒
	CheckLeadFollowDue(db, config.Config{}, now)
	require.Len(t, *wecomSent, 1, "到点跟进应推一条群提醒")
	require.Equal(t, testWecomWebhook, (*wecomSent)[0].webhook)
	require.Contains(t, (*wecomSent)[0].content, "线索到点跟进")
	require.Contains(t, (*wecomSent)[0].content, "1 条线索到点待跟进")
	require.NotContains(t, (*wecomSent)[0].content, "李四")
	require.NotContains(t, (*wecomSent)[0].content, "13900139000")
	require.Len(t, *sent, 2, "订阅通知与群提醒两条通道并行，互不替代")

	// SLA 超时提醒
	CheckLeadSLA(db, config.Config{}, now)
	require.Len(t, *wecomSent, 2, "SLA 超时应再推一条群提醒")
	require.Contains(t, (*wecomSent)[1].content, "线索超时未联系")
	require.Contains(t, (*wecomSent)[1].content, "超过 3 天")
	require.NotContains(t, (*wecomSent)[1].content, "王五")
	require.NotContains(t, (*wecomSent)[1].content, "13700137000")
	require.Len(t, *sent, 3, "SLA 管理员待办通知照常发送")

	// 重复扫描：两条线索都已标记，订阅与群消息都不再增长。
	CheckLeadFollowDue(db, config.Config{}, now)
	CheckLeadSLA(db, config.Config{}, now)
	require.Len(t, *wecomSent, 2)
	require.Len(t, *sent, 3)

	// 停用机器人后静默跳过，订阅通知仍走自己的通道，互不依赖。
	require.NoError(t, db.Model(&model.CompanyWecomBot{}).
		Where("company_id = ?", 1).Update("enabled", false).Error)
	seedFollowReminderLead(t, db, 1, 1, "wecom-disabled", model.LeadStatusFollowing, &due, nil)
	CheckLeadFollowDue(db, config.Config{}, now)
	require.Len(t, *wecomSent, 2, "停用机器人后不应再发群消息")
	require.Len(t, *sent, 5, "群通道停用不影响订阅提醒")
}
