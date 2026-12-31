package handler

// 行业包首次绑定与换包接口用例。
//
// 守住的边界：
//   - 首次绑定：以建企业缺省为基线，客户改过的字段保留、其余采用包默认；
//     分类按名称补缺不重复，已有分类（含客户自建）不动；写快照与记账列，记审计 company.pack_bind；
//   - 换包：以旧包基线判断客户是否改过，不删旧分类/案例只补新包新增分类；
//     默认停用仍启用且同名的旧包独有分类（只改 enabled 不删，改名/自建/目标包同名分类不动），
//     传 disableOldPackCategories=false 可不停用；首次绑定 / 升级恒返回 disabledCategories=[]；
//     拒绝条件与升级一致（缺快照 / 损坏 / 版本不一致等都不改数据）；
//   - 两条路径失败都整体回滚（版式 / 分类 / 记账 / 快照 / 审计全恢复）；
//   - 仅平台超管可调，企业管理员 403。

import (
	"strconv"
	"testing"

	"weichuan/internal/audit"
	"weichuan/internal/industrypack"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

const dealerPackCode = "manufacturing-dealer"

func bindPath(id int64) string {
	return "/api/admin/companies/" + strconv.FormatInt(id, 10) + "/industry-pack/bind"
}

func switchPath(id int64) string {
	return "/api/admin/companies/" + strconv.FormatInt(id, 10) + "/industry-pack/switch"
}

// outcomeFields 提取回显 applied / kept 的 field 列表。
func outcomeFields(t *testing.T, d map[string]interface{}, key string) []string {
	t.Helper()
	list, ok := d[key].([]interface{})
	require.True(t, ok, "回显 %s 应是数组", key)
	out := make([]string, 0, len(list))
	for _, raw := range list {
		out = append(out, raw.(map[string]interface{})["field"].(string))
	}
	return out
}

// TestBindIndustryPackKeepsCustomerEditsAndAddsMissingCategories：首次绑定主路径。
func TestBindIndustryPackKeepsCustomerEditsAndAddsMissingCategories(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "首次绑包企业", "seedCategories": false,
	}))
	// 未绑企业也可有客户自己的配置：客户改过风格与简介标题；已有「居住住宅」（同名不重复）
	// 与「客户自建」分类。其余字段保持建企业缺省。
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id = ?", cid).Updates(map[string]any{
		"style_id": "warm", "intro_title": "客户简介", "config_version": 4,
	}).Error)
	require.NoError(t, db.Create(&model.AchievementCategory{CompanyID: cid, Name: "居住住宅", Sort: 1, Enabled: true}).Error)
	require.NoError(t, db.Create(&model.AchievementCategory{CompanyID: cid, Name: "客户自建", Sort: 99, Enabled: true}).Error)

	_, body := plat.doWithCookie("POST", bindPath(cid), map[string]interface{}{"industryPackCode": packCode})
	require.EqualValues(t, 0, body["code"], "首次绑定应成功：%v", body["msg"])
	d, ok := body["data"].(map[string]interface{})
	require.True(t, ok)
	require.Equal(t, "", d["fromVersion"])
	require.Equal(t, pack.Version, d["toVersion"])
	require.NotEmpty(t, d["appliedAt"])
	// 包现在带模块变体：客户没改过版式，首装也应采用包的 layoutVariants。
	require.ElementsMatch(t, []string{"achievementTitle", "serviceTitle", "leadEntryTitle", "leadPromiseDays", "layoutVariants", "brandColorId",
		"posterTemplate", "posterFont", "posterCustomText", "posterCopywriting"},
		outcomeFields(t, d, "applied"), "未改过的缺省字段应采用包默认（含变体、品牌配色与企业海报默认值与朋友圈文案）")
	require.ElementsMatch(t, []string{"styleId", "introTitle"},
		outcomeFields(t, d, "kept"), "客户改过的风格与简介标题必须保留")

	// 分类：居住住宅已存在不重复；客户自建原样保留；包内其余 7 个名称补齐
	addedRaw, ok := d["addedCategories"].([]interface{})
	require.True(t, ok)
	require.Len(t, addedRaw, len(pack.Categories)-1)
	for _, raw := range addedRaw {
		require.NotEqual(t, "居住住宅", raw)
	}
	keptCats, ok := d["keptCategories"].([]interface{})
	require.True(t, ok)
	require.Empty(t, keptCats)
	disabledCats, ok := d["disabledCategories"].([]interface{})
	require.True(t, ok, "首次绑定也必须回显 disabledCategories 数组")
	require.Empty(t, disabledCats, "首次绑定没有旧包分类可停用")

	// 版式落库
	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", cid).Error)
	require.Equal(t, "warm", hl.StyleID, "客户改过的风格必须保留")
	require.Equal(t, "客户简介", hl.IntroTitle, "客户改过的简介标题必须保留")
	require.Equal(t, "工程业绩", hl.AchievementTitle, "缺省标题应采用包默认")
	require.Equal(t, "业务范围", hl.ServiceTitle)
	require.Equal(t, "获取工程报价", hl.LeadEntryTitle)
	require.True(t, hl.ShowLeadEntry)
	require.Equal(t, 3, hl.LeadPromiseDays)
	require.EqualValues(t, 5, hl.ConfigVersion, "版式变更必须递增展示配置版本")

	// 分类落库：2 条已有 + 7 条新增 = 9 条；居住住宅只一条；客户自建保留
	var cats []model.AchievementCategory
	require.NoError(t, db.Where("company_id = ?", cid).Order("sort asc, id asc").Find(&cats).Error)
	names := make([]string, 0, len(cats))
	for _, c := range cats {
		names = append(names, c.Name)
	}
	require.Len(t, names, 9)
	require.ElementsMatch(t, []string{
		"居住住宅", "客户自建", "政务办公", "医院、学校", "商业、酒店",
		"公共交通", "生产制造", "仓储物流", "私人住宅",
	}, names)

	// 记账列 + 基线快照
	var comp model.Company
	require.NoError(t, db.First(&comp, "id = ?", cid).Error)
	require.Equal(t, packCode, comp.IndustryPackCode)
	require.Equal(t, pack.Version, comp.IndustryPackVersion)
	require.NotNil(t, comp.IndustryPackAppliedAt)
	require.NotNil(t, comp.IndustryPackSnapshot)
	snap, err := industrypack.DecodeSnapshot(*comp.IndustryPackSnapshot)
	require.NoError(t, err)
	require.Equal(t, industrypack.BuildSnapshot(pack), *snap, "绑定后基线快照应等于包的有效默认值")

	// 审计：独立动作，Detail 含包 code 与新增分类
	var logs []model.AuditLog
	require.NoError(t, db.Where("action = ? AND target_type = ? AND target_id = ?",
		audit.ActionCompanyPackBind, "company", strconv.FormatInt(cid, 10)).Find(&logs).Error)
	require.Len(t, logs, 1, "首次绑定必须记审计 company.pack_bind")
	require.Contains(t, logs[0].Detail, packCode)
	require.Contains(t, logs[0].Detail, "私人住宅")

	// 列表状态：已绑定、当前版本、不过时
	_, body = plat.doWithCookie("GET", "/api/admin/companies", nil)
	row := findCompanyInList(t, body, cid)
	require.Equal(t, packCode, row["industryPackCode"])
	require.Equal(t, pack.Version, row["industryPackVersion"])
	require.Equal(t, false, row["industryPackOutdated"])

	// 已绑定后再绑定 → 拒绝，不产生第二条审计
	_, body = plat.doWithCookie("POST", bindPath(cid), map[string]interface{}{"industryPackCode": packCode})
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "已绑定行业包")
	var logCount int64
	require.NoError(t, db.Model(&model.AuditLog{}).Where("action = ? AND target_id = ?",
		audit.ActionCompanyPackBind, strconv.FormatInt(cid, 10)).Count(&logCount).Error)
	require.EqualValues(t, 1, logCount)
}

