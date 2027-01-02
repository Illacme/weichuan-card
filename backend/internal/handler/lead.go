package handler

import (
	"bytes"
	"crypto/rand"
	"encoding/csv"
	"encoding/hex"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"weichuan/internal/audit"
	"weichuan/internal/config"
	"weichuan/internal/middleware"
	"weichuan/internal/model"
	"weichuan/internal/pii"
	"weichuan/internal/safego"
	"weichuan/internal/setting"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// 访客线索闭环的四条接口：
//
//   POST   /api/lead                 公开留资（必须带明示同意）
//   DELETE /api/lead                 凭撤回 token 物理删除（PIPL 删除权）
//   GET    /api/admin/leads          后台线索列表（按企业隔离）
//   GET    /api/admin/leads/unread   当前管理员未读新线索数（站内红点，0098）
//   POST   /api/admin/leads/seen     推进当前管理员的已读水位（打开线索页即清零）
//   GET    /api/admin/leads/:id      线索详情
//   PUT    /api/admin/leads/:id/follow  跟进状态 / 负责人 / 备注
//
// 隐私边界：公开接口只接受「同意 + 匿名 visitor/session + 联系方式」，
// 不返回任何已有线索；后台接口有 admin 令牌且走 scopeCond 按企业收窄。
// 两条路互不复用 DTO，避免把后台字段（负责人 / 备注）泄露给访客。

var leadPhoneRe = regexp.MustCompile(`^1[3-9][0-9]{9}$`)

const (
	leadMaxName    = 40
	leadMaxPhone   = 20
	leadMaxNeed    = 500
	leadMaxCompany = 80
	leadMaxNote    = 500
)

// leadLimiter 限制公开留资写库频率。比埋点（60/分）严格得多：
// 每次提交都写 PII 并生成撤回凭据，被刷会直接污染后台线索池。
func leadLimiter(db *gorm.DB) *middleware.RateLimiter {
	return middleware.NewRateLimiter(func() int { return 10 }, 10, 10*time.Minute).
		WithKey(func(c *gin.Context) string { return "lead:" + c.ClientIP() }).
		WithMessage("提交过于频繁，请稍后再试").
		WithCounter(dbRateCounter{db: db})
}

// newRevokeToken 生成 24 字节随机 token（48 位 hex）。
// 不是 UUID：撤回凭据必须足够长，不能靠猜遍历命中盲索引。
func newRevokeToken() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func RegisterLeads(r *gin.Engine, db *gorm.DB, cfg config.Config) {
	r.POST("/api/lead", leadLimiter(db).Handler(), leadCreateHandler(db, cfg))
	r.DELETE("/api/lead", leadWithdrawHandler(db))
	r.GET("/api/admin/leads", middleware.AuthMiddleware(db, "admin"), leadListHandler(db))
	r.GET("/api/admin/leads/unread", middleware.AuthMiddleware(db, "admin"), leadUnreadHandler(db))
	r.POST("/api/admin/leads/seen", middleware.AuthMiddleware(db, "admin"), leadSeenHandler(db))
	r.GET("/api/admin/lead-owners", middleware.AuthMiddleware(db, "admin"), leadOwnersHandler(db))
	r.GET("/api/admin/leads/conversion", middleware.AuthMiddleware(db, "admin"), leadConversionHandler(db))
	// 线索转化看板：访客 → 留资 → 跟进 → 成交 漏斗 + 按来源 / 按员工 / 按天趋势。
	r.GET("/api/admin/leads/funnel", middleware.AuthMiddleware(db, "admin"), leadFunnelHandler(db))
	r.GET("/api/admin/leads/export", middleware.AuthMiddleware(db, "admin"), leadExportHandler(db))
	r.GET("/api/admin/leads/:id", middleware.AuthMiddleware(db, "admin"), leadDetailHandler(db))
	r.PUT("/api/admin/leads/:id/follow", middleware.AuthMiddleware(db, "admin"), leadFollowHandler(db))
	// 跟进记录时间线（0101）：只增不改的跟进过程，管理端 / 名片主人都能看与记。
	r.GET("/api/admin/leads/:id/follows", middleware.AuthMiddleware(db, "admin"), adminLeadFollowListHandler(db))
	r.POST("/api/admin/leads/:id/follows", middleware.AuthMiddleware(db, "admin"), adminLeadFollowCreateHandler(db))
	// 员工端只看自己名片带来的线索：访客是冲着某个人来的，那个人得先知道有人找过他。
	// 与管理端刻意分开：员工不是 admin，看不到全企业线索，也不能改负责人或备注
	// （改派与备注是管理动作，员工只能推进自己这条的状态）。
	r.GET("/api/employee/leads", middleware.AuthMiddleware(db, "employee"), employeeLeadListHandler(db))
	r.PUT("/api/employee/leads/:id/status", middleware.AuthMiddleware(db, "employee"), employeeLeadStatusHandler(db))
	r.GET("/api/employee/leads/:id/follows", middleware.AuthMiddleware(db, "employee"), employeeLeadFollowListHandler(db))
	r.POST("/api/employee/leads/:id/follows", middleware.AuthMiddleware(db, "employee"), employeeLeadFollowCreateHandler(db))
	// 员工自己开关「新线索提醒」。不是登录入口，用的是已签发的员工令牌，
	// 不烧 jscode2session 配额（员工的 openid 登录时已采集，这里不换 code）。
	r.POST("/api/employee/lead-notify", middleware.AuthMiddleware(db, "employee"), employeeLeadNotifyHandler(db))
}

func leadCreateHandler(db *gorm.DB, cfg config.Config) gin.HandlerFunc {
	return func(c *gin.Context) {
		var req struct {
			StaffID   int64  `json:"staffId"`
			CompanyID int64  `json:"companyId"`
			Target    string `json:"target"`
			Name      string `json:"name"`
			Phone     string `json:"phone"`
			Need      string `json:"need"`
			Company   string `json:"company"`
			Source    string `json:"source"`
			Visitor   string `json:"visitor"`
			SessionID string `json:"sessionId"`
			Consent   bool   `json:"consent"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		// 0124：target 缺省 staff（老客户端只传 staffId，行为逐字不变）。
		// admin 由企业门户页在「发给管理员」时使用：不传 staffId，凭 companyId 定位企业，
		// 线索 staff_id=0，只进管理员待办 / 后台线索，员工端看不到也不会收到提醒。
		target := strings.TrimSpace(req.Target)
		if target == "" {
			target = model.PortalLeadTargetStaff
		}
		if target != model.PortalLeadTargetAdmin && target != model.PortalLeadTargetStaff {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		name := strings.TrimSpace(req.Name)
		phone := strings.TrimSpace(req.Phone)
		need := strings.TrimSpace(req.Need)
		company := strings.TrimSpace(req.Company)
		visitor := normalizeAnonID(req.Visitor)
		sessionID := normalizeAnonID(req.SessionID)
		// 明示同意是硬门槛：没勾就不能写 PII，失败只回一句提示，
		// 绝不因为「没同意」去建一条空线索或写日志里带联系方式。
		if !req.Consent || visitor == "" || sessionID == "" ||
			name == "" || utf8.RuneCountInString(name) > leadMaxName ||
			!leadPhoneRe.MatchString(phone) ||
			utf8.RuneCountInString(need) > leadMaxNeed ||
			utf8.RuneCountInString(company) > leadMaxCompany {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请填写姓名和手机号，并同意用于联系"})
			return
		}
		var cid int64
		var receiverStaffID int64
		var receiverName string
		if target == model.PortalLeadTargetAdmin {
			if req.CompanyID <= 0 || req.StaffID > 0 {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
				return
			}
			var comp model.Company
			if err := db.First(&comp, "id = ?", req.CompanyID).Error; err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
				return
			}
			cid = comp.ID
			// 管理员已关闭留资入口时不再收新线索（与页面不渲染入口一致）。
			var hl model.HomeLayout
			if res := db.Select("show_lead_entry").Limit(1).Find(&hl, "company_id = ?", cid); res.Error == nil && res.RowsAffected > 0 && !hl.ShowLeadEntry {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "该企业暂未开放留资"})
				return
			}
			receiverName = "企业管理员"
		} else {
			if req.StaffID <= 0 {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请填写姓名和手机号，并同意用于联系"})
				return
			}
			var emp model.Employee
			if err := db.First(&emp, "staff_id = ?", req.StaffID).Error; err != nil || emp.Status == "disabled" {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "名片不存在"})
				return
			}
			cid, receiverStaffID, receiverName = emp.CompanyID, req.StaffID, emp.Name
		}
		token, err := newRevokeToken()
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "提交失败，请稍后再试"})
			return
		}
		row := model.Lead{
			CompanyID:  cid,
			StaffID:    receiverStaffID,
			VisitorBid: pii.BlindIndex(visitor),
			SessionID:  sessionID,
			Source:     normalizeSource(req.Source),
			Status:     model.LeadStatusNew,
			RevokeBid:  pii.BlindIndex(token),
			Name:       name,
			Phone:      phone,
			Need:       need,
			Company:    company,
		}
		if err := db.Create(&row).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "提交失败，请稍后再试"})
			return
		}
		// 审计只记非敏感元数据：staffId / companyId / 来源 / 线索 id，不记姓名手机号需求。
		detail := map[string]any{"staffId": receiverStaffID, "source": row.Source}
		if target == model.PortalLeadTargetAdmin {
			detail = map[string]any{"companyId": cid, "target": target, "source": row.Source}
		}
		audit.Record(db, c, audit.Entry{
			Action:     audit.ActionLeadSubmit,
			TargetType: "lead",
			TargetID:   strconv.FormatInt(row.ID, 10),
			ActorType:  audit.ActorAnonymous,
			Detail:     detail,
		})
		// 管理员待办提醒：留资是商机，不能等 SLA 超时（默认 3 天）才通知。
		// 摘要不带姓名/手机号/需求——订阅卡片可能直接显示在锁屏上，
		// 待办只需要让管理员知道「有人留了联系方式」。跳转指向手机端线索页。
		//
		// 与开通申请同口径：微信一次性订阅按模板计配额，同意一次只够发一条，
		// 之后 43101 由 notifyAdminTodo 记日志消化，绝不回退成业务失败。
		dispatchAdminTodo(db, cfg, adminTodoNotice{
			CompanyID: cid,
			Subject:   "收到新访客线索",
			Summary:   "1 条线索待联系",
			Remark:    "点开查看并跟进",
			Page:      "pages/admin/leads/leads",
		})
		// 名片主人提醒：只有线索确实派给员工时才发；发给管理员的门户线索
		// staffId=0，不发员工提醒，也不进入任何员工的「我的线索」。
		if receiverStaffID > 0 {
			dispatchEmployeeLead(db, cfg, employeeLeadNotice{
				CompanyID: cid,
				StaffID:   receiverStaffID,
				Subject:   "收到新访客线索",
				Summary:   "1条新线索",
				Remark:    "点开查看并联系",
				Page:      "pages/employee/leads/leads",
			})
		}
		// 企业微信群机器人（0100）：企业配了销售群机器人就同步发一条（访客姓名 / 手机号
		// 在群消息里脱敏，完整信息回后台或小程序看）。未配置 / 停用时静默跳过；
		// 发送失败只记日志与 last_error，绝不影响留资成功。
		dispatchWecomLead(db, wecomLeadNotice{
			CompanyID: cid,
			StaffName: receiverName,
			Source:    row.Source,
			Need:      need,
			Name:      name,
			Phone:     phone,
		})
		// token 只在这一次响应里出现，服务端只留盲索引。端上要把它写进本地
		// Storage，供「撤回留资」使用；清缓存后无法找回，需重新提交。
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
			"leadId": row.ID, "revokeToken": token,
		}})
	}
}

func leadWithdrawHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		var req struct {
			Token string `json:"token"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		bid := pii.BlindIndex(strings.TrimSpace(req.Token))
		if bid == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "撤回链接无效"})
			return
		}
		var row model.Lead
		if err := db.First(&row, "revoke_bidx = ?", bid).Error; err != nil {
			// 重复撤回与伪造 token 走同一句提示：不向调用方暴露「曾经存在」。
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "撤回链接无效或已使用"})
			return
		}
		id := row.ID
		// 物理删除：不留密文墓碑行。撤回权要的是数据没了，不是打了个标记。
		// 跟进记录同样含自由文本（可能写着手机号），与线索在同一事务里物理级联删除。
		if err := db.Transaction(func(tx *gorm.DB) error {
			if err := tx.Where("lead_id = ?", id).Delete(&model.LeadFollow{}).Error; err != nil {
				return err
			}
			return tx.Where("id = ?", id).Delete(&model.Lead{}).Error
		}); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "撤回失败，请稍后再试"})
			return
		}
		audit.Record(db, c, audit.Entry{
			Action:     audit.ActionLeadWithdraw,
			TargetType: "lead",
			TargetID:   strconv.FormatInt(id, 10),
			ActorType:  audit.ActorAnonymous,
			Detail:     map[string]any{"via": "revoke_token"},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "已删除你的留资信息"})
	}
}

