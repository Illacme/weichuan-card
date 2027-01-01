package handler

// 每周经营周报（第二百零四轮，C2「周报提醒」）：把「上周经营得怎么样」在固定
// 时间推给企业管理员、企业群与平台超管，让不看后台的人也能按周复盘。
//
// 与既有提醒任务的分工：
//   - CheckLeadSLA / CheckLeadFollowDue：逐条线索的事件驱动提醒，有线索才发；
//   - 本任务：周期性经营摘要，每家企业每周固定一条（没数据也发，让「上周没动静」
//     也能被看见），同一周只发一次。
//
// 口径（与线索转化看板 / 平台运营看板同一份，改任一处必须同步）：
//   - 周期：上一自然周（周一 00:00 至本周一 00:00，按调用方传入 now 的时区）；
//   - 触发：now 所在周的「weekly_report_weekday 的 weekly_report_hour 点」已过
//     （默认周一 09:00）即视为到点；到点后首次扫描发送，本周内可补发（停机后
//     重启也能收到），同一周期不再重发；
//   - 访客：区间内 stat_events.event_type='visit' 按员工归属企业分组的
//     distinct visitor_bid 数（stat_date 闭区间）；
//   - 线索 / 已跟进 / 成交 / 放弃：区间内提交（leads.created_at）的线索条数；
//     已跟进口径与线索转化看板一致（状态非待联系 / 已有最近跟进时间 / 存在跟进记录）；
//   - 通知内容只有聚合计数，绝不带访客姓名 / 手机号 / 跟进内容（锁屏可见）；
//   - 停用企业跳过；企业无收件人（没开待办提醒、没配群机器人）静默跳过，不报错；
//   - 平台超管另收一份全平台汇总（company_id = 0），收件人同为已开启待办提醒者；
//   - 去重：发送前先插入 weekly_reports 占位行，唯一键 (company_id, period)
//     冲突说明本周已发过 → 重启 / 多副本 / 多次扫描都不会重复推送。
//
// 标记不看发送结果：与 SLA / 到点跟进同口径，订阅配额与群机器人是否送达不提供
// 可靠查询，若发不出去就不标记，每个扫描周期都会重试并刷满日志。

import (
	"errors"
	"fmt"
	"log"
	"math"
	"strings"
	"sync"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/model"
	"weichuan/internal/safego"
	"weichuan/internal/setting"

	"gorm.io/gorm"
)

const (
	// DefaultWeeklyReportRemindInterval 默认扫描间隔（小时级即可：到点判定精确到整点）。
	DefaultWeeklyReportRemindInterval = time.Hour
	// 缺省触发时刻（与 setting registry 的默认值一致）：周一 09:00。
	weeklyReportDefaultWeekday = 1
	weeklyReportDefaultHour    = 9
)

// weeklyReportCntRow 按企业分组的访客计数行（与 platformOverviewCntRow 同形，
// 独立定义避免两个任务互相牵连）。
type weeklyReportCntRow struct {
	CompanyID int64 `gorm:"column:company_id"`
	Cnt       int64 `gorm:"column:cnt"`
}

// weeklyReportLeadRow 按企业分组的线索聚合行。
type weeklyReportLeadRow struct {
	CompanyID int64 `gorm:"column:company_id"`
	Leads     int64 `gorm:"column:leads"`
	Contacted int64 `gorm:"column:contacted"`
	Won       int64 `gorm:"column:won"`
	Lost      int64 `gorm:"column:lost"`
}

// weeklyReportPosterRow 按企业分组的海报保存聚合行（0111，第二百零七轮）。
// stat_events 进水口已按员工归属企业落好 company_id，直接分组即可。
type weeklyReportPosterRow struct {
	CompanyID int64 `gorm:"column:company_id"`
	Saves     int64 `gorm:"column:saves"`
	Users     int64 `gorm:"column:users"`
}

