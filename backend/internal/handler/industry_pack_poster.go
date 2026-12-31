package handler

// 行业包海报默认值的落库与展示辅助（P0-1）。
//
// 边界沿用行业包既有约定：
//   - 开通 / 首次绑定 / 换包 / 升级时把包里的海报默认值「复制」成企业自己的
//     PosterTemplate 行，运行期小程序只读企业模板，永远不读行业包；
//   - 包里只声明企业级四项：版式、文字配色、默认字体、默认标语（另附朋友圈
//     文案模板供后台复制，不参与渲染）；元素显隐 / 尺寸沿用企业默认或客户现值；
//   - 员工个人标语、个人字体覆盖、拖动位移与当日日期样式仍归员工自己，
//     企业模板行里的个人项恒为默认值（与 PUT /api/admin/poster-template 同口径）。

import (
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"weichuan/internal/industrypack"
	"weichuan/internal/model"

	"gorm.io/gorm"
)

// packPosterLayout 把包声明的海报默认值合到内置默认版式上，得到「应用后企业模板
// 应有的完整合法版式」。包未声明 poster 时返回 (默认版式, false)。
func packPosterLayout(p *industrypack.Pack) (PosterLayout, bool) {
	layout := DefaultPosterLayout()
	if p == nil || p.Poster == nil {
		return layout, false
	}
	layout.Template = model.NormalizePosterTemplate(p.Poster.Template)
	if p.Poster.TextColor != "" {
		layout.TextColor = model.NormalizePosterTextColor(p.Poster.TextColor)
	}
	if p.Poster.PosterFont != "" {
		layout.PosterFont = normalizePosterFont(p.Poster.PosterFont)
	}
	layout.CustomText = normalizePosterText(p.Poster.CustomText)
	return enterprisePosterLayout(layout), true
}

// enterprisePosterLayout 归一企业模板：字体空串补具体默认档，个人维度清回默认。
// 与 PUT /api/admin/poster-template 的后处理完全一致，避免「包写入」与「后台保存」
// 同一份版式在库里出现两种形态。
func enterprisePosterLayout(layout PosterLayout) PosterLayout {
	if layout.PosterFont == "" {
		layout.PosterFont = PosterFontDefault
	}
	layout.CustomTextSize = posterCustomTextSizeDefault
	layout.CustomTextWeight = PosterCustomTextNormal
	layout.OffsetX, layout.OffsetY = 0, 0
	layout.CustomTextOffsetX, layout.CustomTextOffsetY = 0, 0
	layout.QrOffsetX, layout.QrOffsetY = 0, 0
	layout.DailyDateStyle = PosterDailyDateQuiet
	return layout
}

// upsertCompanyPosterTemplate 写入企业海报模板行（不存在则创建，存在则覆盖）。
func upsertCompanyPosterTemplate(tx *gorm.DB, companyID int64, layout PosterLayout) error {
	raw, err := json.Marshal(layout)
	if err != nil {
		return fmt.Errorf("序列化企业海报模板失败：%w", err)
	}
	now := time.Now()
	var row model.PosterTemplate
	err = tx.Where("company_id = ?", companyID).First(&row).Error
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		row = model.PosterTemplate{CompanyID: companyID, Layout: string(raw), UpdatedAt: now}
		if err := tx.Create(&row).Error; err != nil {
			return err
		}
		return nil
	case err != nil:
		return err
	default:
		row.Layout, row.UpdatedAt = string(raw), now
		return tx.Save(&row).Error
	}
}

// applyPackPosterTemplate 开通企业时把包的海报默认值写成企业模板行（仅当包声明了 poster）。
func applyPackPosterTemplate(tx *gorm.DB, companyID int64, p *industrypack.Pack) error {
	layout, ok := packPosterLayout(p)
	if !ok {
		return nil
	}
	if err := upsertCompanyPosterTemplate(tx, companyID, layout); err != nil {
		return fmt.Errorf("应用行业包 %s 的海报默认值失败：%w", p.Code, err)
	}
	if p.Poster != nil && len(p.Poster.Copywriting) > 0 {
		if err := setCompanyPosterCopywriting(tx, companyID, p.Poster.Copywriting); err != nil {
			return fmt.Errorf("应用行业包 %s 的朋友圈文案失败：%w", p.Code, err)
		}
	}
	return nil
}

