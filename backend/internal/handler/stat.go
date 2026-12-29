package handler

import (
	"bytes"
	"encoding/csv"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"weichuan/internal/middleware"
	"weichuan/internal/model"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// ===== 埋点统计（stat_events）的共享件 =====
// 数据流：小程序埋点（visit/call/save/project_view/service_view/video_play/
// share/poster_save）→ POST /api/stat/track（公开，按 IP 限流）→ stat_events
// 原始表 → /api/admin/stats（汇总 + 按员工 + 按天趋势 + 内容浏览 TOP 榜，
// 日期范围可调）→ PC 后台「数据统计」页 / CSV 导出。
//
// 八类事件分三组，分组的意义见各组注释：
//
//	转化（3）   visit / call / save
//	           有没有人找上门。visit 按页面实例去重，是「次数」不是「人数」。
//	内容浏览（3）project_view / service_view / video_play
//	           访客对什么内容感兴趣。这三类是唯一带 target_id（强制存在且同租户）
//	           的事件，也只有它们进 TOP 榜——「对什么内容感兴趣」必须有对象才答得上。
//	裂变（2）   share / poster_save
//	           把名片传出去的动作。**不算「内容浏览」**，两个理由：
//	           ① 不带 target_id，回答不了「对什么内容感兴趣」；
//	           ② 主体可能是员工本人——海报页唯一入口是「我的 → 生成海报」，
//	              只有本人才进得去，把员工自存自己海报算成「访客意向」会虚高。
//	           两者都记在「被传播的那张名片的主人」名下（海报上印谁就记谁）。
//
// 历史包袱：这三组曾长期被叫作「转化 + 意向（五类）」，share/poster_save 混在
// 「意向」里。2026-10-27 按上面的理由拆成三组——**只改口径与展示，不改埋点**，
// 数据库里的事件类型与含义一律不动，故历史数据无需迁移。

// statEventTypes 埋点类型白名单。
// 为什么不「非空即可」：event_type 是自由字符串列，而查询侧只认这几类做
// SUM(CASE WHEN)。脏值不报错、不影响别的事件，只会让「总量」与「分类」
// 悄悄对不上——典型的静默数据污染。新增事件类型在此登记，查询侧与端上同步跟上。
//
// target_id 约定（列由 migrations/0021 增加）：
//
//	visit        访问名片（首页，按页面实例去重）      targetId=0
//	call         点击拨号                              targetId=0
//	save         点击保存（存通讯录）                   targetId=0
//	project_view 浏览案例详情                          targetId=案例ID（强制，须同租户）
//	service_view 浏览服务详情                          targetId=服务ID（强制，须同租户）
//	video_play   播放公司视频（组件级去重）              targetId=0
//	share        转发（名片/案例/服务）                 targetId=0 或对象ID（不强制存在）
//	poster_save  保存海报                              targetId=0
//
// project_view/service_view 为什么强制校验 target：这两个事件的 target_id
// 直接进后台「内容浏览 TOP 榜」的对象名 JOIN，伪造一个别家 targetId 会把
// 别家的案例名泄进本家榜单——必须在进水口挡掉（见 validateStatTarget）。
var statEventTypes = map[string]bool{
	"visit":        true, // 访问名片（小程序首页，按页面实例去重）
	"call":         true, // 点击拨号
	"save":         true, // 点击保存
	"project_view": true, // 浏览案例详情（targetId=案例ID）
	"service_view": true, // 浏览服务详情（targetId=服务ID）
	"video_play":   true, // 播放公司视频
	"share":        true, // 转发（targetId=0 名片 / 案例ID / 服务ID）
	"poster_save":  true, // 保存海报
}

// statSourceTypes 流量来源白名单（与 stat_events.source 列的取值一一对应）。
//
// 为什么需要白名单归一：source 来自客户端（小程序按微信 scene / 海报标记上报），
// 永不可信——任何脚本都能在 track 请求里塞任意 source 字符串。若直接落库，
// 脏值会悄悄混进「来源分布」把图玩坏（静默数据污染）。normalizeSource 把
// 取值钳进这五个已知类别 + 两个兜底（unknown/other），分布图永远干净。
//
// 重要：source 只作「统计维度」，绝不参与权限 / 租户 / 计费任何判断——
// 即使有人伪造 source='vip' 也只会在统计里多一行 'other'，不会改变任何业务结果。
//
//	scan        扫码（二维码 / 小程序码，含海报上的码）
//	share_card  转发卡片（聊天/群聊/App/小程序互跳，scene 1007/1008/1036/...）
//	search      微信搜索 / 发现 / 我的小程序等入口
//	poster      扫海报上的小程序码（poster 页生成码时带 &from=poster 标记）
//	company     扫企业码（企业 Logo 弹层生成，scene 带 &from=company）
//	unknown     缺省（无法识别来源）
//	other       带了的、但不在白名单里的脏值
var statSourceTypes = map[string]bool{
	"scan":       true,
	"share_card": true,
	"search":     true,
	"poster":     true,
	"company":    true,
	"unknown":    true,
	"other":      true,
}

// normalizeSource 把客户端上报的 source 钳进白名单。
//   - 空串 → "unknown"（无法归类来源的统计口径）
//   - 白名单值原样返回
//   - 其余（任何脏值）→ "other"
//
// 抽成独立函数便于单测：verify 纪律要求「摘掉归一逻辑测试应 FAIL」，
// 把归一集中在这里、调用点只剩一行，反向验证才干净。
func normalizeSource(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return "unknown"
	}
	if statSourceTypes[s] {
		return s
	}
	return "other"
}

// anonIDRe 匿名访客 UUID / 会话 ID 的形状。端上生成本地随机 UUID（不是
// openid、不需要授权），服务端只认这个形状——任意字符串进来会污染盲索引
// 列并让「独立访客」分母失真。
var anonIDRe = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// normalizeAnonID 校验并归一端上上报的匿名标识；不合法返回空串。
// visitor / sessionId 是每条埋点的必填维度：进水口拿到空串即拒绝整条请求，
// 保证 stat_events 每一行都能进入人数与漏斗统计。
func normalizeAnonID(s string) string {
	if len(s) != 36 || !anonIDRe.MatchString(s) {
		return ""
	}
	return strings.ToLower(s)
}

// validateStatTarget 校验埋点的 targetId：project_view / service_view 必须
// 指向一个真实存在、且与员工同租户的业务对象；其余事件只要求非负。
//
// 为什么只有这两类强制：它们的 target_id 直接进后台「内容浏览 TOP 榜」的
// 对象名 JOIN——放过一个别家 targetId，别家的案例名就会出现在本家榜单里
// （跨租户信息泄露的静默形态）。visit/video_play/poster_save 天然没有关联
// 对象；share 的 targetId 语义是「转发的名片(0)/案例/服务」，但分享不按
// target 聚合计入 TOP 榜、转发的对象也可能刚被删，故不强制存在性。
// 注意：放行任意 share targetId 不等于放行别家对象名——明细补查名字时
// 必须按当前租户范围收窄（见 statTargetNames）。
//
// 返回值即回包 msg（HTTP 恒 200、code:1）：
//   - 「参数错误」targetId 为负，或强制类事件没带 target；
//   - 「对象不存在」target 查不到，或与员工不同租户（两种都回同一句，
//     不向调用方泄露「别家存在这个 id」）；
//   - 「上报失败」查询本身出错。
func validateStatTarget(db *gorm.DB, eventType string, targetID, companyID int64) error {
	if targetID < 0 {
		return errors.New("参数错误")
	}
	if eventType != "project_view" && eventType != "service_view" {
		return nil
	}
	if targetID <= 0 {
		return errors.New("参数错误")
	}
	var cnt int64
	var err error
	if eventType == "project_view" {
		err = db.Model(&model.ProjectCase{}).
			Where("id = ? AND company_id = ?", targetID, companyID).Count(&cnt).Error
	} else {
		err = db.Model(&model.BizService{}).
			Where("id = ? AND company_id = ?", targetID, companyID).Count(&cnt).Error
	}
	if err != nil {
		return errors.New("上报失败")
	}
	if cnt == 0 {
		return errors.New("对象不存在")
	}
	return nil
}

