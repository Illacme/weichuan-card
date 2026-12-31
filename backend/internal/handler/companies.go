package handler

import (
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"weichuan/internal/audit"
	"weichuan/internal/auth"
	"weichuan/internal/cattemplate"
	"weichuan/internal/industrypack"
	"weichuan/internal/license"
	"weichuan/internal/middleware"
	"weichuan/internal/model"
	"weichuan/internal/setting"
	"weichuan/internal/storage"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// defaultShortName 企业简称缺省值：企业管理里未设置简称（留空/纯空白）时，
// 侧边栏品牌名回落为「微传名片」。
const defaultShortName = "微传名片"

// resolveShortName 规整企业简称：去首尾空白；为空则回落缺省值「微传名片」。
func resolveShortName(raw string) string {
	if s := strings.TrimSpace(raw); s != "" {
		return s
	}
	return defaultShortName
}

// validLoginCode 校验登录页白标码格式：小写字母 / 数字 / 连字符，且非空。
// 仅作格式约束；唯一性在写入时另行校验（避免空串在多企业间冲突，故不依赖 DB 唯一索引）。
func validLoginCode(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		// 写成「合法即继续」而不是把三个条件取反否定：后者 staticcheck 会提
		// QF1001（could apply De Morgan's law），而展开的否定式（r < 'a' || r > 'z'）
		// 远比白名单本身难读——白名单要一眼看出「允许什么」。
		ok := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-'
		if !ok {
			return false
		}
	}
	return true
}

// reservedLoginCodes 白标码不能占用的路径名：登录链接是根路径 /<白标码>，
// 与后台页面或 nginx 服务前缀同名时链接会被静态路由 / nginx 先接走，品牌不生效。
// 与 frontend/src/utils/loginBrand.ts 的 RESERVED_LOGIN_CODES 保持同一份清单。
var reservedLoginCodes = map[string]bool{
	// SPA 顶级路径段（含只有子路由的前缀）
	"login": true, "apply": true, "employees": true, "wechat-bindings": true,
	"content-sec": true, "stats": true, "leads": true, "lead-funnel": true, "content": true,
	"companies": true, "platform": true,
	// nginx 直接处理的前缀（到不了 SPA）
	"api": true, "uploads": true, "assets": true, "theme-previews": true, "healthz": true,
}

// independentLocked 是否开启「独立版企业锁定」（后台「系统设置 → 功能开关 → independent_lock」）。
// 开启后企业管理整体只读：列表 / 管理员列表照常可查，
// 但新建企业、编辑企业、启停企业、新建企业管理员一律拒绝。
func independentLocked() bool {
	return setting.GetBool("independent_lock", false)
}

// writeLocked 企业管理「写操作」的统一门禁：锁定时返回 403 并给出明确原因。
// 放在各写接口开头而非注册期判定——锁定是运行期开关，注册期判定会导致改完还得重启。
func writeLocked(c *gin.Context) bool {
	if !independentLocked() {
		return false
	}
	c.JSON(http.StatusOK, gin.H{
		"code": 403,
		"msg":  "已开启独立版企业锁定（系统设置 independent_lock），企业管理为只读",
	})
	return true
}

// companyLicenseFilterMatch 授权状态筛选，与前端 licText/licTagType 同一口径：
// none=未配置、expired=已过期、trial=试用中、active=其余有效授权（正式/独立版/已授权）。
// 非法值一律不过滤，与 statusCond 的约定一致。
func companyLicenseFilterMatch(lic model.TenantLicense, expired bool, f string) bool {
	switch f {
	case "none":
		return lic.ID == 0
	case "expired":
		return lic.ID > 0 && expired
	case "trial":
		return lic.ID > 0 && !expired && lic.Edition == "trial"
	case "active":
		return lic.ID > 0 && !expired && lic.Edition != "trial"
	default:
		return true
	}
}

// countByCompany 批量统计「某企业下的记录数」：一次 group by 拿到所有目标企业的计数，
// 替代原先逐企业 COUNT 的 N+1 写法。ids 为空时返回空 map（不再查库）。
func countByCompany(db *gorm.DB, tableModel interface{}, ids []int64) map[int64]int64 {
	out := make(map[int64]int64, len(ids))
	if len(ids) == 0 {
		return out
	}
	var rows []struct {
		CompanyID int64 `gorm:"column:company_id"`
		Cnt       int64 `gorm:"column:cnt"`
	}
	db.Model(tableModel).
		Select("company_id, count(*) as cnt").
		Where("company_id IN ?", ids).
		Group("company_id").
		Scan(&rows)
	for _, r := range rows {
		out[r.CompanyID] = r.Cnt
	}
	return out
}

