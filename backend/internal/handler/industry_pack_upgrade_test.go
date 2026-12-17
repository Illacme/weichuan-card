package handler

// 行业包版本升级（最小闭环）接口用例。
//
// 守三件事：
//  1. 列表与单企业接口能标出 outdated（后端同一判据，前端不必自己比版本串）；
//  2. 升级只改客户没动过的项：客户改过的标题 / 外观 / 开关保留，客户删掉或改名的
//     分类不复活；新版本新增的分类补上；版本、应用时间、基线快照更新；
//  3. 拒绝与失败都不改现网：缺快照 / 快照损坏 / 版本不一致 / 同版本直接拒绝；
//     事务中途失败整体回滚（版式、分类、版本、快照全恢复）。

import (
	"strconv"
	"testing"

	"weichuan/internal/audit"
	"weichuan/internal/industrypack"
	"weichuan/internal/model"
	"weichuan/internal/mptemplate"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// oldPackSnapshot 构造一份「旧版本」基线：版本号改成 oldVersion，可选地调旧默认值。
func oldPackSnapshot(t *testing.T, p *industrypack.Pack, oldVersion string, mutate func(*industrypack.Snapshot)) industrypack.Snapshot {
	t.Helper()
	s := industrypack.BuildSnapshot(p)
	s.Version = oldVersion
	if mutate != nil {
		mutate(&s)
	}
	return s
}

// findCompanyInList 从 /api/admin/companies 列表 data 里按 id 找一项。
func findCompanyInList(t *testing.T, body map[string]interface{}, id int64) map[string]interface{} {
	t.Helper()
	list, ok := body["data"].([]interface{})
	require.True(t, ok, "列表 data 应是数组")
	for _, item := range list {
		m, ok := item.(map[string]interface{})
		if !ok {
			continue
		}
		if got, ok := m["id"].(float64); ok && int64(got) == id {
			return m
		}
	}
	t.Fatalf("列表里找不到企业 %d", id)
	return nil
}

// TestListAndGetIndustryPackOutdated：列表与单企业接口的 outdated 同源。
func TestListAndGetIndustryPackOutdated(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)

	bound := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "过时企业", "industryPackCode": packCode,
	}))
	unbound := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "未绑定企业"}))

	// 把记账版本改成旧版本 → 两家企业列表里只有绑定的那家标 outdated
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", bound).
		Update("industry_pack_version", "0.9.0").Error)

	_, body := plat.doWithCookie("GET", "/api/admin/companies", nil)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, true, findCompanyInList(t, body, bound)["industryPackOutdated"])
	require.Equal(t, false, findCompanyInList(t, body, unbound)["industryPackOutdated"])

	path := "/api/admin/companies/" + strconv.FormatInt(bound, 10) + "/industry-pack"
	_, body = plat.doWithCookie("GET", path, nil)
	require.EqualValues(t, 0, body["code"])
	d, _ := body["data"].(map[string]interface{})
	require.Equal(t, "0.9.0", d["version"])
	require.Equal(t, pack.Version, d["currentVersion"])
	require.Equal(t, true, d["outdated"])

	// 改回当前版本 → 列表与单企业都不再标 outdated
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", bound).
		Update("industry_pack_version", pack.Version).Error)
	_, body = plat.doWithCookie("GET", "/api/admin/companies", nil)
	require.Equal(t, false, findCompanyInList(t, body, bound)["industryPackOutdated"])
	_, body = plat.doWithCookie("GET", path, nil)
	d, _ = body["data"].(map[string]interface{})
	require.Equal(t, false, d["outdated"])
}

// seedOutdatedPackTenant 造一家 0.9.0 旧租户（夹具与升级主路径一致）：
// 旧基线 + 现网客户改过四项冲突（外观风格 / 品牌色 / 业绩标题 / 留资入口），
// 其余标题与承诺天数仍是旧基线（升级时会采用新默认）；分类缺「私人住宅」、
// 删了「仓储物流」、把「公共交通」改名为「客户交通」。
func seedOutdatedPackTenant(t *testing.T, db *gorm.DB, plat *testClient, name string) (int64, *industrypack.Pack) {
	t.Helper()
	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": name, "industryPackCode": packCode,
	}))
	oldSnap := oldPackSnapshot(t, pack, "0.9.0", func(s *industrypack.Snapshot) {
		s.Layout.IntroTitle = "旧简介"
		s.Layout.AchievementTitle = "旧业绩"
		s.Layout.ServiceTitle = "旧服务"
		s.Layout.LeadEntryTitle = "旧留资"
		s.Layout.ShowLeadEntry = true
		s.Layout.LeadPromiseDays = 0
		s.Layout.StyleID = mptemplate.DefaultID
		s.Layout.BrandColorID = nil
		kept := make([]industrypack.SnapshotCategory, 0, len(s.Categories)-1)
		for _, c := range s.Categories {
			if c.Name == "私人住宅" {
				continue
			}
			kept = append(kept, c)
		}
		s.Categories = kept
	})
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid).Updates(map[string]any{
		"industry_pack_version":  "0.9.0",
		"industry_pack_snapshot": mustSnapshotJSON(t, oldSnap),
	}).Error)
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id = ?", cid).Updates(map[string]any{
		"style_id": "warm", "brand_color_id": "brand-royal",
		"intro_title": "旧简介", "achievement_title": "客户自订业绩",
		"service_title": "旧服务", "lead_entry_title": "旧留资",
		"show_lead_entry": false, "lead_promise_days": 0, "config_version": 7,
	}).Error)
	require.NoError(t, db.Unscoped().Where("company_id = ? AND name IN ?", cid, []string{"私人住宅", "仓储物流"}).
		Delete(&model.AchievementCategory{}).Error)
	require.NoError(t, db.Model(&model.AchievementCategory{}).
		Where("company_id = ? AND name = ?", cid, "公共交通").
		Update("name", "客户交通").Error)
	return cid, pack
}