// statTrackLimitFn 埋点上报限流阈值（每 IP 每分钟事件数）。
//
// 取 60 的考量：一次真实到访最多产生个位数事件（访问 1 + 点击若干），
// 办公网 NAT 下整层人同时扫也远到不了这个量；对脚本刷量（每分钟上千次）
// 则是硬顶。故意不进设置界面——运营没有「放开伪造刷量」的诉求，
// 少一个可调项少一个误操作面。
//
// 抽成包级变量是为了测试能把阈值压低（同 randRead 的间接层手法）。
var statTrackLimitFn = func() int { return 60 }

// statTrackLimiter 埋点接口的限流器：按客户端 IP 分桶 + 数据库共享计数。
// 不按 staffId 分桶——扫号脚本正是靠换 ID 放大调用量，按 ID 分桶等于没限。
//
// 桶键带 track: 前缀：与 login:/refresh: 共用同一张 rate_limit_hits 表，
// 裸 IP 当键会挤进同一行——访客埋点刷够 10 条/分就能把同 IP 的登录打到
// 429（办公网 NAT 共享出口 IP 时可达，2026-10-23 实测抓过）。
func statTrackLimiter(db *gorm.DB) *middleware.RateLimiter {
	return middleware.NewRateLimiter(statTrackLimitFn, 60, time.Minute).
		WithKey(func(c *gin.Context) string { return "track:" + c.ClientIP() }).
		WithMessage("上报过于频繁，请稍后再试").
		WithCounter(dbRateCounter{db: db})
}

// statDateRange 解析统计查询的日期范围（YYYY-MM-DD，闭区间）。
// from/to 均可缺省：缺省表示不设下界 / 上界（「全部时间」口径，保持兼容）。
// ok=false 表示参数非法（格式错、或 2026-02-31 这类不存在的日期、或 from > to），
// 调用方应回 code:1——静默忽略坏参数会让「筛了却没生效」比不筛更难排查。
func statDateRange(c *gin.Context) (from, to string, ok bool) {
	from = c.Query("from")
	to = c.Query("to")
	if from != "" && !validStatDate(from) {
		return "", "", false
	}
	if to != "" && !validStatDate(to) {
		return "", "", false
	}
	// YYYY-MM-DD 的字典序即时间序，字符串比较即可（无需再解析一次）
	if from != "" && to != "" && from > to {
		return "", "", false
	}
	return from, to, true
}

// validStatDate 严格校验 YYYY-MM-DD。time.Parse 会挡掉 2026-02-31 与
// 2026-13-01——这类值若进了查询条件，在两种数据库上都是「查不到」而非报错，
// 表现出来就是「统计莫名少一块」。
func validStatDate(s string) bool {
	_, err := time.Parse("2006-01-02", s)
	return err == nil
}

// statStaffRow 按员工聚合的一行：员工资料 + 计数。
// 前三个（visit/call/save）是转化；中间三个是内容浏览；最后两个是裂变动作
// （分组理由见文件头）。内容浏览与裂变计数进 byStaff 与 CSV 导出，
// 但 PC 表格分成两列展示（「内容浏览」「裂变」），在界面里也**不相加**。
// 零数据员工也出现在结果里（计数 0）——「有员工但没访问」是运营要看到的事实。
type statStaffRow struct {
	StaffID     int64
	Name        string
	Title       string
	Avatar      string
	Visit       int64
	Call        int64
	Save        int64
	ProjectView int64
	ServiceView int64
	VideoPlay   int64
	Share       int64
	PosterSave  int64
}

