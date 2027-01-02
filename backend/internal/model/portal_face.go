package model

// 企业门户页专属门面配置的统一口径（0125）。
const (
	MaxPortalHeadlineRunes   = 40
	MaxPortalBlockTitleRunes = 32
	DefaultPortalHeroMask    = 40
	MinPortalHeroMask        = 0
	MaxPortalHeroMask        = 80
)

// ClampPortalHeroMask 把头图遮罩夹到 0~80：过高会把整张头图压黑，
// 过低在浅色图上会看不清顶部文字；缺省/脏值回落到默认 40。
func ClampPortalHeroMask(v int) int {
	if v < MinPortalHeroMask {
		return MinPortalHeroMask
	}
	if v > MaxPortalHeroMask {
		return MaxPortalHeroMask
	}
	return v
}

// DefaultPortalFace 是尚无 home_layouts 行的历史企业的读侧缺省，
// 与迁移 DEFAULT 逐字一致，保证升级前后门户页零突变。
func DefaultPortalFace() map[string]any {
	return map[string]any{
		"hero":                  "",
		"heroMask":              DefaultPortalHeroMask,
		"headline":              "",
		"showContact":           true,
		"showTel":               true,
		"showAddress":           true,
		"showIntro":             true,
		"showHonors":            true,
		"showHonorsTitle":       true,
		"honorsTitle":           "",
		"showProjects":          true,
		"showProjectsTitle":     true,
		"projectsTitle":         "",
		"showProjectCategories": false,
		"showCategories":        false,
		"showCategoriesTitle":   true,
		"categoriesTitle":       "",
		"showServices":          true,
		"showServicesTitle":     true,
		"servicesTitle":         "",
		"showStaffTitle":        true,
		"staffTitle":            "",
		"showShowcase":          true,
		"blocks":                append([]string(nil), DefaultPortalBlocks...),
	}
}