// leadDTO 是后台专用出参：明文 PII 由模型 AfterFind 解密后填进来，
// 负责人 / 跟进状态 / 备注也只在这个 DTO 里出现。
type leadDTO struct {
	ID           int64     `json:"id"`
	CompanyID    int64     `json:"companyId"`
	StaffID      int64     `json:"staffId"`
	StaffName    string    `json:"staffName"`
	Source       string    `json:"source"`
	Status       string    `json:"status"`
	OwnerAdminID int64     `json:"ownerAdminId"`
	OwnerName    string    `json:"ownerName"`
	Name         string    `json:"name"`
	Phone        string    `json:"phone"`
	Need         string    `json:"need"`
	Company      string    `json:"company"`
	Note         string    `json:"note"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
	// SLANotified：SLA 超时通知已发过（sla_notified_at 非空）。前端据此显示「已提醒」标记。
	SLANotified bool `json:"slaNotified"`
	// 跟进记录摘要（0101）：最近一次跟进 / 约定的下次跟进时间，无则为 null。
	LastFollowAt *time.Time `json:"lastFollowAt"`
	NextFollowAt *time.Time `json:"nextFollowAt"`
	// NextFollowNotifiedAt 到点跟进提醒已发出的时间（0102 落库，第一百六十七轮只读下发）：
	// 前端据此展示「已提醒时间」，让管理员知道这条约定已经推过，不必人工重复催。
	NextFollowNotifiedAt *time.Time `json:"nextFollowNotifiedAt"`
}

// decorateLeads 批量补员工姓名与负责人账号名，避免逐行查库。
func decorateLeads(db *gorm.DB, rows []model.Lead) []leadDTO {
	out := make([]leadDTO, 0, len(rows))
	staffIDs, adminIDs := map[int64]bool{}, map[int64]bool{}
	for _, r := range rows {
		staffIDs[r.StaffID] = true
		if r.OwnerAdminID > 0 {
			adminIDs[r.OwnerAdminID] = true
		}
	}
	staffNames := map[int64]string{}
	if len(staffIDs) > 0 {
		ids := make([]int64, 0, len(staffIDs))
		for id := range staffIDs {
			ids = append(ids, id)
		}
		var emps []model.Employee
		db.Select("staff_id, name").Where("staff_id IN ?", ids).Find(&emps)
		for _, e := range emps {
			staffNames[e.StaffID] = e.Name
		}
	}
	if len(adminIDs) > 0 {
		ids := make([]int64, 0, len(adminIDs))
		for id := range adminIDs {
			ids = append(ids, id)
		}
		var admins []model.Admin
		db.Select("id, company_id, username").Where("id IN ?", ids).Find(&admins)
		for _, a := range admins {
			staffNames[-a.ID] = a.Username // 复用一张 map，负键避免与员工编号冲突
		}
	}
	for _, r := range rows {
		owner := ""
		if r.OwnerAdminID > 0 {
			owner = staffNames[-r.OwnerAdminID]
		}
		out = append(out, leadDTO{
			ID: r.ID, CompanyID: r.CompanyID, StaffID: r.StaffID,
			StaffName: staffNames[r.StaffID], Source: r.Source, Status: r.Status,
			OwnerAdminID: r.OwnerAdminID, OwnerName: owner,
			Name: r.Name, Phone: r.Phone, Need: r.Need,
			Company: r.Company, Note: r.Note,
			CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt,
			SLANotified:          r.SLANotifiedAt != nil,
			LastFollowAt:         r.LastFollowAt,
			NextFollowAt:         r.NextFollowAt,
			NextFollowNotifiedAt: r.NextFollowNotifiedAt,
		})
	}
	return out
}

// leadFilteredQuery 按请求参数构造线索查询，列表与导出共用。
//
// 抽出来不是为了少写几行：口径分两处写，早晚漂移成「列表能筛出来、导出筛不出来」——
// 而导出方通常已经拿着这份文件去对账了，没人会再回头核列表。
// 返回非空 msg 表示参数非法，调用方原样回错。
func leadFilteredQuery(c *gin.Context, db *gorm.DB) (*gorm.DB, string) {
	q := db.Scopes(scopeCond(c)).Model(&model.Lead{})
	status := strings.TrimSpace(c.Query("status"))
	if status != "" && model.NormalizeLeadStatus(status) == "" {
		return nil, "状态参数错误"
	}
	if status != "" {
		q = q.Where("status = ?", status)
	}
	source := strings.TrimSpace(c.Query("source"))
	if source != "" {
		if !statSourceTypes[source] {
			return nil, "来源参数错误"
		}
		q = q.Where("source = ?", source)
	}
	if sid := atoiDefault(c.Query("staffId"), 0); sid > 0 {
		q = q.Where("staff_id = ?", sid)
	}
	// keyword 只做姓名 / 手机号**精确**匹配（盲索引是确定性 HMAC，天然等值）。
	// 不做模糊：模糊要么退化为全表解密（大数据量不可用），要么把密文前缀
	// 暴露给调用方。界面 placeholder 会写明「精确」。
	if kw := strings.TrimSpace(c.Query("keyword")); kw != "" {
		bid := pii.BlindIndex(kw)
		if bid == "" {
			return nil, "参数错误"
		}
		q = q.Where("name_bidx = ? OR phone_bidx = ?", bid, bid)
	}
	from, to, ok := statDateRange(c)
	if !ok {
		return nil, "日期参数错误"
	}
	if from != "" {
		q = q.Where("created_at >= ?", from+" 00:00:00")
	}
	if to != "" {
		end, err := time.ParseInLocation("2006-01-02", to, time.Local)
		if err != nil {
			return nil, "日期参数错误"
		}
		q = q.Where("created_at < ?", end.AddDate(0, 0, 1).Format("2006-01-02")+" 00:00:00")
	}
	// due=1：只看「已到点待跟进」——已约定下次时间、时间已到、状态未终结。
	// 与到点提醒 CheckLeadFollowDue 的口径一致；列表与导出共用本函数，不会漂移。
	due := strings.TrimSpace(c.Query("due"))
	if due != "" && due != "1" {
		return nil, "筛选参数错误"
	}
	if due == "1" {
		q = q.Where("next_follow_at IS NOT NULL AND next_follow_at <= ? AND status IN ?",
			time.Now(), []string{model.LeadStatusNew, model.LeadStatusFollowing})
	}
	return q, ""
}

// leadUnreadCount 当前管理员视角下的未读新线索数（0098 站内红点）：
// 本企业（平台超管按所选企业，未选时不过滤）内 status=new 且 created_at 晚于
// 该管理员上次查看水位的线索数。水位 NULL = 从没看过，全部待联系线索都算未读。
// 与线索列表同用 scopeCond，保证红点数字和列表看到的是同一批企业。
func leadUnreadCount(db *gorm.DB, c *gin.Context, adminID int64) (int64, error) {
	var a model.Admin
	var seen *time.Time
	if adminID > 0 {
		if err := db.Select("id, lead_seen_at").First(&a, "id = ?", adminID).Error; err == nil {
			seen = a.LeadSeenAt
		}
	}
	q := db.Scopes(scopeCond(c)).Model(&model.Lead{}).Where("status = ?", "new")
	if seen != nil {
		q = q.Where("created_at > ?", *seen)
	}
	var n int64
	err := q.Count(&n).Error
	return n, err
}

// leadUnreadHandler GET /api/admin/leads/unread：侧栏 / 工作台红点的轻量计数。
// 单独一个接口而不是塞进列表响应：红点要在任意页面轮询，不该为此拉整页线索。
func leadUnreadHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		n, err := leadUnreadCount(db, c, c.GetInt64("staffId"))
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"count": n}})
	}
}

// leadSeenHandler POST /api/admin/leads/seen：打开线索页后把水位推到当前时间。
// 只写当前管理员自己那一行；不记审计（个人阅读状态，不是业务数据）。
func leadSeenHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		adminID := c.GetInt64("staffId")
		if adminID <= 0 {
			c.JSON(http.StatusOK, gin.H{"code": 401, "msg": "未登录"})
			return
		}
		// 水位与 created_at 同列同精度比较，不做字符串格式化，三端数据库口径一致。
		if err := db.Model(&model.Admin{}).Where("id = ?", adminID).
			Update("lead_seen_at", time.Now()).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "保存失败"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"count": 0}})
	}
}

func leadListHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		q, msg := leadFilteredQuery(c, db)
		if msg != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
			return
		}

		page := atoiDefault(c.Query("page"), 1)
		if page < 1 {
			page = 1
		}
		size := atoiDefault(c.Query("size"), 20)
		if size < 1 || size > 100 {
			size = 20
		}
		var total int64
		if err := q.Count(&total).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		var rows []model.Lead
		var ordered *gorm.DB
		if strings.TrimSpace(c.Query("due")) == "1" {
			// 「已到点待跟进」按到期时间从早到晚排：最久没跟的排最前（不叠加默认排序）。
			ordered = q.Order("next_follow_at ASC").Order("id DESC")
		} else {
			ordered = q.Order("created_at DESC").Order("id DESC")
		}
		if err := ordered.Offset((page - 1) * size).Limit(size).Find(&rows).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		// 汇总不受筛选条件影响：让管理员一眼看到「待联系多少」，
		// 切了筛选也不会把待办数清零误以为处理完了。
		summary := map[string]int64{"new": 0, "following": 0, "won": 0, "lost": 0}
		var agg []struct {
			Status string
			Count  int64
		}
		db.Scopes(scopeCond(c)).Model(&model.Lead{}).
			Select("status, count(*) as count").Group("status").Scan(&agg)
		for _, a := range agg {
			summary[a.Status] = a.Count
		}
		c.JSON(http.StatusOK, gin.H{
			"code": 0, "data": decorateLeads(db, rows), "total": total,
			"page": page, "size": size, "summary": summary,
		})
	}
}

// 导出用中文标签。前端各有一份（api/leads.ts 的状态、utils/track.ts 的来源），
// 后端只在 CSV 这一处再出一份：导出的文件是给人用 Excel 打开的，
// 留英文键等于把 new / scan 丢给客户自己猜。
// 新增状态或来源时，这三处要一起改。
var leadStatusLabels = map[string]string{
	model.LeadStatusNew:       "待联系",
	model.LeadStatusFollowing: "跟进中",
	model.LeadStatusWon:       "已成交",
	model.LeadStatusLost:      "已放弃",
}

var leadSourceLabels = map[string]string{
	"scan":       "扫码",
	"share_card": "转发",
	"search":     "搜索",
	"poster":     "海报",
	"unknown":    "未知",
	"other":      "其他",
}

// leadExportMax 单次导出行数上限。
//
// 不是为了省服务器：导出是「把明文 PII 复制到管理员自己的电脑」这个动作，
// 一次带走几万条与被拖库没有区别。上限逼着按日期分批，也让审计里的
// count 始终是一个人能看懂的量级。
const leadExportMax = 5000

// leadExportHandler 把当前筛选条件下的线索导成 CSV。
//
// 与列表共用 leadFilteredQuery：口径分两处写，早晚漂移成
// 「列表能筛出来、导出筛不出来」——而拿这份文件去对账的人不会回头核列表。
func leadExportHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		q, msg := leadFilteredQuery(c, db)
		if msg != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
			return
		}
		var total int64
		if err := q.Count(&total).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		if total == 0 {
			// 空文件比报错更难查：用户会以为「导出成功了只是没数据」，
			// 其实是筛选条件选错了。直接说清楚。
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "当前筛选条件下没有线索"})
			return
		}
		if total > leadExportMax {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": fmt.Sprintf(
				"共 %d 条，超过单次导出上限 %d 条，请缩小日期范围后再导出", total, leadExportMax)})
			return
		}
		var rows []model.Lead
		if err := q.Order("created_at DESC").Order("id DESC").Find(&rows).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		body, err := leadsCSV(db, rows)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "导出失败"})
			return
		}
		// 批量带走明文 PII 必须留痕：谁、什么时候、按什么条件、带走了多少条。
		// detail 只记条数与筛选参数，绝不写任何一条的姓名或手机号——
		// 审计日志本身是明文可查的，往里塞 PII 等于换个地方再泄一次。
		audit.Record(db, c, audit.Entry{
			Action:     audit.ActionLeadExport,
			TargetType: "lead",
			TargetID:   "export",
			Detail: map[string]any{
				"count":  len(rows),
				"status": c.Query("status"),
				"source": c.Query("source"),
				"from":   c.Query("from"),
				"to":     c.Query("to"),
			},
		})
		c.Header("Content-Type", "text/csv; charset=utf-8")
		c.Header("Content-Disposition", leadDisposition(c))
		c.Data(http.StatusOK, "text/csv; charset=utf-8", body)
	}
}

// leadsCSV 生成 CSV。姓名 / 手机号 / 备注是模型 AfterFind 解密后的明文，
// 每格都过 csvCell 防公式注入（备注是自由文本，`=cmd|...` 能在对方电脑上执行）。
func leadsCSV(db *gorm.DB, rows []model.Lead) ([]byte, error) {
	items := decorateLeads(db, rows)
	var buf bytes.Buffer
	// BOM 不可省：没有它 Excel 双击打开按本地代码页解析，中文全乱码——
	// 而「导出来就是要用 Excel 打开」正是这个接口的存在理由。
	buf.WriteString("\xEF\xBB\xBF")
	w := csv.NewWriter(&buf)
	if err := w.Write([]string{"提交时间", "姓名", "手机号", "来访单位", "需求",
		"来源", "所属员工", "状态", "负责人", "备注"}); err != nil {
		return nil, err
	}
	for _, it := range items {
		rec := []string{
			it.CreatedAt.Format("2006-01-02 15:04:05"),
			csvCell(it.Name),
			csvCell(it.Phone),
			csvCell(it.Company),
			csvCell(it.Need),
			csvCell(leadSourceLabels[it.Source]),
			csvCell(it.StaffName),
			csvCell(leadStatusLabels[it.Status]),
			csvCell(it.OwnerName),
			csvCell(it.Note),
		}
		if err := w.Write(rec); err != nil {
			return nil, err
		}
	}
	w.Flush()
	// Flush 之后 Write 的错才在 Error() 上现形：不查就等于把「只剩半行」
	// 当成功交付，而下载方无从知道文件被截断。
	if err := w.Error(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// leadDisposition 文件名带筛选范围：管理员一天导三次不同月份，
// 全叫「访客线索.csv」的话，下载目录里分不清哪个是哪个。
func leadDisposition(c *gin.Context) string {
	from := strings.TrimSpace(c.Query("from"))
	to := strings.TrimSpace(c.Query("to"))
	name := "访客线索"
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
	return "attachment; filename=\"leads.csv\"; filename*=UTF-8''" + url.QueryEscape(name)
}

// leadOwnersHandler 给「分配负责人」下拉提供当前可见范围的管理员账号。
// 不复用 /api/admin/companies/:id/admins：那条是平台超管专属，
// 企业管理员打开线索页会拿到 403，负责人下拉永远是空的。
func leadOwnersHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		var rows []model.Admin
		if err := db.Scopes(scopeCond(c)).Select("id, username").
			Order("id ASC").Find(&rows).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		out := make([]gin.H, 0, len(rows))
		for _, a := range rows {
			out = append(out, gin.H{"id": a.ID, "username": a.Username})
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": out})
	}
}

// leadConversionHandler 访客 → 留资转化分析。
//
// 把 stat_events（匿名行为观察）与 leads（显式留资）按 visitor_bid 串起来：
//   - totalVisitors：区间内有过 visit 事件的不同匿名访客数；
//   - totalLeads：区间内提交的线索数；
//   - convertedVisitors：这些访客里留了资的人数（去重）；
//   - conversionRate：convertedVisitors / totalVisitors；
//   - bySource：按来源拆分，每行 visitors / leads / rate。
//
// 两个表各自按租户范围收窄后再 JOIN——不先收窄的话，跨租户的 visitor_bid
// 会把别家访客算进本家的转化分母。日期范围用 leads.created_at（线索提交时间），
// 访客侧用 stat_date（事件发生日），两者独立过滤后在 visitor_bid 上求交集。
func leadConversionHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		from, to, ok := statDateRange(c)
		if !ok {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "日期参数错误"})
			return
		}

		// 租户收窄：先查员工 staff_id 列表，再用 IN ? 传值——
		// GORM 的 Where("staff_id IN (?)", subquery) 在 SQLite 下可能不绑定
		// 子查询参数，预取后传值更可靠。
		var staffIDs []int64
		db.Model(&model.Employee{}).Scopes(scopeCond(c)).Pluck("staff_id", &staffIDs)

		// 1. 区间内有过 visit 事件的不同访客：用 Pluck 取 distinct visitor_bid，
		//    再用 len() 计数——避免 GORM Table("(?) AS x").Count() 在 SQLite 下
		//    生成 SELECT COUNT(*) FROM (SELECT DISTINCT ...) AS x 时不兼容的问题。
		var visitorBids []string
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
		totalVisitors := int64(len(visitorBids))

		// 2. 区间内提交的线索（按租户收窄）。
		var totalLeads int64
		lq := db.Model(&model.Lead{}).Scopes(scopeCond(c))
		if from != "" {
			lq = lq.Where("created_at >= ?", from+" 00:00:00")
		}
		if to != "" {
			end, err := time.ParseInLocation("2006-01-02", to, time.Local)
			if err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "日期参数错误"})
				return
			}
			lq = lq.Where("created_at < ?", end.AddDate(0, 0, 1).Format("2006-01-02")+" 00:00:00")
		}
		lq.Count(&totalLeads)

		// 3. 转化访客：留资的 visitor_bid 在访客集合中的数量。
		var convertedVisitors int64
		if len(visitorBids) > 0 {
			cq := db.Model(&model.Lead{}).Scopes(scopeCond(c)).
				Where("visitor_bid IN ?", visitorBids).
				Distinct("visitor_bid")
			cq.Pluck("visitor_bid", &visitorBids) // reuse slice
			convertedVisitors = int64(len(visitorBids))
		}

		// 4. 按来源拆分：两路分别查，应用层合并。
		visitMap := map[string]int64{}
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
				visitMap[r.Source] = r.Visitors
			}
		}

		leadMap := map[string]int64{}
		var leadRows []struct {
			Source string `gorm:"column:source"`
			Leads  int64  `gorm:"column:leads"`
		}
		ls := db.Model(&model.Lead{}).Scopes(scopeCond(c))
		if from != "" {
			ls = ls.Where("created_at >= ?", from+" 00:00:00")
		}
		if to != "" {
			end, _ := time.ParseInLocation("2006-01-02", to, time.Local)
			ls = ls.Where("created_at < ?", end.AddDate(0, 0, 1).Format("2006-01-02")+" 00:00:00")
		}
		if err := ls.Select("source, COUNT(DISTINCT visitor_bid) AS " + sqlQuote(db, "leads")).
			Group("source").Scan(&leadRows).Error; err == nil {
			for _, r := range leadRows {
				leadMap[r.Source] = r.Leads
			}
		}

		sources := []string{"scan", "share_card", "search", "poster", "unknown", "other"}
		out := make([]gin.H, 0, len(sources))
		for _, s := range sources {
			v, l := visitMap[s], leadMap[s]
			rate := 0.0
			if v > 0 {
				rate = float64(l) / float64(v)
			}
			out = append(out, gin.H{"source": s, "visitors": v, "leads": l, "rate": rate})
		}

		rate := 0.0
		if totalVisitors > 0 {
			rate = float64(convertedVisitors) / float64(totalVisitors)
		}
		c.JSON(http.StatusOK, gin.H{
			"code": 0,
			"data": gin.H{
				"totalVisitors":     totalVisitors,
				"totalLeads":        totalLeads,
				"convertedVisitors": convertedVisitors,
				"conversionRate":    rate,
				"bySource":          out,
			},
		})
	}
}

func leadDetailHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		id, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var row model.Lead
		if err := db.Scopes(scopeCond(c)).First(&row, "id = ?", id).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "线索不存在"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": decorateLeads(db, []model.Lead{row})[0]})
	}
}

func leadFollowHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		id, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var req struct {
			Status       string `json:"status"`
			OwnerAdminID int64  `json:"ownerAdminId"`
			Note         string `json:"note"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		status := model.NormalizeLeadStatus(strings.TrimSpace(req.Status))
		if status == "" || utf8.RuneCountInString(req.Note) > leadMaxNote || req.OwnerAdminID < 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var row model.Lead
		if err := db.Scopes(scopeCond(c)).First(&row, "id = ?", id).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "线索不存在"})
			return
		}
		// 负责人必须是同企业管理员，否则后台能把线索「分配」给别家账号，
		// 那个账号下次登录却看不到它——静默丢单。
		if req.OwnerAdminID > 0 {
			var owner model.Admin
			if err := db.First(&owner, "id = ? AND company_id = ?", req.OwnerAdminID, row.CompanyID).Error; err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "负责人不属于本企业"})
				return
			}
		}
		noteEnc, err := pii.Encrypt(strings.TrimSpace(req.Note))
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "保存失败"})
			return
		}
		updates := map[string]any{
			"status": status, "owner_admin_id": req.OwnerAdminID,
			"note": noteEnc, "updated_at": time.Now(),
		}
		if err := db.Model(&model.Lead{}).Where("id = ?", row.ID).Updates(updates).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "保存失败"})
			return
		}
		audit.Record(db, c, audit.Entry{
			Action:     audit.ActionLeadFollow,
			TargetType: "lead",
			TargetID:   strconv.FormatInt(row.ID, 10),
			Detail:     map[string]any{"status": status, "ownerAdminId": req.OwnerAdminID, "note": "已修改"},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "已保存"})
	}
}

