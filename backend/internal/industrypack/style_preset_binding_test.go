package industrypack

// 风格系统 v2 第 2 期：行业包绑定 preset + 模块变体覆盖的守门。
//
// 这里钉三件事：
//  1. 包里写的预设 id / 变体必须真实存在，写错要在清单加载时报错，
//     不能等到客户开通后才发现「选了却没变化」；
//  2. 兼容预设与 appearance.styleId 必须同族，否则一套配置里同时表达两种风格；
//  3. 预设打底 + 包覆盖的合并结果，编码形状与 home_layouts.layout_variants 一致，
//     且老快照（没有这个键）解出来是空串——存量企业不会被误判成「客户改过」。

import (
	"sort"
	"testing"

	"weichuan/internal/stylepreset"

	"github.com/stretchr/testify/require"
)

func packWithAppearance() *Pack {
	return &Pack{
		Code: "variant-test", Name: "变体测试", Version: "1.0.0", Status: StatusStable,
		Appearance: Appearance{StyleID: "default"},
		Categories: []Category{{Name: "示例分类", Sort: 1}},
	}
}

func TestValidateAppearancePresetAndVariants(t *testing.T) {
	t.Run("合法兼容预设与同族 styleId", func(t *testing.T) {
		p := packWithAppearance()
		p.Appearance.StylePresetID = "compat-default"
		require.NoError(t, validate(p))
	})

	t.Run("兼容预设与 styleId 不同族必须拒绝", func(t *testing.T) {
		p := packWithAppearance()
		p.Appearance.StylePresetID = "compat-ink" // legacyStyleId=ink，但 styleId=default
		err := validate(p)
		require.Error(t, err)
		require.Contains(t, err.Error(), "不一致")
	})

	t.Run("不存在的预设 id 必须拒绝", func(t *testing.T) {
		p := packWithAppearance()
		p.Appearance.StylePresetID = "compat-no-such"
		err := validate(p)
		require.Error(t, err)
		require.Contains(t, err.Error(), "stylePresetId")
	})

	t.Run("变体值与白名单不符必须拒绝", func(t *testing.T) {
		p := packWithAppearance()
		p.Appearance.Variants = map[string]string{"hero": "no-such-variant"}
		err := validate(p)
		require.Error(t, err)
		require.Contains(t, err.Error(), "appearance.variants")
	})

	t.Run("未知模块必须拒绝", func(t *testing.T) {
		p := packWithAppearance()
		p.Appearance.Variants = map[string]string{"not-a-module": "badge"}
		err := validate(p)
		require.Error(t, err)
		require.Contains(t, err.Error(), "appearance.variants")
	})

	t.Run("合法覆盖项通过", func(t *testing.T) {
		p := packWithAppearance()
		p.Appearance.Variants = map[string]string{"hero": "sidebar", "services": "cards"}
		require.NoError(t, validate(p))
	})
}

func TestEffectiveVariantsMergesPresetAndOverride(t *testing.T) {
	// 目前 4 个预设全是兼容预设（Variants 为空）：指定它们应保持零视觉变化。
	// 等清单里出现带变体的行业预设时，这里补一条「预设打底 + 覆盖项盖上去」的用例。
	compat := packWithAppearance()
	compat.Appearance.StylePresetID = "compat-default"
	require.Empty(t, EffectiveVariants(compat))

	// 包自己的覆盖项生效；不套预设时同样生效。
	p := packWithAppearance()
	p.Appearance.StylePresetID = "compat-default"
	p.Appearance.Variants = map[string]string{"hero": "sidebar", "services": "cards"}
	require.Equal(t, map[string]string{
		"hero": "sidebar", "services": "cards",
	}, map[string]string(EffectiveVariants(p)))

	noPreset := packWithAppearance()
	noPreset.Appearance.Variants = map[string]string{"profile": "cover"}
	require.Equal(t, map[string]string{"profile": "cover"}, map[string]string(EffectiveVariants(noPreset)))

	// 合并结果必须独立：调用方改它不能污染包的覆盖项。
	got := EffectiveVariants(p)
	got["hero"] = "badge"
	require.Equal(t, "sidebar", p.Appearance.Variants["hero"])
	require.Equal(t, "sidebar", EffectiveVariants(p)["hero"])
}