func appliedFieldsOf(t *testing.T, d map[string]interface{}, key string) []string {
	t.Helper()
	out := []string{}
	for _, a := range d[key].([]interface{}) {
		out = append(out, a.(map[string]interface{})["field"].(string))
	}
	return out
}

// TestUpgradeIndustryPackAdoptsChosenConflicts：冲突项逐项选择——把四个冲突项全选
// 「采用新版本」，类型覆盖字符串、*string（采用包的行业品牌色）、bool，且只有冲突项
// 被采用时 config_version 也必须递增；审计记 adoptFields。
func TestUpgradeIndustryPackAdoptsChosenConflicts(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cid, pack := seedOutdatedPackTenant(t, db, plat, "采纳冲突企业")
	path := "/api/admin/companies/" + strconv.FormatInt(cid, 10) + "/industry-pack/upgrade"
	_, body := plat.doWithCookie("POST", path, map[string]interface{}{
		"adoptFields": []string{"styleId", "brandColorId", "achievementTitle", "showLeadEntry"},
	})
	require.EqualValues(t, 0, body["code"], "升级应成功：%v", body["msg"])
	d, ok := body["data"].(map[string]interface{})
	require.True(t, ok)
	require.ElementsMatch(t, []string{
		"introTitle", "serviceTitle", "leadEntryTitle", "leadPromiseDays",
		"styleId", "brandColorId", "achievementTitle", "showLeadEntry",
	}, appliedFieldsOf(t, d, "applied"), "未改项 + 选中的冲突项都应在 applied 里")
	require.Empty(t, d["kept"], "选中的冲突项不再留在 kept")

	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", cid).Error)
	require.Equal(t, pack.Appearance.StyleID, hl.StyleID, "选中的风格应采用新包默认")
	require.NotNil(t, hl.BrandColorID, "选中的行业品牌色应落库")
	require.Equal(t, *pack.Appearance.BrandColorID, *hl.BrandColorID, "选中的品牌色应采用新包默认")
	require.Equal(t, "工程业绩", hl.AchievementTitle, "选中的业绩标题应采用新默认")
	require.True(t, hl.ShowLeadEntry, "选中的留资入口应采用新默认")
	require.Equal(t, "企业简介", hl.IntroTitle)
	require.EqualValues(t, 8, hl.ConfigVersion, "冲突项被采用也算版式变更，config_version 必须 +1")

	var logs []model.AuditLog
	require.NoError(t, db.Where("action = ? AND target_type = ? AND target_id = ?",
		audit.ActionCompanyPackUpgrade, "company", strconv.FormatInt(cid, 10)).Find(&logs).Error)
	require.Len(t, logs, 1)
	require.Contains(t, logs[0].Detail, `"keptCount":0`)
	require.Contains(t, logs[0].Detail, `"appliedCount":8`)
	for _, f := range []string{"styleId", "brandColorId", "achievementTitle", "showLeadEntry"} {
		require.Contains(t, logs[0].Detail, f, "审计要记下采用了哪些冲突项")
	}
}