// weeklyReportStats 一份周报快照（企业 / 平台汇总共用）。
type weeklyReportStats struct {
	Visitors    int64
	Leads       int64
	Contacted   int64
	Won         int64
	Lost        int64
	PosterSaves int64 // 区间海报保存次数（员工发朋友圈前最后一步的代理信号）
	PosterUsers int64 // 区间保存过海报的去重员工数（功能渗透率）
	Shares      int64 // 区间发起分享次数（share 事件，含名片转发与海报分享，分不出渠道故合并）
}

// weeklyReportSchedule 判断 now 是否已到本周的周报发送时间，并给出报告周期
// （上一自然周）。weekday：1=周一 … 7=周日；hour：0~23（服务端本地时区）。
// 返回的 periodStart 为上周一 00:00，periodEnd 为本周一 00:00（不含）。
func weeklyReportSchedule(now time.Time, weekday, hour int) (due bool, periodStart, periodEnd time.Time) {
	if weekday < 1 || weekday > 7 {
		weekday = weeklyReportDefaultWeekday
	}
	if hour < 0 || hour > 23 {
		hour = weeklyReportDefaultHour
	}
	loc := now.Location()
	d := now.In(loc)
	// 本周一 00:00：Go 的 Weekday 周日=0，先转成周一=0 的偏移。
	offset := (int(d.Weekday()) + 6) % 7
	weekStart := time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, loc).AddDate(0, 0, -offset)
	// 用 time.Date 直接构造触发时刻（日期溢出自动进位），避免 Add 跨夏令时的偏差。
	dueAt := time.Date(weekStart.Year(), weekStart.Month(), weekStart.Day()+weekday-1, hour, 0, 0, 0, loc)
	if d.Before(dueAt) {
		return false, time.Time{}, time.Time{}
	}
	return true, weekStart.AddDate(0, 0, -7), weekStart
}

