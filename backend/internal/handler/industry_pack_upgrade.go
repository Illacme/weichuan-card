package handler

// 行业包版本升级（最小闭环）：只改客户没动过的项，客户改过的保留。
//
// # 为什么用基线快照而不是「拿新默认值跟现网行比」
//
// 判断一项配置是否被客户改过，必须知道上次包写下的值是什么。
//   - 拿新包默认值跟现网行比：客户恰好把标题改成和新默认同名会被误判「没改」；
//   - 包里只保留当前版本，旧默认值已经查不到；指望版本历史清单不现实。
// 所以开通 / 上次升级时把「应用后应有的有效默认值」写进 company.industry_pack_snapshot
// （见 industrypack.BuildSnapshot），升级时以它为基线：
//   - 现网值 == 基线 → 客户没动过 → 采用新默认值；
//   - 现网值 != 基线 → 客户改过 → 保留现网值，记入 kept；
//   - 分类只补「新版本才出现」的名称：客户删掉 / 改名过的旧分类不复活，
//     已存在分类的名称、排序、启用状态一律不动（容器偏保守，不覆盖客户操作）。
//
// # 安全约束
//
//   - 不做自动升级：必须由平台超管对单家企业显式触发；版本相同直接拒绝。
//   - 快照缺失 / 损坏 / 版本对不上 → 拒绝，不猜。（存量绑定企业没有快照，
//     宁可让它停在旧版本，也不能把全部字段当「没改过」覆盖掉。）
//   - 任何一步失败整体回滚（首页版式、分类、记账三列、版本号、快照）。
//   - 成功后递增 home_layouts.config_version，端上才能感知展示配置变了。
//
// # 升级预览（preview）
//
// 升级前先给运营看「将更新哪些项、哪些项是冲突（客户已改，将保留当前值）、
// 会补哪些分类」。预览与升级**共用同一套校验与计划计算**（resolvePackUpgrade →
// planPackUpgrade）：如果两处各写一份，界面看到的清单和实际执行的结果迟早漂移，
// 而这种漂移只会在客户身上发生。预览是纯读：不开事务、不写任何表、不记审计。
//
// # 冲突项逐项选择（adoptFields）
//
// 冲突项默认保留客户当前值；运营也可以在确认前逐项改成「采用新版本默认」，
// 请求体 `{"adoptFields":["achievementTitle", ...]}`。白名单只认本次计划 kept 里的
// 字段（不在冲突项里 / 未知字段直接拒绝，不静默忽略）；被采用的冲突项从 kept 挪到
// applied 并按目标默认值落库，审计记 adoptFields。校验与落库仍在同一事务里按
// 最新计划执行——预览之后客户又改过字段，选中的项会因不再冲突而被拒绝，不会悄悄覆盖。

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"weichuan/internal/audit"
	"weichuan/internal/industrypack"
	"weichuan/internal/license"
	"weichuan/internal/model"
	"weichuan/internal/storage"
	"weichuan/internal/stylepreset"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// packUpgradeChange 一项被采用 / 被保留的变更说明（审计与回显用，不含敏感信息）。
type packUpgradeChange struct {
	Field string `json:"field"`
	Label string `json:"label"`
	From  string `json:"from"`
	To    string `json:"to"`
}

// packUpgradeOutcome 升级结果：回给后台展示「改了什么、保留了什么」。
type packUpgradeOutcome struct {
	FromVersion     string              `json:"fromVersion"`
	ToVersion       string              `json:"toVersion"`
	Applied         []packUpgradeChange `json:"applied"`
	Kept            []packUpgradeChange `json:"kept"`
	AddedCategories []string            `json:"addedCategories"`
	KeptCategories  []string            `json:"keptCategories"`
	// AddedFields 本次按 key 幂等补进租户的字段定义（已有的一律不覆盖）。
	AddedFields []string `json:"addedFields"`
	// FilledCategoryIcons 现网已有同名分类、原 Icon 为空，本次补上包默认封面图的分类名。
	// 已有非空图（客户换过）不在这里、也不会被覆盖；新增分类随 AddedCategories 一并带图。
	FilledCategoryIcons []string `json:"filledCategoryIcons"`
	// DisabledCategories 换包时可选择停用的「旧包独有分类」名称（只停用不删除，可恢复）。
	// 首次绑定 / 升级恒为空数组；换包未勾选停用时也为空数组。
	DisabledCategories []string `json:"disabledCategories"`
	AppliedAt          string   `json:"appliedAt"`
}

