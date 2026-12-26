package handler

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// 精选案例手势滑动开关（0093）：admin GET/PUT ↔ 公开 GET 往返。
// 守的是「后台关掉滑动、小程序却依然可滑」或「只改风格的保存把开关冲回缺省」这类半接线故障。
func TestFeaturedSwipeEnabledRoundTrip(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 缺省开启：纯增量交互，存量租户升级后立即可滑，不需要挨个去后台打开。
	_, body := c.do("GET", "/api/admin/home-layout", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, true, body["data"].(map[string]interface{})["featuredSwipeEnabled"])

	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, true, body["featuredSwipeEnabled"])

	// 显式关闭：两个端点必须都读回 false。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"featuredSwipeEnabled": false,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])

	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	require.EqualValues(t, false, body["data"].(map[string]interface{})["featuredSwipeEnabled"])
	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, false, body["featuredSwipeEnabled"])

	// 指针语义：风格页只提交两轴时不能把客户关掉的开关重新打开。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"styleId": "ink",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	require.EqualValues(t, false, body["data"].(map[string]interface{})["featuredSwipeEnabled"])
	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, false, body["featuredSwipeEnabled"])

	// 重新打开同样往返生效。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"featuredSwipeEnabled": true,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, true, body["featuredSwipeEnabled"])
}