// CheckWeeklyReport 在到点时汇总上一自然周经营数据并推送周报。
//
// now 由调用方传入（启动时 / 每个 tick / 测试），不在这里取 time.Now()——
// 便于用固定时间验证「到点才发、没到点不发、同一周不重复发」。
func CheckWeeklyReport(db *gorm.DB, cfg config.Config, now time.Time) {
	if db == nil {
		return
	}
	if !setting.GetBool("weekly_report_enabled", true) {
		return
	}
	weekday := setting.GetInt("weekly_report_weekday", weeklyReportDefaultWeekday)
	hour := setting.GetInt("weekly_report_hour", weeklyReportDefaultHour)
	due, periodStart, periodEnd := weeklyReportSchedule(now, weekday, hour)
	if !due {
		return
	}

	period := periodStart.Format("2006-01-02")
	startDate := periodStart.Format("2006-01-02")
	endExclDate := periodEnd.Format("2006-01-02")                   // 区间止（不含）：本周一
	endInclDate := periodEnd.AddDate(0, 0, -1).Format("2006-01-02") // 区间止（含）：上周日

	var comps []model.Company
	if err := db.Select("id, name, status").Order("id asc").Find(&comps).Error; err != nil {
		log.Printf("[WEEKLY][REPORT] 查询企业列表失败：%v", err)
		return
	}

	// 0. 本周已发过的企业 / 平台先读出来跳过，避免每次扫描都去撞唯一键（gorm 会把
	//    唯一键冲突当错误打日志，明明已处理过，却会在线上日志里刷出一片红字）。
	//    并发下仍以 claimWeeklyReport 的 INSERT 唯一键为最终防线。
	claimedSet := map[int64]bool{}
	{
		var ids []int64
		if err := db.Model(&model.WeeklyReport{}).Where("period = ?", period).
			Pluck("company_id", &ids).Error; err != nil {
			log.Printf("[WEEKLY][REPORT] 查询本周周报发送记录失败：%v", err)
			return
		}
		for _, id := range ids {
			claimedSet[id] = true
		}
	}

	// 1. 区间访客：stat_events 只存 staff_id，必须先经 employees 归到企业再聚合。
	//    只认 visit 事件（企业视频播放是 staff_id=0 的 video_play，不会混进来）。
	visitorCnt := map[int64]int64{}
	{
		var rows []weeklyReportCntRow
		if err := db.Table("stat_events").
			Joins("JOIN employees ON employees.staff_id = stat_events.staff_id").
			Where("stat_events.event_type = ?", "visit").
			Where("stat_events.stat_date >= ? AND stat_events.stat_date <= ?", startDate, endInclDate).
			Select("employees.company_id AS company_id, COUNT(DISTINCT stat_events.visitor_bid) AS " + sqlQuote(db, "cnt")).
			Group("employees.company_id").Scan(&rows).Error; err != nil {
			log.Printf("[WEEKLY][REPORT] 统计区间访客失败：%v", err)
			return
		}
		for _, r := range rows {
			visitorCnt[r.CompanyID] = r.Cnt
		}
	}

	// 1.5 区间海报保存（0111，第二百零七轮）：员工把海报存进相册 = 发朋友圈前
	//     最后一步，是「每日换一张」功能使用率最强的代理信号。按次数与去重
	//     员工数两个口径聚合。与访客统计同构：stat_events 只存 staff_id，
	//     经 employees 归到企业再聚合（企业视频 staff_id=0 是 video_play 不混）。
	posterMap := map[int64]weeklyReportPosterRow{}
	{
		var rows []weeklyReportPosterRow
		if err := db.Table("stat_events").
			Joins("JOIN employees ON employees.staff_id = stat_events.staff_id").
			Where("stat_events.event_type = ?", "poster_save").
			Where("stat_events.stat_date >= ? AND stat_events.stat_date <= ?", startDate, endInclDate).
			Select("employees.company_id AS company_id, COUNT(*) AS " + sqlQuote(db, "saves") +
				", COUNT(DISTINCT stat_events.staff_id) AS " + sqlQuote(db, "users")).
			Group("employees.company_id").Scan(&rows).Error; err != nil {
			log.Printf("[WEEKLY][REPORT] 统计区间海报保存失败：%v", err)
			return
		}
		for _, r := range rows {
			posterMap[r.CompanyID] = r
		}
	}

	// 1.6 区间发起分享（0112，第二百零八轮）：share 事件含名片转发与海报分享
	//     （showShareImageMenu 只回「面板打开」，微信不回传用户最终选项，分不出
	//     发给朋友 / 朋友圈 / 收藏，故合并按次计）。与海报保存同构聚合。
	shareCnt := map[int64]int64{}
	{
		var rows []weeklyReportCntRow
		if err := db.Table("stat_events").
			Joins("JOIN employees ON employees.staff_id = stat_events.staff_id").
			Where("stat_events.event_type = ?", "share").
			Where("stat_events.stat_date >= ? AND stat_events.stat_date <= ?", startDate, endInclDate).
			Select("employees.company_id AS company_id, COUNT(*) AS " + sqlQuote(db, "cnt")).
			Group("employees.company_id").Scan(&rows).Error; err != nil {
			log.Printf("[WEEKLY][REPORT] 统计区间发起分享失败：%v", err)
			return
		}
		for _, r := range rows {
			shareCnt[r.CompanyID] = r.Cnt
		}
	}

	// 2. 区间线索：按提交时间（created_at）收窄，与线索转化看板同一口径。
	//    已跟进 = 状态非待联系，或已记最近跟进时间，或存在跟进记录（EXISTS 兜底
	//    跟进后未改状态的旧数据），与 lead_funnel.go 的 isContacted 同义。
	leadMap := map[int64]weeklyReportLeadRow{}
	{
		var rows []weeklyReportLeadRow
		if err := db.Table("leads").
			Select("company_id, COUNT(*) AS "+sqlQuote(db, "leads")+
				", SUM(CASE WHEN status <> ? OR last_follow_at IS NOT NULL OR EXISTS (SELECT 1 FROM lead_follows WHERE lead_follows.lead_id = leads.id) THEN 1 ELSE 0 END) AS "+sqlQuote(db, "contacted")+
				", SUM(CASE WHEN status = ? THEN 1 ELSE 0 END) AS "+sqlQuote(db, "won")+
				", SUM(CASE WHEN status = ? THEN 1 ELSE 0 END) AS "+sqlQuote(db, "lost"),
				model.LeadStatusNew, model.LeadStatusWon, model.LeadStatusLost).
			Where("created_at >= ? AND created_at < ?", startDate+" 00:00:00", endExclDate+" 00:00:00").
			Group("company_id").Scan(&rows).Error; err != nil {
			log.Printf("[WEEKLY][REPORT] 统计区间线索失败：%v", err)
			return
		}
		for _, r := range rows {
			leadMap[r.CompanyID] = r
		}
	}

	companySent, skipped, active := 0, 0, 0
	var platformStats weeklyReportStats
	for _, comp := range comps {
		lr := leadMap[comp.ID]
		pr := posterMap[comp.ID]
		st := weeklyReportStats{
			Visitors:    visitorCnt[comp.ID],
			Leads:       lr.Leads,
			Contacted:   lr.Contacted,
			Won:         lr.Won,
			Lost:        lr.Lost,
			PosterSaves: pr.Saves,
			PosterUsers: pr.Users,
			Shares:      shareCnt[comp.ID],
		}
		platformStats.Visitors += st.Visitors
		platformStats.Leads += st.Leads
		platformStats.Contacted += st.Contacted
		platformStats.Won += st.Won
		platformStats.Lost += st.Lost
		platformStats.PosterSaves += st.PosterSaves
		platformStats.PosterUsers += st.PosterUsers
		platformStats.Shares += st.Shares

		// 停用企业不提醒：它本来就不提供服务，发周报只会制造噪音。
		if comp.Status != "" && comp.Status != "enabled" {
			skipped++
			continue
		}
		if st.Visitors > 0 || st.Leads > 0 {
			active++
		}
		if claimedSet[comp.ID] {
			continue // 本周已发过
		}

		claimed, err := claimWeeklyReport(db, comp.ID, period, startDate, endExclDate, st, now)
		if err != nil {
			log.Printf("[WEEKLY][REPORT] 记录周报失败 company=%d period=%s err=%v", comp.ID, period, err)
			continue
		}
		if !claimed {
			continue // 本周已发过（或其它副本已占位）
		}
		companySent++

		dispatchAdminTodo(db, cfg, adminTodoNotice{
			CompanyID: comp.ID,
			Subject:   "上周经营周报",
			Summary:   fmt.Sprintf("访客%d 线索%d 成交%d", st.Visitors, st.Leads, st.Won),
			Remark:    weeklyReportRemark(st),
			Page:      "pages/admin/lead-funnel/lead-funnel",
		})
		// 企业微信群机器人（企微 / 钉钉 / 飞书）：同一条周报推群，不占管理员的
		// 微信一次性订阅配额；内容只有聚合计数与日期区间，不带任何访客 PII。
		// 海报统计（第二百零七轮）：让管理员每周看到海报功能的渗透与活跃——
		// 使用率是整个获客闭环的引擎。
		dispatchWecomReminder(db, wecomReminderNotice{
			CompanyID: comp.ID,
			Title:     "上周经营周报",
			Summary: fmt.Sprintf("%s~%s 访客 %d · 线索 %d · 已跟进 %d · 成交 %d · 海报保存 %d 次/%d 人 · 发起分享 %d 次",
				startDate[5:], endInclDate[5:], st.Visitors, st.Leads, st.Contacted, st.Won, st.PosterSaves, st.PosterUsers, st.Shares),
			Hint: "登录管理后台或小程序「线索转化」查看明细",
		})
	}

	// 3. 平台超管周报：全平台汇总一条（company_id = 0 占位）。
	platformSent := false
	if len(comps) > 0 && !claimedSet[0] {
		claimed, err := claimWeeklyReport(db, 0, period, startDate, endExclDate, platformStats, now)
		if err != nil {
			log.Printf("[WEEKLY][REPORT] 记录平台周报失败 period=%s err=%v", period, err)
		} else if claimed {
			platformSent = true
			dispatchPlatformAdminTodo(db, cfg, adminTodoNotice{
				Subject: "平台运营周报",
				Summary: fmt.Sprintf("访客%d 线索%d 成交%d", platformStats.Visitors, platformStats.Leads, platformStats.Won),
				Remark:  fmt.Sprintf("活跃企业 %d 家 · 海报保存 %d 次", active, platformStats.PosterSaves),
				Page:    "pages/admin/home/home",
			})
		}
	}

	if companySent > 0 || platformSent {
		log.Printf("[WEEKLY][REPORT] 周报已触发：企业 %d 家（停用跳过 %d 家），平台汇总=%v，周期 %s ~ %s",
			companySent, skipped, platformSent, startDate, endInclDate)
	}
}

