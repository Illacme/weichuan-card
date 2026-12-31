package handler

// 行业包的只读接口（平台超管）。
//
// 为什么单独注册而不再往 companies.go 里塞：行业包是**平台侧的开通资产**，
// 权限口径（仅平台超管）与生命周期（随二进制走）都和租户内容不同，单独一组
// 路由更容易在契约里看清它们属于哪一层。
//
// 本文件主要是读路径；写路径有三条：开通企业时套包（见 industry_pack.go 与
// companies.go 的 POST /api/admin/companies）、未绑定企业首次绑包 / 已绑定企业换包
// （见 industry_pack_bind.go 与下方 .../industry-pack/bind、.../switch）、
// 按当前版本升级（见 industry_pack_upgrade.go 与下方 .../upgrade）；
// 升级预览 .../industry-pack/preview 同为读路径（与升级共用计划计算，不写库）。

import (
	"errors"
	"log"
	"net/http"
	"strconv"
	"time"

	"weichuan/internal/assets"
	"weichuan/internal/industrypack"
	"weichuan/internal/middleware"
	"weichuan/internal/model"
	"weichuan/internal/mptemplate"
	"weichuan/internal/storage"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// packContentView 默认板块标题。null = 本包不设定（端上沿用写死的默认名），
// 空串 = 明确回落默认名——两者端上呈现相同，保留区别是为了以后升级 diff 能分辨
// 「客户清空过」和「包没给过」（见 industrypack.Content）。
type packContentView struct {
	IntroTitle       *string `json:"introTitle"`
	AchievementTitle *string `json:"achievementTitle"`
	ServiceTitle     *string `json:"serviceTitle"`
	LeadEntryTitle   *string `json:"leadEntryTitle"`
}

// packWorkflowView 流程开关默认值。null = 本包不设定（沿用建企业的缺省值）。
type packWorkflowView struct {
	ShowLeadEntry   *bool `json:"showLeadEntry"`
	LeadPromiseDays *int  `json:"leadPromiseDays"`
}

// packAssetsView 推荐素材关键词：图标带行业标签，封面/海报带通用行业标签（见 industrypack.Assets）。
type packAssetsView struct {
	IconKeywords   []string `json:"iconKeywords"`
	CoverKeywords  []string `json:"coverKeywords,omitempty"`
	PosterKeywords []string `json:"posterKeywords,omitempty"`
}

// packRecommendedItemView 包详情里推荐素材的一条缩略图。
// 只下发展示真正要用的三列：前端喂 libraryFileUrl(thumb)，不拿 id 反查素材库。
type packRecommendedItemView struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Thumb string `json:"thumb"`
}

// packRecommendedGroupView 一组推荐素材（icon/cover/poster）。
// keywords 与 items 由同一份包关键词解析，运营能对着标签看图，不会「词是 A、图是 B」。
type packRecommendedGroupView struct {
	Category string                    `json:"category"`
	Keywords []string                  `json:"keywords"`
	Items    []packRecommendedItemView `json:"items"`
}

func toPackRecommendedGroupViews(groups []recommendGroup) []packRecommendedGroupView {
	out := make([]packRecommendedGroupView, 0, len(groups))
	for _, g := range groups {
		v := packRecommendedGroupView{
			Category: g.Category,
			Keywords: cloneStrings(g.Keywords),
			Items:    make([]packRecommendedItemView, 0, len(g.Items)),
		}
		for _, it := range g.Items {
			v.Items = append(v.Items, packRecommendedItemView{ID: it.ID, Name: it.Name, Thumb: it.Thumb})
		}
		out = append(out, v)
	}
	return out
}

// packPosterView 行业包自带的海报默认值（P0-1）。
// 只读视图：templateName / posterFontName / textColorName 由后端给出中文名，
// 后台与「我的行业包」直接显示，不再各抄一份映射表。
// backgroundKeywords 复用 assets.posterKeywords（素材库按调性检索的背景词）。
type packPosterView struct {
	Template           string   `json:"template"`
	TemplateName       string   `json:"templateName"`
	TextColor          string   `json:"textColor"`
	TextColorName      string   `json:"textColorName"`
	PosterFont         string   `json:"posterFont"`
	PosterFontName     string   `json:"posterFontName"`
	CustomText         string   `json:"customText"`
	Copywriting        []string `json:"copywriting"`
	BackgroundKeywords []string `json:"backgroundKeywords"`
}

