package handler

// 存量企业的行业包字段回填（命令行一次性 / 可重复执行）。
//
// 为什么需要它：包里的 fields 只在开通 / 首次绑包 / 换包 / 升级时写进租户自己的
// company_field_defs（见 industry_pack.go 的 materializePackFields）。后来给包补了
// 字段定义（例如为行业看板补 region / projectType），已开通企业不会自动拿到，
// 后台的「自定义字段」页就一直空着，客户也不知道该填什么。
//
// 本文件只做一件事：把当前包有、租户没有的字段定义补齐。三条边界不能破：
//   - 只补定义，不写任何字段值；值仍然是客户自己的数据；
//   - 同名 key 已存在一律跳过，客户改过的 label / 选项 / 排序不被包覆盖；
//   - 未绑定行业包、或包不在当前二进制里的企业跳过并说明，不猜、不静默。
//
// apply 不消费 plan 文件而是重新盘点：回填是幂等的加行操作，重盘点只会更保守
// （别人刚补过的字段会被跳过），比拿一份可能过期的清单去写更安全。

import (
	"fmt"
	"strconv"
	"strings"

	"weichuan/internal/audit"
	"weichuan/internal/industrypack"
	"weichuan/internal/model"

	"gorm.io/gorm"
)

// PackFieldBackfillItem 一家企业的盘点结果。Skipped 非空时表示本次不动这家。
type PackFieldBackfillItem struct {
	CompanyID      int64    `json:"companyId"`
	CompanyName    string   `json:"companyName"`
	PackCode       string   `json:"packCode"`
	AppliedVersion string   `json:"appliedVersion"`
	CurrentVersion string   `json:"currentVersion"`
	MissingFields  []string `json:"missingFields"`
	Skipped        string   `json:"skipped,omitempty"`
}

// PackFieldBackfillReport 只读盘点结果。
type PackFieldBackfillReport struct {
	Scanned  int                     `json:"scanned"`
	ToFill   int                     `json:"toFill"`
	UpToDate int                     `json:"upToDate"`
	Skipped  int                     `json:"skipped"`
	Items    []PackFieldBackfillItem `json:"items"`
}

// PackFieldBackfillResult 实际执行结果。Added 的 key 列表来自字段物化函数本身，
// 不是拿盘点时的 MissingFields 冒充——中间若有别人补过，这里会是空列表。
type PackFieldBackfillResult struct {
	Applied int                `json:"applied"`
	Added   map[int64][]string `json:"added"`
}

// PlanPackFieldBackfill 只读盘点已绑定行业包的企业，列出当前包里租户尚缺的字段 key。
// companyID > 0 时只看这一家；0 表示全量。读库失败直接返回错误，不回落成 0 家。
func PlanPackFieldBackfill(db *gorm.DB, companyID int64) (PackFieldBackfillReport, error) {
	report := PackFieldBackfillReport{Items: make([]PackFieldBackfillItem, 0)}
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
		item := PackFieldBackfillItem{
			CompanyID: comp.ID, CompanyName: comp.Name,
			PackCode: comp.IndustryPackCode, AppliedVersion: comp.IndustryPackVersion,
			MissingFields: []string{},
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
			added, err := packAddedFields(db, comp.ID, p)
			if err != nil {
				return report, fmt.Errorf("盘点企业 %d 的字段失败：%w", comp.ID, err)
			}
			item.MissingFields = added
		}
		switch {
		case item.Skipped != "":
			report.Skipped++
		case len(item.MissingFields) > 0:
			report.ToFill++
		default:
			report.UpToDate++
		}
		report.Items = append(report.Items, item)
	}
	return report, nil
}

// ApplyPackFieldBackfill 重新盘点并逐家补齐缺失字段。每家一个事务，任一家失败
// 即整体停下返回错误；已成功的那几家保持幂等结果，修掉问题后重跑即可。
// 写审计用 ActorSystem：这是一次命令行运维动作，没有登录用户上下文。
func ApplyPackFieldBackfill(db *gorm.DB, companyID int64) (PackFieldBackfillResult, error) {
	result := PackFieldBackfillResult{Added: make(map[int64][]string)}
	report, err := PlanPackFieldBackfill(db, companyID)
	if err != nil {
		return result, err
	}
	for _, item := range report.Items {
		if len(item.MissingFields) == 0 {
			continue
		}
		p, err := industrypack.Get(item.PackCode)
		if err != nil {
			return result, fmt.Errorf("企业 %d 的包 %s 已不在当前版本，跳过本次回填：%w",
				item.CompanyID, item.PackCode, err)
		}
		err = db.Transaction(func(tx *gorm.DB) error {
			// 盘点后企业可能换了包或补了字段；再确认一次包绑定没变，字段由
			// materializePackFields 按 key 幂等跳过，不会覆盖客户刚填的定义。
			var comp model.Company
			if err := tx.First(&comp, item.CompanyID).Error; err != nil {
				return fmt.Errorf("回填前重读企业 %d 失败：%w", item.CompanyID, err)
			}
			if comp.IndustryPackCode != item.PackCode {
				return fmt.Errorf("企业 %d 的行业包已从 %s 改为 %s，跳过本次回填",
					item.CompanyID, item.PackCode, comp.IndustryPackCode)
			}
			added, err := materializePackFields(tx, comp.ID, p)
			if err != nil {
				return fmt.Errorf("企业 %d 补齐包字段失败：%w", comp.ID, err)
			}
			result.Added[comp.ID] = added
			audit.Record(tx, nil, audit.Entry{
				Action:     audit.ActionCompanyPackFieldBackfill,
				TargetType: "company",
				TargetID:   strconv.FormatInt(comp.ID, 10),
				ActorType:  audit.ActorSystem,
				Detail: map[string]any{
					"packCode":    p.Code,
					"packVersion": p.Version,
					"fields":      added,
				},
			})
			return nil
		})
		if err != nil {
			return result, err
		}
		result.Applied++
	}
	return result, nil
}