// weeklyReportRemark 订阅消息第三项（≤20 字）：只放两个比率，不放任何细节。
func weeklyReportRemark(st weeklyReportStats) string {
	return fmt.Sprintf("留资率%d%% 成交率%d%%",
		int(math.Round(leadFunnelRatio(st.Leads, st.Visitors)*100)),
		int(math.Round(leadFunnelRatio(st.Won, st.Leads)*100)))
}

// claimWeeklyReport 尝试为（企业 / 平台, 周期）占位。返回 true 表示本次由当前
// 调用负责发送；唯一键冲突 = 同一周已发过（或其它副本已占位），返回 false,nil。
func claimWeeklyReport(db *gorm.DB, companyID int64, period, startDate, endExclDate string, st weeklyReportStats, now time.Time) (bool, error) {
	row := model.WeeklyReport{
		CompanyID:   companyID,
		Period:      period,
		PeriodStart: startDate,
		PeriodEnd:   endExclDate,
		Visitors:    int(st.Visitors),
		Leads:       int(st.Leads),
		Contacted:   int(st.Contacted),
		Won:         int(st.Won),
		Lost:        int(st.Lost),
		PosterSaves: int(st.PosterSaves),
		PosterUsers: int(st.PosterUsers),
		Shares:      int(st.Shares),
		SentAt:      now,
	}
	if err := db.Create(&row).Error; err != nil {
		if isWeeklyReportDuplicate(err) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

// isWeeklyReportDuplicate 判断唯一键冲突（覆盖 MySQL / SQLite / PostgreSQL 三种方言，
// 以及 gorm 开启 TranslateError 后的 ErrDuplicatedKey）。
func isWeeklyReportDuplicate(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, gorm.ErrDuplicatedKey) {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "duplicate entry") ||
		strings.Contains(msg, "unique constraint failed") ||
		strings.Contains(msg, "duplicate key value violates unique constraint") ||
		strings.Contains(msg, "unique constraint")
}

// StartWeeklyReportReminder 启动后台定期扫描并发送周报，返回停止函数。
// 与 StartLeadFollowReminder 同构：stop() 返回时协程必然已退出。
func StartWeeklyReportReminder(db *gorm.DB, cfg config.Config, interval time.Duration) (stop func()) {
	if interval <= 0 {
		interval = DefaultWeeklyReportRemindInterval
	}
	ticker := time.NewTicker(interval)
	done := make(chan struct{})
	stopped := make(chan struct{})
	var once sync.Once
	safego.Run("weekly.report", func() {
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
				CheckWeeklyReport(db, cfg, time.Now())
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