// packDashboardView 看板预置：维度字段与卡片指标；实际分布见 /api/admin/stats/industry。
type packDashboardView struct {
	Dimensions []string `json:"dimensions"`
	Cards      []string `json:"cards"`
}

// packUsageView 包使用情况（平台运营视角）：绑定企业数（含已停用企业）、
// 其中还停在旧版本、可升级的企业数（与列表 / 单企业接口同一个 outdated 判据）、
// 最近一次应用时间（开通或升级都会刷新 industry_pack_applied_at；无企业绑定为 null）。
type packUsageView struct {
	BoundCompanies    int     `json:"boundCompanies"`
	OutdatedCompanies int     `json:"outdatedCompanies"`
	LastAppliedAt     *string `json:"lastAppliedAt"`
}

// packCategoryView 包内一条分类的对外形状。
//
// 在清单的 Name/Sort/IconAssetID 之外带一条 IconThumb（内嵌素材库的相对路径）：
// 运营在包详情里要能直接看到「这个类开通后默认封面长什么样」。让前端拿 ID
// 再去素材库反查不行——库里有 700+ 图标，分页拉一遍只为了九张缩略图，
// 且列表页折叠展开会出现空→有图的闪跳。缩略图由后端从同一份内嵌素材解析，
// 与 iconAssetId 天然同源，不会出现「显示的是 A、落地的是 B」。
type packCategoryView struct {
	Name        string `json:"name"`
	Sort        int    `json:"sort"`
	IconAssetID string `json:"iconAssetId,omitempty"`
	IconThumb   string `json:"iconThumb,omitempty"`
}

func toPackCategoryViews(cats []industrypack.Category) []packCategoryView {
	out := make([]packCategoryView, 0, len(cats))
	for _, c := range cats {
		v := packCategoryView{Name: c.Name, Sort: c.Sort, IconAssetID: c.IconAssetID}
		if c.IconAssetID != "" {
			// 包校验已保证素材存在；这里仍不把失败当致命：只读视图宁可少一条
			// 缩略图，也不能因为素材库改版让整个包列表打不开。
			if item, err := assets.Find(c.IconAssetID); err == nil {
				v.IconThumb = item.Thumb
			}
		}
		out = append(out, v)
	}
	return out
}

// packView 一个行业包对外的形状。
//
// 分类骨架随列表一起下发，而不是留给前端按需再请求：包是编译内置的、数量个位数，
// 多带九条名称的代价远小于「选了包再拉一次预览」——后者会引入一个可见的中间态
// （选择框已变、预览还是上一个包的内容），而这种错位在弹窗里最难被发现。
//
// 文案 / 流程 / 素材 / 看板也必须随清单下发：只校验、只在开通时写库而不给人看，
// 运营在后台就回答不了「选这个包到底改了哪些默认值」，预览只能靠猜。
type packView struct {
	Code    string `json:"code"`
	Name    string `json:"name"`
	Version string `json:"version"`
	Status  string `json:"status"`
	// RuntimeEnabled 是后台开关的**有效值**：退役包恒 false；stable 包默认 true，
	// 被后台停用则 false。未配置覆盖行时跟随清单 status，不需要每条包都写一行。
	RuntimeEnabled bool `json:"runtimeEnabled"`
	// RuntimeOverride 表示是否显式配置过覆盖行，仅供排障/审计核对。
	// 与 RuntimeEnabled 为 true 时业务上完全等价，界面不据此拆成两种状态文案。
	RuntimeOverride bool   `json:"runtimeOverride"`
	Description     string `json:"description"`
	StyleID         string `json:"styleId"`
	// StyleName / BrandColorName 是 mptemplate 清单里的中文名。后台列表直接显示，
	// 不让前端再抄一份 4 风格 × 10 配色的名称表——那是最容易漂移的地方。
	StyleName      string `json:"styleName"`
	BrandColor     string `json:"brandColorId"`
	BrandColorName string `json:"brandColorName"`
	// PrimaryColor 是列表色块的取值：指定了品牌色用品牌色，未指定用风格默认色。
	// 直接来自 mptemplate 预览色，端上不再自己维护一份色值表。
	PrimaryColor string `json:"primaryColor"`
	// BgGradientStrength 是包声明的顶部主色浓度，未声明时为端上缺省 100。
	BgGradientStrength int `json:"bgGradientStrength"`
	// StylePresetID + Variants 是风格系统 v2 包真正落地的版式组合（预设 + 覆盖），
	// 与开通/升级写进 home_layouts.layout_variants 的值同源（EffectiveVariants）。
	// 运营要能回答「选这个包到底改了哪些模块版式」，不能只靠猜。
	StylePresetID string             `json:"stylePresetId"`
	Variants      map[string]string  `json:"variants"`
	Features      []string           `json:"features"`
	Categories    []packCategoryView `json:"categories"`
	Content       packContentView    `json:"content"`
	Workflow      packWorkflowView   `json:"workflow"`
	// Poster 行业海报默认值：开通 / 绑定 / 换包 / 升级时写入企业 PosterTemplate；
	// 老包未声明时为 nil（omitempty），后台不展示预览块。
	Poster *packPosterView `json:"poster,omitempty"`
	Assets packAssetsView  `json:"assets"`
	// RecommendedAssets 按包关键词解析出的三组推荐素材缩略图（平台/企业包详情只读展示）。
	// 与 Assets 里的关键词同源，但给运营看到的是真实图片，不只是一串标签。
	RecommendedAssets []packRecommendedGroupView `json:"recommendedAssets"`
	Dashboard         packDashboardView          `json:"dashboard"`
	// Usage 使用统计由读接口按 company 记账列实时聚合后填入，不来自包清单本身。
	Usage packUsageView `json:"usage"`
}

