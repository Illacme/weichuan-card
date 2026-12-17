package handler

import (
	"testing"

	"weichuan/internal/audit"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 存量字段回填守的是三条静默失败：把别人的字段改了、把客户填的值冲了、
// 把包已不在当前版本的企业当成「没字段」偷偷加一组。这三件事都不会报错，
// 只有客户打开名片页才看得出不对。

func backfillNewCompany(t *testing.T, db *gorm.DB, name, code, version string) model.Company {
	t.Helper()
	c := model.Company{Name: name, IndustryPackCode: code, IndustryPackVersion: version}
	require.NoError(t, db.Create(&c).Error)
	return c
}

func backfillFieldDef(t *testing.T, db *gorm.DB, cid int64, key, label string) model.CompanyFieldDef {
	t.Helper()
	opts := "[]"
	d := model.CompanyFieldDef{
		CompanyID: cid, FieldKey: key, Label: label,
		FieldType: "single_select", Scope: "company", Options: &opts,
	}
	require.NoError(t, db.Create(&d).Error)
	return d
}

func TestPackFieldBackfillPlanAndApply(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)

	// A：新包字段全缺，且企业当时用的是旧版本——回填按当前包补，不改版本记账。
	a := backfillNewCompany(t, db, "工程机电老客户", "engineering-electrical", "0.9.0")
	// B：同 key 的客户自建字段必须原样保留，值也不能被动。
	b := backfillNewCompany(t, db, "制造业经销商老客户", "manufacturing-dealer", "1.0.0")
	regionDef := backfillFieldDef(t, db, b.ID, "region", "我的区域")
	dealerDef := backfillFieldDef(t, db, b.ID, "dealerLevel", "我的等级")
	require.NoError(t, db.Create(&model.CompanyFieldValue{
		CompanyID: b.ID, FieldID: regionDef.ID, Value: "华东",
	}).Error)
	require.NoError(t, db.Create(&model.CompanyFieldValue{
		CompanyID: b.ID, FieldID: dealerDef.ID, Value: "一级",
	}).Error)

	// C：未绑定；D：包不在当前版本；E：字段已经齐。
	backfillNewCompany(t, db, "未绑定企业", "", "")
	backfillNewCompany(t, db, "包已下线企业", "gone-pack", "1.0.0")
	e := backfillNewCompany(t, db, "已补齐企业", "retail-store", "1.0.0")
	backfillFieldDef(t, db, e.ID, "region", "所在区域")
	backfillFieldDef(t, db, e.ID, "storeType", "门店类型")

	plan, err := PlanPackFieldBackfill(db, 0)
	require.NoError(t, err)
	// setupSQLiteEngineWithDB 会种 1 号平台租户（未绑定包），它也计入盘点并跳过。
	require.Equal(t, 6, plan.Scanned)
	require.Equal(t, 2, plan.ToFill)
	require.Equal(t, 1, plan.UpToDate)
	require.Equal(t, 3, plan.Skipped)

	byID := map[int64]PackFieldBackfillItem{}
	for _, it := range plan.Items {
		byID[it.CompanyID] = it
	}
	require.Equal(t, []string{"region", "projectType"}, byID[a.ID].MissingFields)
	require.Equal(t, "0.9.0", byID[a.ID].AppliedVersion)
	require.Equal(t, "1.2.0", byID[a.ID].CurrentVersion)
	require.Equal(t, []string{"serviceRegion", "maintenanceDue"}, byID[b.ID].MissingFields)
	require.Empty(t, byID[e.ID].Skipped)
	require.Empty(t, byID[e.ID].MissingFields)

	res, err := ApplyPackFieldBackfill(db, 0)
	require.NoError(t, err)
	require.Equal(t, 2, res.Applied)
	require.Equal(t, []string{"region", "projectType"}, res.Added[a.ID])
	require.ElementsMatch(t, []string{"serviceRegion", "maintenanceDue"}, res.Added[b.ID])

	// A：只新增两条定义，label 来自当前包。
	var aDefs []model.CompanyFieldDef
	require.NoError(t, db.Where("company_id = ?", a.ID).Order("id asc").Find(&aDefs).Error)
	require.Len(t, aDefs, 2)
	require.Equal(t, "region", aDefs[0].FieldKey)
	require.Equal(t, "所在区域", aDefs[0].Label)
	require.Equal(t, "projectType", aDefs[1].FieldKey)
	require.Equal(t, "工程类型", aDefs[1].Label)

	// B：客户已建的定义没被包覆盖，值一行不少、一字未改。
	var bDefs []model.CompanyFieldDef
	require.NoError(t, db.Where("company_id = ?", b.ID).Find(&bDefs).Error)
	require.Len(t, bDefs, 4)
	byKey := map[string]model.CompanyFieldDef{}
	for _, d := range bDefs {
		byKey[d.FieldKey] = d
	}
	require.Equal(t, "我的区域", byKey["region"].Label)
	require.Equal(t, "我的等级", byKey["dealerLevel"].Label)
	require.Equal(t, "服务区域", byKey["serviceRegion"].Label)
	require.Equal(t, "维保到期日", byKey["maintenanceDue"].Label)
	var values []model.CompanyFieldValue
	require.NoError(t, db.Where("company_id = ?", b.ID).Find(&values).Error)
	require.Len(t, values, 2)
	for _, v := range values {
		switch v.FieldID {
		case regionDef.ID:
			require.Equal(t, "华东", v.Value)
		case dealerDef.ID:
			require.Equal(t, "一级", v.Value)
		default:
			t.Fatalf("回填动了客户原有的值：field_id=%d", v.FieldID)
		}
	}
	var empValues int64
	require.NoError(t, db.Model(&model.EmployeeFieldValue{}).Where("company_id = ?", b.ID).Count(&empValues).Error)
	require.Zero(t, empValues)

	// 系统审计留痕：两条，没有 gin 上下文也不能记成 anonymous。
	var logs []model.AuditLog
	require.NoError(t, db.Where("action = ?", audit.ActionCompanyPackFieldBackfill).Find(&logs).Error)
	require.Len(t, logs, 2)
	for _, l := range logs {
		require.Equal(t, audit.ActorSystem, l.ActorType)
		require.Contains(t, l.Detail, "packCode")
	}

	// 幂等：再盘点全齐，再执行不写任何东西。
	plan2, err := PlanPackFieldBackfill(db, 0)
	require.NoError(t, err)
	require.Equal(t, 0, plan2.ToFill)
	require.Equal(t, 6, plan2.UpToDate+plan2.Skipped)
	res2, err := ApplyPackFieldBackfill(db, 0)
	require.NoError(t, err)
	require.Zero(t, res2.Applied)
}

func TestPackFieldBackfillMissingCompanyFailsLoud(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	_, err := PlanPackFieldBackfill(db, 987654)
	require.Error(t, err)
	require.Contains(t, err.Error(), "指定企业 987654 不存在")
}

func TestPackFieldBackfillCompanyFilter(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	a := backfillNewCompany(t, db, "试点企业", "engineering-electrical", "1.0.0")
	other := backfillNewCompany(t, db, "别的企业", "retail-store", "1.0.0")

	plan, err := PlanPackFieldBackfill(db, a.ID)
	require.NoError(t, err)
	require.Equal(t, 1, plan.Scanned)
	require.Equal(t, 1, plan.ToFill)
	require.Equal(t, a.ID, plan.Items[0].CompanyID)

	res, err := ApplyPackFieldBackfill(db, a.ID)
	require.NoError(t, err)
	require.Equal(t, 1, res.Applied)
	require.Len(t, res.Added[a.ID], 2)

	var otherCount int64
	require.NoError(t, db.Model(&model.CompanyFieldDef{}).Where("company_id = ?", other.ID).Count(&otherCount).Error)
	require.Zero(t, otherCount)
}
