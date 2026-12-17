package mptemplate

import (
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"weichuan/internal/model"
)

func TestAllReturnsCopy(t *testing.T) {
	a := All()
	require.NotEmpty(t, a)
	a[0].ID = "tampered"
	require.Equal(t, DefaultID, All()[0].ID, "All() 必须返回副本，调用方不能改坏包内清单")
}

func TestIDsAreUniqueAndDefaultFirst(t *testing.T) {
	all := All()
	require.Equal(t, DefaultID, all[0].ID, "缺省款必须排第一，后台按此顺序展示")
	seen := map[string]bool{}
	brands := 0
	for _, tpl := range all {
		require.NotEmpty(t, tpl.ID)
		require.False(t, seen[tpl.ID], "模板 id 重复：%s", tpl.ID)
		seen[tpl.ID] = true
		require.NotEmpty(t, tpl.Name)
		require.NotEmpty(t, tpl.Description)
		require.Contains(t, []string{SeriesStyle, SeriesBrand}, tpl.Series, "%s 的系列非法", tpl.ID)
		require.True(t, strings.HasPrefix(tpl.PreviewPrimary, "#"))
		require.True(t, strings.HasPrefix(tpl.PreviewSoft, "#"))
		if IsBrand(tpl.ID) {
			brands++
			require.False(t, tpl.Advanced, "内置品牌配色全部基础可用，%s 不该单独收费", tpl.ID)
			require.Equal(t, SeriesBrand, tpl.Series)
		} else {
			require.Equal(t, SeriesStyle, tpl.Series)
		}
	}
	require.Equal(t, 10, brands, "品牌配色预设色板固定 10 款；加款要同步改这个断言与 openapi enum")
	// 14 款内置模板全部基础可用：既没有「高级」标签，也不走授权 gate。
	for _, s := range []string{DefaultID, "ink", "warm", "teal"} {
		require.False(t, IsAdvancedCombo(s, nil), "%s 不该再单独收费", s)
	}
	require.False(t, IsAdvancedCombo(DefaultID, nil), "缺省款必须免费，否则升级后客户会被降级")
}

// Series 与 brand- 前缀是两份独立声明：后台按前者分组，端上守门按后者分组。
// 任一侧漂移都不会报错（客户只是看到卡片出现在错误的分组里），只能靠断言钉住。
func TestSeriesMatchesBrandPrefix(t *testing.T) {
	for _, tpl := range All() {
		expected := SeriesStyle
		if IsBrand(tpl.ID) {
			expected = SeriesBrand
		}
		require.Equal(t, expected, tpl.Series, "%s 的系列与 id 前缀不一致", tpl.ID)
		require.Equal(t, expected, SeriesOf(tpl.ID))
	}
	require.Empty(t, SeriesOf("neon"), "未知 id 不该被归进任何系列")
	require.False(t, IsBrand("ink"))
	require.True(t, IsBrand("brand-ocean"))
}

func TestNormalize(t *testing.T) {
	require.Equal(t, DefaultID, Normalize(""))
	require.Equal(t, DefaultID, Normalize("  "))
	require.Equal(t, "ink", Normalize("ink"))
	require.Equal(t, "warm", Normalize(" warm "))
	require.Equal(t, "teal", Normalize("teal"))
	require.Equal(t, "brand-crimson", Normalize("brand-crimson"))
	require.Equal(t, "brand-magenta", Normalize(" brand-magenta "), "品牌配色款同样走白名单归一")
	require.Equal(t, "", Normalize("brand-neon"), "前缀像品牌款但不在白名单里，也必须拒绝")
	require.Equal(t, "", Normalize("neon"), "未知 id 必须返回空串由调用方拒绝，不能静默兜底")
	require.Equal(t, "", Normalize("INK"), "大小写不敏感会让端上 class 名对不上")
}

func TestIsAdvancedComboUnknownIsFalse(t *testing.T) {
	require.False(t, IsAdvancedCombo("neon", nil))
	require.False(t, IsAdvancedCombo("", nil))
}