// statRowsByStaff 取「当前后台用户可见范围」内员工的统计聚合（按租户隔离）。
//
// 租户范围用子查询（staff_id IN (SELECT staff_id FROM employees ...)）而不是
// 先查员工再拼 IN 列表：员工数随运营增长，IN 列表会越来越长，而子查询在两种
// 方言上同形态。stat_events 表本身不带 company_id（埋点只有 staffId），
// 租户隔离正是通过这个子查询建立的。
//
// 聚合别名一律 snake_case：Scan 按字段的 DBName（NamingStrategy 由 CamelCase
// 转来）匹配，多词字段写驼峰别名（projectView）会静默扫不进来——计数恒 0、
// 不报错，2026-10-23 实测抓过。
func statRowsByStaff(c *gin.Context, db *gorm.DB, from, to string) ([]statStaffRow, error) {
	var emps []model.Employee
	if err := db.Scopes(scopeCond(c)).Order("staff_id asc").Find(&emps).Error; err != nil {
		return nil, err
	}
	agg := map[int64]statStaffRow{}
	if len(emps) > 0 {
		var rows []statStaffRow
		q := db.Model(&model.StatEvent{}).
			Where("staff_id IN (?)", db.Model(&model.Employee{}).Select("staff_id").Scopes(scopeCond(c))).
			Select("staff_id, " +
				"SUM(CASE WHEN event_type = 'visit' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "visit") + ", " +
				"SUM(CASE WHEN event_type = 'call' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "call") + ", " +
				"SUM(CASE WHEN event_type = 'save' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "save") + ", " +
				"SUM(CASE WHEN event_type = 'project_view' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "project_view") + ", " +
				"SUM(CASE WHEN event_type = 'service_view' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "service_view") + ", " +
				"SUM(CASE WHEN event_type = 'video_play' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "video_play") + ", " +
				"SUM(CASE WHEN event_type = 'share' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "share") + ", " +
				"SUM(CASE WHEN event_type = 'poster_save' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "poster_save")).
			Group("staff_id")
		if from != "" {
			q = q.Where("stat_date >= ?", from)
		}
		if to != "" {
			q = q.Where("stat_date <= ?", to)
		}
		if err := q.Scan(&rows).Error; err != nil {
			return nil, err
		}
		for _, r := range rows {
			agg[r.StaffID] = r
		}
	}
	out := make([]statStaffRow, 0, len(emps))
	for _, e := range emps {
		r := agg[e.StaffID] // 查不到 = 该员工在范围内零事件，天然补 0
		out = append(out, statStaffRow{
			StaffID: e.StaffID, Name: e.Name, Title: e.Title, Avatar: e.Avatar,
			Visit: r.Visit, Call: r.Call, Save: r.Save,
			ProjectView: r.ProjectView, ServiceView: r.ServiceView,
			VideoPlay: r.VideoPlay, Share: r.Share, PosterSave: r.PosterSave,
		})
	}
	return out, nil
}

// statTrendRow 按天聚合的一行（升序返回）。
// 后五个与 statStaffRow 的分项同源：趋势图上「访客什么时候对什么内容感兴趣、
// 什么时候在传播」与按员工的分布是两个维度，两边的口径必须一致
// （都按同一事件类型白名单聚合，分项不合并）。
type statTrendRow struct {
	Day         string `gorm:"column:day"`
	Visit       int64  `gorm:"column:visit"`
	Call        int64  `gorm:"column:call"`
	Save        int64  `gorm:"column:save"`
	ProjectView int64  `gorm:"column:project_view"`
	ServiceView int64  `gorm:"column:service_view"`
	VideoPlay   int64  `gorm:"column:video_play"`
	Share       int64  `gorm:"column:share"`
	PosterSave  int64  `gorm:"column:poster_save"`
}

// statDateExpr 把 stat_date 归一成 YYYY-MM-DD 字符串的 SQL 表达式。
//
// 为什么不直接 Select("stat_date")：MySQL 的 stat_date 是 DATE 列，读回来是
// time.Time，GORM 扫进 string 字段会格式化成 RFC3339（2026-10-23T00:00:00Z，
// parity 首跑实测抓到）；而 SQLite 侧模型是 string、存的就是 'YYYY-MM-DD' 原样。
// 同一个字段三种形态，前端按日期渲染就会奇形怪状。
//
// 方言差异（2026-11-28 PG parity 实测）：
//   - MySQL / SQLite：CAST(... AS CHAR) 得到 'YYYY-MM-DD'；
//   - PostgreSQL：CAST(... AS CHAR) 未指定长度，默认 char(1)，只返回 '2'——
//     不报错但日期全错，属于最危险的静默失败。PG 必须用 AS TEXT。
//
// 分组与排序仍走原始列（DATE/TEXT 排序等价），只有投影需要这个表达式。
func statDateExpr(db *gorm.DB) string {
	if db != nil && db.Dialector != nil && db.Dialector.Name() == "postgres" {
		return "CAST(stat_date AS TEXT)"
	}
	return "CAST(stat_date AS CHAR)"
}

// sqlQuote 按方言引用 SQL 标识符（别名 / 列名）。
//
// 不能裸写别名：`call` 在 MySQL 8 是保留字（CALL 语句），裸写报 1064；
// 也不能统一用反引号：PG 不认反引号，报 42601。三方 parity 实测都踩过。
// SQLite 两种引用都接受，跟随 MySQL 分支即可。
func sqlQuote(db *gorm.DB, name string) string {
	if db != nil && db.Dialector != nil && db.Dialector.Name() == "postgres" {
		return `"` + name + `"`
	}
	return "`" + name + "`"
}

// statTrend 按天趋势（同一日期口径 + 同一租户范围）。
// 只回有事件的日期，无事件日期由前端在首尾之间补零——避免两边各写一套日期推导。
//
// 八个指标一次聚合：前端图例可点选（默认只画转化三线），故这里必须全给，
// 否则「勾了案例浏览却没线」就成了静默缺数据。
// statEventScope 统计查询的统一租户边界（0091）：
//   - 员工事件：staff_id 在 scopeCond(c) 可见员工内；
//   - 企业事件（staff_id=0，仅 video_play）：company_id 在当前可见企业内。
//
// 两类行互斥（员工事件 company_id>0 且 staff_id>0，企业事件 staff_id=0），
// 用 OR 合并不会重复计数；员工个人统计（statMeWhere）仍只认 staff_id，不受影响。
func statEventScope(c *gin.Context, db *gorm.DB) *gorm.DB {
	empSub := db.Model(&model.Employee{}).Select("staff_id").Scopes(scopeCond(c))
	cid, all := tenantScope(c)
	if all {
		return db.Model(&model.StatEvent{}).Where("(stat_events.staff_id IN (?) OR (stat_events.staff_id = 0 AND stat_events.company_id > 0))", empSub)
	}
	return db.Model(&model.StatEvent{}).Where("(stat_events.staff_id IN (?) OR (stat_events.staff_id = 0 AND stat_events.company_id = ?))", empSub, cid)
}

// statCompanyVideoStats 企业名片页视频播放（staff_id=0 的 video_play）总量与来源分布。
// 与汇总/趋势同一租户作用域，用来回答「企业码带来的视频 interest 有多少」。
func statCompanyVideoStats(c *gin.Context, db *gorm.DB, from, to string) (int64, []statSourceRow, error) {
	q := func() *gorm.DB {
		x := db.Model(&model.StatEvent{}).
			Where("staff_id = 0 AND event_type = ?", "video_play")
		cid, all := tenantScope(c)
		if !all {
			x = x.Where("company_id = ?", cid)
		}
		if from != "" {
			x = x.Where("stat_date >= ?", from)
		}
		if to != "" {
			x = x.Where("stat_date <= ?", to)
		}
		return x
	}
	var total int64
	if err := q().Count(&total).Error; err != nil {
		return 0, nil, err
	}
	var bySource []statSourceRow
	err := q().
		Select("CASE WHEN source = '' THEN 'unknown' ELSE source END AS " + sqlQuote(db, "source") + ", COUNT(*) AS " + sqlQuote(db, "cnt")).
		Group("source").Order("cnt DESC").Scan(&bySource).Error
	return total, bySource, err
}

func statTrend(c *gin.Context, db *gorm.DB, from, to string) ([]statTrendRow, error) {
	var rows []statTrendRow
	q := statEventScope(c, db).
		Select(statDateExpr(db) + " AS " + sqlQuote(db, "day") + ", " +
			"SUM(CASE WHEN event_type = 'visit' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "visit") + ", " +
			"SUM(CASE WHEN event_type = 'call' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "call") + ", " +
			"SUM(CASE WHEN event_type = 'save' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "save") + ", " +
			// 注意：别名一律 snake_case。GORM Scan 按字段 DBName 匹配列名，
			// 写成驼峰（projectView）会**静默扫不进来、计数恒 0 不报错**。
			"SUM(CASE WHEN event_type = 'project_view' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "project_view") + ", " +
			"SUM(CASE WHEN event_type = 'service_view' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "service_view") + ", " +
			"SUM(CASE WHEN event_type = 'video_play' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "video_play") + ", " +
			"SUM(CASE WHEN event_type = 'share' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "share") + ", " +
			"SUM(CASE WHEN event_type = 'poster_save' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "poster_save")).
		Group("stat_date").Order("stat_date asc")
	if from != "" {
		q = q.Where("stat_date >= ?", from)
	}
	if to != "" {
		q = q.Where("stat_date <= ?", to)
	}
	if err := q.Scan(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// ===== 内容浏览 TOP 榜 =====

// statTopLimit TOP 榜默认条数。10 条一屏放得下，也够运营看出头部内容；
// 全量榜没有终端场景（要看全部走明细筛 eventType + targetId 下钻）。
const statTopLimit = 10

// statTopRow TOP 榜一行：业务对象 + 其事件数。
type statTopRow struct {
	TargetID int64  `gorm:"column:target_id"`
	Name     string `gorm:"column:name"`
	Count    int64  `gorm:"column:cnt"`
}

// statTopTargets 「内容浏览 TOP 榜」：某类内容事件按 target 聚合取前 limit 个。
//
// 参数 table/nameCol 由调用方写死传入（project_cases.name /
// biz_services.title），不是用户输入——本函数只有两个调用点。
//
// 租户隔离：事件先经 staff_id IN (当前可见员工) 圈进本租户；target 与员工
// 的同租户关系在进水口已强制（validateStatTarget），故按 id JOIN 对象名
// 不会带出别家数据。
//
// 为什么 LEFT JOIN 且带 deleted_at IS NULL：对象被删后，其历史浏览仍要
// 留在榜上（名字回落「已删除」）。若用内连接把被删对象的事件剔掉，TOP 榜
// 各行数字加起来就对不上汇总里的事件总数——「汇总说 100、榜单加起来 92」
// 是最难排查的一类对账事故（同明细与汇总的口径约定）。
func statTopTargets(c *gin.Context, db *gorm.DB, from, to, eventType, table, nameCol string, limit int) ([]statTopRow, error) {
	var rows []statTopRow
	q := db.Table("stat_events").
		Joins("LEFT JOIN "+table+" ON "+table+".id = stat_events.target_id AND "+table+".deleted_at IS NULL").
		Where("stat_events.event_type = ?", eventType).
		Where("stat_events.staff_id IN (?)",
			db.Model(&model.Employee{}).Select("staff_id").Scopes(scopeCond(c))).
		Select("stat_events.target_id AS target_id, " +
			"COALESCE(" + table + "." + nameCol + ", '已删除') AS " + sqlQuote(db, "name") + ", " +
			"COUNT(*) AS " + sqlQuote(db, "cnt")).
		Group("stat_events.target_id, " + table + "." + nameCol).
		// 次级排序固定 target_id：同票数时榜单顺序稳定（分页之外也让测试可断言）
		Order("cnt DESC, stat_events.target_id ASC").
		Limit(limit)
	if from != "" {
		q = q.Where("stat_date >= ?", from)
	}
	if to != "" {
		q = q.Where("stat_date <= ?", to)
	}
	if err := q.Scan(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// ===== 流量来源分布 + 裂变榜 =====

// statSourceLimit / statFissionLimit 两条榜的默认条数（与 TOP 榜同档，一屏放得下）。
const (
	statSourceLimit  = 6 // 来源类别固定 6 个（含 unknown/other 兜底），多给也无意义
	statFissionLimit = 10
)

// statSourceRow 来源分布的一行：来源类别 + 其 visit 事件数。
type statSourceRow struct {
	Source string `gorm:"column:source"`
	Count  int64  `gorm:"column:cnt"`
}

// statSourceDist 流量来源分布：对 visit（进入名片的入口事件）按 source 分组计数。
//
// 为什么只看 visit：source 的语义是「这次进入是从哪来的」，只有入口事件
// 携带有意义的来源；call/save/project_view 等是进入之后的行为，其 source
// 只是复用了进入时的上下文，聚合它们会重复计数把分布放大。
//
// 空串归一：无法识别来源的事件在进水口归一成 'unknown'；查询侧再用 CASE WHEN
// 把空串收进同一桶，分布图不出现裸空串。CASE WHEN 在 MySQL / SQLite 同形态，
// 不引方言分支。
//
// 租户隔离：事件先经 staff_id IN (当前可见员工) 圈进本租户，与汇总/趋势一致。
func statSourceDist(c *gin.Context, db *gorm.DB, from, to string) ([]statSourceRow, error) {
	var rows []statSourceRow
	q := db.Model(&model.StatEvent{}).
		Where("event_type = ?", "visit").
		Where("staff_id IN (?)", db.Model(&model.Employee{}).Select("staff_id").Scopes(scopeCond(c))).
		Select("CASE WHEN source = '' THEN 'unknown' ELSE source END AS " + sqlQuote(db, "source") + ", COUNT(*) AS " + sqlQuote(db, "cnt")).
		Group("source").
		Order("cnt DESC")
	if from != "" {
		q = q.Where("stat_date >= ?", from)
	}
	if to != "" {
		q = q.Where("stat_date <= ?", to)
	}
	if err := q.Scan(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// statFissionRow 裂变榜的一行：被转发的员工 + 其名片靠转发带来的新访问数。
type statFissionRow struct {
	StaffID int64  `gorm:"column:staff_id"`
	Name    string `gorm:"column:name"`
	Count   int64  `gorm:"column:cnt"`
}

// statFissionTop 裂变榜：按 staff_id 聚合并发榜「谁的名片被转发带来的新访客最多」。
//
// 裂变归因复用现有分享链路，无需新增 ref_staff_id 字段：访客经由分享卡片打开时，
// 微信 scene 落入 share_card 区间（1007/1008/1036/...），小程序据此把该次 visit
// 的 source 记为 'share_card'、staff_id 仍是「被分享的那张名片的主人」。于是
// 「某员工 + source=share_card 的 visit 数」就是他名片的裂变贡献——
// 分享者本人无需单独记录，归因落在被分享的名片上（这正是运营要的排行）。
//
// 为什么 LEFT JOIN employees 取 name：staff_id 已在前置 IN 子查询里圈进本租户，
// JOIN 只是补名字；被删员工的事件仍保留计数（name 回落「已删除」），
// 与 TOP 榜「汇总与榜单对得上」的口径约定一致。
func statFissionTop(c *gin.Context, db *gorm.DB, from, to string, limit int) ([]statFissionRow, error) {
	var rows []statFissionRow
	// 注意：employees 表无 deleted_at 列（员工是硬删除），故 JOIN 不带
	// deleted_at 条件；被删员工在 employees 里已无行，LEFT JOIN 得 name=NULL，
	// COALESCE 回落「已删除」，计数不减（与 TOP 榜对账约定一致）。
	q := db.Table("stat_events").
		Joins("LEFT JOIN employees ON employees.staff_id = stat_events.staff_id").
		Where("stat_events.event_type = ?", "visit").
		Where("stat_events.source = ?", "share_card").
		Where("stat_events.staff_id IN (?)",
			db.Model(&model.Employee{}).Select("staff_id").Scopes(scopeCond(c))).
		Select("stat_events.staff_id AS staff_id, COALESCE(employees.name, '已删除') AS " + sqlQuote(db, "name") + ", COUNT(*) AS " + sqlQuote(db, "cnt")).
		Group("stat_events.staff_id, employees.name").
		Order("cnt DESC, stat_events.staff_id ASC").
		Limit(limit)
	if from != "" {
		q = q.Where("stat_date >= ?", from)
	}
	if to != "" {
		q = q.Where("stat_date <= ?", to)
	}
	if err := q.Scan(&rows).Error; err != nil {
		return nil, err
	}
	// employees.name 已加密，裸 SQL 不经过模型 AfterFind，这里显式解密；
	// COALESCE 回落的「已删除」作为字面量单独放行。
	for i := range rows {
		rows[i].Name = decPIIWithLiteral("admin/stats.source-top", rows[i].Name, "已删除")
	}
	return rows, nil
}

// ===== 访客洞察（匿名访客 / 会话漏斗） =====
//
// 现有报表回答「发生了多少次」，这里回答「多少人、回来没有、之后做了什么」。
// 两者都是同一批 stat_events 的不同投影，互不覆盖：次数会随同一个人反复访问
// 放大，人数不会；漏斗按 session 串起路径，回答次数和人数都答不出的转化问题。
//
// visitor_bid / session_id 是每条埋点的必填维度，进水口已校验UUID形状，
// 这里直接按盲索引去重、按会话分组，不需要额外过滤空值。
type statInsight struct {
	UniqueVisitors int64 `gorm:"column:unique_visitors"`
	ReturnVisitors int64 `gorm:"column:return_visitors"`
	VisitSessions  int64 `gorm:"column:visit_sessions"`
	ContentSession int64 `gorm:"column:content_sessions"`
	ActionSession  int64 `gorm:"column:action_sessions"`
}

// statInsightOf 计算匿名访客数 / 回访数 / 会话漏斗（同一租户范围 + 同一日期范围）。
//
// 口径（必须写进 UI，否则「回访」会被按不同理解解读）：
//   - 独立访客：区间内有 visit 事件的不同匿名访客数（盲索引去重）。
//   - 回访访客：这些人里 visit 落在**两个及以上不同自然日**的数量。
//     用跨天而不是「上次来过」是为了在没有历史边界时也有确定口径——「全部时间」
//     区间下「区间前来过」无从定义；跨天回访对运营看「回头客」同样直接。
//   - 漏斗三级累计：有 visit 的会话 → 其中还有内容浏览（案例/服务/视频）的
//     会话 → 其中还有联系动作（拨号/保存）的会话。逐级是子集，不是独立计数，
//     因此分母逐层收窄，转化率才有意义。
//
// 方言：子查询用 GORM 的 Table("(?) AS x", sub) 拼装，三方言同形态；别名一律
// snake_case，不用 MySQL 保留字（call），也不裸写多词驼峰（静默扫不进恒 0）。
func statInsightIn(db *gorm.DB, from, to string, scope func(*gorm.DB) *gorm.DB) (statInsight, error) {
	var out statInsight
	// 每次调用都新建查询：管理端与员工端共用这段聚合，但作用域不同。
	// 复用同一个 *gorm.DB 会把上一条查询的 WHERE 累积进下一条——不报错，
	// 只是数字悄悄变成两个条件的交集。
	scoped := func() *gorm.DB {
		q := db.Model(&model.StatEvent{})
		if scope != nil {
			q = scope(q)
		}
		if from != "" {
			q = q.Where("stat_date >= ?", from)
		}
		if to != "" {
			q = q.Where("stat_date <= ?", to)
		}
		return q
	}

	// 一人一行，days = 有 visit 的不同自然日数；外层一次汇总人数与回访数。
	perVisitor := scoped().
		Where("event_type = ?", "visit").
		Select("visitor_bid, COUNT(DISTINCT stat_date) AS " + sqlQuote(db, "days")).
		Group("visitor_bid")
	var visitors struct {
		UniqueVisitors int64 `gorm:"column:unique_visitors"`
		ReturnVisitors int64 `gorm:"column:return_visitors"`
	}
	if err := db.Table("(?) AS v", perVisitor).
		Select("COUNT(*) AS " + sqlQuote(db, "unique_visitors") + ", " +
			"COALESCE(SUM(CASE WHEN days > 1 THEN 1 ELSE 0 END), 0) AS " + sqlQuote(db, "return_visitors")).
		Scan(&visitors).Error; err != nil {
		return out, err
	}
	out.UniqueVisitors = visitors.UniqueVisitors
	out.ReturnVisitors = visitors.ReturnVisitors

	// 一会话一行，三面旗标用 MAX(CASE WHEN) 聚合；外层累计三级漏斗。
	// 两列在进水口一起校验、一起落库，人数口径与漏斗分母天然同源。
	perSession := scoped().
		Select("session_id, " +
			"MAX(CASE WHEN event_type = 'visit' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "has_visit") + ", " +
			"MAX(CASE WHEN event_type IN ('project_view','service_view','video_play') THEN 1 ELSE 0 END) AS " + sqlQuote(db, "has_content") + ", " +
			"MAX(CASE WHEN event_type IN ('call','save') THEN 1 ELSE 0 END) AS " + sqlQuote(db, "has_action")).
		Group("session_id")
	var funnel struct {
		VisitSessions  int64 `gorm:"column:visit_sessions"`
		ContentSession int64 `gorm:"column:content_sessions"`
		ActionSession  int64 `gorm:"column:action_sessions"`
	}
	if err := db.Table("(?) AS s", perSession).
		Select("COALESCE(SUM(CASE WHEN has_visit = 1 THEN 1 ELSE 0 END), 0) AS " + sqlQuote(db, "visit_sessions") + ", " +
			"COALESCE(SUM(CASE WHEN has_visit = 1 AND has_content = 1 THEN 1 ELSE 0 END), 0) AS " + sqlQuote(db, "content_sessions") + ", " +
			"COALESCE(SUM(CASE WHEN has_visit = 1 AND has_content = 1 AND has_action = 1 THEN 1 ELSE 0 END), 0) AS " + sqlQuote(db, "action_sessions")).
		Scan(&funnel).Error; err != nil {
		return out, err
	}
	out.VisitSessions = funnel.VisitSessions
	out.ContentSession = funnel.ContentSession
	out.ActionSession = funnel.ActionSession
	return out, nil
}

// statInsightOf 管理端：当前后台用户可见的全员范围（与汇总 / 趋势同作用域）。
func statInsightOf(c *gin.Context, db *gorm.DB, from, to string) (statInsight, error) {
	return statInsightIn(db, from, to, func(_ *gorm.DB) *gorm.DB {
		// statEventScope 自己从 db 新建 Model 并加 OR 边界，故不使用传入的 q；
		// from/to 由 statInsightIn 在 scope 之后统一追加。
		return statEventScope(c, db)
	})
}

// statMeInsight 员工端：只看自己的名片。与 statMeWhere 同一套本人 + 日期口径，
// 让员工在小程序里也能回答「来了几个人、回头没有、看完有没有联系」；
// 员工看不到别人的匿名访客指标（数据本身就按 staff_id 过滤）。
func statMeInsight(db *gorm.DB, staffID int64, from, to string) (statInsight, error) {
	return statInsightIn(db, from, to, func(q *gorm.DB) *gorm.DB {
		return q.Where("stat_events.staff_id = ?", staffID)
	})
}

// statInsightJSON 管理端 / 员工端共用同一个响应形状，避免两处各拼 gin.H 后漂移。
func statInsightJSON(ins statInsight) gin.H {
	return gin.H{
		"uniqueVisitors": ins.UniqueVisitors,
		"returnVisitors": ins.ReturnVisitors,
		"funnel": gin.H{
			"visitSessions":   ins.VisitSessions,
			"contentSessions": ins.ContentSession,
			"actionSessions":  ins.ActionSession,
		},
	}
}

// ===== 埋点明细列表 =====

// statEventRaw 明细查询的原始行（数据库形状，供 Scan）。
// stat_date 走 CAST 归一的理由同 statTrend（MySQL DATE 列扫进 string 会变 RFC3339）。
// employees.name 由 JOIN 带出。用普通（非 LEFT）JOIN 是故意的：WHERE 子查询
// 已把范围圈死在「当前存在的员工」上，员工不存在时其事件在明细与汇总中
// 一致地不计入——明细是汇总的下钻，两边必须能对账（汇总说 100、明细列出
// 105 条是最难排查的一类事故）。
type statEventRaw struct {
	ID        int64     `gorm:"column:id"`
	StaffID   int64     `gorm:"column:staff_id"`
	Name      string    `gorm:"column:name"`
	EventType string    `gorm:"column:event_type"`
	TargetID  int64     `gorm:"column:target_id"`
	StatDate  string    `gorm:"column:stat_date"`
	CreatedAt time.Time `gorm:"column:created_at"`
}

// statDetailItem 明细回包一行。
// CreatedAt 是服务端格式化好的 "YYYY-MM-DD HH:mm:ss" 字符串：时区以服务端 TZ
// 为权威口径（stat_date 的「今天」同样按它落库，见 compose TZ 约定）。
// 前端若再按浏览器时区换算，跨时区使用时明细时间会与趋势图日期对不上。
// TargetName 是「对象」列（内容事件的案例/服务名），语义见 statTargetName。
type statDetailItem struct {
	ID         int64  `json:"id"`
	StaffID    int64  `json:"staffId"`
	Name       string `json:"name"`
	EventType  string `json:"eventType"`
	TargetID   int64  `json:"targetId"`
	TargetName string `json:"targetName"`
	StatDate   string `json:"statDate"`
	CreatedAt  string `json:"createdAt"`
}

// statTargetNames 一页内批量补查对象名：两种表各一次 IN 查询（一页最多 100 行，
// 比逐行查省 99 轮往返）。查不到的 id 不在返回的 map 里，由 statTargetName
// 回落「已删除」——对象被删后历史事件仍要出现在明细里：明细是汇总的下钻，
// 行数必须与汇总额对得上，不能因为对象没了就把事件吞掉。
//
// 补查失败（db 错误）返回 nil：名字列整体回落「已删除」，但事件数据不丢——
// 明细列表本身的价值高于名字列，不应因附带的展示查询失败而整页报错。
//
// 必须按当前请求的租户范围收窄对象名查询：stat_events 没有 company_id，
// 而 share 事件的 targetId 在进水口不强制存在（分享对象可能被删），公开接口
// 就能塞一个别家案例/服务的 id。若这里按全局 id 查名字，企业管理员在明细里
// 会看到别家对象名——静默跨租户泄露。越权对象与已删对象一样回落「已删除」。
func statTargetNames(db *gorm.DB, c *gin.Context, events []statEventRaw) (caseNames, svcNames map[int64]string) {
	caseIDs, svcIDs := map[int64]bool{}, map[int64]bool{}
	for _, e := range events {
		if e.TargetID <= 0 {
			continue
		}
		switch e.EventType {
		case "project_view":
			caseIDs[e.TargetID] = true
		case "service_view":
			svcIDs[e.TargetID] = true
		case "share":
			// 转发的目标可能是案例也可能是服务（进水口不强制存在性），两张表都查
			caseIDs[e.TargetID] = true
			svcIDs[e.TargetID] = true
		}
	}
	lookup := func(ids map[int64]bool, dst interface{}) map[int64]string {
		if len(ids) == 0 {
			return nil
		}
		list := make([]int64, 0, len(ids))
		for id := range ids {
			list = append(list, id)
		}
		out := map[int64]string{}
		// 与明细事件同一套租户边界：企业管理员/带 companyId 的超管只看本企业
		// 对象名，平台超管全量可见。不能用员工表反查企业——平台视角不该因为
		// 某公司还没建员工就看不到它的对象名。
		companyID, all := tenantScope(c)
		q := db.Where("id IN (?)", list)
		if !all {
			q = q.Where("company_id = ?", companyID)
		}
		// 软删除作用域由 GORM 自动加（两模型都带 DeletedAt）：已删对象查不到，
		// 与 statTopTargets 的 LEFT JOIN + deleted_at IS NULL 同口径
		if err := q.Find(dst).Error; err != nil {
			return nil
		}
		switch v := dst.(type) {
		case *[]model.ProjectCase:
			for _, r := range *v {
				out[r.ID] = r.Name
			}
		case *[]model.BizService:
			for _, r := range *v {
				out[r.ID] = r.Title
			}
		}
		return out
	}
	var pcs []model.ProjectCase
	var svcs []model.BizService
	return lookup(caseIDs, &pcs), lookup(svcIDs, &svcs)
}

// statTargetName 明细行的「对象」列取值：
//   - targetId=0（visit/video_play/poster_save/转发名片）无关联对象 → 占位符；
//   - project_view/service_view 取对应表的名字；对象已删 → 「已删除」；
//   - share 的 targetId 可能是案例也可能是服务，案例优先；只从当前租户范围
//     的补查结果里取，别家 id 与已删对象一样回落「已删除」，不参与 TOP 榜。
func statTargetName(eventType string, targetID int64, caseNames, svcNames map[int64]string) string {
	if targetID <= 0 {
		return "—"
	}
	switch eventType {
	case "project_view":
		if n, ok := caseNames[targetID]; ok {
			return n
		}
	case "service_view":
		if n, ok := svcNames[targetID]; ok {
			return n
		}
	case "share":
		if n, ok := caseNames[targetID]; ok {
			return n
		}
		if n, ok := svcNames[targetID]; ok {
			return n
		}
	default:
		// 不带 target 的事件理论上 targetId 恒 0；真出现正值也不冒充对象名
		return "—"
	}
	return "已删除"
}

// RegisterStatsDetail 注册埋点明细列表（GET /api/admin/stats/detail，按租户隔离）。
//
// 与 /api/admin/stats（聚合）互补：汇回答「谁有多少」，明答「都有什么」——
// 排查「某个员工的访问量对不上」时必须能下钻到逐条事件，否则聚合数只是
// 一个无法验证的黑盒。分页信封沿用全站约定 {code:0,data,total,page,size}
// （pagination.go 是唯一权威实现）。
//
// 筛选参数均可缺省（缺省即不过滤）：
//
//	from/to   日期范围，复用 statDateRange 的严格校验（坏值 code:1，不静默忽略）
//	staffId   指定员工（别家员工的 id 查过来是空列表——租户隔离由子查询保证）
//	eventType 指定事件类型，白名单外拒收（同埋点进水口：脏值会让「筛了却没生效」）
//	targetId  指定内容对象（配 eventType=project_view/service_view 下钻 TOP 榜）
func RegisterStatsDetail(r *gin.Engine, db *gorm.DB) {
	r.GET("/api/admin/stats/detail", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		from, to, ok := statDateRange(c)
		if !ok {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "日期参数错误"})
			return
		}
		eventType := c.Query("eventType")
		if eventType != "" && !statEventTypes[eventType] {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "事件类型参数错误"})
			return
		}
		var staffID int64
		if v := c.Query("staffId"); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n <= 0 {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "员工参数错误"})
				return
			}
			staffID = n
		}
		var targetID int64
		if v := c.Query("targetId"); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n <= 0 {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "对象参数错误"})
				return
			}
			targetID = n
		}

		page, size := pageParams(c)
		q := statEventScope(c, db).
			// LEFT JOIN 带出姓名：企业视频播放（staff_id=0）没有员工行，
			// 姓名回落「企业视频」，与汇总里多出来的那部分播放数一一对账。
			// 隔离不依赖 JOIN——WHERE 已把员工事件与企业事件各自圈进本租户。
			Joins("LEFT JOIN employees ON employees.staff_id = stat_events.staff_id").
			Select("stat_events.id, stat_events.staff_id, " +
				"COALESCE(employees.name, '企业视频') AS " + sqlQuote(db, "name") + ", " +
				"stat_events.event_type, stat_events.target_id, " +
				statDateExpr(db) + " AS " + sqlQuote(db, "stat_date") + ", stat_events.created_at")
		if from != "" {
			q = q.Where("stat_date >= ?", from)
		}
		if to != "" {
			q = q.Where("stat_date <= ?", to)
		}
		if staffID > 0 {
			q = q.Where("stat_events.staff_id = ?", staffID)
		}
		if eventType != "" {
			q = q.Where("event_type = ?", eventType)
		}
		if targetID > 0 {
			q = q.Where("stat_events.target_id = ?", targetID)
		}

		var events []statEventRaw
		total, page := pagedQuery(q, "stat_events.id desc", &events, page, size)
		// 明细里的员工姓名同样来自裸 SQL 的 JOIN，需显式解密（见 statFissionTop 同款处理）。
		for i := range events {
			events[i].Name = decPIIWithLiteral("admin/stats.detail", events[i].Name, "企业视频")
		}

		caseNames, svcNames := statTargetNames(db, c, events)
		list := make([]statDetailItem, 0, len(events))
		for _, e := range events {
			list = append(list, statDetailItem{
				ID: e.ID, StaffID: e.StaffID, Name: e.Name,
				EventType: e.EventType, TargetID: e.TargetID,
				TargetName: statTargetName(e.EventType, e.TargetID, caseNames, svcNames),
				StatDate:   e.StatDate,
				CreatedAt:  e.CreatedAt.Format("2006-01-02 15:04:05"),
			})
		}
		pagedOK(c, list, total, page, size)
	})
}