// packUpgradePreview 升级预览：只读、不改任何数据。字段与升级结果同源：
// applied = 将更新（客户未改过、采用新默认）；kept = 冲突项（客户已改、保留客户当前值）；
// addedCategories = 将补的新分类；keptCategories = 客户删改过、不会复活的旧分类；
// filledCategoryIcons = 现有分类里 Icon 为空、将补包默认封面图的分类。
type packUpgradePreview struct {
	FromVersion         string              `json:"fromVersion"`
	ToVersion           string              `json:"toVersion"`
	Applied             []packUpgradeChange `json:"applied"`
	Kept                []packUpgradeChange `json:"kept"`
	AddedCategories     []string            `json:"addedCategories"`
	KeptCategories      []string            `json:"keptCategories"`
	AddedFields         []string            `json:"addedFields"`
	FilledCategoryIcons []string            `json:"filledCategoryIcons"`
}

// packUpgradeRejected 业务性拒绝（参数 / 状态问题），调用方翻成 code=1。
// 与写库错误分开：写库错误要落日志并由外层报「已回滚」，拒绝只回原因。
type packUpgradeRejected struct{ msg string }

func (e *packUpgradeRejected) Error() string { return e.msg }

// packUpgradePlan 一次升级的完整计划（先在内存算清，再统一落库）。
type packUpgradePlan struct {
	layoutUpdates   map[string]any
	snapshot        industrypack.Snapshot
	applied         []packUpgradeChange
	kept            []packUpgradeChange
	categoriesToAdd []industrypack.SnapshotCategory
	addedCategories []string
	keptCategories  []string
	addedFields     []string
	// iconFills 现网已有同名分类但 Icon 为空、且目标包声明了默认封面的分类（按包内顺序）。
	// 落库时补图；新加入的分类已随 categoriesToAdd 带图，不重复列入。
	iconFills           []packCategoryIcon
	filledCategoryIcons []string
	// oldOnlyCategories 基线里有、目标包没有的分类名称（旧版本 / 旧包独有）。
	// 升级不据此改启停；换包在运营勾选停用旧分类时用它收窄范围（只禁同名现存分类）。
	oldOnlyCategories []string
	// adoptTargets 冲突项采用新版本时该写的列与目标值（按 field 索引）。
	// 只有 kept 里的字段在这里有入口；adoptConflicts 据此做白名单校验与落库。
	adoptTargets map[string]packUpgradeAdopt
	// posterUpdates 本次要写入企业海报模板（PosterTemplate）的字段更新，键为
	// PosterLayout 的 JSON 字段名。与 layoutUpdates 分开：后者写 home_layouts，
	// 且只有它变化才需要递增 config_version（海报模板单独读，不走端上配置版本）。
	posterUpdates map[string]any
}

// packUpgradeAdopt 一个冲突项采用新版本默认值所需的落库信息。
// poster=true 表示写企业海报模板行（posterUpdates），否则写 home_layouts 列。
type packUpgradeAdopt struct {
	col    string
	value  any
	poster bool
}

// recordConflict 记一条冲突项（保留客户当前值），同时登记它被选中采用新版本时的写入口。
func (p *packUpgradePlan) recordConflict(c packUpgradeChange, col string, val any) {
	p.kept = append(p.kept, c)
	p.adoptTargets[c.Field] = packUpgradeAdopt{col: col, value: val}
}

// recordPosterConflict 记一条海报模板冲突项：采用新版本时写入 posterUpdates，
// 不写 home_layouts。
func (p *packUpgradePlan) recordPosterConflict(c packUpgradeChange, key string, val any) {
	p.kept = append(p.kept, c)
	p.adoptTargets[c.Field] = packUpgradeAdopt{col: key, value: val, poster: true}
}

