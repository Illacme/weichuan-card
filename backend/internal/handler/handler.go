package handler

import (
	"encoding/json"
	"log"
	"net/http"
	"strconv"
	"strings"

	"weichuan/internal/license"
	"weichuan/internal/model"
	"weichuan/internal/mptemplate"
	"weichuan/internal/pii"
	"weichuan/internal/repository"
	"weichuan/internal/stylepreset"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// New 构建 Gin 引擎并注册首页相关路由。
// 注意：用 gin.New() + 显式 Recovery，而非 gin.Default()——Default 自带的 Logger
// 会与 middleware.AccessLog 重复输出；访问日志统一由调用方（main / devserver）
// 挂 RequestID + AccessLog 中间件，格式见 middleware/observability.go。
func New(db *gorm.DB) *gin.Engine {
	r := gin.New()
	r.Use(gin.Recovery())
	// 授权强制层（Phase 2）：把启动期解析出的授权落到运行期——
	// 过期降级只读、新建员工超席位拒建。未解析授权时全部放行，等价于现状。
	r.Use(EnforceLicense(db))

	// 健康检查：按「存活 / 就绪」分离，根路径只做索引页。
	//
	//   GET /healthz/live   存活探针：进程能响应就 200，不碰任何外部依赖
	//   GET /healthz/ready  就绪探针：SELECT 1 探 DB，不可达返回 503
	//   GET /healthz[/]     索引页：列出上面两个端点，恒 200，不做健康判断
	//
	// 为什么要拆（这不只是「更规范」，是线上事故的直接产物）：
	//
	//  1) 语义混用会引发重启风暴。此前只有一个 /healthz，既当存活探针又查 DB。
	//     若被 K8s liveness 使用，DB 抖动一次就判定进程死亡 → 重启 → 新进程起来
	//     DB 仍不可用 → 再判死 → 循环。K8s 官方文档明确要求 liveness 不检查
	//     外部依赖。拆开后：liveness 只看进程，readiness 才看 DB。
	//
	//  2) 根路径必须同时注册带斜杠与不带斜杠两种形态，否则会与 Nginx 形成
	//     301 死循环。Nginx 把「以 / 结尾的 location」当目录建模，请求 /healthz
	//     会被内建的 auto_redirect 301 到 /healthz/；若 Gin 没注册 /healthz/，
	//     它又按 RedirectTrailingSlash 301 回 /healthz —— 两边互踢，直到浏览器
	//     放弃并报 ERR_TOO_MANY_REDIRECTS。线上真实发生过。
	//
	//  3) 子端点（/healthz/live、/healthz/ready）天然免疫上面这个循环：它们的
	//     路径比 Nginx 的反代前缀 /healthz/ 长，不是「父路径」，不触发
	//     auto_redirect。这也是推荐监控改用子端点的原因。
	//
	// HEAD 必须单独注册：Gin 不会用 GET 的处理器兜住 HEAD，不注册就 404，
	// 而多数监控探针用 HEAD。
	healthzLive := func(c *gin.Context) {
		// 存活探针：只确认进程能响应 HTTP。不查 DB、不查磁盘、不查任何依赖——
		// 依赖故障时重启进程没有任何帮助，只会放大故障。
		c.JSON(http.StatusOK, gin.H{"status": "ok"})
	}
	healthzReady := func(c *gin.Context) {
		// 就绪探针：DB 不可达即 503，让负载均衡把本实例摘出去，等 DB 恢复再放回。
		// 进程本身是健康的，所以这里不涉及重启，只是暂时不接流量。
		if err := db.Exec("SELECT 1").Error; err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{
				"status": "degraded",
				"db":     "down",
				"error":  err.Error(),
			})
			return
		}
		c.JSON(http.StatusOK, gin.H{"status": "ok", "db": "up"})
	}
	healthzRoot := func(c *gin.Context) {
		// 纯索引页：只列出可用端点，不做任何健康判断，**恒返回 200**。
		//
		// ⚠️ 这不是探针，不要拿它做告警——DB 挂了它照样 200。
		//    存活看 /healthz/live，就绪看 /healthz/ready。
		//
		// 保留根路径不是为了兼容，是两个实际用途：
		//  1) 发现：人手 curl 或运维排查时先打根路径，一眼看到该用哪个子端点，
		//     不用翻文档；
		//  2) 兜底：Nginx 对「以 / 结尾的 location」有内建 auto_redirect，会把
		//     /healthz 301 到 /healthz/。这里必须有个 200 的处理器接住，
		//     否则与 Gin 的 RedirectTrailingSlash 互踢成死循环。
		c.JSON(http.StatusOK, gin.H{
			"status":     "ok",
			"configured": true,
			"endpoints": gin.H{
				"live":  "/healthz/live",
				"ready": "/healthz/ready",
			},
		})
	}
	for _, rt := range []struct {
		path string
		h    gin.HandlerFunc
	}{
		{"/healthz", healthzRoot},
		{"/healthz/", healthzRoot},
		{"/healthz/live", healthzLive},
		{"/healthz/ready", healthzReady},
	} {
		r.GET(rt.path, rt.h)
		r.HEAD(rt.path, rt.h)
	}

	// 聚合名片（员工 + 企业 + 简介）
	r.GET("/api/card", func(c *gin.Context) {
		staffID, _ := strconv.ParseInt(c.Query("staffId"), 10, 64)
		e, ci, cp, err := repository.GetCard(db, staffID)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "员工不存在"})
			return
		}
		if e.Status == "disabled" {
			c.JSON(http.StatusOK, gin.H{"code": 2, "msg": "该员工名片已停用"})
			return
		}
		// video_source 是后加列，历史行是空串；归一成 none，免得每个消费端各写一遍兜底
		if cp.VideoSource == "" {
			cp.VideoSource = model.VideoSourceNone
		}
		// 字号列同为后加；空串/脏值归一成 large（基线字号），端上 class 绑定才不会落空
		cp.IntroFontScale = model.NormalizeIntroFontScale(cp.IntroFontScale)
		// 公司名档位同理：端上要靠它不是 hidden 才决定渲不渲染这一行；
		// 漏归一会让历史空串在端上按「非 hidden」显示——恰好等于缺省，但脏值就直接落空。
		ci.CompanyNameScale = model.NormalizeCompanyNameScale(ci.CompanyNameScale)
		// 公开只读，且**只按 staffId 决定内容**（没有登录态、没有访客相关字段），
		// 所以可以交给边缘短缓存：访客打开名片要 4 个接口并发，每次回源都要付一次
		// 回源往返；短缓存（默认关闭，显式开启后 TTL 后台可调）能把「同一个员工的名片被反复打开」这部分回源全挡掉。
		// 停用 / 不存在两支（code=1/2）**不设头**——错误响应不能被缓存。
		// 出参侧按租户选 origin（第六十九轮）：/api/card 只按 staffId 定位，
		// 租户必须取自员工归属 e.CompanyID —— 绝不能读 ?companyId=，那是别的
		// 接口的参数、访客可以随手改，读了就是跨租户串号。平台对象（p/）与
		// 历史无前缀裸键仍走平台入口，见 storage.ResolveRefForTenant。
		// 必须在发缓存头之前完成，否则边缘会缓存旧形态。
		origin := publicOriginFor(e.CompanyID)
		e.ResolveRefs(origin)
		ci.ResolveRefs(origin)
		cp.ResolveRefs(origin)
		// P2 动态字段：只下发当前员工可见且有值的字段（企业字段所有员工共享，
		// 员工字段按 staffId 取）。读失败不阻断名片主链路，publicCardFields 内部
		// 记日志并退回空数组——端上不会为缺失字段渲染一块空白。
		fields := publicCardFields(db, e.CompanyID, staffID)
		// 0096：员工端有限自助的生效覆盖（整体风格 / 名片卡背景）。无覆盖或企业未开启
		// 时不带这个键，旧端 / 存量行为零变化。放在 /api/card 而不是 /api/home-layout：
		// 后者按企业缓存（同企业所有员工共享同一 URL），按员工变化的覆盖不能进那份缓存。
		cardStyle := effectiveCardStyle(c, db, staffID, e.CompanyID, origin)
		// 0116：企业级转发标题模板随 /api/card 根级下发（海报页要拼转发标题，但那一页只打
		// /api/card 等几个接口、且更认 staffId 而不是粘滞 companyId）。它只按企业取值、
		// 同企业所有员工相同，放进按 staffId 缓存的响应不会出现同一 URL 两种值。
		// 空串 = 端上用内置默认模板。
		var shareHL model.HomeLayout
		shareTitleTemplate := ""
		if res := db.Select("share_title_template").Limit(1).Find(&shareHL, "company_id = ?", e.CompanyID); res.Error == nil && res.RowsAffected > 0 {
			shareTitleTemplate = model.NormalizeShareTitleTemplate(shareHL.ShareTitleTemplate)
		}
		cdnCache(c)
		resp := gin.H{
			"code": 0, "employee": e, "company": ci, "profile": cp, "fields": fields,
			"shareTitleTemplate": shareTitleTemplate,
		}
		if cardStyle != nil {
			resp["cardStyle"] = cardStyle
		}
		c.JSON(http.StatusOK, resp)
	})

	// 企业公开信息（多租户分发用）：小程序申请页展示「申请目标企业」、
	// 企业独立版部署时自检配置。companyId 缺省落朗汇；企业不存在/停用返回 code=1。
	r.GET("/api/company", func(c *gin.Context) {
		cid, ok := publicCompanyID(c, db)
		if !ok {
			return
		}
		// 按该企业此刻的实况选出参 origin（未配置 / 开关 off 时退化为平台统一入口）。
		origin := publicOriginFor(cid)
		var comp model.Company
		if db.First(&comp, "id = ?", cid).Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业不存在"})
			return
		}
		var ci model.CompanyInfo
		db.First(&ci, "company_id = ?", cid)
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
			"id": comp.ID, "name": comp.Name, "status": comp.Status,
			"shortName": ci.ShortName, "logo": model.ResolveResourceRef(ci.Logo, origin),
			// 0113：独立版「我的」页企业门面副标题，企业未配置时回落默认文案。
			"orgTagline": model.EffectiveMPOrgTagline(ci.MPOrgTagline),
		}})
	})

	// 企业门户 / 员工团队名单（企业全员）：企业门户页（pages/company-card）与
	// 员工内部页「团队成员」（pages/team/team）共用同一个数据源。
	//
	// 一次请求同时下发企业门面（company：名称 / LOGO / 电话 / 地址 / 简介 / 视频）
	// 与员工名单（data），门户页首屏一次往返画完。
	//
	// 两种口径（0114）：
	//   - 匿名访客：名单受「门户员工名片墙」开关（show_team_wall）约束——开着照常下发，
	//     关着只回门面字段（data 空 / total 0），避免绕过门户页直接调接口拿全员名录；
	//   - 员工令牌（Authorization: Bearer empToken，本企业在职员工）：始终下发全员名单，
	//     不受门户开关影响——员工端「我的 → 团队成员」由员工级授权（ShowTeamEntry）单独控制。
	//   回包字段 viewerIsStaff 告诉端上这次是哪一种口径（team 页据此把匿名访客送回门户页）。
	//
	// **只输出白名单字段**（staffId / name / title / avatar）：model.Employee 上还挂着
	// Phone / Phone2 / Email / Landline / OpenID，把结构体直接序列化给公开接口，
	// 等于把全员手机号交给任何扫过码的人。这里的 gin.H 是刻意的，不要"简化"成直接返回 list。
	//
	// 分页与搜索（2026-10-30）：?page= &size= &keyword=
	//   - size 缺省取 MaxTeamList(300)，与改造前「一次最多 300」的行为一致，
	//     老版本小程序不带参数时表现不变；
	//   - 新端固定传 size=60 做滚动加载；
	//   - 回包新增 page / size / hasMore / keyword，total 仍是**匹配总数**
	//     （不是当前页条数）——端上要靠它显示「共 N 位同事」与「还有更多」。
	r.GET("/api/team", func(c *gin.Context) {
		cid, ok := publicCompanyID(c, db)
		if !ok {
			return
		}
		// 按该企业此刻的实况选出参 origin（未配置 / 开关 off 时退化为平台统一入口）。
		origin := publicOriginFor(cid)
		page := atoiDefault(c.Query("page"), 1)
		// size 缺省取 MaxTeamList(300)：改造前这个接口一次最多给 300，
		// 老版本小程序不带参数时行为保持不变；新端固定传 size=60 做滚动加载。
		// 超上限一律夹回 300——不夹的话一个 size=100000 就能把响应体拉爆。
		size := atoiDefault(c.Query("size"), repository.MaxTeamList)
		if size <= 0 || size > repository.MaxTeamList {
			size = repository.MaxTeamList
		}
		keyword := strings.TrimSpace(c.Query("keyword"))
		// 0094 + 0114：门户员工名片墙开关（按企业，缺省显示）。它管「企业门户页
		// 是否对匿名访客露出员工名单」：开着照常下发；关着时匿名访客只拿到门面字段，
		// 名单不下发（company-card 同时按 showTeamWall 收起整块宫格）。
		// 员工令牌放行：员工从「我的 → 团队成员」进员工内部页要能看到全员，
		// 那是员工级授权（ShowTeamEntry）的范围，跟门户开关无关。
		// 用 Limit(1).Find 的正常三态：查不到配置行（0094 之前建的老企业、从未保存过
		// 首页布局）即按历史默认 true 处理，不打 gorm First 日志；0115 起新企业开通时
		// 由 defaultHomeLayout 显式建行写 false，所以不会走到这个回落。
		var hlRow model.HomeLayout
		showTeamWall := true
		showLeadEntry := true
		leadPromiseDays := 0
		portalLeadTarget := model.PortalLeadTargetAdmin
		portalLeadStaffID := int64(0)
		// 0125：门户页专属门面；无布局行时按 DefaultPortalFace 回落，零突变。
		portalFace := model.DefaultPortalFace()
		if res := db.Select("show_team_wall, share_title_template, show_lead_entry, lead_promise_days, lead_entry_title, portal_lead_target, portal_lead_staff_id, portal_hero, portal_hero_mask, portal_headline, portal_show_contact, portal_show_tel, portal_show_address, portal_show_intro, portal_show_honors, portal_show_honors_title, portal_honors_title, portal_show_projects, portal_show_projects_title, portal_projects_title, portal_show_services, portal_show_services_title, portal_services_title, portal_show_staff_title, portal_staff_title, portal_show_project_categories, portal_show_categories, portal_show_categories_title, portal_categories_title, portal_show_showcase, portal_order").Limit(1).Find(&hlRow, "company_id = ?", cid); res.Error == nil && res.RowsAffected > 0 {
			showTeamWall = hlRow.ShowTeamWall
			showLeadEntry = hlRow.ShowLeadEntry
			leadPromiseDays = model.ClampLeadPromiseDays(hlRow.LeadPromiseDays)
			if t := model.NormalizePortalLeadTarget(hlRow.PortalLeadTarget); t != "" {
				portalLeadTarget = t
			}
			portalLeadStaffID = hlRow.PortalLeadStaffID
			portalFace = gin.H{
				"hero":                  model.ResolveResourceRef(hlRow.PortalHero, publicOriginFor(cid)),
				"heroMask":              model.ClampPortalHeroMask(hlRow.PortalHeroMask),
				"headline":              hlRow.PortalHeadline,
				"showContact":           hlRow.PortalShowTel && hlRow.PortalShowAddress,
				"showTel":               hlRow.PortalShowTel,
				"showAddress":           hlRow.PortalShowAddress,
				"showIntro":             hlRow.PortalShowIntro,
				"showHonors":            hlRow.PortalShowHonors,
				"showHonorsTitle":       hlRow.PortalShowHonorsTitle,
				"honorsTitle":           normalizeModuleTitle(hlRow.PortalHonorsTitle),
				"showProjects":          hlRow.PortalShowProjects,
				"showProjectsTitle":     hlRow.PortalShowProjectsTitle,
				"projectsTitle":         normalizeModuleTitle(hlRow.PortalProjectsTitle),
				"showProjectCategories": hlRow.PortalShowProjectCategories,
				"showCategories":        hlRow.PortalShowCategories,
				"showCategoriesTitle":   hlRow.PortalShowCategoriesTitle,
				"categoriesTitle":       normalizeModuleTitle(hlRow.PortalCategoriesTitle),
				"showServices":          hlRow.PortalShowServices,
				"showServicesTitle":     hlRow.PortalShowServicesTitle,
				"servicesTitle":         normalizeModuleTitle(hlRow.PortalServicesTitle),
				"showStaffTitle":        hlRow.PortalShowStaffTitle,
				"staffTitle":            normalizeModuleTitle(hlRow.PortalStaffTitle),
				"showShowcase":          hlRow.PortalShowProjects && hlRow.PortalShowServices,
				"blocks":                model.ResolvePortalBlocks(hlRow.PortalOrder),
			}
		}
		leadEntryTitle := normalizeModuleTitle(hlRow.LeadEntryTitle)
		// 0116：转发标题模板随 /api/team.company 一并下发：门户页与团队成员页本来就打这一趟，
		// 不额外多一次请求；空串 = 端上用内置默认模板。
		shareTitleTemplate := model.NormalizeShareTitleTemplate(hlRow.ShareTitleTemplate)
		staffViewer := teamViewerIsStaff(c, db, cid)
		list := []model.Employee{}
		var total int64
		effPage := page
		if staffViewer || showTeamWall {
			var err error
			list, total, effPage, err = repository.ListTeamPage(db, cid, keyword, page, size)
			if err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
				return
			}
		}
		data := make([]gin.H, 0, len(list))
		for _, e := range list {
			data = append(data, gin.H{
				"staffId": e.StaffID,
				"name":    e.Name,
				"title":   e.Title,
				"avatar":  model.ResolveResourceRef(e.Avatar, origin),
			})
		}
		// 企业名 / LOGO 一起下发：名片墙顶部要画公司抬头，分两次请求会让首屏
		// 先闪一下空标题再补上。
		// id 用请求解析出的 cid 而不是 ci.CompanyID：企业信息还没填的新企业
		// 根本没有 company_infos 行，此时 ci 是零值，CompanyID 会是 0——
		// 端上拿 0 去拼「点某人」的 companyId 就会把访客带到别家。
		var ci model.CompanyInfo
		db.First(&ci, "company_id = ?", cid)
		// 简称 / 全称回退：白名单里刚开通的空企业只有 company 基础行、没有
		// company_infos 扩展行，ci 两字段都空会让端上把大字回落到产品名「微传名片」，
		// 和顶栏导航标题重复（2026-12-22 真机反馈）。口径与门户接口
		// /api/public/portal-companies 一致：ci 有真值以 ci 为准，缺行才回退基础行。
		shortName, fullName := ci.ShortName, ci.FullName
		if shortName == "" {
			var comp model.Company
			if db.First(&comp, "id = ?", cid).Error == nil {
				shortName, fullName = comp.ShortName, comp.Name
			}
		} else if fullName == "" {
			var comp model.Company
			if db.First(&comp, "id = ?", cid).Error == nil {
				fullName = comp.Name
			}
		}
		// 落地页策略（谁来决定裸启动去哪个页面）：企业可以在后台选「企业门户页」或
		// 「直接进某个员工的名片」，见 handler/mp_entry.go。端上拿到 entry 后若为
		// staff 就 reLaunch 到该员工名片；否则留在企业门户页。
		//
		// **这里刻意不设 Cache-Control**：其它公开内容接口都挂了 cdnCache(c)，
		// 但这一条是路由决策——管理员改完设置立刻扫码验证，若被缓存，
		// 他会以为设置没生效，然后反复改、反复验，越查越乱。
		entryMode, entryStaffID := resolveMPEntry(db, cid)
		// 企业名片页（pages/company-card）与名片墙共用本接口：顺带下发
		// 企业电话 / 地址 / 简介 / 视频门面字段，一次往返即可画完企业名片，
		// 不多打一个接口。视频字段与 /api/card.profile 同源（company_profiles），
		// 必须先 ResolveRefs 再出参，否则本地存储的相对路径在小程序里裂图。
		var cp model.CompanyProfile
		db.First(&cp, "company_id = ?", cid)
		if cp.VideoSource == "" {
			cp.VideoSource = model.VideoSourceNone
		}
		cp.ResolveRefs(publicOriginFor(cid))
		// 0124：企业门户页留资入口。承接方由管理员在「企业门面」明确配置：
		//   - admin：线索只进管理员待办与后台「访客线索」，不派给任何员工（staffId=0）；
		//   - staff：线索派给 portal_lead_staff_id 指定的本企业在职员工。
		// 指定员工不存在 / 已停用时干脆不下发入口：既不造无主线索，也不偷偷改派给
		// 另一位员工。只出承接人姓名 / 职位，不带手机号等 PII。
		var leadEntry gin.H
		if showLeadEntry {
			var receiver model.Employee
			found := false
			if portalLeadTarget == model.PortalLeadTargetStaff && portalLeadStaffID > 0 {
				if err := db.Select("staff_id, name, title").First(&receiver,
					"staff_id = ? AND company_id = ? AND status = ?", portalLeadStaffID, cid, "enabled").Error; err == nil {
					found = true
				}
			}
			if portalLeadTarget == model.PortalLeadTargetAdmin || found {
				leadEntry = gin.H{
					"target": portalLeadTarget, "staffId": int64(0),
					"promiseDays": leadPromiseDays, "entryTitle": leadEntryTitle,
				}
				if found {
					leadEntry["staffId"] = receiver.StaffID
					leadEntry["name"] = receiver.Name
					leadEntry["title"] = receiver.Title
				}
			}
		}
		c.JSON(http.StatusOK, gin.H{
			"code": 0,
			"company": gin.H{
				"id": cid, "fullName": fullName,
				"shortName": shortName, "logo": model.ResolveResourceRef(ci.Logo, origin),
				"tel": ci.Tel, "address": ci.Address, "introText": cp.IntroText,
				// 0116：企业级转发标题模板（空串 = 端上用内置默认模板）
				"shareTitleTemplate": shareTitleTemplate,
				"video": gin.H{
					"videoSource": cp.VideoSource,
					"cover":       cp.Cover,
					"videoUrl":    cp.VideoURL,
					"backupUrl":   cp.VideoBackupURL,
					"fallback":    cp.VideoFallbackURL,
					"autoplay":    cp.VideoAutoplay,
					"feedId":      cp.VideoFeedID,
					"feedToken":   cp.VideoFeedToken,
					"channelId":   cp.VideoChannelID,
					"playMode":    model.NormalizeVideoChannelPlayMode(cp.VideoChannelPlayMode),
					"vid":         cp.VideoVid,
				},
			},
			"entry":         gin.H{"mode": entryMode, "staffId": entryStaffID},
			"showTeamWall":  showTeamWall,
			"leadEntry":     leadEntry,
			"portalFace":    portalFace,
			"viewerIsStaff": staffViewer,
			"data":          data, "total": total,
			// 分页元信息：hasMore 由端上决定「要不要显示加载更多 / 查看全部」，
			// 不要让它自己用 total 与已加载条数去推——搜索场景下 total 是匹配总数，
			// 而 data 是当前页，两者相减会得出错误的剩余数。
			"page": effPage, "size": size,
			"hasMore": effPage*size < int(total),
			"keyword": keyword,
		})
	})

	// 经典业绩：分类 + 精选项目（按租户：?companyId= 缺省朗汇）
	r.GET("/api/achievements", func(c *gin.Context) {
		cid, ok := publicCompanyID(c, db)
		if !ok {
			return
		}
		// 按该企业此刻的实况选出参 origin（未配置 / 开关 off 时退化为平台统一入口）。
		origin := publicOriginFor(cid)
		cats, featured, err := repository.GetAchievements(db, cid)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		// 出参侧资源引用解析（多租户自有存储 P0b）：category.icon / projectCase.cover
		// 经 ResolveRefs 零行为变更；必须在发缓存头之前完成。
		for i := range cats {
			cats[i].ResolveRefs(origin)
		}
		for i := range featured {
			featured[i].ResolveRefs(origin)
		}
		cdnCache(c)
		c.JSON(http.StatusOK, gin.H{"code": 0, "categories": cats, "featured": featured})
	})

	// 项目列表（按分类，按租户）
	r.GET("/api/projects", func(c *gin.Context) {
		cid, ok := publicCompanyID(c, db)
		if !ok {
			return
		}
		// 按该企业此刻的实况选出参 origin（未配置 / 开关 off 时退化为平台统一入口）。
		origin := publicOriginFor(cid)
		catID, _ := strconv.ParseInt(c.Query("categoryId"), 10, 64)
		// ?limit= 只做上限保护（缺省与上限见 repository.MaxProjectsList），端上无分页 UI
		limit := limitParam(c, repository.MaxProjectsList, repository.MaxProjectsList)
		ps, err := repository.ListProjects(db, cid, catID, limit)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		// 出参侧资源引用解析（多租户自有存储 P0b）：projectCase.cover 零行为变更；
		// 必须在发缓存头之前完成。
		for i := range ps {
			ps[i].ResolveRefs(origin)
		}
		cdnCache(c)
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": ps})
	})

	// 项目详情（解析 album JSON，按租户）
	r.GET("/api/projects/:id", func(c *gin.Context) {
		cid, ok := publicCompanyID(c, db)
		if !ok {
			return
		}
		// 按该企业此刻的实况选出参 origin（未配置 / 开关 off 时退化为平台统一入口）。
		origin := publicOriginFor(cid)
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		p, err := repository.GetProject(db, cid, id)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "案例不存在或已下架"})
			return
		}
		var album []string
		if p.Album != "" {
			// 库里是自写 JSON，解析失败说明有脏数据（手工改库 / 迁移出错）。
			// 不能因此让访客打不开整页，但必须留痕——否则相册静默消失无人察觉。
			if err := json.Unmarshal([]byte(p.Album), &album); err != nil {
				log.Printf("[PROJECT][WARN] 相册解析失败 company=%d project=%d（已按空相册出参）：%v", cid, id, err)
				album = nil
			}
		}
		// 出参侧资源引用解析（多租户自有存储）：cover 与 album 各元素零行为变更。
		// 此接口刻意不设 Cache-Control（见上方注释），故无需考虑缓存时序。
		album = model.ResolveResourceRefs(album, origin)
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
			"id":           p.ID,
			"name":         p.Name,
			"summary":      p.Summary,
			"cover":        model.ResolveResourceRef(p.Cover, origin),
			"detail":       p.Detail,
			"album":        album,
			"categoryId":   p.CategoryID,
			"categoryName": p.CategoryName, // 由 repository 回填，前端免二次查询
			"createdAt":    p.CreatedAt,
			"updatedAt":    p.UpdatedAt,
			// 由租户在后台「小程序设置 → 名片页面样式」里选定；端上据此决定
			// 「更新于」显示到哪一档。放在详情接口里下发而不是让端上再查一次，
			// 是因为详情页本来就单请求渲染，多一次往返只为三个字不值。
			"timeMode": detailTimeMode(db, cid, false),
		}})
	})

	// 业务服务列表（按租户）
	r.GET("/api/services", func(c *gin.Context) {
		cid, ok := publicCompanyID(c, db)
		if !ok {
			return
		}
		// 按该企业此刻的实况选出参 origin（未配置 / 开关 off 时退化为平台统一入口）。
		origin := publicOriginFor(cid)
		limit := limitParam(c, repository.MaxServicesList, repository.MaxServicesList)
		s, err := repository.ListServices(db, cid, limit)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		// 出参侧资源引用解析（多租户自有存储 P0b）：bizService.icon 零行为变更；
		// 必须在发缓存头之前完成。
		for i := range s {
			s[i].ResolveRefs(origin)
		}
		cdnCache(c)
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": s})
	})

	// 业务服务详情（按租户）
	r.GET("/api/services/:id", func(c *gin.Context) {
		cid, ok := publicCompanyID(c, db)
		if !ok {
			return
		}
		// 按该企业此刻的实况选出参 origin（未配置 / 开关 off 时退化为平台统一入口）。
		origin := publicOriginFor(cid)
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		s, err := repository.GetService(db, cid, id)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "服务不存在"})
			return
		}
		// 出参侧资源引用解析（多租户自有存储 P0b）：bizService.icon 零行为变更；
		// 此接口刻意不设 Cache-Control，故无需考虑缓存时序。
		s.ResolveRefs(origin)
		// 内嵌保留 BizService 的全部字段与 json 名，只额外补一个 timeMode；
		// 改成显式 gin.H 会漏字段（富文本、图标、排序都可能被写丢）。
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": struct {
			model.BizService
			TimeMode string `json:"timeMode"`
		}{BizService: s, TimeMode: detailTimeMode(db, cid, true)}})
	})

	// 0122：企业资质荣誉（独立证书墙，与 /api/achievements 的经典业绩彻底解耦）
	r.GET("/api/honors", func(c *gin.Context) {
		cid, ok := publicCompanyID(c, db)
		if !ok {
			return
		}
		origin := publicOriginFor(cid)
		limit := limitParam(c, repository.MaxHonorsList, repository.MaxHonorsList)
		hs, err := repository.ListHonors(db, cid, limit)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		for i := range hs {
			hs[i].ResolveRefs(origin)
		}
		cdnCache(c)
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": hs})
	})

	// 首页布局：板块顺序 + 首页背景 + 整体风格模板（按租户）
	//
	// 背景图是可选增强：bg_image 为空即保持原有灰底布局，小程序端据此决定是否
	// 铺背景层与遮罩。bg_mask（0~100）为黑色蒙层浓度，用于压暗花哨背景、
	// 保证白色内容卡片与文字的可读性。
	// styleId / brandColorId 是内置整体风格两轴（字段与 order/bgImage 一样在**响应根级**）。
	// 小程序代码随版本审核，端上不能动态加载 WXSS，所以这里只下发两轴 id，
	// 由 utils/theme.ts 映射到随包内置的 CSS 变量（旧缓存仍可经 splitTheme 零迁移读取）。
	r.GET("/api/home-layout", func(c *gin.Context) {
		cid, ok := publicCompanyID(c, db)
		if !ok {
			return
		}
		// 按该企业此刻的实况选出参 origin（未配置 / 开关 off 时退化为平台统一入口）。
		origin := publicOriginFor(cid)
		order := []string{"achievement", "service"}
		var bgImage string
		var bgMask int
		// 0095：名片卡背景图与遮罩浓度。无配置行时缺省空串 / 40 = 无背景白底卡片。
		cardBgImage := ""
		cardBgMask := 40
		// 0096：分享封面（转发名片给好友时的封面图）。无配置行时缺省空串 = 微信默认截屏。
		shareCover := ""
		// 0116：转发标题模板。无配置行 / 未配置时缺省空串 = 端上使用内置默认模板。
		shareTitleTemplate := ""
		// 无配置行时浓度回默认 100（原色），与 admin GET / 模型 tag / 迁移一致。
		bgGradient := 100
		// 首页业绩分类 / 精选案例展示配置，缺省同迁移默认值（20 / 3 / static），
		// 保证升级后存量租户看到的条数与效果不变。
		categoryLimit, featuredCount := model.DefaultCategoryLimit, model.DefaultFeaturedCount
		featuredEffect := model.DefaultFeaturedEffect
		featuredRatio := model.DefaultFeaturedRatio
		// 0093：精选案例手势滑动缺省开启，纯增量交互；仅多页非 static 时生效。
		featuredSwipeEnabled := true
		// 0094 / 0115：无布局行时回落 true（0094 之前的老企业一直按开启生效，
		// 存量不变）；新企业开通时 defaultHomeLayout 已显式建行写 false。
		showTeamWall := true
		// 封面图下方是否再显示名称：缺省 false（名称已画进封面图）。
		showCategoryName, showServiceName, showFeaturedName := false, false, false
		styleID, brandColorID := mptemplate.DefaultID, (*string)(nil)
		// 名片卡右上角 LOGO 的尺寸 / 位置档位（0053）。缺省 medium / center =
		// 加配置前写死的 150×44 + aspectFit 居中。
		logoSize, logoAlign := model.DefaultLogoSize, model.DefaultLogoAlign
		// 访客留资入口开关与对外承诺天数（0072）。缺省「显示 + 不承诺」=
		// 加开关前的行为；端上靠这两项决定名片页末尾是否渲染留资入口、
		// 留资成功页写不写「N 天内联系您」。
		showLeadEntry, leadPromiseDays := true, 0
		// 封面图名称的对齐 / 字体 / 字重 / 倾斜（0073）。缺省 default = 跟随风格 /
		// 系统字体 / 原字重，不加规则，存量租户升级前后逐像素一致。
		coverNameAlign := model.CoverNameAlignDefault
		coverNameFont := model.CoverNameFontDefault
		coverNameWeight := model.CoverNameWeightDefault
		coverNameStyle := model.CoverNameStyleDefault
		coverNameSize := model.CoverNameSizeMedium
		// 0075：精选案例分页指示条四档，缺省逐字等于改造前写死的观感。
		featDotStyle := model.FeatDotStyleBar
		featDotColor := model.FeatDotColorTheme
		featDotSize := model.FeatDotSizeMedium
		featDotAlign := model.FeatDotAlignCenter
		// 0076：三模块标题缺省显示、名称缺省空串（端上回落默认名），存量零突变。
		showIntroTitle, showAchievementTitle, showServiceTitle := true, true, true
		var introTitle, achievementTitle, serviceTitle string
		// 0079：模块级开关、名片卡字段显隐、简介截断行数、留资入口标题。
		// 缺省全部等于加配置前的实际行为（九项显示、不截断、标题空串由端上回落
		// 「留下联系方式」），因此旧库 / 无配置行时下发的是「什么都不变」。
		showCompanyNameOnCard, showCaseButton := true, true
		showProfileBlock, showServiceBlock, showMoreCases := true, true, true
		showContactPhone, showContactLandline, showContactEmail, showContactAddress := true, true, true, true
		showCardCodeEntry := true
		showPosterCard := true
		cardCodeBadgeStyle := model.DefaultCardCodeBadge
		codeModalStyle := model.DefaultCodeModal
		introClamp := 0
		var leadEntryTitle string
		// 风格系统 v2 第 1 期：模块变体组合。空/脏值一律回落空 map（零突变），
		// 端上拿到 {} 不挂任何 .mv-*，沿用 style_id 的兼容版式。
		layoutVariants := stylepreset.VariantMap{}
		if l, err := repository.GetHomeLayout(db, cid); err == nil {
			if l.Order != "" {
				// 脏 JSON 会让整个名片页模块顺序静默清空。保留既有降级（按默认顺序出参），
				// 但必须留痕，否则运营只会看到「模块不见了」而查不到根因。
				if e := json.Unmarshal([]byte(l.Order), &order); e != nil {
					log.Printf("[HOME][WARN] 模块顺序解析失败 company=%d（已按默认顺序出参）：%v", cid, e)
					order = nil
				}
			}
			bgImage, bgMask = l.BgImage, l.BgMask
			cardBgImage, cardBgMask = l.CardBgImage, clampMask(l.CardBgMask)
			shareCover = l.ShareCover
			shareTitleTemplate = model.NormalizeShareTitleTemplate(l.ShareTitleTemplate)
			bgGradient = clampMask(l.BgGradientStrength)
			categoryLimit = clampInt(l.CategoryLimit, 0, 20)
			featuredCount = clampInt(l.FeaturedCount, 0, 3)
			featuredEffect = model.NormalizeFeaturedEffect(l.FeaturedEffect)
			featuredRatio = model.NormalizeFeaturedRatio(l.FeaturedRatio)
			featuredSwipeEnabled = l.FeaturedSwipeEnabled
			showTeamWall = l.ShowTeamWall
			showCategoryName, showServiceName, showFeaturedName = l.ShowCategoryName, l.ShowServiceName, l.ShowFeaturedName
			logoSize = model.NormalizeLogoSize(l.LogoSize)
			logoAlign = model.NormalizeLogoAlign(l.LogoAlign)
			// 0072 两列：存量行由迁移默认值补上（1 / 0），仍是加开关前的行为。
			showLeadEntry = l.ShowLeadEntry
			leadPromiseDays = model.ClampLeadPromiseDays(l.LeadPromiseDays)
			coverNameAlign = model.NormalizeCoverNameAlign(l.CoverNameAlign)
			coverNameFont = model.NormalizeCoverNameFont(l.CoverNameFont)
			coverNameWeight = model.NormalizeCoverNameWeight(l.CoverNameWeight)
			coverNameStyle = model.NormalizeCoverNameStyle(l.CoverNameStyle)
			coverNameSize = model.NormalizeCoverNameSize(l.CoverNameSize)
			featDotStyle = model.NormalizeFeatDotStyle(l.FeatDotStyle)
			featDotColor = model.NormalizeFeatDotColor(l.FeatDotColor)
			featDotSize = model.NormalizeFeatDotSize(l.FeatDotSize)
			featDotAlign = model.NormalizeFeatDotAlign(l.FeatDotAlign)
			showIntroTitle, showAchievementTitle, showServiceTitle = l.ShowIntroTitle, l.ShowAchievementTitle, l.ShowServiceTitle
			introTitle, achievementTitle, serviceTitle = l.IntroTitle, l.AchievementTitle, l.ServiceTitle
			// 0079：存量行由迁移 DEFAULT 1 / 0 / '' 补上，仍是加配置前的行为。
			// introClamp 在这里钳一次：端上按行数截断，脏值（比如 999）会把简介
			// 整块折成一行，看起来像内容丢了，故与 categoryLimit 同口径收口。
			showCompanyNameOnCard, showCaseButton = l.ShowCompanyNameOnCard, l.ShowCaseButton
			showProfileBlock, showServiceBlock, showMoreCases = l.ShowProfileBlock, l.ShowServiceBlock, l.ShowMoreCases
			showContactPhone, showContactLandline = l.ShowContactPhone, l.ShowContactLandline
			showContactEmail, showContactAddress = l.ShowContactEmail, l.ShowContactAddress
			showCardCodeEntry = l.ShowCardCodeEntry
			showPosterCard = l.ShowPosterCard
			cardCodeBadgeStyle = model.NormalizeCardCodeBadgeStyle(l.CardCodeBadgeStyle)
			codeModalStyle = model.NormalizeCodeModalStyle(l.CodeModalStyle)
			introClamp = clampInt(l.IntroClamp, 0, model.MaxIntroClamp)
			// 与三个模块标题同一归一：trim + 按 rune 截 32 字。读侧也归一一次，
			// 挡住绕过后台直接写库的脏值把端上标题撑破版式。
			leadEntryTitle = normalizeModuleTitle(l.LeadEntryTitle)
			// 两轴：优先读 style_id / brand_color_id（0043 已删 template_id 兼容列）。
			styleID, brandColorID = effectiveStyleBrand(l)
			// 授权到期 / 未开通高级款时访客回落默认配色，但不抹库里的值。
			styleID, brandColorID = publicStyleBrand(c, cid, styleID, brandColorID)
			// 变体组合走同一份白名单解析：库里为空（存量行 / 第 2 期未写入）时是空 map，
			// 端上零突变。脏值也回落空 map，不让装饰性坏数据打不开名片页。
			layoutVariants = stylepreset.ParseVariantMap(l.LayoutVariants)
		}
		// 同上，公开只读且只按 companyId 决定内容（styleId 的授权回落也在服务端算完），
		// 可以交给边缘短缓存。这条是名片页 4 个并发请求之一，且每次切风格都会重新取。
		cdnCache(c)
		c.JSON(http.StatusOK, gin.H{
			"code": 0, "order": order, "bgImage": model.ResolveResourceRef(bgImage, origin), "bgMask": bgMask,
			"cardBgImage": model.ResolveResourceRef(cardBgImage, origin), "cardBgMask": cardBgMask,
			"shareCover":            model.ResolveResourceRef(shareCover, origin),
			"shareTitleTemplate":    shareTitleTemplate,
			"bgGradientStrength":    bgGradient,
			"categoryLimit":         categoryLimit,
			"featuredCount":         featuredCount,
			"featuredEffect":        featuredEffect,
			"featuredRatio":         featuredRatio,
			"featuredSwipeEnabled":  featuredSwipeEnabled,
			"showTeamWall":          showTeamWall,
			"showCategoryName":      showCategoryName,
			"showServiceName":       showServiceName,
			"showFeaturedName":      showFeaturedName,
			"logoSize":              logoSize,
			"logoAlign":             logoAlign,
			"showLeadEntry":         showLeadEntry,
			"leadPromiseDays":       leadPromiseDays,
			"coverNameAlign":        coverNameAlign,
			"coverNameFont":         coverNameFont,
			"coverNameWeight":       coverNameWeight,
			"coverNameStyle":        coverNameStyle,
			"coverNameSize":         coverNameSize,
			"featDotStyle":          featDotStyle,
			"featDotColor":          featDotColor,
			"featDotSize":           featDotSize,
			"featDotAlign":          featDotAlign,
			"showIntroTitle":        showIntroTitle,
			"showAchievementTitle":  showAchievementTitle,
			"showServiceTitle":      showServiceTitle,
			"introTitle":            introTitle,
			"achievementTitle":      achievementTitle,
			"showCompanyNameOnCard": showCompanyNameOnCard,
			"showCaseButton":        showCaseButton,
			"showProfileBlock":      showProfileBlock,
			"showServiceBlock":      showServiceBlock,
			"showMoreCases":         showMoreCases,
			"showContactPhone":      showContactPhone,
			"showContactLandline":   showContactLandline,
			"showContactEmail":      showContactEmail,
			"showContactAddress":    showContactAddress,
			"showCardCodeEntry":     showCardCodeEntry,
			"showPosterCard":        showPosterCard,
			"cardCodeBadgeStyle":    cardCodeBadgeStyle,
			"codeModalStyle":        codeModalStyle,
			"introClamp":            introClamp,
			"leadEntryTitle":        leadEntryTitle,
			"serviceTitle":          serviceTitle,
			"styleId":               styleID, "brandColorId": brandColorID,
			"layoutVariants": layoutVariants,
		})
	})

	// 展示配置版本号探针（0067）：给小程序端检测「后台保存了新配置」用。
	//
	// 为什么不复用 /api/home-layout 的响应体：那条挂了 cdnCache(c)，
	// 版本号若跟着一起被缓存，端上读到的永远是过期的号，可能永远检测不到
	// 变化。这里单独开一个轻量端点并显式 no-store，让端上每次 onShow 都能读到
	// 当前真实版本；只是两个整数比较，命中版本未变时端上零额外请求。
	//
	// 与 /api/home-layout 走同一套租户解析（?companyId=，缺省朗汇），保证端上
	// 比对的是同一家企业的配置版本。查不到配置行（新租户从未保存过）也返回 1，
	// 与模型/迁移默认值一致——端上第一次读到 1 记下来，之后只在号变化时刷新。
	r.GET("/api/home-layout/version", func(c *gin.Context) {
		cid, ok := publicCompanyID(c, db)
		if !ok {
			return
		}
		c.Header("Cache-Control", "no-store")
		var hl model.HomeLayout
		version := int64(1)
		if err := db.Select("config_version").First(&hl, "company_id = ?", cid).Error; err == nil && hl.ConfigVersion > 0 {
			version = hl.ConfigVersion
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "configVersion": version})
	})

	// 埋点上报（公开接口：小程序访客产生，无登录态——也因此是统计数据的
	// 唯一进水口，按「会被刷」设计，限流与校验的取舍见 stat.go 各函数注释）。
	r.POST("/api/stat/track", statTrackLimiter(db).Handler(), func(c *gin.Context) {
		var req struct {
			StaffID   int64  `json:"staffId"`
			CompanyID int64  `json:"companyId"`
			EventType string `json:"eventType"`
			TargetID  int64  `json:"targetId"`
			// Source 流量来源（可选）。来自客户端、不可信，落库前必须归一；
			// 不参与任何权限 / 租户判断，只作统计维度（见 stat.go statSourceTypes）。
			Source string `json:"source"`
			// Visitor / SessionID 匿名访客标识（必填）。端上本地生成 UUID，
			// 不是 openid、不需要授权；原始值只在内存里过一手，落库前做盲索引，
			// 不写日志、不出接口、不参与权限 / 租户判断（见 stat.go normalizeAnonID）。
			Visitor   string `json:"visitor"`
			SessionID string `json:"sessionId"`
		}
		if err := c.ShouldBindJSON(&req); err != nil || !statEventTypes[req.EventType] {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		if req.TargetID < 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		visitor := normalizeAnonID(req.Visitor)
		sessionID := normalizeAnonID(req.SessionID)
		if visitor == "" || sessionID == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		// 两条写入路径（0091）：
		//  1. 员工事件（staffId>0）：沿用原有全部校验，company_id 取员工归属企业；
		//  2. 企业名片页视频播放（staffId=0 且仅 video_play）：按 companyId 校验企业
		//     存在且启用，落 staff_id=0 + company_id=cid，不挂到任何员工名下。
		// 其余 staffId=0 的组合一律拒收，防止绕过员工归属校验灌统计。
		var emp model.Employee
		var companyID int64
		if req.StaffID > 0 {
			// 员工必须存在：否则任何脚本都能往统计表灌不存在员工的「访问量」，
			// 而后台按员工汇总会照单全收（补 0 只兜「真员工没数据」这一种）。
			if err := db.First(&emp, "staff_id = ?", req.StaffID).Error; err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "员工不存在"})
				return
			}
			companyID = emp.CompanyID
			// targetId 校验（project_view/service_view 强制「存在 + 同租户」）：
			// 这两个事件的 target 会进后台 TOP 榜的对象名 JOIN，放过一个别家
			// targetId 就把别家案例名泄进了本家榜单
			if err := validateStatTarget(db, req.EventType, req.TargetID, emp.CompanyID); err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": err.Error()})
				return
			}
		} else if req.EventType == "video_play" && req.CompanyID > 0 && req.TargetID == 0 {
			if !companyEnabled(db, req.CompanyID) {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业不存在或已停用"})
				return
			}
			companyID = req.CompanyID
		} else {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		// source 归一后再落库：空串→unknown，白名单外脏值→other，
		// 保证「来源分布」永远干净（见 stat.go normalizeSource）。
		// visitor 原文 → HMAC 盲索引后再落库；sessionId 只是会话分组键，
		// 不是身份标识，保持原形状即可。
		visitorBid := pii.BlindIndex(visitor)
		if err := repository.TrackStat(db, req.StaffID, companyID, req.EventType, req.TargetID,
			normalizeSource(req.Source), visitorBid, sessionID); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "上报失败"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "ok"})
	})

	return r
}

