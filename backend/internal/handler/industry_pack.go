package handler

// 开通企业时把行业包「套」到这家企业自己的行上。
//
// 为什么单独成文件：这段逻辑是 P0 里唯一会改变开通结果的部分，后面 P1 的
// 「同包升级」/「换包」也要走同一套写入顺序（外观 → 分类 → 记账），届时从
// 升级接口调进来即可，不必把 companies.go 的创建流程复制一份。
//
// # 两条失败策略必须并存（这是本文件最要紧的一条）
//
//   - 不选包（industryPackCode 为空）：保持既有 best-effort——开箱模板缺一项
//     只记 WARN、不阻断开通。存量开通习惯不能因为多了个功能就变成「一律回滚」。
//   - 显式选了包：包应用任何一步失败都必须整体回滚、返回参数错误。
//
// 混用会立刻出事：若选了包却按 best-effort 走，会出现「企业建了、外观套了一半、
// 分类一条没落，而运营以为整包都套上了」——这种半套上的租户在界面上看不出异常，
// 只有客户自己发现首页长得不对。反过来，若没选包也按 fail-closed 走，原本能开成
// 的企业会因为一条模板分类写失败而整体失败，等于把老流程改坏了。
//
// 所以调用方必须显式传入「哪种模式」，而不是让本文件的函数自己猜。

import (
	"fmt"
	"time"

	"weichuan/internal/assets"
	"weichuan/internal/industrypack"
	"weichuan/internal/model"
	"weichuan/internal/mptemplate"
	"weichuan/internal/storage"

	"gorm.io/gorm"
)

// defaultHomeLayout 返回一家新开通企业的首页版式行，缺省值逐项显式写出。
//
// 为什么全部显式、不靠迁移里的 DEFAULT 1：GORM 只对带 `default` tag 的字段
// 在零值时省略该列，而 0079 那九个 bool **刻意没有** tag（否则客户关掉的东西
// 存不进 false，见 model.HomeLayout 的注释）。于是 `Create` 会把 Go 零值 false
// 如实写进库——新建企业的小程序首页会整块消失：没有公司全称、没有「查看案例」、
// 公司简介与业务服务整块被移除、四个联系方式全隐藏。
//
// 存量租户走的是 `ALTER ... DEFAULT 1`，不受影响；这个洞**只在新开通的企业上现形**，
// 而真机验收一直用 0079 之前建的演示租户，所以长期没人看见（2026-12-13 定位）。
//
// 与 handler/content.go 保存页那条路径的新行构造保持同一批缺省值：两条路径都可能
// 创建这一行，缺省值不一致就会出现「从后台存一次」和「刚开通」长得不一样。
func defaultHomeLayout(companyID int64) model.HomeLayout {
	return model.HomeLayout{
		CompanyID: companyID,
		Order:     `["achievement","service"]`,
		// 风格两轴：default + 无品牌色 = 免费组合，与迁移里的缺省一致。
		StyleID: mptemplate.DefaultID,
		// 0072：留资入口缺省开着（这是既有的获客入口），不承诺联系天数。
		ShowLeadEntry:     true,
		LeadPromiseDays:   0,
		PortalLeadTarget:  model.PortalLeadTargetAdmin,
		PortalLeadStaffID: 0,
		// 0125：门户页专属门面缺省，与迁移 DEFAULT / content.go 新行构造逐字一致。
		PortalHeroMask:     model.DefaultPortalHeroMask,
		PortalShowContact:  true,
		PortalShowIntro:    true,
		PortalShowHonors:   true,
		PortalShowShowcase: true,
		// 0076：三个模块标题缺省显示，名称留空 = 端上回落写死的默认名。
		ShowIntroTitle: true, ShowAchievementTitle: true, ShowServiceTitle: true,
		// 0079：九项显示 / 不截断 / 空标题。缺一不可，理由见函数注释。
		ShowCompanyNameOnCard: true, ShowCaseButton: true,
		ShowProfileBlock: true, ShowServiceBlock: true, ShowMoreCases: true,
		ShowContactPhone: true, ShowContactLandline: true,
		ShowContactEmail: true, ShowContactAddress: true,
		// 0090：头像 / Logo 点击弹码缺省开启（纯增量入口，不改变静态观感）。
		ShowCardCodeEntry: true,
		// 0108：名片首页海报卡片缺省显示（与加开关前一致）。
		ShowPosterCard: true,
		// 0094 / 0115：门户员工名片墙对新企业**默认关闭**——新企业开通时不把全员名单
		// 对匿名访客公开，管理员在后台显式开启后才在门户页露出（0114 后该开关同时决定
		// /api/team 给不给匿名访客名单）。该列无 gorm default tag，bool 零值即 false；
		// 这里显式写出来，与上面九项显式写 true 同一目的：让默认口径一眼可见。
		ShowTeamWall: false,
	}
}