// adoptConflicts 按运营勾选的字段，把冲突项从「保留客户值」改为「采用新版本默认」。
// 先整体校验再改动：有任何一个字段不在本次冲突项里就整单拒绝，不做半截采用。
// 返回实际被采用的字段名（按计划里 kept 的顺序，便于审计）。
func (p *packUpgradePlan) adoptConflicts(fields []string) ([]string, error) {
	adopted := make([]string, 0)
	if len(fields) == 0 {
		return adopted, nil
	}
	want := make(map[string]bool, len(fields))
	for _, raw := range fields {
		f := strings.TrimSpace(raw)
		if f == "" {
			return nil, &packUpgradeRejected{msg: "adoptFields 含空字段名，无法选择采用新版本"}
		}
		if want[f] {
			continue
		}
		if _, ok := p.adoptTargets[f]; !ok {
			return nil, &packUpgradeRejected{msg: fmt.Sprintf(
				"字段 %q 不在本次升级的冲突项中，无法选择采用新版本", f)}
		}
		want[f] = true
	}
	if len(want) == 0 {
		return adopted, nil
	}
	kept := make([]packUpgradeChange, 0, len(p.kept))
	for _, c := range p.kept {
		if !want[c.Field] {
			kept = append(kept, c)
			continue
		}
		target := p.adoptTargets[c.Field]
		if target.poster {
			p.posterUpdates[target.col] = target.value
		} else {
			p.layoutUpdates[target.col] = target.value
		}
		p.applied = append(p.applied, c)
		adopted = append(adopted, c.Field)
	}
	p.kept = kept
	// 仅有冲突项被采用时 layoutUpdates 才可能从空变非空：同样要递增展示配置版本。
	if len(p.layoutUpdates) > 0 {
		if _, ok := p.layoutUpdates["config_version"]; !ok {
			p.layoutUpdates["config_version"] = gorm.Expr("config_version + 1")
		}
	}
	return adopted, nil
}

// planPackUpgrade 生成「已绑定企业按当前版本升级 / 换包」的计划：基线来自
// company.industry_pack_snapshot（上次应用时的有效默认值），版本必须与记账一致。
func planPackUpgrade(comp *model.Company, p *industrypack.Pack, hl model.HomeLayout, cats []model.AchievementCategory, curPoster PosterLayout, curCopy []string) (*packUpgradePlan, error) {
	if comp.IndustryPackSnapshot == nil || strings.TrimSpace(*comp.IndustryPackSnapshot) == "" {
		return nil, &packUpgradeRejected{msg: "该企业缺少上次应用行业包的基线快照，无法判断哪些项被客户改过，本次未应用"}
	}
	base, err := industrypack.DecodeSnapshot(*comp.IndustryPackSnapshot)
	if err != nil {
		return nil, &packUpgradeRejected{msg: "行业包基线快照损坏，无法安全应用：" + err.Error()}
	}
	if base.Version != comp.IndustryPackVersion {
		return nil, &packUpgradeRejected{msg: fmt.Sprintf(
			"行业包基线快照版本（%s）与记账版本（%s）不一致，无法安全应用", base.Version, comp.IndustryPackVersion)}
	}
	return buildPackPlanFull(hl, cats, curPoster, curCopy, *base, industrypack.BuildSnapshot(p), packCategoryIcons(p)), nil
}

// normalizeVariantJSONForCompare 把现网 / 基线 / 目标的 layout_variants 统一成同一形状：
// 空组合→空串，非空→encoding/json（map key 有序），与 industrypack.EncodeVariants 同一口径。
// 不做这一步的话，同一组合仅因 key 顺序不同就会被判成「客户改过」；绕过后台写进来的
// 脏值也会把一个无效组合当成有效基线参与比较。
func normalizeVariantJSONForCompare(raw string) string {
	return industrypack.EncodeVariants(stylepreset.ParseVariantMap(raw))
}

// variantSummaryText 给审计 / 回显用的一行中文摘要，按 stylepreset.Modules 固定顺序，
// 免得 map 遍历顺序让同一组合在两次升级里显示成两种样子。
func variantSummaryText(raw string) string {
	m := stylepreset.ParseVariantMap(raw)
	if len(m) == 0 {
		return "跟随整体风格"
	}
	parts := make([]string, 0, len(m))
	for _, module := range stylepreset.Modules {
		if v := m[module]; v != "" {
			parts = append(parts, module+"="+v)
		}
	}
	return strings.Join(parts, "、")
}

// buildPackPlan 纯计算：base 是「上次应用后的有效默认值」，target 是本次要应用的包默认值。
// 现网值 == base 视为客户没动过 → 采用 target；否则保留并把差异记入 kept。
// 分类只补「target 有、现网没有、base 也没有」的名称（已存在的不改名/排序/启停，base 有而现网没了视为客户删改不复活）。
// targetIcons 是目标包各类声明的默认封面素材（按包内顺序）：已有同名分类且 Icon 为空时
// 记入 iconFills（只在 Icon 为空时补，客户设过图的不覆盖）；新增分类创建时直接带图。
func buildPackPlan(hl model.HomeLayout, cats []model.AchievementCategory, base, target industrypack.Snapshot, targetIcons []packCategoryIcon) *packUpgradePlan {
	return buildPackPlanFull(hl, cats, DefaultPosterLayout(), nil, base, target, targetIcons)
}