// 12 包最终外观映射：行业差异化的唯一真值。内置风格/配色全部基础可用
// （mptemplate 的 Advanced 恒 false），这里钉的是「行业观感差异」，不是收费门槛。
// 版本也在这里一并钉住，避免同一包的版本散落在多个测试里各写一份。
var shippedAppearance = map[string]struct {
	version, styleID, stylePresetID, brandColorID string
	gradient                                      int
}{
	"auto-service":           {"1.4.0", "teal", "compat-teal", "brand-amber", 90},
	"education-training":     {"1.4.0", "teal", "compat-teal", "brand-violet", 85},
	"engineering-electrical": {"1.4.0", "ink", "compat-ink", "brand-indigo", 100},
	"life-service":           {"1.4.0", "ink", "compat-ink", "brand-coral", 90},
	"manufacturing-dealer":   {"1.4.0", "warm", "compat-warm", "brand-crimson", 85},
	"medical-health":         {"1.4.0", "teal", "compat-teal", "brand-forest", 90},
	"real-estate-agency":     {"1.4.0", "warm", "compat-warm", "brand-ocean", 80},
	"retail-store":           {"1.4.0", "ink", "compat-ink", "brand-magenta", 95},
	"logistics-express":      {"1.2.0", "ink", "compat-ink", "brand-ocean", 95},
	"it-tech":                {"1.2.0", "teal", "compat-teal", "brand-royal", 95},
	"energy-environment":     {"1.2.0", "warm", "compat-warm", "brand-forest", 80},
	"security-fire":          {"1.2.0", "ink", "compat-ink", "brand-scarlet", 100},
}