// TestUpgradeIndustryPackAdoptsPartialConflicts：只选部分冲突项采用新版本，其余保留。
func TestUpgradeIndustryPackAdoptsPartialConflicts(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cid, _ := seedOutdatedPackTenant(t, db, plat, "部分采纳企业")
	path := "/api/admin/companies/" + strconv.FormatInt(cid, 10) + "/industry-pack/upgrade"
	_, body := plat.doWithCookie("POST", path, map[string]interface{}{
		"adoptFields": []string{"achievementTitle"},
	})
	require.EqualValues(t, 0, body["code"], "升级应成功：%v", body["msg"])
	d, ok := body["data"].(map[string]interface{})
	require.True(t, ok)
	require.ElementsMatch(t, []string{
		"introTitle", "serviceTitle", "leadEntryTitle", "leadPromiseDays", "achievementTitle",
	}, appliedFieldsOf(t, d, "applied"))
	require.ElementsMatch(t, []string{"styleId", "brandColorId", "showLeadEntry"}, appliedFieldsOf(t, d, "kept"))

	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", cid).Error)
	require.Equal(t, "工程业绩", hl.AchievementTitle, "选中的项应采用新默认")
	require.Equal(t, "warm", hl.StyleID, "没选的冲突项保持客户值")
	require.NotNil(t, hl.BrandColorID)
	require.Equal(t, "brand-royal", *hl.BrandColorID, "没选的冲突项保持客户值")
	require.False(t, hl.ShowLeadEntry, "没选的冲突项保持客户值")
	require.EqualValues(t, 8, hl.ConfigVersion)
}

// TestUpgradeIndustryPackRejectsBadAdoptFields：adoptFields 只认本次冲突项里的字段；
// 未知字段 / 不在冲突项里的字段 / 空字段名整单拒绝，不落任何改动、不记审计，
// 拒绝后合法请求仍可正常升级（不留下半截计划）。
func TestUpgradeIndustryPackRejectsBadAdoptFields(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cid, _ := seedOutdatedPackTenant(t, db, plat, "非法选择企业")
	path := "/api/admin/companies/" + strconv.FormatInt(cid, 10) + "/industry-pack/upgrade"
	cases := []struct {
		name    string
		fields  []string
		wantMsg string
	}{
		{"未知字段", []string{"noSuchField"}, "不在本次升级的冲突项中"},
		{"非冲突字段", []string{"introTitle"}, "不在本次升级的冲突项中"},
		{"混入非法字段整单拒绝", []string{"achievementTitle", "introTitle"}, "不在本次升级的冲突项中"},
		{"空字段名", []string{" "}, "空字段名"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, body := plat.doWithCookie("POST", path, map[string]interface{}{"adoptFields": tc.fields})
			require.EqualValues(t, 1, body["code"])
			require.Contains(t, body["msg"], tc.wantMsg)

			var comp model.Company
			require.NoError(t, db.First(&comp, "id = ?", cid).Error)
			require.Equal(t, "0.9.0", comp.IndustryPackVersion, "拒绝后不改版本")
			var hl model.HomeLayout
			require.NoError(t, db.First(&hl, "company_id = ?", cid).Error)
			require.Equal(t, "客户自订业绩", hl.AchievementTitle, "拒绝后不改版式")
			require.EqualValues(t, 7, hl.ConfigVersion, "拒绝后不改 config_version")
			var logCount int64
			require.NoError(t, db.Model(&model.AuditLog{}).
				Where("action = ? AND target_type = ? AND target_id = ?",
					audit.ActionCompanyPackUpgrade, "company", strconv.FormatInt(cid, 10)).Count(&logCount).Error)
			require.EqualValues(t, 0, logCount, "拒绝不能记升级审计")
		})
	}

	// 非法请求后仍能正常升级（未被半截采用的状态污染）
	_, body := plat.doWithCookie("POST", path, map[string]interface{}{
		"adoptFields": []string{"showLeadEntry"},
	})
	require.EqualValues(t, 0, body["code"], "合法请求应成功：%v", body["msg"])
	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", cid).Error)
	require.True(t, hl.ShowLeadEntry, "选中的留资入口采用新默认")
	require.Equal(t, "客户自订业绩", hl.AchievementTitle, "未选的业绩标题仍保留客户值")
}

