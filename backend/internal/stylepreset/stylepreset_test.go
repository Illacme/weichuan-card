package stylepreset

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// 这份测试守的是「合同层的形状」：模块/变体枚举是什么、兼容预设映射到哪些旧 styleId、
// 组合校验能不能挡住脏值。它不测任何视觉——第 0 期端上零改动，没有视觉可测。
// 等第 1 期端上消费这些 id 时，测试要补「枚举 ↔ WXSS 类存在性」的对账。

func TestModulesAreKnownAndUnique(t *testing.T) {
	require.Len(t, Modules, 5, "模块数量变化需同步更新本断言与文档")
	seen := map[string]bool{}
	for _, m := range Modules {
		require.False(t, seen[m], "模块 id 重复：%s", m)
		seen[m] = true
		require.NotEmpty(t, VariantList(m), "模块 %s 没有变体白名单", m)
	}
	// 铁律：每个模块都必须有 default 变体，那是兼容预设的落点。
	for _, m := range Modules {
		require.True(t, IsValidVariant(m, "default"), "模块 %s 缺 default 变体", m)
	}
}

func TestVariantWhitelist(t *testing.T) {
	cases := []struct {
		module, variant string
		want            bool
	}{
		{ModuleHero, "sidebar", true},
		{ModuleHero, "bogus", false},
		{ModuleHero, "minimal", false}, // 第 2 期收敛：无现成视觉的变体已移除
		{ModuleAchievements, "horizontal", true},
		{ModuleAchievements, "portrait", false}, // 那是 hero 的变体，不能串模块
		{ModuleLead, "default", true},
		{ModuleLead, "bottom", false}, // lead 无差异化 CSS，只留 default
		{"no-such-module", "default", false},
		{ModuleHero, "", false},
		{ModuleHero, " default ", false}, // 不做 trim，脏值就是脏值
	}
	for _, tc := range cases {
		require.Equal(t, tc.want, IsValidVariant(tc.module, tc.variant),
			"IsValidVariant(%q, %q)", tc.module, tc.variant)
	}
}

func TestVariantListReturnsCopy(t *testing.T) {
	list := VariantList(ModuleHero)
	list[0] = "tampered"
	require.NotEqual(t, "tampered", VariantList(ModuleHero)[0], "调用方不得改到包内白名单")
	require.Nil(t, VariantList("unknown"), "未知模块应返回 nil")
}

func TestValidVariantMap(t *testing.T) {
	require.True(t, ValidVariantMap(VariantMap{}), "空组合合法：表示没有覆盖")
	require.True(t, ValidVariantMap(VariantMap{
		ModuleHero:         "sidebar",
		ModuleAchievements: "horizontal",
	}), "合法组合应通过")
	require.False(t, ValidVariantMap(VariantMap{ModuleHero: "bogus"}), "非法变体应拒绝")
	require.False(t, ValidVariantMap(VariantMap{"ghost": "default"}), "未知模块应拒绝")
	require.False(t, ValidVariantMap(VariantMap{ModuleLead: ""}), "空值应拒绝")
}

func TestReuseMapping(t *testing.T) {
	// 每个非 default 变体必须复用一套现有风格，且该风格确实在 mptemplate 白名单内
	// （这里用硬编码集合对账，不 import mptemplate 避免包耦合；漂移由 theme.spec.ts
	//  读 Go 源码 + wxss 规则存在性双重对账）。
	knownStyles := map[string]bool{"default": true, "ink": true, "warm": true, "teal": true}
	ownFamilies := map[string]bool{"magazine": true, "directory": true, "gallery": true}
	for _, module := range Modules {
		for _, v := range VariantList(module) {
			style := ReuseStyle(module, v)
			if v == "default" || ownFamilies[v] {
				require.Empty(t, style, "%s.%s 不复用现有风格", module, v)
				continue
			}
			require.True(t, knownStyles[style], "%s.%s 复用的风格 %q 不是现有 4 套之一", module, v, style)
		}
		// 每个复用变体的复用风格应互不相同——否则两个变体视觉雷同，等于摆设。
		seen := map[string]bool{}
		for _, v := range VariantList(module) {
			if ReuseStyle(module, v) == "" {
				continue
			}
			s := ReuseStyle(module, v)
			require.False(t, seen[s], "%s 有多个变体都复用 %s，视觉会雷同", module, s)
			seen[s] = true
		}
	}
	require.Empty(t, ReuseStyle(ModuleLead, "bottom"), "已移除的变体无复用风格")
	require.Empty(t, ReuseStyle("ghost", "sidebar"), "未知模块无复用风格")
}

func TestParseVariantMap(t *testing.T) {
	// 空 / 缺列 / null 一律回落空 map（非 nil），端上拿到 {} 不挂任何 .mv-*，零突变。
	for _, raw := range []string{"", "   ", "null", "{}"} {
		got := ParseVariantMap(raw)
		require.NotNil(t, got, "ParseVariantMap(%q) 不得返回 nil", raw)
		require.Empty(t, got, "ParseVariantMap(%q) 应为空组合", raw)
	}
	// 合法组合原样解析。
	got := ParseVariantMap(`{"hero":"sidebar","services":"icon-grid"}`)
	require.Equal(t, VariantMap{ModuleHero: "sidebar", ModuleServices: "icon-grid"}, got)
	// 脏值一律回落空 map，绝不把未知模块 / 变体透传给端上拼出脏 class。
	for _, raw := range []string{
		`{"hero":"bogus"}`,    // 非法变体
		`{"ghost":"default"}`, // 未知模块
		`{"hero":""}`,         // 空变体
		`not-json`,            // 非 JSON
		`[]`,                  // 类型不对
		`{"hero":"sidebar",`,  // 截断 JSON
	} {
		require.Empty(t, ParseVariantMap(raw), "脏值 %q 应回落空组合", raw)
	}
}