// TestBindIndustryPackRejects：不该绑定的状态一律拒绝且不改数据。
func TestBindIndustryPackRejects(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	bound := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "已绑定企业", "industryPackCode": packCode,
	}))
	unbound := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "未绑定企业"}))
	noLayout := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "缺版式企业"}))
	require.NoError(t, db.Unscoped().Where("company_id = ?", noLayout).Delete(&model.HomeLayout{}).Error)

	cases := []struct {
		name    string
		path    string
		body    interface{}
		wantMsg string
	}{
		{"企业不存在", bindPath(999999), map[string]interface{}{"industryPackCode": packCode}, "企业不存在"},
		{"已绑定企业", bindPath(bound), map[string]interface{}{"industryPackCode": packCode}, "已绑定行业包"},
		{"缺少码", bindPath(unbound), map[string]interface{}{}, "请选择行业包"},
		{"未知包", bindPath(unbound), map[string]interface{}{"industryPackCode": "no-such-pack"}, "不存在"},
		{"缺少首页版式", bindPath(noLayout), map[string]interface{}{"industryPackCode": packCode}, "首页版式"},
		{"请求体为空", bindPath(unbound), nil, "参数错误"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, body := plat.doWithCookie("POST", tc.path, tc.body)
			require.EqualValues(t, 1, body["code"])
			require.Contains(t, body["msg"], tc.wantMsg)
			var comp model.Company
			require.NoError(t, db.First(&comp, "id = ?", unbound).Error)
			require.Equal(t, "", comp.IndustryPackCode, "拒绝后不得写入绑定")
			require.Nil(t, comp.IndustryPackSnapshot, "拒绝后不得写基线快照")
		})
	}
}