// configuredWXCompanies 批量查「已配好租户小程序凭据」的企业 id 集合：一次 IN 查询，
// 不逐行 SELECT。半配置（只填了 AppID）不算配好——取值侧 tenantWXApp 也要求成对，
// 两侧口径必须一致，否则列表显示「已配置」而生成码时仍回落全局小程序。
func configuredWXCompanies(db *gorm.DB, ids []int64) map[int64]bool {
	out := make(map[int64]bool, len(ids))
	if len(ids) == 0 {
		return out
	}
	var rows []struct {
		CompanyID int64 `gorm:"column:company_id"`
	}
	// 与 countByCompany 一样不处理 Scan 错误：表未建（迁移未执行）时退化为「全部未配置」，
	// 页面照样能打开，只是没有高亮——比整页报错好。
	db.Model(&model.CompanyWXApp{}).
		Select("company_id").
		Where("company_id IN ? AND app_id <> '' AND app_secret <> ''", ids).
		Scan(&rows)
	for _, r := range rows {
		out[r.CompanyID] = true
	}
	return out
}

// seedCategoryTemplate 给新开通的企业复制一份业绩分类模板（见 internal/cattemplate）。
//
// 三个刻意的选择：
//  1. **默认封面走内嵌素材库**：每类声明的 IconAssetID 是 assets 里的通用 icon，
//     复制成企业自己的图（与后台「素材采用」同键同 URL），干净库也有图不会裂。
//     某类配图失败只记日志、该类留空图，不中断——延续本函数一贯的宽容策略，
//     与行业包 fail-closed 不同（这里是「不选包」的兜底骨架，不该比选包更脆弱）。
//  2. **is_locked=false**：锁定是给演示租户保设计稿用的（分类不可删除）。客户要按
//     自己行业改名或删掉用不上的分类，锁死等于逼他们另建一家企业——模板的意义是
//     「有骨架可以改」，不是「必须用这八类」。
//  3. **失败只由调用方记日志、不中断事务**：分类缺了页面照样能打开（业绩页空列表），
//     不值得为它把已经建好的企业整体回滚——与三件套种子一致。
func seedCategoryTemplate(tx *gorm.DB, res storage.Resolver, refresher storage.CDNRefresher, companyID int64) error {
	for _, t := range cattemplate.Default() {
		cat := model.AchievementCategory{
			CompanyID: companyID,
			Name:      t.Name,
			Sort:      t.Sort,
			// 显式 true：模型没有 default:true tag（要能存 false），零值就是停用
			Enabled: true,
		}
		if t.IconAssetID != "" {
			icon, err := packCategoryDefaultIcon(tx, res, refresher, t.IconAssetID)
			if err != nil {
				// 宽容：素材复制失败只记日志，分类仍建（空图占位块），不连累其余七条
				log.Printf("[COMPANY][WARN] 企业 %d 分类 %q 默认封面复制失败（已跳过）：%v", companyID, t.Name, err)
			} else {
				cat.Icon = icon
			}
		}
		// 逐条 Create 而不是批量：批量时一条冲突就整批丢失，而这里每条都是独立
		// 可缺的骨架数据，坏一条不该连累其余七条。
		if err := tx.Create(&cat).Error; err != nil {
			return err
		}
	}
	return nil
}

