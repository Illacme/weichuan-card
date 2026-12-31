package handler

// 行业包首次绑定与换包（平台超管）。
//
// # 首次绑定（未绑定 → 绑定某个包）
//
// 未绑定企业没有历史基线快照，基线取「建企业缺省」（factoryPackBaseline，口径与
// defaultHomeLayout 一致）：现网值仍是缺省 → 采用包默认值；客户改过的字段保留。
// 分类只补包里新增的、按名称不重复；已有分类（含客户自建）一律不动。
// 绑定成功后写入基线快照与记账三列，之后同包升级走 upgrade 接口。
//
// # 换包（已绑定 A → 换到 B）
//
// 复用同一套基线比较：基线是 A 上次应用后的有效默认值（company.industry_pack_snapshot），
// 目标 B 的有效默认值由 BuildSnapshot 给出。客户没改过的项采用 B 的默认值，改过的保留。
// 换包**不删除任何已有分类**（旧包带来的分类下可能有客户案例，删分类会丢业务数据）：
// 旧基线里有、现网没有的（客户删/改过）不复活；B 新增的名称补上；已存在的同名分类不动。
// 缺少 / 损坏基线快照或有版本不一致时拒绝换包——理由同升级：不能把所有字段当「没改过」覆盖。
//
// 两条路径都在单个事务内完成版式、分类、快照与记账列写入；任何一步失败整体回滚。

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
	"weichuan/internal/mptemplate"
	"weichuan/internal/storage"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// factoryPackBaseline 未绑定企业首次绑包的基线：建企业缺省值（没有历史包）。
// 口径必须与 defaultHomeLayout 一致：外观 default + 无品牌色、标题空串（端上回落
// 默认名）、留资入口开、不承诺联系天数、没有分类；由 TestPackSnapshotDefaultsMatchNewCompanyLayout 对账。
func factoryPackBaseline() industrypack.Snapshot {
	return industrypack.BuildSnapshot(&industrypack.Pack{
		Appearance: industrypack.Appearance{StyleID: mptemplate.DefaultID},
	})
}

// planPackBind 首次绑包计划：拿建企业缺省当基线，客户改过的项保留，包只补默认与新增分类。
// curPoster 是企业当前生效的海报模板（已存在或默认）：未改过的才套用包的海报默认值。
func planPackBind(p *industrypack.Pack, hl model.HomeLayout, cats []model.AchievementCategory, curPoster PosterLayout, curCopy []string) *packUpgradePlan {
	return buildPackPlanFull(hl, cats, curPoster, curCopy, factoryPackBaseline(), industrypack.BuildSnapshot(p), packCategoryIcons(p))
}

// applyPackPlan 在已开启的事务 tx 内执行计划：版式更新、新增分类、已有空 Icon 分类补默认封面、
// 写基线快照与记账列。升级 / 换包 / 首次绑定共享同一写入顺序，避免某条路径漏写快照或漏递增 config_version。
func applyPackPlan(tx *gorm.DB, companyID int64, p *industrypack.Pack, plan *packUpgradePlan, now time.Time, res storage.Resolver, refresher storage.CDNRefresher) error {
	if len(plan.layoutUpdates) > 0 {
		if err := tx.Model(&model.HomeLayout{}).Where("company_id = ?", companyID).
			Updates(plan.layoutUpdates).Error; err != nil {
			return fmt.Errorf("更新首页版式失败：%w", err)
		}
	}
	if err := applyPackPosterUpdates(tx, companyID, plan.posterUpdates); err != nil {
		return err
	}
	iconAssets := make(map[string]string, len(p.Categories))
	for _, ci := range packCategoryIcons(p) {
		iconAssets[ci.Name] = ci.AssetID
	}
	for _, cat := range plan.categoriesToAdd {
		// 新分类写入包声明的默认封面（复制进上传存储后的 URL）；复制失败整体回滚。
		icon, err := packCategoryDefaultIcon(tx, res, refresher, iconAssets[cat.Name])
		if err != nil {
			return fmt.Errorf("新增分类 %q 默认封面处理失败：%w", cat.Name, err)
		}
		row := model.AchievementCategory{CompanyID: companyID, Name: cat.Name, Sort: cat.Sort, Icon: icon, Enabled: true}
		if err := tx.Create(&row).Error; err != nil {
			return fmt.Errorf("新增分类 %q 失败：%w", cat.Name, err)
		}
	}
	// 已有同名分类原 Icon 为空才补默认封面；客户换过的图绝不被覆盖。
	if _, err := applyPackCategoryIconFills(tx, companyID, plan.iconFills, res, refresher); err != nil {
		return err
	}
	// 字段按 key 幂等补：客户已有的定义与值绝不被目标包覆盖。
	added, err := materializePackFields(tx, companyID, p)
	if err != nil {
		return fmt.Errorf("应用行业包 %s 的字段失败：%w", p.Code, err)
	}
	plan.addedFields = added
	snapJSON, err := industrypack.EncodeSnapshot(plan.snapshot)
	if err != nil {
		return fmt.Errorf("序列化行业包基线快照失败：%w", err)
	}
	if err := tx.Model(&model.Company{}).Where("id = ?", companyID).Updates(map[string]any{
		"industry_pack_code":       p.Code,
		"industry_pack_version":    p.Version,
		"industry_pack_applied_at": now,
		"industry_pack_snapshot":   snapJSON,
	}).Error; err != nil {
		return fmt.Errorf("更新行业包记账失败：%w", err)
	}
	return nil
}