// TestBindIndustryPackRejectsTenantAdmin：企业管理员不能绑定行业包。
func TestBindIndustryPackRejectsTenantAdmin(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)
	openCompany(t, plat, map[string]interface{}{
		"name": "绑包权限企业", "adminUsername": "bindboss", "adminPassword": "pwd123456",
	})
	var comp model.Company
	require.NoError(t, db.Where("name = ?", "绑包权限企业").First(&comp).Error)

	tenant := newTestClient(r, t)
	_, body := tenant.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "bindboss", "password": "pwd123456",
	}, "")
	require.EqualValues(t, 0, body["code"])

	_, body = tenant.doWithCookie("POST", bindPath(comp.ID), map[string]interface{}{"industryPackCode": packCode})
	require.EqualValues(t, 403, body["code"])
}

// TestBindIndustryPackRollsBackOnFailure：事务中途失败整体回滚。
func TestBindIndustryPackRollsBackOnFailure(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "绑包回滚企业", "seedCategories": false,
	}))
	require.NoError(t, db.Create(&model.AchievementCategory{CompanyID: cid, Name: "客户自建", Sort: 1, Enabled: true}).Error)
	var before model.HomeLayout
	require.NoError(t, db.First(&before, "company_id = ?", cid).Error)

	require.NoError(t, db.Exec(
		`CREATE TRIGGER fail_company_bind BEFORE UPDATE ON company BEGIN SELECT RAISE(ABORT, 'injected'); END`,
	).Error)
	_, body := plat.doWithCookie("POST", bindPath(cid), map[string]interface{}{"industryPackCode": packCode})
	require.NoError(t, db.Exec("DROP TRIGGER fail_company_bind").Error)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "已回滚")

	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", cid).Error)
	require.Equal(t, "", hl.AchievementTitle, "包默认标题必须随事务回滚")
	require.EqualValues(t, 0, hl.LeadPromiseDays)
	require.Equal(t, before.ConfigVersion, hl.ConfigVersion, "config_version 不得因失败请求递增")

	var cats []model.AchievementCategory
	require.NoError(t, db.Where("company_id = ?", cid).Find(&cats).Error)
	require.Len(t, cats, 1, "新增分类必须随事务回滚")
	require.Equal(t, "客户自建", cats[0].Name)

	var comp model.Company
	require.NoError(t, db.First(&comp, "id = ?", cid).Error)
	require.Equal(t, "", comp.IndustryPackCode, "失败后企业仍未绑定")
	require.Nil(t, comp.IndustryPackSnapshot)
	var logCount int64
	require.NoError(t, db.Model(&model.AuditLog{}).Where("action = ? AND target_id = ?",
		audit.ActionCompanyPackBind, strconv.FormatInt(cid, 10)).Count(&logCount).Error)
	require.EqualValues(t, 0, logCount, "回滚不得留下绑定审计")
}

