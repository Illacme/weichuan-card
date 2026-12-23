package handler

import (
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"weichuan/internal/audit"
	"weichuan/internal/auth"
	"weichuan/internal/config"
	"weichuan/internal/license"
	"weichuan/internal/middleware"
	"weichuan/internal/model"
	"weichuan/internal/pii"
	"weichuan/internal/setting"
	"weichuan/internal/storage"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// 企业自助注册（仅平台级小程序）。
//
// 产品链路：访客在平台小程序「我的」页看到注册入口（由 mp_register_enabled 控制），
// 提交企业名称 + 自设管理员账号密码 + 联系人信息。后台按 mp_register_auto_approve
// 决定：开 → 当场开通（建企业 + 管理员 + 试用授权）；关 → 进平台超管审核队列。
//
// 与 OpenApply（员工加入已有企业）严格分开：这里建的是全新租户，没有归属企业，
// 所以提交端点**不按 companyId 归属**——那正是平台级小程序粘滞的租户，不该被
// 当成「申请加入哪家」。注册成功后这家企业是独立的，与访客原先看的那家无关。
//
// 权限口径：提交 / 查询开关是公开无鉴权端点（访客未登录）；审核三条写接口挂平台超管。

// companyRegisterLimitFn 公开注册端点的每分钟 / 每 IP 阈值。
// 无鉴权写库端点，必须限流：一次提交会查重、内容安全检测、可能直接建企业——
// 不限流时脚本能灌满审核队列，甚至借自动开通批量造企业。
const defaultCompanyRegisterRateLimit = 5

var companyRegisterLimitFn = func() int {
	return setting.GetInt("company_register_rate_limit_per_min", defaultCompanyRegisterRateLimit)
}

// companyRegisterLimiter 桶键带 company-register: 前缀：与 login:/apply-open: 等
// 共用 rate_limit_hits 表，裸 IP 会互相挤占配额（NAT 出口下完全可达）。
func companyRegisterLimiter(db *gorm.DB) *middleware.RateLimiter {
	return middleware.NewRateLimiter(func() int { return companyRegisterLimitFn() }, defaultCompanyRegisterRateLimit, time.Minute).
		WithKey(func(c *gin.Context) string { return "company-register:" + c.ClientIP() }).
		WithMessage("提交过于频繁，请稍后再试").
		WithCounter(dbRateCounter{db: db})
}

// companyRegisterProgressLimiter 进度查询单独限流：凭证签名过、猜不出来，
// 但脚本仍能拿伪造 token 反复打库。桶键独立，避免与提交 / 开通申请查询互相挤额度。
func companyRegisterProgressLimiter(db *gorm.DB) *middleware.RateLimiter {
	return middleware.NewRateLimiter(func() int { return companyRegisterLimitFn() }, defaultCompanyRegisterRateLimit, time.Minute).
		WithKey(func(c *gin.Context) string { return "company-register-progress:" + c.ClientIP() }).
		WithMessage("查询过于频繁，请稍后再试").
		WithCounter(dbRateCounter{db: db})
}

// companyRegisterProgressText 只把状态翻成给申请人看的文案；驳回理由单独返回。
// 通过后用户是用自己注册时设的账号密码登录后台，不是微信一键登录，也不是
// 初始密码——文案不能照抄开通申请那套，否则用户会按图索骥找不到入口。
func companyRegisterProgressText(status string) string {
	switch status {
	case "approved":
		return "已开通，请用注册时设置的管理员账号密码登录后台"
	case "rejected":
		return "未通过，请查看驳回理由"
	default:
		return "审核中，请稍后再查"
	}
}

// RegisterCompanyRegister 注册企业自助注册的公开端点与平台审核端点。
// 需在 RegisterCompanies 之后注册（审核通过会复用建企业的种子逻辑，但走独立函数）。
func RegisterCompanyRegister(r *gin.Engine, db *gorm.DB, cfg config.Config, res storage.Resolver, refresher storage.CDNRefresher) {
	plat := middleware.PlatformAdminMiddleware(db)

	// ===== 公开：端上入口开关（no-store）=====
	// 单独轻量端点而非塞进有 cdnCache 的公开接口：运营在后台改了开关，
	// 端上每次 onShow 都要读到真实值，不能被 CDN/EdgeOne 缓存住。
	// 只回两个布尔，不回任何租户 / PII 数据，匿名可读。
	r.GET("/api/company-register/config", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, gin.H{
			"code":        0,
			"enabled":     setting.GetBool("mp_register_enabled", false),
			"autoApprove": setting.GetBool("mp_register_auto_approve", false),
		})
	})

	// ===== 公开：访客提交注册申请 =====
	r.POST("/api/company-register/apply", companyRegisterLimiter(db).Handler(), func(c *gin.Context) {
		var req struct {
			CompanyName   string `json:"companyName"`
			ShortName     string `json:"shortName"`
			ContactName   string `json:"contactName"`
			Phone         string `json:"phone"`
			AdminUsername string `json:"adminUsername"`
			AdminPassword string `json:"adminPassword"`
			OpenID        string `json:"openid"`
			Agreed        bool   `json:"agreed"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		req.CompanyName = strings.TrimSpace(req.CompanyName)
		req.ContactName = strings.TrimSpace(req.ContactName)
		req.AdminUsername = strings.TrimSpace(req.AdminUsername)
		req.Phone = strings.TrimSpace(req.Phone)
		// 必填校验：企业名 / 联系人 / 手机 / 管理员账号密码。
		// 手机是查重与联系凭据，空串会让盲索引撞上空值行。
		if req.CompanyName == "" || req.ContactName == "" || req.Phone == "" || req.AdminUsername == "" || req.AdminPassword == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请填完整企业名称、联系人、手机号与管理员账号密码"})
			return
		}
		// 表单级明示同意（PIPL 告知—同意）：后端只能看到「勾了没有」，
		// 看不到用户是否真读过政策；端上已强制勾选，这里防绕过直调接口。
		if !req.Agreed {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请先阅读并同意隐私政策"})
			return
		}
		// 入口总闸：关闭时拒绝提交（端上藏了入口，但接口是公开的，必须服务端兜底）。
		if !setting.GetBool("mp_register_enabled", false) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业自助注册暂未开放"})
			return
		}
		// 管理员账号格式：后台登录用全局唯一 username，只收字母数字下划线连字符，
		// 防空格 / 中文带来的登录歧义与后续白标码冲突。
		if !validAdminUsername(req.AdminUsername) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "管理员账号仅限字母、数字、下划线和连字符"})
			return
		}
		// 密码哈希：不能吞错。>72 字节 bcrypt 会报错，拿到空哈希就是建出一个
		// 永远登不上的管理员——必须当场拒绝，不能让申请进队列。
		hash, hashErr := auth.HashPassword(req.AdminPassword)
		if hashErr != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "管理员密码过长（最多 72 字节），请缩短"})
			return
		}
		// 三重查重：企业名 / 管理员账号 / 手机号。都在写库之前，避免脏申请落库。
		//
		// 企业名与管理员账号都要查**两张表**：已开通的在 company / admins，
		// 还躺在 pending 队列里的在 company_register_applies。只查前者的话，
		// 人工审核模式下同名 / 同账号申请能反复提交、灌满审核队列——这正是
		// 反向验证抓到的半接线。手机号只查申请表即可（它本来就存在那张表里）。
		var cnt int64
		if err := db.Model(&model.Company{}).Where("name = ?", req.CompanyName).Count(&cnt).Error; err != nil {
			dbWriteFailed(c, "企业注册（查企业名）", "提交失败，请稍后重试", err)
			return
		}
		if cnt == 0 {
			if err := db.Model(&model.CompanyRegisterApply{}).Where("company_name = ?", req.CompanyName).Count(&cnt).Error; err != nil {
				dbWriteFailed(c, "企业注册（查同名申请）", "提交失败，请稍后重试", err)
				return
			}
		}
		if cnt > 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "该企业名已被使用或已提交申请，请换一个"})
			return
		}
		if err := db.Model(&model.Admin{}).Where("username = ?", req.AdminUsername).Count(&cnt).Error; err != nil {
			dbWriteFailed(c, "企业注册（查管理员账号）", "提交失败，请稍后重试", err)
			return
		}
		if cnt == 0 {
			if err := db.Model(&model.CompanyRegisterApply{}).Where("admin_username = ?", req.AdminUsername).Count(&cnt).Error; err != nil {
				dbWriteFailed(c, "企业注册（查同账号申请）", "提交失败，请稍后重试", err)
				return
			}
		}
		if cnt > 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "该管理员账号已被使用或已提交申请，请换一个"})
			return
		}
		phoneBidx := pii.BlindIndex(req.Phone)
		if err := db.Model(&model.CompanyRegisterApply{}).Where("phone_bidx = ?", phoneBidx).Count(&cnt).Error; err != nil {
			dbWriteFailed(c, "企业注册（查手机）", "提交失败，请稍后重试", err)
			return
		} else if cnt > 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "该手机号已提交过注册申请，请勿重复提交"})
			return
		}
		// 内容安全：企业名称 / 简称 / 联系人姓名都是访客自填 UGC。
		// 无 openid 时机器检测跳过是真实现象，人工审核兜底；自动开通模式下没有
		// 人工兜底，所以对自动开通单独加一道：无 openid 也能检测的凭据走平台默认。
		if d := contentSecText(db, cfg, 0, req.OpenID, req.CompanyName, req.ShortName, req.ContactName); !d.Allowed {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": d.Reason})
			return
		}

		app := model.CompanyRegisterApply{
			CompanyName:   req.CompanyName,
			ShortName:     strings.TrimSpace(req.ShortName),
			ContactName:   req.ContactName,
			Phone:         req.Phone,
			AdminUsername: req.AdminUsername,
			PasswordHash:  hash,
			OpenID:        req.OpenID,
			Status:        "pending",
		}
		autoApprove := setting.GetBool("mp_register_auto_approve", false)
		if autoApprove {
			// 自动开通：建企业与更新申请状态放同一事务，任一步失败整体回滚，
			// 不留「企业建了但申请还 pending」这种会重复开通的半状态。
			companyID, err := provisionRegisteredCompany(db, res, refresher, app)
			if err != nil {
				log.Printf("[COMPANY-REGISTER][ERROR] 自动开通失败（已回滚）：%v", err)
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "开通失败，请稍后重试"})
				return
			}
			app.CompanyID = companyID
			app.Status = "approved"
			if err := db.Create(&app).Error; err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "开通失败，请稍后重试"})
				return
			}
			// 审核结果通知：自动开通也发一条，告诉申请人可以登录定制了。
			// CompanyID 必须传 0（平台模板）：申请人是平台版小程序的访客，openid 属于
			// 平台小程序；若传新建企业 id，企业一旦配了自有凭据就会走企业模板/企业
			// AppID 下发，openid 跨小程序对不上，通知静默失败。
			dispatch(notifyAudit(db, cfg, auditNotice{
				CompanyID: 0, OpenID: req.OpenID,
				Subject: "企业名片开通", Approved: true,
				Remark: "已开通，请登录后台定制",
				Page:   "pages/apply/result/result?kind=company-register",
			}))
			// 平台超管也要知道「有企业自动开通了」，方便及时联系跟进配置。
			notifyPlatformNewRegister(db, cfg, app, true)
			audit.Record(db, c, audit.Entry{
				Action: audit.ActionCompanyRegisterApprove, TargetType: "company_register",
				TargetID: strconv.FormatInt(app.ID, 10),
				Detail:   map[string]any{"companyName": req.CompanyName, "auto": true},
			})
			c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "已开通，请登录后台定制名片", "companyId": companyID, "autoApproved": true})
			return
		}
		// 人工审核：落 pending 申请，进平台超管队列。
		if err := db.Create(&app).Error; err != nil {
			dbWriteFailed(c, "企业注册（落申请）", "提交失败，请稍后重试", err)
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionCompanyRegisterSubmit, TargetType: "company_register",
			TargetID: strconv.FormatInt(app.ID, 10),
			Detail:   map[string]any{"companyName": req.CompanyName},
		})
		// 进度查询凭证：审核结果是一次性订阅，用户可能没同意 / 没额度 / 关了通知。
		// 凭证让他能在成功页主动回查；签发失败不阻断已经写库成功的申请。
		// 自动开通分支不需要（当场就知道结果），只有人工审核才回。
		queryToken, err := auth.IssueCompanyRegisterProgressToken(app.ID)
		if err != nil {
			log.Printf("[COMPANY-REGISTER][WARN] 进度查询凭证签发失败 applyId=%d err=%v", app.ID, err)
			queryToken = ""
		}
		// 平台超管待办：注册申请无归属企业，走平台超管收件人（company_id=0、
		// 显式开启待办提醒且绑了微信），由 notifyPlatformAdminTodo 单独解析。
		// 规则同其他待办：发不出去只记日志，绝不阻断已写库成功的申请。
		// 摘要用企业名是刻意的：这是**公开表单里填的企业名**，不含联系人/手机等 PII，
		// 超管在锁屏上就能分辨是哪家，不必点进去猜。
		notifyPlatformNewRegister(db, cfg, app, false)
		c.JSON(http.StatusOK, gin.H{
			"code": 0, "msg": "已提交，等待审核", "autoApproved": false, "queryToken": queryToken,
		})
	})

	// ===== 公开：凭签名凭证查询注册进度 =====
	// 与 /api/apply/progress（员工加入已有企业）严格分开：两条链路的申请在不同表，
	// 自增 id 各自从 1 开始，凭证 kind 不同——拿开通申请的凭证查不到这里，反之亦然。
	// 没有登录态，所以只回状态和驳回理由；联系人 / 手机 / openid / 管理员账号 /
	// 密码哈希都不可能出现（密码当场 hash 落库，任何出参都不回明文）。
	r.GET("/api/company-register/progress", companyRegisterProgressLimiter(db).Handler(), func(c *gin.Context) {
		token := strings.TrimSpace(c.Query("token"))
		if token == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "缺少查询凭证"})
			return
		}
		applyID, err := auth.ParseCompanyRegisterProgressToken(token)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询凭证无效或已过期"})
			return
		}
		var app model.CompanyRegisterApply
		if err := db.First(&app, "id = ?", applyID).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到申请记录"})
			return
		}
		reason := ""
		if app.Status == "rejected" {
			reason = app.RejectReason
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
			"status":       app.Status,
			"statusText":   companyRegisterProgressText(app.Status),
			"rejectReason": reason,
		}})
	})

	// ===== 平台超管：审核列表 =====
	r.GET("/api/admin/company-registers", plat, func(c *gin.Context) {
		page, size := pageParams(c)
		status := strings.TrimSpace(c.Query("status"))
		keyword := strings.TrimSpace(c.Query("keyword"))
		q := db.Model(&model.CompanyRegisterApply{})
		if status == "pending" || status == "approved" || status == "rejected" {
			q = q.Where("status = ?", status)
		}
		// keyword 只搜明文列（企业名 / 管理员账号）：联系人姓名与手机是 PII 密文，
		// SQL LIKE 打不到明文，要搜得走盲索引精确匹配，而运营的模糊搜索意图用不到。
		if keyword != "" {
			like := "%" + keyword + "%"
			q = q.Where("company_name LIKE ? OR admin_username LIKE ?", like, like)
		}
		var total int64
		if err := q.Count(&total).Error; err != nil {
			dbWriteFailed(c, "注册申请列表（计数）", "加载失败", err)
			return
		}
		var rows []model.CompanyRegisterApply
		if err := q.Order("id DESC").Offset((page - 1) * size).Limit(size).Find(&rows).Error; err != nil {
			dbWriteFailed(c, "注册申请列表", "加载失败", err)
			return
		}
		pagedOK(c, rows, total, page, size)
	})

	// ===== 平台超管：通过 =====
	// 通过 = 建企业 + 管理员 + 试用授权 + 申请标记 approved，全部同一事务。
	r.POST("/api/admin/company-registers/:id/approve", plat, func(c *gin.Context) {
		if writeLocked(c) {
			return
		}
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var app model.CompanyRegisterApply
		if err := db.First(&app, "id = ?", id).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "申请不存在"})
			return
		}
		if app.Status != "pending" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "该申请已处理，不能重复通过"})
			return
		}
		// 通过前再查一次重：申请可能躺了很久，期间运营已手动建了同名企业 / 同账号。
		var cnt int64
		db.Model(&model.Company{}).Where("name = ?", app.CompanyName).Count(&cnt)
		if cnt > 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业名已被占用，请驳回后联系申请人改名重提"})
			return
		}
		db.Model(&model.Admin{}).Where("username = ?", app.AdminUsername).Count(&cnt)
		if cnt > 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "管理员账号已被占用，请驳回后联系申请人改名重提"})
			return
		}
		companyID, err := provisionRegisteredCompany(db, res, refresher, app)
		if err != nil {
			log.Printf("[COMPANY-REGISTER][ERROR] 审核通过开通失败（已回滚）：%v", err)
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "开通失败，请重试"})
			return
		}
		if err := db.Model(&model.CompanyRegisterApply{}).Where("id = ?", id).
			Updates(map[string]any{"status": "approved", "company_id": companyID}).Error; err != nil {
			dbWriteFailed(c, "注册申请（标记通过）", "开通失败，请重试", err)
			return
		}
		dispatch(notifyAudit(db, cfg, auditNotice{
			CompanyID: 0, OpenID: app.OpenID,
			Subject: "企业名片开通", Approved: true,
			Remark: "已通过，请登录后台定制",
			Page:   "pages/apply/result/result?kind=company-register",
		}))
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionCompanyRegisterApprove, TargetType: "company_register",
			TargetID: strconv.FormatInt(id, 10),
			Detail:   map[string]any{"companyName": app.CompanyName, "companyId": companyID},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "已通过并开通", "companyId": companyID})
	})

	// ===== 平台超管：驳回 =====
	r.POST("/api/admin/company-registers/:id/reject", plat, func(c *gin.Context) {
		if writeLocked(c) {
			return
		}
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var req struct {
			Reason string `json:"reason"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var app model.CompanyRegisterApply
		if err := db.First(&app, "id = ?", id).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "申请不存在"})
			return
		}
		if app.Status != "pending" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "该申请已处理，不能重复驳回"})
			return
		}
		reason := strings.TrimSpace(req.Reason)
		if err := db.Model(&model.CompanyRegisterApply{}).Where("id = ?", id).
			Updates(map[string]any{"status": "rejected", "reject_reason": reason}).Error; err != nil {
			dbWriteFailed(c, "注册申请（驳回）", "操作失败", err)
			return
		}
		dispatch(notifyAudit(db, cfg, auditNotice{
			CompanyID: 0, OpenID: app.OpenID,
			Subject: "企业名片注册", Approved: false,
			Remark: rejectRemark(reason),
			Page:   "pages/apply/result/result?kind=company-register",
		}))
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionCompanyRegisterReject, TargetType: "company_register",
			TargetID: strconv.FormatInt(id, 10),
			Detail:   map[string]any{"companyName": app.CompanyName, "reason": reason},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "已驳回"})
	})
}