// applyIndustryPack 把包内容套到刚建好的企业上，**任何一步失败都返回错误**，
// 由调用方的事务整体回滚（调用方只在显式选包时才调它，见文件头）。
//
// 写入顺序与设计文档 §5.2 一致：外观与文案、流程 → 分类 → 记账三列。
// 记账列放最后：中途失败时它必须还是空串，否则会留下「记着套了某个包、
// 实际只套了一半」的行，而这一行正是运营判断「这家配的是工程机电」的依据。
func applyIndustryPack(tx *gorm.DB, comp *model.Company, p *industrypack.Pack, res storage.Resolver, refresher storage.CDNRefresher) error {
	if err := applyPackLayout(tx, comp.ID, p); err != nil {
		return err
	}
	if err := applyPackPosterTemplate(tx, comp.ID, p); err != nil {
		return err
	}
	if err := insertPackCategories(tx, comp.ID, p, res, refresher); err != nil {
		return err
	}
	if _, err := materializePackFields(tx, comp.ID, p); err != nil {
		return err
	}
	if err := writePackSnapshot(tx, comp.ID, p); err != nil {
		return err
	}
	return markPackApplied(tx, comp, p)
}

// materializePackFields 把包里的字段定义按 key 幂等补成租户自己的行。
// 包只负责「有没有」，不负责「是什么」：同名 key 已存在时一律跳过，客户改过的
// label / 选项 / 排序和已填的值都不会被包改版覆盖。包字段非法时整批失败，
// 由调用方事务回滚——不放过半套字段（端上会渲染出客户没见过的表单）。
func materializePackFields(tx *gorm.DB, companyID int64, p *industrypack.Pack) ([]string, error) {
	seeds := make([]fieldSeed, 0, len(p.Fields))
	for _, f := range p.Fields {
		seeds = append(seeds, fieldSeed{
			Key: f.Key, Label: f.Label, Type: f.Type, Scope: f.Scope,
			Options: f.Options, Sort: f.Sort,
		})
	}
	return materializeFieldSeeds(tx, companyID, seeds)
}

// packAddedFields 只读算出本次会给企业补哪些字段（预览用）。
// 与 materializePackFields 的判据一致：按 field_key 看租户是否已经有这条定义。
func packAddedFields(q *gorm.DB, companyID int64, p *industrypack.Pack) ([]string, error) {
	var existing []string
	if err := q.Model(&model.CompanyFieldDef{}).Where("company_id = ?", companyID).
		Pluck("field_key", &existing).Error; err != nil {
		return nil, err
	}
	seen := make(map[string]bool, len(existing))
	for _, key := range existing {
		seen[key] = true
	}
	added := make([]string, 0)
	for _, f := range p.Fields {
		if !seen[f.Key] {
			added = append(added, f.Key)
		}
	}
	return added, nil
}