// TestSwitchIndustryPackKeepsCustomerEdits：换包主路径（工程机电 → 制造业经销商）。
func TestSwitchIndustryPackKeepsCustomerEdits(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	oldPack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	newPack, err := industrypack.Get(dealerPackCode)
	require.NoError(t, err)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "换包主路径企业", "industryPackCode": packCode,
	}))
	// 旧包记成 0.9.0（快照版本同步），换包后应识别为 1.0.0
	oldSnap := oldPackSnapshot(t, oldPack, "0.9.0", nil)
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid).Updates(map[string]any{
		"industry_pack_version":  "0.9.0",
		"industry_pack_snapshot": mustSnapshotJSON(t, oldSnap),
	}).Error)

	// 现网改动：简介标题客户改过；留资入口客户关掉；其余还是旧包默认。
	// 分类：删「私人住宅」、把「仓储物流」改名成「客户物流」，另加客户自建。
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id = ?", cid).Updates(map[string]any{
		"intro_title": "客户简介", "show_lead_entry": false, "config_version": 6,
	}).Error)
	require.NoError(t, db.Unscoped().Where("company_id = ? AND name = ?", cid, "私人住宅").
		Delete(&model.AchievementCategory{}).Error)
	require.NoError(t, db.Model(&model.AchievementCategory{}).
		Where("company_id = ? AND name = ?", cid, "仓储物流").Update("name", "客户物流").Error)
	require.NoError(t, db.Create(&model.AchievementCategory{
		CompanyID: cid, Name: "客户自建", Sort: 99, Enabled: true,
	}).Error)

	// 换包前列表标出旧包过时
	_, body := plat.doWithCookie("GET", "/api/admin/companies", nil)
	require.Equal(t, true, findCompanyInList(t, body, cid)["industryPackOutdated"])

	_, body = plat.doWithCookie("POST", switchPath(cid), map[string]interface{}{"industryPackCode": dealerPackCode})
	require.EqualValues(t, 0, body["code"], "换包应成功：%v", body["msg"])
	d, ok := body["data"].(map[string]interface{})
	require.True(t, ok)
	require.Equal(t, "0.9.0", d["fromVersion"])
	require.Equal(t, newPack.Version, d["toVersion"])
	require.NotEmpty(t, d["appliedAt"])
	// 旧包快照含变体、新包变体不同：客户没改过版式，换包应采用新包的 layoutVariants。
	require.ElementsMatch(t, []string{"achievementTitle", "serviceTitle", "leadEntryTitle", "leadPromiseDays", "layoutVariants", "styleId", "brandColorId", "bgGradientStrength",
		"posterTemplate", "posterCustomText", "posterCopywriting"},
		outcomeFields(t, d, "applied"), "客户没改过的旧包默认项应采用新包默认（含变体、行业外观与海报版式/标语/文案）")
	require.ElementsMatch(t, []string{"introTitle", "showLeadEntry"},
		outcomeFields(t, d, "kept"), "客户改过的简介与留资开关必须保留")

	// 新包 4 个分类都不在旧基线/现网 → 全部新增；旧基线里有而现网没了的（私人住宅 / 仓储物流）不复活
	require.ElementsMatch(t, []string{"经销商", "工程项目", "售后网点", "设备维保"}, d["addedCategories"])
	require.ElementsMatch(t, []interface{}{"私人住宅", "仓储物流"}, d["keptCategories"])
	// 仍启用且仍是旧包名的分类：旧包独有 6 项（删除的私人住宅、改名的仓储物流、自建不匹配）被停用
	require.ElementsMatch(t, []string{
		"居住住宅", "政务办公", "医院、学校", "商业、酒店", "公共交通", "生产制造",
	}, d["disabledCategories"], "默认停用旧包独有且仍同名的分类")

	// 版式落库
	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", cid).Error)
	require.Equal(t, "客户简介", hl.IntroTitle, "客户改过的简介标题必须保留")
	require.Equal(t, "交付案例", hl.AchievementTitle, "未改过的业绩标题应采用新包默认")
	require.Equal(t, "产品与代理", hl.ServiceTitle)
	require.Equal(t, "获取经销报价", hl.LeadEntryTitle)
	require.False(t, hl.ShowLeadEntry, "客户关掉的留资入口必须保留")
	require.Equal(t, 2, hl.LeadPromiseDays, "未改过的承诺天数应采用新包默认")
	require.EqualValues(t, 7, hl.ConfigVersion)

	// 分类落库：旧包未被删的 6 条 + 改名 1 条 + 自建 1 条 + 新包 4 条 = 12 条
	var cats []model.AchievementCategory
	require.NoError(t, db.Where("company_id = ?", cid).Order("sort asc, id asc").Find(&cats).Error)
	names := make([]string, 0, len(cats))
	disabled := make([]string, 0, len(cats))
	enabled := make([]string, 0, len(cats))
	for _, c := range cats {
		names = append(names, c.Name)
		if c.Enabled {
			enabled = append(enabled, c.Name)
		} else {
			disabled = append(disabled, c.Name)
		}
	}
	require.Len(t, names, 12)
	require.ElementsMatch(t, []string{
		"居住住宅", "政务办公", "医院、学校", "商业、酒店", "公共交通", "生产制造", "客户物流", "客户自建",
		"经销商", "工程项目", "售后网点", "设备维保",
	}, names, "换包不删除已有分类，只补新包新增分类")
	require.ElementsMatch(t, []string{
		"居住住宅", "政务办公", "医院、学校", "商业、酒店", "公共交通", "生产制造",
	}, disabled, "旧包独有且仍同名的分类应被停用（不删除）")
	require.ElementsMatch(t, []string{
		"客户物流", "客户自建", "经销商", "工程项目", "售后网点", "设备维保",
	}, enabled, "改名分类、自建分类与新包分类保持启用")

	// 记账与快照
	var comp model.Company
	require.NoError(t, db.First(&comp, "id = ?", cid).Error)
	require.Equal(t, dealerPackCode, comp.IndustryPackCode)
	require.Equal(t, newPack.Version, comp.IndustryPackVersion)
	require.NotNil(t, comp.IndustryPackAppliedAt)
	require.NotNil(t, comp.IndustryPackSnapshot)
	snap, err := industrypack.DecodeSnapshot(*comp.IndustryPackSnapshot)
	require.NoError(t, err)
	require.Equal(t, industrypack.BuildSnapshot(newPack), *snap, "换包后基线快照应等于新包有效默认值")

	// 审计：独立动作，含新旧包 code
	var logs []model.AuditLog
	require.NoError(t, db.Where("action = ? AND target_type = ? AND target_id = ?",
		audit.ActionCompanyPackSwitch, "company", strconv.FormatInt(cid, 10)).Find(&logs).Error)
	require.Len(t, logs, 1, "换包必须记审计 company.pack_switch")
	require.Contains(t, logs[0].Detail, packCode)
	require.Contains(t, logs[0].Detail, dealerPackCode)
	require.Contains(t, logs[0].Detail, "disabledCategories")
	require.Contains(t, logs[0].Detail, "居住住宅")

	// 列表：新包、最新、不过时
	_, body = plat.doWithCookie("GET", "/api/admin/companies", nil)
	row := findCompanyInList(t, body, cid)
	require.Equal(t, dealerPackCode, row["industryPackCode"])
	require.Equal(t, newPack.Version, row["industryPackVersion"])
	require.Equal(t, false, row["industryPackOutdated"])
}