// applyPackPosterUpdates 把升级 / 换包计划里决定采用的海报字段写入企业模板行。
// updates 的键是 PosterLayout 的 JSON 字段名（template / textColor / posterFont /
// customText）或 posterCopywriting（朋友圈文案 JSON 数组）；值来自目标包；
// 未出现的字段保持现网值（客户改过的冲突项保留）。
func applyPackPosterUpdates(tx *gorm.DB, companyID int64, updates map[string]any) error {
	if len(updates) == 0 {
		return nil
	}
	layout, _ := companyPosterTemplate(tx, companyID)
	var copywriting []string
	writeCopy := false
	for k, v := range updates {
		switch k {
		case "posterCopywriting":
			writeCopy = true
			switch arr := v.(type) {
			case []string:
				copywriting = arr
			case []any:
				for _, it := range arr {
					if s, ok := it.(string); ok {
						copywriting = append(copywriting, s)
					}
				}
			}
		case "template", "textColor", "posterFont", "customText":
			s, _ := v.(string)
			switch k {
			case "template":
				layout.Template = model.NormalizePosterTemplate(s)
			case "textColor":
				layout.TextColor = model.NormalizePosterTextColor(s)
			case "posterFont":
				layout.PosterFont = normalizePosterFont(s)
			case "customText":
				layout.CustomText = normalizePosterText(s)
			}
		}
	}
	layout = enterprisePosterLayout(layout)
	if err := upsertCompanyPosterTemplate(tx, companyID, layout); err != nil {
		return fmt.Errorf("更新企业海报模板失败：%w", err)
	}
	if writeCopy {
		if err := setCompanyPosterCopywriting(tx, companyID, copywriting); err != nil {
			return fmt.Errorf("更新企业朋友圈文案失败：%w", err)
		}
	}
	return nil
}

// posterTemplateName 版式中文名（后台预览 / 升级 diff 的可读文案）。
func posterTemplateName(v string) string {
	switch v {
	case PosterTemplateClassic:
		return "经典"
	case PosterTemplateCenter:
		return "居中"
	case PosterTemplateMinimal:
		return "极简"
	case PosterTemplateCard:
		return "卡片"
	case PosterTemplateSplit:
		return "分栏"
	case PosterTemplateLeft:
		return "大字"
	case PosterTemplateStack:
		return "清单"
	case PosterTemplatePoster:
		return "画报"
	case PosterTemplateGrid:
		return "双栏"
	case PosterTemplateBanner:
		return "横幅"
	case PosterTemplateBadge:
		return "环徽"
	case PosterTemplateOverlay:
		return "压卡"
	default:
		return v
	}
}

// posterFontName 字体中文名（后台预览 / 升级 diff 的可读文案）。
func posterFontName(v string) string {
	switch v {
	case PosterFontDefault:
		return "系统字体（默认）"
	case PosterFontSerif:
		return "宋体"
	case PosterFontSans:
		return "黑体"
	case PosterFontYaHei:
		return "雅黑"
	case PosterFontKai:
		return "楷体"
	case PosterFontFangSong:
		return "仿宋"
	case PosterFontSmiley:
		return "得意黑"
	case PosterFontRound:
		return "圆体"
	case PosterFontMaShan:
		return "毛笔楷"
	case PosterFontZhiMang:
		return "行书"
	default:
		return v
	}
}

// posterTextColorName 文字配色中文名。
func posterTextColorName(v string) string {
	switch v {
	case PosterTextAuto:
		return "自动（按背景）"
	case PosterTextLight:
		return "浅色字"
	case PosterTextWarm:
		return "暖白字"
	case PosterTextDark:
		return "深色字"
	case PosterTextNavy:
		return "墨蓝字"
	case PosterTextForest:
		return "墨绿字"
	default:
		return v
	}
}
