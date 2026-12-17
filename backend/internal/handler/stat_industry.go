package handler

// 平台跨企业行业看板（只读）。
//
// 与 /api/admin/stats 的区别：那个接口看「一个租户内员工」的埋点，靠 scopeCond
// 隔离；本接口看「绑了同一个行业包的多家企业」，按企业的行业字段值分组，回答
// 「一级经销商的分享率是不是比二级高」这类跨平台分布问题。所以它是平台超管
// 专属，且不走 scopeCond——样本企业由 packCode 圈定。
//
// 分组维度来自 company_field_values（企业一个值），指标来自三处：
//   - shareRate / posterRate：stat_events，但埋点只有 staff_id，必须先经 employees
//     把 staff_id 归到 company_id 再聚合，否则会把 A 企业的访问算到 B 企业头上；
//   - leadCount：leads 表自带 company_id，直接按企业计数。
//
// stat_events 与 leads 刻意分表（匿名行为 vs 显式留资 PII），因此 leadCount 走
// 独立查询再按 company_id 并回分组，不试图 JOIN 出带手机号的统计结果。

import (
	"net/http"
	"sort"

	"weichuan/internal/industrypack"
	"weichuan/internal/middleware"
	"weichuan/internal/model"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// industryDashboardGroup 一个维度值（如「一级」）下所有企业的聚合结果。
// 三种卡片口径（shareRate / leadCount / posterRate）全量计算返回；包里 cards
// 声明了哪些由前端决定展示，这样切换包时前端不必重新请求。包校验只放行白名单
// 里的 key（validateDashboard），不存在「算不出来的卡片」混进返回值。
// Companies 是参与这一组的企业数（含埋点为 0 的企业），分母口径见下方注释。
type industryDashboardGroup struct {
	Value      string  `json:"value"`
	Companies  int64   `json:"companies"`
	ShareRate  float64 `json:"shareRate"`
	LeadCount  int64   `json:"leadCount"`
	PosterRate float64 `json:"posterRate"`
}

type industryDashboardView struct {
	PackCode      string `json:"packCode"`
	Dimension     string `json:"dimension"`
	DimensionName string `json:"dimensionName"`
	// TotalCompanies 是样本企业数（启用 + 绑本包）。
	TotalCompanies int64 `json:"totalCompanies"`
	// FilledCompanies 填了当前维度字段的企业数；FillRate = 填了的企业数 / 总企业数 ×100
	// （保留一位，样本为 0 时回 0）。二者独立计数，不从「未填写」展示组反推——
	// 分组名是展示概念，填没填是数据事实（维度值恰好叫「未填写」时反推会把填了的算成没填）。
	// 运营据此判断这张分布图有没有参考价值，填得太少时前端给引导提示。
	FilledCompanies int64                    `json:"filledCompanies"`
	FillRate        float64                  `json:"fillRate"`
	Groups          []industryDashboardGroup `json:"groups"`
}

// RegisterIndustryDashboard 注册平台跨企业行业看板（单条只读路由）。
func RegisterIndustryDashboard(r *gin.Engine, db *gorm.DB) {
	plat := middleware.PlatformAdminMiddleware(db)
	r.GET("/api/admin/stats/industry", plat, func(c *gin.Context) {
		view, rejected, err := resolveIndustryDashboard(c, db)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"code": 1, "msg": "行业看板查询失败，请稍后重试"})
			return
		}
		if rejected != "" {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": rejected})
			return
		}
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": view})
	})
}