// TestSwitchIndustryPackCanKeepOldCategoriesEnabled：显式传 disableOldPackCategories=false 时不停用旧包分类。
func TestSwitchIndustryPackCanKeepOldCategoriesEnabled(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	oldPack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "换包不停用分类企业", "industryPackCode": packCode,
	}))

	_, body := plat.doWithCookie("POST", switchPath(cid), map[string]interface{}{
		"industryPackCode":         dealerPackCode,
		"disableOldPackCategories": false,
	})
	require.EqualValues(t, 0, body["code"], "换包应成功：%v", body["msg"])
	d := body["data"].(map[string]interface{})
	require.Empty(t, d["disabledCategories"], "显式关闭后不得停用旧分类")
	require.ElementsMatch(t, []string{"经销商", "工程项目", "售后网点", "设备维保"}, d["addedCategories"])

	var cats []model.AchievementCategory
	require.NoError(t, db.Where("company_id = ?", cid).Find(&cats).Error)
	require.Len(t, cats, len(oldPack.Categories)+4)
	for _, c := range cats {
		require.True(t, c.Enabled, "关闭停用旧分类后 %q 应保持启用", c.Name)
	}
	var logCount int64
	require.NoError(t, db.Model(&model.AuditLog{}).Where("action = ? AND target_id = ?",
		audit.ActionCompanyPackSwitch, strconv.FormatInt(cid, 10)).Count(&logCount).Error)
	require.EqualValues(t, 1, logCount)
}

