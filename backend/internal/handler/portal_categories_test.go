package handler

import (
	"fmt"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestPortalCategoryNav(t *testing.T) {
	r, _ := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)

	getLayout := func(query string) map[string]interface{} {
		t.Helper()
		_, body := c.do("GET", "/api/admin/home-layout"+query, nil, admin)
		require.EqualValues(t, 0, body["code"], "%v", body)
		return body["data"].(map[string]interface{})
	}
	putLayout := func(query string, payload map[string]any) map[string]interface{} {
		t.Helper()
		_, body := c.do("PUT", "/api/admin/home-layout"+query, payload, admin)
		return body
	}
	teamFace := func(query string) map[string]interface{} {
		t.Helper()
		_, body := c.do("GET", "/api/team"+query, nil, "")
		require.EqualValues(t, 0, body["code"], "%v", body)
		return body["portalFace"].(map[string]interface{})
	}

	// 缺省两项均关闭、导航标题显示、默认名为空串（端上回落「业绩分类」），零突变
	def := getLayout("")
	require.Equal(t, false, def["portalShowProjectCategories"])
	require.Equal(t, false, def["portalShowCategories"])
	require.Equal(t, true, def["portalShowCategoriesTitle"])
	require.Equal(t, "", def["portalCategoriesTitle"])
	face := teamFace("?companyId=1")
	require.Equal(t, false, face["showProjectCategories"])
	require.Equal(t, false, face["showCategories"])
	require.Equal(t, true, face["showCategoriesTitle"])
	require.Equal(t, "", face["categoriesTitle"])

	// 方案 1 与方案 2 独立开关，互不联动
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalShowProjectCategories": true})["code"])
	require.Equal(t, true, getLayout("")["portalShowProjectCategories"])
	require.Equal(t, false, getLayout("")["portalShowCategories"])
	require.Equal(t, true, teamFace("?companyId=1")["showProjectCategories"])
	require.Equal(t, false, teamFace("?companyId=1")["showCategories"])

	require.EqualValues(t, 0, putLayout("", map[string]any{"portalShowCategories": true})["code"])
	require.Equal(t, true, getLayout("")["portalShowProjectCategories"])
	require.Equal(t, true, getLayout("")["portalShowCategories"])
	require.Equal(t, true, teamFace("?companyId=1")["showCategories"])

	// 标题显示/隐藏与改名，与员工页同口径；按 rune 截 32 字
	require.EqualValues(t, 0, putLayout("", map[string]any{
		"portalShowCategoriesTitle": false,
		"portalCategoriesTitle":     "  按行业找案例  ",
	})["code"])
	require.Equal(t, false, getLayout("")["portalShowCategoriesTitle"])
	require.Equal(t, "按行业找案例", getLayout("")["portalCategoriesTitle"])
	require.Equal(t, false, teamFace("?companyId=1")["showCategoriesTitle"])
	require.Equal(t, "按行业找案例", teamFace("?companyId=1")["categoriesTitle"])

	long := strings.Repeat("分", 33)
	require.EqualValues(t, 0, putLayout("", map[string]any{
		"portalShowCategoriesTitle": true,
		"portalCategoriesTitle":     long,
	})["code"])
	require.Equal(t, strings.Repeat("分", 32), teamFace("?companyId=1")["categoriesTitle"])

	// 空串合法 = 回落默认名；指针语义：局部保存不冲掉
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalCategoriesTitle": ""})["code"])
	require.Equal(t, "", teamFace("?companyId=1")["categoriesTitle"])
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalHeadline": "只改标语"})["code"])
	require.Equal(t, true, teamFace("?companyId=1")["showCategories"])
	require.Equal(t, true, teamFace("?companyId=1")["showProjectCategories"])
	require.Equal(t, true, teamFace("?companyId=1")["showCategoriesTitle"])

	// 跨企业隔离
	_, body := c.do("POST", "/api/admin/companies", map[string]any{
		"name": "乙公司", "seedCategories": false,
	}, admin)
	require.EqualValues(t, 0, body["code"])
	cid2 := fmt.Sprint(body["data"].(map[string]interface{})["id"].(float64))
	require.Equal(t, false, getLayout("?companyId=" + cid2)["portalShowCategories"])
	require.Equal(t, false, teamFace("?companyId=" + cid2)["showCategories"])
	require.Equal(t, true, teamFace("?companyId=1")["showCategories"])
}