// resolveIndustryDashboard 校验参数并算出看板。返回 (view, 拒绝原因, 系统错误)。
// 三者互斥：拒绝原因是参数问题（code=1），系统错误是读库失败（500），不混。
func resolveIndustryDashboard(c *gin.Context, db *gorm.DB) (industryDashboardView, string, error) {
	var out industryDashboardView

	packCode := c.Query("packCode")
	dimension := c.Query("dimension")
	if packCode == "" {
		return out, "请选择行业包", nil
	}
	if dimension == "" {
		return out, "请选择看板维度", nil
	}
	p, err := industrypack.Get(packCode)
	if err != nil {
		return out, "行业包不存在", nil
	}

	// 维度必须在本包里且是 company 级单选/文本——与包校验器同一口径，
	// 防止绕过包清单直接传一个别的包的维度 key 过来查空数据。
	var dimField *industrypack.Field
	for i := range p.Fields {
		f := &p.Fields[i]
		if f.Key != dimension {
			continue
		}
		if f.Scope != "company" || (f.Type != "single_select" && f.Type != "text") {
			return out, "看板维度必须是企业级的单选或文本字段", nil
		}
		dimField = f
		break
	}
	if dimField == nil {
		return out, "该行业包没有这个看板维度", nil
	}

	from, to, ok := statDateRange(c)
	if !ok {
		return out, "日期参数错误", nil
	}

	// 样本企业：启用 + 绑了这个包。停用企业不算当前分布（与使用统计口径不同，
	// 看板回答的是「现在这些客户怎么样」）。
	var companies []struct {
		ID int64 `gorm:"column:id"`
	}
	if err := db.Model(&model.Company{}).
		Where("status = ? AND industry_pack_code = ?", "enabled", packCode).
		Order("id asc").Scan(&companies).Error; err != nil {
		return out, "", err
	}

	ids := make([]int64, 0, len(companies))
	for _, co := range companies {
		ids = append(ids, co.ID)
	}

	// 维度值：每家企业一条 field_id → value。先取字段定义 id（本租户里按 key 唯一，
	// 但这里跨企业，每个企业可能有自己的 def id，所以按 company_id+field_key 一起查）。
	values, err := loadCompanyFieldValuesByKey(db, ids, dimension)
	if err != nil {
		return out, "", err
	}

	// 埋点：staff_id → company_id 桥接后按企业聚合。
	stats, err := loadCompanyStatCounts(db, ids, from, to)
	if err != nil {
		return out, "", err
	}
	// 留资：leads 自带 company_id，直接按企业数。
	leads, err := loadCompanyLeadCounts(db, ids)
	if err != nil {
		return out, "", err
	}

	// 分组：按维度值聚合，空值归「未填写」。
	type agg struct {
		companies int64
		visit     int64
		share     int64
		poster    int64
		leads     int64
	}
	groups := map[string]*agg{}
	const unfilled = "未填写"
	var filledCompanies int64
	for _, co := range companies {
		val, exists := values[co.ID]
		if val == "" || !exists {
			val = unfilled
		} else {
			// 填了字段：按数据事实计数，与展示分组名无关。
			filledCompanies++
		}
		a := groups[val]
		if a == nil {
			a = &agg{}
			groups[val] = a
		}
		a.companies++
		s := stats[co.ID]
		a.visit += s.visit
		a.share += s.share
		a.poster += s.poster
		a.leads += leads[co.ID]
	}

	names := make([]string, 0, len(groups))
	for name := range groups {
		names = append(names, name)
	}
	sort.Strings(names)
	// 「未填写」永远排最后：它是缺口提示，不该混在正常分组里抢视觉焦点。
	for i, name := range names {
		if name == unfilled && len(names) > 1 {
			names = append(names[:i], names[i+1:]...)
			names = append(names, unfilled)
			break
		}
	}

	out.PackCode = packCode
	out.Dimension = dimension
	out.DimensionName = dimField.Label
	out.TotalCompanies = int64(len(companies))
	out.FilledCompanies = filledCompanies
	out.FillRate = ratePct(filledCompanies, out.TotalCompanies)
	out.Groups = make([]industryDashboardGroup, 0, len(names))
	for _, name := range names {
		a := groups[name]
		out.Groups = append(out.Groups, industryDashboardGroup{
			Value:      name,
			Companies:  a.companies,
			ShareRate:  ratePct(a.share, a.visit),
			LeadCount:  a.leads,
			PosterRate: ratePct(a.poster, a.visit),
		})
	}
	return out, "", nil
}