// TestSwitchIndustryPackRejects：不该换包的状态全部拒绝且不改数据。
func TestSwitchIndustryPackRejects(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)

	unbound := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "换包未绑定"}))
	bound := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "换包同包", "industryPackCode": packCode,
	}))
	missingSnap := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "换包缺快照", "industryPackCode": packCode,
	}))
	badSnap := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "换包坏快照", "industryPackCode": packCode,
	}))
	versionMismatch := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "换包版本不一致", "industryPackCode": packCode,
	}))
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", missingSnap).
		Updates(map[string]any{"industry_pack_version": "0.9.0", "industry_pack_snapshot": nil}).Error)
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", badSnap).
		Updates(map[string]any{"industry_pack_version": "0.9.0", "industry_pack_snapshot": "{broken"}).Error)
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", versionMismatch).
		Updates(map[string]any{
			"industry_pack_version":  "0.9.0",
			"industry_pack_snapshot": mustSnapshotJSON(t, industrypack.BuildSnapshot(pack)),
		}).Error)

	cases := []struct {
		name    string
		id      int64
		body    interface{}
		wantMsg string
	}{
		{"企业不存在", 999999, map[string]interface{}{"industryPackCode": dealerPackCode}, "企业不存在"},
		{"未绑定", unbound, map[string]interface{}{"industryPackCode": dealerPackCode}, "未绑定行业包"},
		{"目标与当前相同", bound, map[string]interface{}{"industryPackCode": packCode}, "目标行业包与当前相同"},
		{"缺少目标码", bound, map[string]interface{}{}, "请选择要更换到的行业包"},
		{"未知目标包", bound, map[string]interface{}{"industryPackCode": "no-such-pack"}, "不存在"},
		{"缺快照", missingSnap, map[string]interface{}{"industryPackCode": dealerPackCode}, "基线快照"},
		{"坏快照", badSnap, map[string]interface{}{"industryPackCode": dealerPackCode}, "损坏"},
		{"快照版本不一致", versionMismatch, map[string]interface{}{"industryPackCode": dealerPackCode}, "不一致"},
		{"请求体为空", bound, nil, "参数错误"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, body := plat.doWithCookie("POST", switchPath(tc.id), tc.body)
			require.EqualValues(t, 1, body["code"])
			require.Contains(t, body["msg"], tc.wantMsg)
			if tc.id != 999999 {
				var comp model.Company
				require.NoError(t, db.First(&comp, "id = ?", tc.id).Error)
				require.NotEqual(t, dealerPackCode, comp.IndustryPackCode, "拒绝后不得换包")
			}
		})
	}
}

// TestSwitchIndustryPackRejectsTenantAdmin：企业管理员不能换包。
func TestSwitchIndustryPackRejectsTenantAdmin(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)
	openCompany(t, plat, map[string]interface{}{
		"name": "换包权限企业", "industryPackCode": packCode,
		"adminUsername": "switchboss", "adminPassword": "pwd123456",
	})
	var comp model.Company
	require.NoError(t, db.Where("name = ?", "换包权限企业").First(&comp).Error)

	tenant := newTestClient(r, t)
	_, body := tenant.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "switchboss", "password": "pwd123456",
	}, "")
	require.EqualValues(t, 0, body["code"])

	_, body = tenant.doWithCookie("POST", switchPath(comp.ID), map[string]interface{}{"industryPackCode": dealerPackCode})
	require.EqualValues(t, 403, body["code"])
}

// TestSwitchIndustryPackRollsBackOnFailure：换包事务中途失败整体回滚。
func TestSwitchIndustryPackRollsBackOnFailure(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	oldPack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "换包回滚企业", "industryPackCode": packCode,
	}))
	oldRaw := mustSnapshotJSON(t, industrypack.BuildSnapshot(oldPack))

	require.NoError(t, db.Exec(
		`CREATE TRIGGER fail_company_switch BEFORE UPDATE ON company BEGIN SELECT RAISE(ABORT, 'injected'); END`,
	).Error)
	_, body := plat.doWithCookie("POST", switchPath(cid), map[string]interface{}{"industryPackCode": dealerPackCode})
	require.NoError(t, db.Exec("DROP TRIGGER fail_company_switch").Error)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "已回滚")

	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", cid).Error)
	require.Equal(t, "工程业绩", hl.AchievementTitle, "新包默认标题必须随事务回滚")
	require.EqualValues(t, 3, hl.LeadPromiseDays)
	var catCount int64
	require.NoError(t, db.Model(&model.AchievementCategory{}).Where("company_id = ?", cid).Count(&catCount).Error)
	require.EqualValues(t, len(oldPack.Categories), catCount, "新包新增分类必须随事务回滚")
	var stillEnabled int64
	require.NoError(t, db.Model(&model.AchievementCategory{}).
		Where("company_id = ? AND enabled = ?", cid, true).Count(&stillEnabled).Error)
	require.EqualValues(t, len(oldPack.Categories), stillEnabled, "停用旧包分类必须随事务回滚")
	var comp model.Company
	require.NoError(t, db.First(&comp, "id = ?", cid).Error)
	require.Equal(t, packCode, comp.IndustryPackCode, "失败后仍是旧包")
	require.Equal(t, oldRaw, derefString(comp.IndustryPackSnapshot), "失败后基线快照保持旧值")
	var logCount int64
	require.NoError(t, db.Model(&model.AuditLog{}).Where("action = ? AND target_id = ?",
		audit.ActionCompanyPackSwitch, strconv.FormatInt(cid, 10)).Count(&logCount).Error)
	require.EqualValues(t, 0, logCount, "回滚不得留下换包审计")
}

