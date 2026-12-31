package handler

// 朋友圈文案模板（0109）：企业海报模板里的「发朋友圈现成话术」。
//
// 数据流：
//   - 行业包 Poster.Copywriting（3~5 条，可含 {{name}} / {{company}} / {{phone}}）
//     在开通 / 首次绑定 / 换包 / 升级时复制进企业 PosterTemplate.copywriting；
//   - 管理员可在后台「海报模板」页编辑（最多 5 条、单条 ≤80 字、去重）；
//   - 员工端 GET /api/employee/poster-prefs 下发，海报页一键复制时由端上按当前
//     员工信息替换占位符；公开快照 /api/poster-prefs 不下发（企业物料不对访客公开）。
//   - 企业未配置时回落系统通用模板：保证所有员工都有「发朋友圈」入口，不因存量
//     租户没绑行业包就少一块能力。

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"
	"unicode/utf8"

	"weichuan/internal/model"

	"gorm.io/gorm"
)

const (
	// MaxPosterCopywritingCount 企业可配置的朋友圈文案条数上限（与行业包 3~5 条口径一致）。
	MaxPosterCopywritingCount = 5
	// MaxPosterCopywritingLen 单条文案上限（字数，按 rune 计），与行业包校验一致。
	MaxPosterCopywritingLen = 80
)

// defaultPosterCopywriting 企业未配置文案时的系统通用模板。
// 占位符与行业包同一套：{{name}} 姓名、{{company}} 公司、{{phone}} 手机。
func defaultPosterCopywriting() []string {
	return []string{
		"我是{{company}}的{{name}}，有需要随时联系我：{{phone}}",
		"{{company}} · {{name}}｜专业服务，欢迎随时咨询 {{phone}}",
		"交个朋友，我是{{name}}（{{company}}），电话 {{phone}}，需要时找我。",
	}
}

// normalizePosterCopywritingStrict 后台保存时的严格校验：
// 空行忽略（前端删空行不报错），去首尾空白，超长 / 超条数 / 重复直接拒绝并给原因。
func normalizePosterCopywritingStrict(items []string) ([]string, error) {
	out := make([]string, 0, len(items))
	seen := make(map[string]bool, len(items))
	for _, raw := range items {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		if utf8.RuneCountInString(s) > MaxPosterCopywritingLen {
			return nil, fmt.Errorf("朋友圈文案单条不能超过 %d 字", MaxPosterCopywritingLen)
		}
		if seen[s] {
			return nil, fmt.Errorf("朋友圈文案存在重复内容")
		}
		seen[s] = true
		out = append(out, s)
		if len(out) > MaxPosterCopywritingCount {
			return nil, fmt.Errorf("朋友圈文案最多 %d 条", MaxPosterCopywritingCount)
		}
	}
	return out, nil
}

// sanitizePosterCopywriting 读取侧宽容归一（库里的历史脏值 / 手改库不拖垮接口）：
// 去空行、去重、截断超长与超条数，顺序保持。总能返回非 nil 切片（JSON 序列化成 []）。
func sanitizePosterCopywriting(items []string) []string {
	out := make([]string, 0, len(items))
	seen := make(map[string]bool, len(items))
	for _, raw := range items {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		if r := []rune(s); len(r) > MaxPosterCopywritingLen {
			s = strings.TrimSpace(string(r[:MaxPosterCopywritingLen]))
		}
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
		if len(out) >= MaxPosterCopywritingCount {
			break
		}
	}
	return out
}

// decodePosterCopywriting 解析 PosterTemplate.copywriting 列。
// 空列 / 脏 JSON → 返回 nil（交给 effectivePosterCopywriting 回落通用模板）。
func decodePosterCopywriting(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var items []string
	if err := json.Unmarshal([]byte(raw), &items); err != nil {
		log.Printf("[POSTER][WARN] 企业朋友圈文案解析失败（已回落通用模板）：%v", err)
		return nil
	}
	return sanitizePosterCopywriting(items)
}

// encodePosterCopywriting 序列化企业文案列（nil → "[]"）。
func encodePosterCopywriting(items []string) string {
	clean := sanitizePosterCopywriting(items)
	if clean == nil {
		clean = []string{}
	}
	b, _ := json.Marshal(clean)
	return string(b)
}

// companyPosterCopywriting 读取企业已配置的朋友圈文案（未配置 / 读库失败返回 nil）。
func companyPosterCopywriting(db *gorm.DB, companyID int64) []string {
	if companyID <= 0 {
		return nil
	}
	var row model.PosterTemplate
	if err := db.Select("company_id, copywriting").Where("company_id = ?", companyID).First(&row).Error; err != nil {
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			log.Printf("[POSTER][WARN] 读取企业朋友圈文案失败（company=%d，已回落通用模板）：%v", companyID, err)
		}
		return nil
	}
	return decodePosterCopywriting(row.Copywriting)
}

// effectivePosterCopywriting 员工端实际拿到的手圈文案：企业配置优先，空则系统通用模板。
// 恒返回非空切片，端上不需区分「没配」与「配了」。
func effectivePosterCopywriting(db *gorm.DB, companyID int64) []string {
	if items := companyPosterCopywriting(db, companyID); len(items) > 0 {
		return items
	}
	return defaultPosterCopywriting()
}

// posterCopywritingEqual 比较两份文案是否等价（顺序敏感，nil 与空切片等价）。
func posterCopywritingEqual(a, b []string) bool {
	ba, _ := json.Marshal(sanitizePosterCopywriting(a))
	bb, _ := json.Marshal(sanitizePosterCopywriting(b))
	return string(ba) == string(bb)
}

// posterCopywritingSummary 升级 diff / 审计里的一行摘要：条数 + 首条（过长截断）。
func posterCopywritingSummary(items []string) string {
	clean := sanitizePosterCopywriting(items)
	if len(clean) == 0 {
		return "未配置"
	}
	first := clean[0]
	if r := []rune(first); len(r) > 24 {
		first = string(r[:24]) + "…"
	}
	return fmt.Sprintf("%d 条（%s）", len(clean), first)
}

// setCompanyPosterCopywriting 写入企业模板行的文案列。
// 行不存在时一并建行（版式用内置默认），保证「只更新文案」的升级路径不静默丢写。
func setCompanyPosterCopywriting(tx *gorm.DB, companyID int64, items []string) error {
	raw := encodePosterCopywriting(items)
	now := time.Now()
	var row model.PosterTemplate
	err := tx.Where("company_id = ?", companyID).First(&row).Error
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		layoutJSON, _ := json.Marshal(DefaultPosterLayout())
		row = model.PosterTemplate{
			CompanyID: companyID, Layout: string(layoutJSON), Copywriting: raw, UpdatedAt: now,
		}
		return tx.Create(&row).Error
	case err != nil:
		return err
	default:
		row.Copywriting, row.UpdatedAt = raw, now
		return tx.Save(&row).Error
	}
}
