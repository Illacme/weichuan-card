package handler

import (
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/middleware"
	"weichuan/internal/model"
	"weichuan/internal/setting"
	"weichuan/internal/storage"
	"weichuan/internal/wechat"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// 小程序码内存缓存：避免每次请求都重新调微信 + 重新写对象存储。
// expAt 表示「二维码内容」的过期时间（到达后重新调微信生成）；私有桶下每次返回前会单独签发短期 GET URL。
//
// 键是 staffId + 对象名后缀（见 wxacodeCacheKey），不是裸 staffId：
// 普通码与海报码是**两个不同的码**（scene 不同、对象名不同），必须各占一条缓存。
// 曾经让两者共用一个键，导致后生成的顶掉前者；后来又干脆让海报码不进缓存——
// 那等于每次打开海报页都要同步走「调微信 + 写存储 + 刷 CDN」，海报页首屏
// 硬等 0.3~1s（2026-11-04 用户反馈「生成海报页很慢」就是这条）。
var (
	wxacodeMu    sync.Mutex
	wxacodeCache = map[string]wxacodeEntry{}
)

// wxacodeCacheMax 小程序码缓存条数上限。
// staffId 可被枚举，而每条缓存 miss 都会真调微信接口 + 写一次对象存储：
// 没有上限时，扫一段 staffId 就能把缓存撑成一张越来越大的表（同时也放大微信配额消耗）。
// 限流是第一道闸，容量上限是纵深防御——两者都不是「防止正常使用」，正常员工量远达不到这个数。
const wxacodeCacheMax = 4096

type wxacodeEntry struct {
	key       string    // 对象键，如 wxacode/12.jpg
	publicURL string    // 公开形态 URL（BaseURL/key），公开桶或本地私有兜底用
	expAt     time.Time // 二维码内容过期时间（按 cfg.WxacodeTTL）
	// env 生成这个码时用的环境版本。缓存命中要求它等于当前设置——
	// 否则后台把「正式版 / 体验版」切换后，已缓存的码仍指向旧版本，要等
	// 720 小时 TTL 到期才生效，表现为「设置改了没反应」。
	env string
	// appID 生成这个码时用的小程序 AppID。换绑凭据后旧缓存必须失效，
	// 否则企业换了自有小程序，扫旧码仍会落回旧小程序。
	appID string
}

// wxacodeCacheKey 缓存键 = staffId + 对象名后缀（普通码 ""、海报码 "_poster"）。
// 后缀与对象名用的是同一个值，所以「缓存分键」和「对象分名」永远同步，
// 不会出现「缓存分开了但还写同一个对象」或反过来。
func wxacodeCacheKey(staffID int64, suffix string) string {
	return strconv.FormatInt(staffID, 10) + suffix
}

// wxacodeCompanyCacheKey 企业码缓存键。刻意带 company_ 命名空间：
// 员工 staffId 与企业 companyId 都是自增整数，不加前缀会撞键并互相覆盖对象。
func wxacodeCompanyCacheKey(companyID int64) string {
	return "company_" + strconv.FormatInt(companyID, 10)
}

// wxacodePut 写入缓存并在接近上限时先淘汰：先清已过期的，仍满则按 expAt 淘汰最早的一半。
// 调用方不持锁（本函数内部加锁）。
func wxacodePut(key string, e wxacodeEntry) {
	wxacodeMu.Lock()
	defer wxacodeMu.Unlock()
	if _, exists := wxacodeCache[key]; !exists && len(wxacodeCache) >= wxacodeCacheMax {
		wxacodeEvictLocked()
	}
	wxacodeCache[key] = e
}

// wxacodeEvictLocked 淘汰：先删已过期的；删完仍满则删掉 expAt 最早的一半。
// 调用方必须已持有 wxacodeMu。
func wxacodeEvictLocked() {
	now := time.Now()
	for id, e := range wxacodeCache {
		if now.After(e.expAt) {
			delete(wxacodeCache, id)
		}
	}
	if len(wxacodeCache) < wxacodeCacheMax {
		return
	}
	// 按过期时间排序取最早的一半：保留离过期最远的（最可能还被用到的）那一半
	keys := make([]string, 0, len(wxacodeCache))
	for k := range wxacodeCache {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		return wxacodeCache[keys[i]].expAt.Before(wxacodeCache[keys[j]].expAt)
	})
	for _, k := range keys[:len(keys)/2] {
		delete(wxacodeCache, k)
	}
}

