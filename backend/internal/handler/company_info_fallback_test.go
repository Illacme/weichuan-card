package handler

// 公司信息编辑页的「空行回显」守门。
//
// 现象：占位企业（tenant-clone 批量建的 1~100）只有 company 行、没有 company_infos 行，
// 管理员在「企业管理」改了企业名后，进「公司信息」页仍是全空 placeholder，
// 以为代码没更新。根因是两张表、两个字段：company.name 与 company_infos.full_name 各自独立。
//
// 修法（只改 admin 编辑页 GET）：查不到 company_infos 行时，用 company.name / short_name
// 作为编辑初始值回填，管理员一保存就建行。刻意不动公开接口 handler.go 的 company 出参——
// 访客侧看到的仍是 company_infos 的真实值，不因后台回显而凭空造出名。

import (
	"testing"

	"github.com/stretchr/testify/require"
	"weichuan/internal/model"
)

// 无 company_infos 行：GET 回显 company 表的名称，让编辑页不再是空 placeholder。
func TestAdminCompanyInfoFallsBackToCompanyName(t *testing.T) {
	r, db := setupEngineWithDB(t)
	c := newTestClient(r, t)
	token := loginAdmin(t, c)

	// setupEngineWithDB 建的是 company{ID:1, Name:"朗汇", ShortName:"朗汇"}，且无 company_infos 行。
	require.NoError(t, db.Where("company_id = ?", 1).Delete(&model.CompanyInfo{}).Error)

	_, body := c.do("GET", "/api/admin/company-info", nil, token)
	require.EqualValues(t, 0, body["code"])
	data := body["data"].(map[string]interface{})
	require.Equal(t, "朗汇", data["fullName"], "空行应回显企业全称，管理员不必手抄")
	require.Equal(t, "朗汇", data["shortName"], "空行应回显企业简称")
}

// 已有 company_infos 行：必须以真实值为准，不能被 company 名覆盖——
// 否则客户花心思填的名片信息会被后台企业名冲掉。
func TestAdminCompanyInfoPrefersStoredRow(t *testing.T) {
	r, db := setupEngineWithDB(t)
	c := newTestClient(r, t)
	token := loginAdmin(t, c)

	require.NoError(t, db.Create(&model.CompanyInfo{
		CompanyID: 1, FullName: "名片首页全称", ShortName: "顶栏简称",
	}).Error)

	_, body := c.do("GET", "/api/admin/company-info", nil, token)
	require.EqualValues(t, 0, body["code"])
	data := body["data"].(map[string]interface{})
	require.Equal(t, "名片首页全称", data["fullName"])
	require.Equal(t, "顶栏简称", data["shortName"])
}

// 公开接口不受回显影响：没有 company_infos 行时，访客侧 company.shortName 仍为空。
func TestPublicCompanyInfoNotAffectedByFallback(t *testing.T) {
	r, db := setupEngineWithDB(t)
	c := newTestClient(r, t)

	require.NoError(t, db.Where("company_id = ?", 1).Delete(&model.CompanyInfo{}).Error)

	_, body := c.do("GET", "/api/company?companyId=1", nil, "")
	require.EqualValues(t, 0, body["code"])
	data := body["data"].(map[string]interface{})
	require.Equal(t, "", data["shortName"], "后台 GET 的回显不能凭空造出访客侧的企业简称")
}
