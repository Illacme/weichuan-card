package handler

import (
	"bytes"
	"crypto/rand"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net/http"
	"net/url"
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

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// applyOpenLimitFn 公开开通申请端点的每分钟 / 每 IP 阈值。
//
// 抽成包级变量是为了测试能把阈值压到 2，真跑出 429 分支（同 uploadLimitFn 的
// 间接层手法）；限流器构造时存的是**函数值**，所以下面必须传读变量的闭包，
// 传当前值会让测试里替换变量失效。
// defaultApplyOpenRateLimit 缺省阈值：既是 setting 没登记时的取值，也是界面把
// 阈值填成 0 / 负数时 NewRateLimiter 的兜底——两处同源，防止「界面填 0 就关掉防护」。
// 上限不能放宽到几十次以上：这是无鉴权写库端点，额度越宽越接近没限。
const defaultApplyOpenRateLimit = 10

var applyOpenLimitFn = func() int {
	return setting.GetInt("apply_open_rate_limit_per_min", defaultApplyOpenRateLimit)
}

// applyOpenLimiter 公开开通申请的限流器：按客户端 IP 分桶 + 数据库共享计数。
//
// 为什么必须限流：这是**无鉴权的写库端点**。一次提交会查手机号是否重复、
// 调微信内容安全文本检测、再写一条待审申请；不限流时一个脚本就能灌满后台
// 待审列表、把内容安全接口配额打爆。同链路的匿名头像上传已有 uploadLimiter，
// 但那只挡文件上传，挡不住「提交申请」本身——两条是独立的公开入口。
//
// 桶键带 apply-open: 前缀：与 login:/refresh:/upload:/track: 共用同一张
// rate_limit_hits 表，裸 IP 当键会挤进同一行计数，用申请额度把同 IP 的登录
// 打成 429（办公网 NAT 共享出口 IP 时完全可达）。
//
// 不按 companyId 分桶：脚本正是靠换企业 ID 放大调用量，按业务 ID 分桶等于没限。
func applyOpenLimiter(db *gorm.DB) *middleware.RateLimiter {
	return middleware.NewRateLimiter(func() int { return applyOpenLimitFn() }, defaultApplyOpenRateLimit, time.Minute).
		WithKey(func(c *gin.Context) string { return "apply-open:" + c.ClientIP() }).
		WithMessage("提交过于频繁，请稍后再试").
		WithCounter(dbRateCounter{db: db})
}

// applyProgressLimiter 进度查询也限流：凭证是签名过的、猜不出来，但脚本仍可
// 拿伪造 token 无限打库。桶键与提交分开，避免 NAT 出口下两件事互相挤额度。
func applyProgressLimiter(db *gorm.DB) *middleware.RateLimiter {
	return middleware.NewRateLimiter(func() int { return applyOpenLimitFn() }, defaultApplyOpenRateLimit, time.Minute).
		WithKey(func(c *gin.Context) string { return "apply-progress:" + c.ClientIP() }).
		WithMessage("查询过于频繁，请稍后再试").
		WithCounter(dbRateCounter{db: db})
}

// applyProgressText 只把状态翻成给申请人看的文案；驳回理由单独返回。
// 绝不在这里拼姓名/手机/openid/初始密码——凭证持有者只该知道自己的单到哪一步了。
func applyProgressText(status string) string {
	switch status {
	case "approved":
		return "已通过，请打开小程序用微信一键登录"
	case "rejected":
		return "未通过，请查看驳回理由"
	default:
		return "审核中，请稍后再查"
	}
}

// RegisterApply 注册写操作：开通申请 / 修改审核 / 员工管理 / 统计。
// 多租户：所有 /api/admin 端点按 tenantScope 收窄（企业管理员只见本企业）；
// 公开申请端点按请求体 companyId 归属租户（缺省 1 号租户朗汇）。
func RegisterApply(r *gin.Engine, db *gorm.DB, cfg config.Config) {
	// 员工自助提交开通申请（公开、无鉴权）。
	// 限流中间件挂在**最前面**：查手机号、内容安全检测、写库三步都在它之后，
	// 被挡掉的请求一次库都不查，否则「限了但没挡住成本」等于白限。
	r.POST("/api/apply/open", applyOpenLimiter(db).Handler(), func(c *gin.Context) {
		var req model.OpenApply
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		// 租户归属：客户端可传 companyId（第二期按企业分发用）；缺省落朗汇。
		// 以服务端白名单为准——只接受已存在且启用的租户，防越权申请到别家。
		if req.CompanyID <= 0 {
			req.CompanyID = defaultCompanyID()
		}
		if !companyEnabled(db, req.CompanyID) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "申请目标企业不存在或已停用"})
			return
		}
		// 姓名 + 手机为必填：手机是登录账号，空串会让盲索引撞上空值行、
		// 且无法作为账号发放初始密码。
		if req.Name == "" || req.Phone == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "姓名与手机为必填"})
			return
		}
		// 同一企业手机号唯一（见 phoneInUse 注释）：同一号反复提交开通申请、
		// 每次都回「已提交」是需求明确禁止的不合理行为。
		if taken, err := phoneInUse(db, req.CompanyID, req.Phone, 0); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "提交失败"})
			return
		} else if taken {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "该手机号已申请过，请勿重复提交"})
			return
		}
		// 内容安全：申请里的姓名 / 昵称 / 职位 / 邮箱都是访客自己填的 UGC。
		//
		// 注意 openid 是客户端提交的，省略它就能跳过检测——所以机器检测在这条
		// 链路上是**增强**而不是硬闸，真正兜底的是后台人工审核（pending → 审核）。
		// 不改成「无 openid 就拒」是因为 v2 接口的 openid 必填，那样等于把匿名
		// 申请整条路封死。
		if d := contentSecText(db, cfg, req.CompanyID, req.OpenID,
			req.Name, req.Nickname, req.Title, req.Email); !d.Allowed {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": d.Reason})
			return
		}
		req.Status = "pending"
		// 写入侧归一（第五十九轮）。companyID 用上面校验过的 req.CompanyID，
		// 不信客户端的第二个来源；访客头像走匿名上传端点，若那次没带 companyId
		// 文件会落在 p/ 下，归一函数允许平台键出现在租户字段里（见 checkedScope）。
		if v, err := normalizeResourceRef(cfg, req.CompanyID, "open-apply.avatar", req.Avatar); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "头像地址不合法，请重新上传"})
			return
		} else {
			req.Avatar = v
		}
		if err := db.Create(&req).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "提交失败"})
			return
		}
		// 管理员待办提醒：只发给显式开过提醒的管理员。摘要不写申请人姓名/手机号，
		// 订阅卡片可能直接显示在锁屏上，待办只需要知道「有一件事要做」。
		dispatchAdminTodo(db, cfg, adminTodoNotice{
			CompanyID: req.CompanyID,
			Subject:   "开通申请待审核",
			Summary:   "1 条新申请待处理",
			Remark:    "点开卡片直达开通队列",
			Page:      "pages/admin/apply/apply?tab=open",
		})
		// 进度查询凭证：审核结果是一次性订阅，用户可能没同意 / 没额度 / 关了通知。
		// 凭证让他在成功页主动回查；签发失败不阻断已经写库成功的申请。
		queryToken, err := auth.IssueApplyProgressToken(req.ID, req.CompanyID)
		if err != nil {
			log.Printf("[APPLY][WARN] 进度查询凭证签发失败 applyId=%d err=%v", req.ID, err)
			queryToken = ""
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "已提交，等待审核", "queryToken": queryToken})
	})

	// 公开：凭提交时下发的签名凭证查询进度。没有登录态，所以只回状态和驳回理由；
	// 姓名/手机/openid 是 PII，初始密码根本不落库（审批时才生成并哈希），都不可能出现。
	r.GET("/api/apply/progress", applyProgressLimiter(db).Handler(), func(c *gin.Context) {
		token := strings.TrimSpace(c.Query("token"))
		if token == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "缺少查询凭证"})
			return
		}
		applyID, companyID, err := auth.ParseApplyProgressToken(token)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询凭证无效或已过期"})
			return
		}
		var a model.OpenApply
		if err := db.Where("id = ? AND company_id = ?", applyID, companyID).First(&a).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到申请记录"})
			return
		}
		reason := ""
		if a.Status == "rejected" {
			reason = a.RejectReason
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
			"status":       a.Status,
			"statusText":   applyProgressText(a.Status),
			"rejectReason": reason,
		}})
	})

	// 员工本人名片信息（需登录）。
	// 响应根级附带 pendingModify：是否有待审的名片修改申请——编辑名片页据此
	// 展示「审核中」标签（需求 B9：审核期对外仍显示旧信息，仅 approve 时写回）。
	// 放根级而非塞进 data，是不动既有 data=Employee 契约（小程序 edit/me 两页在用）。
	r.GET("/api/employee/me", middleware.AuthMiddleware(db, "employee"), func(c *gin.Context) {
		staffID := c.GetInt64("staffId")
		var e model.Employee
		if err := db.First(&e, "staff_id = ?", staffID).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		var pending int64
		db.Model(&model.CardModifyApply{}).Where("staff_id = ? AND status = ?", staffID, "pending").Count(&pending)
		// 企业名称（非敏感，供小程序「个人信息」页展示「所属企业」）：
		// 与 pendingModify 同理挂在根级，不塞进 data——不动既有 data=Employee 契约。
		// 查库失败只是名称留空，不阻断名片读取（员工自己仍能看资料）。
		companyName, companyShortName := "", ""
		if e.CompanyID > 0 {
			var comp model.Company
			if db.First(&comp, "id = ?", e.CompanyID).Error == nil {
				companyName = comp.Name
				companyShortName = comp.ShortName
			}
		}
		// 0096：企业是否开放员工自选名片样式（「我的」页据此显示「名片样式」入口）。
		// 与 /api/employee/style-options 同一口径；查不到配置行即未开放。
		staffStyleEnabled, staffCardBgEnabled := false, false
		if e.CompanyID > 0 {
			var hl model.HomeLayout
			if res := db.Select("staff_style_enabled", "staff_card_bg_enabled").Limit(1).
				Find(&hl, "company_id = ?", e.CompanyID); res.Error == nil && res.RowsAffected > 0 {
				staffStyleEnabled, staffCardBgEnabled = hl.StaffStyleEnabled, hl.StaffCardBgEnabled
			}
		}
		// 出参解析：头像是资源引用，库里是裸键（t/<cid>/x）时必须补回 /uploads/ 前缀。
		// 少了这一步，小程序 assetUrl 会把裸键当相对路径拼成 /t/5/x.jpg（少一层 uploads），
		// 头像静默裂图——请求 200、无报错。e 是本次查询的局部变量，解析不影响 DB。
		// 这是**端上消费点**（小程序「我的」页），与 9 条公开 GET 一样按员工归属
		// 企业选 origin；用平台零值会让「我的」页头像与其它页走不同域名。
		e.ResolveRefs(publicOriginFor(e.CompanyID))
		// 「每日换一张」提醒（第二百零九轮）：员工当天还没保存过海报、且本人有海报
		// 入口权限、平台开关未关时，小程序「我的」页海报入口显示「今日新」。
		// 与周报海报统计同一口径（stat_events.poster_save），stat_date 与埋点落库
		// 同用服务端本地当天；查库异常按不提醒处理，不阻断名片读取。
		posterRemind := false
		if e.ShowPosterEntry && setting.GetBool("poster_remind_enabled", true) {
			today := time.Now().Format("2006-01-02")
			var todaySaves int64
			if err := db.Model(&model.StatEvent{}).
				Where("staff_id = ? AND event_type = ? AND stat_date = ?", staffID, "poster_save", today).
				Count(&todaySaves).Error; err == nil && todaySaves == 0 {
				posterRemind = true
			}
		}
		c.JSON(http.StatusOK, gin.H{
			"code": 0, "data": e, "pendingModify": pending > 0,
			"posterRemind": posterRemind,
			// 是否已绑定微信：「我的」页据此显示「已绑定 / 点击绑定」。
			// 单独给一个布尔值，而不是让前端去判 data.openid 是否为空——
			// 「有没有绑定」是产品语义，前端不该知道它是由 openid 这个字段承载的。
			"wechatBound": e.OpenID != "",
			// 新线索提醒开关：与 wechatBound 同放根级，不塞进 data=Employee 契约。
			// 端上据此渲染「我的」页的开关态与线索页的续期按钮。
			"leadNotify": e.LeadNotify,
			// 0099：最近一次新线索提醒因 43101（未授权/配额用尽）未送达。
			// 线索页据此把续期提示改成「上次未送达 · 补充授权」。
			"leadNotifyFailed": e.LeadNotifyFailedAt != nil,
			// 小程序「我的」页四个菜单入口的显示开关：按员工逐个授权，放在根级
			// 而不是塞进 data——data 是 Employee 契约，小程序端多页在消费它；
			// 新增四个布尔不需要改动那个结构。前端按 true 才渲染。
			"showPosterEntry": e.ShowPosterEntry,
			"showTeamEntry":   e.ShowTeamEntry,
			"showStatEntry":   e.ShowStatEntry,
			"showAdminEntry":  e.ShowAdminEntry,
			"showLeadEntry":   e.ShowLeadEntry,
			// 0096：企业白名单开关——员工端是否出现「名片样式」自助入口
			"staffStyleEnabled":  staffStyleEnabled,
			"staffCardBgEnabled": staffCardBgEnabled,
			"companyName":        companyName, "companyShortName": companyShortName,
		})
	})

	// 员工提交名片修改（待审，对外仍显示旧信息）
	r.PUT("/api/employee/me", middleware.AuthMiddleware(db, "employee"), func(c *gin.Context) {
		staffID := c.GetInt64("staffId")
		var patch struct {
			Avatar   string `json:"avatar"`
			Name     string `json:"name"`
			Title    string `json:"title"`
			Phone    string `json:"phone"`
			Phone2   string `json:"phone2"`
			Landline string `json:"landline"`
			Email    string `json:"email"`
		}
		if err := c.ShouldBindJSON(&patch); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var me model.Employee
		if db.First(&me, "staff_id = ?", staffID).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		// 写入侧归一（第五十九轮）：头像是快照 JSON 里的一个字段，必须在**序列化之前**
		// 归一，否则 pending 阶段的 snapshot 里又是历史形态。
		// 审批侧还会再归一一次——本轮之前存下的历史快照里仍是 /uploads/... 或裸键混合。
		if v, err := normalizeResourceRef(cfg, me.CompanyID, "card-modify.avatar", patch.Avatar); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "头像地址不合法，请重新上传"})
			return
		} else {
			patch.Avatar = v
		}
		// 【第二百零六轮】逐字段与现状 diff，只把真正变更的字段写进快照。
		// 旧实现全量打包：没改任何东西也生成一条申请，且快照里的 avatar 是
		// **当前头像**——审核端显示「头像：已更换」实际根本没换；管理员还得
		// 逐字段对出哪些是真变更。与现值相同的字段剔除后，没有任何变更就直接
		// 拒绝，不再进审核队列（PUT 是全字段 PATCH：空串=清空，语义不变，
		// 只剔除「与现值相同」的字段）。
		changes := map[string]string{}
		if patch.Avatar != me.Avatar {
			changes["avatar"] = patch.Avatar
		}
		if patch.Name != me.Name {
			changes["name"] = patch.Name
		}
		if patch.Title != me.Title {
			changes["title"] = patch.Title
		}
		if patch.Phone != me.Phone {
			changes["phone"] = patch.Phone
		}
		if patch.Phone2 != me.Phone2 {
			changes["phone2"] = patch.Phone2
		}
		if patch.Landline != me.Landline {
			changes["landline"] = patch.Landline
		}
		if patch.Email != me.Email {
			changes["email"] = patch.Email
		}
		if len(changes) == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "没有修改任何内容"})
			return
		}
		// 内容安全：名片上的姓名 / 职位是员工自己填的 UGC，审核通过后会对外展示。
		// 在**提交时**拦，而不是等审核时人工发现——否则违规内容会先在待审队列里
		// 躺几天，期间还可能被别的管理员一键通过。
		// 只送检真正要变更的文案：未变的字段早已过审，重复送检只是烧配额。
		if d := contentSecText(db, cfg, me.CompanyID, me.OpenID, changes["name"], changes["title"]); !d.Allowed {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": d.Reason})
			return
		}
		snap, _ := json.Marshal(changes)
		apply := model.CardModifyApply{CompanyID: me.CompanyID, StaffID: staffID, Snapshot: string(snap), Status: "pending"}
		if err := db.Create(&apply).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "提交失败"})
			return
		}
		// 同开通申请：待办提醒只说「有事要做」，不把员工姓名写进锁屏可见的通知。
		dispatchAdminTodo(db, cfg, adminTodoNotice{
			CompanyID: me.CompanyID,
			Subject:   "名片修改待审核",
			Summary:   "1 条资料变更待处理",
			Remark:    "点开卡片直达修改队列",
			Page:      "pages/admin/apply/apply?tab=modify",
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "已提交，等待审核"})
	})

	// 员工本人注销账号（PIPL 删除权）：删除本人员工记录及关联的 PII。
	//
	// 删除范围：员工主记录 + 待审名片修改申请（CardModifyApply）+ 本人访客统计
	// （StatEvent，按 staff_id 隔离，删员工后这些行本就无法被任何查询命中，这里直接清掉）。
	// 头像文件保留在对象存储里（storage 接口目前无 Delete 方法，留孤儿文件）——这是已知
	// 限制：数据库侧的身份关联已全部断开，残留的只是无法关联到任何人的一张图。
	//
	// 这是不可逆的特权动作，必须留痕；且必须按**已登录的本人**身份删，不能传 id 删别人。
	r.POST("/api/employee/me/cancel", middleware.AuthMiddleware(db, "employee"), func(c *gin.Context) {
		staffID := c.GetInt64("staffId")
		var e model.Employee
		if db.First(&e, "staff_id = ?", staffID).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		// 用一个显式事务把三张表的删除包起来：要么全删、要么全不删，
		// 避免「员工删了但统计还在」这种半成品（半成品会让后续审计/统计对不上）。
		err := db.Transaction(func(tx *gorm.DB) error {
			if err := tx.Where("staff_id = ?", staffID).Delete(&model.CardModifyApply{}).Error; err != nil {
				return err
			}
			if err := tx.Where("staff_id = ?", staffID).Delete(&model.StatEvent{}).Error; err != nil {
				return err
			}
			// 主记录最后删：前面两张表靠 staff_id 关联，主记录没了关联也就断了
			if err := tx.Where("staff_id = ?", staffID).Delete(&model.Employee{}).Error; err != nil {
				return err
			}
			return nil
		})
		if err != nil {
			dbWriteFailed(c, "员工注销账号", "注销失败，请稍后重试", err)
			return
		}
		// 注销是特权动作，记审计（绝不记姓名/手机等明文 PII，只记编号）
		audit.Record(db, c, audit.Entry{
			Action:     audit.ActionEmployeeCancel,
			TargetType: "employee",
			TargetID:   strconv.FormatInt(staffID, 10),
			Detail:     map[string]any{"companyId": e.CompanyID},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "账号已注销"})
	})

	// 员工本人统计（?from=&to= 日期范围，YYYY-MM-DD 闭区间，均可缺省=全部时间）。
	//
	// 一次 statMeSnapshot 拿齐五块：八类事件汇总 + 按天趋势 + 案例/服务
	// 内容浏览 TOP3 + **访客来源分布**。前四块见上方说明，来源分布单独说：
	// 海报是唯一需要员工主动产出的物料（生成 → 传播），「海报带来了多少访问」
	// 只有来源分布能回答——裂变那两个计数（share/poster_save）主体可能是
	// 员工本人，证明不了海报有没有用。
	// 另加 insight：人数口径（独立访客 / 回访）与会话漏斗，按本人名下埋点统计。
	//
	// data 里次数口径（visit/call/save 等）与人数口径（insight）分区返回，
	// trend/topProjects/topServices/sourceDist/insight 与管理端同形状。
	r.GET("/api/employee/me/stat", middleware.AuthMiddleware(db, "employee"), func(c *gin.Context) {
		staffID := c.GetInt64("staffId")
		from, to, ok := statDateRange(c)
		if !ok {
			// 坏参数不静默忽略：筛了却没生效比不筛更难排查
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "日期参数错误"})
			return
		}
		snap, err := statMeSnapshot(db, staffID, from, to)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		insight, err := statMeInsight(db, staffID, from, to)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		sum := snap.Summary
		c.JSON(http.StatusOK, gin.H{
			"code": 0,
			"data": gin.H{
				"visit": sum.Visit, "call": sum.Call, "save": sum.Save,
				"projectView": sum.ProjectView, "serviceView": sum.ServiceView,
				"videoPlay": sum.VideoPlay, "share": sum.Share, "posterSave": sum.PosterSave,
				"trend":       statTrendJSON(snap.Trend),
				"topProjects": statTopJSON(snap.TopProjects),
				"topServices": statTopJSON(snap.TopServices),
				// 访客来源分布：只统计 visit（扫码/转发卡片/搜索/海报/未知/其他），
				// 各行 count 之和恒等于上面的 visit——前端可据此对账
				"sourceDist": statSourceJSON(snap.SourceDist),
				// 与后台同形状：员工在小程序里也能看人数口径与漏斗。
				"insight": statInsightJSON(insight),
			},
		})
	})

	// 员工修改本人密码
	r.PUT("/api/employee/password", middleware.AuthMiddleware(db, "employee"), func(c *gin.Context) {
		staffID := c.GetInt64("staffId")
		var req struct {
			Old string `json:"old"`
			New string `json:"new"`
		}
		if c.ShouldBindJSON(&req) != nil || req.New == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var e model.Employee
		if err := db.First(&e, "staff_id = ?", staffID).Error; err != nil {
			// 查不到也要烧一次等价 bcrypt：否则「响应快 = 账号不存在」是可测量的时序信号。
			auth.CheckPasswordDummy(req.Old)
			if errors.Is(err, gorm.ErrRecordNotFound) {
				// token 有效但员工记录没了（删除中的竞态）：与密码错误同文案，
				// 不向端上暴露「账号记录已不存在」这种内部状态。
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "原密码错误"})
				return
			}
			// DB 故障不能报成「原密码错误」——那会让员工以为记错密码反复重试，
			// 真正原因（列缺失 / 连接断）却没人看到。日志留痕，对外固定文案不回显底层错误。
			log.Printf("[EMPLOYEE][ERROR] 修改密码：读取员工失败 staffId=%d err=%v", staffID, err)
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "修改失败，请稍后重试"})
			return
		}
		if !auth.CheckPassword(e.PasswordHash, req.Old) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "原密码错误"})
			return
		}
		h, err := auth.HashPassword(req.New)
		if err != nil {
			log.Printf("[EMPLOYEE][ERROR] 修改密码：口令哈希失败 staffId=%d err=%v", staffID, err)
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "修改失败，请稍后重试"})
			return
		}
		// 改密同时自增安全戳 → 旧令牌立即失效，需重新登录
		if err := db.Model(&e).Updates(map[string]interface{}{"password_hash": h, "token_version": e.TokenVersion + 1}).Error; err != nil {
			dbWriteFailed(c, "员工修改密码", "修改失败，请稍后重试", err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// ===== 超管端（多租户：按 tenantScope 收窄） =====

	// inScope 判断某租户 id 是否在当前用户可见范围内（平台超管恒真）。
	inScope := func(c *gin.Context, cid int64) bool {
		scid, all := tenantScope(c)
		return all || scid == cid
	}

	// 开通申请列表（按租户）：分页 + 状态筛选（pending/approved/rejected，空=全部）
	// + 关键字（姓名/手机/邮箱/昵称）——关键字必须落在服务端，否则前端「只筛当前页」
	// 会让运营以为搜到的数据翻页后丢了。
	r.GET("/api/admin/apply/open", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		page, size := pageParams(c)
		q := db.Model(&model.OpenApply{}).Scopes(scopeCond(c))
		// 申请单的姓名/手机/邮箱/昵称已加密：用盲索引做等值匹配（密文无法 LIKE）。
		if kw := strings.TrimSpace(c.Query("keyword")); kw != "" {
			bidx := pii.BlindIndex(kw)
			q = q.Where("name_bidx = ? OR phone_bidx = ? OR email_bidx = ? OR nickname_bidx = ?",
				bidx, bidx, bidx, bidx)
		}
		if cond, v := statusCond(c.Query("status"), "pending", "approved", "rejected"); cond != "" {
			q = q.Where(cond, v)
		}
		var list []model.OpenApply
		total, page := pagedQuery(q, "created_at desc", &list, page, size)
		pagedOK(c, list, total, page, size)
	})

	// 开通申请通过 → 自动建员工账号（员工落到申请所属租户）
	r.POST("/api/admin/apply/open/:id/approve", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var a model.OpenApply
		if db.First(&a, "id = ?", id).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		if !inScope(c, a.CompanyID) {
			c.JSON(http.StatusOK, gin.H{"code": 403, "msg": "无权操作其他企业的申请"})
			return
		}
		if a.Status != "pending" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "已处理"})
			return
		}
		// 同一企业手机号唯一：申请通过后要建员工账号，若此时该号已被占用
		// （别人已建 / 另有待审申请），不能静默建出重复账号。
		if taken, err := phoneInUse(db, a.CompanyID, a.Phone, a.ID); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "创建员工账号失败"})
			return
		} else if taken {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "该手机号已存在，无法重复建号"})
			return
		}
		// 席位上限：审批通过会自动建员工，与「管理员直接新增员工」是同一条
		// 建号路径，必须同样受授权席位约束。此前只有直接新增那条被卡，
		// 管理员可以反复通过申请无限建号——席位上限形同虚设，客户超额使用
		// 却不付费。按**申请所属租户**判（不是操作者所在租户）。
		if ent := license.ResolveFor(c.Request.Context(), a.CompanyID); seatExceeded(db, ent, a.CompanyID) {
			c.JSON(http.StatusOK, gin.H{"code": 403, "msg": "员工席位已达授权上限，请升级授权"})
			return
		}
		pwd, err := genPassword()
		if err != nil {
			// 不回显 err.Error()：随机数失败的底层错误可能带出运行环境细节，
			// 客户端只需要知道「这次没建成、可以重试」。服务端日志带上路由便于定位。
			log.Printf("[APPLY][ERROR] 生成初始密码失败 path=%s err=%v", c.FullPath(), err)
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "生成初始密码失败，请稍后重试"})
			return
		}
		hash, err := auth.HashPassword(pwd)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "密码加密失败"})
			return
		}
		// 写入侧归一（第五十九轮）：a 是**已经躺在库里的申请单**，它的 avatar 可能是
		// 历史形态（本轮之前提交的申请）或 /uploads/... 相对路径。建号时顺手收敛。
		//
		// 归一失败时头像是空，**不是原值**。两个理由：
		//   - 出参侧 model.ResolveResourceRef 解析失败时返回原值，写什么就出什么，
		//     `javascript:` 会原样进 <img src>；
		//   - 审核是人工动作，为一张脏头像让整单批不了，管理员只会以为系统坏了。
		// 空头像在端上是默认占位图，比裂图或注入面都好。
		empAvatar := ""
		if v, err := normalizeResourceRef(cfg, a.CompanyID, "employee.avatar", a.Avatar); err == nil {
			empAvatar = v
		} else {
			log.Printf("[REF][WARN] 开通申请 id=%d 的头像非法，建号时置空 err=%v", a.ID, err)
		}
		emp := model.Employee{CompanyID: a.CompanyID, Name: a.Name, Phone: a.Phone, Phone2: a.Phone2, Email: a.Email, Title: a.Title, Landline: a.Landline, Avatar: empAvatar, OpenID: a.OpenID, Nickname: a.Nickname, PasswordHash: hash, Status: "enabled"}
		// 建号失败必须报错：此前 db.Create 的错误被丢掉，失败时照样返回
		// code:0 + staffId + 初始密码——管理员拿到一个**不存在的员工编号**
		// 和一个**永远登不进去的密码**，而申请单还会被标成 approved
		// （无从重试，只能手工改库）。宁可如实报错，让管理员再点一次。
		if err := db.Create(&emp).Error; err != nil {
			dbWriteFailed(c, "新建员工账号", "创建员工账号失败，请稍后重试", err)
			return
		}
		a.Status = "approved"
		// 同理：申请单状态没落库时不能装作成功——申请还留在 pending，
		// 管理员会看到「待审核」却已经建了号，再点一次会重复建人。
		if err := db.Save(&a).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "员工已创建，但申请状态更新失败，请刷新确认"})
			return
		}
		// 审核结果通知：申请人提交申请时就同意了订阅，此刻发一条。
		//
		// 备注刻意**不写初始密码**：订阅消息会进微信服务通知，内容可能直接显示在
		// 锁屏上，把密码塞进去等于公开。而且他根本不需要密码——申请时 openid 已写进
		// 员工记录，点开小程序就能「微信一键登录」。
		dispatch(notifyAudit(db, cfg, auditNotice{
			CompanyID: a.CompanyID,
			OpenID:    a.OpenID,
			Subject:   "名片开通申请",
			Approved:  true,
			Remark:    "点开卡片查看进度，通过后即可微信一键登录",
			Page:      "pages/apply/result/result?kind=open",
		}))
		// 审批是不可逆的写操作（已建员工账号），必须留痕：小程序端新增了免密审核通路，
		// 更要能回答「谁在什么时候用哪台设备通过了这份申请」。写库全部成功后再记。
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionApplyApprove, TargetType: "apply",
			TargetID: strconv.FormatInt(id, 10),
			Detail:   map[string]any{"kind": "open", "companyId": a.CompanyID},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "staffId": emp.StaffID, "initialPassword": pwd})
	})

	// 开通申请驳回（按租户）
	r.POST("/api/admin/apply/open/:id/reject", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var body struct {
			Reason string `json:"reason"`
		}
		// 驳回理由可选：绑定失败（空 body / 非 JSON）按「没有理由」处理，
		// 不因此拒绝这次操作——强制要求理由只会逼管理员随手填一串无意义字符。
		_ = c.ShouldBindJSON(&body)
		// 先查出这一行（拿 openid 发通知），再用「status=pending」做原子更新。
		// 两步不能合并成一次 Updates：Updates 不回传行数据，事后按 id 再查一次
		// 又会读到已被并发改过的状态——两个管理员同时点驳回时，第二次会拿错数据。
		var a model.OpenApply
		if err := db.Where("id = ? AND status = ?", id, "pending").Scopes(scopeCond(c)).
			First(&a).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到或已处理"})
			return
		}
		res := db.Model(&model.OpenApply{}).Where("id = ? AND status = ?", id, "pending").
			Updates(map[string]interface{}{"status": "rejected", "reject_reason": body.Reason})
		if res.Error != nil || res.RowsAffected == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到或已处理"})
			return
		}
		dispatch(notifyAudit(db, cfg, auditNotice{
			CompanyID: a.CompanyID,
			OpenID:    a.OpenID,
			Subject:   "名片开通申请",
			Approved:  false,
			Remark:    rejectRemark(body.Reason),
			Page:      "pages/apply/result/result?kind=open",
		}))
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionApplyReject, TargetType: "apply",
			TargetID: strconv.FormatInt(id, 10),
			Detail:   map[string]any{"kind": "open", "companyId": a.CompanyID, "reason": body.Reason},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// 名片修改申请列表（按租户：company_id 冗余自员工归属）：分页 + 状态筛选。
	// 关键字按**员工姓名**匹配（子查询）：申请行本身只有 staff_id + 变更快照，
	// 直接对快照做 LIKE 在 MySQL 的 JSON 列上行为不一致（SQLite 存的是 TEXT），
	// 而运营搜索的实际意图就是「找某个人的申请」。
	r.GET("/api/admin/apply/modify", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		page, size := pageParams(c)
		q := db.Model(&model.CardModifyApply{}).Scopes(scopeCond(c))
		// 员工姓名已加密：用盲索引做等值匹配（密文无法 LIKE），语义由「模糊」收窄为「精确」。
		if kw := strings.TrimSpace(c.Query("keyword")); kw != "" {
			sub := db.Model(&model.Employee{}).Select("staff_id").Where("name_bidx = ?", pii.BlindIndex(kw))
			q = q.Where("staff_id IN (?)", sub)
		}
		if cond, v := statusCond(c.Query("status"), "pending", "approved", "rejected"); cond != "" {
			q = q.Where(cond, v)
		}
		var list []model.CardModifyApply
		total, page := pagedQuery(q, "created_at desc", &list, page, size)
		// 员工当前头像（批量取，避免逐行查询）：存量申请是全量快照，快照里的
		// avatar 可能与员工当前头像相同——那不是一次「更换」，端上要显示成
		// 「头像：未更换」而不是「已更换」。
		curAvatar := map[int64]string{}
		if len(list) > 0 {
			ids := make([]int64, 0, len(list))
			for i := range list {
				ids = append(ids, list[i].StaffID)
			}
			var emps []model.Employee
			db.Select("staff_id", "avatar").Where("staff_id IN ?", ids).Find(&emps)
			for _, e := range emps {
				curAvatar[e.StaffID] = e.Avatar
			}
		}
		// 出参附加 avatarUrl / avatarChanged：快照里的头像已归一成裸键（t/<cid>/...），
		// 审核人看到「头像：已更换」却不知道换成了什么图，等于闭着眼审批。
		// URL 按后台出参纪律（model/refs.go 头注）传 PlatformOrigin：本地存储回相对
		// /uploads/...，端上 assetUrl 自行拼基址；云存储回绝对 URL。只读不写库。
		// 解析失败（脏快照 / 空头像）回空串，只损失预览，绝不让列表崩掉。
		out := make([]gin.H, 0, len(list))
		for i := range list {
			b, err := json.Marshal(list[i])
			var m map[string]any
			if err == nil {
				_ = json.Unmarshal(b, &m)
			}
			if m == nil {
				m = gin.H{}
			}
			var patch map[string]string
			hasAvatar := json.Unmarshal([]byte(list[i].Snapshot), &patch) == nil && patch["avatar"] != ""
			m["avatarUrl"] = modifySnapshotAvatarURL(list[i].Snapshot)
			m["avatarChanged"] = hasAvatar && patch["avatar"] != curAvatar[list[i].StaffID]
			out = append(out, m)
		}
		pagedOK(c, out, total, page, size)
	})

	// 名片修改通过 → 应用快照到员工（按租户校验）
	r.POST("/api/admin/apply/modify/:id/approve", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var a model.CardModifyApply
		if db.First(&a, "id = ?", id).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		var e model.Employee
		if db.First(&e, "staff_id = ?", a.StaffID).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "员工不存在"})
			return
		}
		if !inScope(c, e.CompanyID) {
			c.JSON(http.StatusOK, gin.H{"code": 403, "msg": "无权操作其他企业的申请"})
			return
		}
		if a.Status != "pending" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "已处理"})
			return
		}
		var patch map[string]string
		if err := json.Unmarshal([]byte(a.Snapshot), &patch); err != nil {
			// 快照坏了就不能审：下面按 patch[字段] 逐项取值，解析失败时 patch 为 nil，
			// 一个字段都取不到 → updates 为空 map → gorm 的 Updates 对空 map 是
			// **直接 return、不返回错误**（callbacks/update.go 里 len(set)==0 就 return），
			// 于是这里会一路走到「状态改 approved + 回 code:0 ok」：
			// 管理员看到「已通过」，员工资料却一个字没改，且没人能察觉。
			log.Printf("[APPLY][ERROR] 名片修改申请 id=%d 的快照无法解析，拒绝审核 err=%v", a.ID, err)
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "申请内容已损坏，无法审核，请让员工重新提交"})
			return
		}
		updates := map[string]interface{}{}
		// 非 PII：直接明文更新
		if v, ok := patch["avatar"]; ok {
			// 写入侧归一（第五十九轮）：snapshot 可能是本轮之前存下的历史数据，
			// 里面还是 /uploads/... 或绝对 URL。提交时已归一过一次，这里是第二道，
			// 专门兜住存量待审单。
			//
			// 归一失败时**跳过这个字段**（保留员工现有头像），既不让整单批不了，
			// 也不把脏值写进名片：出参侧 model.ResolveResourceRef 解析失败时
			// **返回原值**而不是空串，也就是说写进去什么就出什么——`javascript:`
			// 会原样进 <img src>。这一点与「解析失败就降级为空」的直觉相反，
			// 别在这里放行。
			if k, err := normalizeResourceRef(cfg, e.CompanyID, "employee.avatar", v); err != nil {
				log.Printf("[REF][WARN] 名片修改申请 id=%d 的头像非法，已跳过该字段 err=%v", a.ID, err)
			} else {
				updates["avatar"] = k
			}
		}
		if v, ok := patch["title"]; ok {
			updates["title"] = v
		}
		if v, ok := patch["landline"]; ok {
			updates["landline"] = v
		}
		// PII（姓名/手机/手机2/邮箱）：map 更新不触发模型钩子，必须显式加密 + 补盲索引，
		// 否则会绕过 Employee 的加密、把明文写进库。
		for _, kv := range []struct{ col, key string }{
			{"name", "name"}, {"phone", "phone"}, {"phone2", "phone2"}, {"email", "email"},
		} {
			if v, ok := patch[kv.key]; ok {
				if err := setPII(updates, kv.col, v); err != nil {
					c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "资料加密失败"})
					return
				}
			}
		}
		// updates 为空时绝不能往下走：空 map 的 Updates 是静默 no-op（见上面的注释），
		// 而「状态改 approved」会照常成功 —— 等于把一张什么都没改的申请标成已生效。
		// 出现空 updates 只有两种可能：快照是空对象，或所有字段都在归一阶段被跳过
		// （例如头像非法）。两种都该让管理员知道，而不是假装通过。
		if len(updates) == 0 {
			log.Printf("[APPLY][WARN] 名片修改申请 id=%d 没有可执行的修改，拒绝审核", a.ID)
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "该申请没有可生效的修改（内容为空或字段不合法），请驳回后让员工重新提交"})
			return
		}
		if err := db.Model(&e).Updates(updates).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "更新员工资料失败"})
			return
		}
		a.Status = "approved"
		// 申请单状态没落库就不能装作成功：否则它会一直留在 pending，
		// 管理员看到「待审核」再点一次，同一份变更会被重复套用到员工资料上。
		if err := db.Save(&a).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "资料已更新，但申请状态更新失败，请刷新确认"})
			return
		}
		// 员工已绑定微信才有 openid；没绑的话 notifyAudit 会静默跳过
		dispatch(notifyAudit(db, cfg, auditNotice{
			CompanyID: e.CompanyID,
			OpenID:    e.OpenID,
			Subject:   "名片资料修改",
			Approved:  true,
			Remark:    "新资料已生效",
			Page:      "pages/employee/me/me",
		}))
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionApplyApprove, TargetType: "apply",
			TargetID: strconv.FormatInt(id, 10),
			Detail:   map[string]any{"kind": "modify", "companyId": a.CompanyID},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// 名片修改驳回（按租户）
	r.POST("/api/admin/apply/modify/:id/reject", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var body struct {
			Reason string `json:"reason"`
		}
		// 同开通申请：理由可选，绑定失败按「没有理由」处理（见上面那条注释）
		_ = c.ShouldBindJSON(&body)
		var a model.CardModifyApply
		if err := db.Where("id = ? AND status = ?", id, "pending").Scopes(scopeCond(c)).
			First(&a).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到或已处理"})
			return
		}
		res := db.Model(&model.CardModifyApply{}).Where("id = ? AND status = ?", id, "pending").
			Updates(map[string]interface{}{"status": "rejected", "reject_reason": body.Reason})
		if res.Error != nil || res.RowsAffected == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到或已处理"})
			return
		}
		// 申请行只有 staff_id，接收者的 openid 在员工记录上。查不到员工（已被删）
		// 就没有可送达的通道，跳过通知即可——驳回本身已经成功。
		var e model.Employee
		if db.First(&e, "staff_id = ?", a.StaffID).Error == nil {
			dispatch(notifyAudit(db, cfg, auditNotice{
				CompanyID: e.CompanyID,
				OpenID:    e.OpenID,
				Subject:   "名片资料修改",
				Approved:  false,
				Remark:    rejectRemark(body.Reason),
				Page:      "pages/employee/me/me",
			}))
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionApplyReject, TargetType: "apply",
			TargetID: strconv.FormatInt(id, 10),
			Detail:   map[string]any{"kind": "modify", "companyId": a.CompanyID, "reason": body.Reason},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// 超管手动新增员工（自动生成账号 + 初始密码）。
	// 租户归属：企业管理员 → 本企业；平台超管 → ?companyId=（缺省朗汇）。
	r.POST("/api/admin/employees", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		var req model.Employee
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		cid, _ := tenantScope(c)
		if cid == 0 {
			cid = targetCompanyID(c)
		}
		if !companyEnabled(db, cid) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "目标企业不存在或已停用"})
			return
		}
		// 手机为必填（登录账号），且同一企业内唯一（见 phoneInUse 注释）。
		if req.Phone == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "手机为必填"})
			return
		}
		if taken, err := phoneInUse(db, cid, req.Phone, 0); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "创建失败"})
			return
		} else if taken {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "该手机号已存在，请勿重复添加"})
			return
		}
		// 写入侧归一（第五十九轮）：管理员手填 / 上传后的头像在这里收敛。
		// 失败报错而不是放行——这是**人工即时操作**，报错能立刻被看到并纠正；
		// 放行的话不合法值会一直躺在库里，直到某天出参渲染出意外结果。
		if v, err := normalizeResourceRef(cfg, cid, "employee.avatar", req.Avatar); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "头像地址不合法，请重新上传"})
			return
		} else {
			req.Avatar = v
		}
		pwd, err := genPassword()
		if err != nil {
			// 不回显 err.Error()：随机数失败的底层错误可能带出运行环境细节，
			// 客户端只需要知道「这次没建成、可以重试」。服务端日志带上路由便于定位。
			log.Printf("[APPLY][ERROR] 生成初始密码失败 path=%s err=%v", c.FullPath(), err)
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "生成初始密码失败，请稍后重试"})
			return
		}
		hash, err := auth.HashPassword(pwd)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "密码加密失败"})
			return
		}
		// 菜单授权不随「新增员工」的资料请求体下发：四项走列表「操作 → 功能授权」
		// 独立配置，新建一律落产品默认（海报 / 统计开，团队 / 管理员登录关）。
		// 显式赋值而不是靠 GORM default tag——后者对 bool 零值的行为取决于版本，
		// 写清楚才能保证「不传 = 海报统计开」这条口径在 SQLite / MySQL 都一样。
		emp := model.Employee{
			CompanyID: cid, Name: req.Name, Phone: req.Phone, Phone2: req.Phone2,
			Email: req.Email, Title: req.Title, Landline: req.Landline, Avatar: req.Avatar,
			ShowPosterEntry: true, ShowTeamEntry: false, ShowStatEntry: true, ShowAdminEntry: false, ShowLeadEntry: false,
			PasswordHash: hash, Status: "enabled",
		}
		// 建号失败必须报错（同审批路径）：失败时返回 code:0 会让管理员拿到
		// 一个不存在的员工编号与永远登不进去的密码，且无从察觉。
		if err := db.Create(&emp).Error; err != nil {
			dbWriteFailed(c, "新建员工账号", "创建员工账号失败，请稍后重试", err)
			return
		}
		// 新建员工是写入 PII 的特权动作，必须留痕：否则谁在什么时候为哪家企业
		// 建了账号（姓名/手机/邮箱都从这里进去）无从查起。Detail 只记编号与
		// 租户，绝不记明文 PII——审计日志的保留期比业务表长，记进去等于多存一份。
		audit.Record(db, c, audit.Entry{
			Action:     audit.ActionEmployeeCreate,
			TargetType: "employee",
			TargetID:   strconv.FormatInt(emp.StaffID, 10),
			Detail:     map[string]any{"companyId": cid},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "staffId": emp.StaffID, "initialPassword": pwd})
	})

	// 超管编辑员工资料（即时生效，不经过员工端审核流）。
	// 只开放白名单字段：姓名 / 职位 / 手机 / 手机 2 / 座机 / 邮箱 / 头像。
	// 状态、密码各有专门端点（disable/enable/reset-password），此处不混写，避免绕过安全戳逻辑。
	// 租户条件进 Where：企业管理员编辑不到别家员工。
	r.PUT("/api/admin/employees/:id", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var req struct {
			Name     string `json:"name"`
			Title    string `json:"title"`
			Phone    string `json:"phone"`
			Phone2   string `json:"phone2"`
			Landline string `json:"landline"`
			Email    string `json:"email"`
			Avatar   string `json:"avatar"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		if req.Name == "" || req.Phone == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "姓名与手机为必填"})
			return
		}
		// 写入侧归一（第五十九轮）：同上，人工即时操作，失败必须报错。
		if v, err := normalizeResourceRef(cfg, targetCompanyID(c), "employee.avatar", req.Avatar); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "头像地址不合法，请重新上传"})
			return
		} else {
			req.Avatar = v
		}
		updates := map[string]interface{}{
			"title": req.Title, "landline": req.Landline, "avatar": req.Avatar,
		}
		// PII 字段必须显式加密 + 补盲索引（map 更新绕过模型钩子）。
		for _, kv := range []struct{ col, val string }{
			{"name", req.Name}, {"phone", req.Phone}, {"phone2", req.Phone2}, {"email", req.Email},
		} {
			if err := setPII(updates, kv.col, kv.val); err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "资料加密失败"})
				return
			}
		}
		// 先确认目标在本租户内存在，再只判 .Error：
		// MySQL 对「值没变」的 UPDATE 返回 RowsAffected=0，拿它当「未找到」会误报；
		// 而只看 RowsAffected 又会把真正的写库错误吞掉（连错误文本都不留）。
		var cnt int64
		if err := db.Model(&model.Employee{}).Where("staff_id = ?", id).
			Scopes(scopeCond(c)).Count(&cnt).Error; err != nil {
			dbWriteFailed(c, "编辑员工（查目标）", "操作失败，请稍后重试", err)
			return
		}
		if cnt == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		if err := db.Model(&model.Employee{}).Where("staff_id = ?", id).Scopes(scopeCond(c)).
			Updates(updates).Error; err != nil {
			dbWriteFailed(c, "编辑员工", "保存失败，请稍后重试", err)
			return
		}
		// 与新建对称：改姓名/手机/邮箱同样是 PII 写操作，必须能追到操作者。
		// 只记 staffId + 租户，字段值不进审计（含明文 PII）。
		audit.Record(db, c, audit.Entry{
			Action:     audit.ActionEmployeeUpdate,
			TargetType: "employee",
			TargetID:   strconv.FormatInt(id, 10),
			Detail:     map[string]any{"companyId": targetCompanyID(c)},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// 调整员工的小程序菜单功能授权（列表「操作 → 功能授权」弹窗）。
	//
	// 独立于编辑资料接口，原因有二：
	//   1. 授权是权限配置，混进编辑资料保存会被误当成普通字段一起改掉；
	//   2. 编辑资料走 PII 加密 + 盲索引，授权只是四个布尔列，没必要走那条重路径。
	//
	// 四个开关全部显式写回（不用 omitempty）：取消勾选就是要写 false，省略等于关不掉。
	// 用 *bool 接收而不是 bool：缺字段时保持原值，避免老前端只传其中两个就把另两个
	// 清零——弹窗是一次只改一项还是整表提交，由调用方决定，后端两种都安全。
	r.PUT("/api/admin/employees/:id/entries", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var req struct {
			ShowPosterEntry *bool `json:"showPosterEntry"`
			ShowTeamEntry   *bool `json:"showTeamEntry"`
			ShowStatEntry   *bool `json:"showStatEntry"`
			ShowAdminEntry  *bool `json:"showAdminEntry"`
			ShowLeadEntry   *bool `json:"showLeadEntry"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		updates := map[string]interface{}{}
		if req.ShowPosterEntry != nil {
			updates["show_poster_entry"] = *req.ShowPosterEntry
		}
		if req.ShowTeamEntry != nil {
			updates["show_team_entry"] = *req.ShowTeamEntry
		}
		if req.ShowStatEntry != nil {
			updates["show_stat_entry"] = *req.ShowStatEntry
		}
		if req.ShowAdminEntry != nil {
			updates["show_admin_entry"] = *req.ShowAdminEntry
		}
		if req.ShowLeadEntry != nil {
			updates["show_lead_entry"] = *req.ShowLeadEntry
		}
		if len(updates) == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未指定要调整的授权项"})
			return
		}
		var cnt int64
		if err := db.Model(&model.Employee{}).Where("staff_id = ?", id).
			Scopes(scopeCond(c)).Count(&cnt).Error; err != nil {
			dbWriteFailed(c, "调整功能授权（查目标）", "操作失败，请稍后重试", err)
			return
		}
		if cnt == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		if err := db.Model(&model.Employee{}).Where("staff_id = ?", id).Scopes(scopeCond(c)).
			Updates(updates).Error; err != nil {
			dbWriteFailed(c, "调整功能授权", "保存失败，请稍后重试", err)
			return
		}
		// 授权变更必须留痕：Detail 只记四个布尔值，绝不含 PII。
		audit.Record(db, c, audit.Entry{
			Action:     audit.ActionEmployeeEntries,
			TargetType: "employee",
			TargetID:   strconv.FormatInt(id, 10),
			Detail:     map[string]any{"companyId": targetCompanyID(c), "entries": updates},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// 员工列表（按租户）
	//
	// 分页 + 关键字（姓名/手机/手机 2/职位/座机/昵称/openid）+ 状态筛选。
	// 关键字覆盖的字段与 PC 后台搜索框的匹配范围保持一致——否则「搜得到但翻页后
	// 又没了」（前端只筛当前页）会让运营以为数据丢了。
	//
	// 另有 ?staffIds=1,2,3：按 id 精确取少数几条，供「名片修改申请」页回显
	// 员工原值（替代原先拉全量员工建映射的做法），上限 200 条。
	r.GET("/api/admin/employees", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		page, size := pageParams(c)
		q := db.Model(&model.Employee{}).Scopes(scopeCond(c))
		// 员工姓名/手机/手机2/昵称已静态加密：这些列用盲索引做等值匹配（密文无法 LIKE）；
		// 职位/座机/openid 仍是明文，保留 LIKE 模糊。语义由「全字段模糊」收窄为
		// 「加密字段精确 + 明文字段模糊」——这是静态加密换来的必然取舍。
		if kw := strings.TrimSpace(c.Query("keyword")); kw != "" {
			bidx := pii.BlindIndex(kw)
			like := likeKeyword(kw)
			q = q.Where(
				"name_bidx = ? OR phone_bidx = ? OR phone2_bidx = ? OR nickname_bidx = ? "+
					"OR title LIKE ? OR landline LIKE ? OR openid LIKE ?",
				bidx, bidx, bidx, bidx, like, like, like,
			)
		}
		if cond, v := statusCond(c.Query("status"), "enabled", "disabled"); cond != "" {
			q = q.Where(cond, v)
		}
		if ids := intListParam(c.Query("staffIds"), 200); len(ids) > 0 {
			// 精确取：条数由调用方给的 id 数决定，不再分页（本身已是有界集合）
			var list []model.Employee
			q.Where("staff_id IN ?", ids).Order("staff_id asc").Find(&list)
			if size = len(list); size == 0 {
				size = defaultPageSize
			}
			pagedOK(c, employeeBindingRows(list), int64(len(list)), 1, size)
			return
		}
		var list []model.Employee
		total, page := pagedQuery(q, "staff_id asc", &list, page, size)
		// 列表里 openid 只给掩码 + 布尔状态（见 wechat_binding.go 的口径说明）。
		// 关键字仍按库里的明文 openid 做 LIKE：搜索能力不受展示脱敏影响。
		pagedOK(c, employeeBindingRows(list), total, page, size)
	})

	// 批量导出员工（CSV，按租户隔离）：租户范围内全部员工（可带与列表页一致的
	// 关键字 / 状态筛选），解密 PII 后落 CSV。BOM + 公式注入防护复用 stats 导出同款。
	//
	// 这是「把本租户全部员工 PII 一次性带走」的高风险动作，必须记审计
	// （同 ActionEmployeeExport 的破例留痕约定，见 audit 包文件头）。
	r.GET("/api/admin/employees/export", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		q := db.Model(&model.Employee{}).Scopes(scopeCond(c))
		// 与列表页同口径的关键字 / 状态筛选：导出的就是「当前看到的筛选结果」
		if kw := strings.TrimSpace(c.Query("keyword")); kw != "" {
			bidx := pii.BlindIndex(kw)
			like := likeKeyword(kw)
			q = q.Where(
				"name_bidx = ? OR phone_bidx = ? OR phone2_bidx = ? OR nickname_bidx = ? "+
					"OR title LIKE ? OR landline LIKE ? OR openid LIKE ?",
				bidx, bidx, bidx, bidx, like, like, like,
			)
		}
		if cond, v := statusCond(c.Query("status"), "enabled", "disabled"); cond != "" {
			q = q.Where(cond, v)
		}
		var list []model.Employee
		if err := q.Order("staff_id asc").Find(&list).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		body, err := employeesCSV(list)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "导出失败"})
			return
		}
		// 高风险提取动作：先留痕再下发（写入失败只打日志、不影响本次导出）
		audit.Record(db, c, audit.Entry{
			Action:     audit.ActionEmployeeExportBatch,
			TargetType: "employee",
			TargetID:   "batch",
			Detail:     map[string]any{"count": len(list)},
		})
		c.Header("Content-Type", "text/csv; charset=utf-8")
		c.Header("Content-Disposition", employeeExportDisposition(c.Query("keyword"), c.Query("status")))
		c.Data(http.StatusOK, "text/csv; charset=utf-8", body)
	})

	// 启用 / 禁用（禁用同时自增安全戳 → 该员工在线会话立即失效；按租户）
	r.POST("/api/admin/employees/:id/disable", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		// RowsAffected 必须查：从前不查，禁用一个不存在的 / 别家租户的员工也回 ok，
		// 管理员无从察觉操作压根没生效（更新的 Error 同样不能丢）
		res := db.Model(&model.Employee{}).Where("staff_id = ?", id).Scopes(scopeCond(c)).
			Updates(map[string]interface{}{"status": "disabled", "token_version": gorm.Expr("token_version + 1")})
		if res.Error != nil {
			dbWriteFailed(c, "禁用员工", "操作失败，请稍后重试", res.Error)
			return
		}
		if res.RowsAffected == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		// 启停员工是特权动作：从前这里不记审计，改自己密码反倒记了，日志里看不出谁动了谁
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionEmployeeStatus, TargetType: "employee", TargetID: strconv.FormatInt(id, 10),
			Detail: map[string]any{"status": "disabled"},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})
	r.POST("/api/admin/employees/:id/enable", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		res := db.Model(&model.Employee{}).Where("staff_id = ?", id).Scopes(scopeCond(c)).
			Updates(map[string]interface{}{"status": "enabled", "token_version": gorm.Expr("token_version + 1")})
		if res.Error != nil {
			dbWriteFailed(c, "启用员工", "操作失败，请稍后重试", res.Error)
			return
		}
		if res.RowsAffected == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionEmployeeStatus, TargetType: "employee", TargetID: strconv.FormatInt(id, 10),
			Detail: map[string]any{"status": "enabled"},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// 重置密码（返回新初始密码；按租户）
	r.POST("/api/admin/employees/:id/reset-password", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		pwd, err := genPassword()
		if err != nil {
			// 不回显 err.Error()：随机数失败的底层错误可能带出运行环境细节，
			// 客户端只需要知道「这次没建成、可以重试」。服务端日志带上路由便于定位。
			log.Printf("[APPLY][ERROR] 生成初始密码失败 path=%s err=%v", c.FullPath(), err)
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "生成初始密码失败，请稍后重试"})
			return
		}
		hash, err := auth.HashPassword(pwd)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "密码加密失败"})
			return
		}
		// 重置密码同时自增安全戳 → 该员工所有旧会话立即失效
		res := db.Model(&model.Employee{}).Where("staff_id = ?", id).Scopes(scopeCond(c)).
			Updates(map[string]interface{}{"password_hash": hash, "token_version": gorm.Expr("token_version + 1")})
		if res.Error != nil {
			dbWriteFailed(c, "重置员工密码", "重置失败，请稍后重试", res.Error)
			return
		}
		if res.RowsAffected == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		// 重置他人密码是特权动作，必须留痕（从前只记「改自己密码」，这条漏了）
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionEmployeeReset, TargetType: "employee", TargetID: strconv.FormatInt(id, 10),
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "initialPassword": pwd})
	})

	// 按员工导出个人信息（PIPL 查阅复制权协助义务）：管理员把某员工的全部 PII
	// 打包返回，用于响应数据主体的查阅/复制请求。
	//
	// 按租户隔离（scopeCond）：管理员只能导出自己企业下的员工，不能跨租户捞人。
	// 返回 envelope.data = 该员工完整记录（字段与模型一致，不含 password_hash 等
	// json:"-" 项）。前端「导出」按钮拿到后落盘成文件即完成交付。
	//
	// 审计：把一个人的全部 PII 打包导出是高风险动作，特意破例记录（审计包约定
	// 只读不记，但此处属于「可能泄露大量个人信息的提取」必须留痕）。
	r.GET("/api/admin/employees/:id/export", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		if id <= 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var e model.Employee
		if err := db.Model(&model.Employee{}).Where("staff_id = ?", id).Scopes(scopeCond(c)).First(&e).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到（或不属于本企业）"})
			return
		}
		audit.Record(db, c, audit.Entry{
			Action:     audit.ActionEmployeeExport,
			TargetType: "employee",
			TargetID:   strconv.FormatInt(id, 10),
			Detail:     map[string]any{"companyId": e.CompanyID},
		})
		// 导出给运营看的也是「可访问 URL」，不是库里的裸键，与其它出参同一口径。
		// 后台导出跑在平台域名下，用平台零值；客户域名只服务访客侧出参。
		e.ResolveRefs(model.PlatformOrigin())
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": e})
	})
	// 超管修改自己密码
	r.PUT("/api/admin/password", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		adminID := c.GetInt64("staffId")
		var req struct {
			Old string `json:"old"`
			New string `json:"new"`
		}
		if c.ShouldBindJSON(&req) != nil || req.New == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var a model.Admin
		if err := db.First(&a, "id = ?", adminID).Error; err != nil {
			// 与员工改密 / 登录同一口径：查不到也烧一次等价 bcrypt，抹平时序差。
			auth.CheckPasswordDummy(req.Old)
			if errors.Is(err, gorm.ErrRecordNotFound) {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "原密码错误"})
				return
			}
			// DB 故障单独报「修改失败」并留痕，不伪装成密码错误让超管反复重试。
			log.Printf("[ADMIN][ERROR] 修改密码：读取超管失败 adminId=%d err=%v", adminID, err)
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "修改失败，请稍后重试"})
			return
		}
		if !auth.CheckPassword(a.PasswordHash, req.Old) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "原密码错误"})
			return
		}
		h, err := auth.HashPassword(req.New)
		if err != nil {
			log.Printf("[ADMIN][ERROR] 修改密码：口令哈希失败 adminId=%d err=%v", adminID, err)
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "修改失败，请稍后重试"})
			return
		}
		// 改密同时自增安全戳 → 旧令牌立即失效，需重新登录
		if err := db.Model(&a).Updates(map[string]interface{}{"password_hash": h, "token_version": a.TokenVersion + 1}).Error; err != nil {
			dbWriteFailed(c, "超管修改密码", "修改失败，请稍后重试", err)
			return
		}
		// 审计只记「谁改了自己的密码」，绝不记新旧密码；且必须在写库成功后记，
		// 否则库里密码没变却多了一条「改密成功」，事后追责会指向错误结论。
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionPassword, TargetType: "admin", TargetID: strconv.FormatInt(adminID, 10),
			Detail: map[string]any{"username": a.Username},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// 全局名片统计（超管）：汇总 + 按员工分组 + 按天趋势。
	// 与 /api/employee/me/stat（仅本人）互补，供 PC 后台「数据统计」页使用。
	// 实现要点：
	//   1. 用 SUM(CASE WHEN ...) 而非 SUM(布尔表达式)——后者是 MySQL 方言，
	//      SQLite 不认，MySQL parity 与 SQLite 会一边挂一边绿。
	//   2. 分组结果与员工表合并：零数据的员工也要出现在列表里（补 0），
	//      否则「有员工但没访问」在后台看不出来。
	//   3. 别名必须加反引号：call 是 MySQL 8 保留字（存储过程关键字），
	//      裸 AS call 直接 1064（SQLite 不保留所以潜伏——2026-10-21 parity 首跑抓出）。
	//      反引号在 SQLite 同样合法（MySQL 兼容引用符），两边都能跑。
	//   4. ?from=&to= 日期范围（YYYY-MM-DD 闭区间，可缺省）：stat_date 有索引，
	//      字符串字典序即时间序，范围查询直接走索引；缺省即「全部时间」。
	//   5. summary 后五个分两组：前三个（projectView/serviceView/videoPlay）
	//      是「内容浏览」，带 target_id（migrations/0021），按 target 聚合
	//      JOIN 对象名进 topProjects/topServices，回答「访客对什么内容感兴趣」——
	//      统计对企业客户的核心价值。后两个（share/posterSave）是「裂变动作」：
	//      不带 target_id、主体可能是员工本人，故不进 TOP 榜、也不与浏览相加
	//      （分组理由详见 stat.go 文件头）。
	r.GET("/api/admin/stats", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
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
		trend, err := statTrend(c, db, from, to)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		topProjects, err := statTopTargets(c, db, from, to, "project_view", "project_cases", "name", statTopLimit)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		topServices, err := statTopTargets(c, db, from, to, "service_view", "biz_services", "title", statTopLimit)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		sourceDist, err := statSourceDist(c, db, from, to)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		fissionTop, err := statFissionTop(c, db, from, to, statFissionLimit)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		// 访客洞察与既有报表同源不同口径：次数看事件量，人数看盲索引去重（见 stat.go statInsightOf）。
		insight, err := statInsightOf(c, db, from, to)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		// 企业名片页视频播放（staff_id=0）不挂在某位员工名下，但仍计入总视频播放，
		// 与趋势口径一致；单独下发总量与来源分布供后台看「企业码→视频」兴趣信号。
		companyVideoPlay, companyVideoBySource, err := statCompanyVideoStats(c, db, from, to)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		list := make([]gin.H, 0, len(rows))
		var sumVisit, sumCall, sumSave int64
		var sumProjectView, sumServiceView, sumVideoPlay, sumShare, sumPosterSave int64
		for _, r := range rows {
			sumVisit += r.Visit
			sumCall += r.Call
			sumSave += r.Save
			sumProjectView += r.ProjectView
			sumServiceView += r.ServiceView
			sumVideoPlay += r.VideoPlay
			sumShare += r.Share
			sumPosterSave += r.PosterSave
			list = append(list, gin.H{
				"staffId": r.StaffID,
				"name":    r.Name,
				"title":   r.Title,
				"avatar":  r.Avatar,
				"visit":   r.Visit,
				"call":    r.Call,
				"save":    r.Save,
				// 意向计数随行返回（CSV 同源），PC 表格不展示——列宽装不下
				"projectView": r.ProjectView,
				"serviceView": r.ServiceView,
				"videoPlay":   r.VideoPlay,
				"share":       r.Share,
				"posterSave":  r.PosterSave,
			})
		}
		sumVideoPlay += companyVideoPlay
		// 趋势 / TOP 榜 / 来源分布的响应形状由 stat.go 的三个转换函数统一
		// （与员工端共用），避免两处各自拼 gin.H 后悄悄漂移
		// 裂变榜行 → 响应：{staffId, name, count}
		topListFission := func(rows []statFissionRow) []gin.H {
			out := make([]gin.H, 0, len(rows))
			for _, r := range rows {
				out = append(out, gin.H{"staffId": r.StaffID, "name": r.Name, "count": r.Count})
			}
			return out
		}
		c.JSON(http.StatusOK, gin.H{
			"code": 0,
			"data": gin.H{
				"summary": gin.H{
					"visit": sumVisit, "call": sumCall, "save": sumSave,
					"projectView": sumProjectView, "serviceView": sumServiceView,
					"videoPlay": sumVideoPlay, "share": sumShare, "posterSave": sumPosterSave,
					"companyVideoPlay": companyVideoPlay,
				},
				"companyVideoBySource": statSourceJSON(companyVideoBySource),
				"byStaff":              list,
				"trend":                statTrendJSON(trend),
				"topProjects":          statTopJSON(topProjects),
				"topServices":          statTopJSON(topServices),
				// 流量来源分布：visit 事件按 source 分组（scan/share_card/search/poster/unknown/other）
				"sourceDist": statSourceJSON(sourceDist),
				// 裂变榜：按 staff_id 聚合「source=share_card 的 visit」（谁的名片被转发带来的新访客多）
				"fissionTop": topListFission(fissionTop),
				// 访客洞察：人数口径与会话漏斗，与上面的次数口径分区呈现。
				"insight": statInsightJSON(insight),
			},
		})
	})
}