// employeeLeadDTO 员工端出参：只给「联系访客」必需的字段。
// 不含 ownerAdminId / ownerName / note——负责人与备注是管理动作，
// 员工看到「这条被指派给谁」没有可操作项，只是多一层困惑。
type employeeLeadDTO struct {
	ID        int64     `json:"id"`
	Name      string    `json:"name"`
	Phone     string    `json:"phone"`
	Need      string    `json:"need"`
	Company   string    `json:"company"`
	Source    string    `json:"source"`
	Status    string    `json:"status"`
	CreatedAt time.Time `json:"createdAt"`
	// 跟进记录摘要（0101）：卡片上显示最近跟进 / 下次跟进，不用再拉时间线。
	LastFollowAt *time.Time `json:"lastFollowAt"`
	NextFollowAt *time.Time `json:"nextFollowAt"`
	// 到点跟进提醒已发出的时间（0102 落库，只读）：员工也能看到「提醒已发」。
	NextFollowNotifiedAt *time.Time `json:"nextFollowNotifiedAt"`
}

// employeeLeadListHandler 员工看自己名片带来的线索。
//
// 只按 staff_id 过滤，不接 scopeCond：员工不是管理员，没有「全企业」这个视角；
// 反过来 staff_id 本身就是最严的边界——别人的线索连 count 都进不来。
func employeeLeadListHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		staffID := c.GetInt64("staffId")
		q := db.Model(&model.Lead{}).Where("staff_id = ?", staffID)
		status := strings.TrimSpace(c.Query("status"))
		if status != "" {
			if model.NormalizeLeadStatus(status) == "" {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "状态参数错误"})
				return
			}
			q = q.Where("status = ?", status)
		}
		// due=1：只看「已到点待跟进」，与管理员列表 / 到点提醒同口径；
		// 仍严格按 staff_id 隔离，别人的线索连 count 都不进来。
		due := strings.TrimSpace(c.Query("due"))
		if due != "" && due != "1" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "筛选参数错误"})
			return
		}
		if due == "1" {
			q = q.Where("next_follow_at IS NOT NULL AND next_follow_at <= ? AND status IN ?",
				time.Now(), []string{model.LeadStatusNew, model.LeadStatusFollowing})
		}
		var total int64
		if err := q.Count(&total).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		page := atoiDefault(c.Query("page"), 1)
		if page < 1 {
			page = 1
		}
		size := atoiDefault(c.Query("size"), 20)
		if size < 1 || size > 100 {
			size = 20
		}
		var rows []model.Lead
		// GORM 链式 Order 会叠加：due=1 时单独分支，按到期时间升序，最久没跟的排最前。
		var ordered *gorm.DB
		if due == "1" {
			ordered = q.Order("next_follow_at ASC").Order("id DESC")
		} else {
			ordered = q.Order("created_at DESC").Order("id DESC")
		}
		if err := ordered.Offset((page - 1) * size).Limit(size).Find(&rows).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		// summary 同样不受筛选影响：切到「已成交」时也要看得见还有几条待联系。
		summary := map[string]int64{"new": 0, "following": 0, "won": 0, "lost": 0}
		var agg []struct {
			Status string
			Count  int64
		}
		db.Model(&model.Lead{}).Where("staff_id = ?", staffID).
			Select("status, count(*) as count").Group("status").Scan(&agg)
		for _, a := range agg {
			summary[a.Status] = a.Count
		}
		out := make([]employeeLeadDTO, 0, len(rows))
		for _, r := range rows {
			out = append(out, employeeLeadDTO{
				ID: r.ID, Name: r.Name, Phone: r.Phone, Need: r.Need,
				Company: r.Company, Source: r.Source, Status: r.Status,
				CreatedAt:    r.CreatedAt,
				LastFollowAt: r.LastFollowAt, NextFollowAt: r.NextFollowAt,
				NextFollowNotifiedAt: r.NextFollowNotifiedAt,
			})
		}
		c.JSON(http.StatusOK, gin.H{
			"code": 0, "data": out, "total": total,
			"page": page, "size": size, "summary": summary,
		})
	}
}

