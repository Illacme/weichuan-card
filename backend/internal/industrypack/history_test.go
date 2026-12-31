package industrypack

import (
	"encoding/json"
	"strconv"
	"testing"
	"testing/fstest"

	"github.com/stretchr/testify/require"
)

// 版本历史守的是「历史说的和包里真改的对得上」。手写变更说明会漂移，
// 所以这里从相邻两版的实际 JSON 算 diff，并钉住归档流程的三条硬约束：
// 当前版必须有快照、快照不能和当前清单不一致、文件名版本必须和清单一致。

func TestHistoryEmbeddedBaseline(t *testing.T) {
	// 首批 8 包：1.0.0 初始 → 1.1.0 模块变体 → 1.2.0 默认封面 → 1.3.0 行业外观 → 1.4.0 主色浓度 → 1.5.0 海报默认值，六版。
	// 第三批 4 包：1.0.0 初始 → 1.1.0 行业外观 → 1.2.0 主色浓度 → 1.3.0 海报默认值，四版。
	wantVersions := map[string]int{
		"auto-service": 6, "education-training": 6, "engineering-electrical": 6,
		"life-service": 6, "manufacturing-dealer": 6, "medical-health": 6,
		"real-estate-agency": 6, "retail-store": 6,
		"logistics-express": 4, "it-tech": 4, "energy-environment": 4, "security-fire": 4,
	}
	packs, err := All()
	require.NoError(t, err)
	require.NotEmpty(t, packs)
	for _, p := range packs {
		h, err := History(p.Code)
		require.NoError(t, err, p.Code)
		want, ok := wantVersions[p.Code]
		require.True(t, ok, "包 %q 不在版本快照清单里，请同步 TestHistoryEmbeddedBaseline", p.Code)
		require.Len(t, h, want, "%s 的版本快照数量不对", p.Code)
		require.Equal(t, p.Version, h[0].Version)
		require.True(t, h[0].Current)
		require.Equal(t, "初始版本", h[len(h)-1].Changes[0].Text)
	}
}

func TestPilotPacksVariantDiffInHistory(t *testing.T) {
	cases := map[string][]string{
		"retail-store": {
			"风格预设「stylePresetId」： → compat-default",
			"新增模块变体「achievements」：grid",
			"新增模块变体「services」：icon-grid",
		},
		"medical-health": {
			"风格预设「stylePresetId」： → compat-default",
			"新增模块变体「hero」：sidebar",
			"新增模块变体「achievements」：featured",
		},
		"engineering-electrical": {
			"风格预设「stylePresetId」： → compat-default",
			"新增模块变体「hero」：badge",
			"新增模块变体「profile」：split",
		},
		"manufacturing-dealer": {
			"风格预设「stylePresetId」： → compat-default",
			"新增模块变体「profile」：cover",
			"新增模块变体「services」：list",
		},
		"education-training": {
			"风格预设「stylePresetId」： → compat-default",
			"新增模块变体「profile」：compact",
			"新增模块变体「services」：cards",
		},
		"real-estate-agency": {
			"风格预设「stylePresetId」： → compat-default",
			"新增模块变体「hero」：portrait",
			"新增模块变体「achievements」：horizontal",
		},
		"auto-service": {
			"风格预设「stylePresetId」： → compat-default",
			"新增模块变体「profile」：compact",
			"新增模块变体「achievements」：featured",
		},
		"life-service": {
			"风格预设「stylePresetId」： → compat-default",
			"新增模块变体「hero」：badge",
			"新增模块变体「services」：icon-grid",
		},
	}
	for code, want := range cases {
		h, err := History(code)
		require.NoError(t, err, code)
		require.Len(t, h, 6, code)
		// 当前版是海报默认值，1.4.0 是主色浓度，1.3.0 是行业外观，1.2.0 是默认封面，模块变体 diff 落在 1.1.0 那条上。
		require.Equal(t, "1.5.0", h[0].Version, code)
		require.Equal(t, "1.4.0", h[1].Version, code)
		require.Equal(t, "1.3.0", h[2].Version, code)
		require.Equal(t, "1.2.0", h[3].Version, code)
		require.Equal(t, "1.1.0", h[4].Version, code)
		texts := make(map[string]bool, len(h[4].Changes))
		for _, c := range h[4].Changes {
			texts[c.Text] = true
		}
		for _, text := range want {
			require.True(t, texts[text], "%s 版本历史缺少「%s」", code, text)
		}
	}
}

