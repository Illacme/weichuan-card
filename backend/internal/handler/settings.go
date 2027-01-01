package handler

import (
	"log"
	"net/http"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"weichuan/internal/audit"
	"weichuan/internal/config"
	"weichuan/internal/middleware"
	"weichuan/internal/model"
	"weichuan/internal/mpupload"
	"weichuan/internal/pathpick"
	"weichuan/internal/setting"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// RegisterSettings 注册系统设置接口：
//   - GET  /api/public/settings  公开：仅返回非敏感项（小程序 / 前端引导用）
//   - GET  /api/admin/settings   平台超管读取全部可配置项（按分组）
//   - PUT  /api/admin/settings   平台超管批量更新配置（按类型校验）
//   - POST /api/admin/cache/refresh  平台超管：立即刷新公开接口缓存（递增版本号）
//
// 三档生效方式（详见 internal/setting 包注释）：
//  1. 常规项保存即时生效（内存缓存即时回写）；
//  2. Restart 项（云存储 / CDN / 上传基址）保存后需重启进程；
//  3. ReadOnly 项（DB 连接串 / JWT 密钥 / Cookie）只掩码展示当前值，PUT 会被拒绝。
//
// cfg 用于注入「环境变量类配置」的当前实际值——这些项即使环境变量没设也有进程内缺省，
// 只有拿 cfg 才能如实告诉管理员「现在到底配了什么」，而不是显示一片空白。
func RegisterSettings(r *gin.Engine, db *gorm.DB, cfg config.Config) {
	setting.SetEnvSnapshot(map[string]string{
		"db_dsn":        cfg.DBDSN,
		"jwt_key":       cfg.JWTKey,
		"cookie_secure": strconv.FormatBool(cfg.CookieSecure),
		"cookie_domain": cfg.CookieDomain,
		// 后台上传代码那组：界面留空时实际生效的是这几个值，快照进来，
		// 「已配置」标记才与真实行为一致（走安装向导装的部署没有这些环境变量，
		// 值在 data/runtime.env 里，os.Getenv 取不到）
		"mp_node_bin":      cfg.MPNodeBin,
		"mp_ci_module_dir": cfg.MPCIModuleDir,
		"mp_source_dir":    cfg.MPSourceDir,
	})

	r.GET("/api/public/settings", func(c *gin.Context) {
		data := setting.Public()
		// 登录页白标：?co=<白标码> 精确匹配 enabled 企业的 login_code，
		// 命中则回传该企业 short_name 作为登录页品牌名（login_brand_name），
		// 未命中（无参数 / 不匹配 / 企业停用）一律回落全局 brand_name。
		// 安全口径：参数化查询（防注入）+ 只回传 short_name，绝不泄露企业 ID / 名称 /
		// 管理员等其它字段；co 为空时也不设置该键，前端据此回落。
		if code := strings.TrimSpace(c.Query("co")); code != "" {
			var comp model.Company
			if db.Where("login_code = ? AND status = ?", code, "enabled").First(&comp).Error == nil {
				data["login_brand_name"] = comp.ShortName
			}
		}
		resp := gin.H{"code": 0, "data": data}

		// 第六十九轮：按租户回报「客户自有访问域名此刻是否真的改变了出参 URL」。
		//
		// 这一接口**不下发任何资源 URL**（setting.Public 只回非敏感配置字符串），
		// 所以这些字段是给运维 curl / 取证用的诊断态，不参与端上 URL 拼接：
		// 小程序 assetUrl 对后端返回的绝对 URL 原样返回，相对 /uploads/ 才拼
		// baseUrl()，两者都不需要额外下发域名。
		//
		// **只有显式 ?companyId=<正数> 才回传**。冷启动的 fetchPublicSettings 不带
		// 租户参数（此时 companyId 可能还来自尚未到达的扫码 / 分享粘滞值）；
		// 若在没有 companyId 时按缺省企业下发，所有访客都会拿到 1 号企业的域名，
		// 那就是跨租户串号。宁可不回传，也不猜。
		if q, err := strconv.ParseInt(c.Query("companyId"), 10, 64); err == nil && q > 0 {
			base, active, reason := publicOriginDiagnosis(q)
			resp["assetOrigin"] = base
			resp["assetOriginActive"] = active
			resp["assetOriginNote"] = reason
		}
		c.JSON(http.StatusOK, resp)
	})

	// 平台门户首页的企业入口（公开，无需登录）。
	// 字段限定为七个（0117 起）：id / name / shortName / logo 是卡片身份，industry /
	// tagline / address 是企业在后台「公司信息」自配的卡片展示字段（空串=不展示该项）；
	// status / mp_mode / login_code 等经营与凭据字段一律不外泄。
	//
	// 范围由 portal_company_scope 决定（all / platform / custom，缺省 custom）：
	//   - custom 只列白名单，白名单为空 = 空数组。绝不自动全列——正式站有 100 个空占位企业；
	//   - all / platform 是运营显式选的，按 id 升序返回全部 / 平台统一版企业；
	//   - 三种范围都强制 status=enabled：保存时校验过不代表后来没被停用。
	// 未知范围（老库写入了拼错的值）按 custom 处理——宁可不列，也不能误列全部。
	// 搜索/分页在组装好的行上做，ResolveResourceRef 只跑当前页。
	type portalCompanyRow struct {
		comp      model.Company
		shortName string
		logo      string
		industry  string
		tagline   string
		address   string
	}
	r.GET("/api/public/portal-companies", func(c *gin.Context) {
		scope := strings.TrimSpace(setting.GetString("portal_company_scope", "custom"))
		if scope == "" {
			scope = "custom" // oneOf 允许空串 = 未设置，走缺省白名单行为
		}
		var comps []model.Company
		switch scope {
		case "all":
			if err := db.Where("status = ?", "enabled").Order("id asc").Find(&comps).Error; err != nil {
				log.Printf("[PORTAL][ERROR] 查询门户企业（all）失败：%v", err)
			}
		case "platform":
			if err := db.Where("status = ? AND mp_mode = ?", "enabled", MPModePlatform).
				Order("id asc").Find(&comps).Error; err != nil {
				log.Printf("[PORTAL][ERROR] 查询门户企业（platform）失败：%v", err)
			}
		default:
			// 白名单一次 IN 查全，再按白名单顺序重排：保留 custom 的展示顺序，
			// 同时把「每家一次 db.First」的 N 次 SQL 压成 1 次。
			ids := parsePortalCompanyIDs(setting.GetString("portal_company_ids", ""))
			if len(ids) > 0 {
				var found []model.Company
				if err := db.Where("id IN ? AND status = ?", ids, "enabled").Find(&found).Error; err != nil {
					log.Printf("[PORTAL][ERROR] 查询门户企业（custom）失败：%v", err)
				}
				byID := make(map[int64]model.Company, len(found))
				for _, comp := range found {
					byID[comp.ID] = comp
				}
				// 白名单保存时校验过，但企业后来可能被停用——不在结果里即跳过
				for _, id := range ids {
					if comp, ok := byID[id]; ok {
						comps = append(comps, comp)
					}
				}
			}
		}
		// company_infos 同样一次 IN 批量取回建 map，避免循环里每家一次查询的 N+1。
		infos := make(map[int64]model.CompanyInfo)
		if len(comps) > 0 {
			cids := make([]int64, 0, len(comps))
			for _, comp := range comps {
				cids = append(cids, comp.ID)
			}
			var infoRows []model.CompanyInfo
			if err := db.Where("company_id IN ?", cids).Find(&infoRows).Error; err != nil {
				log.Printf("[PORTAL][ERROR] 查询门户企业资料失败：%v", err)
			}
			for _, ci := range infoRows {
				infos[ci.CompanyID] = ci
			}
		}

		// ?q= 搜索 + ?industry= 行业筛选 + ?page=&size= 服务端分页，始终返回当前页 + 顶层
		// total/page/size/hasMore/industries。
		// 搜索与分页在已按「ci.ShortName 优先、缺行回退 comp.ShortName」组装好的行上做：
		// 既保证「搜到的名字 == 界面显示的名字」，又避开 SQLite/MySQL/PostgreSQL
		// 的 LIKE 大小写与排序差异；ResolveResourceRef 只对当前页执行。
		// 0117 起 q 同时匹配门户卡片上的行业标签（搜「环保」列出环保类企业）。
		q := strings.ToLower(strings.TrimSpace(c.Query("q")))
		// 0118：行业胶囊筛选。?industry= 按行业标签精确匹配（去首尾空白、大小写不敏感；
		// 空串 = 不限行业），可与 q 叠加，分页 total 反映叠加后的命中数。
		industryFilter := strings.TrimSpace(c.Query("industry"))
		page, size := pageParams(c)
		rows := make([]portalCompanyRow, 0, len(comps))
		for _, comp := range comps {
			ci := infos[comp.ID]
			shortName := ci.ShortName
			if shortName == "" {
				shortName = comp.ShortName
			}
			rows = append(rows, portalCompanyRow{
				comp: comp, shortName: shortName, logo: ci.Logo,
				industry: ci.PortalIndustry, tagline: ci.PortalTagline, address: ci.PortalAddress,
			})
		}
		// 行业胶囊数据源：当前范围（不限 q / industry）里出现过的非空行业标签，去重后按
		// 企业家数降序、同数按首次出现顺序（custom 白名单保留展示顺序，其余按 id 升序）。
		// 与筛选无关是刻意的：访客点开一个行业后，其它行业胶囊不能从界面上消失。
		rawIndustries := make([]string, 0, len(rows))
		for _, r := range rows {
			rawIndustries = append(rawIndustries, r.industry)
		}
		industries := portalIndustryFacets(rawIndustries)
		if q != "" {
			matched := make([]portalCompanyRow, 0, len(rows))
			for _, r := range rows {
				if strings.Contains(strings.ToLower(r.shortName), q) ||
					strings.Contains(strings.ToLower(r.comp.Name), q) ||
					strings.Contains(strings.ToLower(r.industry), q) ||
					strconv.FormatInt(r.comp.ID, 10) == q {
					matched = append(matched, r)
				}
			}
			rows = matched
		}
		if industryFilter != "" {
			matched := make([]portalCompanyRow, 0, len(rows))
			for _, r := range rows {
				if strings.EqualFold(strings.TrimSpace(r.industry), industryFilter) {
					matched = append(matched, r)
				}
			}
			rows = matched
		}
		total := len(rows)
		hasMore := false
		start := (page - 1) * size
		if start >= total {
			rows = nil
		} else {
			end := start + size
			if end > total {
				end = total
			}
			rows = rows[start:end]
			hasMore = end < total
		}
		out := make([]gin.H, 0, len(rows))
		for _, r := range rows {
			out = append(out, gin.H{
				"id":        r.comp.ID,
				"name":      r.comp.Name,
				"shortName": r.shortName,
				"logo":      model.ResolveResourceRef(r.logo, publicOriginFor(r.comp.ID)),
				// 0117：门户卡片展示字段（企业自配，空串=端上不展示该项）
				"industry": r.industry,
				"tagline":  r.tagline,
				"address":  r.address,
			})
		}
		cdnCache(c)
		c.JSON(http.StatusOK, gin.H{
			"code": 0, "data": out,
			"total": total, "page": page, "size": size, "hasMore": hasMore,
			"industries": industries,
		})
	})

	plat := middleware.PlatformAdminMiddleware(db)
	r.GET("/api/admin/settings", plat, func(c *gin.Context) {
		items := setting.All()
		sort.SliceStable(items, func(i, j int) bool {
			if items[i].Group != items[j].Group {
				return items[i].Group < items[j].Group
			}
			return items[i].Key < items[j].Key
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": items})
	})

	// 服务端路径选择器：让管理员在「后台上传小程序代码」那几项配置上直接浏览
	// 服务器文件系统挑路径，而不是手敲绝对路径（也绕开「浏览器文件框选的是客户端
	// 机器」这个根本误区——这些路径指向的是后端要 exec 的服务器）。
	r.GET("/api/admin/settings/paths", plat, func(c *gin.Context) {
		listSettingPaths(c, cfg)
	})

	r.PUT("/api/admin/settings", plat, func(c *gin.Context) {
		var req map[string]string
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		if len(req) == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "无更新项"})
			return
		}
		// 逐条校验 + 写入；任何一项失败立即返回提示（Set 内部已即时刷新内存）
		restartKeys := make([]string, 0)
		for k, v := range req {
			if err := setting.Upsert(k, v); err != nil {
				// 失败也记一笔：非法提交（含试图改只读项 / 提交掩码）本身就是需要追溯的行为
				audit.Record(db, c, audit.Entry{
					Action: audit.ActionSettingUpdate, TargetType: "setting", TargetID: k,
					Result: audit.ResultFail, Detail: map[string]any{"keys": keysOf(req), "error": err.Error()},
				})
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": err.Error()})
				return
			}
			if setting.IsRestart(k) {
				restartKeys = append(restartKeys, k)
			}
		}
		sort.Strings(restartKeys)
		// 审计：记录改了哪些项，敏感项（密钥）只记「已修改」不落明文
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionSettingUpdate, TargetType: "setting",
			Detail: audit.DetailKeys(req, setting.IsSecret),
		})
		msg := "保存成功"
		if len(restartKeys) > 0 {
			// 明确告知哪些项不会立刻生效，避免「改了没反应」的误解
			msg = "保存成功；其中 " + strconv.Itoa(len(restartKeys)) + " 项需重启服务后生效：" +
				strings.Join(restartKeys, "、")
		}
		// 门户企业范围 / 白名单决定 /api/public/portal-companies 的响应体；
		// 这条公开接口开启 CDN 缓存后，仅靠 TTL 会让运营改完白名单还要等旧副本过期。
		// 保存这两项时自动递增公开缓存版本，端上下次请求带新 ?cv=N 直接回源。
		cacheVersion := 0
		for k := range req {
			if k == "portal_company_scope" || k == "portal_company_ids" {
				v, err := setting.Bump(setting.KeyPublicCacheVersion)
				if err != nil {
					log.Printf("[SETTINGS][ERROR] 门户企业范围变更后刷新缓存版本失败：%v", err)
				} else {
					cacheVersion = int(v)
				}
				break
			}
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": msg, "data": gin.H{
			"restartKeys": restartKeys, "cacheVersion": cacheVersion,
		}})
	})

	// 立即刷新公开接口缓存：把缓存版本号原子 +1。
	//
	// 为什么不是「清除缓存」：HTTP 缓存的副本存在 CDN / 反代上，服务端没有主动
	// 失效的能力（除非接 CDN 厂商 purge API）。递增版本号后，小程序把新版本号
	// 作为 ?cv=N 附加到被缓存的 GET 上——对 CDN 来说这是全新的缓存键，必然回源
	// 拿到新内容。这条路不依赖任何厂商凭据，本地 / 任意 CDN 都生效。
	//
	// 即时生效：Bump 同步刷新 setting 内存缓存，下一次公开请求的响应头 TTL 与
	// 端上拉到的版本号都是新值，无需重启。写操作留痕（cache.refresh 审计）。
	r.POST("/api/admin/cache/refresh", plat, func(c *gin.Context) {
		next, err := setting.Bump(setting.KeyPublicCacheVersion)
		if err != nil {
			audit.Record(db, c, audit.Entry{
				Action: audit.ActionCacheRefresh, TargetType: "setting",
				TargetID: setting.KeyPublicCacheVersion,
				Result:   audit.ResultFail, Detail: map[string]any{"error": err.Error()},
			})
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "刷新失败：" + err.Error()})
			return
		}
		audit.Record(db, c, audit.Entry{
			Action: audit.ActionCacheRefresh, TargetType: "setting",
			TargetID: setting.KeyPublicCacheVersion,
			Detail:   map[string]any{"cacheVersion": next},
		})
		c.JSON(http.StatusOK, gin.H{"code": 0, "msg": "已刷新缓存", "data": gin.H{"cacheVersion": next}})
	})
}

