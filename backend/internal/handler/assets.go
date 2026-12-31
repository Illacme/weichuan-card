package handler

import (
	"fmt"
	"net/http"
	"path"
	"strconv"
	"strings"

	"weichuan/internal/assets"
	"weichuan/internal/industrypack"
	"weichuan/internal/middleware"
	"weichuan/internal/model"
	"weichuan/internal/storage"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// RegisterAssets 注册「常用开源素材库」接口：
//
//	GET  /api/assets/file/*path    素材预览图。公开 + 长缓存：素材是通用图形、
//	                                不含租户数据；<img> 标签也无法带 Authorization 头，
//	                                公开可避免任何部署形态（同源/跨域/CDN）下的预览问题。
//	GET  /api/assets/posters       海报素材清单（公开：员工在小程序里挑分享背景用）
//	GET  /api/admin/assets/library 素材清单（管理员登录态）
//	POST /api/admin/assets/adopt   采用素材：把内嵌素材复制进上传存储，返回与普通
//	                                上传完全同构的 URL（管理员登录态）
//
// 采用（adopt）而非直接引用素材库 URL 的原因：产物落进上传存储后，
// URL / CDN / 下游消费（小程序 <image>）与普通上传零差异，不引入新的依赖域。
//
// refresher 可选：采用路径是固定对象名（library/<素材ID>.<ext>），重复采用 = 覆盖写，
// 这是全系统少数几个「同名不同内容」的场景（素材库升级换了图），覆盖后必须让 CDN
// 边缘失效——2026-10-23 之前刷新只挂在上传接口（对象名随机、永不覆盖），等于没接线。
func RegisterAssets(r *gin.Engine, db *gorm.DB, res storage.Resolver, refresher storage.CDNRefresher) {
	r.GET("/api/assets/file/*path", assetFileHandler)
	r.GET("/api/assets/posters", posterListHandler)
	r.GET("/api/admin/assets/library", middleware.AuthMiddleware(db, "admin"), libraryListHandler)
	r.GET("/api/admin/assets/recommended", middleware.AuthMiddleware(db, "admin"), assetRecommendedHandler(db))
	r.POST("/api/admin/assets/adopt", middleware.AuthMiddleware(db, "admin"), assetAdoptHandler(db, res, refresher))
}

// RecommendIconLimit 推荐位一次给几张。
//
// 10 = 弹窗网格 5 列 × 2 排，正好填满一屏又不把下面的分类列表挤出去；
// 也不超过 MaxPageSize。
const RecommendIconLimit = 10

// recommendGroup 某一分类的推荐结果。三组（图标 / 封面 / 海报）结构相同。
type recommendGroup struct {
	Category string        `json:"category"`
	Keywords []string      `json:"keywords"`
	Items    []assets.Item `json:"items"`
}

// packRecommendedGroups 按包关键词解析三组推荐素材（icon/cover/poster）。
//
// 平台包详情与企业素材选择器共用这一处：企业侧按会话取企业绑定的包 code，
// 平台侧按正在看的包 code，两侧看到的缩略图必须与关键词同出一源。
// 某组关键词为空就保持空数组，不碰 assets.List——List 对空关键词不设过滤，
// 会把整个素材库当成本行业常用，而界面上看起来一切正常。
func packRecommendedGroups(code string) []recommendGroup {
	groups := []recommendGroup{
		{Category: "icon", Keywords: []string{}, Items: []assets.Item{}},
		{Category: "cover", Keywords: []string{}, Items: []assets.Item{}},
		{Category: "poster", Keywords: []string{}, Items: []assets.Item{}},
	}
	for i, field := range []string{"icon", "cover", "poster"} {
		kws := packAssetKeywords(code, field)
		if len(kws) == 0 {
			continue
		}
		list := assets.List(assets.Query{
			Page:     1,
			Size:     RecommendIconLimit,
			Type:     field,
			Keywords: kws,
		})
		groups[i].Keywords = kws
		groups[i].Items = list.Items
	}
	return groups
}

// assetRecommendedHandler 返回「本行业常用」素材，按分类分组。
//
// 关键词来自企业绑定的行业包：图标用 iconKeywords（行业词，如 工程/配电），
// 封面 / 海报用 coverKeywords / posterKeywords（风格场景词，如 专业/高端；见
// gen_library.py 的 STYLE_SCENE_TAGS）。三组各自按本分类关键词查，互不串味。
// 素材上另打的通用行业词（商务/企业/服务）只作兜底标签，包不拿它做推荐。
//
// 为什么不把推荐塞进 /library 的响应里：推荐与筛选正交——切分类、翻页、搜关键字
// 都不该重算推荐，混进同一个响应要么重复计算、要么让「翻到第 3 页还有推荐吗」
// 这种问题变得没有答案。前端并发拉两个接口，失败时只是少一排图。
//
// 三种「没有推荐」都是正常态，一律回 code=0 + 空数组，让前端整条不渲染：
// 平台超管（无企业）、企业没开通行业包、包已随二进制下线或本包没给关键词。
// 只有「会话指向的企业查不到」回 code=1——那是数据不一致，不该装成正常。
// packAssetKeywords 取某行业包某一分类的关键词；包不存在 / 没给关键词都返回空。
//
// 抽成函数是为了能被用例直接盯住最后一种情况：**关键词为空绝不能走到 assets.List**。
// List 对空 Keywords 不做过滤，会把整个素材库当成本行业常用——推荐位变成「随便推荐」，
// 而界面上看起来一切正常（有图、能点、能采用），没人会怀疑。
func packAssetKeywords(code string, field string) []string {
	if code == "" {
		return nil
	}
	p, err := industrypack.Get(code)
	if err != nil {
		// 包已从二进制里移除：老企业仍记着这个 code，这不是故障，只是没有推荐
		return nil
	}
	var raw []string
	switch field {
	case "icon":
		raw = p.Assets.IconKeywords
	case "cover":
		raw = p.Assets.CoverKeywords
	case "poster":
		raw = p.Assets.PosterKeywords
	}
	out := make([]string, 0, len(raw))
	for _, k := range raw {
		if k = strings.TrimSpace(k); k != "" {
			out = append(out, k)
		}
	}
	return out
}

func assetRecommendedHandler(db *gorm.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		// groups 恒为三组（icon/cover/poster），每组即使空也带分类名，前端据此按 tab 取。
		// 顶层单组字段已随旧前端一并移除。
		groups := []recommendGroup{
			{Category: "icon", Keywords: []string{}, Items: []assets.Item{}},
			{Category: "cover", Keywords: []string{}, Items: []assets.Item{}},
			{Category: "poster", Keywords: []string{}, Items: []assets.Item{}},
		}
		respond := func() {
			c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"groups": groups}})
		}
		cid := middleware.CurrentCompanyID(c)
		if cid == 0 {
			// 平台超管没有所属企业，也就没有行业包
			respond()
			return
		}
		var comp model.Company
		// 不用 First：查不到会打 error 日志，而「企业已删、会话还在」是真实可能的三态之一
		res := db.Select("id", "industry_pack_code").Limit(1).Find(&comp, "id = ?", cid)
		if res.Error != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "读取企业信息失败"})
			return
		}
		if res.RowsAffected == 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业不存在"})
			return
		}
		groups = packRecommendedGroups(comp.IndustryPackCode)
		respond()
	}
}