// 1.2.0 把 6 个包的分类默认封面换成同族配色，并修正 3 个语义不贴切的素材；
// 版本历史必须能逐项回答「哪一类从哪张图换到哪张图」。
func TestHistoryDiffIncludesOptimizedCategoryIcons(t *testing.T) {
	packs := map[string][]string{
		"auto-service": {
			"分类默认封面「整车销售」：icon-car → icon-car-gold",
		},
		"education-training": {
			"分类默认封面「课程体系」：icon-graduation-cap → icon-graduation-cap-soft",
		},
		"life-service": {
			"分类默认封面「家庭保洁」：icon-trash-2 → icon-spray-can-warm",
		},
		"medical-health": {
			"分类默认封面「设备环境」：icon-building-2 → icon-activity-soft",
		},
		"real-estate-agency": {
			"分类默认封面「租赁房源」：icon-bed-double → icon-lock-gold",
		},
		"retail-store": {
			"分类默认封面「门店」：icon-store → icon-store-soft",
		},
	}
	totalIconChanges := 0
	for code, want := range packs {
		h, err := History(code)
		require.NoError(t, err, code)
		require.Equal(t, "1.2.0", h[3].Version, code)
		texts := make(map[string]bool, len(h[3].Changes))
		iconChanges := 0
		for _, c := range h[3].Changes {
			texts[c.Text] = true
			if c.Section == "分类默认封面" {
				iconChanges++
			}
		}
		for _, text := range want {
			require.True(t, texts[text], "%s 1.2.0 版本历史缺少「%s」", code, text)
		}
		require.Greater(t, iconChanges, 0, "%s 1.2.0 应有分类封面变更", code)
		totalIconChanges += iconChanges
	}
	// auto 5 + edu 4 + life 4 + medical 5 + estate 4 + retail 4 = 26；
	// 工程机电、制造业经销商 1.2.0 只升版本，封面未动。
	require.Equal(t, 26, totalIconChanges, "默认封面优化涉及的分类数不对")
}

// 行业外观也必须能追溯：12 包的当前版本历史要逐项回答风格、预设、配色从哪换到哪，
// 否则「按行业差异化」只剩一句口头说明，改错了也查不到。
func TestHistoryDiffIncludesAppearanceChange(t *testing.T) {
	list, err := All()
	require.NoError(t, err)
	require.Len(t, list, len(shippedAppearance))
	for _, p := range list {
		w := shippedAppearance[p.Code]
		h, err := History(p.Code)
		require.NoError(t, err, p.Code)
		require.Equal(t, w.version, h[0].Version, p.Code)
		// h[0] 是当前版（1.5.0 海报默认值），主色浓度 diff 落在 1.4.0、行业外观 diff 落在 1.3.0。
		appearance := make(map[string]bool, len(h[1].Changes))
		for _, c := range h[1].Changes {
			appearance[c.Text] = true
		}
		require.True(t, appearance["主色浓度「bgGradientStrength」：未设定 → "+strconv.Itoa(w.gradient)], "%s 历史缺少主色浓度变更", p.Code)
		previous := make(map[string]bool, len(h[2].Changes))
		for _, c := range h[2].Changes {
			previous[c.Text] = true
		}
		require.True(t, previous["外观风格「styleId」：default → "+w.styleID], "%s 历史缺少外观风格变更", p.Code)
		require.True(t, previous["风格预设「stylePresetId」：compat-default → "+w.stylePresetID], "%s 历史缺少风格预设变更", p.Code)
		require.True(t, previous["品牌色「brandColorId」：未设定 → "+w.brandColorID], "%s 历史缺少品牌配色变更", p.Code)
	}
}

func historyTestFS(t *testing.T) (fstest.MapFS, *Pack) {
	t.Helper()
	cur, err := Get("engineering-electrical")
	require.NoError(t, err)
	old := *cur
	old.Version = "0.9.0"
	old.Content.AchievementTitle = stringPtr("项目业绩")
	old.Categories = append([]Category{}, cur.Categories...)
	old.Categories = append(old.Categories, Category{Name: "新增分类", Sort: 9})
	old.Fields = append([]Field{}, cur.Fields...)
	old.Fields = append(old.Fields, Field{Key: "newField", Label: "新字段", Type: "text", Scope: "company", Sort: 3})
	old.Dashboard.Cards = []string{CardShareRate}
	old.Assets.IconKeywords = []string{"工程"}
	days := 1
	old.Workflow.LeadPromiseDays = &days

	curJSON, err := json.Marshal(cur)
	require.NoError(t, err)
	oldJSON, err := json.Marshal(&old)
	require.NoError(t, err)
	// 当前快照文件名跟真实包版本走：包升 minor 后夹具不会因写死 1.0.0 而对不上清单。
	curSnap := "packs/history/engineering-electrical--" + cur.Version + ".json"
	return fstest.MapFS{
		"packs/history/engineering-electrical--0.9.0.json": &fstest.MapFile{Data: oldJSON},
		curSnap: &fstest.MapFile{Data: curJSON},
	}, cur
}

func stringPtr(s string) *string { return &s }