// notifyPlatformNewRegister 把一条企业自助注册申请推给平台超管（平台待办模板）。
//
// 两个时机：人工审核模式落 pending 后（告诉超管「有新企业待审核」）；
// 自动开通后（告诉超管「有新企业已开通」，便于及时联系跟进配置）。
// 收件人是 company_id=0 且显式开过待办提醒的平台超管，见 notifyPlatformAdminTodo。
// 跳转页是平台超管专属的注册审核页（小程序端）；PC 后台对应「企业注册审核」页。
func notifyPlatformNewRegister(db *gorm.DB, cfg config.Config, app model.CompanyRegisterApply, auto bool) {
	subject, summary, remark := "企业注册待审核", app.CompanyName, "点击查看并处理"
	if auto {
		subject, summary, remark = "企业已自助开通", app.CompanyName, "点击查看并跟进配置"
	}
	dispatchPlatformAdminTodo(db, cfg, adminTodoNotice{
		Subject: subject,
		Summary: summary,
		Remark:  remark,
		Page:    "pages/admin/company-register/company-register",
	})
}

// validAdminUsername 管理员账号字符集：字母 / 数字 / 下划线 / 连字符，长度 3~32。
// 与后台登录校验保持同一口径，避免「注册时能建、登录时过不了」。
func validAdminUsername(s string) bool {
	if len(s) < 3 || len(s) > 32 {
		return false
	}
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') ||
			(r >= '0' && r <= '9') || r == '_' || r == '-' {
			continue
		}
		return false
	}
	return true
}

