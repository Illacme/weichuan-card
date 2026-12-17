package handler

// 风格系统 v2 第 2 期：行业包变体接线的守门。
//
// 这里盯的是最容易「半接线」的三条路径：
//  1. 开通首装把包的预设+覆盖写进 home_layouts.layout_variants，且与快照同源；
//  2. 升级 / 换包把变体当作一项参与基线比较，客户没改过才套用新包，改过的保留
//     且可用 adoptFields 逐项采用；
//  3. 包清单出参下发 preset + 有效组合，运营能回答「这个包改了哪些模块版式」。

import (
	"strconv"
	"testing"

	"weichuan/internal/industrypack"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

func hasChangeField(list []packUpgradeChange, field string) bool {
	for _, c := range list {
		if c.Field == field {
			return true
		}
	}
	return false
}

func TestBuildPackPlanLayoutVariants(t *testing.T) {
	gradient := 100 // 本测试只盯变体：浓度三处一致，不制造 phantom 冲突项
	base := industrypack.Snapshot{Version: "1.0.0", Layout: industrypack.SnapshotLayout{
		StyleID: "default", LayoutVariants: `{"hero":"badge"}`, BgGradientStrength: &gradient,
	}}
	target := industrypack.Snapshot{Version: "2.0.0", Layout: industrypack.SnapshotLayout{
		StyleID: "default", LayoutVariants: `{"hero":"sidebar","services":"cards"}`, BgGradientStrength: &gradient,
	}}

	t.Run("客户没改过：采用新包变体组合并递增版本", func(t *testing.T) {
		hl := model.HomeLayout{StyleID: "default", BgGradientStrength: 100, LayoutVariants: `{"hero":"badge"}`}
		plan := buildPackPlan(hl, nil, base, target, nil)
		require.Equal(t, target.Layout.LayoutVariants, plan.layoutUpdates["layout_variants"])
		require.NotNil(t, plan.layoutUpdates["config_version"], "变体变了端上要能感知")
		require.True(t, hasChangeField(plan.applied, "layoutVariants"))
		require.Empty(t, plan.kept)
	})

	t.Run("客户改过：保留现网组合并记入 kept", func(t *testing.T) {
		hl := model.HomeLayout{StyleID: "default", BgGradientStrength: 100, LayoutVariants: `{"hero":"portrait"}`}
		plan := buildPackPlan(hl, nil, base, target, nil)
		require.NotContains(t, plan.layoutUpdates, "layout_variants")
		require.True(t, hasChangeField(plan.kept, "layoutVariants"))
		require.Nil(t, plan.layoutUpdates["config_version"], "没有被采用的变更就不该递增版本")

		adopted, err := plan.adoptConflicts([]string{"layoutVariants"})
		require.NoError(t, err)
		require.Equal(t, []string{"layoutVariants"}, adopted)
		require.Equal(t, target.Layout.LayoutVariants, plan.layoutUpdates["layout_variants"])
		require.NotNil(t, plan.layoutUpdates["config_version"])
		require.True(t, hasChangeField(plan.applied, "layoutVariants"))
		require.Empty(t, plan.kept)
	})

	t.Run("key 顺序不同不算客户改过", func(t *testing.T) {
		// 基线 / 目标改成多键组合，现网只是把 key 顺序倒过来写，语义完全相同。
		b := base
		b.Layout.LayoutVariants = `{"hero":"badge","services":"cards"}`
		tg := target
		tg.Layout.LayoutVariants = `{"hero":"sidebar","services":"cards"}`
		hl := model.HomeLayout{StyleID: "default", BgGradientStrength: 100, LayoutVariants: `{"services":"cards","hero":"badge"}`}
		plan := buildPackPlan(hl, nil, b, tg, nil)
		require.True(t, hasChangeField(plan.applied, "layoutVariants"))
		require.Empty(t, plan.kept, "同一组合仅因 key 顺序不同被判冲突，运营会看到 phantom 冲突项")
	})

	t.Run("脏值按空组合归一，不被当成有效基线", func(t *testing.T) {
		hl := model.HomeLayout{StyleID: "default", BgGradientStrength: 100, LayoutVariants: `{"hero":"no-such-variant"}`}
		plan := buildPackPlan(hl, nil, base, target, nil)
		require.True(t, hasChangeField(plan.kept, "layoutVariants"))
		require.Equal(t, "跟随整体风格", plan.kept[0].From, "脏值应按空组合显示，不原样透出给运营")
	})

	t.Run("目标无变体且客户没改过：不写该列", func(t *testing.T) {
		noVariants := base
		noVariants.Layout.LayoutVariants = ""
		hl := model.HomeLayout{StyleID: "default", BgGradientStrength: 100, LayoutVariants: ""}
		plan := buildPackPlan(hl, nil, noVariants, noVariants, nil)
		require.NotContains(t, plan.layoutUpdates, "layout_variants")
	})
}

func TestApplyPackLayoutWritesEffectiveVariants(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)
	id := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "变体企业"}))

	// 取真实包的值副本再改外观，绝不改 Get 返回的共享只读实例。
	p, err := industrypack.Get(packCode)
	require.NoError(t, err)
	cp := *p
	cp.Appearance = industrypack.Appearance{
		StyleID:       p.Appearance.StyleID,
		StylePresetID: "compat-default",
		Variants:      map[string]string{"hero": "sidebar", "services": "cards"},
	}
	require.NoError(t, applyPackLayout(db, id, &cp))

	var hl model.HomeLayout
	require.NoError(t, db.Where("company_id = ?", id).First(&hl).Error)
	require.JSONEq(t, `{"hero":"sidebar","services":"cards"}`, hl.LayoutVariants)
	require.Equal(t, industrypack.BuildSnapshot(&cp).Layout.LayoutVariants, hl.LayoutVariants,
		"库值与快照必须同源，否则下次升级会把客户没动过的变体误判为改过")
}

