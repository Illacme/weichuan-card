package handler

import (
	"testing"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/model"
	"weichuan/internal/wechat"

	"github.com/stretchr/testify/require"
)

// 每周经营周报（C2，0204）守门：
//  1. 到点才发：未到发送时刻不发任何消息，也不写占位行；
//  2. 口径：访客按企业去重（同一访客看两名员工只算 1 人），线索按提交时间落区间，
//     已跟进 / 成交 / 放弃与线索转化看板同义（含「有跟进记录但状态未改」兜底），
//     区间边界左闭右开（上周一 00:00 含、本周一 00:00 不含）；
//  3. 通道：企业管理员待办订阅消息 + 企业群机器人（仅配了机器人的企业），
//     平台超管另收一份全平台汇总；未开提醒 / 停用企业 / 未配机器人静默跳过；
//  4. 去重：同一周期只发一次（再次扫描 + 重启补扫也不重发），下一周期正常再发；
//  5. 隐私：通知内容只有聚合计数，绝不含访客姓名 / 手机号 / 需求内容。

func TestWeeklyReportSchedule(t *testing.T) {
	mk := func(y int, m time.Month, d, hh, mm int) time.Time {
		return time.Date(y, m, d, hh, mm, 0, 0, time.Local)
	}

	// 2026-01-05 是周一：09:00 前未到点，09:00 到点，周期是上一自然周 12-29 ~ 01-04
	due, _, _ := weeklyReportSchedule(mk(2026, 1, 5, 8, 59), 1, 9)
	require.False(t, due)
	due, ps, pe := weeklyReportSchedule(mk(2026, 1, 5, 9, 0), 1, 9)
	require.True(t, due)
	require.Equal(t, "2025-12-29", ps.Format("2006-01-02"))
	require.Equal(t, "2026-01-05", pe.Format("2006-01-02"))

	// 周三仍在本周补发窗口内，周期不变
	due, ps, _ = weeklyReportSchedule(mk(2026, 1, 7, 12, 0), 1, 9)
	require.True(t, due)
	require.Equal(t, "2025-12-29", ps.Format("2006-01-02"))

	// 配置周日（7）20:00：2026-01-04 周日 19:59 未到点，20:00 到点，周期 12-22 ~ 12-28
	due, _, _ = weeklyReportSchedule(mk(2026, 1, 4, 19, 59), 7, 20)
	require.False(t, due)
	due, ps, pe = weeklyReportSchedule(mk(2026, 1, 4, 20, 0), 7, 20)
	require.True(t, due)
	require.Equal(t, "2025-12-22", ps.Format("2006-01-02"))
	require.Equal(t, "2025-12-29", pe.Format("2006-01-02"))

	// 非法配置（星期 0 / 小时 99）回落默认：周一 09:00
	due, ps, _ = weeklyReportSchedule(mk(2026, 1, 5, 9, 0), 0, 99)
	require.True(t, due)
	require.Equal(t, "2025-12-29", ps.Format("2006-01-02"))
}