// writePackSnapshot 把本次应用的有效默认值记为基线（company.industry_pack_snapshot）。
//
// 放在包内容写完、记账盖戳之前：升级只信这份基线来判断「客户改过没有」，
// 不能出现「版本盖了 1.0.0、基线却还是空」的行——那会让下次升级被拒。
// 快照生成是纯函数（industrypack.BuildSnapshot），与库里的行无关：应用成功时
// 行上的受管字段就等于该有效默认值（见 defaultHomeLayout 与 applyPackLayout）。
func writePackSnapshot(tx *gorm.DB, companyID int64, p *industrypack.Pack) error {
	raw, err := industrypack.EncodeSnapshot(industrypack.BuildSnapshot(p))
	if err != nil {
		return fmt.Errorf("序列化行业包 %s 基线快照失败：%w", p.Code, err)
	}
	if err := tx.Model(&model.Company{}).Where("id = ?", companyID).
		Update("industry_pack_snapshot", raw).Error; err != nil {
		return fmt.Errorf("写行业包 %s 基线快照失败：%w", p.Code, err)
	}
	return nil
}

// packVersionOutdated 记录版本与当前二进制里该包的版本是否不一致。
//
// 判断只在这一处实现（列表、企业当前包接口、升级入口都调它或同口径）：
// 未绑定 / 包已从二进制移除 → false。包不在了不是「该升级」，是「这个版本
// 不认识这个包」——两者对运营的含义完全不同（前者点升级，后者要同步部署包）。
func packVersionOutdated(code, appliedVersion string) bool {
	if code == "" {
		return false
	}
	p, err := industrypack.Get(code)
	if err != nil {
		return false
	}
	return p.Version != appliedVersion
}

// applyPackLayout 把外观、文案、流程开关写进该企业的 home_layouts 行。
//
// 用 map 而不是结构体 Updates：包里的值可能是「明确要 false / 0 / 空串」
// （例如 leadPromiseDays=0 表示不承诺），结构体的零值会被 GORM 当成「没填」跳过，
// 于是「包里写了不承诺」变成「沿用上一手」，静默地什么都不改。map 不受这条规则影响。
func applyPackLayout(tx *gorm.DB, companyID int64, p *industrypack.Pack) error {
	vals := map[string]any{
		"style_id": p.Appearance.StyleID,
		// BrandColorID 为 nil = 用该风格的默认色。这里必须显式写 NULL，
		// 否则会留着建行时的值，而包说的是「不指定品牌色」。
		"brand_color_id": nil,
		// 模块变体与快照同源：预设打底 + 包的覆盖项。必须显式写空串，
		// 否则「快照说有变体、库里还是建行缺省」会在下次升级时被判成客户改过。
		"layout_variants": industrypack.EncodeVariants(industrypack.EffectiveVariants(p)),
	}
	if p.Appearance.BrandColorID != nil {
		vals["brand_color_id"] = *p.Appearance.BrandColorID
	}
	if p.Appearance.BgGradientStrength != nil {
		vals["bg_gradient_strength"] = *p.Appearance.BgGradientStrength
	}
	// 文案与开关：只有包里给了才写。nil = 本包不设定，沿用建行时的缺省——
	// 这是 Pack 用指针表达「本包不设定」的意义所在（见 industrypack.Content 注释）。
	if v := p.Content.IntroTitle; v != nil {
		vals["intro_title"] = *v
	}
	if v := p.Content.AchievementTitle; v != nil {
		vals["achievement_title"] = *v
	}
	if v := p.Content.ServiceTitle; v != nil {
		vals["service_title"] = *v
	}
	if v := p.Content.LeadEntryTitle; v != nil {
		vals["lead_entry_title"] = *v
	}
	if v := p.Workflow.ShowLeadEntry; v != nil {
		vals["show_lead_entry"] = *v
	}
	if v := p.Workflow.LeadPromiseDays; v != nil {
		vals["lead_promise_days"] = *v
	}

	// 不判 RowsAffected==0：MySQL 对「值没变」的 UPDATE 报 0 行（未开 FOUND_ROWS），
	// 而本函数在开通事务里紧跟 defaultHomeLayout 的 Create 之后调用，行必然存在。
	// 拿 0 当失败会让「包里给的值恰好等于缺省值」这种正常情况变成开通失败。
	return tx.Model(&model.HomeLayout{}).Where("company_id = ?", companyID).Updates(vals).Error
}

// packCategoryIcon 包内一条分类的默认封面素材引用（仅含声明了 iconAssetId 的分类）。
type packCategoryIcon struct {
	Name    string
	AssetID string
}