// applyPackRuntime 把运行时覆盖状态填进平台侧包视图。
// 列表与详情必须都调：只在一处接会让「刷新单个包」和整表显示互相矛盾。
func applyPackRuntime(v *packView, p *industrypack.Pack, overrides map[string]bool) {
	_, configured := overrides[p.Code]
	v.RuntimeOverride = configured
	v.RuntimeEnabled = packRuntimeEnabled(p, overrides)
	// 清单已退役时即使有覆盖行也不是运营主动启用：避免界面上出现
	// 「已退役 + 已启用」这种让人以为还能开通的组合。
	if configured && p.Status != industrypack.StatusStable {
		v.RuntimeOverride = false
	}
}

// templateByID 从 mptemplate 清单取一张模板卡；展示名与色块主色都从这里来，
// 避免后台再抄一份「id → 名称/色值」的漂移表。
func templateByID(id string) (mptemplate.Template, bool) {
	for _, t := range mptemplate.All() {
		if t.ID == id {
			return t, true
		}
	}
	return mptemplate.Template{}, false
}

// templateName 从 mptemplate 清单取展示名；包清单校验已挡住未知 id，
// 这里仍回落到 id，避免服务端升级时列表整列空白。
func templateName(id string) string {
	if t, ok := templateByID(id); ok {
		return t.Name
	}
	return id
}

