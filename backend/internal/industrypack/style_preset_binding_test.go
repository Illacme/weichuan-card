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

// 风格变体只在两个包上试点：钉住试点范围与有效组合，避免哪天有人给所有包
// 顺手加上一堆变体，把「端上已有视觉、但尚未真机验收」的组合铺到每个新客户。
func TestShippedPackVariantPilot(t *testing.T) {
	want := map[string]map[string]string{
		"retail-store":   {"achievements": "grid", "services": "icon-grid"},
		"medical-health": {"hero": "sidebar", "achievements": "featured"},
	}
	list, err := All()
	require.NoError(t, err)
	seen := 0
	for _, p := range list {
		eff := EffectiveVariants(p)
		w, pilot := want[p.Code]
		if !pilot {
			require.Empty(t, eff, "非试点包 %q 不应声明模块变体", p.Code)
			require.Empty(t, p.Appearance.StylePresetID, "非试点包 %q 不应绑定风格预设", p.Code)
			continue
		}
		seen++
		require.Equal(t, w, map[string]string(eff), "包 %q 的有效变体与试点清单不符", p.Code)
		require.Equal(t, "compat-default", p.Appearance.StylePresetID)
		require.Equal(t, "default", p.Appearance.StyleID)
		require.Nil(t, p.Appearance.BrandColorID, "试点仍用免费外观组合")
		require.Equal(t, "1.1.0", p.Version, "改了默认外观必须升 minor 版本")
	}
	require.Equal(t, len(want), seen, "试点包数量变化需同步更新本测试")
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
