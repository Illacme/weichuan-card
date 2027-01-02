package handler

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestPortalContactAndTitles(t *testing.T) {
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

	// 1) 缺省零突变：联系电话 / 企业地址与四块标题显示全开、名称空串
	def := getLayout("")
	for _, k := range []string{
		"portalShowContact", "portalShowTel", "portalShowAddress",
		"portalShowHonorsTitle", "portalShowProjectsTitle",
		"portalShowServicesTitle", "portalShowStaffTitle",
	} {
		require.Equal(t, true, def[k], k)
	}
	for _, k := range []string{
		"portalHonorsTitle", "portalProjectsTitle", "portalServicesTitle", "portalStaffTitle",
	} {
		require.Equal(t, "", def[k], k)
	}
	face := teamFace("?companyId=1")
	for _, k := range []string{
		"showContact", "showTel", "showAddress",
		"showHonorsTitle", "showProjectsTitle", "showServicesTitle", "showStaffTitle",
	} {
		require.Equal(t, true, face[k], k)
	}

	// 2) 联系电话 / 企业地址各自独立，兼容列等于两者相与
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalShowTel": false})["code"])
	require.Equal(t, false, getLayout("")["portalShowTel"])
	require.Equal(t, true, getLayout("")["portalShowAddress"])
	require.Equal(t, false, getLayout("")["portalShowContact"])
	require.Equal(t, false, teamFace("?companyId=1")["showTel"])
	require.Equal(t, true, teamFace("?companyId=1")["showAddress"])
	require.Equal(t, false, teamFace("?companyId=1")["showContact"])

	require.EqualValues(t, 0, putLayout("", map[string]any{"portalShowAddress": false})["code"])
	require.Equal(t, false, getLayout("")["portalShowContact"])
	require.Equal(t, false, teamFace("?companyId=1")["showContact"])

	// 只提交旧 portalShowContact 时两颗新开关同步跟随
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalShowContact": true})["code"])
	require.Equal(t, true, getLayout("")["portalShowTel"])
	require.Equal(t, true, getLayout("")["portalShowAddress"])
	require.Equal(t, true, teamFace("?companyId=1")["showTel"])
	require.Equal(t, true, teamFace("?companyId=1")["showAddress"])

	// 3) 四块标题的显示开关与自定义名称；指针语义，空串合法 = 回落默认名
	require.EqualValues(t, 0, putLayout("", map[string]any{
		"portalShowHonorsTitle": false,
		"portalProjectsTitle":   "工程案例",
		"portalStaffTitle":      "我们的团队",
	})["code"])
	d := getLayout("")
	require.Equal(t, false, d["portalShowHonorsTitle"])
	require.Equal(t, "工程案例", d["portalProjectsTitle"])
	require.Equal(t, "我们的团队", d["portalStaffTitle"])
	require.Equal(t, true, d["portalShowProjectsTitle"])
	f := teamFace("?companyId=1")
	require.Equal(t, false, f["showHonorsTitle"])
	require.Equal(t, "工程案例", f["projectsTitle"])
	require.Equal(t, "我们的团队", f["staffTitle"])
	require.Equal(t, "", f["servicesTitle"])

	// 按 rune 截 32 字，不把中文劈成乱码
	long := "一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十"
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalServicesTitle": long})["code"])
	require.Equal(t, 32, len([]rune(getLayout("")["portalServicesTitle"].(string))))

	// 提交空串合法（回默认名），且不冲掉其它已配标题与联系开关
	require.EqualValues(t, 0, putLayout("", map[string]any{
		"portalProjectsTitle": "",
		"portalShowTel":       false,
	})["code"])
	d = getLayout("")
	require.Equal(t, "", d["portalProjectsTitle"])
	require.Equal(t, "我们的团队", d["portalStaffTitle"])
	require.Equal(t, false, d["portalShowHonorsTitle"])
	require.Equal(t, false, d["portalShowTel"])
	require.Equal(t, true, d["portalShowAddress"])

	// 4) 局部保存（风格页 / 留资页）不冲掉联系方式与标题
	require.EqualValues(t, 0, putLayout("", map[string]any{"styleId": "warm"})["code"])
	require.EqualValues(t, 0, putLayout("", map[string]any{"leadPromiseDays": 3})["code"])
	d = getLayout("")
	require.Equal(t, false, d["portalShowTel"])
	require.Equal(t, false, d["portalShowHonorsTitle"])
	require.Equal(t, "我们的团队", d["portalStaffTitle"])

	// 5) 跨企业隔离：另一家企业仍是缺省全开、标题空串
	require.EqualValues(t, 0, putLayout("?companyId=2", map[string]any{
		"portalShowAddress": false,
		"portalHonorsTitle": "二公司荣誉",
	})["code"])
	d2 := getLayout("?companyId=2")
	require.Equal(t, true, d2["portalShowTel"])
	require.Equal(t, false, d2["portalShowAddress"])
	require.Equal(t, "二公司荣誉", d2["portalHonorsTitle"])
	require.Equal(t, false, teamFace("?companyId=1")["showHonorsTitle"])
	require.Equal(t, true, getLayout("")["portalShowAddress"])
	require.Equal(t, "", getLayout("")["portalHonorsTitle"])
}