// assetFileHandler 提供素材预览图（选择器缩略图 + 原图）。
func assetFileHandler(c *gin.Context) {
	rel := strings.TrimPrefix(c.Param("path"), "/")
	// 双保险：显式拒绝穿越路径（assets.ReadFile 与 io/fs 语义本身也会拒）
	if rel == "" || path.IsAbs(rel) || strings.Contains(rel, "..") {
		c.JSON(http.StatusNotFound, gin.H{"code": 404, "msg": "not found"})
		return
	}
	data, err := assets.ReadFile(rel)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"code": 404, "msg": "not found"})
		return
	}
	// 素材不可变：长缓存 + immutable，CDN 边缘可长期持有
	c.Header("Cache-Control", "public, max-age=31536000, immutable")
	c.Data(http.StatusOK, assets.ContentType(rel), data)
}

// libraryListHandler 返回素材清单（分页 + 分类/调性/关键字过滤，管理员登录态）。
//
// 查询参数：page（缺省 1）/ size（缺省 24，上限 60）/ type（用途分类，空=全部）/
// style（视觉调性，空=全部）/ keyword（名称或标签匹配）。
//
// 两个筛选维度正交：type 是「用在哪」（图标/封面/LOGO/头像/背景），
// style 是「什么气质」（简约清晰/温暖自然/轻奢尊贵/柔美清新/光影流动）。
// 同时返回 styleCounts——当前 分类+关键字 下各调性的素材数，前端据此隐藏
// 0 结果的调性（例如图标分类下只有「简约清晰」，就没必要把五档全列出来）。
func libraryListHandler(c *gin.Context) {
	m, err := assets.Load()
	if err != nil {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "素材库加载失败"})
		return
	}
	page, _ := strconv.Atoi(c.Query("page"))
	size, _ := strconv.Atoi(c.Query("size")) // 解析失败→0，由 List 回落默认值
	res := assets.List(assets.Query{
		Page:    page,
		Size:    size,
		Type:    c.Query("type"),
		Style:   c.Query("style"),
		Keyword: c.Query("keyword"),
	})
	c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
		"version":     m.Version,
		"categories":  m.Categories,
		"styles":      m.Styles,
		"items":       res.Items,
		"total":       res.Total,
		"page":        res.Page,
		"size":        res.Size,
		"pages":       res.Pages,
		"styleCounts": res.StyleCounts,
	}})
}

