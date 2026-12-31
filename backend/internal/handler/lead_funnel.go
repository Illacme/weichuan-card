package handler

import (
	"math"
	"net/http"
	"sort"
	"time"

	"weichuan/internal/model"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// 线索转化看板（第二百轮）：把「访客 → 留资 → 跟进 → 成交」串成一张看板。
//
// 与既有 GET /api/admin/leads/conversion 的关系：
//   - 老接口只回答「访客里多少人留了资、各来源多少」，服务访客线索页顶部的小卡片；
//   - 本接口面向独立看板：同一区间内补齐「已跟进 / 成交 / 放弃」、按来源与按员工拆分、
//     以及按天新增趋势与平均首次跟进耗时。
//
// 口径（页面与 OpenAPI 同一份，改任一处必须同步）：
//   - 访客：区间内有过 visit 事件的不同匿名访客（stat_events.stat_date，按日）；
//   - 线索：区间内提交的线索条数（leads.created_at，按时间），含尚未被跟进的新线索；
//   - 留资访客：区间内的线索中，访客标识同时出现在区间访客集合里的人数（去重）；
//     访客留资率 = 留资访客 / 访客；两侧都先收窄到同一区间再做交集，不做跨区间归因；
//   - 已跟进：线索状态已不是「待联系」，或已记过跟进记录 / 有最近跟进时间；
//   - 已成交：当前状态为 won；已放弃：当前状态为 lost；
//   - 跟进率 = 已跟进 / 线索；成交率 = 已成交 / 线索；
//   - 平均首次跟进耗时（小时）= 区间内线索的首条跟进记录时间 − 线索提交时间 的平均值；
//     只统计有跟进记录且耗时不小于 0 的线索，无样本时出 null；
//   - 按来源：固定输出全部已知来源（含既有 conversion 漏掉的 company），另把脏数据里
//     出现过的其它来源追在末尾，保证不丢数；
//   - 按员工：只列区间内有线索的员工（按线索数降序、成交数降序、员工编号升序）；
//   - 趋势：按线索提交日（服务端本地时区）聚合；from/to 都给且跨度 ≤ 366 天时补齐
//     无数据的日期为 0，否则只回有数据的日期。
//
// 隐私：本接口只聚合计数，不读取、不解密任何线索 PII；租户边界沿用 scopeCond，
// 访客侧按区间内可见员工的 staff_id 收窄，线索与跟进按 company_id 收窄。
type leadFunnelLeadRow struct {
	ID           int64
	StaffID      int64
	Source       string
	Status       string
	VisitorBid   string
	LastFollowAt *time.Time
	CreatedAt    time.Time
}

type leadFunnelFollowRow struct {
	LeadID    int64
	CreatedAt time.Time
}

// leadFunnelSources 是看板里的来源固定顺序：与 statSourceTypes 白名单一致，
// 并把 company 补进来（既有 conversion 的 bySource 只列了六个）。
var leadFunnelSources = []string{"scan", "share_card", "search", "poster", "company", "unknown", "other"}

type leadFunnelSourceAcc struct {
	visitors          int64
	leads             int64
	convertedVisitors int64
	contacted         int64
	won               int64
	lost              int64
	convertedSet      map[string]bool
}

type leadFunnelStaffAcc struct {
	staffID   int64
	leads     int64
	contacted int64
	won       int64
	lost      int64
}

type leadFunnelTrendAcc struct {
	leads     int64
	contacted int64
	won       int64
	lost      int64
}

type leadFunnelSourceRow struct {
	Source            string  `json:"source"`
	Visitors          int64   `json:"visitors"`
	Leads             int64   `json:"leads"`
	ConvertedVisitors int64   `json:"convertedVisitors"`
	ConversionRate    float64 `json:"conversionRate"`
	Contacted         int64   `json:"contacted"`
	Won               int64   `json:"won"`
	Lost              int64   `json:"lost"`
	FollowRate        float64 `json:"followRate"`
	WonRate           float64 `json:"wonRate"`
}

type leadFunnelStaffRow struct {
	StaffID    int64   `json:"staffId"`
	StaffName  string  `json:"staffName"`
	Leads      int64   `json:"leads"`
	Contacted  int64   `json:"contacted"`
	Won        int64   `json:"won"`
	Lost       int64   `json:"lost"`
	FollowRate float64 `json:"followRate"`
	WonRate    float64 `json:"wonRate"`
}

type leadFunnelTrendRow struct {
	Date      string `json:"date"`
	Leads     int64  `json:"leads"`
	Contacted int64  `json:"contacted"`
	Won       int64  `json:"won"`
	Lost      int64  `json:"lost"`
}

func leadFunnelRatio(n, d int64) float64 {
	if d <= 0 {
		return 0
	}
	return float64(n) / float64(d)
}

// leadFunnelHandler GET /api/admin/leads/funnel：线索转化看板聚合。
func leadFunnelHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		from, to, ok := statDateRange(c)
		if !ok {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "日期参数错误"})
			return
		}

		// 1. 租户内可见员工（员工侧收窄 + 按员工表要用的姓名）。
		var emps []model.Employee
		db.Select("staff_id, name").Scopes(scopeCond(c)).Find(&emps)
		staffIDs := make([]int64, 0, len(emps))
		staffNames := make(map[int64]string, len(emps))
		for _, e := range emps {
			staffIDs = append(staffIDs, e.StaffID)
			staffNames[e.StaffID] = e.Name
		}

		// 2. 区间访客：与既有 conversion 同口径，按员工收窄后取 distinct visitor_bid。
		var visitorBids []string
		if len(staffIDs) > 0 {
			vq := db.Model(&model.StatEvent{}).
				Where("event_type = ?", "visit").
				Where("staff_id IN ?", staffIDs)
			if from != "" {
				vq = vq.Where("stat_date >= ?", from)
			}
			if to != "" {
				vq = vq.Where("stat_date <= ?", to)
			}
			vq.Distinct("visitor_bid").Pluck("visitor_bid", &visitorBids)
		}
		visitorSet := make(map[string]bool, len(visitorBids))
		for _, b := range visitorBids {
			visitorSet[b] = true
		}
		totalVisitors := int64(len(visitorSet))

		// 3. 访客按来源分布（同一区间 / 同一员工集合）。
		srcAcc := make(map[string]*leadFunnelSourceAcc, len(leadFunnelSources))
		srcOf := func(s string) *leadFunnelSourceAcc {
			a, ok := srcAcc[s]
			if !ok {
				a = &leadFunnelSourceAcc{convertedSet: map[string]bool{}}
				srcAcc[s] = a
			}
			return a
		}
		if len(staffIDs) > 0 {
			var visitRows []struct {
				Source   string `gorm:"column:source"`
				Visitors int64  `gorm:"column:visitors"`
			}
			vs := db.Model(&model.StatEvent{}).
				Where("event_type = ?", "visit").
				Where("staff_id IN ?", staffIDs)
			if from != "" {
				vs = vs.Where("stat_date >= ?", from)
			}
			if to != "" {
				vs = vs.Where("stat_date <= ?", to)
			}
			if err := vs.Select("source, COUNT(DISTINCT visitor_bid) AS " + sqlQuote(db, "visitors")).
				Group("source").Scan(&visitRows).Error; err == nil {
				for _, r := range visitRows {
					srcOf(r.Source).visitors = r.Visitors
				}
			}
		}

		// 4. 区间线索（只取聚合需要的非 PII 列，避免触发模型解密钩子）。
		leadQ := func() *gorm.DB {
			q := db.Table("leads").Scopes(scopeCond(c))
			if from != "" {
				q = q.Where("created_at >= ?", from+" 00:00:00")
			}
			if to != "" {
				end, err := time.ParseInLocation("2006-01-02", to, time.Local)
				if err != nil {
					return nil
				}
				q = q.Where("created_at < ?", end.AddDate(0, 0, 1).Format("2006-01-02")+" 00:00:00")
			}
			return q
		}
		q := leadQ()
		if q == nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "日期参数错误"})
			return
		}
		var leads []leadFunnelLeadRow
		if err := q.Select("id, staff_id, source, status, visitor_bid, last_follow_at, created_at").
			Scan(&leads).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}

		// 5. 区间内线索的首条跟进记录（用于「已跟进」兜底与平均首次跟进耗时）。
		//    按 created_at 升序扫描，每 lead 只取第一条——不用 SQL MIN()，避免三种方言
		//    对时间列聚合结果的扫描差异。
		firstFollow := make(map[int64]time.Time)
		if len(leads) > 0 {
			ids := make([]int64, 0, len(leads))
			for _, l := range leads {
				ids = append(ids, l.ID)
			}
			var followRows []leadFunnelFollowRow
			if err := db.Table("lead_follows").Scopes(scopeCond(c)).
				Where("lead_id IN ?", ids).
				Select("lead_id, created_at").
				Order("created_at asc").
				Scan(&followRows).Error; err == nil {
				for _, r := range followRows {
					if _, seen := firstFollow[r.LeadID]; !seen {
						firstFollow[r.LeadID] = r.CreatedAt
					}
				}
			}
		}

		// 6. 应用层聚合：总额、来源、员工、趋势、首次跟进耗时。
		var contacted, won, lost int64
		convertedSet := make(map[string]bool)
		staffAcc := make(map[int64]*leadFunnelStaffAcc)
		trendAcc := make(map[string]*leadFunnelTrendAcc)
		var latencySum float64
		var latencyN int64

		for _, l := range leads {
			a := srcOf(l.Source)
			a.leads++
			_, hasFollow := firstFollow[l.ID]
			isContacted := l.Status != model.LeadStatusNew || l.LastFollowAt != nil || hasFollow
			if l.Status == model.LeadStatusWon {
				won++
				a.won++
			}
			if l.Status == model.LeadStatusLost {
				lost++
				a.lost++
			}
			if isContacted {
				contacted++
				a.contacted++
			}
			if visitorSet[l.VisitorBid] {
				convertedSet[l.VisitorBid] = true
				a.convertedSet[l.VisitorBid] = true
			}

			sa, ok := staffAcc[l.StaffID]
			if !ok {
				sa = &leadFunnelStaffAcc{staffID: l.StaffID}
				staffAcc[l.StaffID] = sa
			}
			sa.leads++
			if isContacted {
				sa.contacted++
			}
			if l.Status == model.LeadStatusWon {
				sa.won++
			}
			if l.Status == model.LeadStatusLost {
				sa.lost++
			}

			day := l.CreatedAt.In(time.Local).Format("2006-01-02")
			ta, ok := trendAcc[day]
			if !ok {
				ta = &leadFunnelTrendAcc{}
				trendAcc[day] = ta
			}
			ta.leads++
			if isContacted {
				ta.contacted++
			}
			if l.Status == model.LeadStatusWon {
				ta.won++
			}
			if l.Status == model.LeadStatusLost {
				ta.lost++
			}

			if ff, ok := firstFollow[l.ID]; ok {
				if hrs := ff.Sub(l.CreatedAt).Hours(); hrs >= 0 {
					latencySum += hrs
					latencyN++
				}
			}
		}
		for _, a := range srcAcc {
			a.convertedVisitors = int64(len(a.convertedSet))
		}
		convertedVisitors := int64(len(convertedSet))

		// 来源顺序：固定白名单 + 数据里出现过的其它来源（排序后追加）。
		sourceOrder := append([]string{}, leadFunnelSources...)
		seenSrc := make(map[string]bool, len(sourceOrder))
		for _, s := range sourceOrder {
			seenSrc[s] = true
		}
		var extra []string
		for s := range srcAcc {
			if !seenSrc[s] && s != "" {
				extra = append(extra, s)
			}
		}
		sort.Strings(extra)
		sourceOrder = append(sourceOrder, extra...)
		bySource := make([]leadFunnelSourceRow, 0, len(sourceOrder))
		for _, s := range sourceOrder {
			a := srcAcc[s]
			if a == nil {
				a = &leadFunnelSourceAcc{}
			}
			bySource = append(bySource, leadFunnelSourceRow{
				Source:            s,
				Visitors:          a.visitors,
				Leads:             a.leads,
				ConvertedVisitors: a.convertedVisitors,
				ConversionRate:    leadFunnelRatio(a.convertedVisitors, a.visitors),
				Contacted:         a.contacted,
				Won:               a.won,
				Lost:              a.lost,
				FollowRate:        leadFunnelRatio(a.contacted, a.leads),
				WonRate:           leadFunnelRatio(a.won, a.leads),
			})
		}

		byStaff := make([]leadFunnelStaffRow, 0, len(staffAcc))
		for _, sa := range staffAcc {
			byStaff = append(byStaff, leadFunnelStaffRow{
				StaffID:    sa.staffID,
				StaffName:  staffNames[sa.staffID],
				Leads:      sa.leads,
				Contacted:  sa.contacted,
				Won:        sa.won,
				Lost:       sa.lost,
				FollowRate: leadFunnelRatio(sa.contacted, sa.leads),
				WonRate:    leadFunnelRatio(sa.won, sa.leads),
			})
		}
		sort.Slice(byStaff, func(i, j int) bool {
			if byStaff[i].Leads != byStaff[j].Leads {
				return byStaff[i].Leads > byStaff[j].Leads
			}
			if byStaff[i].Won != byStaff[j].Won {
				return byStaff[i].Won > byStaff[j].Won
			}
			return byStaff[i].StaffID < byStaff[j].StaffID
		})

		// 趋势：两端日期都给了且跨度不超过一年时补零；否则只回有数据的日期。
		trend := make([]leadFunnelTrendRow, 0, len(trendAcc))
		filled := false
		if from != "" && to != "" {
			start, e1 := time.ParseInLocation("2006-01-02", from, time.Local)
			end, e2 := time.ParseInLocation("2006-01-02", to, time.Local)
			if e1 == nil && e2 == nil {
				days := int(end.Sub(start).Hours()/24) + 1
				if days > 0 && days <= 366 {
					filled = true
					for d := start; !d.After(end); d = d.AddDate(0, 0, 1) {
						key := d.Format("2006-01-02")
						row := leadFunnelTrendRow{Date: key}
						if ta := trendAcc[key]; ta != nil {
							row.Leads, row.Contacted, row.Won, row.Lost = ta.leads, ta.contacted, ta.won, ta.lost
						}
						trend = append(trend, row)
					}
				}
			}
		}
		if !filled {
			days := make([]string, 0, len(trendAcc))
			for d := range trendAcc {
				days = append(days, d)
			}
			sort.Strings(days)
			for _, d := range days {
				ta := trendAcc[d]
				trend = append(trend, leadFunnelTrendRow{
					Date: d, Leads: ta.leads, Contacted: ta.contacted, Won: ta.won, Lost: ta.lost,
				})
			}
		}

		var avg *float64
		if latencyN > 0 {
			v := math.Round((latencySum/float64(latencyN))*10) / 10
			avg = &v
		}

		totalLeads := int64(len(leads))
		c.JSON(http.StatusOK, gin.H{
			"code": 0,
			"data": gin.H{
				"from": from,
				"to":   to,
				"summary": gin.H{
					"visitors":            totalVisitors,
					"convertedVisitors":   convertedVisitors,
					"leads":               totalLeads,
					"contacted":           contacted,
					"won":                 won,
					"lost":                lost,
					"conversionRate":      leadFunnelRatio(convertedVisitors, totalVisitors),
					"followRate":          leadFunnelRatio(contacted, totalLeads),
					"wonRate":             leadFunnelRatio(won, totalLeads),
					"avgFirstFollowHours": avg,
				},
				"funnel": []gin.H{
					{"key": "visit", "label": "访问名片", "count": totalVisitors},
					{"key": "lead", "label": "留下线索", "count": totalLeads},
					{"key": "contacted", "label": "已跟进", "count": contacted},
					{"key": "won", "label": "已成交", "count": won},
				},
				"bySource": bySource,
				"byStaff":  byStaff,
				"trend":    trend,
			},
		})
	}
}
