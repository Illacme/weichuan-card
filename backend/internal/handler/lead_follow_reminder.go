package handler

import (
	"fmt"
	"log"
	"sync"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/model"
	"weichuan/internal/safego"

	"gorm.io/gorm"
)

// 线索到点跟进提醒（0102，增长项 2「移动跟进闭环」期 B）。
//
// 背景：0101 把「约定的下次跟进时间」冗余在 leads.next_follow_at（有索引），
// 并允许每次记跟进时重设或清空。但只有时间没有提醒，约定就只是列表里的一行字：
// 员工忙起来不会主动回来翻，管理员也看不到哪条线索到了该跟的日子。
//
// 口径（与 CheckLeadSLA 同构，避免两套扫描逻辑各说各话）：
//   - 扫 leads.next_follow_at IS NOT NULL AND <= now 且 next_follow_notified_at IS NULL，
//     只扫未终结状态（new / following）——已成交（won）/ 已放弃（lost）不再催；
//   - 按企业汇总发一条管理员待办（待办提醒模板），按（企业, 名片主人）汇总发一条
//     员工提醒（新线索提醒模板，要求员工本人开过提醒且绑了微信）；
//   - 同一条线索的一次约定只提醒一次：发完写 next_follow_notified_at = now；
//     新增跟进记录重设 next_follow_at 时由 createLeadFollow 清回 NULL，新约定重新计时；
//   - 单次最多处理 leadFollowDueBatch 条，超出的留到下一个 tick——避免一次扫描把
//     大量订阅消息同时打出去（一次性订阅配额有限，也避免拖慢启动）；
//   - 通知内容只有条数，绝不带访客姓名 / 手机号等 PII（卡片会出现在锁屏上）。
//
// 标记不看发送结果：一次性订阅是否还有配额微信不提供查询接口（43101 是常态），
// 若因为没发出去就不标记，每 10 分钟都会重扫同一批线索、刷满日志。与 SLA 同口径。

const (
	// leadFollowDueBatch 单次扫描处理上限。
	leadFollowDueBatch = 500
	// DefaultLeadFollowRemindInterval 默认扫描间隔。
	// next_follow_at 精确到分钟（端上约定某天，落库为当天 09:00），10 分钟足以
	// 在约定时间后尽快提醒，又不会空转太频繁。
	DefaultLeadFollowRemindInterval = 10 * time.Minute
)

// leadFollowDueRow 扫描命中的一行（只取分组与去重需要的列）。
type leadFollowDueRow struct {
	ID           int64     `gorm:"column:id"`
	CompanyID    int64     `gorm:"column:company_id"`
	StaffID      int64     `gorm:"column:staff_id"`
	NextFollowAt time.Time `gorm:"column:next_follow_at"`
}