// RegisterStatsExport 注册统计 CSV 导出（超管，按租户隔离）。
// 与 GET /api/admin/stats 同一套口径（scoped 员工 + stat_date 范围 + 零数据补 0），
// 只是把表格搬进 Excel：运营做月报、或客户要求「把数据给我自己看」的场景都要这个。
func RegisterStatsExport(r *gin.Engine, db *gorm.DB) {
	r.GET("/api/admin/stats/export", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		from, to, ok := statDateRange(c)
		if !ok {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "日期参数错误"})
			return
		}
		rows, err := statRowsByStaff(c, db, from, to)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		body, err := statsCSV(rows)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "导出失败"})
			return
		}
		c.Header("Content-Type", "text/csv; charset=utf-8")
		c.Header("Content-Disposition", statsDisposition(from, to))
		c.Data(http.StatusOK, "text/csv; charset=utf-8", body)
	})
}

// statsCSV 生成 CSV 内容。
// 后五列是三类内容浏览（案例浏览/服务浏览/视频播放）+ 两类裂变（转发/海报保存），
// 逐个事件一列、不合并成「意向」一列：CSV 的用途就是让人自己再算，
// 分项一经合并就再也拆不开（界面上合并成两列是为了少占宽度，导出没有这个限制）。
// BOM 不可省：没有它 Excel 双击打开时按本地代码页解析，中文全乱码——
// 而「导出来就是要用 Excel 打开」正是这个接口的存在理由。
func statsCSV(rows []statStaffRow) ([]byte, error) {
	var buf bytes.Buffer
	buf.WriteString("\xEF\xBB\xBF")
	w := csv.NewWriter(&buf)
	if err := w.Write([]string{"编号", "姓名", "职位", "访问", "拨号", "保存",
		"案例浏览", "服务浏览", "视频播放", "转发", "海报保存"}); err != nil {
		return nil, err
	}
	for _, r := range rows {
		rec := []string{
			strconv.FormatInt(r.StaffID, 10),
			csvCell(r.Name),
			csvCell(r.Title),
			strconv.FormatInt(r.Visit, 10),
			strconv.FormatInt(r.Call, 10),
			strconv.FormatInt(r.Save, 10),
			strconv.FormatInt(r.ProjectView, 10),
			strconv.FormatInt(r.ServiceView, 10),
			strconv.FormatInt(r.VideoPlay, 10),
			strconv.FormatInt(r.Share, 10),
			strconv.FormatInt(r.PosterSave, 10),
		}
		if err := w.Write(rec); err != nil {
			return nil, err
		}
	}
	w.Flush()
	// Write 的错要到 Flush 之后才在 Error() 上现形：不查就等于把
	// 「导出只剩半行」当成功交付，而下载方无从知道文件被截断。
	if err := w.Error(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// csvCell 防公式注入：以 = + - @ 或制表符 / 回车开头的单元格，Excel / WPS
// 打开时会当公式执行（姓名 / 职位是自由文本，建一个名叫
// =cmd|'/c calc'!A1 的员工就能在运营的电脑上跑东西）。加 ' 前缀是最通用的解法。
// 逗号 / 引号 / 换行的转义由 encoding/csv 负责（自动加引号包裹）。
func csvCell(s string) string {
	if s == "" {
		return s
	}
	switch s[0] {
	case '=', '+', '-', '@', '\t', '\r':
		return "'" + s
	}
	return s
}

// statsDisposition 下载文件名。中文名走 RFC 5987 的 filename*（百分号编码），
// 同时留一个 ASCII filename 兜底（不认 filename* 的老客户端）。
func statsDisposition(from, to string) string {
	name := "名片统计"
	switch {
	case from != "" && to != "":
		name += "_" + from + "_" + to
	case from != "":
		name += "_" + from + "_起"
	case to != "":
		name += "_至_" + to
	default:
		name += "_全部"
	}
	name += ".csv"
	return "attachment; filename=\"stats.csv\"; filename*=UTF-8''" + url.QueryEscape(name)
}

// ===== 员工本人统计（小程序「数据统计」页） =====
//
// 与 /api/admin/stats 的关系：同一批 stat_events、同一套八类事件口径，
// 区别只在范围——管理端是「本租户所有员工」，这里恒是「登录的这一个员工」。
// 所以过滤条件用 stat_events.staff_id = ? 直接命中，不需要管理端那个
// staff_id IN (SELECT ...) 子查询（那是为租户隔离建的，员工查自己天然隔离）。
//
// 为什么四个查询收进一个 statMeSnapshot：四处必须共用完全相同的
// 「本人 + 日期范围」条件。若各写各的，漏挂一处 stat_date 就会出现
// 「汇总按 30 天算、趋势画的是全部时间」——数字对不上、没人报错，
// 正是本项目最忌讳的静默错位（同「明细是汇总的下钻」那条口径约定）。

// statMeTopLimit 员工端内容浏览 TOP 榜条数。
// 只给 3 条：手机一屏放得下；员工能据此行动的只有「哪几个案例该置顶」，
// 看到第 4 名不会改变任何决定。管理端给 10 条是因为 PC 有横向空间。
const statMeTopLimit = 3

// statMeSummary 员工本人八类事件汇总。
// gorm 别名必须 snake_case（多词写驼峰会静默扫不进、恒 0，见 statRowsByStaff 注释）；
// json 输出驼峰，与员工端其余接口（staffId / createdAt）一致。
type statMeSummary struct {
	Visit       int64 `gorm:"column:visit" json:"visit"`
	Call        int64 `gorm:"column:call" json:"call"`
	Save        int64 `gorm:"column:save" json:"save"`
	ProjectView int64 `gorm:"column:project_view" json:"projectView"`
	ServiceView int64 `gorm:"column:service_view" json:"serviceView"`
	VideoPlay   int64 `gorm:"column:video_play" json:"videoPlay"`
	Share       int64 `gorm:"column:share" json:"share"`
	PosterSave  int64 `gorm:"column:poster_save" json:"posterSave"`
}

// statMeWhere 给员工端每条查询统一挂上「本人 + 日期范围」两个条件。
//
// 列名一律带 stat_events. 前缀：TOP 榜要 LEFT JOIN 业务表，不带前缀的
// staff_id / stat_date 在两库上都会报 ambiguous，而错误点在 SQL 拼装处，
// 排查成本远高于统一加一次前缀。
func statMeWhere(db *gorm.DB, staffID int64, from, to string) *gorm.DB {
	q := db.Where("stat_events.staff_id = ?", staffID)
	if from != "" {
		q = q.Where("stat_events.stat_date >= ?", from)
	}
	if to != "" {
		q = q.Where("stat_events.stat_date <= ?", to)
	}
	return q
}

// statMeSummaryOf 员工本人汇总（一次 SUM(CASE) 八个计数）。
// 零行时 Scan 不回错、结构体保持零值——「没有事件」与「计数为 0」同形，正是要的。
func statMeSummaryOf(db *gorm.DB, staffID int64, from, to string) (statMeSummary, error) {
	var s statMeSummary
	err := statMeWhere(db.Model(&model.StatEvent{}), staffID, from, to).
		Select("SUM(CASE WHEN stat_events.event_type = 'visit' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "visit") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'call' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "call") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'save' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "save") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'project_view' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "project_view") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'service_view' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "service_view") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'video_play' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "video_play") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'share' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "share") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'poster_save' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "poster_save")).
		Scan(&s).Error
	return s, err
}

// statMeTrend 员工本人按天趋势（升序）。
// 只回有事件的日期，无事件日期由前端在首尾之间补零——与管理端 statTrend 同口径，
// 避免同一条曲线在两处各写一套日期推导、补零结果还不一样。
func statMeTrend(db *gorm.DB, staffID int64, from, to string) ([]statTrendRow, error) {
	var rows []statTrendRow
	err := statMeWhere(db.Model(&model.StatEvent{}), staffID, from, to).
		Select(statDateExpr(db) + " AS " + sqlQuote(db, "day") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'visit' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "visit") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'call' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "call") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'save' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "save") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'project_view' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "project_view") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'service_view' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "service_view") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'video_play' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "video_play") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'share' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "share") + ", " +
			"SUM(CASE WHEN stat_events.event_type = 'poster_save' THEN 1 ELSE 0 END) AS " + sqlQuote(db, "poster_save")).
		Group("stat_date").Order("stat_date asc").
		Scan(&rows).Error
	return rows, err
}