// getWXACode 小程序码生成器的间接层：生产指向 wechat.GetWXACode。
// 抽这一层的唯一目的是可测——微信接口要外网 + 真凭据，注入后才能在单测里覆盖
// 「固定对象名覆盖写 → CDN 刷新」这条支线（见 TestCDNRefreshOnOverwritePaths）。
var getWXACode = wechat.GetWXACode

// code2Session 的间接层定义在 login_wechat.go（登录链路先引入），本文件的公开
// openid 端点复用同一个变量：两处都必须在单测里注入，拆成两个反而会出现
// 「测了登录那条、公开这条仍打真接口」的盲区。

// wxacodeParams 组装出码参数：page 默认首页，环境版本取后台设置。
//
// check_path 与 env_version 必须联动：微信的 check_path 语义是「page 是否存在于
// **该环境版本**」。正式版未发布时 release + check_path=true 必然 41030
// （验收期就是这个坑），而体验版 / 开发版的页面集合与现网不同，校验只会误拒，
// 所以非 release 一律不校验。设置项见 sys_setting.wxacode_env_version。
func wxacodeParams(scene, page string) wechat.WXACodeParams {
	env := strings.ToLower(strings.TrimSpace(setting.GetString("wxacode_env_version", "release")))
	if env != "trial" && env != "develop" {
		env = "release"
	}
	return wechat.WXACodeParams{
		Scene:      scene,
		Page:       page,
		EnvVersion: env,
		CheckPath:  env == "release",
	}
}