// employeeLeadStatusHandler 员工推进自己这条线索的状态。
//
// 只写 status：note / owner_admin_id 一个字都不碰。管理端 /follow 是全字段覆盖，
// 员工端若复用它，员工点一下「已联系」就会把管理员写的跟进备注清成空串。
func employeeLeadStatusHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		staffID := c.GetInt64("staffId")
		id, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var req struct {
			Status string `json:"status"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		status := model.NormalizeLeadStatus(strings.TrimSpace(req.Status))
		if status == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		// staff_id 同时是越权检查：改不到别人的线索，改不到不存在的线索。
		res := db.Model(&model.Lead{}).
			Where("id = ? AND staff_id = ?", id, staffID).
			Updates(map[string]any{"status": status, "updated_at": time.Now()})
		if res.Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "保存失败"})
			return
		}
		if res.RowsAffected == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "线索不存在"})
			return
		}
		audit.Record(db, c, audit.Entry{
			Action:     audit.ActionLeadFollow,
			TargetType: "lead",
			TargetID:   strconv.FormatInt(id, 10),
			ActorType:  audit.ActorEmployee,
			Detail:     map[string]any{"status": status, "via": "employee"},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "已更新"})
	}
}

// employeeLeadNotifyHandler 员工开启 / 关闭「新线索提醒」。
//
// 与管理员的 adminTodoSubscribeHandler 有意不同：员工的 openid 在登录时
// 已经采集进 Employee.OpenID，不是「绑微信即获得管理员身份」那种凭据，
// 所以这里不需要 code 换 openid、不烧 jscode2session 配额。
//
// 未绑微信时拒绝开启：否则用户点了「开启」却永远收不到（没有可送达通道），
// 是典型的静默失败——他不会想到去查自己有没有绑微信。
func employeeLeadNotifyHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		staffID := c.GetInt64("staffId")
		var req struct {
			Accepted bool `json:"accepted"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var emp model.Employee
		if err := db.Select("staff_id, company_id, openid, lead_notify").
			First(&emp, "staff_id = ?", staffID).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到员工"})
			return
		}
		if req.Accepted && strings.TrimSpace(emp.OpenID) == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请先在「我的」页绑定微信，再开启提醒"})
			return
		}
		// 已经是目标值时是幂等重复点击：不写库，也不记审计，
		// 否则连点两下会在审计里留下两条无法区分的开关记录。
		// 但「续期」也走这条路径（开关本来就是开的，再上报一次 accepted=true）：
		// 顺手清掉上次「未送达」标记（0099），否则补充授权后提示还挂着。
		if emp.LeadNotify == req.Accepted {
			if err := db.Model(&model.Employee{}).
				Where("staff_id = ? AND lead_notify_failed_at IS NOT NULL", staffID).
				UpdateColumn("lead_notify_failed_at", nil).Error; err != nil {
				log.Printf("[SUBSCRIBE] 清除员工新线索提醒未送达标记失败 staff=%d err=%v", staffID, err)
			}
			c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "已保存"})
			return
		}
		// Updates 用 map 而非结构体：结构体会把 false 当零值忽略，关不掉提醒。
		// lead_notify_failed_at 一并清空：刚重新授权或关闭提醒，未送达提示都该消失。
		if err := db.Model(&model.Employee{}).Where("staff_id = ?", staffID).
			Updates(map[string]any{"lead_notify": req.Accepted, "lead_notify_failed_at": nil}).Error; err != nil {
			dbWriteFailed(c, "employee.lead_notify", "保存失败", err)
			return
		}
		audit.Record(db, c, audit.Entry{
			Action:     audit.ActionEmployeeLeadNotify,
			TargetType: "employee",
			TargetID:   strconv.FormatInt(staffID, 10),
			ActorType:  audit.ActorEmployee,
			Detail:     map[string]any{"enabled": req.Accepted},
		})
		if req.Accepted {
			c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "提醒已开启，有新的访客线索时会通知你"})
		} else {
			c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "已关闭提醒"})
		}
	}
}