func toPackView(p *industrypack.Pack) packView {
	v := packView{
		Code: p.Code, Name: p.Name, Version: p.Version, Status: p.Status,
		Description: p.Description, StyleID: p.Appearance.StyleID,
		StyleName:     templateName(p.Appearance.StyleID),
		StylePresetID: p.Appearance.StylePresetID,
		// 有效组合非 nil（空则 {}），与落库形状一致；直接引用包 map 会让
		// 调用方改出参时污染 industrypack 的包级缓存。
		Variants:   map[string]string(industrypack.EffectiveVariants(p)),
		Features:   p.Features,
		Categories: toPackCategoryViews(p.Categories),
	}
	colorSource := p.Appearance.StyleID
	if p.Appearance.BrandColorID != nil && *p.Appearance.BrandColorID != "" {
		v.BrandColor = *p.Appearance.BrandColorID
		v.BrandColorName = templateName(v.BrandColor)
		colorSource = v.BrandColor
	} else {
		v.BrandColorName = "默认色"
	}
	if t, ok := templateByID(colorSource); ok {
		v.PrimaryColor = t.PreviewPrimary
	}
	v.BgGradientStrength = industrypack.DefaultBgGradientStrength
	if p.Appearance.BgGradientStrength != nil {
		v.BgGradientStrength = *p.Appearance.BgGradientStrength
	}
	// 指针字段逐个复制：p 是包级缓存，调用方拿到视图后若解引用改写会污染下一次开通。
	v.Content = packContentView{
		IntroTitle:       cloneStrPtr(p.Content.IntroTitle),
		AchievementTitle: cloneStrPtr(p.Content.AchievementTitle),
		ServiceTitle:     cloneStrPtr(p.Content.ServiceTitle),
		LeadEntryTitle:   cloneStrPtr(p.Content.LeadEntryTitle),
	}
	v.Workflow = packWorkflowView{
		ShowLeadEntry:   cloneBoolPtr(p.Workflow.ShowLeadEntry),
		LeadPromiseDays: cloneIntPtr(p.Workflow.LeadPromiseDays),
	}
	// 切片同样复制，并保证空也是 [] 而不是 null（见 cloneStrings 注释）。
	v.Assets = packAssetsView{
		IconKeywords:   cloneStrings(p.Assets.IconKeywords),
		CoverKeywords:  cloneStrings(p.Assets.CoverKeywords),
		PosterKeywords: cloneStrings(p.Assets.PosterKeywords),
	}
	if p.Poster != nil {
		font := p.Poster.PosterFont
		if font == "" {
			font = PosterFontDefault
		}
		color := p.Poster.TextColor
		if color == "" {
			color = PosterTextAuto
		}
		v.Poster = &packPosterView{
			Template:           p.Poster.Template,
			TemplateName:       posterTemplateName(p.Poster.Template),
			TextColor:          color,
			TextColorName:      posterTextColorName(color),
			PosterFont:         font,
			PosterFontName:     posterFontName(font),
			CustomText:         p.Poster.CustomText,
			Copywriting:        cloneStrings(p.Poster.Copywriting),
			BackgroundKeywords: cloneStrings(p.Assets.PosterKeywords),
		}
	}
	v.RecommendedAssets = toPackRecommendedGroupViews(packRecommendedGroups(p.Code))
	v.Dashboard = packDashboardView{
		Dimensions: cloneStrings(p.Dashboard.Dimensions),
		Cards:      cloneStrings(p.Dashboard.Cards),
	}
	return v
}

func cloneStrPtr(v *string) *string {
	if v == nil {
		return nil
	}
	c := *v
	return &c
}

func cloneBoolPtr(v *bool) *bool {
	if v == nil {
		return nil
	}
	c := *v
	return &c
}

func cloneIntPtr(v *int) *int {
	if v == nil {
		return nil
	}
	c := *v
	return &c
}

// cloneStrings 复制切片并保证结果非 nil：既避免与包级缓存共享底层数组，
// 也让 JSON 稳定输出 [] 而不是 null，前端不必为「字段可能为 null」写分支。
func cloneStrings(in []string) []string {
	out := make([]string, len(in))
	copy(out, in)
	return out
}

// loadPackUsage 按包聚合使用统计。
//
// 口径：
//   - boundCompanies 统计所有 industry_pack_code 等于该包的企业，含已停用企业
//     （平台要看的是「有多少客户在用这个包」，停用不等于没开过）；
//   - outdatedCompanies 复用 packVersionOutdated——与列表 / 单企业接口同一判据，
//     不在 SQL 里另写一份版本比较；
//   - lastAppliedAt 取各组 industry_pack_applied_at 最大值（开通与升级都会刷新）。
//
// 在 Go 里聚合而不是 SQL MAX(datetime)：两种库（SQLite / MySQL）对聚合时间列的
// 返回类型不一致，而企业数量级很小，读这三列足够。
func loadPackUsage(db *gorm.DB) (map[string]packUsageView, error) {
	var comps []model.Company
	if err := db.Select("industry_pack_code", "industry_pack_version", "industry_pack_applied_at").
		Where("industry_pack_code <> ?", "").Find(&comps).Error; err != nil {
		return nil, err
	}
	type acc struct {
		bound    int
		outdated int
		last     *time.Time
	}
	byCode := make(map[string]*acc)
	for _, c := range comps {
		a := byCode[c.IndustryPackCode]
		if a == nil {
			a = &acc{}
			byCode[c.IndustryPackCode] = a
		}
		a.bound++
		if packVersionOutdated(c.IndustryPackCode, c.IndustryPackVersion) {
			a.outdated++
		}
		if c.IndustryPackAppliedAt != nil && (a.last == nil || c.IndustryPackAppliedAt.After(*a.last)) {
			a.last = c.IndustryPackAppliedAt
		}
	}
	out := make(map[string]packUsageView, len(byCode))
	for code, a := range byCode {
		v := packUsageView{BoundCompanies: a.bound, OutdatedCompanies: a.outdated}
		if a.last != nil {
			s := a.last.Format(time.RFC3339)
			v.LastAppliedAt = &s
		}
		out[code] = v
	}
	return out, nil
}