// TestPreviewIndustryPackUpgradeKeepsPlanInSyncWithApply 升级预览：
//   - 只读：调用后版本、快照、版式、分类、审计全都未变；
//   - 与升级同源：预览给出的「将更新 / 冲突保留 / 新增分类 / 保留分类」
//     必须与随后真正升级接口返回的完全一致——预览看到的清单就是实际执行的清单。
func TestPreviewIndustryPackUpgradeKeepsPlanInSyncWithApply(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "升级预览企业", "industryPackCode": packCode,
	}))

	oldSnap := oldPackSnapshot(t, pack, "0.9.0", func(s *industrypack.Snapshot) {
		s.Layout.IntroTitle = "旧简介"
		s.Layout.AchievementTitle = "旧业绩"
		s.Layout.ServiceTitle = "旧服务"
		s.Layout.LeadEntryTitle = "旧留资"
		s.Layout.ShowLeadEntry = true
		s.Layout.LeadPromiseDays = 0
		s.Layout.StyleID = mptemplate.DefaultID
		s.Layout.BrandColorID = nil
		kept := make([]industrypack.SnapshotCategory, 0, len(s.Categories)-1)
		for _, c := range s.Categories {
			if c.Name == "私人住宅" {
				continue
			}
			kept = append(kept, c)
		}
		s.Categories = kept
	})
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid).Updates(map[string]any{
		"industry_pack_version":  "0.9.0",
		"industry_pack_snapshot": mustSnapshotJSON(t, oldSnap),
	}).Error)
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id = ?", cid).Updates(map[string]any{
		"style_id": "warm", "brand_color_id": "brand-royal",
		"intro_title": "旧简介", "achievement_title": "客户自订业绩",
		"service_title": "旧服务", "lead_entry_title": "旧留资",
		"show_lead_entry": false, "lead_promise_days": 0, "config_version": 7,
	}).Error)
	require.NoError(t, db.Unscoped().Where("company_id = ? AND name IN ?", cid, []string{"私人住宅", "仓储物流"}).
		Delete(&model.AchievementCategory{}).Error)
	require.NoError(t, db.Model(&model.AchievementCategory{}).
		Where("company_id = ? AND name = ?", cid, "公共交通").
		Update("name", "客户交通").Error)
	require.NoError(t, db.Create(&model.AchievementCategory{
		CompanyID: cid, Name: "客户自定义分类", Sort: 99, Enabled: true,
	}).Error)

	base := "/api/admin/companies/" + strconv.FormatInt(cid, 10) + "/industry-pack"
	_, body := plat.doWithCookie("POST", base+"/preview", nil)
	require.EqualValues(t, 0, body["code"], "预览应成功：%v", body["msg"])
	pd, ok := body["data"].(map[string]interface{})
	require.True(t, ok)
	require.Equal(t, "0.9.0", pd["fromVersion"])
	require.Equal(t, pack.Version, pd["toVersion"])

	var previewApplied, previewKept []string
	for _, a := range pd["applied"].([]interface{}) {
		previewApplied = append(previewApplied, a.(map[string]interface{})["field"].(string))
	}
	for _, k := range pd["kept"].([]interface{}) {
		previewKept = append(previewKept, k.(map[string]interface{})["field"].(string))
	}
	require.ElementsMatch(t, []string{"introTitle", "serviceTitle", "leadEntryTitle", "leadPromiseDays"}, previewApplied)
	require.ElementsMatch(t, []string{"styleId", "brandColorId", "achievementTitle", "showLeadEntry"}, previewKept)
	require.Equal(t, []interface{}{"私人住宅"}, pd["addedCategories"])
	require.ElementsMatch(t, []interface{}{"公共交通", "仓储物流"}, pd["keptCategories"])

	// 预览必须只读：版本、快照、版式、分类、审计都没有任何变化
	var compBefore model.Company
	require.NoError(t, db.First(&compBefore, "id = ?", cid).Error)
	require.Equal(t, "0.9.0", compBefore.IndustryPackVersion)
	require.Equal(t, mustSnapshotJSON(t, oldSnap), derefString(compBefore.IndustryPackSnapshot))
	var hlBefore model.HomeLayout
	require.NoError(t, db.First(&hlBefore, "company_id = ?", cid).Error)
	require.Equal(t, "旧简介", hlBefore.IntroTitle)
	require.EqualValues(t, 7, hlBefore.ConfigVersion)
	var previewPrivate int64
	require.NoError(t, db.Model(&model.AchievementCategory{}).
		Where("company_id = ? AND name = ?", cid, "私人住宅").Count(&previewPrivate).Error)
	require.EqualValues(t, 0, previewPrivate, "预览不能补分类")
	var logsBefore int64
	require.NoError(t, db.Model(&model.AuditLog{}).
		Where("action = ? AND target_type = ? AND target_id = ?",
			audit.ActionCompanyPackUpgrade, "company", strconv.FormatInt(cid, 10)).Count(&logsBefore).Error)
	require.EqualValues(t, 0, logsBefore, "预览不能记升级审计")

	// 确认升级：返回的清单必须与预览完全一致
	_, body = plat.doWithCookie("POST", base+"/upgrade", nil)
	require.EqualValues(t, 0, body["code"], "升级应成功：%v", body["msg"])
	ud, ok := body["data"].(map[string]interface{})
	require.True(t, ok)
	require.Equal(t, pd["applied"], ud["applied"], "预览的「将更新」必须与升级实际一致")
	require.Equal(t, pd["kept"], ud["kept"], "预览的冲突项必须与升级实际保留一致")
	require.Equal(t, pd["addedCategories"], ud["addedCategories"])
	require.Equal(t, pd["keptCategories"], ud["keptCategories"])
}

