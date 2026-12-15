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

import (
	"errors"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"weichuan/internal/audit"
	"weichuan/internal/industrypack"
	"weichuan/internal/license"
	"weichuan/internal/model"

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
	// DisabledCategories 换包时可选择停用的「旧包独有分类」名称（只停用不删除，可恢复）。
	// 首次绑定 / 升级恒为空数组；换包未勾选停用时也为空数组。
	DisabledCategories []string `json:"disabledCategories"`
	AppliedAt          string   `json:"appliedAt"`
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
	// oldOnlyCategories 基线里有、目标包没有的分类名称（旧版本 / 旧包独有）。
	// 升级不据此改启停；换包在运营勾选停用旧分类时用它收窄范围（只禁同名现存分类）。
	oldOnlyCategories []string
}

// planPackUpgrade 生成「已绑定企业按当前版本升级 / 换包」的计划：基线来自
// company.industry_pack_snapshot（上次应用时的有效默认值），版本必须与记账一致。
func planPackUpgrade(comp *model.Company, p *industrypack.Pack, hl model.HomeLayout, cats []model.AchievementCategory) (*packUpgradePlan, error) {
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
	return buildPackPlan(hl, cats, *base, industrypack.BuildSnapshot(p)), nil
}

// buildPackPlan 纯计算：base 是「上次应用后的有效默认值」，target 是本次要应用的包默认值。
// 现网值 == base 视为客户没动过 → 采用 target；否则保留并把差异记入 kept。
// 分类只补「target 有、现网没有、base 也没有」的名称（已存在的不改名/排序/启停，base 有而现网没了视为客户删改不复活）。
func buildPackPlan(hl model.HomeLayout, cats []model.AchievementCategory, base, target industrypack.Snapshot) *packUpgradePlan {
	plan := &packUpgradePlan{
		layoutUpdates:     map[string]any{},
		snapshot:          target,
		applied:           make([]packUpgradeChange, 0),
		kept:              make([]packUpgradeChange, 0),
		addedCategories:   make([]string, 0),
		keptCategories:    make([]string, 0),
		oldOnlyCategories: make([]string, 0),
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
			plan.kept = append(plan.kept, packUpgradeChange{Field: field, Label: label, From: show(current), To: show(next)})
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
		plan.kept = append(plan.kept, packUpgradeChange{
			Field: "brandColorId", Label: "品牌色系",
			From: brandText(hl.BrandColorID), To: brandText(target.Layout.BrandColorID),
		})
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
		plan.kept = append(plan.kept, packUpgradeChange{
			Field: "showLeadEntry", Label: "留资入口",
			From: boolText(hl.ShowLeadEntry), To: boolText(target.Layout.ShowLeadEntry),
		})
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
		plan.kept = append(plan.kept, packUpgradeChange{
			Field: "leadPromiseDays", Label: "承诺联系天数",
			From: daysText(hl.LeadPromiseDays), To: daysText(target.Layout.LeadPromiseDays),
		})
	}

	// 版式有任何变更就递增展示配置版本（0067），端上才会自动重拉。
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
	return plan
}

// upgradeCompanyPack POST /api/admin/companies/:id/industry-pack/upgrade
func upgradeCompanyPack(c *gin.Context, db *gorm.DB) {
	if writeLocked(c) {
		return
	}
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业 id 不合法"})
		return
	}
	var comp model.Company
	if err := db.First(&comp, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业不存在"})
			return
		}
		dbWriteFailed(c, "升级行业包（查企业）", "升级失败，请稍后重试", err)
		return
	}
	if comp.IndustryPackCode == "" {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "该企业未绑定行业包，没有可升级的包"})
		return
	}
	p, err := industrypack.Get(comp.IndustryPackCode)
	if err != nil {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": fmt.Sprintf(
			"当前版本不包含行业包 %q，无法升级（请检查部署包是否同步）", comp.IndustryPackCode)})
		return
	}
	if comp.IndustryPackVersion == p.Version {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": fmt.Sprintf("已是当前版本 %s，无需升级", p.Version)})
		return
	}
	if p.Status != industrypack.StatusStable {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": fmt.Sprintf(
			"行业包 %q 已退役，不能升级到该版本", p.Code)})
		return
	}
	// 升级会套用新版本的外观 / 依赖功能：准入判断按该企业当前生效授权。
	// 未授权却套上高级外观，端上随后回落成默认风格——客户看到和后台以为的不是一回事。
	ent := license.ResolveFor(c.Request.Context(), comp.ID)
	for _, f := range p.Features {
		if !ent.HasFeature(f) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": fmt.Sprintf(
				"行业包 %q 需要功能授权 %q，该企业当前授权未开通，不能升级", p.Code, f)})
			return
		}
	}

	var outcome packUpgradeOutcome
	var auditDetail map[string]any
	err = db.Transaction(func(tx *gorm.DB) error {
		var fresh model.Company
		if err := tx.First(&fresh, "id = ?", id).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return &packUpgradeRejected{msg: "企业不存在"}
			}
			return err
		}
		if fresh.IndustryPackCode != p.Code {
			return &packUpgradeRejected{msg: "企业绑定的行业包已变化，请刷新后重试"}
		}
		if fresh.IndustryPackVersion == p.Version {
			return &packUpgradeRejected{msg: fmt.Sprintf("已是当前版本 %s，无需升级", p.Version)}
		}
		var hl model.HomeLayout
		if err := tx.Where("company_id = ?", id).First(&hl).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return &packUpgradeRejected{msg: "该企业缺少首页版式配置，无法升级"}
			}
			return err
		}
		var cats []model.AchievementCategory
		if err := tx.Where("company_id = ?", id).Order("sort asc, id asc").Find(&cats).Error; err != nil {
			return err
		}
		plan, err := planPackUpgrade(&fresh, p, hl, cats)
		if err != nil {
			return err
		}
		now := time.Now()
		if err := applyPackPlan(tx, id, p, plan, now); err != nil {
			return err
		}
		outcome = packOutcome(fresh.IndustryPackVersion, plan, now)
		auditDetail = map[string]any{
			"fromVersion":     fresh.IndustryPackVersion,
			"toVersion":       p.Version,
			"appliedCount":    len(plan.applied),
			"keptCount":       len(plan.kept),
			"addedCategories": plan.addedCategories,
			"keptCategories":  plan.keptCategories,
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