// buildPackPlanFull 与 buildPackPlan 相同，额外接收企业当前生效的海报模板
// （curPoster）与朋友圈文案（curCopy），用于把行业包的海报默认值并入同一套
// 「基线比较 / 冲突保留 / 可逐项采用」计划。单测不关心海报时可直接用
// buildPackPlan（按默认版式、无文案）。
func buildPackPlanFull(hl model.HomeLayout, cats []model.AchievementCategory, curPoster PosterLayout, curCopy []string, base, target industrypack.Snapshot, targetIcons []packCategoryIcon) *packUpgradePlan {
	plan := &packUpgradePlan{
		layoutUpdates:       map[string]any{},
		posterUpdates:       map[string]any{},
		snapshot:            target,
		applied:             make([]packUpgradeChange, 0),
		kept:                make([]packUpgradeChange, 0),
		addedCategories:     make([]string, 0),
		keptCategories:      make([]string, 0),
		addedFields:         make([]string, 0),
		iconFills:           make([]packCategoryIcon, 0),
		filledCategoryIcons: make([]string, 0),
		oldOnlyCategories:   make([]string, 0),
		adoptTargets:        map[string]packUpgradeAdopt{},
	}

	// 字符串字段：current == 基线视为没改过；否则视为客户改过。
	// show 把空值 / 特殊值翻成可读文案，避免审计与回显里出现空串。
	applyString := func(field, label, col, current, baseline, next string, show func(string) string) {
		if current == baseline {
			if next != current {
				plan.layoutUpdates[col] = next
				plan.applied = append(plan.applied, packUpgradeChange{Field: field, Label: label, From: show(current), To: show(next)})
			}
			return
		}
		if next != current {
			plan.recordConflict(packUpgradeChange{Field: field, Label: label, From: show(current), To: show(next)}, col, next)
		}
	}
	titleText := func(v string) string {
		if v == "" {
			return "默认名（端上回落）"
		}
		return v
	}
	styleText := func(v string) string {
		if v == "" {
			return "default"
		}
		return v
	}

	applyString("styleId", "外观风格", "style_id",
		hl.StyleID, base.Layout.StyleID, target.Layout.StyleID, styleText)
	// 模块变体作为一整项参与同一套基线比较：客户没动过就套用目标包的预设/覆盖；
	// 自己改过则保留并进入 kept，运营可用 adoptFields 逐项改成采用新包。
	applyString("layoutVariants", "模块变体", "layout_variants",
		normalizeVariantJSONForCompare(hl.LayoutVariants),
		normalizeVariantJSONForCompare(base.Layout.LayoutVariants),
		normalizeVariantJSONForCompare(target.Layout.LayoutVariants),
		variantSummaryText)
	applyString("introTitle", "简介标题", "intro_title",
		hl.IntroTitle, base.Layout.IntroTitle, target.Layout.IntroTitle, titleText)
	applyString("achievementTitle", "业绩标题", "achievement_title",
		hl.AchievementTitle, base.Layout.AchievementTitle, target.Layout.AchievementTitle, titleText)
	applyString("serviceTitle", "服务标题", "service_title",
		hl.ServiceTitle, base.Layout.ServiceTitle, target.Layout.ServiceTitle, titleText)
	applyString("leadEntryTitle", "留资标题", "lead_entry_title",
		hl.LeadEntryTitle, base.Layout.LeadEntryTitle, target.Layout.LeadEntryTitle, titleText)

	// 品牌色系是 *string（nil = 风格默认色）：不能按空串比较，单独的指针判等。
	brandText := func(v *string) string {
		if v == nil || *v == "" {
			return "风格默认色"
		}
		return *v
	}
	sameBrand := func(a, b *string) bool {
		if a == nil || b == nil {
			return a == nil && b == nil
		}
		return *a == *b
	}
	if sameBrand(hl.BrandColorID, base.Layout.BrandColorID) {
		if !sameBrand(hl.BrandColorID, target.Layout.BrandColorID) {
			if target.Layout.BrandColorID == nil {
				plan.layoutUpdates["brand_color_id"] = nil
			} else {
				plan.layoutUpdates["brand_color_id"] = *target.Layout.BrandColorID
			}
			plan.applied = append(plan.applied, packUpgradeChange{
				Field: "brandColorId", Label: "品牌色系",
				From: brandText(hl.BrandColorID), To: brandText(target.Layout.BrandColorID),
			})
		}
	} else if !sameBrand(hl.BrandColorID, target.Layout.BrandColorID) {
		var next any
		if target.Layout.BrandColorID != nil {
			next = *target.Layout.BrandColorID
		}
		plan.recordConflict(packUpgradeChange{
			Field: "brandColorId", Label: "品牌色系",
			From: brandText(hl.BrandColorID), To: brandText(target.Layout.BrandColorID),
		}, "brand_color_id", next)
	}

	// 主色浓度：老快照没有这一项（nil）时按「未被包管理过」处理——当前仍是端上
	// 缺省 100 就认为没改过，可以直接套新包；客户自己调过（非 100）则进冲突保留。
	gradientText := func(v int) string { return strconv.Itoa(v) + "%" }
	targetGradient := industrypack.DefaultBgGradientStrength
	if target.Layout.BgGradientStrength != nil {
		targetGradient = *target.Layout.BgGradientStrength
	}
	gradientUnchanged := false
	if base.Layout.BgGradientStrength == nil {
		gradientUnchanged = hl.BgGradientStrength == industrypack.DefaultBgGradientStrength
	} else {
		gradientUnchanged = hl.BgGradientStrength == *base.Layout.BgGradientStrength
	}
	if gradientUnchanged {
		if targetGradient != hl.BgGradientStrength {
			plan.layoutUpdates["bg_gradient_strength"] = targetGradient
			plan.applied = append(plan.applied, packUpgradeChange{
				Field: "bgGradientStrength", Label: "主色浓度",
				From: gradientText(hl.BgGradientStrength), To: gradientText(targetGradient),
			})
		}
	} else if targetGradient != hl.BgGradientStrength {
		plan.recordConflict(packUpgradeChange{
			Field: "bgGradientStrength", Label: "主色浓度",
			From: gradientText(hl.BgGradientStrength), To: gradientText(targetGradient),
		}, "bg_gradient_strength", targetGradient)
	}

	// 流程开关
	boolText := func(v bool) string {
		if v {
			return "显示"
		}
		return "隐藏"
	}
	if hl.ShowLeadEntry == base.Layout.ShowLeadEntry {
		if target.Layout.ShowLeadEntry != hl.ShowLeadEntry {
			plan.layoutUpdates["show_lead_entry"] = target.Layout.ShowLeadEntry
			plan.applied = append(plan.applied, packUpgradeChange{
				Field: "showLeadEntry", Label: "留资入口",
				From: boolText(hl.ShowLeadEntry), To: boolText(target.Layout.ShowLeadEntry),
			})
		}
	} else if target.Layout.ShowLeadEntry != hl.ShowLeadEntry {
		plan.recordConflict(packUpgradeChange{
			Field: "showLeadEntry", Label: "留资入口",
			From: boolText(hl.ShowLeadEntry), To: boolText(target.Layout.ShowLeadEntry),
		}, "show_lead_entry", target.Layout.ShowLeadEntry)
	}

	daysText := func(v int) string {
		if v <= 0 {
			return "不承诺"
		}
		return fmt.Sprintf("%d 天内", v)
	}
	if hl.LeadPromiseDays == base.Layout.LeadPromiseDays {
		if target.Layout.LeadPromiseDays != hl.LeadPromiseDays {
			plan.layoutUpdates["lead_promise_days"] = target.Layout.LeadPromiseDays
			plan.applied = append(plan.applied, packUpgradeChange{
				Field: "leadPromiseDays", Label: "承诺联系天数",
				From: daysText(hl.LeadPromiseDays), To: daysText(target.Layout.LeadPromiseDays),
			})
		}
	} else if target.Layout.LeadPromiseDays != hl.LeadPromiseDays {
		plan.recordConflict(packUpgradeChange{
			Field: "leadPromiseDays", Label: "承诺联系天数",
			From: daysText(hl.LeadPromiseDays), To: daysText(target.Layout.LeadPromiseDays),
		}, "lead_promise_days", target.Layout.LeadPromiseDays)
	}

	// 海报模板（PosterTemplate）：包里只管理版式 / 文字配色 / 默认字体 / 默认标语四项。
	// 与首页版式同一套基线比较：现网值 == 基线视为客户没动过 → 采用新包默认；
	// 否则进冲突保留客户当前值，可用 adoptFields 逐项改为采用新包。
	// 基线没有 poster（老快照）时按「从未被包管理过」处理：现网等于内置默认才可自动套用。
	if target.Poster != nil {
		baseTemplate := DefaultPosterLayout().Template
		baseColor := DefaultPosterLayout().TextColor
		baseFont := DefaultPosterLayout().PosterFont
		baseText := DefaultPosterLayout().CustomText
		if base.Poster != nil {
			baseTemplate = base.Poster.Template
			baseColor = base.Poster.TextColor
			baseFont = base.Poster.PosterFont
			baseText = base.Poster.CustomText
		}
		applyPoster := func(field, label, key, cur, baseline, next string, show func(string) string) {
			if cur == baseline {
				if next != cur {
					plan.posterUpdates[key] = next
					plan.applied = append(plan.applied, packUpgradeChange{
						Field: field, Label: label, From: show(cur), To: show(next),
					})
				}
				return
			}
			if next != cur {
				plan.recordPosterConflict(packUpgradeChange{
					Field: field, Label: label, From: show(cur), To: show(next),
				}, key, next)
			}
		}
		applyPoster("posterTemplate", "海报版式", "template",
			curPoster.Template, baseTemplate, target.Poster.Template, posterTemplateName)
		applyPoster("posterTextColor", "海报文字配色", "textColor",
			curPoster.TextColor, baseColor, target.Poster.TextColor, posterTextColorName)
		applyPoster("posterFont", "海报字体", "posterFont",
			curPoster.PosterFont, baseFont, target.Poster.PosterFont, posterFontName)
		applyPoster("posterCustomText", "海报默认标语", "customText",
			curPoster.CustomText, baseText, target.Poster.CustomText, func(v string) string {
				if v == "" {
					return "不设默认标语"
				}
				return v
			})
		// 朋友圈文案：现网（企业模板 copywriting 列）== 基线（快照里的文案；老快照
		// 无该键视为未配置）→ 采用新包文案；否则进冲突保留客户当前文案，可用
		// adoptFields 的 posterCopywriting 采用新包。比较忽略 nil/空切片差异与空白。
		baseCopy := []string(nil)
		if base.Poster != nil {
			baseCopy = base.Poster.Copywriting
		}
		targetCopy := target.Poster.Copywriting
		curCopyClean := sanitizePosterCopywriting(curCopy)
		if posterCopywritingEqual(curCopyClean, baseCopy) {
			if !posterCopywritingEqual(targetCopy, curCopyClean) {
				plan.posterUpdates["posterCopywriting"] = sanitizePosterCopywriting(targetCopy)
				plan.applied = append(plan.applied, packUpgradeChange{
					Field: "posterCopywriting", Label: "朋友圈文案",
					From: posterCopywritingSummary(curCopyClean), To: posterCopywritingSummary(targetCopy),
				})
			}
		} else if !posterCopywritingEqual(targetCopy, curCopyClean) {
			plan.recordPosterConflict(packUpgradeChange{
				Field: "posterCopywriting", Label: "朋友圈文案",
				From: posterCopywritingSummary(curCopyClean), To: posterCopywritingSummary(targetCopy),
			}, "posterCopywriting", sanitizePosterCopywriting(targetCopy))
		}
	}

	// 版式有任何变更就递增展示配置版本（0067），端上才会自动重拉。
	// 仅海报模板变化不递增：海报模板由 /api/employee/poster-prefs 单独下发。
	if len(plan.layoutUpdates) > 0 {
		plan.layoutUpdates["config_version"] = gorm.Expr("config_version + 1")
	}

	// 分类骨架：只补新版本新增的名称。
	// 已存在的名称（含客户自建同名 / 改过名后留下的）不动：不覆盖客户改名、排序、启停；
	// 基线里有而现网没有的名称说明是客户删掉 / 改名了，也不复活。
	currentNames := make(map[string]bool, len(cats))
	for _, c := range cats {
		currentNames[c.Name] = true
	}
	baseNames := make(map[string]bool, len(base.Categories))
	for _, c := range base.Categories {
		baseNames[c.Name] = true
		// 基线里有、现网已不见 → 客户删掉或改名了，不复活（升级与换包都要报告这笔保留）
		if !currentNames[c.Name] {
			plan.keptCategories = append(plan.keptCategories, c.Name)
		}
	}
	targetNames := make(map[string]bool, len(target.Categories))
	for _, c := range target.Categories {
		targetNames[c.Name] = true
	}
	for _, c := range base.Categories {
		if !targetNames[c.Name] {
			plan.oldOnlyCategories = append(plan.oldOnlyCategories, c.Name)
		}
	}
	for _, c := range target.Categories {
		if currentNames[c.Name] || baseNames[c.Name] {
			continue
		}
		plan.categoriesToAdd = append(plan.categoriesToAdd, c)
		plan.addedCategories = append(plan.addedCategories, c.Name)
	}

	// 已有同名分类默认封面补空：只补「所有同名现网行 Icon 都为空」的分类；
	// 客户只要给其中一行设过图就整名不动，绝不覆盖。新建分类已在上面排除
	// （currentNames 不含它，emptyIcon 也没有它），创建时直接写入默认封面。
	if len(targetIcons) > 0 {
		emptyByName := make(map[string]bool, len(cats))
		nonEmptyByName := make(map[string]bool, len(cats))
		for _, c := range cats {
			if strings.TrimSpace(c.Icon) == "" {
				emptyByName[c.Name] = true
			} else {
				nonEmptyByName[c.Name] = true
			}
		}
		for _, ti := range targetIcons {
			if ti.AssetID == "" || nonEmptyByName[ti.Name] || !emptyByName[ti.Name] {
				continue
			}
			plan.iconFills = append(plan.iconFills, ti)
			plan.filledCategoryIcons = append(plan.filledCategoryIcons, ti.Name)
		}
	}
	return plan
}

