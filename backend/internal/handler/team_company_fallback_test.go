package handler

// 名片墙（GET /api/team）企业抬头的简称回退守门。
//
// 正式站白名单里的空企业只有 company 基础行、没有 company_infos 扩展行，
// 此前接口只读 company_infos.short_name / full_name，两者都空 → 端上把大字
// 回落到产品名「微传名片」，和顶栏导航标题重复（2026-12-22 真机截图反馈）。
// 口径必须与门户接口 /api/public/portal-companies 一致：
//   - ci 有真值时以 ci 为准；
//   - ci 缺行 / 字段空时回退 company.short_name / company.name。

import (
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

func TestTeamCompanyNameFallback(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)

	// 企业 7：只有基础行，刻意不建 company_infos（正式站白名单空企业的真实形态）
	require.NoError(t, db.Create(&model.Company{
		ID: 7, Name: "易来米数字科技有限公司", ShortName: "易来米",
		Status: "enabled", MPMode: MPModePlatform,
	}).Error)
	// 企业 8：有 company_infos 真值且刻意与基础行不同，验证不被基础行覆盖
	require.NoError(t, db.Create(&model.Company{
		ID: 8, Name: "锦耀科技", ShortName: "锦耀",
		Status: "enabled", MPMode: MPModePlatform,
	}).Error)
	require.NoError(t, db.Create(&model.CompanyInfo{
		CompanyID: 8, ShortName: "锦耀科技(资料)", FullName: "锦耀科技(资料全称)",
	}).Error)

	anon := newTestClient(r, t)

	// 缺扩展行：回退到 company 基础行，而不是空串（空串会让端上退回产品名，与顶栏重复）
	_, body := anon.do("GET", "/api/team?companyId=7", nil, "")
	require.EqualValues(t, 0, body["code"])
	comp, ok := body["company"].(map[string]interface{})
	require.True(t, ok, "应随列表下发企业抬头")
	require.Equal(t, "易来米", comp["shortName"], "缺 company_infos 时应回退 company.short_name")
	require.Equal(t, "易来米数字科技有限公司", comp["fullName"], "缺 company_infos 时应回退 company.name")

	// 有扩展行：以 company_infos 为准，不能被基础行覆盖
	_, body = anon.do("GET", "/api/team?companyId=8", nil, "")
	comp = body["company"].(map[string]interface{})
	require.Equal(t, "锦耀科技(资料)", comp["shortName"], "有资料行时不得被 company.short_name 覆盖")
	require.Equal(t, "锦耀科技(资料全称)", comp["fullName"], "有资料行时不得被 company.name 覆盖")
}