// TestUpgradeIndustryPackKeepsCustomerChangesAndAddsNewDefaults：最小闭环主路径。
func TestUpgradeIndustryPackKeepsCustomerChangesAndAddsNewDefaults(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	require.GreaterOrEqual(t, len(pack.Categories), 8)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "升级主路径企业", "industryPackCode": packCode,
	}))

	// 构造「0.9.0 旧租户」：旧基线缺最后一个分类（私人住宅 = 1.0.0 新增），
	// 旧标题与现网默认不同，便于观察「未改项被升级、客户改项被保留」。
	oldSnap := oldPackSnapshot(t, pack, "0.9.0", func(s *industrypack.Snapshot) {
		s.Layout.IntroTitle = "旧简介"
		s.Layout.AchievementTitle = "旧业绩"
		s.Layout.ServiceTitle = "旧服务"
		s.Layout.LeadEntryTitle = "旧留资"
		s.Layout.ShowLeadEntry = true
		s.Layout.LeadPromiseDays = 0
		s.Layout.StyleID = mptemplate.DefaultID
		s.Layout.BrandColorID = nil
		kept := make([]industrypack.SnapshotCategory, 0, len(s.Categories)-1)
		for _, c := range s.Categories {
			if c.Name == "私人住宅" {
				continue
			}
			kept = append(kept, c)
		}
		s.Categories = kept
	})
	oldRaw, err := industrypack.EncodeSnapshot(oldSnap)
	require.NoError(t, err)
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid).Updates(map[string]any{
		"industry_pack_version":  "0.9.0",
		"industry_pack_snapshot": oldRaw,
	}).Error)

	// 现网版式：
	//   - 简介/服务/留资标题仍是旧基线（未改）→ 升级应采用新默认；
	//   - 业绩标题被客户改过 → 保留；
	//   - 外观风格与品牌色被客户改过 → 保留（目标默认与现网不同也不覆盖）；
	//   - 留资入口被客户关掉（基线是开）→ 保留；
	//   - 承诺天数仍是旧基线 0 → 升级为 3；
	//   - config_version 记录升级前值，验证升级会 +1。
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id = ?", cid).Updates(map[string]any{
		"style_id":          "warm",
		"brand_color_id":    "brand-royal",
		"intro_title":       "旧简介",
		"achievement_title": "客户自订业绩",
		"service_title":     "旧服务",
		"lead_entry_title":  "旧留资",
		"show_lead_entry":   false,
		"lead_promise_days": 0,
		"config_version":    7,
	}).Error)

	// 分类操作：
	//   - 私人住宅：旧版本没有，现网也没有 → 1.0.0 新增应补上；
	//   - 仓储物流：旧基线有，客户删了 → 不复活；
	//   - 公共交通：旧基线有，客户改名成「客户交通」→ 不补回、不改回；
	//   - 客户自建分类 → 原样保留。
	require.NoError(t, db.Unscoped().Where("company_id = ? AND name IN ?", cid, []string{"私人住宅", "仓储物流"}).
		Delete(&model.AchievementCategory{}).Error)
	require.NoError(t, db.Model(&model.AchievementCategory{}).
		Where("company_id = ? AND name = ?", cid, "公共交通").
		Update("name", "客户交通").Error)
	require.NoError(t, db.Create(&model.AchievementCategory{
		CompanyID: cid, Name: "客户自定义分类", Sort: 99, Enabled: true,
	}).Error)

	path := "/api/admin/companies/" + strconv.FormatInt(cid, 10) + "/industry-pack/upgrade"
	_, body := plat.doWithCookie("POST", path, nil)
	require.EqualValues(t, 0, body["code"], "升级应成功：%v", body["msg"])
	d, ok := body["data"].(map[string]interface{})
	require.True(t, ok)
	require.Equal(t, "0.9.0", d["fromVersion"])
	require.Equal(t, pack.Version, d["toVersion"])
	require.NotEmpty(t, d["appliedAt"])

	appliedFields := []string{}
	for _, a := range d["applied"].([]interface{}) {
		appliedFields = append(appliedFields, a.(map[string]interface{})["field"].(string))
	}
	require.ElementsMatch(t, []string{"introTitle", "serviceTitle", "leadEntryTitle", "leadPromiseDays"}, appliedFields,
		"未改过的四项应被升级")

	keptFields := []string{}
	for _, k := range d["kept"].([]interface{}) {
		keptFields = append(keptFields, k.(map[string]interface{})["field"].(string))
	}
	require.ElementsMatch(t, []string{"styleId", "brandColorId", "achievementTitle", "showLeadEntry"}, keptFields,
		"客户改过的四项必须保留")

	require.Equal(t, []interface{}{"私人住宅"}, d["addedCategories"])
	require.ElementsMatch(t, []interface{}{"公共交通", "仓储物流"}, d["keptCategories"])

	// 版式落库：新默认只写未改项，客户改项一个都没被冲掉，config_version +1
	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", cid).Error)
	require.Equal(t, "warm", hl.StyleID, "客户改过的风格必须保留")
	require.NotNil(t, hl.BrandColorID)
	require.Equal(t, "brand-royal", *hl.BrandColorID, "客户改过的品牌色必须保留")
	require.Equal(t, "企业简介", hl.IntroTitle, "未改过的简介标题应采用新默认")
	require.Equal(t, "客户自订业绩", hl.AchievementTitle, "客户改过的业绩标题必须保留")
	require.Equal(t, "业务范围", hl.ServiceTitle)
	require.Equal(t, "获取工程报价", hl.LeadEntryTitle)
	require.False(t, hl.ShowLeadEntry, "客户关掉的留资入口必须保留")
	require.Equal(t, 3, hl.LeadPromiseDays, "未改过的承诺天数应采用新默认")
	require.EqualValues(t, 8, hl.ConfigVersion, "版式变更必须递增展示配置版本，端上才会刷新")

	// 分类落库
	var cats []model.AchievementCategory
	require.NoError(t, db.Where("company_id = ?", cid).Order("sort asc, id asc").Find(&cats).Error)
	names := make([]string, 0, len(cats))
	for _, c := range cats {
		names = append(names, c.Name)
	}
	require.ElementsMatch(t, []string{
		"居住住宅", "政务办公", "医院、学校", "商业、酒店", "客户交通", "生产制造", "客户自定义分类", "私人住宅",
	}, names, "只补新版本新增分类，客户删改与自建分类原样保留")

	// 记账与基线：版本更新、应用时间刷新、快照 = 新版本有效默认值
	var comp model.Company
	require.NoError(t, db.First(&comp, "id = ?", cid).Error)
	require.Equal(t, pack.Version, comp.IndustryPackVersion)
	require.NotNil(t, comp.IndustryPackAppliedAt)
	require.NotNil(t, comp.IndustryPackSnapshot)
	newSnap, err := industrypack.DecodeSnapshot(*comp.IndustryPackSnapshot)
	require.NoError(t, err)
	require.Equal(t, industrypack.BuildSnapshot(pack), *newSnap, "升级后基线快照应更新为新版本有效默认值")

	// 审计：独立动作，Detail 含版本与计数
	var logs []model.AuditLog
	require.NoError(t, db.Where("action = ? AND target_type = ? AND target_id = ?",
		audit.ActionCompanyPackUpgrade, "company", strconv.FormatInt(cid, 10)).Find(&logs).Error)
	require.Len(t, logs, 1, "升级必须记审计（company.pack_upgrade）")
	require.Contains(t, logs[0].Detail, "0.9.0")
	require.Contains(t, logs[0].Detail, pack.Version)
	require.Contains(t, logs[0].Detail, "私人住宅")

	// 升级后不再是 outdated
	_, body = plat.doWithCookie("GET", "/api/admin/companies/"+strconv.FormatInt(cid, 10)+"/industry-pack", nil)
	d, _ = body["data"].(map[string]interface{})
	require.Equal(t, false, d["outdated"])

	// 重复升级 → 参数错误，不产生第二条审计、不改快照
	_, body = plat.doWithCookie("POST", path, nil)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "已是当前版本")
	var logCount int64
	require.NoError(t, db.Model(&model.AuditLog{}).
		Where("action = ? AND target_type = ? AND target_id = ?",
			audit.ActionCompanyPackUpgrade, "company", strconv.FormatInt(cid, 10)).Count(&logCount).Error)
	require.EqualValues(t, 1, logCount)
}