// CheckLeadFollowDue 扫描已到点的下次跟进约定并发送提醒。
//
// now 由调用方传入（启动时 / 每个 tick / 测试），不在这里取 time.Now()——
// 便于用固定时间验证「到点才发、没到点不发」。
func CheckLeadFollowDue(db *gorm.DB, cfg config.Config, now time.Time) {
	if db == nil {
		return
	}
	var rows []leadFollowDueRow
	err := db.Model(&model.Lead{}).
		Where("next_follow_at IS NOT NULL AND next_follow_at <= ? AND next_follow_notified_at IS NULL AND status IN ?",
			now, []string{model.LeadStatusNew, model.LeadStatusFollowing}).
		Select("id, company_id, staff_id, next_follow_at").
		Order("next_follow_at, id").
		Limit(leadFollowDueBatch).
		Find(&rows).Error
	if err != nil {
		log.Printf("[LEAD][FOLLOW] 扫描到点跟进线索失败：%v", err)
		return
	}
	if len(rows) == 0 {
		return
	}

	// 按企业、按（企业, 名片主人）分别汇总：一条线索只发两条聚合提醒，
	// 不逐条发——否则 10 条到期线索会把管理员与员工的一次性订阅配额瞬间打光。
	companyCounts := make(map[int64]int)
	type staffKey struct {
		CompanyID int64
		StaffID   int64
	}
	staffCounts := make(map[staffKey]int)
	for _, r := range rows {
		companyCounts[r.CompanyID]++
		if r.StaffID > 0 {
			staffCounts[staffKey{CompanyID: r.CompanyID, StaffID: r.StaffID}]++
		}
	}

	for companyID, count := range companyCounts {
		dispatchAdminTodo(db, cfg, adminTodoNotice{
			CompanyID: companyID,
			Subject:   "线索到点跟进",
			Summary:   fmt.Sprintf("%d 条线索待跟进", count),
			Remark:    "点开访客线索查看并跟进",
			Page:      "pages/admin/leads/leads",
		})
		// 企业微信群机器人（第一百六十六轮）：同一份汇总也推群，不占管理员的
		// 微信一次性订阅配额；内容只有条数，不带任何访客 PII。
		dispatchWecomReminder(db, wecomReminderNotice{
			CompanyID: companyID,
			Title:     "线索到点跟进",
			Summary:   fmt.Sprintf("%d 条线索到点待跟进", count),
			Hint:      "登录后台或小程序「访客线索」记录跟进",
		})
	}
	for k, count := range staffCounts {
		// 复用员工「新线索提醒」通道（lead_notify 开关 + leadNotifyTemplate）：
		// 收件人过滤（未开提醒 / 未绑微信 / 已禁用 / 未配模板）由 notifyEmployeeLead 负责，
		// 不为一次提醒另开模板与授权流程——用户同意的是「线索提醒」这件事本身。
		dispatchEmployeeLead(db, cfg, employeeLeadNotice{
			CompanyID: k.CompanyID,
			StaffID:   k.StaffID,
			Subject:   "跟进提醒",
			Summary:   fmt.Sprintf("%d 条线索到点跟进", count),
			Remark:    "点开访客线索记录跟进",
			Page:      "pages/employee/leads/leads",
		})
	}

	// 逐行标记，条件带上读到的 next_follow_at：扫描与标记之间若有人刚记了新跟进
	// 并重设了时间（甚至清空），这次标记不该把新约定误记为「已提醒」。
	for _, r := range rows {
		if err := db.Model(&model.Lead{}).
			Where("id = ? AND next_follow_at = ? AND next_follow_notified_at IS NULL", r.ID, r.NextFollowAt).
			UpdateColumn("next_follow_notified_at", now).Error; err != nil {
			log.Printf("[LEAD][FOLLOW] 标记到点跟进已提醒失败 lead=%d err=%v", r.ID, err)
		}
	}
	log.Printf("[LEAD][FOLLOW] 到点跟进提醒已触发：%d 条线索，%d 家企业，%d 位员工",
		len(rows), len(companyCounts), len(staffCounts))
}

// StartLeadFollowReminder 启动后台定期扫描到点跟进线索，返回停止函数。
// 与 StartStatEventsPurge 同构：stop() 返回时协程必然已退出。
func StartLeadFollowReminder(db *gorm.DB, cfg config.Config, interval time.Duration) (stop func()) {
	if interval <= 0 {
		interval = DefaultLeadFollowRemindInterval
	}
	ticker := time.NewTicker(interval)
	done := make(chan struct{})
	stopped := make(chan struct{})
	var once sync.Once
	safego.Run("lead.follow.remind", func() {
		defer ticker.Stop()
		defer close(stopped)
		for {
			select {
			case <-done:
				return
			default:
			}
			select {
			case <-ticker.C:
				CheckLeadFollowDue(db, cfg, time.Now())
			case <-done:
				return
			}
		}
	})
	return func() {
		once.Do(func() {
			close(done)
			<-stopped
		})
	}
}
