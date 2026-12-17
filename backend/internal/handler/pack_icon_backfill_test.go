package handler

// 存量默认封面回填守的是「只补空图」：客户换过的图、客户自建分类、同名多行里
// 任意一行已有图，全部原样保留；未绑定 / 包不在当前版本的企业不被悄悄改动。

import (
	"testing"

	"weichuan/internal/audit"
	"weichuan/internal/industrypack"
	"weichuan/internal/model"
	"weichuan/internal/storage"
	"weichuan/internal/storage/testsupport"

	"github.com/stretchr/testify/require"
)

func TestPackIconBackfillPlanAndApply(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)

	const custom = "https://cdn.customer.example/backfill-house.png"
	// A：客户给「居住住宅」换过图，「政务办公」为空，还有一个自建空图分类。
	a := backfillNewCompany(t, db, "工程老客户", packCode, "0.9.0")
	require.NoError(t, db.Create(&model.AchievementCategory{
		CompanyID: a.ID, Name: "居住住宅", Sort: 1, Icon: custom,
	}).Error)
	require.NoError(t, db.Create(&model.AchievementCategory{
		CompanyID: a.ID, Name: "政务办公", Sort: 2, Icon: "",
	}).Error)
	require.NoError(t, db.Create(&model.AchievementCategory{
		CompanyID: a.ID, Name: "客户自建", Sort: 99, Icon: "",
	}).Error)

	// B：同名分类一行空、一行有图 → 整名跳过，不动任何一行。
	b := backfillNewCompany(t, db, "同名混合企业", packCode, "1.0.0")
	require.NoError(t, db.Create(&model.AchievementCategory{
		CompanyID: b.ID, Name: "政务办公", Sort: 1, Icon: "",
	}).Error)
	require.NoError(t, db.Create(&model.AchievementCategory{
		CompanyID: b.ID, Name: "政务办公", Sort: 2, Icon: custom,
	}).Error)

	// C / D / E：未绑定、包已不在当前版本、已无空图。
	backfillNewCompany(t, db, "未绑定企业", "", "")
	backfillNewCompany(t, db, "包缺失企业", "gone-pack", "1.0.0")
	e := backfillNewCompany(t, db, "已齐企业", packCode, "1.0.0")
	require.NoError(t, db.Create(&model.AchievementCategory{
		CompanyID: e.ID, Name: "居住住宅", Sort: 1, Icon: custom,
	}).Error)

	plan, err := PlanPackIconBackfill(db, 0)
	require.NoError(t, err)
	// 含 setupSQLiteEngineWithDB 种的 1 号未绑定平台租户。
	require.Equal(t, 6, plan.Scanned)
	require.Equal(t, 1, plan.ToFill)
	require.Equal(t, 2, plan.UpToDate)
	require.Equal(t, 3, plan.Skipped)
	byID := map[int64]PackIconBackfillItem{}
	for _, it := range plan.Items {
		byID[it.CompanyID] = it
	}
	require.Equal(t, []string{"政务办公"}, byID[a.ID].EmptyCategories)
	require.Equal(t, "0.9.0", byID[a.ID].AppliedVersion)
	require.Equal(t, pack.Version, byID[a.ID].CurrentVersion)

	up := &storage.LocalUploader{
		Dir: t.TempDir(), BaseURL: "http://127.0.0.1:8080/uploads",
		MaxBytes: 10 * 1024 * 1024, AllowExt: storage.DefaultAllowExt,
	}
	res := testsupport.NewStaticResolver(up, "local")
	result, err := ApplyPackIconBackfill(db, 0, res, nil)
	require.NoError(t, err)
	require.Equal(t, 1, result.Applied)
	require.Equal(t, []string{"政务办公"}, result.Filled[a.ID])

	var cats []model.AchievementCategory
	require.NoError(t, db.Where("company_id = ?", a.ID).Order("sort asc, id asc").Find(&cats).Error)
	require.Len(t, cats, 3)
	require.Equal(t, custom, cats[0].Icon, "客户换过的图不能被回填覆盖")
	require.Equal(t, expectedPackIconURL(t, packCategoryIconAsset(t, pack, "政务办公")), cats[1].Icon,
		"空图应补上当前包声明的默认封面")
	require.Empty(t, cats[2].Icon, "客户自建分类不能被包改动")

	var bCats []model.AchievementCategory
	require.NoError(t, db.Where("company_id = ?", b.ID).Order("id asc").Find(&bCats).Error)
	require.Len(t, bCats, 2)
	require.Empty(t, bCats[0].Icon, "同名多行里有图时整名不动")
	require.Equal(t, custom, bCats[1].Icon)

	var logs []model.AuditLog
	require.NoError(t, db.Where("action = ?", audit.ActionCompanyPackIconBackfill).Find(&logs).Error)
	require.Len(t, logs, 1, "只有真正补到图的家庭才记系统审计")
	require.Equal(t, audit.ActorSystem, logs[0].ActorType)
	require.Contains(t, logs[0].Detail, "政务办公")

	// 幂等：再盘点全齐，再执行不写任何东西。
	plan2, err := PlanPackIconBackfill(db, 0)
	require.NoError(t, err)
	require.Zero(t, plan2.ToFill)
	result2, err := ApplyPackIconBackfill(db, 0, res, nil)
	require.NoError(t, err)
	require.Zero(t, result2.Applied)
}