// resolvePackUpgrade 校验企业 / 包 / 授权 / 快照并算出升级计划。
// 预览与真正升级共用它：校验顺序与计划计算只有这一份，避免「预览说改两项、
// 实际改了另外两项」这种只在客户身上才暴露的漂移。
// 返回的 error 为 *packUpgradeRejected 表示业务拒绝（可直接展示给运营），
// 其它错误为读库失败。
func resolvePackUpgrade(ctx context.Context, q *gorm.DB, id int64) (model.Company, *industrypack.Pack, *packUpgradePlan, error) {
	var comp model.Company
	if err := q.First(&comp, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return comp, nil, nil, &packUpgradeRejected{msg: "企业不存在"}
		}
		return comp, nil, nil, err
	}
	if comp.IndustryPackCode == "" {
		return comp, nil, nil, &packUpgradeRejected{msg: "该企业未绑定行业包，没有可升级的包"}
	}
	p, err := industrypack.Get(comp.IndustryPackCode)
	if err != nil {
		return comp, nil, nil, &packUpgradeRejected{msg: fmt.Sprintf(
			"当前版本不包含行业包 %q，无法升级（请检查部署包是否同步）", comp.IndustryPackCode)}
	}
	if comp.IndustryPackVersion == p.Version {
		return comp, nil, nil, &packUpgradeRejected{msg: fmt.Sprintf("已是当前版本 %s，无需升级", p.Version)}
	}
	if p.Status != industrypack.StatusStable {
		return comp, nil, nil, &packUpgradeRejected{msg: fmt.Sprintf(
			"行业包 %q 已退役，不能升级到该版本", p.Code)}
	}
	// 后台停用同样挡住升级：否则「停用」只挡新客、运营还能把存量企业升到新版本，
	// 与「这个包先别再铺开」的意图矛盾。已绑定企业继续照常用旧版本，不受影响。
	reason, err := packDisabledReason(q, p)
	if err != nil {
		return comp, nil, nil, err
	}
	if reason != "" {
		return comp, nil, nil, &packUpgradeRejected{msg: fmt.Sprintf("%s，不能升级到该版本", reason)}
	}
	// 升级会套用新版本的外观 / 依赖功能：准入判断按该企业当前生效授权。
	// 未授权却套上高级外观，端上随后回落成默认风格——客户看到和后台以为的不是一回事。
	ent := license.ResolveFor(ctx, comp.ID)
	for _, f := range p.Features {
		if !ent.HasFeature(f) {
			return comp, nil, nil, &packUpgradeRejected{msg: fmt.Sprintf(
				"行业包 %q 需要功能授权 %q，该企业当前授权未开通，不能升级", p.Code, f)}
		}
	}
	var hl model.HomeLayout
	if err := q.Where("company_id = ?", id).First(&hl).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return comp, nil, nil, &packUpgradeRejected{msg: "该企业缺少首页版式配置，无法升级"}
		}
		return comp, nil, nil, err
	}
	var cats []model.AchievementCategory
	if err := q.Where("company_id = ?", id).Order("sort asc, id asc").Find(&cats).Error; err != nil {
		return comp, nil, nil, err
	}
	curPoster, _ := companyPosterTemplate(q, id)
	curCopy := companyPosterCopywriting(q, id)
	plan, err := planPackUpgrade(&comp, p, hl, cats, curPoster, curCopy)
	if err != nil {
		return comp, nil, nil, err
	}
	// 字段定义不在版式快照里：客户可能改过 label / 选项，升级只补没有的 key，
	// 不覆盖已有定义。预览读的是同一份判据，不能与实际落库名单漂移。
	plan.addedFields, err = packAddedFields(q, id, p)
	if err != nil {
		return comp, nil, nil, err
	}
	return comp, p, plan, nil
}