// seedSwitchWithConflicts 造一家工程包企业：旧包记 0.9.0、客户改过业绩标题与留资开关，
// 用于验证换包冲突项逐项采纳。返回企业 id。
func seedSwitchWithConflicts(t *testing.T, db *gorm.DB, plat *testClient, name string) int64 {
	t.Helper()
	oldPack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": name, "industryPackCode": packCode,
	}))
	oldSnap := oldPackSnapshot(t, oldPack, "0.9.0", nil)
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid).Updates(map[string]any{
		"industry_pack_version":  "0.9.0",
		"industry_pack_snapshot": mustSnapshotJSON(t, oldSnap),
	}).Error)
	require.NoError(t, db.Model(&model.HomeLayout{}).Where("company_id = ?", cid).Updates(map[string]any{
		"achievement_title": "客户业绩", "intro_title": "客户简介",
		"show_lead_entry": false, "config_version": 6,
	}).Error)
	return cid
}

func switchPreviewPath(id int64) string {
	return "/api/admin/companies/" + strconv.FormatInt(id, 10) + "/industry-pack/switch-preview"
}

// TestSwitchPackAdoptsChosenConflicts：换包冲突项可逐项选「采用新包默认」。
// 客户改过 achievementTitle / introTitle / showLeadEntry；只采用 achievementTitle，
// 其余保留。审计记 adoptFields，config_version +1。
func TestSwitchPackAdoptsChosenConflicts(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)
	cid := seedSwitchWithConflicts(t, db, plat, "换包采纳企业")

	_, body := plat.doWithCookie("POST", switchPath(cid), map[string]interface{}{
		"industryPackCode":         dealerPackCode,
		"adoptFields":              []string{"achievementTitle"},
		"disableOldPackCategories": false,
	})
	require.EqualValues(t, 0, body["code"], "换包应成功：%v", body["msg"])
	d := body["data"].(map[string]interface{})
	require.Contains(t, outcomeFields(t, d, "applied"), "achievementTitle", "被选中的冲突项从 kept 移到 applied")
	require.ElementsMatch(t, []string{"introTitle", "showLeadEntry"}, outcomeFields(t, d, "kept"),
		"未选中的冲突项仍保留客户值")

	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", cid).Error)
	require.Equal(t, "交付案例", hl.AchievementTitle, "被采纳项应落新包默认值")
	require.Equal(t, "客户简介", hl.IntroTitle, "未采纳项保留客户值")
	require.False(t, hl.ShowLeadEntry, "未采纳的留资开关保留客户关闭状态")
	require.EqualValues(t, 7, hl.ConfigVersion)

	var logs []model.AuditLog
	require.NoError(t, db.Where("action = ? AND target_id = ?",
		audit.ActionCompanyPackSwitch, strconv.FormatInt(cid, 10)).Find(&logs).Error)
	require.Len(t, logs, 1)
	require.Contains(t, logs[0].Detail, "adoptFields")
	require.Contains(t, logs[0].Detail, "achievementTitle")
}