// TestUpgradeIndustryPackRejects：所有不该升级的状态都拒绝且不改数据。
func TestUpgradeIndustryPackRejects(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)

	unbound := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "未绑定拒绝"}))
	current := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "最新版拒绝", "industryPackCode": packCode,
	}))
	missingSnap := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "缺快照拒绝", "industryPackCode": packCode,
	}))
	badSnap := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "坏快照拒绝", "industryPackCode": packCode,
	}))
	versionMismatch := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "快照版本不一致", "industryPackCode": packCode,
	}))

	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", missingSnap).Updates(map[string]any{
		"industry_pack_version": "0.9.0", "industry_pack_snapshot": nil,
	}).Error)
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", badSnap).Updates(map[string]any{
		"industry_pack_version": "0.9.0", "industry_pack_snapshot": "{not-json",
	}).Error)
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", versionMismatch).Updates(map[string]any{
		"industry_pack_version":  "0.9.0",
		"industry_pack_snapshot": mustSnapshotJSON(t, industrypack.BuildSnapshot(pack)),
	}).Error)

	cases := []struct {
		name    string
		id      int64
		wantMsg string
	}{
		{"企业不存在", 999999, "企业不存在"},
		{"未绑定行业包", unbound, "未绑定行业包"},
		{"已是当前版本", current, "已是当前版本"},
		{"缺少基线快照", missingSnap, "基线快照"},
		{"快照损坏", badSnap, "损坏"},
		{"快照版本与记账不一致", versionMismatch, "不一致"},
	}
	for _, tc := range cases {
		// 预览与升级必须同一套拒绝口径：预览能过的状态升级也能过，反之亦然。
		for _, endpoint := range []string{"preview", "upgrade"} {
			t.Run(tc.name+"/"+endpoint, func(t *testing.T) {
				path := "/api/admin/companies/" + strconv.FormatInt(tc.id, 10) + "/industry-pack/" + endpoint
				_, body := plat.doWithCookie("POST", path, nil)
				require.EqualValues(t, 1, body["code"])
				require.Contains(t, body["msg"], tc.wantMsg)

				// 拒绝后企业版本不变（不能半升级）
				if tc.id != 999999 {
					var comp model.Company
					require.NoError(t, db.First(&comp, "id = ?", tc.id).Error)
					if tc.name == "已是当前版本" {
						require.Equal(t, pack.Version, comp.IndustryPackVersion)
					} else {
						require.NotEqual(t, pack.Version, comp.IndustryPackVersion, "拒绝后不该改版本")
					}
				}
			})
		}
	}
}