// packOutcome 把计划与时间拼成回显出参（升级 / 首次绑定 / 换包共用同一形状）。
func packOutcome(fromVersion string, plan *packUpgradePlan, now time.Time) packUpgradeOutcome {
	return packUpgradeOutcome{
		FromVersion:         fromVersion,
		ToVersion:           plan.snapshot.Version,
		Applied:             plan.applied,
		Kept:                plan.kept,
		AddedCategories:     plan.addedCategories,
		KeptCategories:      plan.keptCategories,
		AddedFields:         plan.addedFields,
		FilledCategoryIcons: plan.filledCategoryIcons,
		DisabledCategories:  make([]string, 0),
		AppliedAt:           now.Format(time.RFC3339),
	}
}

// resolveTargetPack 校验目标包可用于绑定 / 换包：存在、未退役、未被后台停用、依赖功能已授权。
// 失败返回可直接给运营看的中文原因；"__DB_ERROR__" 表示读库失败（与调用方约定）。
func resolveTargetPack(ctx context.Context, db *gorm.DB, companyID int64, rawCode, verb string) (*industrypack.Pack, string) {
	code := strings.TrimSpace(rawCode)
	if code == "" {
		return nil, "请选择行业包"
	}
	p, err := industrypack.Get(code)
	if err != nil {
		return nil, fmt.Sprintf("行业包 %q 不存在", code)
	}
	if p.Status != industrypack.StatusStable {
		return nil, fmt.Sprintf("行业包 %q 已退役（status=%s），不能%s", p.Code, p.Status, verb)
	}
	reason, err := packDisabledReason(db, p)
	if err != nil {
		log.Printf("[INDUSTRYPACK][ERROR] 读取行业包启用状态失败 code=%s err=%v", code, err)
		return nil, "__DB_ERROR__"
	}
	if reason != "" {
		return nil, fmt.Sprintf("%s，不能%s", reason, verb)
	}
	ent := license.ResolveFor(ctx, companyID)
	for _, f := range p.Features {
		if !ent.HasFeature(f) {
			return nil, fmt.Sprintf("行业包 %q 需要功能授权 %q，该企业当前授权未开通，不能%s", p.Code, f, verb)
		}
	}
	return p, ""
}

// resolvePackSwitch 换包的校验 + 计划计算：目标包校验、企业当前包一致性、
// 版式/分类读取、planPackUpgrade 全收进来。预览（只读）与换包（事务写）共用它，
// 保证「运营看到的冲突项清单」与「实际落库的决定」出自同一段代码，不会漂移。
//
// q 可以是只读 db（预览）或事务 tx（写路径）：写路径传 tx 以拿到最新状态，
// 防止预览之后客户又改过配置时按旧数据落库。
func resolvePackSwitch(ctx context.Context, q *gorm.DB, id int64, targetCode string) (model.Company, *industrypack.Pack, *packUpgradePlan, string) {
	var comp model.Company
	if err := q.First(&comp, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return comp, nil, nil, "企业不存在"
		}
		return comp, nil, nil, "__DB_ERROR__"
	}
	if comp.IndustryPackCode == "" {
		return comp, nil, nil, "该企业未绑定行业包，请先使用绑定行业包"
	}
	if targetCode == "" {
		return comp, nil, nil, "请选择要更换到的行业包"
	}
	if targetCode == comp.IndustryPackCode {
		return comp, nil, nil, fmt.Sprintf("目标行业包与当前相同（%s）；如需升级版本请使用升级行业包", comp.IndustryPackCode)
	}
	p, msg := resolveTargetPack(ctx, q, id, targetCode, "换包")
	if msg != "" {
		return comp, nil, nil, msg
	}
	var hl model.HomeLayout
	if err := q.Where("company_id = ?", id).First(&hl).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return comp, nil, nil, "该企业缺少首页版式配置，无法更换行业包"
		}
		return comp, nil, nil, "__DB_ERROR__"
	}
	var cats []model.AchievementCategory
	if err := q.Where("company_id = ?", id).Order("sort asc, id asc").Find(&cats).Error; err != nil {
		return comp, nil, nil, "__DB_ERROR__"
	}
	curPoster, _ := companyPosterTemplate(q, id)
	curCopy := companyPosterCopywriting(q, id)
	plan, err := planPackUpgrade(&comp, p, hl, cats, curPoster, curCopy)
	if err != nil {
		var rej *packUpgradeRejected
		if errors.As(err, &rej) {
			return comp, nil, nil, rej.msg
		}
		return comp, nil, nil, "__DB_ERROR__"
	}
	plan.addedFields, err = packAddedFields(q, id, p)
	if err != nil {
		return comp, nil, nil, "__DB_ERROR__"
	}
	return comp, p, plan, ""
}