// publicStyleBrand 公开读路径的授权回落（两轴形态）。
//
// 授权到期 / 未开通高级款时访客整体回落默认配色 (classic, nil)，但**不抹库里的
// 两轴值**：续费后 ResolveFor 每次请求重新查库，客户无需重选即可自动恢复。
// 读路径绝不因为展示配置报错或拦请求——与 detailTimeMode() 同一原则，
// 纯展示开关不该让访客连名片都打不开。
func publicStyleBrand(c *gin.Context, cid int64, styleID string, brandColorID *string) (string, *string) {
	if !mptemplate.IsAdvancedCombo(styleID, brandColorID) {
		return styleID, brandColorID
	}
	if license.ResolveFor(c.Request.Context(), cid).HasFeature(mptemplate.FeatureAdvanced) {
		return styleID, brandColorID
	}
	return mptemplate.DefaultID, nil
}

// detailTimeMode 取本租户详情页「更新于」的展示档位（项目案例 / 业务服务各一列）。
//
// 读不到配置行（新租户还没进过后台）时回缺省档位，让详情页与「后台从未配置过」
// 的状态一致；查询出错也回缺省而不是向上抛——这是纯展示开关，不该因为它让
// 详情页整体 500，访客连内容都看不到。
func detailTimeMode(db *gorm.DB, companyID int64, forService bool) string {
	l, err := repository.GetHomeLayout(db, companyID)
	if err != nil {
		return model.DefaultTimeMode
	}
	raw := l.ProjectTimeMode
	if forService {
		raw = l.ServiceTimeMode
	}
	if m := model.NormalizeTimeMode(raw); m != "" {
		return m
	}
	// 库里存了不认识的值（手工改库 / 降级回滚）：按缺省显示，不静默变空白。
	return model.DefaultTimeMode
}
