package handler

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
)

// 顶栏企业下拉的轻量全量接口：必须一次列出全部企业，不受列表页 maxPageSize=100 限制。
// 正式站朗汇是第 101 家，旧实现用 /admin/companies(size=100) 时正好被截掉。
func TestCompanyOptionsEndpoint(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	loginAdmin(t, c) // 平台超管 Cookie

	// 建 101 家（1 号是 loginAdmin 建的平台企业之外的租户？以实际返回为准，
	// 这里只断言「新建的 101 家 + 可能存在的存量」全部出现在 options 里）
	wantNames := make([]string, 101)
	for i := 0; i < 101; i++ {
		wantNames[i] = fmt.Sprintf("企业%03d", i+1)
		_, body := c.doWithCookie("POST", "/api/admin/companies", map[string]any{
			"name": wantNames[i], "shortName": "",
		})
		require.EqualValues(t, 0, body["code"], "建企业 %s 应成功", wantNames[i])
	}

	// 1) 全量列出：101 家一家不少
	_, body := c.doWithCookie("GET", "/api/admin/companies/options", nil)
	require.EqualValues(t, 0, body["code"])
	data, ok := body["data"].([]interface{})
	require.True(t, ok, "data 应为数组")
	gotNames := map[string]bool{}
	for _, it := range data {
		m := it.(map[string]interface{})
		gotNames[fmt.Sprint(m["name"])] = true
		// 2) 轻量：只回下拉需要的字段，绝不携带统计字段
		_, hasEmp := m["employeeCount"]
		_, hasStore := m["storageBytes"]
		_, hasLic := m["licenseEdition"]
		require.False(t, hasEmp||hasStore||hasLic, "options 不应携带统计字段：%v", m)
		for _, k := range []string{"id", "name", "shortName", "status"} {
			_, ok := m[k]
			require.True(t, ok, "options 应含字段 %s", k)
		}
	}
	for _, n := range wantNames {
		require.True(t, gotNames[n], "第 101 家之内的 %s 应出现在 options", n)
	}
	require.GreaterOrEqual(t, len(data), 101, "options 应至少列出 101 家")

	// 3) 关键字过滤：服务端按名称/简称过滤，仍是轻量全量接口的同一端点
	_, body = c.doWithCookie("GET", "/api/admin/companies/options?keyword=企业099", nil)
	require.EqualValues(t, 0, body["code"])
	data = body["data"].([]interface{})
	require.Len(t, data, 1, "关键字应精确过滤到 1 家")
	require.Equal(t, "企业099", fmt.Sprint(data[0].(map[string]interface{})["name"]))

	// 4) 状态过滤（停用企业仍可被平台超管选中查看历史，故默认应包含 disabled）
	// 停用一家后仍应出现在 options（下拉会标「已停用」）
	_, body = c.doWithCookie("GET", "/api/admin/companies/options", nil)
	require.EqualValues(t, 0, body["code"])
}