// statMeTopTargets 员工本人「内容浏览 TOP 榜」（某类内容事件按 target 聚合）。
//
// table / nameCol 由本文件内两个调用点写死传入（project_cases.name /
// biz_services.title），不是用户输入。
//
// LEFT JOIN + deleted_at IS NULL + COALESCE 回落「已删除」：与管理端
// statTopTargets 同口径——案例被删后它的历史浏览仍要留在榜上，
// 否则「榜单各行加起来对不上汇总」。
func statMeTopTargets(db *gorm.DB, staffID int64, from, to, eventType, table, nameCol string) ([]statTopRow, error) {
	var rows []statTopRow
	err := statMeWhere(db.Table("stat_events"), staffID, from, to).
		Joins("LEFT JOIN "+table+" ON "+table+".id = stat_events.target_id AND "+table+".deleted_at IS NULL").
		Where("stat_events.event_type = ?", eventType).
		Select("stat_events.target_id AS target_id, COALESCE(" + table + "." + nameCol + ", '已删除') AS " + sqlQuote(db, "name") + ", COUNT(*) AS " + sqlQuote(db, "cnt")).
		Group("stat_events.target_id, " + table + "." + nameCol).
		// 次级排序固定 target_id：同票数时顺序稳定（也让测试可断言）
		Order("cnt DESC, stat_events.target_id ASC").
		Limit(statMeTopLimit).
		Scan(&rows).Error
	return rows, err
}