// TestSwitchPackRejectsBadAdoptFields：非法 adoptFields（未改过的字段 / 未知字段）整单拒绝，
// 不改任何数据、不记审计；拒绝后合法请求仍可成功。
func TestSwitchPackRejectsBadAdoptFields(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)
	cid := seedSwitchWithConflicts(t, db, plat, "换包非法采纳企业")

	for _, bad := range [][]string{
		{"serviceTitle"},          // 客户没改过，不在冲突项里
		{"notAField"},             // 未知字段
		{"achievementTitle", "x"}, // 混一个非法
		{""},                      // 空字段名
	} {
		_, body := plat.doWithCookie("POST", switchPath(cid), map[string]interface{}{
			"industryPackCode": dealerPackCode, "adoptFields": bad,
		})
		require.EqualValues(t, 1, body["code"], "adoptFields=%v 应整单拒绝", bad)
	}
	// 拒绝后仍是旧包、配置未动、无审计
	var comp model.Company
	require.NoError(t, db.First(&comp, "id = ?", cid).Error)
	require.Equal(t, packCode, comp.IndustryPackCode)
	var logs int64
	require.NoError(t, db.Model(&model.AuditLog{}).Where("action = ? AND target_id = ?",
		audit.ActionCompanyPackSwitch, strconv.FormatInt(cid, 10)).Count(&logs).Error)
	require.Zero(t, logs)

	// 之后合法请求仍成功
	_, body := plat.doWithCookie("POST", switchPath(cid), map[string]interface{}{
		"industryPackCode": dealerPackCode, "adoptFields": []string{"achievementTitle"},
	})
	require.EqualValues(t, 0, body["code"])
}

// TestSwitchPackPreviewReadOnlyAndInSync：换包预览是只读的，且与换包接口共用计划——
// 预览的 kept/applied 名单必须与实际换包一致；预览不改任何表、不记审计。
func TestSwitchPackPreviewReadOnlyAndInSync(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)
	cid := seedSwitchWithConflicts(t, db, plat, "换包预览企业")

	// 预览前记录状态
	var beforeCompany model.Company
	require.NoError(t, db.First(&beforeCompany, "id = ?", cid).Error)
	var beforeHL model.HomeLayout
	require.NoError(t, db.Where("company_id = ?", cid).First(&beforeHL).Error)

	_, body := plat.doWithCookie("POST", switchPreviewPath(cid), map[string]interface{}{
		"industryPackCode": dealerPackCode,
	})
	require.EqualValues(t, 0, body["code"], "预览应成功：%v", body["msg"])
	prev := body["data"].(map[string]interface{})
	dealerPack, err := industrypack.Get(dealerPackCode)
	require.NoError(t, err)
	require.Equal(t, "0.9.0", prev["fromVersion"])
	require.Equal(t, dealerPack.Version, prev["toVersion"])
	prevKept := outcomeFields(t, prev, "kept")
	prevApplied := outcomeFields(t, prev, "applied")
	require.ElementsMatch(t, []string{"achievementTitle", "introTitle", "showLeadEntry"}, prevKept)

	// 预览是纯读：企业包、配置、审计都没变
	var afterCompany model.Company
	require.NoError(t, db.First(&afterCompany, "id = ?", cid).Error)
	require.Equal(t, beforeCompany.IndustryPackCode, afterCompany.IndustryPackCode)
	require.Equal(t, beforeCompany.IndustryPackVersion, afterCompany.IndustryPackVersion)
	require.Equal(t, beforeCompany.IndustryPackSnapshot, afterCompany.IndustryPackSnapshot)
	var afterHL model.HomeLayout
	require.NoError(t, db.Where("company_id = ?", cid).First(&afterHL).Error)
	require.Equal(t, beforeHL.AchievementTitle, afterHL.AchievementTitle)
	require.Equal(t, beforeHL.ConfigVersion, afterHL.ConfigVersion)
	var logs int64
	require.NoError(t, db.Model(&model.AuditLog{}).Where("action = ? AND target_id = ?",
		audit.ActionCompanyPackSwitch, strconv.FormatInt(cid, 10)).Count(&logs).Error)
	require.Zero(t, logs, "预览是只读的，不该记换包审计")

	// 实际换包（不采纳）后 applied/kept 与预览同源
	_, body = plat.doWithCookie("POST", switchPath(cid), map[string]interface{}{
		"industryPackCode": dealerPackCode,
	})
	require.EqualValues(t, 0, body["code"])
	d := body["data"].(map[string]interface{})
	require.ElementsMatch(t, prevKept, outcomeFields(t, d, "kept"))
	require.ElementsMatch(t, prevApplied, outcomeFields(t, d, "applied"))
}