func TestPackIconBackfillFailsLoud(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	_, err := PlanPackIconBackfill(db, 987654)
	require.Error(t, err)
	require.Contains(t, err.Error(), "指定企业 987654 不存在")

	_, err = ApplyPackIconBackfill(db, 0, nil, nil)
	require.Error(t, err)
	require.Contains(t, err.Error(), "平台存储未初始化")
}

func TestPackIconBackfillCompanyFilter(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	const custom = "https://cdn.customer.example/filter-house.png"
	a := backfillNewCompany(t, db, "试点企业", packCode, "1.0.0")
	other := backfillNewCompany(t, db, "别的企业", packCode, "1.0.0")
	for _, cid := range []int64{a.ID, other.ID} {
		require.NoError(t, db.Create(&model.AchievementCategory{
			CompanyID: cid, Name: "政务办公", Sort: 1, Icon: "",
		}).Error)
		require.NoError(t, db.Create(&model.AchievementCategory{
			CompanyID: cid, Name: "居住住宅", Sort: 2, Icon: custom,
		}).Error)
	}

	plan, err := PlanPackIconBackfill(db, a.ID)
	require.NoError(t, err)
	require.Equal(t, 1, plan.Scanned)
	require.Equal(t, 1, plan.ToFill)
	require.Equal(t, a.ID, plan.Items[0].CompanyID)

	up := &storage.LocalUploader{
		Dir: t.TempDir(), BaseURL: "http://127.0.0.1:8080/uploads",
		MaxBytes: 10 * 1024 * 1024, AllowExt: storage.DefaultAllowExt,
	}
	res := testsupport.NewStaticResolver(up, "local")
	result, err := ApplyPackIconBackfill(db, a.ID, res, nil)
	require.NoError(t, err)
	require.Equal(t, 1, result.Applied)

	var otherCat model.AchievementCategory
	require.NoError(t, db.Where("company_id = ? AND name = ?", other.ID, "政务办公").
		Limit(1).Find(&otherCat).Error)
	require.Empty(t, otherCat.Icon, "未指定的企业不能被写入")
}

func TestPackIconBackfillStorageFailureChangesNothing(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	c := backfillNewCompany(t, db, "复制失败企业", packCode, "1.0.0")
	require.NoError(t, db.Create(&model.AchievementCategory{
		CompanyID: c.ID, Name: "政务办公", Sort: 1, Icon: "",
	}).Error)

	res := testsupport.NewStaticResolver(failingIconUploader{}, "local")
	_, err := ApplyPackIconBackfill(db, c.ID, res, nil)
	require.Error(t, err)
	require.Contains(t, err.Error(), "injected icon storage failure")

	var cat model.AchievementCategory
	require.NoError(t, db.Where("company_id = ? AND name = ?", c.ID, "政务办公").
		Limit(1).Find(&cat).Error)
	require.Empty(t, cat.Icon, "复制失败不能留下半张封面")
	var logs int64
	require.NoError(t, db.Model(&model.AuditLog{}).
		Where("action = ?", audit.ActionCompanyPackIconBackfill).Count(&logs).Error)
	require.Zero(t, logs, "失败不应记成功审计")
}