// statMeSourceDist 员工本人「访客从哪来」：对 visit 事件按 source 分组。
//
// 口径与管理端 statSourceDist 完全一致（只看 visit、空串归一 unknown），
// 只是范围从「本租户」收成「本人」——员工看自己的渠道构成，不需要租户子查询。
//
// 为什么给员工看这个：海报是唯一需要员工主动产出的物料（生成 → 传播），
// 而「海报到底带来了多少访问」只有这一处能回答。另两个裂变计数
// （share / poster_save）主体可能是员工本人，证明不了海报有没有用。
func statMeSourceDist(db *gorm.DB, staffID int64, from, to string) ([]statSourceRow, error) {
	var rows []statSourceRow
	err := statMeWhere(db.Model(&model.StatEvent{}), staffID, from, to).
		Where("stat_events.event_type = ?", "visit").
		Select("CASE WHEN stat_events.source = '' THEN 'unknown' ELSE stat_events.source END AS " + sqlQuote(db, "source") + ", COUNT(*) AS " + sqlQuote(db, "cnt")).
		Group("stat_events.source").
		// 次级排序固定 source：同计数时顺序稳定（也让测试可以断言顺序）
		Order("cnt DESC, source ASC").
		Scan(&rows).Error
	return rows, err
}

// statMeSnapshotResult 员工端统计页一次取齐的全部数据。
//
// 合成结构体而不是多返回值：字段已有 5 个（汇总 / 趋势 / 两个 TOP 榜 / 来源分布），
// 位置参数一长，调用方与后续新增字段都极易错位——而错位在这里不报错，
// 只会「某个区块静默拿到零值」。
type statMeSnapshotResult struct {
	Summary     statMeSummary
	Trend       []statTrendRow
	TopProjects []statTopRow
	TopServices []statTopRow
	SourceDist  []statSourceRow
}