// TestUpgradeIndustryPackRejectsTenantAdmin：升级是平台超管动作，企业管理员 403。
func TestUpgradeIndustryPackRejectsTenantAdmin(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)
	openCompany(t, plat, map[string]interface{}{
		"name": "升级权限企业", "industryPackCode": packCode,
		"adminUsername": "packboss", "adminPassword": "pwd123456",
	})
	var comp model.Company
	require.NoError(t, db.Where("name = ?", "升级权限企业").First(&comp).Error)

	tenant := newTestClient(r, t)
	_, body := tenant.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "packboss", "password": "pwd123456",
	}, "")
	require.EqualValues(t, 0, body["code"])

	base := "/api/admin/companies/" + strconv.FormatInt(comp.ID, 10) + "/industry-pack"
	for _, endpoint := range []string{"preview", "upgrade"} {
		path := base + "/" + endpoint
		_, body = tenant.doWithCookie("POST", path, nil)
		require.EqualValues(t, 403, body["code"], "%s 也必须是平台超管专属", endpoint)
	}
}

// TestUpgradeIndustryPackRollsBackOnFailure：事务中途失败整体回滚。
//
// 用 SQLite 触发器在「更新 company 记账列」这一步强制失败：此时首页版式与
// 新增分类已在事务里写过，回滚后必须全部消失、版本与快照保持旧值——证明
// 不是只回滚了记账而把新配置留在现网。
func TestUpgradeIndustryPackRollsBackOnFailure(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "回滚企业", "industryPackCode": packCode,
	}))

	// 旧基线：简介标题旧值，且缺「私人住宅」分类（升级会同时改版式 + 插分类）
	oldSnap := oldPackSnapshot(t, pack, "0.9.0", func(s *industrypack.Snapshot) {
		s.Layout.IntroTitle = "旧简介"
		kept := make([]industrypack.SnapshotCategory, 0, len(s.Categories)-1)
		for _, c := range s.Categories {
			if c.Name == "私人住宅" {
				continue
			}
			kept = append(kept, c)
		}
		s.Categories = kept
	})
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid).Updates(map[string]any{
		"industry_pack_version":  "0.9.0",
		"industry_pack_snapshot": mustSnapshotJSON(t, oldSnap),
	}).Error)
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id = ?", cid).
		Updates(map[string]any{"intro_title": "旧简介", "config_version": 3}).Error)
	require.NoError(t, db.Unscoped().Where("company_id = ? AND name = ?", cid, "私人住宅").
		Delete(&model.AchievementCategory{}).Error)

	require.NoError(t, db.Exec(
		`CREATE TRIGGER fail_company_upgrade BEFORE UPDATE ON company BEGIN SELECT RAISE(ABORT, 'injected'); END`,
	).Error)
	path := "/api/admin/companies/" + strconv.FormatInt(cid, 10) + "/industry-pack/upgrade"
	_, body := plat.doWithCookie("POST", path, nil)
	require.NoError(t, db.Exec("DROP TRIGGER fail_company_upgrade").Error)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "已回滚")

	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", cid).Error)
	require.Equal(t, "旧简介", hl.IntroTitle, "版式更新必须随事务回滚")
	require.EqualValues(t, 3, hl.ConfigVersion, "config_version 也不该被递增")
	var catCount int64
	require.NoError(t, db.Model(&model.AchievementCategory{}).Where("company_id = ?", cid).Count(&catCount).Error)
	require.EqualValues(t, len(pack.Categories)-1, catCount, "新增分类必须随事务回滚")
	var comp model.Company
	require.NoError(t, db.First(&comp, "id = ?", cid).Error)
	require.Equal(t, "0.9.0", comp.IndustryPackVersion, "失败后版本保持旧值")
	require.Equal(t, mustSnapshotJSON(t, oldSnap), derefString(comp.IndustryPackSnapshot), "失败后基线快照保持旧值")
}