// RegisterWechat 小程序码接口：按 staffId 生成（写入当前存储驱动）小程序码，返回可访问 URL
// 海报合成放在小程序端 canvas；后端只负责产出小程序码图片，存到 local/minio/oss 后返回访问 URL。
// 私有桶（STORAGE_PUBLIC=false）下，返回的是限时签名 GET URL，避免把对象设为公开读。
//
// refresher 可选：小程序码对象名固定（默认码 wxacode/<staffID>.jpg、海报码
// wxacode/<staffID>_poster.jpg），TTL 到期重新生成 = 覆盖写，
// 覆盖后要让 CDN 边缘失效，否则已分享出去的旧链接会一直拿到旧图
// （2026-10-23 之前刷新只挂在随机名的上传接口，这条覆盖路径根本没触发）。
func RegisterWechat(r *gin.Engine, db *gorm.DB, cfg config.Config, res storage.Resolver, refresher storage.CDNRefresher) {
	// 小程序码对象键固定是 p/wxacode/<staffID>.jpg（平台前缀），所以实例也只能用
	// 平台那一份：键在平台前缀下、内容写进客户桶，取图必然 404。
	// 注意这与「按 staffId 归属租户取**凭据**」不冲突——用的是客户的小程序 AppID，
	// 但产出的图是平台自己生成的资源，由平台 nginx 的 /uploads/ 回退段托管。
	up := res.Platform()
	// 按租户取凭据：staffId / companyId → 该企业的小程序凭据，未配则回落
	// 全局设置（sys_setting）与环境变量。取值链见 wxAppOf。
	// 之所以不写成「平台模式走全局、企业版走租户」两条分支：全局那一份本来就是
	// 回落链的最后一环，租户没配时 wxAppOf 自动落到它，行为与改造前一致。
	tenantWC := func(companyID int64) wechat.Config {
		return wxAppOf(db, companyID, cfg)
	}

	// 微信身份换取（公开）：小程序 wx.login 的 code → openid。
	//
	// 限流：这个端点**无鉴权**且 companyId 由客户端自填（可枚举）。虽然伪造
	// companyId 只会让 code2session 失败（微信校验 appid 与 code 同属一个小程序），
	// 但一个脚本照样能拿随机 code 打爆微信的 jscode2session 配额，耗尽后所有
	// 正常用户的微信登录一起失败——这是公开的免费外部资源，必须有闸门。
	// 阈值复用 wxacode_rate_limit_per_min：两个端点都是「每 IP 每分钟调用微信
	// 公开接口」的同类保护，管理员只需调一个旋钮；但**各自独立计数**，
	// 打开小程序码不会吃掉身份换取的配额（反之亦然）。
	openidLimiter := middleware.NewRateLimiter(func() int {
		return setting.GetInt("wxacode_rate_limit_per_min", 30)
	}, 30, time.Minute).
		WithMessage("微信身份验证过于频繁，请稍后再试")

	// 无论是否配置小程序码凭据都注册；未配置时返回明确错误，前端据此降级（不影响账号密码登录/申请）。
	r.POST("/api/wechat/openid", openidLimiter.Handler(), func(c *gin.Context) {
		var req struct {
			Code string `json:"code"`
			// 客户端按自己所属租户填（企业独立版固定、平台模式粘滞，见 miniprogram/utils/tenant.ts）。
			// 可以被伪造，但伪造只会让 code2session 失败：微信会校验 appid 与 code
			// 是否同属一个小程序，拼不出「能用的错凭据」。所以这里信任入参，
			// 换来的是「不必为每个 code 反查员工」。
			CompanyID int64 `json:"companyId"`
		}
		if c.ShouldBindJSON(&req) != nil || req.Code == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "缺少 code"})
			return
		}
		// 两套凭据自动匹配：企业自有小程序与平台版小程序的 code 都能换取对应 openid。
		// 逐套尝试时微信自己校验 appid 与 code 是否同属一个小程序，不信任客户端 companyId。
		candidates := candidateWXApps(db, cfg, req.CompanyID)
		if len(candidates) == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未配置小程序 AppID / WX_APPSECRET"})
			return
		}
		var openid string
		var lastErr error
		for _, wc := range candidates {
			if got, _, err := code2Session(wc, req.Code); err == nil && got != "" {
				openid = got
				break
			} else {
				lastErr = err
			}
		}
		if openid == "" {
			if lastErr == nil {
				lastErr = fmt.Errorf("微信身份换取失败")
			}
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": redactWXSecretText(lastErr.Error())})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "openid": openid})
	})

	// 小程序码是**公开**接口（访客扫码看名片就要取，不能挂鉴权），
	// 但一次 cache miss = 一次真实微信接口调用（有配额）+ 一次对象存储写入，
	// staffId 又是可枚举的整数——没有闸门时，一个脚本就能打光微信配额并撑爆内存缓存。
	// 所以按客户端 IP 限流：正常分享点开远达不到这个频率，撞线的只有扫号行为
	// （不同 staffId 也走同一个桶——扫号正是靠换 staffId 放大调用量的）。
	wxacodeLimiter := middleware.NewRateLimiter(func() int {
		return setting.GetInt("wxacode_rate_limit_per_min", 30)
	}, 30, time.Minute).
		WithMessage("小程序码生成过于频繁，请稍后再试")

	r.GET("/api/wechat/wxacode", wxacodeLimiter.Handler(), func(c *gin.Context) {
		staffID, _ := strconv.ParseInt(c.Query("staffId"), 10, 64)
		companyID, _ := strconv.ParseInt(c.Query("companyId"), 10, 64)
		// 两种码互斥且必填其一：同时传会让 scene / page / 对象键取哪种产生歧义，
		// 曾经那类「两个参数都在、静默优先某一个」的坑最容易让来源统计失真。
		if (staffID <= 0) == (companyID <= 0) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请提供 staffId 或 companyId（二选一）"})
			return
		}
		isCompany := companyID > 0

		// 未配置凭据时降级为明确错误：放在请求期判定（而非注册期一次性判定），
		// 这样后台补上 AppID 后立刻可用，无需重启进程。
		// 员工码按 staffId 归属租户取；企业码按 companyId 取（公开接口，不信任
		// 客户端传来的租户，但企业码本来就要为这家企业出码，且只校验启用状态）。
		wcCompanyID := companyID
		if !isCompany {
			wcCompanyID = companyIDOf(db, staffID)
		}
		wc := tenantWC(wcCompanyID)
		if wc.AppID == "" || wc.AppSecret == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未配置小程序 AppID / WX_APPSECRET"})
			return
		}

		// page 按码类型固定，不接受客户端传入：否则公开端点可被拿去给任意页面出码，
		// 且 check_path=true 时会把错误页面暴露成微信原始报错。
		var page, scene, cacheKey, rel string
		var suffix string
		if isCompany {
			// 停用 / 不存在的企业不允许出码：企业码是要印刷出去的官方物料，
			// 扫出来若落在停用企业上，会把「已停业」当门面展示。
			var comp model.Company
			if db.Select("id", "status").Where("id = ? AND status = ?", companyID, "enabled").
				First(&comp).Error != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业不存在或已停用"})
				return
			}
			// 企业码落在独立的企业名片页（不是名片墙 / 默认员工名片）：
			// 线下分享要让对方先看到「这家企业是谁」，再自行选择某位员工名片，
			// 与员工名片码形成清晰区分。
			page = "pages/company-card/company-card"
			scene = "companyId=" + strconv.FormatInt(companyID, 10) + "&from=company"
			cacheKey = wxacodeCompanyCacheKey(companyID)
			rel = fmt.Sprintf("wxacode/company_%d.jpg", companyID)
		} else {
			page = "pages/index/index"
			// from 标记（仅认 whitelist 的 "poster"，其余一律忽略——防止任意字符串
			// 被埋进小程序码 scene）。poster 页生成码时带 &from=poster，使扫海报进来的
			// 访客来源可归为 poster，与「扫普通码」区分（两者 scene 都是 scan 区间）。
			fromMark := c.Query("from")
			if fromMark != "poster" {
				fromMark = ""
			}
			suffix = ""
			if fromMark == "poster" {
				suffix = "_poster"
			}
			scene = "staffId=" + strconv.FormatInt(staffID, 10)
			if fromMark == "poster" {
				scene += "&from=poster"
			}
			// 对象名后缀 / 缓存键后缀：海报码与普通码是两个不同的码，落不同对象、占不同缓存条目。
			// 后缀**只由 fromMark 决定**，与 env 无关：切环境版本时靠 entry.env 判失效，
			// 若把它编进对象名，每切一次版本就会在存储里留一份新的孤儿文件。
			cacheKey = wxacodeCacheKey(staffID, suffix)
			rel = fmt.Sprintf("wxacode/%d%s.jpg", staffID, suffix)
		}
		// 出码参数先算出来：缓存命中判断要用到 env（见 wxacodeEntry.env），
		// 不能等真正生成时才算。
		p := wxacodeParams(scene, page)

		var e wxacodeEntry
		var ok bool
		// 1) 命中缓存且二维码内容未过期：直接取（私有桶下当场签发短期 URL）
		wxacodeMu.Lock()
		e, ok = wxacodeCache[cacheKey]
		wxacodeMu.Unlock()
		// 命中条件必须同时带 env 与 appID：前者防「切环境版本后仍发旧码」，
		// 后者防「换小程序凭据后仍发旧 AppID 的码」，两者都要等 TTL 到期才自愈。
		if ok && time.Now().Before(e.expAt) && e.env == p.EnvVersion && e.appID == wc.AppID {
			url, err := resolveWxacodeURL(e, cfg, up)
			if err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": redactWXSecretText(err.Error())})
				return
			}
			c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"url": url}})
			return
		}

		// 2) 重新生成：调微信 -> 写入当前存储驱动 -> 缓存
		b, err := getWXACode(wc, p)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": redactWXSecretText(err.Error())})
			return
		}
		// 写入侧接线：平台资源固定 ScopePlatform，落到 p/ 前缀；
		// 端上契约不变（仍是 <origin>/uploads/<key>），私有桶签名按 p/ 前缀 key 走。
		key, kerr := storage.ObjectKeyFor(storage.ScopePlatform, 0, rel)
		if kerr != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": redactWXSecretText(kerr.Error())})
			return
		}
		publicURL, err := up.SaveBytes(key, b, "image/jpeg")
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": redactWXSecretText(err.Error())})
			return
		}
		scheduleMirror(0, key)
		e = wxacodeEntry{key: key, publicURL: publicURL, expAt: time.Now().Add(wxacodeTTL(cfg)), env: p.EnvVersion, appID: wc.AppID}
		wxacodePut(cacheKey, e)
		// 固定对象名的覆盖写：刷新的是公开形态 URL（私有桶下返回的短期签名 URL 每次都变，
		// 交给 CDN 刷也没有意义；私有桶本身也不该被 CDN 缓存）
		refreshCDN(db, refresher, e.publicURL)

		url, err := resolveWxacodeURL(e, cfg, up)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": redactWXSecretText(err.Error())})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"url": url}})
	})
}

