package handler

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// 包版本历史的路由守门：必须挂在平台超管下、必须是 JSON 信封，
// 且不能和企业侧应用历史混为一个接口（两者的 data 形状不同）。

func TestIndustryPackVersionHistoryAPI(t *testing.T) {
	r, _ := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	loginAdmin(t, c)

	_, body := c.doWithCookie("GET", "/api/admin/industry-packs/engineering-electrical/history", nil)
	require.EqualValues(t, 0, body["code"], "%v", body["msg"])
	list, ok := body["data"].([]interface{})
	require.True(t, ok, "data 应是版本数组")
	require.Len(t, list, 1)
	version := list[0].(map[string]interface{})
	require.Equal(t, "1.0.0", version["version"])
	require.Equal(t, true, version["current"])
	changes, ok := version["changes"].([]interface{})
	require.True(t, ok)
	require.Len(t, changes, 1)
	require.Equal(t, "初始版本", changes[0].(map[string]interface{})["text"])

	_, body = c.doWithCookie("GET", "/api/admin/industry-packs/no-such-pack/history", nil)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "行业包不存在")
}