// RegisterIndustryPacks 注册行业包接口（读 + 绑包 / 换包 / 升级）。
//
// 三个端点都在平台超管之下：行业包描述的是「平台能给客户开成什么样」，
// 企业管理员看到别家行业的骨架没有任何用处，只会多一个越权面。
func RegisterIndustryPacks(r *gin.Engine, db *gorm.DB, res storage.Resolver, refresher storage.CDNRefresher) {
	plat := middleware.PlatformAdminMiddleware(db)

	// 行业包列表（含分类骨架，供开通弹窗预览）
	r.GET("/api/admin/industry-packs", plat, func(c *gin.Context) {
		list, err := industrypack.All()
		if err != nil {
			// 清单解析失败是**部署/构建问题**，不是参数问题：编译内置的 JSON 坏了
			// 说明这个二进制本身不健康。如实回 500 而不是 code=1，避免运营以为
			// 是自己点错了。
			c.JSON(http.StatusInternalServerError, gin.H{"code": 1, "msg": "行业包清单不可用：" + err.Error()})
			return
		}
		// 使用统计：读库失败不能静默回落成「0 家绑定」——那会让运营以为包没人用。
		usage, err := loadPackUsage(db)
		if err != nil {
			log.Printf("[INDUSTRYPACK][ERROR] 读取行业包使用统计失败 err=%v", err)
			c.JSON(http.StatusInternalServerError, gin.H{"code": 1, "msg": "行业包使用统计读取失败，请稍后重试"})
			return
		}
		// 运行时开关同理：读失败不能回落成「全部启用」，否则停用形同虚设。
		overrides, err := loadPackRuntime(db)
		if err != nil {
			log.Printf("[INDUSTRYPACK][ERROR] 读取行业包启用状态失败 err=%v", err)
			c.JSON(http.StatusInternalServerError, gin.H{"code": 1, "msg": "行业包启用状态读取失败，请稍后重试"})
			return
		}
		out := make([]packView, 0, len(list))
		for _, p := range list {
			v := toPackView(p)
			v.Usage = usage[p.Code]
			applyPackRuntime(&v, p, overrides)
			out = append(out, v)
		}
		// 只有 stable 的包能用于开通，但列表要把退役的一并列出：后台要能回答
		// 「这个包为什么不见了」——藏起来会让运营以为是自己记错了名字。
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": out})
	})

	// 行业包详情：与列表项同构，供刷新单个包时使用（避免整表重拉）
	r.GET("/api/admin/industry-packs/:code", plat, func(c *gin.Context) {
		p, err := industrypack.Get(c.Param("code"))
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "行业包不存在"})
			return
		}
		usage, err := loadPackUsage(db)
		if err != nil {
			log.Printf("[INDUSTRYPACK][ERROR] 读取行业包使用统计失败 code=%s err=%v", p.Code, err)
			c.JSON(http.StatusInternalServerError, gin.H{"code": 1, "msg": "行业包使用统计读取失败，请稍后重试"})
			return
		}
		overrides, err := loadPackRuntime(db)
		if err != nil {
			log.Printf("[INDUSTRYPACK][ERROR] 读取行业包启用状态失败 code=%s err=%v", p.Code, err)
			c.JSON(http.StatusInternalServerError, gin.H{"code": 1, "msg": "行业包启用状态读取失败，请稍后重试"})
			return
		}
		v := toPackView(p)
		v.Usage = usage[p.Code]
		applyPackRuntime(&v, p, overrides)
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": v})
	})

	// 启用 / 停用内置行业包（平台超管）。只写数据库覆盖行，不改编译清单；
	// 生效点在开通 / 绑包 / 换包 / 升级四处准入，已开通企业不受影响。
	r.POST("/api/admin/industry-packs/:code/status", plat, func(c *gin.Context) {
		setIndustryPackStatus(c, db)
	})

	// 包自身的版本历史（只读）。与下面企业侧的应用历史分开：这里回答「包改了什么」，
	// 那个回答「这家企业什么时候绑 / 升 / 换过」。平台超管专属，不收企业 id。
	r.GET("/api/admin/industry-packs/:code/history", plat, func(c *gin.Context) {
		industryPackHistory(c)
	})

	// 某企业当前绑定的包与版本
	//
	// 除记账三列外还回 currentVersion 与 outdated：包是编译内置的，随版本演进。
	// 只回「当初开的 1.0.0」而不回「当前是 1.2.0」，运营就看不出谁该升级——
	// 而这个判断放在前端做需要前端自己算版本语义，必然两处不一致。
	r.GET("/api/admin/companies/:id/industry-pack", plat, func(c *gin.Context) {
		id, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业 id 不合法"})
			return
		}
		var comp model.Company
		if err := db.First(&comp, "id = ?", id).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业不存在"})
			return
		}
		data := gin.H{
			"companyId": comp.ID,
			"code":      comp.IndustryPackCode,
			"version":   comp.IndustryPackVersion,
			// appliedAt 用指针语义：从未应用过时必须是 null，不能编一个零值时间
			"appliedAt":      nil,
			"currentVersion": "",
			"outdated":       false,
		}
		if comp.IndustryPackAppliedAt != nil {
			data["appliedAt"] = comp.IndustryPackAppliedAt.Format(time.RFC3339)
		}
		if comp.IndustryPackCode == "" {
			// 未绑定：没有「当前版本」可比，更不存在「过时」
			c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
			return
		}
		if p, err := industrypack.Get(comp.IndustryPackCode); err == nil {
			data["currentVersion"] = p.Version
		}
		data["outdated"] = packVersionOutdated(comp.IndustryPackCode, comp.IndustryPackVersion)
		// 包已从二进制里移除时 currentVersion 留空、outdated=false：这不是「过时」，
		// 而是「这个版本不再认识这个包」。前端据此显示「包已下线」而不是催升级。
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
	})

	// 升级预览（只读）：返回与升级接口同一套计划——将更新 / 冲突项（客户已改保留）/
	// 新增分类。不改任何数据，升级前让运营看清再确认（见 industry_pack_upgrade.go）。
	r.POST("/api/admin/companies/:id/industry-pack/preview", plat, func(c *gin.Context) {
		previewCompanyPack(c, db)
	})

	// 升级企业行业包：按当前二进制里的包版本，只改客户没动过的项。
	// 写路径单独函数实现（industry_pack_upgrade.go），这里只挂路由。
	r.POST("/api/admin/companies/:id/industry-pack/upgrade", plat, func(c *gin.Context) {
		upgradeCompanyPack(c, db, res, refresher)
	})

	// 首次绑定行业包（仅未绑定企业）：客户改过的项保留，其余采用包默认。
	// 写路径见 industry_pack_bind.go，这里只挂路由。
	r.POST("/api/admin/companies/:id/industry-pack/bind", plat, func(c *gin.Context) {
		bindCompanyPack(c, db, res, refresher)
	})

	// 换包预览（只读）：目标包 code 由请求体给出，返回与换包接口同一套计划
	// （将更新 / 冲突项 / 新增分类），确认前让运营看清，不改任何数据。
	r.POST("/api/admin/companies/:id/industry-pack/switch-preview", plat, func(c *gin.Context) {
		switchPackPreview(c, db)
	})

	// 更换行业包（已绑定企业改绑另一个包）：同样按基线比较保留客户改过的项，
	// 不删除已有分类与案例，只补新包新增分类。写路径见 industry_pack_bind.go。
	r.POST("/api/admin/companies/:id/industry-pack/switch", plat, func(c *gin.Context) {
		switchCompanyPack(c, db, res, refresher)
	})

	// 当前企业绑定的行业包（只读）。不收路径 id、不经过 plat：企业管理员固定本企业，
	// 平台超管按 ?companyId= 看当前管理的企业，与其它企业内容页同口径。
	r.GET("/api/admin/my-industry-pack", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		myIndustryPack(c, db)
	})

	// 当前企业的行业包应用历史（只读）。与上面同一套企业口径：企业管理员看本企业，
	// 平台超管按 ?companyId= 看当前管理的企业。数据来自审计四类动作。
	r.GET("/api/admin/my-industry-pack/history", middleware.AuthMiddleware(db, "admin"), func(c *gin.Context) {
		myIndustryPackHistory(c, db)
	})
}

