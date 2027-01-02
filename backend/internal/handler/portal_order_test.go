package handler

import (
	"fmt"
	"testing"

	"weichuan/internal/model"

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

	// 1) 缺省零突变：无布局行时后台与公开接口都给默认四键
	def := getLayout("")
	require.Equal(t, model.DefaultPortalBlocks, gotArr(def["portalOrder"]))
	require.Equal(t, model.DefaultPortalBlocks, gotArr(teamFace("?companyId=1")["blocks"]))

	// 2) 写入合法排列，后台与公开接口一致
	want := reqArr("showcase", "honors", "intro", "staff")
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalOrder": want})["code"])
	require.Equal(t, want, gotArr(getLayout("")["portalOrder"]))
	require.Equal(t, want, gotArr(teamFace("?companyId=1")["blocks"]))

	// 3) 指针语义：其它维度局部保存不冲掉顺序（门面 / 风格 / 留资）
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalHero": "/uploads/t/1/portal/hero.jpg"})["code"])
	require.EqualValues(t, 0, putLayout("", map[string]any{"styleId": "warm"})["code"])
	require.EqualValues(t, 0, putLayout("", map[string]any{"leadPromiseDays": 3})["code"])
	require.Equal(t, want, gotArr(getLayout("")["portalOrder"]))
	require.Equal(t, want, gotArr(teamFace("?companyId=1")["blocks"]))

	// 4) 空数组恢复默认
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalOrder": []string{}})["code"])
	require.Equal(t, model.DefaultPortalBlocks, gotArr(getLayout("")["portalOrder"]))
	require.Equal(t, model.DefaultPortalBlocks, gotArr(teamFace("?companyId=1")["blocks"]))

	// 5) 非法排列整单拒绝，且不改任何其它已保存字段
	require.EqualValues(t, 0, putLayout("", map[string]any{"portalOrder": reqArr("staff", "showcase", "honors", "intro")})["code"])
	for _, bad := range [][]string{
		{"intro", "honors", "showcase"},
		{"intro", "intro", "showcase", "staff"},
		{"intro", "honors", "showcase", "unknown"},
	} {
		body := putLayout("", map[string]any{"portalOrder": bad, "portalHeadline": "不该被写入"})
		require.EqualValues(t, 1, body["code"], "%v", body)
		require.Contains(t, body["msg"], "门户页板块顺序不合法")
	}
	got := getLayout("")
	require.Equal(t, reqArr("staff", "showcase", "honors", "intro"), gotArr(got["portalOrder"]))
	require.NotEqual(t, "不该被写入", got["portalHeadline"])

	// 6) 跨企业隔离：新建企业的顺序与缺省不受影响
	_, body := c.do("POST", "/api/admin/companies", map[string]any{
		"name": "乙公司", "seedCategories": false,
	}, admin)
	require.EqualValues(t, 0, body["code"])
	cid2 := fmt.Sprint(body["data"].(map[string]interface{})["id"].(float64))
	require.Equal(t, model.DefaultPortalBlocks, gotArr(getLayout("?companyId=" + cid2)["portalOrder"]))
	require.Equal(t, model.DefaultPortalBlocks, gotArr(teamFace("?companyId=" + cid2)["blocks"]))
	require.EqualValues(t, 0, putLayout("?companyId="+cid2, map[string]any{
		"portalOrder": reqArr("honors", "intro", "staff", "showcase"),
	})["code"])
	require.Equal(t, reqArr("honors", "intro", "staff", "showcase"), gotArr(teamFace("?companyId=" + cid2)["blocks"]))
	require.Equal(t, reqArr("staff", "showcase", "honors", "intro"), gotArr(teamFace("?companyId=1")["blocks"]))
}
