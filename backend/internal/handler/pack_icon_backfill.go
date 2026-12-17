package handler

// 存量企业的行业包分类默认封面回填（命令行一次性 / 可重复执行）。
//
// 为什么需要它：分类级默认封面（Category.IconAssetID）是在包发布到 1.0.0 之后
// 才补进清单的，已开通企业不会自动重新应用包——同版本升级按设计直接拒绝，
// 换包必须换到另一个包。结果就是老企业的业绩分类封面还是空的，而新开通企业
// 已经有图。本命令把当前包有、租户同名分类仍为空的封面补上。
//
// 三条边界不能破：
//   - 只补 Icon 为空（空串 / NULL）的已有同名分类，客户设过 / 换过的图绝不覆盖；
//   - 同名分类只要有一行非空就整名跳过（与 buildPackPlan 的口径一致），
//     客户自建分类、旧包独有分类都不动；
//   - 未绑定行业包、或包不在当前二进制里的企业跳过并说明，不猜、不静默。
//
// apply 不消费 plan 文件而是重新盘点：和字段回填同理，重盘点只会更保守
// （别人刚补过的图会被跳过），比拿一份可能过期的清单去写更安全。

import (
	"fmt"
	"strconv"
	"strings"

	"weichuan/internal/audit"
	"weichuan/internal/industrypack"
	"weichuan/internal/model"
	"weichuan/internal/storage"

	"gorm.io/gorm"
)

// PackIconBackfillItem 一家企业的盘点结果。Skipped 非空时表示本次不动这家。
type PackIconBackfillItem struct {
	CompanyID       int64    `json:"companyId"`
	CompanyName     string   `json:"companyName"`
	PackCode        string   `json:"packCode"`
	AppliedVersion  string   `json:"appliedVersion"`
	CurrentVersion  string   `json:"currentVersion"`
	EmptyCategories []string `json:"emptyCategories"`
	Skipped         string   `json:"skipped,omitempty"`
}

// PackIconBackfillReport 只读盘点结果。
type PackIconBackfillReport struct {
	Scanned  int                    `json:"scanned"`
	ToFill   int                    `json:"toFill"`
	UpToDate int                    `json:"upToDate"`
	Skipped  int                    `json:"skipped"`
	Items    []PackIconBackfillItem `json:"items"`
}

// PackIconBackfillResult 实际执行结果。Filled 是 SQL 条件更新真正命中的分类名，
// 不是拿盘点名单冒充——中间若有别人设了图，这里就不会出现。
type PackIconBackfillResult struct {
	Applied int                `json:"applied"`
	Filled  map[int64][]string `json:"filled"`
}

// packIconEmptyNames 取企业里 Icon 为空的分类名；同名只要有一行非空就整名排除。
// 这里按 SQL 的口径判空（空串 / NULL），与 applyPackCategoryIconFills 的条件一致，
// 避免盘点说要补、落库却影响 0 行的假清单。
func packIconEmptyNames(db *gorm.DB, companyID int64) (map[string]bool, error) {
	var cats []model.AchievementCategory
	if err := db.Where("company_id = ?", companyID).Find(&cats).Error; err != nil {
		return nil, fmt.Errorf("读取企业 %d 的分类失败：%w", companyID, err)
	}
	empty := make(map[string]bool, len(cats))
	nonEmpty := make(map[string]bool, len(cats))
	for _, c := range cats {
		if c.Icon == "" {
			empty[c.Name] = true
		} else {
			nonEmpty[c.Name] = true
		}
	}
	for name := range nonEmpty {
		delete(empty, name)
	}
	return empty, nil
}