// parsePortalCompanyIDs 解析门户白名单；保存时已校验过，这里只做防御性过滤，
// 绝不让一条脏数据把整个公开接口打挂（端上宁可少显示一家企业）。
func parsePortalCompanyIDs(raw string) []int64 {
	var out []int64
	seen := make(map[int64]bool)
	for _, part := range strings.Split(raw, ",") {
		p := strings.TrimSpace(part)
		if p == "" {
			continue
		}
		if n, err := strconv.ParseInt(p, 10, 64); err == nil && n > 0 && !seen[n] {
			seen[n] = true
			out = append(out, n)
		}
	}
	return out
}

// portalIndustryFacets 汇总门户可见企业里出现过的非空行业标签（0118），作为门户
// 首页行业胶囊的数据源：空串 / 纯空白不列入；大小写不敏感去重并保留首次出现的写法；
// 按企业家数降序，同数保持首次出现顺序（调用方已按门户展示顺序传入，结果确定可复现）。
func portalIndustryFacets(industries []string) []string {
	type stat struct {
		name  string
		count int
	}
	stats := make([]stat, 0)
	index := make(map[string]int)
	for _, raw := range industries {
		name := strings.TrimSpace(raw)
		if name == "" {
			continue
		}
		key := strings.ToLower(name)
		if i, ok := index[key]; ok {
			stats[i].count++
			continue
		}
		index[key] = len(stats)
		stats = append(stats, stat{name: name, count: 1})
	}
	// SliceStable：企业家数相同的行业保持首次出现顺序
	sort.SliceStable(stats, func(i, j int) bool { return stats[i].count > stats[j].count })
	out := make([]string, len(stats))
	for i, s := range stats {
		out[i] = s.name
	}
	return out
}