// ratePct 把「次数 / 访问次数」换算成百分数（0~100，保留一位）。
// visit=0 时返回 0 而不是除零 NaN——「有企业没访问」是正常事实，不该把整个
// 看板打崩；前端据此画 0% 的柱。
func ratePct(numerator, visit int64) float64 {
	if visit <= 0 {
		return 0
	}
	return float64(int64(float64(numerator)*10000/float64(visit))) / 100
}

// loadCompanyFieldValuesByKey 批量取多家企业某个 field_key 的企业级值。
// def 的 id 各企业不同，所以按 (company_id, field_key) 关联，不用单一 field_id。
func loadCompanyFieldValuesByKey(db *gorm.DB, ids []int64, fieldKey string) (map[int64]string, error) {
	out := map[int64]string{}
	if len(ids) == 0 {
		return out, nil
	}
	var rows []struct {
		CompanyID int64  `gorm:"column:company_id"`
		Value     string `gorm:"column:value"`
	}
	err := db.Table("company_field_values AS cfv").
		Select("cfv.company_id, cfv.value").
		Joins("JOIN company_field_defs AS cfd ON cfd.id = cfv.field_id AND cfd.field_key = ? AND cfd.scope = 'company'", fieldKey).
		Where("cfv.company_id IN ?", ids).
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.CompanyID] = r.Value
	}
	return out, nil
}

// companyStatCounts 一家企业的埋点计数（只看 share / poster_save / visit）。
type companyStatCounts struct {
	visit  int64
	share  int64
	poster int64
}

// loadCompanyStatCounts 按企业聚合埋点。stat_events 没有 company_id，必须经
// employees 的 staff_id → company_id 映射；日期口径与现有统计一致（stat_date 闭区间）。
func loadCompanyStatCounts(db *gorm.DB, ids []int64, from, to string) (map[int64]companyStatCounts, error) {
	out := map[int64]companyStatCounts{}
	if len(ids) == 0 {
		return out, nil
	}
	q := db.Table("stat_events AS se").
		Select("e.company_id, "+
			"SUM(CASE WHEN se.event_type = 'visit' THEN 1 ELSE 0 END) AS "+sqlQuote(db, "visit")+", "+
			"SUM(CASE WHEN se.event_type = 'share' THEN 1 ELSE 0 END) AS "+sqlQuote(db, "share")+", "+
			"SUM(CASE WHEN se.event_type = 'poster_save' THEN 1 ELSE 0 END) AS "+sqlQuote(db, "poster_save")).
		Joins("JOIN employees AS e ON e.staff_id = se.staff_id").
		Where("e.company_id IN ?", ids).
		Group("e.company_id")
	if from != "" {
		q = q.Where("se.stat_date >= ?", from)
	}
	if to != "" {
		q = q.Where("se.stat_date <= ?", to)
	}
	var rows []struct {
		CompanyID  int64 `gorm:"column:company_id"`
		Visit      int64 `gorm:"column:visit"`
		Share      int64 `gorm:"column:share"`
		PosterSave int64 `gorm:"column:poster_save"`
	}
	if err := q.Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.CompanyID] = companyStatCounts{visit: r.Visit, share: r.Share, poster: r.PosterSave}
	}
	return out, nil
}

// loadCompanyLeadCounts 按企业数留资（leads 自带 company_id，不碰 PII 列）。
func loadCompanyLeadCounts(db *gorm.DB, ids []int64) (map[int64]int64, error) {
	out := map[int64]int64{}
	if len(ids) == 0 {
		return out, nil
	}
	var rows []struct {
		CompanyID int64 `gorm:"column:company_id"`
		Count     int64 `gorm:"column:cnt"`
	}
	err := db.Model(&model.Lead{}).
		Select("company_id, COUNT(*) AS "+sqlQuote(db, "cnt")).
		Where("company_id IN ?", ids).
		Group("company_id").
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.CompanyID] = r.Count
	}
	return out, nil
}