// provisionRegisteredCompany 把一条注册申请落成真实企业。
//
//	reuse 后台「开通企业」的种子三件套（公司信息 / 简介 / 首页布局）+ 业绩分类骨架
//	+ 试用授权，行为与 companies.go 的 POST /api/admin/companies 一致，但：
//	 - 不套行业包（自助注册是通用空白版，运营后续在后台自行选包）；
//	 - 管理员账号密码来自申请人自设，密码哈希已在申请里，无需再次 hash；
//	 - mp_mode 固定 platform——自助注册建的是平台统一版租户。
//
// 整段在**同一事务**里：企业建成却少了试用授权 / 管理员，会留下一个「不受约束」
// 或「没人能登录」的租户，宁可整体回滚让运营重试。
func provisionRegisteredCompany(db *gorm.DB, res storage.Resolver, refresher storage.CDNRefresher, app model.CompanyRegisterApply) (int64, error) {
	shortName := strings.TrimSpace(app.ShortName)
	if shortName == "" {
		shortName = app.CompanyName
	}
	comp := model.Company{
		Name: app.CompanyName, ShortName: shortName,
		Status: "enabled", MPMode: MPModePlatform, CreatedAt: time.Now(),
	}
	var companyID int64
	err := db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&comp).Error; err != nil {
			return err
		}
		companyID = comp.ID
		if err := tx.Create(&model.CompanyInfo{CompanyID: comp.ID, FullName: app.CompanyName, ShortName: shortName}).Error; err != nil {
			return err
		}
		if err := tx.Create(&model.CompanyProfile{CompanyID: comp.ID}).Error; err != nil {
			return err
		}
		layout := defaultHomeLayout(comp.ID)
		if err := tx.Create(&layout).Error; err != nil {
			return err
		}
		// 业绩分类骨架失败不阻断开通：自助注册拿到的是可改可删的空白骨架，
		// 缺了页面仍有兜底，不值得为它回滚整家企业。但要接出错误留日志。
		if catErr := seedCategoryTemplate(tx, res, refresher, comp.ID); catErr != nil {
			log.Printf("[COMPANY-REGISTER][WARN] 企业 %d 业绩分类骨架写入失败（已跳过）：%v", comp.ID, catErr)
		}
		// 管理员账号：直接用申请里已 hash 的密码，不二次 hash（bcrypt 不可叠加）。
		if err := tx.Create(&model.Admin{CompanyID: comp.ID, Username: app.AdminUsername, PasswordHash: app.PasswordHash}).Error; err != nil {
			return err
		}
		return license.CreateTrialLicense(tx, comp.ID)
	})
	if err != nil {
		return 0, err
	}
	return companyID, nil
}