// wxacodeCacheBustURL 给公开形态的码图 URL 追加环境版本查询参数。
//
// 对象键固定（p/wxacode/<staffID>.jpg、company_<cid>.jpg），切 wxacode_env_version
// 时是原地覆盖写；而 /uploads/ 其余静态资源在 CDN / nginx 按 immutable 长缓存，
// 旧 URL 会继续被 EdgeOne 和浏览器喂一年，表现为「刚生成的体验版码扫出来还是正式版」。
// 把 env 编进 URL 查询串后，切换版本天然换缓存键，无需手工刷 CDN；签名 URL 本身
// 每次重签且不进 CDN 缓存，不追加。
func wxacodeCacheBustURL(u, env string) string {
	if u == "" || env == "" {
		return u
	}
	sep := "?"
	if strings.Contains(u, "?") {
		sep = "&"
	}
	return u + sep + "env=" + env
}

// resolveWxacodeURL 公开桶返回公开 URL；私有桶（且存储支持签名）返回限时 GET URL（每次重签，1 小时有效）。
// 本地驱动无 Signer：静态路由已托管，回退公开 URL。
func resolveWxacodeURL(e wxacodeEntry, cfg config.Config, up storage.Uploader) (string, error) {
	if effectivePublic(cfg) {
		return wxacodeCacheBustURL(e.publicURL, e.env), nil
	}
	if s, ok := up.(storage.Signer); ok {
		// 签名时长取系统设置（默认 1 小时），下限 1 分钟
		return s.SignGetURL(e.key, signTTL("wxacode_sign_ttl_minutes", 60))
	}
	return wxacodeCacheBustURL(e.publicURL, e.env), nil
}

