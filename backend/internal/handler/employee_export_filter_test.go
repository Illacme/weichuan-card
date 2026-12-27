package handler

import (
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// TestEmployeeExportCSVFilenamesAndStatus 员工导出与列表口径一致：
// 状态列输出中文「正常/已停用」，下载文件名随筛选语义变化，不再把筛选结果叫「全部」。
func TestEmployeeExportCSVFilenamesAndStatus(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	loginAdmin(t, c)

	require.NoError(t, db.Create(&model.Employee{
		StaffID: 880501, CompanyID: 1, Name: "张正常", Status: "enabled",
	}).Error)
	require.NoError(t, db.Create(&model.Employee{
		StaffID: 880502, CompanyID: 1, Name: "李停用", Status: "disabled",
	}).Error)

	export := func(q string) (csv string, fileName string) {
		var pairs []string
		for k, v := range c.cookies {
			pairs = append(pairs, k+"="+v)
		}
		req := httptest.NewRequest("GET", "/api/admin/employees/export"+q, nil)
		req.Header.Set("Cookie", strings.Join(pairs, "; "))
		w := httptest.NewRecorder()
		c.r.ServeHTTP(w, req)
		require.Equal(t, 200, w.Code, q)
		disp := w.Header().Get("Content-Disposition")
		const marker = "filename*=UTF-8''"
		pos := strings.Index(disp, marker)
		require.GreaterOrEqual(t, pos, 0, "必须有 RFC 5987 中文文件名")
		name, err := url.QueryUnescape(disp[pos+len(marker):])
		require.NoError(t, err)
		return w.Body.String(), name
	}

	all, name := export("")
	require.Equal(t, "员工数据_全部.csv", name)
	require.Contains(t, all, "张正常")
	require.Contains(t, all, "李停用")
	require.Contains(t, all, ",正常,")
	require.Contains(t, all, ",已停用,")
	require.NotContains(t, all, ",enabled,")
	require.NotContains(t, all, ",disabled,")

	disabled, name := export("?status=disabled")
	require.Equal(t, "员工数据_已停用.csv", name)
	require.Contains(t, disabled, "李停用")
	require.NotContains(t, disabled, "张正常")
	require.Contains(t, disabled, ",已停用,")

	_, name = export("?status=enabled")
	require.Equal(t, "员工数据_正常.csv", name)

	_, name = export("?keyword=%E6%9D%8E")
	require.Equal(t, "员工数据_搜索结果.csv", name)

	_, name = export("?keyword=%E6%9D%8E&status=disabled")
	require.Equal(t, "员工数据_已停用_搜索结果.csv", name)
}