// phoneInUse 判断某手机号在某企业内是否已被占用：
//   - 已建员工（enabled / disabled 都算，禁用只是停权不代表账号可回收）命中；
//   - 仍有「待审」开通申请（status=pending）也算——需求明确禁止同一号反复提交申请；
//     已驳回（rejected）的申请允许重新申请，故不拦；已通过（approved）的申请应已
//     落成员工，由上面的员工查重兜底。
//
// 命中即视为「该手机号在本企业已存在」，调用方应拒绝本次建号 / 申请。
//
// excludeApplyID 用于「审批通过」路径：待审申请在审批瞬间仍是 pending 行，若不排除自身
// 会被自己这条 pending 命中而误拒。提交 / 手动建号路径传 0（无排除）。
//
// 实现要点：明文手机是加密存储的，无法等值直查或 LIKE，只能靠 phone_bidx 盲索引
// 做等值比对（盲索引对同一明文恒定，故可判重）。空号直接返回未占用，避免空串盲
// 索引撞上别的空值行。
func phoneInUse(db *gorm.DB, companyID int64, phone string, excludeApplyID int64) (bool, error) {
	if phone == "" {
		return false, nil
	}
	bidx := pii.BlindIndex(phone)
	var n int64
	if err := db.Model(&model.Employee{}).
		Where("company_id = ? AND phone_bidx = ?", companyID, bidx).
		Count(&n).Error; err != nil {
		return false, err
	}
	if n > 0 {
		return true, nil
	}
	q := db.Model(&model.OpenApply{}).
		Where("company_id = ? AND phone_bidx = ? AND status = ?", companyID, bidx, "pending")
	if excludeApplyID > 0 {
		q = q.Where("id <> ?", excludeApplyID)
	}
	if err := q.Count(&n).Error; err != nil {
		return false, err
	}
	return n > 0, nil
}