// tenantPackView 企业侧的包视图：与 packView 同字段，但不含 Usage。
// Usage 是平台聚合口径（多少家企业绑了这个包），与企业管理员无关；若直接复用
// packView，JSON 会带一个全 0 的 usage（结构体字段无 omitempty），让企业看到
// 一个无意义的统计块。这里用一个独立结构显式列出字段，避免两处视图漂移的办法
// 是内容全部由 toPackView 填好后逐字段拷过来。
type tenantPackView struct {
	Code              string                     `json:"code"`
	Name              string                     `json:"name"`
	Version           string                     `json:"version"`
	Description       string                     `json:"description"`
	StyleID           string                     `json:"styleId"`
	BrandColor        string                     `json:"brandColorId"`
	StylePresetID     string                     `json:"stylePresetId"`
	Variants          map[string]string          `json:"variants"`
	Features          []string                   `json:"features"`
	Categories        []packCategoryView         `json:"categories"`
	Content           packContentView            `json:"content"`
	Workflow          packWorkflowView           `json:"workflow"`
	Poster            *packPosterView            `json:"poster,omitempty"`
	Assets            packAssetsView             `json:"assets"`
	RecommendedAssets []packRecommendedGroupView `json:"recommendedAssets"`
	Dashboard         packDashboardView          `json:"dashboard"`
}