// switchPackPreview POST /api/admin/companies/:id/industry-pack/switch-preview
// 换包预览（只读）：目标包 code 由请求体给出。返回与换包接口同一套计划，
// 让运营在确认前看清「客户改过的冲突项」（可逐项选择采用新包），不写任何表。
func switchPackPreview(c *gin.Context, db *gorm.DB) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业 id 不合法"})
		return
	}
	var req struct {
		IndustryPackCode string `json:"industryPackCode"`
	}
	if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "请求参数不合法"})
		return
	}
	comp, _, plan, msg := resolvePackSwitch(c.Request.Context(), db, id, strings.TrimSpace(req.IndustryPackCode))
	if msg == "__DB_ERROR__" {
		log.Printf("[COMPANY][ERROR] 预览换包失败 company=%d", id)
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "获取换包预览失败，请稍后重试"})
		return
	}
	if msg != "" {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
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

// bindCompanyPack POST /api/admin/companies/:id/industry-pack/bind
func bindCompanyPack(c *gin.Context, db *gorm.DB, res storage.Resolver, refresher storage.CDNRefresher) {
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
		dbWriteFailed(c, "绑定行业包（查企业）", "绑定失败，请稍后重试", err)
		return
	}
	if comp.IndustryPackCode != "" {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": fmt.Sprintf(
			"该企业已绑定行业包 %q，如需更换请使用换包", comp.IndustryPackCode)})
		return
	}
	var req struct {
		IndustryPackCode string `json:"industryPackCode"`
	}
	if c.ShouldBindJSON(&req) != nil {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
		return
	}
	p, msg := resolveTargetPack(c.Request.Context(), db, id, req.IndustryPackCode, "绑定")
	if msg != "" {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": msg})
		return
	}

	var outcome packUpgradeOutcome
	err = db.Transaction(func(tx *gorm.DB) error {
		var fresh model.Company
		if err := tx.First(&fresh, "id = ?", id).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return &packUpgradeRejected{msg: "企业不存在"}
			}
			return err
		}
		if fresh.IndustryPackCode != "" {
			return &packUpgradeRejected{msg: "企业绑定的行业包已变化，请刷新后重试"}
		}
		var hl model.HomeLayout
		if err := tx.Where("company_id = ?", id).First(&hl).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return &packUpgradeRejected{msg: "该企业缺少首页版式配置，无法绑定行业包"}
			}
			return err
		}
		var cats []model.AchievementCategory
		if err := tx.Where("company_id = ?", id).Order("sort asc, id asc").Find(&cats).Error; err != nil {
			return err
		}
		curPoster, _ := companyPosterTemplate(tx, id)
		curCopy := companyPosterCopywriting(tx, id)
		plan := planPackBind(p, hl, cats, curPoster, curCopy)
		now := time.Now()
		if err := applyPackPlan(tx, id, p, plan, now, res, refresher); err != nil {
			return err
		}
		outcome = packOutcome("", plan, now)
		return nil
	})
	if err != nil {
		var rej *packUpgradeRejected
		if errors.As(err, &rej) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": rej.msg})
			return
		}
		log.Printf("[COMPANY][ERROR] 绑定行业包失败（已回滚）company=%d err=%v", id, err)
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "绑定行业包失败，已回滚未改动任何配置"})
		return
	}
	audit.Record(db, c, audit.Entry{
		Action:     audit.ActionCompanyPackBind,
		TargetType: "company",
		TargetID:   strconv.FormatInt(id, 10),
		Detail: map[string]any{
			"industryPackCode":    p.Code,
			"industryPackVersion": p.Version,
			"fromVersion":         "",
			"toVersion":           p.Version,
			"appliedCount":        len(outcome.Applied),
			"keptCount":           len(outcome.Kept),
			"addedCategories":     outcome.AddedCategories,
			"keptCategories":      outcome.KeptCategories,
			"addedFields":         outcome.AddedFields,
			"filledCategoryIcons": outcome.FilledCategoryIcons,
		},
	})
	c.JSON(http.StatusOK, gin.H{"code": 0, "data": outcome})
}