// 三处默认值必须一致：包常量、GORM 模型 tag、MySQL 迁移（0042 引入 style_id）。
// 任一侧漏改都会让「新租户 / 存量行」在某个环境里读到空 style_id 或别的款。
// 0043 已删除 template_id 兼容列，存储真值收敛到 style_id / brand_color_id 两轴。
func TestDefaultIDMatchesModelAndMigration(t *testing.T) {
	f, ok := reflect.TypeOf(model.HomeLayout{}).FieldByName("StyleID")
	require.True(t, ok, "HomeLayout 必须有 StyleID 列")
	require.Contains(t, string(f.Tag.Get("gorm")), "default:"+DefaultID)

	sql, err := os.ReadFile("../../migrations/history/0042_mp_theme_two_axis.sql")
	require.NoError(t, err)
	require.Contains(t, string(sql), "DEFAULT '"+DefaultID+"'")
}

// 两轴形态已是唯一存储真值（0043 删除 template_id 兼容列后，不再有单列 ↔ 两轴互转），
// 拆分 / 反推的往返测试已无意义，移除；组合合法性与高级款判定见 TestCrossProductComboAndAdvanced。

// 全叉乘组合合法性 + 高级款判定（P5）。
func TestCrossProductComboAndAdvanced(t *testing.T) {
	bc := "brand-ocean"
	styles := []string{DefaultID, "ink", "warm", "teal"}
	brands := []string{
		"brand-crimson", "brand-coral", "brand-amber", "brand-forest",
		"brand-ocean", "brand-indigo", "brand-violet", "brand-magenta",
		"brand-royal", "brand-scarlet",
	}

	// P1–P4 只允许 default 挂色系；P5 起 4 风格 × (nil + 10 色系) = 44 组合全部合法。
	// 漏掉任意一格客户都只是「点不动」，不会报错，属于典型的静默失败。
	n := 0
	for _, s := range styles {
		require.True(t, IsValidCombo(s, nil), "%s 不带色系恒合法", s)
		n++
		for _, b := range brands {
			bid := b
			require.True(t, IsValidCombo(s, &bid), "%s + %s 必须合法（全叉乘）", s, b)
			n++
		}
	}
	require.Equal(t, 44, n, "4 风格 × 11 色档")

	// 放开叉乘不等于放弃白名单：未知风格 / 未知色系仍要拒绝。
	require.False(t, IsValidCombo("neon", nil))
	bad := "brand-neon"
	require.False(t, IsValidCombo(DefaultID, &bad))
	require.False(t, IsValidCombo("neon", &bad))

	require.True(t, IsKnownBrandColor("brand-magenta"))
	require.False(t, IsKnownBrandColor("neon"))
	require.Equal(t, "warm", NormalizeStyle("warm"))
	require.Equal(t, "", NormalizeStyle("neon"))

	// 高级款判定保留为通用机制（未来增值模板用），但内置 4 风格 × 11 色档
	// 全部基础可用：任意组合都不得触发收费 gate。
	for _, s := range styles {
		require.False(t, IsAdvancedCombo(s, nil), "%s 不该单独收费", s)
		require.False(t, IsAdvancedCombo(s, &bc), "%s + %s 不该单独收费", s, bc)
	}
	require.False(t, IsAdvancedCombo(DefaultID, nil))
}

// 风格分类按布局特色命名，不许再把颜色塞回风格名里（用户需求，P5）。
// 颜色由第 2 轴负责：风格名带颜色会让人误以为「换风格 = 换色」，
// 也会让「紧凑信息 + 绛红」这类组合在后台看起来自相矛盾。
func TestStyleNamesDescribeLayout(t *testing.T) {
	colorWords := []string{"蓝", "墨", "棕", "青", "红", "绿", "紫", "金", "灰", "橘", "色系"}
	layoutWords := []string{"列", "圆角", "间距", "描边", "留白", "排布", "密度", "网格"}
	for _, tpl := range All() {
		if tpl.Series != SeriesStyle {
			continue
		}
		for _, w := range colorWords {
			require.NotContains(t, tpl.Name, w, "%s 的风格名不该含颜色词 %q", tpl.ID, w)
			require.NotContains(t, tpl.Description, w, "%s 的风格说明不该含颜色词 %q", tpl.ID, w)
		}
		require.NotEmpty(t, tpl.Description)
		hit := false
		for _, w := range layoutWords {
			if strings.Contains(tpl.Description, w) {
				hit = true
				break
			}
		}
		require.True(t, hit, "%s 的说明必须描述布局特色，不能只谈颜色", tpl.ID)
	}
}