func TestHistoryDiffFromRealSnapshots(t *testing.T) {
	fsys, cur := historyTestFS(t)
	h, err := historyFromFS(fsys, cur.Code)
	require.NoError(t, err)
	require.Len(t, h, 2)
	require.Equal(t, cur.Version, h[0].Version)
	require.True(t, h[0].Current)
	require.Equal(t, "0.9.0", h[1].Version)
	require.False(t, h[1].Current)
	require.Equal(t, "初始版本", h[1].Changes[0].Text)

	texts := make([]string, 0, len(h[0].Changes))
	for _, c := range h[0].Changes {
		texts = append(texts, c.Text)
	}
	require.Contains(t, texts, "板块标题「业绩标题」：项目业绩 → 工程业绩")
	require.Contains(t, texts, "移除分类「新增分类」（原：9）")
	require.Contains(t, texts, "移除字段「newField」（原：新字段）")
	require.Contains(t, texts, "新增看板卡片「leadCount」")
	require.Contains(t, texts, "新增推荐图标「配电」")
	require.Contains(t, texts, "流程开关「留资承诺天数」：1 → 3")
}

func TestHistoryDiffIncludesDefaultCategoryIcons(t *testing.T) {
	// 分类默认封面是包清单的一部分，版本历史必须能回答「哪一类换了素材」。
	prev := &Pack{Categories: []Category{
		{Name: "居住住宅", Sort: 1, IconAssetID: "icon-house"},
		{Name: "旧分类", Sort: 2, IconAssetID: "icon-old"},
		{Name: "无图分类", Sort: 3},
	}}
	next := &Pack{Categories: []Category{
		{Name: "居住住宅", Sort: 1, IconAssetID: "icon-building-2"},
		{Name: "新分类", Sort: 2, IconAssetID: "icon-new"},
		{Name: "无图分类", Sort: 3},
	}}
	changes := diffPack(prev, next)

	byText := make(map[string]bool, len(changes))
	bySection := make(map[string]HistoryChange, len(changes))
	for _, c := range changes {
		byText[c.Text] = true
		if c.Section == "分类默认封面" {
			bySection[c.Target] = c
		}
	}
	require.True(t, byText["分类默认封面「居住住宅」：icon-house → icon-building-2"])
	require.True(t, byText["新增分类默认封面「新分类」：icon-new"])
	require.True(t, byText["移除分类默认封面「旧分类」（原：icon-old）"])
	require.Equal(t, "changed", bySection["居住住宅"].Kind)
	require.Equal(t, "added", bySection["新分类"].Kind)
	require.Equal(t, "removed", bySection["旧分类"].Kind)
	// 两版都没声明默认封面的分类不该凭空多一条变更。
	require.NotContains(t, bySection, "无图分类")
}

func TestHistoryRejectsStaleOrWrongSnapshots(t *testing.T) {
	fsys, cur := historyTestFS(t)

	// 当前版快照和 packs/<code>.json 不一致：改了清单没归档，历史不可信。
	stale := fstest.MapFS{}
	for k, v := range fsys {
		stale[k] = v
	}
	bad := *cur
	bad.Name = "被偷偷改过的包"
	badJSON, err := json.Marshal(&bad)
	require.NoError(t, err)
	stale["packs/history/engineering-electrical--"+cur.Version+".json"] = &fstest.MapFile{Data: badJSON}
	_, err = historyFromFS(stale, cur.Code)
	require.Error(t, err)
	require.Contains(t, err.Error(), "不一致")

	// 文件名版本高于当前包：不可能存在的历史。
	future := fstest.MapFS{}
	for k, v := range fsys {
		future[k] = v
	}
	tooNew := *cur
	tooNew.Version = "2.0.0"
	tooNewJSON, err := json.Marshal(&tooNew)
	require.NoError(t, err)
	future["packs/history/engineering-electrical--2.0.0.json"] = &fstest.MapFile{Data: tooNewJSON}
	_, err = historyFromFS(future, cur.Code)
	require.Error(t, err)
	require.Contains(t, err.Error(), "高于当前版本")
}

func TestHistoryOnlyOneVersionWithNoContentChange(t *testing.T) {
	fsys, cur := historyTestFS(t)
	// 0.9.0 与 1.0.0 内容完全相同：不能给出一份空白变更列表让人以为漏了。
	sameOld := *cur
	sameOld.Version = "0.9.0"
	sameJSON, err := json.Marshal(&sameOld)
	require.NoError(t, err)
	fsys["packs/history/engineering-electrical--0.9.0.json"] = &fstest.MapFile{Data: sameJSON}
	h, err := historyFromFS(fsys, cur.Code)
	require.NoError(t, err)
	require.Len(t, h, 2)
	require.Equal(t, "仅版本号变更，清单内容未变", h[0].Changes[0].Text)
}