// packCategoryIcons 按包内分类顺序取出默认封面素材引用：计划里的补图名单与
// 落地时的写入顺序都按它来，保证同一份计划每次回显顺序稳定（不遍历 map）。
func packCategoryIcons(p *industrypack.Pack) []packCategoryIcon {
	out := make([]packCategoryIcon, 0, len(p.Categories))
	for _, c := range p.Categories {
		if c.IconAssetID == "" {
			continue
		}
		out = append(out, packCategoryIcon{Name: c.Name, AssetID: c.IconAssetID})
	}
	return out
}

// packCategoryDefaultIcon 把分类声明的默认封面素材复制进平台上传存储并返回 URL。
//
// 不声明（空）返回空串、不碰存储；声明了但素材不可用 / 类别不是 icon / 读取或写入
// 失败一律返回错误——选了包就 fail-closed（开通 / 绑定 / 换包 / 升级整体回滚），
// 不能悄悄少一张封面图让客户自己发现。
//
// 写的是平台实例（adoptLibraryAsset）：与后台「素材采用」完全同键同 URL，
// 不是按租户一份副本；分类行里存的是复制后的 URL，不直接引用 /api/assets/file。
func packCategoryDefaultIcon(tx *gorm.DB, res storage.Resolver, refresher storage.CDNRefresher, assetID string) (string, error) {
	if assetID == "" {
		return "", nil
	}
	item, err := assets.Find(assetID)
	if err != nil {
		return "", fmt.Errorf("分类默认封面素材 %q 不存在：%w", assetID, err)
	}
	if item.Category != "icon" {
		return "", fmt.Errorf("分类默认封面素材 %q 属于素材分类 %q（只能是 icon）", assetID, item.Category)
	}
	url, err := adoptLibraryAsset(tx, res, refresher, item)
	if err != nil {
		return "", fmt.Errorf("复制分类默认封面素材 %q 失败：%w", assetID, err)
	}
	return url, nil
}

// applyPackCategoryIconFills 给「现网已有同名分类但 Icon 为空」的分类补包声明的默认封面。
//
// 只更新 icon 列为空的行（空串 / NULL），且不改名称 / 排序 / 启停；客户换过的图绝不被
// 覆盖。更新条件带 icon 为空作为最后一道防并发覆盖（而不是只信计划时读到的快照）。
// 条件更新 0 行是合法结果（例如客户在计划之后刚设了图或删了分类），不报错。
func applyPackCategoryIconFills(tx *gorm.DB, companyID int64, fills []packCategoryIcon, res storage.Resolver, refresher storage.CDNRefresher) ([]string, error) {
	// 只回真正更新到的分类名：客户可能在计划之后刚设了图，那时 SQL 的条件更新
	// 影响 0 行，不能拿计划名单冒充执行结果（出参 / 回填审计都要如实）。
	filled := make([]string, 0, len(fills))
	for _, f := range fills {
		if f.AssetID == "" {
			continue
		}
		icon, err := packCategoryDefaultIcon(tx, res, refresher, f.AssetID)
		if err != nil {
			return filled, fmt.Errorf("分类 %q 默认封面处理失败：%w", f.Name, err)
		}
		res := tx.Model(&model.AchievementCategory{}).
			Where("company_id = ? AND name = ? AND (icon = '' OR icon IS NULL)", companyID, f.Name).
			Update("icon", icon)
		if res.Error != nil {
			return filled, fmt.Errorf("分类 %q 补默认封面失败：%w", f.Name, res.Error)
		}
		if res.RowsAffected > 0 {
			filled = append(filled, f.Name)
		}
	}
	return filled, nil
}

