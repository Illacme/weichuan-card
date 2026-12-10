package handler

import (
	"os"
	"testing"

	"github.com/stretchr/testify/require"
)

// 精选案例分页指示条四档（0075）：admin GET/PUT ↔ 公开 GET 往返。
// 守的是「后台保存成功、小程序却永远读不到」这类半接线静默故障。
func TestFeatDotStyleRoundTrip(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 缺省逐字等于加配置前端上写死的观感：灰色圆点 / 当前页主题色长条 / 居中。
	// 任何一档变成空串或别的默认值，存量租户第二天就会集体变版式。
	_, body := c.do("GET", "/api/admin/home-layout", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	data := body["data"].(map[string]interface{})
	require.EqualValues(t, "bar", data["featDotStyle"])
	require.EqualValues(t, "theme", data["featDotColor"])
	require.EqualValues(t, "medium", data["featDotSize"])
	require.EqualValues(t, "center", data["featDotAlign"])

	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, "bar", body["featDotStyle"])
	require.EqualValues(t, "theme", body["featDotColor"])
	require.EqualValues(t, "medium", body["featDotSize"])
	require.EqualValues(t, "center", body["featDotAlign"])

	// 保存一组非缺省值：四档都要从两个端点读回。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"featDotStyle": "number",
		"featDotColor": "capsule",
		"featDotSize":  "large",
		"featDotAlign": "right",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])

	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	data = body["data"].(map[string]interface{})
	require.EqualValues(t, "number", data["featDotStyle"])
	require.EqualValues(t, "capsule", data["featDotColor"])
	require.EqualValues(t, "large", data["featDotSize"])
	require.EqualValues(t, "right", data["featDotAlign"])

	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, "number", body["featDotStyle"])
	require.EqualValues(t, "capsule", body["featDotColor"])
	require.EqualValues(t, "large", body["featDotSize"])
	require.EqualValues(t, "right", body["featDotAlign"])

	// 风格页只提交两轴时，不能把客户配好的四档冲回缺省（指针语义核心用例）。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"styleId": "ink",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	data = body["data"].(map[string]interface{})
	require.EqualValues(t, "number", data["featDotStyle"])
	require.EqualValues(t, "capsule", data["featDotColor"])
	require.EqualValues(t, "large", data["featDotSize"])
	require.EqualValues(t, "right", data["featDotAlign"])
}

// 新增四档配色（琥珀金 / 深灰 / 浅灰 / 深色胶囊）必须能从 admin PUT 往返到公开 GET：
// 少了任何一环，运营选了新色后小程序永远停在 theme。
func TestFeatDotGrayColorsRoundTrip(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	for _, color := range []string{"amber", "darkGray", "lightGray", "capsule"} {
		_, body := c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
			"featDotColor": color,
		}, adminToken)
		require.EqualValues(t, 0, body["code"])

		_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, color, body["data"].(map[string]interface{})["featDotColor"])

		_, body = c.do("GET", "/api/home-layout", nil, "")
		require.EqualValues(t, color, body["featDotColor"], "公开接口必须下发 "+color)
	}
}

// 非法档位归一成各自缺省，不拒掉整次保存（纯展示偏好，与 timeMode 的严格白名单不同）。
func TestFeatDotStyleNormalize(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	_, body := c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"featDotStyle": "progress",
		"featDotColor": "rainbow",
		"featDotSize":  "huge",
		"featDotAlign": "justify",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])

	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	data := body["data"].(map[string]interface{})
	require.EqualValues(t, "bar", data["featDotStyle"])
	require.EqualValues(t, "theme", data["featDotColor"])
	require.EqualValues(t, "medium", data["featDotSize"])
	require.EqualValues(t, "center", data["featDotAlign"])
}

// 静态守门：四档必须在 admin GET/PUT、公开 GET 三处都接上。
// 只测其中两处时，漏掉第三处表现为「后台显示对了、访客端永远不变」，
// 而运行时往返测试若不覆盖那一端就抓不到。
func TestFeatDotStyleAllEndpointsWired(t *testing.T) {
	b, err := os.ReadFile("content.go")
	require.NoError(t, err)
	content := string(b)
	h, err := os.ReadFile("handler.go")
	require.NoError(t, err)
	public := string(h)

	// 量尺自检：端点源码里确实能抓到既有字段，防止正则改写后全体空转
	require.Regexp(t, `"coverNameSize"\s*:`, content)
	require.Regexp(t, `"coverNameSize"\s*:`, public)
	for _, field := range []string{"featDotStyle", "featDotColor", "featDotSize", "featDotAlign"} {
		require.Contains(t, content, `"`+field+`"`, "admin GET 出参缺 "+field)
		require.Contains(t, public, `"`+field+`"`, "公开 GET 出参缺 "+field)
		require.Contains(t, content, `*string `+"`"+`json:"`+field+`"`+"`",
			"admin PUT 必须用 *string 才能区分未提交与提交缺省档："+field)
	}
	for _, col := range []string{"feat_dot_style", "feat_dot_color", "feat_dot_size", "feat_dot_align"} {
		require.Regexp(t, `upd\["`+col+`"\]`, content, "admin PUT 写库缺 "+col)
	}
}