// employeesCSV 把员工列表写成 CSV（BOM + 公式注入防护，与 statsCSV 同款）。
// 员工经 GORM 查询已触发 AfterFind 解密，字段都是明文；头像 URL 等自由文本
// 同样过 csvCell 防注入（见 stat.go 的 csvCell 注释：= + - @ 等开头的单元格
// Excel/WPS 会当公式执行）。
func employeesCSV(rows []model.Employee) ([]byte, error) {
	var buf bytes.Buffer
	buf.WriteString("\xEF\xBB\xBF") // UTF-8 BOM：没有它 Excel 双击打开中文全乱码
	w := csv.NewWriter(&buf)
	if err := w.Write([]string{
		"编号", "姓名", "职位", "手机", "手机2", "座机", "邮箱", "昵称", "状态", "头像", "创建时间",
	}); err != nil {
		return nil, err
	}
	for _, e := range rows {
		rec := []string{
			strconv.FormatInt(e.StaffID, 10),
			csvCell(e.Name),
			csvCell(e.Title),
			csvCell(e.Phone),
			csvCell(e.Phone2),
			csvCell(e.Landline),
			csvCell(e.Email),
			csvCell(e.Nickname),
			employeeStatusText(e.Status),
			csvCell(e.Avatar),
			e.CreatedAt.Format("2006-01-02 15:04:05"),
		}
		if err := w.Write(rec); err != nil {
			return nil, err
		}
	}
	w.Flush()
	// Write 的错要到 Flush 之后才在 Error() 上现形：不查就等于把
	// 「导出只剩半行」当成功交付。
	if err := w.Error(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// employeeStatusText 导出状态列与列表中文口径一致（正常/已停用）；未知原值原样保留。
func employeeStatusText(s string) string {
	switch s {
	case "enabled":
		return "正常"
	case "disabled":
		return "已停用"
	default:
		return s
	}
}

// employeeExportDisposition 下载文件名（中文走 RFC 5987 filename*，留 ASCII 兜底）。
// 文件名随筛选变化，避免「按已停用导出」的文件仍叫「员工数据_全部.csv」让人误读为全量。
func employeeExportDisposition(keyword, status string) string {
	parts := []string{"员工数据"}
	switch status {
	case "enabled":
		parts = append(parts, "正常")
	case "disabled":
		parts = append(parts, "已停用")
	}
	if strings.TrimSpace(keyword) != "" {
		parts = append(parts, "搜索结果")
	}
	if len(parts) == 1 {
		parts = append(parts, "全部")
	}
	name := strings.Join(parts, "_") + ".csv"
	return "attachment; filename=\"employees.csv\"; filename*=UTF-8''" + url.QueryEscape(name)
}

// genPassword 生成 8 位随机密码（字母+数字）。
//
// crypto/rand 取值失败**必须回传错误**：从前写成 `n, _ := rand.Int(...)`，
// 失败时 n 是 nil，下一行 n.Int64() 直接 panic 把进程打挂——
// 一次密码生成失败不该让整个服务挂掉，更不该给员工发一个可预测的密码。
// randInt 随机源的间接层：唯一目的是可测——crypto/rand 正常不会失败，
// 不注入就覆盖不到「失败时该怎么办」这条支线（从前忽略错误会直接 panic）。
var randInt = rand.Int

func genPassword() (string, error) {
	const chars = "abcdefghijkmnpqrstuvwxyz23456789"
	b := make([]byte, 8)
	for i := range b {
		n, err := randInt(rand.Reader, big.NewInt(int64(len(chars))))
		if err != nil {
			return "", fmt.Errorf("生成随机密码失败: %w", err)
		}
		b[i] = chars[n.Int64()]
	}
	return string(b), nil
}

// modifySnapshotAvatarURL 从名片修改快照 JSON 里取 avatar 并解析成端上可访问的 URL。
//
// 快照里的头像在提交时已归一成裸键（t/<cid>/...）：审核人只看到「头像：已更换」，
// 却不知道换成了什么图，等于闭着眼审批——所以列表出参要把键还原成 URL。
// 后台出参一律 PlatformOrigin（model/refs.go 头注）：后台跑在平台域名下，
// /uploads/ 同源可达；本地存储返回相对路径，小程序 assetUrl 自行拼基址，
// 云存储回绝对 URL（assetUrl 对 ^https?:// 原样返回）。
//
// 快照解析失败 / 头像为空 / 引用非法一律回空串：这里只服务于审核预览，
// 绝不能因为一条脏数据让整个审核列表挂掉。
func modifySnapshotAvatarURL(snapshot string) string {
	var patch map[string]string
	if json.Unmarshal([]byte(snapshot), &patch) != nil {
		return ""
	}
	return model.ResolveResourceRef(patch["avatar"], model.PlatformOrigin())
}