// posterListHandler 返回海报素材清单（公开端点，供小程序「选海报背景」用）。
//
// 为什么单开一个端点而不是放开 /api/admin/assets/library：后者带管理员登录态，
// 且会返回全量 900+ 素材（含图标配色变体），给小程序用既越权也浪费流量。
// 这里只回 poster 分类，字段也压到小程序真正需要的四五个。
//
// 素材是通用的、不含租户数据，公开无信息泄露风险；海报背景由分享者本人挑选，
// 也不需要鉴权（未登录的访客打开别人分享的海报页同样要能换背景再看）。
func posterListHandler(c *gin.Context) {
	m, err := assets.Load()
	if err != nil {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "素材库加载失败"})
		return
	}
	// 海报全量下发，不分页：小程序一次拉全后在本地横滑选择，省掉翻页交互。
	// 必须走 All 而不是 List——List 把 size 夹到 MaxPageSize(60)，而海报已有 89 张，
	// 走 List 会静默少发 17 张（员工看不到、也没人报错）。
	posters := assets.All("poster")
	items := make([]gin.H, 0, len(posters))
	for _, it := range posters {
		thumb := it.Thumb
		if thumb == "" {
			thumb = it.File // 清单里 thumb 缺省时退回原图，别给前端一个空 src
		}
		items = append(items, gin.H{
			"id":    it.ID,
			"name":  it.Name,
			"style": it.Style,
			// light：浅色底素材，端上据此切深字系（不区分就会在浅底上画白字）
			"light": it.Light,
			// group：主题分组（term/festival/business），端上背景筛选胶囊用
			"group": it.Group,
			// file 是内嵌素材路径（posters/xx.jpg），统一补成可直取的 URL；
			// 小程序再过 assetUrl 拼成绝对地址（canvas 的 img.src 不认相对路径）。
			"file":  "/api/assets/file/" + it.File,
			"thumb": "/api/assets/file/" + thumb,
		})
	}

	// dailyBackgrounds：「跟随当日风格」的轮换池，取纯背景分类（无烧字标题，
	// 顶部留白正好用来现写日期）。当前 77 张随清单一次下发，但小程序**不把它们
	// 塞进背景条**——只在跟随开启且今天非节日/非节气时按 dayOfYear 选一张，
	// 避免长列表把「快速分享」变成「滑半天找图」。同样走 All 才不会被 60 条截断。
	backgroundsRaw := assets.All("background")
	backgrounds := make([]gin.H, 0, len(backgroundsRaw))
	for _, it := range backgroundsRaw {
		file := it.Thumb
		if file == "" {
			file = it.File
		}
		backgrounds = append(backgrounds, gin.H{
			"id":    it.ID,
			"name":  it.Name,
			"style": it.Style,
			// 当日背景池里也有浅色纯背景（pearl / linen / mint 等），同样要带明暗标记
			"light": it.Light,
			"file":  "/api/assets/file/" + file,
		})
	}
	c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
		"version": m.Version,
		// assetsRev 只覆盖海报 + 背景池：端上按它做缩略图增量缓存。
		// 不能用 m.Version——那是全库版本，改个图标就会让海报缓存全量失效。
		"assetsRev":   assets.PosterAssetRev(),
		"items":       items,
		"backgrounds": backgrounds,
	}})
}