// previewCompanyPack POST /api/admin/companies/:id/industry-pack/preview
// 升级预览（只读）：返回与升级接口同一套计划结果，不写任何表、不记审计。
func previewCompanyPack(c *gin.Context, db *gorm.DB) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业 id 不合法"})
		return
	}
	comp, _, plan, err := resolvePackUpgrade(c.Request.Context(), db, id)
	if err != nil {
		var rej *packUpgradeRejected
		if errors.As(err, &rej) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": rej.msg})
			return
		}
		log.Printf("[COMPANY][ERROR] 预览行业包升级失败 company=%d err=%v", id, err)
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "获取升级预览失败，请稍后重试"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"code": 0, "data": packUpgradePreview{
		FromVersion:         comp.IndustryPackVersion,
		ToVersion:           plan.snapshot.Version,
		Applied:             plan.applied,
		Kept:                plan.kept,
		AddedCategories:     plan.addedCategories,
		KeptCategories:      plan.keptCategories,
		AddedFields:         plan.addedFields,
		FilledCategoryIcons: plan.filledCategoryIcons,
	}})
}

// upgradeCompanyPack POST /api/admin/companies/:id/industry-pack/upgrade
// 请求体可省略（等价于 {}）；adoptFields 为冲突项里选择「采用新版本默认值」的字段名，
// 不传 / 空数组 = 所有冲突项保留客户当前值。
func upgradeCompanyPack(c *gin.Context, db *gorm.DB, res storage.Resolver, refresher storage.CDNRefresher) {
	if writeLocked(c) {
		return
	}
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业 id 不合法"})
		return
	}
	var req struct {
		AdoptFields []string `json:"adoptFields"`
	}
	// 无请求体的调用（旧客户端 / 默认保留全部冲突项）按空选择处理：只把 io.EOF 当没传。
	if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请求参数不合法"})
		return
	}

	var outcome packUpgradeOutcome
	var auditDetail map[string]any
	err = db.Transaction(func(tx *gorm.DB) error {
		// 校验与计划都放在事务内读最新状态：预览之后企业可能刚被换包 / 客户又改了
		// 字段，拿事务外的旧计划落库会覆盖掉并发改动。
		fresh, p, plan, err := resolvePackUpgrade(c.Request.Context(), tx, id)
		if err != nil {
			return err
		}
		adopted, err := plan.adoptConflicts(req.AdoptFields)
		if err != nil {
			return err
		}
		now := time.Now()
		if err := applyPackPlan(tx, id, p, plan, now, res, refresher); err != nil {
			return err
		}
		outcome = packOutcome(fresh.IndustryPackVersion, plan, now)
		auditDetail = map[string]any{
			"fromVersion":         fresh.IndustryPackVersion,
			"toVersion":           p.Version,
			"appliedCount":        len(plan.applied),
			"keptCount":           len(plan.kept),
			"addedCategories":     plan.addedCategories,
			"keptCategories":      plan.keptCategories,
			"addedFields":         plan.addedFields,
			"filledCategoryIcons": plan.filledCategoryIcons,
			"adoptFields":         adopted,
		}
		return nil
	})
	if err != nil {
		var rej *packUpgradeRejected
		if errors.As(err, &rej) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": rej.msg})
			return
		}
		log.Printf("[COMPANY][ERROR] 升级行业包失败（已回滚）company=%d err=%v", id, err)
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "升级行业包失败，已回滚未改动任何配置"})
		return
	}
	audit.Record(db, c, audit.Entry{
		Action:     audit.ActionCompanyPackUpgrade,
		TargetType: "company",
		TargetID:   strconv.FormatInt(id, 10),
		Detail:     auditDetail,
	})
	c.JSON(http.StatusOK, gin.H{"code": 0, "data": outcome})
}