// CheckLeadSLA 扫描超时未联系的线索，给已开启待办提醒的管理员发一条通知。
//
// 口径：线索 status=new 且 created_at 早于 now - lead_sla_days 天，且 sla_notified_at IS NULL。
// 每个企业汇总成一条通知（不逐条线索发——否则 10 条超时线索刷 10 条通知，
// 一次性订阅配额瞬间耗光）。发完把该企业所有超时线索的 sla_notified_at 统一标记。
// SLA 天数为 0 时整个功能关闭。
func CheckLeadSLA(db *gorm.DB, cfg config.Config, now time.Time) {
	slaDays := setting.GetInt("lead_sla_days", 3)
	if slaDays <= 0 {
		return
	}
	threshold := now.AddDate(0, 0, -slaDays)
	type staleCount struct {
		CompanyID int64 `gorm:"column:company_id"`
		Count     int64 `gorm:"column:count"`
	}
	var rows []staleCount
	if err := db.Model(&model.Lead{}).
		Where("status = ? AND sla_notified_at IS NULL AND created_at < ?",
			model.LeadStatusNew, threshold).
		Select("company_id, COUNT(*) as count").
		Group("company_id").Find(&rows).Error; err != nil || len(rows) == 0 {
		return
	}
	for _, r := range rows {
		dispatchAdminTodo(db, cfg, adminTodoNotice{
			CompanyID: r.CompanyID,
			Subject:   "线索超时未联系",
			Summary:   fmt.Sprintf("%d 条线索待联系已超过 %d 天", r.Count, slaDays),
			Remark:    "点开工作台查看并处理",
			Page:      "pages/admin/home/home",
		})
		// 企业微信群机器人（第一百六十六轮）：与管理员订阅待办并列的群通道，
		// 不占一次性订阅配额；只报条数，不带访客 PII。
		dispatchWecomReminder(db, wecomReminderNotice{
			CompanyID: r.CompanyID,
			Title:     "线索超时未联系",
			Summary:   fmt.Sprintf("%d 条线索待联系已超过 %d 天", r.Count, slaDays),
			Hint:      "登录后台或小程序「访客线索」尽快联系",
		})
		// 标记该企业所有超时线索已通知，避免每日扫描重复发。
		if err := db.Model(&model.Lead{}).
			Where("company_id = ? AND status = ? AND sla_notified_at IS NULL AND created_at < ?",
				r.CompanyID, model.LeadStatusNew, threshold).
			Update("sla_notified_at", now).Error; err != nil {
			log.Printf("[LEAD][SLA] 标记 sla_notified_at 失败（company=%d）：%v", r.CompanyID, err)
		}
	}
}

// DefaultLeadSLARemindInterval SLA 超时提醒的默认扫描间隔（24 小时）。
// 超时阈值以「天」计，扫得更勤不会更早发现，只会增加空转查询。
const DefaultLeadSLARemindInterval = 24 * time.Hour

// StartLeadSLAReminder 启动后台定期 SLA 扫描，返回停止函数。
//
// 此前 CheckLeadSLA 只在启动时跑一次：服务长期不重启时，超时线索要等到下次
// 重启才会补发提醒。与 StartLeadFollowReminder 同构（stop 返回即协程退出），
// 启动先扫一次补停机期间跨过的阈值，之后每 LEAD_SLA_REMIND_MINUTES 扫一次。
func StartLeadSLAReminder(db *gorm.DB, cfg config.Config, interval time.Duration) (stop func()) {
	if interval <= 0 {
		interval = DefaultLeadSLARemindInterval
	}
	ticker := time.NewTicker(interval)
	done := make(chan struct{})
	stopped := make(chan struct{})
	var once sync.Once
	safego.Run("lead.sla.remind", func() {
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
				CheckLeadSLA(db, cfg, time.Now())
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