// keysOf 取提交里的设置项 key 列表（审计用：失败时不记录值，只记动过哪些项）。
func keysOf(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// listSettingPaths 处理 GET /api/admin/settings/paths?kind=&dir=：浏览服务器目录，
// 供「后台上传小程序代码」那几项路径配置在界面上选路径。
//
// kind 必须是三种已知类型之一，否则直接拒绝（避免把本接口当通用文件浏览器用）。
// dir 缺省时按类型给一个合理起点；有效配置值（界面优先、空串回落环境变量，经
// mpUploadCfg 叠加）会被补进白名单，保证已配的路径一定能继续往上/往下浏览。
// 列举与校验的安全口径全部交给 pathpick 包：白名单、符号链接解析、敏感点目录屏蔽。
func listSettingPaths(c *gin.Context, cfg config.Config) {
	kindStr := strings.TrimSpace(c.Query("kind"))
	var kind mpupload.Kind
	switch kindStr {
	case string(mpupload.KindNodeBin):
		kind = mpupload.KindNodeBin
	case string(mpupload.KindModuleDir):
		kind = mpupload.KindModuleDir
	case string(mpupload.KindSourceDir):
		kind = mpupload.KindSourceDir
	default:
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未知的路径类型：" + kindStr})
		return
	}

	// 有效配置值（界面优先、空串回落环境变量）：取覆盖后的那份，而非裸 env。
	up := mpUploadCfg(cfg)

	// 把当前已配置的**绝对**路径及其父目录补进白名单：管理员即便把路径配在默认白名单外，
	// 也能围着它继续浏览，否则会出现「配好了却进不去那个目录」的死局。
	// 只补绝对路径——命令名 node / 相对路径会随进程 cwd 漂移，补进去等于把 cwd 开放出去。
	var extra []string
	addAbs := func(p string) {
		if p = strings.TrimSpace(p); p != "" && filepath.IsAbs(p) {
			extra = append(extra, p, filepath.Dir(p))
		}
	}
	switch kind {
	case mpupload.KindNodeBin:
		addAbs(up.NodeBin)
	case mpupload.KindModuleDir:
		addAbs(up.ModuleDir)
		addAbs(up.SourceDir) // 依赖也可能直接装在源码目录下
	case mpupload.KindSourceDir:
		addAbs(up.SourceDir)
	}

	// dir 缺省时给一个合理起点：优先已配置的目录；都没有就留空，由 pathpick 选白名单内
	// 第一个存在的根目录（家目录已纳入白名单）。不能硬塞家目录——旧实现那样做，家目录
	// 不在白名单时一进来就报「不在允许浏览的范围」（2026-10-25 用户实测）。
	dir := strings.TrimSpace(c.Query("dir"))
	if dir == "" {
		switch kind {
		case mpupload.KindNodeBin:
			if up.NodeBin != "" && filepath.IsAbs(up.NodeBin) {
				dir = filepath.Dir(up.NodeBin)
			}
		case mpupload.KindModuleDir:
			if up.ModuleDir != "" {
				dir = up.ModuleDir
			} else if up.SourceDir != "" {
				dir = up.SourceDir
			}
		case mpupload.KindSourceDir:
			dir = up.SourceDir
		}
	}

	res, err := pathpick.List(dir, kind, extra)
	if err != nil {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": err.Error()})
		return
	}
	// 顺带把自动探测到的候选一并下发，界面可直接列出「猜你想要的」。
	res.Suggestions = pathpick.Suggest(kind, extra)
	// 数组字段兜底成 []：Go 的 nil slice 会序列化成 JSON null，而界面按数组用
	// （suggestions.length / entries.length）。一旦是 null，选择器渲染直接抛异常、
	// 窗口弹不出来——pathpick 内部已保证非 nil，这里在序列化边界再兜一道。
	if res.Suggestions == nil {
		res.Suggestions = []pathpick.Suggestion{}
	}
	if res.Entries == nil {
		res.Entries = []pathpick.Entry{}
	}
	c.JSON(http.StatusOK, gin.H{"code": 0, "data": res})
}