// adoptLibraryAsset 把内嵌素材复制进平台上传存储并返回 URL。
//
// 写入侧固定**平台实例**、对象键 p/library/<素材ID>.<ext>（见 storage.ObjectKeyFor）：
// p/ 前缀由平台 nginx 的 /uploads/ 回退段托管，写进客户桶会「键在平台前缀下、内容在
// 客户桶里」——取图 404，且因为采用是幂等覆盖写，第一次不会有人发现。
//
// 抽成共享函数给两条路径用：管理员「素材采用」接口与行业包分类默认封面落地。
// 两处必须同键、同镜像调度、同 CDN 失效——重复采用是覆盖写，必须让 CDN 边缘失效，
// 否则已经采用过该素材的页面会继续拿到旧图。
func adoptLibraryAsset(db *gorm.DB, res storage.Resolver, refresher storage.CDNRefresher, item *assets.Item) (string, error) {
	if res == nil {
		return "", storage.ErrNoUploader
	}
	up := res.Platform()
	if up == nil {
		return "", storage.ErrNoUploader
	}
	data, err := assets.ReadFile(item.File)
	if err != nil {
		return "", fmt.Errorf("读取素材文件失败：%w", err)
	}
	ext := path.Ext(item.File)
	if ext == "" {
		return "", fmt.Errorf("素材 %s 缺少扩展名", item.ID)
	}
	rel := "library/" + item.ID + ext
	objKey, err := storage.ObjectKeyFor(storage.ScopePlatform, 0, rel)
	if err != nil {
		return "", err
	}
	url, err := up.SaveBytes(objKey, data, assets.ContentType(item.File))
	if err != nil {
		return "", err
	}
	scheduleMirror(0, objKey)
	refreshCDN(db, refresher, url)
	return url, nil
}

// assetAdoptHandler 采用素材：复制进上传存储并返回 URL。
//
// 写的是**平台实例**，不是当前租户的实例：对象键是 p/library/<素材ID>.<ext>
// （见 adoptLibraryAsset）。键前缀与实例必须同源。
func assetAdoptHandler(db *gorm.DB, res storage.Resolver, refresher storage.CDNRefresher) gin.HandlerFunc {
	return func(c *gin.Context) {
		up := res.Platform()
		if up == nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "存储未初始化"})
			return
		}
		var req struct {
			ID string `json:"id"`
		}
		if c.ShouldBindJSON(&req) != nil || req.ID == "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}
		item, err := assets.Find(req.ID)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "素材不存在"})
			return
		}
		url, err := adoptLibraryAsset(db, res, refresher, item)
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "采用失败：" + err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{
			"url": url,
			"item": gin.H{
				"id": item.ID, "name": item.Name, "category": item.Category,
			},
		}})
	}
}