// resolveWXAppID 小程序 AppID：优先取系统设置 wx_appid，留空时回退环境变量 WX_APPID。
// 留空回退而非「设置项存在就覆盖」，是因为 seed 会把 wx_appid 写成空串——
// 若直接以设置为准，会让既有只配了环境变量的部署凭空失效。
func resolveWXAppID(cfg config.Config) string {
	if v := strings.TrimSpace(setting.GetString("wx_appid", "")); v != "" {
		return v
	}
	return cfg.WXAppID
}

// resolveWXAppSecret 与 resolveWXAppID 同构：优先取系统设置 wx_appsecret（界面里以掩码展示、
// 提交后仅存库不回传），留空回退环境变量 WX_APPSECRET。
func resolveWXAppSecret(cfg config.Config) string {
	if v := strings.TrimSpace(setting.GetString("wx_appsecret", "")); v != "" {
		return v
	}
	return cfg.WXAppSecret
}

// ---- 按租户取小程序凭据 ----
//
// 小程序有两种形态，凭据来源不同：
//   平台模式（一个 appid 服务所有企业）→ sys_setting 的全局那一份就够；
//   企业独立版（每企业一个 appid，共用同一套后端）→ 必须用该企业自己那份。
//
// 所以取值链是三级回落：**租户凭据 → 全局设置 → 环境变量**。
// 平台模式的租户不配凭据，自动落到第二级，行为与改造前完全一致。

var (
	wxAppMu    sync.Mutex
	wxAppCache = map[int64]wxAppEntry{}
)

type wxAppEntry struct {
	appID     string
	appSecret string
	expAt     time.Time
}

// wxAppCacheTTL 租户凭据的缓存时长。设置成短 TTL 而不是「改完即失效」：
// 后台保存时已经主动清缓存（见 clearWXAppCache），这里的 TTL 只是兜底，
// 兼顾「不每请求查库」与「改错了最多 30 秒就恢复」。
const wxAppCacheTTL = 30 * time.Second

// clearWXAppCache 后台保存租户凭据后调用：改完立刻生效，不用等 TTL。
func clearWXAppCache(companyID int64) {
	wxAppMu.Lock()
	delete(wxAppCache, companyID)
	wxAppMu.Unlock()
}