// statMeSnapshot 员工端一次取齐：汇总 + 按天趋势 + 案例/服务内容浏览 TOP + 来源分布。
//
// 任一查询失败即整包失败（调用方回 code:1）：半份数据比报错更糟——
// 前端会把「趋势缺失」画成贴底的平线，看着像「这几天没人来」。
func statMeSnapshot(db *gorm.DB, staffID int64, from, to string) (statMeSnapshotResult, error) {
	var out statMeSnapshotResult
	var err error
	if out.Summary, err = statMeSummaryOf(db, staffID, from, to); err != nil {
		return out, err
	}
	if out.Trend, err = statMeTrend(db, staffID, from, to); err != nil {
		return out, err
	}
	if out.TopProjects, err = statMeTopTargets(db, staffID, from, to, "project_view", "project_cases", "name"); err != nil {
		return out, err
	}
	if out.TopServices, err = statMeTopTargets(db, staffID, from, to, "service_view", "biz_services", "title"); err != nil {
		return out, err
	}
	if out.SourceDist, err = statMeSourceDist(db, staffID, from, to); err != nil {
		return out, err
	}
	return out, nil
}

// ===== 统计数据 → 响应体的共用转换 =====
// 管理端 /api/admin/stats 与员工端 /api/employee/me/stat 用同一套形状
// （trend 的日期键都叫 date、TOP 榜都是 {targetId,name,count}），
// 抽成函数是为了两边不会各自漂移——前端两处渲染逻辑正是互相参照着写的。

