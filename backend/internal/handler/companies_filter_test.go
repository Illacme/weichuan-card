package handler

import (
	"strings"
	"testing"
	"time"

	"weichuan/internal/industrypack"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// TestCompanyCompositeFilters 企业管理复合筛选：接入方式 / 授权状态 / 微信凭据 / 行业包。
// 授权、微信凭据、可升级都是派生字段（跨表或二进制内置版本），不能下推 SQL WHERE；
// 这条测试钉住「先按 SQL 缩候选 → 批量算派生值 → 内存过滤 → 再分页」，
// 保证 total 与分页都按筛后全集算，不会在页内过滤导致漏数据。
func TestCompanyCompositeFilters(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	loginAdmin(t, c)

	pack, err := industrypack.Get("it-tech")
	require.NoError(t, err)
	future := time.Now().AddDate(0, 0, 30)
	past := time.Now().AddDate(0, 0, -30)

	for _, co := range []model.Company{
		{ID: 2, Name: "平台无授权", Status: "enabled", MPMode: MPModePlatform},
		{ID: 3, Name: "独立已配凭据试用", Status: "enabled", MPMode: MPModeIndependent,
			IndustryPackCode: pack.Code, IndustryPackVersion: pack.Version},
		{ID: 4, Name: "独立无凭据正式", Status: "enabled", MPMode: MPModeIndependent},
		{ID: 5, Name: "平台已过期", Status: "disabled", MPMode: MPModePlatform},
		{ID: 6, Name: "平台包过时", Status: "enabled", MPMode: MPModePlatform,
			IndustryPackCode: pack.Code, IndustryPackVersion: "0.0-old"},
	} {
		require.NoError(t, db.Create(&co).Error)
	}
	require.NoError(t, db.Create(&model.CompanyWXApp{
		CompanyID: 3, AppID: "wx-test-3", AppSecret: "secret-3",
	}).Error)
	for _, l := range []model.TenantLicense{
		{CompanyID: 3, Edition: "trial", ExpiresAt: future},
		{CompanyID: 4, Edition: "platform", ExpiresAt: future},
		{CompanyID: 5, Edition: "platform", ExpiresAt: past},
	} {
		require.NoError(t, db.Create(&l).Error)
	}

	query := func(q string) ([]int64, int64) {
		_, body := c.doWithCookie("GET", "/api/admin/companies"+q, nil)
		require.EqualValues(t, 0, body["code"], q)
		ids := make([]int64, 0)
		for _, it := range body["data"].([]interface{}) {
			ids = append(ids, int64(it.(map[string]interface{})["id"].(float64)))
		}
		if !strings.Contains(q, "page=") {
			require.EqualValues(t, len(ids), body["total"], "total 必须等于筛后全集，q="+q)
		}
		return ids, int64(body["total"].(float64))
	}

	ids, total := query("")
	require.EqualValues(t, 6, total, "默认全集含 seed 企业 1 与新增 5 家")
	require.Equal(t, []int64{1, 2, 3, 4, 5, 6}, ids)

	// SQL 可下推项
	ids, _ = query("?mpMode=independent")
	require.Equal(t, []int64{3, 4}, ids)
	ids, _ = query("?mpMode=platform")
	require.Equal(t, []int64{1, 2, 5, 6}, ids)
	ids, _ = query("?pack=bound")
	require.Equal(t, []int64{3, 6}, ids)
	ids, _ = query("?pack=unbound")
	require.Equal(t, []int64{1, 2, 4, 5}, ids)

	// 派生项：授权口径与前端 licText 一致
	ids, _ = query("?license=none")
	require.Equal(t, []int64{1, 2, 6}, ids)
	ids, _ = query("?license=trial")
	require.Equal(t, []int64{3}, ids)
	ids, _ = query("?license=active")
	require.Equal(t, []int64{4}, ids)
	ids, _ = query("?license=expired")
	require.Equal(t, []int64{5}, ids)

	// 派生项：微信凭据与行业包可升级
	ids, _ = query("?wxConfigured=true")
	require.Equal(t, []int64{3}, ids)
	ids, _ = query("?wxConfigured=false")
	require.Equal(t, []int64{1, 2, 4, 5, 6}, ids)
	ids, _ = query("?pack=outdated")
	require.Equal(t, []int64{6}, ids)

	// 组合筛选
	ids, _ = query("?mpMode=independent&wxConfigured=true&license=trial&pack=bound")
	require.Equal(t, []int64{3}, ids)

	// 非法值一律忽略，不报错、不过滤
	ids, total = query("?mpMode=hack&license=hack&wxConfigured=maybe&pack=hack")
	require.EqualValues(t, 6, total)
	require.Equal(t, []int64{1, 2, 3, 4, 5, 6}, ids)

	// 派生值筛选下翻页：total 按筛后全集算，第二页不漏数据
	ids, total = query("?license=none&size=2&page=2")
	require.EqualValues(t, 3, total)
	require.Equal(t, []int64{6}, ids)
}