// TestPackSnapshotDefaultsMatchNewCompanyLayout：快照的缺省口径必须与建企业版式一致，
// 否则「包没给的字段」在升级时会被当成客户改过或该改却比不出来。
func TestPackSnapshotDefaultsMatchNewCompanyLayout(t *testing.T) {
	hl := defaultHomeLayout(1)
	snap := industrypack.BuildSnapshot(&industrypack.Pack{
		Appearance: industrypack.Appearance{StyleID: mptemplate.DefaultID},
	})
	require.Equal(t, hl.StyleID, snap.Layout.StyleID)
	require.Equal(t, hl.LayoutVariants, snap.Layout.LayoutVariants, "建企业缺省无变体覆盖，快照也必须是空串")
	require.Equal(t, hl.BrandColorID == nil, snap.Layout.BrandColorID == nil)
	require.NotNil(t, snap.Layout.BgGradientStrength)
	require.Equal(t, industrypack.DefaultBgGradientStrength, *snap.Layout.BgGradientStrength,
		"建企业缺省浓度是 100，快照不能记成 0")
	require.Equal(t, hl.IntroTitle, snap.Layout.IntroTitle)
	require.Equal(t, hl.AchievementTitle, snap.Layout.AchievementTitle)
	require.Equal(t, hl.ServiceTitle, snap.Layout.ServiceTitle)
	require.Equal(t, hl.LeadEntryTitle, snap.Layout.LeadEntryTitle)
	require.Equal(t, hl.ShowLeadEntry, snap.Layout.ShowLeadEntry)
	require.Equal(t, hl.LeadPromiseDays, snap.Layout.LeadPromiseDays)
}

// 主色浓度是包新接管的字段：老快照没有它时按端上缺省 100 判「没改过」；
// 客户自己调过的值不能被升级静默覆盖，但可通过 adoptFields 采用新包默认。
func TestPackUpgradeBgGradientStrength(t *testing.T) {
	oldValue, newValue := 90, 80
	base := industrypack.BuildSnapshot(&industrypack.Pack{
		Code: "gradient-test", Version: "1.0.0",
		Appearance: industrypack.Appearance{StyleID: mptemplate.DefaultID, BgGradientStrength: &oldValue},
	})
	target := base
	target.Version = "2.0.0"
	target.Layout.BgGradientStrength = &newValue

	// 未改过：采用新包默认。
	hl := defaultHomeLayout(1)
	hl.BgGradientStrength = oldValue
	plan := buildPackPlan(hl, nil, base, target, nil)
	require.Equal(t, 80, plan.layoutUpdates["bg_gradient_strength"])
	require.Contains(t, changeFields(plan.applied), "bgGradientStrength")
	require.Empty(t, plan.kept)

	// 客户改过：保留现网值，并登记 adoptFields 入口。
	hl.BgGradientStrength = 70
	plan = buildPackPlan(hl, nil, base, target, nil)
	require.NotContains(t, plan.layoutUpdates, "bg_gradient_strength")
	require.Contains(t, changeFields(plan.kept), "bgGradientStrength")
	require.Equal(t, 80, plan.adoptTargets["bgGradientStrength"].value)

	// 老快照缺字段：当前仍是缺省 100 才可直接套用；不是 100 则同样按客户改过保留。
	legacy := base
	legacy.Layout.BgGradientStrength = nil
	hl.BgGradientStrength = 100
	plan = buildPackPlan(hl, nil, legacy, target, nil)
	require.Equal(t, 80, plan.layoutUpdates["bg_gradient_strength"])
	hl.BgGradientStrength = 75
	plan = buildPackPlan(hl, nil, legacy, target, nil)
	require.NotContains(t, plan.layoutUpdates, "bg_gradient_strength")
	require.Contains(t, changeFields(plan.kept), "bgGradientStrength")
}

func changeFields(changes []packUpgradeChange) []string {
	out := make([]string, 0, len(changes))
	for _, c := range changes {
		out = append(out, c.Field)
	}
	return out
}

func mustSnapshotJSON(t *testing.T, s industrypack.Snapshot) string {
	t.Helper()
	raw, err := industrypack.EncodeSnapshot(s)
	require.NoError(t, err)
	return raw
}

func derefString(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}