// statTrendJSON 趋势行 → 响应。八项全给：前端图例可点选，
// 勾到哪个指标都得有线，少一项就成了「勾了却没线」的静默缺数据。
func statTrendJSON(rows []statTrendRow) []gin.H {
	out := make([]gin.H, 0, len(rows))
	for _, t := range rows {
		out = append(out, gin.H{
			"date": t.Day, "visit": t.Visit, "call": t.Call, "save": t.Save,
			"projectView": t.ProjectView, "serviceView": t.ServiceView,
			"videoPlay": t.VideoPlay, "share": t.Share, "posterSave": t.PosterSave,
		})
	}
	return out
}

// statTopJSON TOP 榜行 → 响应 {targetId, name, count}。
func statTopJSON(rows []statTopRow) []gin.H {
	out := make([]gin.H, 0, len(rows))
	for _, r := range rows {
		out = append(out, gin.H{"targetId": r.TargetID, "name": r.Name, "count": r.Count})
	}
	return out
}

// statSourceJSON 来源分布行 → 响应 {source, count}。
// source 是后端归一后的英文类别（白名单见 statSourceTypes），
// 中文标签由各端自己翻译——后端不掺和展示文案，加一种来源不必改两边。
func statSourceJSON(rows []statSourceRow) []gin.H {
	out := make([]gin.H, 0, len(rows))
	for _, r := range rows {
		out = append(out, gin.H{"source": r.Source, "count": r.Count})
	}
	return out
}
