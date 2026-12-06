package handler

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// 封面图名称的对齐 / 字体 / 字重 / 倾斜（0073）：admin GET/PUT ↔ 公开 GET 往返。
// 守的是「后台保存成功、小程序却永远读不到」这类半接线静默故障。
func TestCoverNameStyleRoundTrip(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 新租户 / 无配置行：四档都回 default（= 跟随风格 / 系统字体 / 原字重），
	// 不能是空串，否则端上 class 落空、四风格里的 warm 居中与其余左对齐会各自漂移。
	_, body := c.do("GET", "/api/admin/home-layout", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	data := body["data"].(map[string]interface{})
	require.EqualValues(t, "default", data["coverNameAlign"])
	require.EqualValues(t, "default", data["coverNameFont"])
	require.EqualValues(t, "default", data["coverNameWeight"])
	require.EqualValues(t, "default", data["coverNameStyle"])
	require.EqualValues(t, "medium", data["coverNameSize"])

	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, "default", body["coverNameAlign"])
	require.EqualValues(t, "default", body["coverNameFont"])
	require.EqualValues(t, "default", body["coverNameWeight"])
	require.EqualValues(t, "default", body["coverNameStyle"])
	require.EqualValues(t, "medium", body["coverNameSize"])

	// 保存一组非缺省值（含仿宋 + 加粗 + 斜体）：两个端点都要回显。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"coverNameAlign":  "right",
		"coverNameFont":   "fangsong",
		"coverNameWeight": "bold",
		"coverNameStyle":  "italic",
		"coverNameSize":   "large",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])

	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	data = body["data"].(map[string]interface{})
	require.EqualValues(t, "right", data["coverNameAlign"])
	require.EqualValues(t, "fangsong", data["coverNameFont"])
	require.EqualValues(t, "bold", data["coverNameWeight"])
	require.EqualValues(t, "italic", data["coverNameStyle"])
	require.EqualValues(t, "large", data["coverNameSize"])

	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, "right", body["coverNameAlign"])
	require.EqualValues(t, "fangsong", body["coverNameFont"])
	require.EqualValues(t, "bold", body["coverNameWeight"])
	require.EqualValues(t, "italic", body["coverNameStyle"])
	require.EqualValues(t, "large", body["coverNameSize"])

	// 风格页只提交两轴时，不能把已配好的四档冲回缺省（指针语义的核心用例）。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"styleId": "ink",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	data = body["data"].(map[string]interface{})
	require.EqualValues(t, "right", data["coverNameAlign"])
	require.EqualValues(t, "fangsong", data["coverNameFont"])
	require.EqualValues(t, "bold", data["coverNameWeight"])
	require.EqualValues(t, "italic", data["coverNameStyle"])
	require.EqualValues(t, "large", data["coverNameSize"])
}

// 非法档位归一成 default，不拒掉整次保存（纯展示偏好，与 timeMode 的严格白名单不同）。
func TestCoverNameStyleNormalize(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	_, body := c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"coverNameAlign":  "diagonal",
		"coverNameFont":   "comic-sans",
		"coverNameWeight": "heavy",
		"coverNameStyle":  "oblique",
		"coverNameSize":   "huge",
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "展示偏好不该因为非法值拒掉整次保存")

	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	data := body["data"].(map[string]interface{})
	require.EqualValues(t, "default", data["coverNameAlign"])
	require.EqualValues(t, "default", data["coverNameFont"])
	require.EqualValues(t, "default", data["coverNameWeight"])
	require.EqualValues(t, "default", data["coverNameStyle"])
	require.EqualValues(t, "medium", data["coverNameSize"])
}