func TestWeeklyReportSendsAndDedupes(t *testing.T) {
	_, db := setupStatEngine(t) // 企业 1、2 均启用
	sent := stubSubscribe(t, nil)
	wecomSent := stubWecomSend(t, nil)
	enableAdminTodoTemplate(t, "")
	useSetting(t, "weekly_report_enabled", "true")
	useSetting(t, "weekly_report_weekday", "1")
	useSetting(t, "weekly_report_hour", "9")

	seedTodoAdmin(t, db, 1, "o-wr-c1", true)
	seedTodoAdmin(t, db, 1, "o-wr-off", false) // 未开启待办提醒，不该收到
	seedTodoAdmin(t, db, 2, "o-wr-c2", true)
	seedTodoAdmin(t, db, 0, "o-wr-platform", true)
	seedWecomBot(t, db, 1, testWecomWebhook, true)

	// 企业员工
	s1 := mkStatEmployee(t, db, 1, "张三", "销售", "13800000011")
	s2 := mkStatEmployee(t, db, 1, "李四", "销售", "13800000012")
	s3 := mkStatEmployee(t, db, 2, "王五", "销售", "13800000013")

	// 上一自然周 = 2025-12-29（周一）~ 2026-01-04（周日）
	// 企业 1 访客：v1 看张三 + 李四（同一访客只算 1 人）、v2 看张三 → 2 人；
	// card_view 不是 visit、区间外（12-28 / 01-05）不计。
	mkStatEventWithVisitor(t, db, s1, "visit", "2025-12-29", "wr-v1", "scan")
	mkStatEventWithVisitor(t, db, s2, "visit", "2025-12-30", "wr-v1", "scan")
	mkStatEventWithVisitor(t, db, s1, "visit", "2026-01-04", "wr-v2", "poster")
	mkStatEventWithVisitor(t, db, s1, "card_view", "2025-12-30", "wr-v3", "scan")
	mkStatEventWithVisitor(t, db, s1, "visit", "2026-01-05", "wr-v4", "scan")
	mkStatEventWithVisitor(t, db, s1, "visit", "2025-12-28", "wr-v5", "scan")
	// 企业 2 访客 1 人
	mkStatEventWithVisitor(t, db, s3, "visit", "2025-12-31", "wr-v6", "scan")

	// 海报保存（0111，第二百零七轮）：企业 1 区间内 3 次（张三 2 次 + 李四 1 次
	// → 去重 2 人）；区间外（01-05）不计、企业视频 video_play 不是海报保存。
	// 企业 2 无海报保存 → 0 次 / 0 人（快照与文案都要正确落 0）。
	mkStatEvent(t, db, s1, "poster_save", "2025-12-29")
	mkStatEvent(t, db, s1, "poster_save", "2025-12-31")
	mkStatEvent(t, db, s2, "poster_save", "2026-01-02")
	mkStatEvent(t, db, s1, "poster_save", "2026-01-05") // 区间外（本周一）
	mkStatEvent(t, db, 0, "video_play", "2025-12-30")   // 企业视频，JOIN 归企业后不该混进海报统计

	// 发起分享（0112，第二百零八轮）：企业 1 区间内 3 次（share 事件合并名片
	// 转发与海报分享，分不出渠道）；区间外（01-05）落入下一周。企业 2 无分享 → 0。
	mkStatEvent(t, db, s1, "share", "2025-12-29")
	mkStatEvent(t, db, s1, "share", "2025-12-30")
	mkStatEvent(t, db, s2, "share", "2025-12-31")
	mkStatEvent(t, db, s1, "share", "2026-01-05") // 区间外（本周一）

	// 企业 1 线索 5 条（另加 2 条区间外诱饵）：
	//  A 待联系未跟进       → 计入线索，不计已跟进
	//  B 跟进中 + 最近跟进 → 已跟进
	//  C 已成交             → 已跟进 + 成交
	//  D 已放弃             → 已跟进 + 放弃
	//  E 待联系但有跟进记录 → 已跟进（EXISTS 兜底）
	at := func(d, hh int) time.Time {
		return time.Date(2025, 12, d, hh, 0, 0, 0, time.Local)
	}
	mkFunnelLead(t, db, 1, s1, "scan", model.LeadStatusNew, "wr-v1", at(29, 10), nil)
	followedAt := at(30, 10)
	mkFunnelLead(t, db, 1, s1, "scan", model.LeadStatusFollowing, "wr-v1", at(30, 9), &followedAt)
	mkFunnelLead(t, db, 1, s2, "poster", model.LeadStatusWon, "wr-v2", at(31, 10), &followedAt)
	mkFunnelLead(t, db, 1, s1, "scan", model.LeadStatusLost, "wr-v2", time.Date(2026, 1, 2, 10, 0, 0, 0, time.Local), &followedAt)
	leadE := mkFunnelLead(t, db, 1, s1, "scan", model.LeadStatusNew, "wr-v1", at(29, 12), nil)
	mkFunnelFollow(t, db, leadE, at(29, 13))
	// 区间外诱饵：本周一 00:00（不含）与上周日 23:59（早于起点）
	mkFunnelLead(t, db, 1, s1, "scan", model.LeadStatusWon, "wr-v4", time.Date(2026, 1, 5, 0, 0, 0, 0, time.Local), &followedAt)
	mkFunnelLead(t, db, 1, s1, "scan", model.LeadStatusWon, "wr-v5", time.Date(2025, 12, 28, 23, 59, 0, 0, time.Local), &followedAt)
	// 企业 2 线索 1 条：待联系未跟进
	mkFunnelLead(t, db, 2, s3, "scan", model.LeadStatusNew, "wr-v6", at(31, 11), nil)

	now := time.Date(2026, 1, 5, 9, 0, 0, 0, time.Local) // 周一 09:00

	// 未到点（08:59）：不发、不占位
	CheckWeeklyReport(db, config.Config{}, now.Add(-time.Minute))
	require.Empty(t, *sent, "未到发送时刻不应发订阅消息")
	require.Empty(t, *wecomSent, "未到发送时刻不应发群消息")
	var n int64
	require.NoError(t, db.Model(&model.WeeklyReport{}).Count(&n).Error)
	require.Zero(t, n, "未到点不应写周报占位行")

	// 到点：企业 1 / 企业 2 管理员待办 + 平台超管汇总，共 3 条订阅消息
	CheckWeeklyReport(db, config.Config{}, now)
	require.Len(t, *sent, 3, "企业 1、企业 2 与平台超管各一条待办订阅消息；未开提醒的管理员不收到")

	byOpenid := map[string][]wechat.SubscribeMsg{}
	for _, m := range *sent {
		byOpenid[m.msg.ToUser] = append(byOpenid[m.msg.ToUser], m.msg)
	}
	require.Len(t, byOpenid["o-wr-c1"], 1)
	require.Len(t, byOpenid["o-wr-c2"], 1)
	require.Len(t, byOpenid["o-wr-platform"], 1)
	require.Empty(t, byOpenid["o-wr-off"], "未开待办提醒的管理员不应收到周报")

	m1 := byOpenid["o-wr-c1"][0]
	require.Equal(t, "TPL-TODO", m1.TemplateID)
	require.Equal(t, "pages/admin/lead-funnel/lead-funnel", m1.Page)
	require.Equal(t, "上周经营周报", m1.Data["thing1"])
	require.Equal(t, "访客2 线索5 成交1", m1.Data["thing2"])
	require.Equal(t, "留资率250% 成交率20%", m1.Data["thing3"])

	m2 := byOpenid["o-wr-c2"][0]
	require.Equal(t, "访客1 线索1 成交0", m2.Data["thing2"])
	require.Equal(t, "留资率100% 成交率0%", m2.Data["thing3"])

	mp := byOpenid["o-wr-platform"][0]
	require.Equal(t, "pages/admin/home/home", mp.Page)
	require.Equal(t, "平台运营周报", mp.Data["thing1"])
	require.Equal(t, "访客3 线索6 成交1", mp.Data["thing2"])
	require.Equal(t, "活跃企业 2 家 · 海报保存 3 次", mp.Data["thing3"])

	// 群机器人：只有配了机器人的企业 1 收到一条，内容是日期区间 + 聚合计数
	require.Len(t, *wecomSent, 1, "只有配了群机器人的企业 1 收到周报")
	w := (*wecomSent)[0]
	require.Equal(t, testWecomWebhook, w.webhook)
	require.Contains(t, w.content, "### 上周经营周报")
	require.Contains(t, w.content, "12-29~01-04 访客 2 · 线索 5 · 已跟进 4 · 成交 1")
	require.Contains(t, w.content, "海报保存 3 次/2 人", "群机器人摘要含海报使用统计（0111，第二百零七轮）")
	require.Contains(t, w.content, "发起分享 3 次", "群机器人摘要含发起分享统计（0112，第二百零八轮）")
	require.Contains(t, w.content, "线索转化")

	// 隐私：所有通知内容只有聚合计数，不带访客姓名 / 手机号 / 需求
	for _, m := range *sent {
		for _, v := range m.msg.Data {
			require.NotContains(t, v, "13800138000")
			require.NotContains(t, v, "咨询")
		}
	}
	require.NotContains(t, w.content, "13800138000")
	require.NotContains(t, w.content, "咨询")

	// 占位行：企业 1、企业 2、平台（company_id=0）各一行，快照数值正确
	var rows []model.WeeklyReport
	require.NoError(t, db.Order("company_id asc").Find(&rows).Error)
	require.Len(t, rows, 3)
	require.Equal(t, int64(0), rows[0].CompanyID)
	require.Equal(t, "2025-12-29", rows[0].Period)
	require.Equal(t, "2025-12-29", rows[0].PeriodStart)
	require.Equal(t, "2026-01-05", rows[0].PeriodEnd)
	require.Equal(t, 3, rows[0].Visitors)
	require.Equal(t, 6, rows[0].Leads)
	require.Equal(t, 4, rows[0].Contacted)
	require.Equal(t, 1, rows[0].Won)
	require.Equal(t, 1, rows[0].Lost)
	require.Equal(t, 3, rows[0].PosterSaves, "平台行累计区间内全部海报保存（企业 1 的 3 次）")
	require.Equal(t, 2, rows[0].PosterUsers)
	require.Equal(t, 3, rows[0].Shares, "平台行累计区间内全部发起分享")
	require.Equal(t, int64(1), rows[1].CompanyID)
	require.Equal(t, 2, rows[1].Visitors)
	require.Equal(t, 5, rows[1].Leads)
	require.Equal(t, 4, rows[1].Contacted)
	require.Equal(t, 1, rows[1].Won)
	require.Equal(t, 1, rows[1].Lost)
	require.Equal(t, 3, rows[1].PosterSaves, "企业 1：张三 2 次 + 李四 1 次")
	require.Equal(t, 2, rows[1].PosterUsers, "按去重员工数，不是按次数")
	require.Equal(t, 3, rows[1].Shares, "企业 1：张三 2 次 + 李四 1 次")
	require.False(t, rows[1].SentAt.IsZero())
	require.Equal(t, int64(2), rows[2].CompanyID)
	require.Equal(t, 1, rows[2].Visitors)
	require.Equal(t, 1, rows[2].Leads)
	require.Equal(t, 0, rows[2].Contacted)
	require.Equal(t, 0, rows[2].PosterSaves, "企业 2 无海报保存 → 快照正确落 0")
	require.Equal(t, 0, rows[2].PosterUsers)
	require.Equal(t, 0, rows[2].Shares, "企业 2 无分享 → 快照正确落 0")

	// 同一周再次扫描（模拟 ticker 下一次 / 重启补扫）：不重复发、不新增占位行
	CheckWeeklyReport(db, config.Config{}, now.Add(time.Hour))
	require.Len(t, *sent, 3, "同一周第二次扫描不应重复发订阅消息")
	require.Len(t, *wecomSent, 1, "同一周第二次扫描不应重复发群消息")
	require.NoError(t, db.Model(&model.WeeklyReport{}).Count(&n).Error)
	require.EqualValues(t, 3, n)

	// 下一周：停用企业 2 跳过；企业 1 的区间是 01-05 ~ 01-11，含本周一 00:00 的线索与访客
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", 2).Update("status", "disabled").Error)
	next := now.AddDate(0, 0, 7)
	CheckWeeklyReport(db, config.Config{}, next)
	require.Len(t, *sent, 5, "下一周：企业 1 与平台超管各一条，停用企业 2 跳过")
	require.Len(t, *wecomSent, 2)
	require.Len(t, byOpenid["o-wr-c2"], 1, "停用企业的管理员不应再收到周报")

	byOpenid = map[string][]wechat.SubscribeMsg{}
	for _, m := range *sent {
		byOpenid[m.msg.ToUser] = append(byOpenid[m.msg.ToUser], m.msg)
	}
	lastC1 := byOpenid["o-wr-c1"][len(byOpenid["o-wr-c1"])-1]
	require.Equal(t, "访客1 线索1 成交1", lastC1.Data["thing2"], "区间左闭右开：01-05 00:00 的线索计入下一周")
	lastPlatform := byOpenid["o-wr-platform"][len(byOpenid["o-wr-platform"])-1]
	require.Equal(t, "访客1 线索1 成交1", lastPlatform.Data["thing2"])
	require.Equal(t, "活跃企业 1 家 · 海报保存 1 次", lastPlatform.Data["thing3"], "停用企业不计入活跃企业；01-05 的海报保存计入下一周")

	rows = nil
	require.NoError(t, db.Order("company_id asc, period asc").Find(&rows).Error)
	require.Len(t, rows, 5)
	nextRows := []model.WeeklyReport{}
	for _, r := range rows {
		if r.Period == "2026-01-05" {
			nextRows = append(nextRows, r)
		}
	}
	require.Len(t, nextRows, 2, "下一周期只有企业 1 与平台两行（停用企业 2 不再占位）")
	require.Equal(t, int64(0), nextRows[0].CompanyID)
	require.Equal(t, 1, nextRows[0].Visitors)
	require.Equal(t, 1, nextRows[0].Leads)
	require.Equal(t, 1, nextRows[0].Won)
	require.Equal(t, 1, nextRows[0].PosterSaves, "上周一 01-05 的海报保存落入下一周区间（左闭右开边界）")
	require.Equal(t, 1, nextRows[0].PosterUsers)
	require.Equal(t, 1, nextRows[0].Shares, "01-05 的发起分享同样落入下一周区间")
	require.Equal(t, int64(1), nextRows[1].CompanyID)
	require.Equal(t, 1, nextRows[1].Visitors)
	require.Equal(t, 1, nextRows[1].Leads)
	require.Equal(t, 1, nextRows[1].Contacted)
	require.Equal(t, 1, nextRows[1].Won)
	require.Equal(t, 0, nextRows[1].Lost)
	require.Equal(t, 1, nextRows[1].PosterSaves)
	require.Equal(t, 1, nextRows[1].PosterUsers)
	require.Equal(t, 1, nextRows[1].Shares)
}