// 试点包按 minor 升版后，老企业必须能走「预览 → 升级」显式拿到新变体，不能
// 因为部署了新二进制就被静默改版式，也不能升完版还留着空的 layout_variants。
func TestUpgradeRetailPilotPackAppliesVariants(t *testing.T) {
	const pilotCode = "retail-store"
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)
	pack, err := industrypack.Get(pilotCode)
	require.NoError(t, err)
	want := industrypack.EncodeVariants(industrypack.EffectiveVariants(pack))
	require.NotEmpty(t, want)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "零售变体升级企业", "industryPackCode": pilotCode,
	}))
	// 把企业退回 1.0.0 的现网状态：版本 / 基线快照 / 库里变体列都不带覆盖项。
	old := industrypack.BuildSnapshot(pack)
	old.Version = "1.0.0"
	old.Layout.LayoutVariants = ""
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid).Updates(map[string]any{
		"industry_pack_version":  "1.0.0",
		"industry_pack_snapshot": mustSnapshotJSON(t, old),
	}).Error)
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id = ?", cid).
		Update("layout_variants", "").Error)

	base := "/api/admin/companies/" + strconv.FormatInt(cid, 10) + "/industry-pack"
	_, body := plat.doWithCookie("POST", base+"/preview", nil)
	require.EqualValues(t, 0, body["code"], "预览应成功：%v", body["msg"])
	d := body["data"].(map[string]interface{})
	require.Equal(t, pack.Version, d["toVersion"])
	found := false
	for _, raw := range d["applied"].([]interface{}) {
		c := raw.(map[string]interface{})
		if c["field"] == "layoutVariants" {
			found = true
			require.Contains(t, c["to"], "achievements=grid", "预览应展示升级后会落地的变体组合")
			require.Contains(t, c["to"], "services=icon-grid")
		}
	}
	require.True(t, found, "1.0.0 → 当前版的预览应包含模块变体变更")

	_, body = plat.doWithCookie("POST", base+"/upgrade", nil)
	require.EqualValues(t, 0, body["code"], "升级应成功：%v", body["msg"])
	var comp model.Company
	require.NoError(t, db.First(&comp, cid).Error)
	require.Equal(t, pack.Version, comp.IndustryPackVersion)
	var hl model.HomeLayout
	require.NoError(t, db.Where("company_id = ?", cid).First(&hl).Error)
	require.Equal(t, want, hl.LayoutVariants, "升级后库里应写入试点包的模块变体")
	require.NotNil(t, comp.IndustryPackSnapshot)
	snap, err := industrypack.DecodeSnapshot(*comp.IndustryPackSnapshot)
	require.NoError(t, err)
	require.Equal(t, want, snap.Layout.LayoutVariants, "新基线快照与库值同源")
}

func TestPackViewExposesPresetAndVariants(t *testing.T) {
	p, err := industrypack.Get(packCode)
	require.NoError(t, err)
	cp := *p
	cp.Appearance = industrypack.Appearance{
		StyleID:       p.Appearance.StyleID,
		StylePresetID: "compat-default",
		Variants:      map[string]string{"hero": "sidebar"},
	}
	v := toPackView(&cp)
	require.Equal(t, "compat-default", v.StylePresetID)
	require.Equal(t, map[string]string{"hero": "sidebar"}, v.Variants)

	// 企业侧视图与平台侧同字段，不能少下发一列。
	tv := toTenantPackView(&cp)
	require.Equal(t, v.StylePresetID, tv.StylePresetID)
	require.Equal(t, v.Variants, tv.Variants)

	// 出参是副本：改它不能污染包级缓存（同一个进程会给多家企业开通）。
	v.Variants["hero"] = "badge"
	require.Equal(t, "sidebar", cp.Appearance.Variants["hero"])
	require.Equal(t, "sidebar", toPackView(&cp).Variants["hero"])
}
