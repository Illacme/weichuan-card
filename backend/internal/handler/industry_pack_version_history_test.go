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

	_, body := c.doWithCookie("GET", "/api/admin/industry-packs/medical-health/history", nil)
	require.EqualValues(t, 0, body["code"], "%v", body["msg"])
	list, ok := body["data"].([]interface{})
	require.True(t, ok, "data 应是版本数组")
	// 六版：当前 1.5.0（海报默认值）+ 1.4.0（主色浓度）+ 1.3.0（行业外观）
	// + 1.2.0（默认封面）+ 1.1.0（模块变体）+ 初始 1.0.0。
	require.Len(t, list, 6)
	textsOf := func(v map[string]interface{}) []string {
		out := make([]string, 0)
		for _, raw := range v["changes"].([]interface{}) {
			out = append(out, raw.(map[string]interface{})["text"].(string))
		}
		return out
	}
	version := list[0].(map[string]interface{})
	require.Equal(t, "1.5.0", version["version"])
	require.Equal(t, true, version["current"])
	require.Contains(t, textsOf(version), "海报版式「template」： → center")
	require.Contains(t, textsOf(version), "海报字体「posterFont」： → serif")
	require.Contains(t, textsOf(version), "海报默认标语「customText」： → 专业医疗 · 用心守护健康")
	// 1.4.0 那条仍能看到主色浓度 diff。
	gradient := list[1].(map[string]interface{})
	require.Equal(t, "1.4.0", gradient["version"])
	require.Contains(t, textsOf(gradient), "主色浓度「bgGradientStrength」：未设定 → 90")
	// 1.3.0 那条仍能看到行业外观 diff。
	appearance := list[2].(map[string]interface{})
	require.Equal(t, "1.3.0", appearance["version"])
	require.Contains(t, textsOf(appearance), "品牌色「brandColorId」：未设定 → brand-forest")
	require.Contains(t, textsOf(appearance), "外观风格「styleId」：default → teal")
	// 1.2.0 那条仍能看到默认封面 diff。
	icon := list[3].(map[string]interface{})
	require.Equal(t, "1.2.0", icon["version"])
	require.Contains(t, textsOf(icon), "分类默认封面「设备环境」：icon-building-2 → icon-activity-soft")
	// 1.1.0 那条仍能看到模块变体 diff。
	variant := list[4].(map[string]interface{})
	require.Equal(t, "1.1.0", variant["version"])
	require.Contains(t, textsOf(variant), "风格预设「stylePresetId」： → compat-default")
	require.Contains(t, textsOf(variant), "新增模块变体「hero」：sidebar")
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