// PlanPackIconBackfill 只读盘点已绑定行业包的企业，列出当前包声明了默认封面、
// 且租户同名分类仍为空的分类名。companyID > 0 时只看这一家；0 表示全量。
func PlanPackIconBackfill(db *gorm.DB, companyID int64) (PackIconBackfillReport, error) {
	report := PackIconBackfillReport{Items: make([]PackIconBackfillItem, 0)}
	q := db.Order("id asc")
	if companyID > 0 {
		q = q.Where("id = ?", companyID)
	}
	var companies []model.Company
	if err := q.Find(&companies).Error; err != nil {
		return report, fmt.Errorf("盘点企业失败：%w", err)
	}
	// 指定了 --company 却查不到人，不能静默打印「扫描 0 家」——运维会以为
	// 这家已经补齐，而实际上是 DSN 指错库或企业 id 抄错了。
	if companyID > 0 && len(companies) == 0 {
		return report, fmt.Errorf("指定企业 %d 不存在，请核对 --company 与 DSN", companyID)
	}
	report.Scanned = len(companies)
	for _, comp := range companies {
		item := PackIconBackfillItem{
			CompanyID: comp.ID, CompanyName: comp.Name,
			PackCode: comp.IndustryPackCode, AppliedVersion: comp.IndustryPackVersion,
			EmptyCategories: []string{},
		}
		switch {
		case strings.TrimSpace(comp.IndustryPackCode) == "":
			item.Skipped = "未绑定行业包"
		default:
			p, err := industrypack.Get(comp.IndustryPackCode)
			if err != nil {
				item.Skipped = "包不在当前版本（需先同步部署）"
				break
			}
			item.CurrentVersion = p.Version
			empty, err := packIconEmptyNames(db, comp.ID)
			if err != nil {
				return report, fmt.Errorf("盘点企业 %d 的分类封面失败：%w", comp.ID, err)
			}
			for _, c := range p.Categories {
				if c.IconAssetID != "" && empty[c.Name] {
					item.EmptyCategories = append(item.EmptyCategories, c.Name)
				}
			}
		}
		switch {
		case item.Skipped != "":
			report.Skipped++
		case len(item.EmptyCategories) > 0:
			report.ToFill++
		default:
			report.UpToDate++
		}
		report.Items = append(report.Items, item)
	}
	return report, nil
}

// ApplyPackIconBackfill 重新盘点并逐家补齐空封面。每家一个事务，任一家失败
// 即整体停下返回错误；已成功的那几家保持幂等结果，修掉问题后重跑即可。
// 写审计用 ActorSystem：命令行运维动作没有登录用户上下文。
func ApplyPackIconBackfill(db *gorm.DB, companyID int64, res storage.Resolver, refresher storage.CDNRefresher) (PackIconBackfillResult, error) {
	result := PackIconBackfillResult{Filled: make(map[int64][]string)}
	if res == nil {
		return result, fmt.Errorf("平台存储未初始化，拒绝回填默认封面")
	}
	report, err := PlanPackIconBackfill(db, companyID)
	if err != nil {
		return result, err
	}
	for _, item := range report.Items {
		if len(item.EmptyCategories) == 0 {
			continue
		}
		p, err := industrypack.Get(item.PackCode)
		if err != nil {
			return result, fmt.Errorf("企业 %d 的包 %s 已不在当前版本，跳过本次回填：%w",
				item.CompanyID, item.PackCode, err)
		}
		empty := make(map[string]bool, len(item.EmptyCategories))
		for _, name := range item.EmptyCategories {
			empty[name] = true
		}
		fills := make([]packCategoryIcon, 0, len(empty))
		for _, c := range p.Categories {
			if c.IconAssetID != "" && empty[c.Name] {
				fills = append(fills, packCategoryIcon{Name: c.Name, AssetID: c.IconAssetID})
			}
		}
		err = db.Transaction(func(tx *gorm.DB) error {
			// 盘点后企业可能换了包，重读一次绑定；图仍为空由 SQL 条件最后把关。
			var comp model.Company
			if err := tx.First(&comp, item.CompanyID).Error; err != nil {
				return fmt.Errorf("回填前重读企业 %d 失败：%w", item.CompanyID, err)
			}
			if comp.IndustryPackCode != item.PackCode {
				return fmt.Errorf("企业 %d 的行业包已从 %s 改为 %s，跳过本次回填",
					item.CompanyID, item.PackCode, comp.IndustryPackCode)
			}
			filled, err := applyPackCategoryIconFills(tx, comp.ID, fills, res, refresher)
			if err != nil {
				return fmt.Errorf("企业 %d 补齐包默认封面失败：%w", comp.ID, err)
			}
			result.Filled[comp.ID] = filled
			if len(filled) == 0 {
				return nil
			}
			audit.Record(tx, nil, audit.Entry{
				Action:     audit.ActionCompanyPackIconBackfill,
				TargetType: "company",
				TargetID:   strconv.FormatInt(comp.ID, 10),
				ActorType:  audit.ActorSystem,
				Detail: map[string]any{
					"packCode":    p.Code,
					"packVersion": p.Version,
					"categories":  filled,
				},
			})
			return nil
		})
		if err != nil {
			return result, err
		}
		if len(result.Filled[item.CompanyID]) > 0 {
			result.Applied++
		}
	}
	return result, nil
}
