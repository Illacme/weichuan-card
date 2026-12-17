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
	// 模块变体全面落地后每个包两版：当前 1.1.0（含预设/变体 diff）+ 初始 1.0.0。
	require.Len(t, list, 2)
	version := list[0].(map[string]interface{})
	require.Equal(t, "1.1.0", version["version"])
	require.Equal(t, true, version["current"])
	changes, ok := version["changes"].([]interface{})
	require.True(t, ok)
	require.GreaterOrEqual(t, len(changes), 1)
	texts := make([]string, 0, len(changes))
	for _, c := range changes {
		texts = append(texts, c.(map[string]interface{})["text"].(string))
	}
	require.Contains(t, texts, "风格预设「stylePresetId」： → compat-default")
	require.Contains(t, texts, "新增模块变体「hero」：badge")
	// 最老一版仍是「初始版本」
	oldest := list[len(list)-1].(map[string]interface{})
	require.Equal(t, "1.0.0", oldest["version"])
	require.Equal(t, false, oldest["current"])
	oldChanges := oldest["changes"].([]interface{})
	require.Equal(t, "初始版本", oldChanges[0].(map[string]interface{})["text"])

	_, body = c.doWithCookie("GET", "/api/admin/industry-packs/no-such-pack/history", nil)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "行业包不存在")
}