// switchCompanyPack POST /api/admin/companies/:id/industry-pack/switch
// 请求体 adoptFields 为冲突项里选择「采用新包默认值」的字段名（与升级同款）：
// 不传 / 空数组 = 全部冲突项保留客户当前值；非法字段整单拒绝。
func switchCompanyPack(c *gin.Context, db *gorm.DB, res storage.Resolver, refresher storage.CDNRefresher) {
	if writeLocked(c) {
		return
	}
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "企业 id 不合法"})
		return
	}
	var req struct {
		IndustryPackCode string `json:"industryPackCode"`
		// DisableOldPackCategories 换包后是否停用旧包独有分类：nil 默认 true。
		// 只改 enabled 开关不删分类与案例，企业管理员可在「业绩分类」页重新启用；
		// 目标包也有的同名分类、客户改名/自建的分类一律不动。
		DisableOldPackCategories *bool    `json:"disableOldPackCategories"`
		AdoptFields              []string `json:"adoptFields"`
	}
	// 换包必须带 body（至少 industryPackCode），空体按参数错误拒绝——与升级不同，
	// 升级可无 body（升到当前二进制版本），换包没有目标包就无从执行。
	if c.ShouldBindJSON(&req) != nil {
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
		return
	}
	disableOldCategories := req.DisableOldPackCategories == nil || *req.DisableOldPackCategories
	targetCode := strings.TrimSpace(req.IndustryPackCode)

	var outcome packUpgradeOutcome
	var auditDetail map[string]any
	err = db.Transaction(func(tx *gorm.DB) error {
		fresh, p, plan, msg := resolvePackSwitch(c.Request.Context(), tx, id, targetCode)
		if msg == "__DB_ERROR__" {
			return errors.New("换包计划计算失败")
		}
		if msg != "" {
			return &packUpgradeRejected{msg: msg}
		}
		// resolvePackSwitch 在事务内读最新企业状态重算计划：预览之后客户又改过
		// 字段、或企业绑的包又变了，都会反映到这份计划里，选中项若不再是冲突项
		// 会被 adoptConflicts 拒绝，不会按过期状态静默覆盖。
		adopted, err := plan.adoptConflicts(req.AdoptFields)
		if err != nil {
			return err
		}
		disabled := make([]string, 0)
		if disableOldCategories && len(plan.oldOnlyCategories) > 0 {
			// 只匹配「现网仍启用且名称仍等于旧包骨架名」的分类：客户改过名或删掉的不动，
			// 目标包同样包含的同名分类不在 oldOnlyCategories 里。
			var matched []string
			if err := tx.Model(&model.AchievementCategory{}).
				Where("company_id = ? AND enabled = ? AND name IN ?", id, true, plan.oldOnlyCategories).
				Pluck("name", &matched).Error; err != nil {
				return fmt.Errorf("查找旧包独有分类失败：%w", err)
			}
			if len(matched) > 0 {
				if err := tx.Model(&model.AchievementCategory{}).
					Where("company_id = ? AND enabled = ? AND name IN ?", id, true, matched).
					Update("enabled", false).Error; err != nil {
					return fmt.Errorf("停用旧包独有分类失败：%w", err)
				}
				disabled = append(disabled, matched...)
			}
		}
		now := time.Now()
		if err := applyPackPlan(tx, id, p, plan, now, res, refresher); err != nil {
			return err
		}
		outcome = packOutcome(fresh.IndustryPackVersion, plan, now)
		outcome.DisabledCategories = disabled
		auditDetail = map[string]any{
			"fromIndustryPackCode": fresh.IndustryPackCode,
			"toIndustryPackCode":   p.Code,
			"fromVersion":          fresh.IndustryPackVersion,
			"toVersion":            p.Version,
			"appliedCount":         len(plan.applied),
			"keptCount":            len(plan.kept),
			"addedCategories":      plan.addedCategories,
			"keptCategories":       plan.keptCategories,
			"addedFields":          plan.addedFields,
			"filledCategoryIcons":  plan.filledCategoryIcons,
			"disabledCategories":   disabled,
			"adoptFields":          adopted,
		}
		return nil
	})
	if err != nil {
		var rej *packUpgradeRejected
		if errors.As(err, &rej) {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": rej.msg})
			return
		}
		log.Printf("[COMPANY][ERROR] 更换行业包失败（已回滚）company=%d err=%v", id, err)
		c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "更换行业包失败，已回滚未改动任何配置"})
		return
	}
	audit.Record(db, c, audit.Entry{
		Action:     audit.ActionCompanyPackSwitch,
		TargetType: "company",
		TargetID:   strconv.FormatInt(id, 10),
		Detail:     auditDetail,
	})
	c.JSON(http.StatusOK, gin.H{"code": 0, "data": outcome})
}