func TestWeeklyReportRespectsDisabledSetting(t *testing.T) {
	_, db := setupStatEngine(t)
	sent := stubSubscribe(t, nil)
	wecomSent := stubWecomSend(t, nil)
	enableAdminTodoTemplate(t, "")
	seedTodoAdmin(t, db, 1, "o-wr-disabled", true)
	seedWecomBot(t, db, 1, testWecomWebhook, true)
	useSetting(t, "weekly_report_enabled", "false")

	now := time.Date(2026, 1, 5, 10, 0, 0, 0, time.Local)
	CheckWeeklyReport(db, config.Config{}, now)
	require.Empty(t, *sent, "关闭周报开关后不应发订阅消息")
	require.Empty(t, *wecomSent, "关闭周报开关后不应发群消息")
	var n int64
	require.NoError(t, db.Model(&model.WeeklyReport{}).Count(&n).Error)
	require.Zero(t, n, "关闭周报开关后不应写占位行")
}

func TestWeeklyReportNoRecipientsAndEmptyCompanies(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t) // 仅企业 1，无已开启待办提醒的管理员 / 群机器人
	sent := stubSubscribe(t, nil)
	wecomSent := stubWecomSend(t, nil)
	useSetting(t, "weekly_report_enabled", "true")
	useSetting(t, "weekly_report_weekday", "1")
	useSetting(t, "weekly_report_hour", "9")

	now := time.Date(2026, 1, 5, 9, 0, 0, 0, time.Local)
	require.NotPanics(t, func() { CheckWeeklyReport(db, config.Config{}, now) })
	require.Empty(t, *sent)
	require.Empty(t, *wecomSent)
	var n int64
	require.NoError(t, db.Model(&model.WeeklyReport{}).Count(&n).Error)
	require.EqualValues(t, 2, n, "无收件人也应记录占位行（企业 + 平台），避免每个 tick 重扫")

	// 空库（没有任何企业）：不报错，也不再产生平台占位行
	require.NoError(t, db.Exec("DELETE FROM company").Error)
	require.NotPanics(t, func() { CheckWeeklyReport(db, config.Config{}, now.AddDate(0, 0, 7)) })
	require.NoError(t, db.Model(&model.WeeklyReport{}).Count(&n).Error)
	require.EqualValues(t, 2, n)
}

func TestStartWeeklyReportReminderStopsCleanly(t *testing.T) {
	_, db := setupStatEngine(t)
	useSetting(t, "weekly_report_enabled", "false") // 只测调度启停，不触发真实扫描副作用
	stop := StartWeeklyReportReminder(db, config.Config{}, 10*time.Millisecond)
	time.Sleep(30 * time.Millisecond)
	require.NotPanics(t, stop)
	require.NotPanics(t, stop, "stop 用 sync.Once，重复调用安全")
}