// RegisterCompanies 注册租户（企业）管理接口——仅平台超级管理员可用
// （middleware.PlatformAdminMiddleware：登录 + role=admin + company_id=0）。
// 覆盖：企业列表 / 开通企业（可一并建企业管理员）/ 停用启用 / 企业管理员管理。
// 企业管理员（company_id>0）调用这些接口一律 403，越权改不了别家租户。
func RegisterCompanies(r *gin.Engine, db *gorm.DB, res storage.Resolver, refresher storage.CDNRefresher) {
	plat := middleware.PlatformAdminMiddleware(db)

	// 当前登录身份（前端 hydration 用：令牌在 httpOnly Cookie 中，JS 读不到 claims）
	r.GET("/api/admin/me", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		adminID := c.GetInt64("staffId")
		var a model.Admin
		if db.First(&a, "id = ?", adminID).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		companyName := ""
		companyShortName := ""
		if a.CompanyID > 0 {
			var comp model.Company
			if db.First(&comp, "id = ?", a.CompanyID).Error == nil {
				companyName = comp.Name
				companyShortName = comp.ShortName
			}
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
			"adminId":          a.ID,
			"username":         a.Username,
			"companyId":        a.CompanyID,
			"companyName":      companyName,
			"companyShortName": companyShortName,
			"isPlatform":       a.CompanyID == 0,
			// 当前账号自己绑没绑微信：小程序端免密登录靠它，后台此前完全看不到这一维
			"wechatBound":    a.WXOpenID != "",
			"wxOpenidMasked": maskOpenIDForDisplay(a.WXOpenID),
			// 当前账号是否在小程序里开过待办提醒：工作台据此显示开关状态。
			// 它不是密钥，与 wechatBound 同属「用户自己的状态」，回布尔即可。
			"todoSubscribed": a.TodoSubscribe,
			// 0099：最近一次待办提醒因 43101（未授权/配额用尽）未送达。
			// 工作台据此提示「上次未送达 · 补充授权」，不让配额静默耗尽。
			"todoNotifyFailed": a.TodoNotifyFailedAt != nil,
			// 独立版企业锁定：前端据此把「企业管理」页切为只读。
			// 后端各写接口也有 writeLocked 拦截——双保险，避免只靠前端隐藏按钮被绕过。
			"independentLock": independentLocked(),
		}})
	})

	// 企业列表（含员工数/管理员数，供平台方总览）
	//
	// 分页 + 关键字（名称/简称）+ 状态 + 复合筛选，参数见 handler/pagination.go 的文件头约定。
	// 数量统计批量 group by（固定 2 次，与页数无关）；授权 / 微信凭据 / 可升级是跨表或
	// 二进制内置版本算出的派生值，无法下推 SQL WHERE，因此先按 SQL 条件取候选集、
	// 批量算派生值、内存过滤后再分页——total 与页码都按筛后全集算，不会页内漏数据。
	// 企业数=租户数（远小于员工/访客），全量候选可控（与 /companies/options 同量级）。
	r.GET("/api/admin/companies", plat, func(c *gin.Context) {
		page, size := pageParams(c)

		q := db.Model(&model.Company{})
		if cond, args := keywordCond(c.Query("keyword"), "name", "short_name"); cond != "" {
			q = q.Where(cond, args...)
		}
		if cond, v := statusCond(c.Query("status"), "enabled", "disabled"); cond != "" {
			q = q.Where(cond, v)
		}
		// 「接入方式」与「行业包已绑/未绑」可直接下推；空 mp_mode 等同平台版。
		// pack=outdated 依赖二进制内置版本，留到派生阶段判断。
		switch c.Query("mpMode") {
		case MPModePlatform:
			q = q.Where("mp_mode <> ? OR mp_mode IS NULL OR mp_mode = ''", MPModeIndependent)
		case MPModeIndependent:
			q = q.Where("mp_mode = ?", MPModeIndependent)
		}
		packFilter := c.Query("pack")
		switch packFilter {
		case "bound":
			q = q.Where("industry_pack_code <> ''")
		case "unbound":
			q = q.Where("industry_pack_code = ''")
		}

		var comps []model.Company
		if err := q.Order("id asc").Find(&comps).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}

		ids := make([]int64, 0, len(comps))
		for _, comp := range comps {
			ids = append(ids, comp.ID)
		}
		empCnt := countByCompany(db, &model.Employee{}, ids)
		adminCnt := countByCompany(db, &model.Admin{}, ids)
		// 租户小程序凭据状态：让平台一眼看出哪些企业还缺 AppID/AppSecret
		// （缺了的企业员工生成海报码时会回落到平台小程序，需要提前发现而不是等客诉）
		wxOK := configuredWXCompanies(db, ids)
		// 存储用量与授权状态：前者是成本/计费口径，后者决定这家企业还能不能继续用
		// （试用到期 → 后台只读）。两者都必须批量取，否则列表一页 20 行就是 40 次查询。
		storeBytes := storageBytesByCompany(db, ids)
		lics := tenantLicensesByCompany(db, ids)
		now := time.Now()
		licenseFilter := c.Query("license")
		wxFilter := c.Query("wxConfigured")

		data := make([]gin.H, 0, len(comps))
		for _, comp := range comps {
			lic := lics[comp.ID]
			exp := ""
			expired := false
			if !lic.ExpiresAt.IsZero() {
				exp = lic.ExpiresAt.Format("2006-01-02")
				expired = now.After(lic.ExpiresAt)
			}
			if !companyLicenseFilterMatch(lic, expired, licenseFilter) {
				continue
			}
			wxConfigured := wxOK[comp.ID]
			if wxFilter == "true" && !wxConfigured {
				continue
			}
			if wxFilter == "false" && wxConfigured {
				continue
			}
			outdated := packVersionOutdated(comp.IndustryPackCode, comp.IndustryPackVersion)
			if packFilter == "outdated" && !outdated {
				continue
			}
			mpMode := comp.MPMode
			if mpMode == "" {
				mpMode = MPModePlatform
			}
			data = append(data, gin.H{
				"id": comp.ID, "name": comp.Name, "shortName": comp.ShortName, "status": comp.Status,
				"mpMode":             mpMode,
				"loginCode":          comp.LoginCode,
				"localMirrorEnabled": comp.LocalMirrorEnabled,
				"createdAt":          comp.CreatedAt,
				// 行业包记账（0080）：列表要能一眼看出「这家配的是哪个包、哪个版本、
				// 是不是落后于当前二进制里的版本」。outdated 与 GET .../industry-pack
				// 用同一个 packVersionOutdated 判据；不在这里 join 包名——包清单另有端点，
				// 前端拿到清单后自己映射包名是零成本的。
				"industryPackCode":     comp.IndustryPackCode,
				"industryPackVersion":  comp.IndustryPackVersion,
				"industryPackOutdated": outdated,
				"employeeCount":        empCnt[comp.ID], "adminCount": adminCnt[comp.ID],
				"wxConfigured": wxConfigured,
				// storageBytes 是「自本功能启用起累计的上传量」，不是磁盘真实占用（见 model.StorageUsage）
				"storageBytes":     storeBytes[comp.ID],
				"licenseExists":    lic.ID > 0,
				"licenseEdition":   lic.Edition,
				"licenseSeats":     lic.Seats,
				"licenseExpiresAt": exp,
				"licenseExpired":   expired,
			})
		}
		pageRows, total, page := pagedSlice(data, page, size)
		pagedOK(c, pageRows, total, page, size)
	})

	// 顶栏企业下拉专用的轻量全量接口（与上面的企业管理列表刻意分开）。
	//
	// 为什么单独开一条：/api/admin/companies 是「管理页」接口，每行还要现算
	// 员工数 / 管理员数 / 存储用量 / 授权状态，且受 maxPageSize=100 限制；
	// 拿它喂下拉既慢又会把第 101 家及之后的企业悄悄截掉（正式站朗汇正是
	// 第 101 家）。这里只查 company 表本身的四个短字段、不分页、不统计，
	// 一次列全——下拉项再 heavy 也不该让运营少看到一家企业。
	//
	// 路由顺序：静态段 options 注册在 :id 系路由之前，避免被当成企业 id 吞掉。
	// status 不传时包含停用企业：下拉需要把它标成「已停用」供平台查历史。
	r.GET("/api/admin/companies/options", plat, func(c *gin.Context) {
		q := db.Model(&model.Company{}).Select("id, name, short_name, status")
		if cond, args := keywordCond(c.Query("keyword"), "name", "short_name"); cond != "" {
			q = q.Where(cond, args...)
		}
		if cond, v := statusCond(c.Query("status"), "enabled", "disabled"); cond != "" {
			q = q.Where(cond, v)
		}
		var comps []model.Company
		if err := q.Order("id asc").Find(&comps).Error; err != nil {
			log.Printf("[COMPANY][ERROR] 企业下拉选项查询失败：%v", err)
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "加载企业列表失败"})
			return
		}
		data := make([]gin.H, 0, len(comps))
		for _, comp := range comps {
			data = append(data, gin.H{
				"id": comp.ID, "name": comp.Name,
				"shortName": comp.ShortName, "status": comp.Status,
			})
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
	})

	// 开通企业：建租户行 + 种子企业内容三件套（公司信息/简介/首页布局）；
	// 可选一并创建企业管理员（adminUsername + adminPassword）。
	// shortName（企业简称）：① 未设置时默认「微传名片」，作为 PC 后台侧边栏品牌名；
	// ② 显式填写的值同时作为公司信息简称的初始值，企业管理员登录后可在
	// 「公司信息」页继续完善（此后仅影响小程序展示）。
	r.POST("/api/admin/companies", plat, func(c *gin.Context) {
		if writeLocked(c) {
			return
		}
		var req struct {
			Name          string `json:"name"`
			ShortName     string `json:"shortName"`
			LoginCode     string `json:"loginCode"`
			AdminUsername string `json:"adminUsername"`
			AdminPassword string `json:"adminPassword"`
			// SeedCategories 是否复制业绩分类模板（八类骨架）。
			// 不传（nil）= 复制：跨行业客户拿到的是「可改可删的骨架」，比面对一个
			// 全空的业绩页更容易上手；确实一家都不要的，传 false 即可。
			// 用指针而不是 bool，是为了让「没传」和「明确不要」区分开——否则老版本
			// 客户端（不带该字段）会被当成明确不要，静默少掉分类。
			//
			// 选了行业包（IndustryPackCode 非空）时**本字段失效**：包自带分类骨架，
			// 而且包说了算——不能被 seedCategories=false 关掉，否则「选了包却没有分类」
			// 就是又一个上下不一致的状态。想关掉分类就不要选包。
			SeedCategories *bool `json:"seedCategories"`
			// IndustryPackCode 开通时套用的行业包 code（如 engineering-electrical）。
			//
			// 空 = 走原来那条路：内置八类模板 + best-effort 失败策略，行为与加这个字段前
			// 逐字一致。非空 = 包的分类/外观/文案/流程开关一次性套上，且**任一项失败整体
			// 回滚**（见 internal/handler/industry_pack.go 的文件头）。
			IndustryPackCode string `json:"industryPackCode"`
			// 新建默认平台统一版；显式传 independent 适用于开通时就走自有小程序。
			MPMode string `json:"mpMode"`
		}
		if c.ShouldBindJSON(&req) != nil || req.Name == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		mpMode, ok := normalizeMPMode(req.MPMode)
		if !ok {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "接入方式只能是 platform 或 independent"})
			return
		}
		// 登录白标码（登录页根路径 /<白标码>）：填写时才校验格式、保留名与唯一性
		if req.LoginCode != "" {
			if !validLoginCode(req.LoginCode) {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "登录白标码仅限小写字母、数字、连字符"})
				return
			}
			if reservedLoginCodes[req.LoginCode] {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "登录白标码不能与后台路径同名（如 login、companies、api）"})
				return
			}
			var cnt int64
			db.Model(&model.Company{}).Where("login_code = ?", req.LoginCode).Count(&cnt)
			if cnt > 0 {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "登录白标码已存在"})
				return
			}
		}
		// 企业管理员二选一：要么都填（建账号），要么都不填（后续再建）
		if (req.AdminUsername == "") != (req.AdminPassword == "") {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "管理员账号与密码需同时填写"})
			return
		}
		if req.AdminUsername != "" {
			var cnt int64
			db.Model(&model.Admin{}).Where("username = ?", req.AdminUsername).Count(&cnt)
			if cnt > 0 {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "管理员用户名已存在"})
				return
			}
		}
		// 行业包准入：必须在建企业**之前**判断。包不存在 / 已退役 / 依赖的功能未授权，
		// 一律直接参数错误、一家企业都不建——建完再回滚虽然也不留数据，但会白白消耗
		// 一次企业 id，日志里还会多一条「开通失败」，看起来像环境问题而不是填错了包。
		//
		// 准入用「当前生效授权」判断：企业还不存在，没有它自己的授权行可查，
		// ResolveFor 会回落到全局那份，正是这家新企业将来继承的那一份。
		var pack *industrypack.Pack
		if code := strings.TrimSpace(req.IndustryPackCode); code != "" {
			p, err := checkPackUsable(db, license.ResolveFor(c.Request.Context(), 0).HasFeature, code)
			if err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": err.Error()})
				return
			}
			pack = p
		}
		comp := model.Company{Name: req.Name, ShortName: resolveShortName(req.ShortName), LoginCode: req.LoginCode, Status: "enabled", MPMode: mpMode, CreatedAt: time.Now()}
		// 企业行 + 种子内容 + 试用授权放在**同一个事务**里。
		//
		// 为什么不各自 Create 了事：B4 的机制是「新租户靠这条试用授权行才受约束」，
		// 一旦企业建成而授权行没写成，这家企业就永远落在"不限制"那一侧——
		// 而且事后没人会知道本该有一条。宁可让这次开通整体失败、让运营重试。
		//
		// 种子内容三件套失败不中断开通：只是"开箱即用的空白模板"，缺了页面照样
		// 能打开（各自都有兜底），不值得为它整体回滚。但 error 必须接出来、提交后
		// 统一报一条 WARN——裸写不判错会让「模板没建成」变成谁都查不到的静默失败。
		//
		// catErr / seedErr 单独接出来而不是在事务里打日志：事务一旦回滚，那条 WARN
		// 就是假警报（分类其实没留下，甚至企业也没留下），排查时会被带偏。
		var catErr, seedErr error
		err := db.Transaction(func(tx *gorm.DB) error {
			if err := tx.Create(&comp).Error; err != nil {
				return err
			}
			// 简称种子取开通时显式填写的值，未填则留空——小程序顶栏回落展示企业全称，
			// 不跟随 company.short_name 的缺省值「微传名片」（两者相互独立）
			if e := tx.Create(&model.CompanyInfo{CompanyID: comp.ID, FullName: req.Name, ShortName: strings.TrimSpace(req.ShortName)}).Error; e != nil && seedErr == nil {
				seedErr = e
			}
			if e := tx.Create(&model.CompanyProfile{CompanyID: comp.ID}).Error; e != nil && seedErr == nil {
				seedErr = e
			}
			// 0076：三模块标题缺省显示。bool 无 gorm default tag（为了能存显式 false），
			// 这里必须显式给 true，否则新开通企业的小程序三个标题全被隐藏。
			//
			// 整行缺省值统一由 defaultHomeLayout 给出（不只是这三个标题）：0079 的
			// 九个开关同样是「无 tag 的 bool」，漏写任何一项都会让新企业的小程序
			// 少一整块内容（详见该函数的注释）。
			layout := defaultHomeLayout(comp.ID)
			if e := tx.Create(&layout).Error; e != nil {
				// 选了包时这一行是包的落点（外观 / 文案 / 流程开关都写它），
				// 建不出来就没法套包 → 必须整体回滚；不选包时它与三件套同属
				// 「开箱模板」，缺了页面照样能打开，保持 best-effort。
				if pack != nil {
					return e
				}
				if seedErr == nil {
					seedErr = e
				}
			}
			if pack != nil {
				// 显式选了包：fail-closed。任何一步失败都整体回滚——否则会出现
				// 「企业建了、包只套了一半、运营以为套上了」这种没人能察觉的状态。
				// 分类也由包负责，seedCategories 在包路径下不参与（见请求字段注释）。
				if err := applyIndustryPack(tx, &comp, pack, res, refresher); err != nil {
					return err
				}
			} else if req.SeedCategories == nil || *req.SeedCategories {
				// 业绩分类模板：零数据版装完后新企业一个分类都没有，企业管理员登录后
				// 业绩页是空的、小程序业绩 Tab 也渲染不出来——必须先建分类才能录案例。
				catErr = seedCategoryTemplate(tx, res, refresher, comp.ID)
			}
			// 试用授权：license_trial_enabled=false 时是 no-op（回到"不限制"的老行为）
			return license.CreateTrialLicense(tx, comp.ID)
		})
		if err != nil {
			log.Printf("[COMPANY][ERROR] 开通企业失败（已回滚）：%v", err)
			msg := "创建失败"
			if pack != nil {
				// 包路径下把真实原因回给运营：回滚了，所以改完重试即可，
				// 不必让运营去猜「创建失败」是环境问题还是包的问题。
				msg = "行业包应用失败，已回滚未创建企业：" + err.Error()
			}
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
			return
		}
		if seedErr != nil {
			// 企业已建成、只是开箱模板不全，运营补建即可；不回滚、不影响开通结果。
			log.Printf("[COMPANY][WARN] 企业 %d 开箱模板写入失败（已跳过）：%v", comp.ID, seedErr)
		}
		if catErr != nil {
			// 提交之后再报：企业已建成，只是分类不全，运营补建即可（业绩页能正常打开）
			log.Printf("[COMPANY][WARN] 企业 %d 业绩分类模板复制失败（已跳过）：%v", comp.ID, catErr)
		}
		if req.AdminUsername != "" {
			hash, hashErr := auth.HashPassword(req.AdminPassword)
			if hashErr != nil {
				// 口令超 72 字节时 bcrypt 报错。此时企业已建成，但绝不能拿空哈希
				// 建一个永远登不上的账号——按「管理员创建失败」如实回，运营用
				// 「重置企业管理员密码」重设即可。
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业已创建，但管理员密码过长（最多 72 字节），请缩短后用「重置企业管理员密码」设置"})
				return
			}
			if err := db.Create(&model.Admin{CompanyID: comp.ID, Username: req.AdminUsername, PasswordHash: hash}).Error; err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业已创建，但管理员创建失败，请重试或手动添加"})
				return
			}
		}
		// 审计：按包开通单独记一个动作。混进 company.create 会丢掉「按哪个包开的」
		// 这个关键事实——出客诉时先要回答的就是「这家当初是套的什么包」。
		entry := audit.Entry{
			Action: audit.ActionCompanyCreate, TargetType: "company", TargetID: strconv.FormatInt(comp.ID, 10),
			Detail: map[string]any{"name": comp.Name, "admin": req.AdminUsername},
		}
		data := gin.H{"id": comp.ID, "name": comp.Name, "shortName": comp.ShortName, "mpMode": comp.MPMode}
		if pack != nil {
			entry.Action = audit.ActionCompanyCreateWithPack
			entry.Detail["industryPackCode"] = pack.Code
			entry.Detail["industryPackVersion"] = pack.Version
			data["industryPackCode"] = pack.Code
			data["industryPackVersion"] = pack.Version
		}
		audit.Record(db, c, entry)
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
	})

	// 编辑企业（名称 / 简称）：只改 company 表本身。
	// 简称改后同步侧边栏品牌名（未设置/清空则回落缺省值「微传名片」），但不回写公司信息的简称——
	// 公司信息里的简称是企业管理员在「公司信息」页维护的小程序展示值，两者相互独立。
	r.PUT("/api/admin/companies/:id", plat, func(c *gin.Context) {
		if writeLocked(c) {
			return
		}
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var req struct {
			Name      string `json:"name"`
			ShortName string `json:"shortName"`
			LoginCode string `json:"loginCode"`
			// 指针：老客户端不带该字段时保持原值，不能被当成「关闭镜像」。
			LocalMirrorEnabled *bool `json:"localMirrorEnabled"`
		}
		if c.ShouldBindJSON(&req) != nil || req.Name == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		// 登录白标码（登录页根路径 /<白标码>）：填写时校验格式、保留名与唯一性（排除自身）；
		// 留空表示清除该企业的白标码（登录页回落全局品牌）
		if req.LoginCode != "" {
			if !validLoginCode(req.LoginCode) {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "登录白标码仅限小写字母、数字、连字符"})
				return
			}
			if reservedLoginCodes[req.LoginCode] {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "登录白标码不能与后台路径同名（如 login、companies、api）"})
				return
			}
			var cnt int64
			db.Model(&model.Company{}).Where("login_code = ? AND id <> ?", req.LoginCode, id).Count(&cnt)
			if cnt > 0 {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "登录白标码已存在"})
				return
			}
		}
		// 存在性单独查，UPDATE 只判 .Error：MySQL 对「值没变」的更新返回 0 行，
		// 用 RowsAffected 当「未找到」会误报；只判 RowsAffected 又会吞掉写库错误。
		var cnt int64
		if err := db.Model(&model.Company{}).Where("id = ?", id).Count(&cnt).Error; err != nil {
			dbWriteFailed(c, "更新企业（查目标）", "操作失败，请稍后重试", err)
			return
		}
		if cnt == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		updates := map[string]interface{}{
			"name": req.Name, "short_name": resolveShortName(req.ShortName), "login_code": req.LoginCode,
		}
		if req.LocalMirrorEnabled != nil {
			updates["local_mirror_enabled"] = *req.LocalMirrorEnabled
		}
		if err := db.Model(&model.Company{}).Where("id = ?", id).Updates(updates).Error; err != nil {
			dbWriteFailed(c, "更新企业", "保存失败，请稍后重试", err)
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionCompanyUpdate, TargetType: "company", TargetID: strconv.FormatInt(id, 10),
			Detail: map[string]any{"name": req.Name, "shortName": req.ShortName, "loginCode": req.LoginCode, "localMirrorEnabled": req.LocalMirrorEnabled},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// 切换企业小程序接入方式（迁移 0087）。
	// 这是显式动作，不靠「有没有填 AppID」隐式推断——那正是企业管理页长出
	// 一堆平台版用不到按钮的根因。切回 platform 前必须先清空成对凭据，
	// 避免界面按平台版隐藏入口、运行期却仍用企业 AppID 生成码。
	r.PUT("/api/admin/companies/:id/mp-mode", plat, func(c *gin.Context) {
		if writeLocked(c) {
			return
		}
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var req struct {
			MPMode string `json:"mpMode"`
			// 从 independent 切回 platform 时，必须显式确认删除该企业的
			// 自有小程序凭据；不传/false 一律拒绝，避免误清生产凭据。
			ClearCredentials bool `json:"clearCredentials"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		mode, ok := normalizeMPMode(req.MPMode)
		if !ok {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "接入方式只能是 platform 或 independent"})
			return
		}
		var cnt int64
		if err := db.Model(&model.Company{}).Where("id = ?", id).Count(&cnt).Error; err != nil {
			dbWriteFailed(c, "切换接入方式（查目标）", "操作失败，请稍后重试", err)
			return
		}
		if cnt == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		cleared := false
		if mode == MPModePlatform && wxCredentialsConfigured(db, id) {
			if !req.ClearCredentials {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "该企业仍配置了自有小程序凭据；确认切回平台版请带 clearCredentials=true"})
				return
			}
			if err := db.Where("company_id = ?", id).Delete(&model.CompanyWXApp{}).Error; err != nil {
				dbWriteFailed(c, "切换接入方式（清理凭据）", "保存失败，请稍后重试", err)
				return
			}
			clearWXAppCache(id)
			cleared = true
		}
		if err := db.Model(&model.Company{}).Where("id = ?", id).Update("mp_mode", mode).Error; err != nil {
			dbWriteFailed(c, "切换接入方式", "保存失败，请稍后重试", err)
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionCompanyUpdate, TargetType: "company", TargetID: strconv.FormatInt(id, 10),
			Detail: map[string]any{"mpMode": mode, "credentialsCleared": cleared},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// 停用 / 启用企业（停用后该企业的管理员与员工均不能登录）
	r.POST("/api/admin/companies/:id/status", plat, func(c *gin.Context) {
		if writeLocked(c) {
			return
		}
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var req struct {
			Status string `json:"status"`
		}
		if c.ShouldBindJSON(&req) != nil || (req.Status != "enabled" && req.Status != "disabled") {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var cnt int64
		if err := db.Model(&model.Company{}).Where("id = ?", id).Count(&cnt).Error; err != nil {
			dbWriteFailed(c, "更新企业状态（查目标）", "操作失败，请稍后重试", err)
			return
		}
		if cnt == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到"})
			return
		}
		if err := db.Model(&model.Company{}).Where("id = ?", id).
			Update("status", req.Status).Error; err != nil {
			dbWriteFailed(c, "更新企业状态", "操作失败，请稍后重试", err)
			return
		}
		// 门户可见企业列表强制 status=enabled 且可挂 CDN 缓存；停用/启用后立即递增
		// 公开缓存版本，端上下次请求带新 ?cv=N 绕过旧副本，不必等 TTL 到期。
		if _, err := setting.Bump(setting.KeyPublicCacheVersion); err != nil {
			log.Printf("[COMPANY][ERROR] 企业状态变更后刷新公开缓存版本失败：%v", err)
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionCompanyStatus, TargetType: "company", TargetID: strconv.FormatInt(id, 10),
			Detail: map[string]any{"status": req.Status},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	// 企业管理员列表
	r.GET("/api/admin/companies/:id/admins", plat, func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var list []model.Admin
		db.Where("company_id = ?", id).Order("id asc").Find(&list)
		data := make([]gin.H, 0, len(list))
		for _, a := range list {
			data = append(data, withWechatBinding(gin.H{
				"id": a.ID, "username": a.Username, "createdAt": a.CreatedAt,
			}, a.WXOpenID))
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
	})

	// 新增企业管理员
	r.POST("/api/admin/companies/:id/admins", plat, func(c *gin.Context) {
		if writeLocked(c) {
			return
		}
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var req struct {
			Username string `json:"username"`
			Password string `json:"password"`
		}
		if c.ShouldBindJSON(&req) != nil || req.Username == "" || req.Password == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		var comp model.Company
		if db.First(&comp, "id = ?", id).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业不存在"})
			return
		}
		var cnt int64
		db.Model(&model.Admin{}).Where("username = ?", req.Username).Count(&cnt)
		if cnt > 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "用户名已存在"})
			return
		}
		hash, hashErr := auth.HashPassword(req.Password)
		if hashErr != nil {
			// 同 admins.go：空哈希会建出永远登不上的账号，必须显式失败。
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "密码过长（最多 72 字节），请缩短后重试"})
			return
		}
		a := model.Admin{CompanyID: id, Username: req.Username, PasswordHash: hash}
		if err := db.Create(&a).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "创建失败"})
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionCompanyAdminAdd, TargetType: "admin", TargetID: strconv.FormatInt(a.ID, 10),
			Detail: map[string]any{"username": a.Username, "companyId": id},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"id": a.ID, "username": a.Username}})
	})

	// 平台超管重置企业管理员密码：生成初始密码返回（与员工重置同语义），
	// 同时自增安全戳令其所有旧会话失效。仅平台超管可调（plat 中间件保证 company_id=0）。
	r.POST("/api/admin/companies/:id/admins/:aid/reset-password", plat, func(c *gin.Context) {
		if writeLocked(c) {
			return
		}
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		aid, _ := strconv.ParseInt(c.Param("aid"), 10, 64)
		var a model.Admin
		// 按「company_id + id」双约束定位：路径自洽，顺带防止错配企业误改他人账号
		if db.Where("id = ? AND company_id = ?", aid, id).First(&a).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "管理员不存在"})
			return
		}
		pwd, err := genPassword()
		if err != nil {
			// 与 apply.go 同口径：随机数失败的底层错误可能带出运行环境细节，
			// 只落服务端日志，客户端给可重试的固定文案。
			log.Printf("[COMPANY][ERROR] 生成初始密码失败 path=%s err=%v", c.FullPath(), err)
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "生成初始密码失败，请稍后重试"})
			return
		}
		hash, err := auth.HashPassword(pwd)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "密码加密失败"})
			return
		}
		// 安全戳自增 → 该账号所有已签发令牌立即失效
		res := db.Model(&a).Updates(map[string]interface{}{
			"password_hash": hash, "token_version": a.TokenVersion + 1,
		})
		if res.Error != nil {
			dbWriteFailed(c, "重置企业管理员密码", "重置失败，请稍后重试", res.Error)
			return
		}
		// 审计只记「给谁重置了」，绝不记新密码
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionCompanyAdminReset, TargetType: "admin", TargetID: strconv.FormatInt(a.ID, 10),
			Detail: map[string]any{"username": a.Username, "companyId": id},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "initialPassword": pwd})
	})
}
