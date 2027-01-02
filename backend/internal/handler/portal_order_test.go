package handler

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestPortalOrder(t *testing.T) {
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
	reqArr := func(items ...string) []string { return items }
	gotArr := func(v interface{}) []string {
		t.Helper()
		list, ok := v.([]interface{})
		require.True(t, ok, "应为数组，收到 %T", v)
		out := make([]string, 0, len(list))
		for _, x := range list {
			s, ok := x.(string)
			require.True(t, ok, "数组元素应为字符串，收到 %T", x)
			out = append(out, s)
		}
		return out
	}
	def6 := reqArr("intro", "honors", "projects", "services", "staff", "categories")

	// 1) 缺省零突变：无布局行时后台与公开接口都给默认六键；
	//    0130 两项业绩分类能力默认关闭，分类导航标题默认显示
	def := getLayout("")
	require.Equal(t, def6, gotArr(def["portalOrder"]))
	require.Equal(t, true, def["portalShowProjects"])
	require.Equal(t, true, def["portalShowServices"])
	require.Equal(t, false, def["portalShowProjectCategories"])
	require.Equal(t, false, def["portalShowCategories"])
	require.Equal(t, true, def["portalShowCategoriesTitle"])
	require.Equal(t, "", def["portalCategoriesTitle"])
	face := teamFace("?companyId=1")
	require.Equal(t, def6, gotArr(face["blocks"]))
	require.Equal(t, true, face["showProjects"])
	require.Equal(t, true, face["showServices"])
	require.Equal(t, true, face["showShowcase"])
	require.Equal(t, false, face["showProjectCategories"])
	require.Equal(t, false, face["showCategories"])
	require.Equal(t, true, face["showCategoriesTitle"])
	require.Equal(t, "", face["categoriesTitle"])

	// 2) 精选案例与业务服务可独立显隐，兼容列 showShowcase = 两者相与
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalShowProjects": false})["code"])
	require.Equal(t, false, getLayout("")["portalShowProjects"])
	require.Equal(t, true, getLayout("")["portalShowServices"])
	require.Equal(t, false, getLayout("")["portalShowShowcase"])
	require.Equal(t, false, teamFace("?companyId=1")["showProjects"])
	require.Equal(t, true, teamFace("?companyId=1")["showServices"])
	require.Equal(t, false, teamFace("?companyId=1")["showShowcase"])

	// 旧总开关仍兼容：只提交它时两颗新开关同步跟随
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalShowShowcase": true})["code"])
	require.Equal(t, true, getLayout("")["portalShowProjects"])
	require.Equal(t, true, getLayout("")["portalShowServices"])
	require.Equal(t, true, teamFace("?companyId=1")["showShowcase"])

	// 3) 写入合法六键排列（categories 可排到任意位置），后台与公开接口一致
	want := reqArr("services", "projects", "honors", "intro", "staff", "categories")
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalOrder": want})["code"])
	require.Equal(t, want, gotArr(getLayout("")["portalOrder"]))
	require.Equal(t, want, gotArr(teamFace("?companyId=1")["blocks"]))
	wantCatsFirst := reqArr("categories", "projects", "intro", "honors", "services", "staff")
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalOrder": wantCatsFirst})["code"])
	require.Equal(t, wantCatsFirst, gotArr(teamFace("?companyId=1")["blocks"]))
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalOrder": want})["code"])

	// 4) 指针语义：其它维度局部保存不冲掉顺序与两颗开关
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalHero": "/uploads/t/1/portal/hero.jpg"})["code"])
	require.EqualValues(t, 0, putLayout("", map[string]any{"styleId": "warm"})["code"])
	require.EqualValues(t, 0, putLayout("", map[string]any{"leadPromiseDays": 3})["code"])
	require.Equal(t, want, gotArr(getLayout("")["portalOrder"]))
	require.Equal(t, true, getLayout("")["portalShowProjects"])

	// 5) 空数组恢复默认
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalOrder": []string{}})["code"])
	require.Equal(t, def6, gotArr(getLayout("")["portalOrder"]))

	// 6) 非法排列整单拒绝，且不改任何其它已保存字段
	require.EqualValues(t, 0, putLayout("", map[string]any{
		"portalOrder": reqArr("staff", "services", "projects", "honors", "intro", "categories"),
	})["code"])
	for _, bad := range [][]string{
		{"intro", "honors", "projects", "services", "staff"},
		{"intro", "intro", "projects", "services", "staff", "categories"},
		{"showcase", "honors", "intro", "staff"},
		{"intro", "honors", "projects", "services", "unknown", "categories"},
	} {
		body := putLayout("", map[string]any{"portalOrder": bad, "portalHeadline": "不该被写入"})
		require.EqualValues(t, 1, body["code"], "%v", body)
		require.Contains(t, body["msg"], "门户页板块顺序不合法")
	}
	got := getLayout("")
	require.Equal(t, reqArr("staff", "services", "projects", "honors", "intro", "categories"), gotArr(got["portalOrder"]))
	require.NotEqual(t, "不该被写入", got["portalHeadline"])

	// 7) 跨企业隔离
	_, body := c.do("POST", "/api/admin/companies", map[string]any{
		"name": "乙公司", "seedCategories": false,
	}, admin)
	require.EqualValues(t, 0, body["code"])
	cid2 := fmt.Sprint(body["data"].(map[string]interface{})["id"].(float64))
	require.Equal(t, def6, gotArr(getLayout("?companyId=" + cid2)["portalOrder"]))
	w2 := reqArr("honors", "intro", "staff", "projects", "services", "categories")
	require.EqualValues(t, 0, putLayout("?companyId="+cid2, map[string]any{"portalOrder": w2})["code"])
	require.Equal(t, w2, gotArr(teamFace("?companyId=" + cid2)["blocks"]))
	require.Equal(t,
		reqArr("staff", "services", "projects", "honors", "intro", "categories"),
		gotArr(teamFace("?companyId=1")["blocks"]),
	)
}