func TestCompatPresetsCoverAllLegacyStyles(t *testing.T) {
	// 旧 4 套布局族必须各有一个兼容预设，且指向 default 组合（零突变）。
	want := map[string]string{
		"default": "compat-default",
		"ink":     "compat-ink",
		"warm":    "compat-warm",
		"teal":    "compat-teal",
	}
	for styleID, presetID := range want {
		require.Equal(t, presetID, CompatPresetForStyle(styleID), "旧风格 %s 的兼容预设", styleID)
	}
	require.Empty(t, CompatPresetForStyle("bogus"), "未知风格不静默兜底")
	require.Empty(t, CompatPresetForStyle(""), "空风格不兜底")
}

func TestPresetsAreWellFormed(t *testing.T) {
	all := AllPresets()
	require.NotEmpty(t, all, "至少要有兼容预设")

	seenID := map[string]bool{}
	seenLegacy := map[string]bool{}
	for _, p := range all {
		require.False(t, seenID[p.ID], "预设 id 重复：%s", p.ID)
		seenID[p.ID] = true
		require.NotEmpty(t, p.Name, "预设 %s 缺名字", p.ID)
		require.True(t, ValidVariantMap(p.Variants), "预设 %s 的组合非法", p.ID)
		if p.LegacyStyleID != "" {
			require.False(t, seenLegacy[p.LegacyStyleID], "旧风格 %s 有两个兼容预设", p.LegacyStyleID)
			seenLegacy[p.LegacyStyleID] = true
			require.Empty(t, p.Variants, "兼容预设 %s 必须是空组合（沿用旧版式）", p.ID)
		}
	}

	// 反向：AllPresets 返回副本，改它不能污染包内清单。
	all[0].ID = "tampered"
	all[0].Variants[ModuleHero] = "tampered"
	got, ok := PresetByID("compat-default")
	require.True(t, ok)
	require.Equal(t, "compat-default", got.ID)
	require.Empty(t, got.Variants)
}

func TestPresetByID(t *testing.T) {
	p, ok := PresetByID("compat-ink")
	require.True(t, ok)
	require.Equal(t, "ink", p.LegacyStyleID)
	_, ok = PresetByID("no-such-preset")
	require.False(t, ok)
}

func TestApplyablePresets(t *testing.T) {
	all := AllPresets()
	applyable := []Preset{}
	for _, p := range all {
		if IsApplyable(p) {
			applyable = append(applyable, p)
		} else {
			require.NotEmpty(t, p.LegacyStyleID, "非可套用预设必须是兼容预设：%s", p.ID)
			require.Empty(t, p.Variants, "兼容预设 %s 必须保持空组合（零突变）", p.ID)
		}
	}
	require.GreaterOrEqual(t, len(applyable), 3, "至少要有三套可一键套用的成套预设")
	colorWords := []string{"蓝", "墨", "棕", "青", "红", "绿", "紫", "金", "灰", "橘", "色系"}
	for _, p := range applyable {
		for _, w := range colorWords {
			require.NotContains(t, p.Name, w, "预设 %s 的名称不该含颜色词 %q", p.ID, w)
			require.NotContains(t, p.Description, w, "预设 %s 的说明不该含颜色词 %q", p.ID, w)
		}
		// 可套用预设必须覆盖四个有差异化视觉的模块，lead 白名单只有 default，
		// 不该出现在覆盖里（否则跟「跟随整体风格」没有区别）。
		for _, m := range []string{ModuleHero, ModuleProfile, ModuleAchievements, ModuleServices} {
			v, ok := p.Variants[m]
			require.True(t, ok, "成套预设 %s 缺模块 %s", p.ID, m)
			require.NotEqual(t, "default", v, "成套预设 %s 的模块 %s 不能是 default", p.ID, m)
			require.True(t, IsValidVariant(m, v), "成套预设 %s 的 %s.%s 不在白名单内", p.ID, m, v)
		}
		require.NotContains(t, p.Variants, ModuleLead, "成套预设不该覆盖 lead（无差异化视觉）")
		// 成套预设必须是一套「自有独立版式族」：四模块同族，且一个都不能复用
		// 整体风格的 .wc-style-* 版式——否则与「整体风格」重复，只是换了个名字。
		family := ""
		for m, v := range p.Variants {
			require.Empty(t, ReuseStyle(m, v),
				"成套预设 %s 的 %s.%s 复用了整体风格版式，会与整体风格重复", p.ID, m, v)
			if family == "" {
				family = v
			} else {
				require.Equal(t, family, v, "成套预设 %s 混搭了不同自有版式族（%s 与 %s）", p.ID, family, v)
			}
		}
		require.Contains(t, []string{"magazine", "directory", "gallery"}, family,
			"成套预设 %s 的版式族 %q 不是自有族", p.ID, family)
	}
	// 三套自有族彼此不同，且与任意整体风格组合都能拉开差异。
	seenFamily := map[string]bool{}
	for _, p := range applyable {
		family := p.Variants[ModuleHero]
		require.False(t, seenFamily[family], "自有版式族 %s 被两套预设复用", family)
		seenFamily[family] = true
	}
	_, ok := PresetByID("preset-magazine")
	require.True(t, ok)
}