func toTenantPackView(p *industrypack.Pack) tenantPackView {
	v := toPackView(p)
	return tenantPackView{
		Code: v.Code, Name: v.Name, Version: v.Version,
		Description: v.Description, StyleID: v.StyleID, BrandColor: v.BrandColor,
		StylePresetID: v.StylePresetID, Variants: v.Variants,
		Features: v.Features, Categories: v.Categories,
		Content: v.Content, Workflow: v.Workflow, Poster: v.Poster, Assets: v.Assets,
		RecommendedAssets: v.RecommendedAssets, Dashboard: v.Dashboard,
	}
}

// myIndustryPack 当前企业绑定的行业包详情（只读）。
//
// 与平台单企业接口（.../companies/:id/industry-pack）的区别：那个按路径 id 查、仅平台
// 超管；这个走 targetCompanyID——企业管理员固定本企业，平台超管按 ?companyId= 看
// 当前管理的企业（与其它企业内容页同口径），不收路径 id。两者共用 toPackView，
// 保证「同一个包在平台侧和企业侧看到的内容逐字一致」。
//
// 不暴露 Usage（聚合口径与当前企业无关）；包已从二进制移除时不报错，
// 只回记账里的 code/version 和「已下线」标记——那是部署问题，不该让管理员
// 看到一个 500，也不能编造一份包内容给它。
func myIndustryPack(c *gin.Context, db *gorm.DB) {
	cid := targetCompanyID(c)
	if cid <= 0 {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "未找到当前企业"})
		return
	}
	var comp model.Company
	if err := db.First(&comp, "id = ?", cid).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业不存在"})
			return
		}
		dbWriteFailed(c, "读取本企业行业包", "读取失败，请稍后重试", err)
		return
	}
	data := gin.H{
		"companyId":   comp.ID,
		"code":        comp.IndustryPackCode,
		"version":     comp.IndustryPackVersion,
		"appliedAt":   nil,
		"outdated":    false,
		"pack":        nil,
		"offlinePack": false,
	}
	if comp.IndustryPackAppliedAt != nil {
		data["appliedAt"] = comp.IndustryPackAppliedAt.Format(time.RFC3339)
	}
	if comp.IndustryPackCode == "" {
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
		return
	}
	data["outdated"] = packVersionOutdated(comp.IndustryPackCode, comp.IndustryPackVersion)
	p, err := industrypack.Get(comp.IndustryPackCode)
	if err != nil {
		// 包已从二进制移除：记账信息仍要给（企业确实绑过它），内容留空并标记下线。
		data["offlinePack"] = true
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
		return
	}
	// Usage 是平台聚合口径，企业管理员只需要「本企业绑了什么、默认值是什么」。
	data["pack"] = toTenantPackView(p)
	c.JSON(http.StatusOK, gin.H{"code": 0, "data": data})
}