// insertPackCategories 按包的分类骨架逐条建分类。
//
// 逐条 Create 而不是批量：一条冲突不该丢掉整批骨架。但与 seedCategoryTemplate
// （best-effort）不同，这里**第一条失败就返回**——选了包就是承诺了这套分类，
// 缺一条都属于「包没套上」，必须回滚重试，而不是记条 WARN 让它过去。
// 分类若声明了 iconAssetId，先把素材复制进上传存储再随行写入 Icon；复制失败同样
// 整批回滚（不能建出一个空封面分类）。
func insertPackCategories(tx *gorm.DB, companyID int64, p *industrypack.Pack, res storage.Resolver, refresher storage.CDNRefresher) error {
	for _, c := range p.Categories {
		icon, err := packCategoryDefaultIcon(tx, res, refresher, c.IconAssetID)
		if err != nil {
			return fmt.Errorf("行业包 %s 的分类 %q 默认封面处理失败：%w", p.Code, c.Name, err)
		}
		cat := model.AchievementCategory{CompanyID: companyID, Name: c.Name, Sort: c.Sort, Icon: icon, Enabled: true}
		if err := tx.Create(&cat).Error; err != nil {
			return fmt.Errorf("行业包 %s 的分类 %q（sort=%d）建失败：%w", p.Code, c.Name, c.Sort, err)
		}
	}
	return nil
}

// markPackApplied 写 company 上的三列记账，并把值同步到内存结构（审计与出参要用）。
//
// 这一步必须留在事务里、且放在包内容之后：它是「这个包已经完整套上了」的印章，
// 不能先盖章再干活。
func markPackApplied(tx *gorm.DB, comp *model.Company, p *industrypack.Pack) error {
	now := time.Now()
	if err := tx.Model(&model.Company{}).Where("id = ?", comp.ID).Updates(map[string]any{
		"industry_pack_code":       p.Code,
		"industry_pack_version":    p.Version,
		"industry_pack_applied_at": now,
	}).Error; err != nil {
		return fmt.Errorf("写行业包记账列失败：%w", err)
	}
	comp.IndustryPackCode = p.Code
	comp.IndustryPackVersion = p.Version
	comp.IndustryPackAppliedAt = &now
	return nil
}

// checkPackUsable 开通前的准入判断：包存在、未被退役、未被后台停用、依赖的功能已授权。
//
// 依赖检查在这里看着像是空的（新租户的试用授权没有 features，按「未声明=全部开通」
// 的约定一律放行），但它防的是**受限部署**：某套部署的全局授权明确列出了一组功能键、
// 不含 mp_template_advanced 时，这里必须挡住——否则包会把高级风格套上去，
// 端上随后回落到默认风格，客户看到的和后台勾的完全不是一回事，而且没有任何报错。
//
// 这条判断必须在建企业**之前**做：包不可用时直接返回参数错误，一家企业都不要建，
// 而不是建完再回滚——回滚虽然也不留数据，但会白白消耗一次企业 id，
// 而且日志里会多一条「开通失败」，看起来像环境问题。
func checkPackUsable(db *gorm.DB, hasFeature func(string) bool, code string) (*industrypack.Pack, error) {
	p, err := industrypack.Get(code)
	if err != nil {
		return nil, fmt.Errorf("行业包 %q 不存在", code)
	}
	if err := packUsable(hasFeature, p); err != nil {
		return nil, err
	}
	// 包内容没变，但运营可能在后台临时停用了它。读失败按失败处理，
	// 不能静默放行——那等于让开关只管界面、不管实际开通。
	if err := checkPackRuntimeEnabled(db, p, "用于开通新企业"); err != nil {
		return nil, err
	}
	return p, nil
}

// packUsable 对「已经取到的包」做准入判断，与取包分开是为了可测：
// 首发包只有一个且是 stable + 无依赖，退役与缺授权两条分支若只能靠内置清单触发，
// 就永远测不到（想测就得往 packs/ 里塞一个假包，而那是会随二进制发出去的东西）。
func packUsable(hasFeature func(string) bool, p *industrypack.Pack) error {
	if p.Status != industrypack.StatusStable {
		return fmt.Errorf("行业包 %q 已退役（status=%s），不能用于开通新企业", p.Code, p.Status)
	}
	for _, f := range p.Features {
		if !hasFeature(f) {
			return fmt.Errorf("行业包 %q 需要功能授权 %q，当前授权未开通", p.Code, f)
		}
	}
	return nil
}