// tenantWXApp 读租户的小程序凭据。**必须成对返回**：只配了 appid 或只配了
// appsecret 时按「没配」处理——半配置比不配更危险，会拼出
// 「平台的 appid + 企业的 secret」这种组合，生成出来的码谁也扫不开，
// 而报错信息只会指向微信侧，极难查。后台界面也是成对保存的。
func tenantWXApp(db *gorm.DB, companyID int64) (string, string) {
	if db == nil || companyID <= 0 {
		return "", ""
	}
	wxAppMu.Lock()
	e, ok := wxAppCache[companyID]
	wxAppMu.Unlock()
	if ok && time.Now().Before(e.expAt) {
		return e.appID, e.appSecret
	}
	var row model.CompanyWXApp
	err := db.Where("company_id = ?", companyID).First(&row).Error
	appID, appSecret := "", ""
	if err == nil {
		appID = strings.TrimSpace(row.AppID)
		appSecret = strings.TrimSpace(row.AppSecret)
	}
	if appID == "" || appSecret == "" {
		appID, appSecret = "", ""
	}
	wxAppMu.Lock()
	wxAppCache[companyID] = wxAppEntry{appID: appID, appSecret: appSecret, expAt: time.Now().Add(wxAppCacheTTL)}
	wxAppMu.Unlock()
	return appID, appSecret
}

// wxAppOf 完整取值链：租户凭据 → 全局设置 → 环境变量。
func wxAppOf(db *gorm.DB, companyID int64, cfg config.Config) wechat.Config {
	appID, appSecret := tenantWXApp(db, companyID)
	if appID == "" || appSecret == "" {
		return wechat.Config{AppID: resolveWXAppID(cfg), AppSecret: resolveWXAppSecret(cfg)}
	}
	return wechat.Config{AppID: appID, AppSecret: appSecret}
}

// ---- staffId → companyID ----
//
// wxacode 是公开接口（访客扫码看名片就要取，不能挂鉴权），所以不能信客户端
// 传的 companyId——伪造它就能让别的企业的码用错 appid 生成。可靠路径是
// staffId → employee.company_id：staffId 是全局唯一主键，伪造不了归属。
//
// 但每次请求回表 employee 会在扫描洪峰时打到主库，所以加一层短缓存。
// 员工归属企业几乎不变；负结果（staffId 不存在 → 0）也缓存，
// 否则枚举 staffId 扫号时会变成「每次 miss 都查一次库」。
var (
	staffCompanyMu    sync.Mutex
	staffCompanyCache = map[int64]staffCompanyEntry{}
)

type staffCompanyEntry struct {
	companyID int64
	expAt     time.Time
}

const staffCompanyTTL = 5 * time.Minute
const staffCompanyCacheMax = 8192

// companyIDOf staffId → 租户。查库失败或 staffId 不存在都返回 0（= 用全局凭据），
// 不阻断出码——码出不来是整条分享链断掉，比用错一次凭据严重得多。
func companyIDOf(db *gorm.DB, staffID int64) int64 {
	if db == nil || staffID <= 0 {
		return 0
	}
	now := time.Now()
	staffCompanyMu.Lock()
	e, ok := staffCompanyCache[staffID]
	staffCompanyMu.Unlock()
	if ok && now.Before(e.expAt) {
		return e.companyID
	}
	var cid int64
	if err := db.Model(&model.Employee{}).Where("staff_id = ?", staffID).
		Select("company_id").Scan(&cid).Error; err != nil {
		cid = 0
	}
	staffCompanyMu.Lock()
	if len(staffCompanyCache) >= staffCompanyCacheMax {
		// 直接清空而不是逐个淘汰：这是纯缓存，重建成本只是一次主键查询
		staffCompanyCache = map[int64]staffCompanyEntry{}
	}
	staffCompanyCache[staffID] = staffCompanyEntry{companyID: cid, expAt: now.Add(staffCompanyTTL)}
	staffCompanyMu.Unlock()
	return cid
}

// wxacodeTTL 小程序码缓存有效期：优先取系统设置 upload/wxacode_ttl_hours，
// 未配置 / 非法时回退 config.WxacodeTTL（环境变量或默认 720h）。
// 让「小程序码缓存时长」从系统设置界面可改，而不再写死在环境变量。
func wxacodeTTL(cfg config.Config) time.Duration {
	h := setting.GetInt("wxacode_ttl_hours", int(cfg.WxacodeTTL.Hours()))
	if h <= 0 {
		h = int(cfg.WxacodeTTL.Hours())
	}
	return time.Duration(h) * time.Hour
}