// 全部内置包都有模块变体：钉住每个包的有效组合，漏配 / 错配 / 多配一律变红。
// 每个组合都复用已真机验收的 ink/warm/teal 版式（见 stylepreset 的 reuse 映射），
// 包内同族、包间两两不同，既保证行业有差异，又不新造 CSS / 不改色值。
func TestShippedPackVariantPilot(t *testing.T) {
	want := map[string]map[string]string{
		"retail-store":           {"achievements": "grid", "services": "icon-grid"},
		"medical-health":         {"hero": "sidebar", "achievements": "featured"},
		"engineering-electrical": {"hero": "badge", "profile": "split"},
		"manufacturing-dealer":   {"profile": "cover", "services": "list"},
		"education-training":     {"profile": "compact", "services": "cards"},
		"real-estate-agency":     {"hero": "portrait", "achievements": "horizontal"},
		"auto-service":           {"profile": "compact", "achievements": "featured"},
		"life-service":           {"hero": "badge", "services": "icon-grid"},
		// 第三批扩展包：组合与上面 8 个两两不同，包内同族，仍走免费外观组合。
		"logistics-express":  {"hero": "badge", "achievements": "grid"},
		"it-tech":            {"hero": "sidebar", "services": "cards"},
		"energy-environment": {"hero": "portrait", "services": "list"},
		"security-fire":      {"profile": "split", "achievements": "grid"},
	}
	// 包间组合两两不同：否则「让包有差异」这个诉求没落到实处。
	seenCombos := map[string]string{}
	for code, w := range want {
		keys := make([]string, 0, len(w))
		for k := range w {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		sig := ""
		for _, k := range keys {
			sig += k + "=" + w[k] + ";"
		}
		if prev, dup := seenCombos[sig]; dup {
			t.Errorf("包 %q 与 %q 的变体组合完全相同（%s），包间没差异", code, prev, sig)
		}
		seenCombos[sig] = code
	}

	list, err := All()
	require.NoError(t, err)
	seen := 0
	for _, p := range list {
		eff := EffectiveVariants(p)
		w, ok := want[p.Code]
		if !ok {
			t.Errorf("包 %q 不在变体清单里，请同步 TestShippedPackVariantPilot", p.Code)
			continue
		}
		seen++
		require.Equal(t, w, map[string]string(eff), "包 %q 的有效变体与清单不符", p.Code)
		wantAppearance(t, p)
		// 组合必须在 stylepreset 白名单内，且包内各模块复用同一族版式。
		require.True(t, stylepreset.ValidVariantMap(stylepreset.VariantMap(eff)), "包 %q 变体组合非法", p.Code)
		requireSameReuseFamily(t, p.Code, eff)
	}
	require.Equal(t, len(want), seen, "内置包数量变化需同步更新本测试")
}

func wantAppearance(t *testing.T, p *Pack) {
	t.Helper()
	w, ok := shippedAppearance[p.Code]
	require.True(t, ok, "包 %q 不在外观映射清单里，请同步 shippedAppearance", p.Code)
	require.Equal(t, w.version, p.Version, "包 %q 版本与映射不符", p.Code)
	require.Equal(t, w.styleID, p.Appearance.StyleID, "包 %q 外观风格与映射不符", p.Code)
	require.Equal(t, w.stylePresetID, p.Appearance.StylePresetID, "包 %q 风格预设与映射不符", p.Code)
	require.NotNil(t, p.Appearance.BrandColorID, "包 %q 缺少行业品牌配色", p.Code)
	require.Equal(t, w.brandColorID, *p.Appearance.BrandColorID, "包 %q 品牌配色与映射不符", p.Code)
	require.NotNil(t, p.Appearance.BgGradientStrength, "包 %q 缺少主色浓度", p.Code)
	require.Equal(t, w.gradient, *p.Appearance.BgGradientStrength, "包 %q 主色浓度与映射不符", p.Code)
}

// 12 个包的外观与版本逐项钉死：内置风格全部基础可用后，行业差异靠这份映射落地，
// 单独改某一包而漏升版本 / 漏改预设，都会在开通后表现为「看不出行业区别」。
func TestShippedPackAppearanceMapping(t *testing.T) {
	list, err := All()
	require.NoError(t, err)
	require.Len(t, list, len(shippedAppearance), "内置包数量变化需同步更新外观映射")
	for _, p := range list {
		wantAppearance(t, p)
	}
}

// requireSameReuseFamily 钉住「包内同族」：非 default 变体复用同一个现有风格，
// 版式才协调（混族等于任意拼凑，观感无从断言）。lead 只有 default，不参与判族。
func requireSameReuseFamily(t *testing.T, code string, eff map[string]string) {
	t.Helper()
	family := ""
	for module, variant := range eff {
		style := stylepreset.ReuseStyle(module, variant)
		if style == "" {
			continue // default 变体不挂 class
		}
		if family == "" {
			family = style
		} else {
			require.Equal(t, family, style, "包 %q 混用了 %s 与 %s 两族版式", code, family, style)
		}
	}
	require.NotEmpty(t, family, "包 %q 至少有一个非 default 变体，否则包间没差异", code)
}

func TestVariantEncodingMatchesHomeLayoutColumn(t *testing.T) {
	require.Empty(t, EncodeVariants(nil), "空组合必须落空串，与第 1 期缺省一致")

	m := stylepreset.VariantMap{"hero": "sidebar", "profile": "split"}
	raw := EncodeVariants(m)
	require.NotEmpty(t, raw)
	require.JSONEq(t, `{"hero":"sidebar","profile":"split"}`, raw)
	require.Equal(t, map[string]string(m), map[string]string(stylepreset.ParseVariantMap(raw)))

	// 快照里的变体与落库列同一形状，且老快照缺这个键时解码为空串。
	p := packWithAppearance()
	p.Appearance.Variants = map[string]string{"hero": "sidebar"}
	snap := BuildSnapshot(p)
	require.Equal(t, EncodeVariants(EffectiveVariants(p)), snap.Layout.LayoutVariants)
	decoded, err := DecodeSnapshot(`{"version":"1.0.0","layout":{"styleId":"default"}}`)
	require.NoError(t, err)
	require.Empty(t, decoded.Layout.LayoutVariants)
}
