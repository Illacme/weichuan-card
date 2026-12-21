package handler

import (
	"fmt"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// TestApplyOpenProgress 钉死访客提交后的「进度可查、隐私不出、密码不回」：
//   - 提交成功必须回签名查询凭证；
//   - pending / approved / rejected 三态都能用同一凭证查到；
//   - 出参只有状态和驳回理由，没有姓名/手机/openid/初始密码；
//   - 篡改凭证被拒。
//
// 初始密码只在审批那一刻生成、不落库，进度接口**永远不可能**回它——
// 这是产品边界，不是「暂时没做」。
func TestApplyOpenProgress(t *testing.T) {
	r := setupSQLiteEngine(t)
	plat := newTestClient(r, t)
	adminToken := loginAdmin(t, plat)

	_, body := plat.do("POST", "/api/apply/open", map[string]interface{}{
		"name": "进度甲", "phone": "13500001111", "title": "销售",
	}, "")
	require.EqualValues(t, 0, body["code"])
	token, ok := body["queryToken"].(string)
	require.True(t, ok, "提交成功必须回查询凭证")
	require.NotEmpty(t, token)
	progressURL := "/api/apply/progress?token=" + token

	// 1. 待审核
	_, body = plat.do("GET", progressURL, nil, "")
	require.EqualValues(t, 0, body["code"])
	data := body["data"].(map[string]interface{})
	require.Equal(t, "pending", data["status"])
	require.NotEmpty(t, data["statusText"])
	assertNoApplyPII(t, data)

	// 2. 审批通过后同一凭证查到 approved，且拿不到密码
	applyID := findApplyIDByPhone(t, plat, adminToken, "13500001111")
	require.NotZero(t, applyID)
	_, body = plat.do("POST", fmt.Sprintf("/api/admin/apply/open/%d/approve", applyID), nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = plat.do("GET", progressURL, nil, "")
	require.EqualValues(t, 0, body["code"])
	data = body["data"].(map[string]interface{})
	require.Equal(t, "approved", data["status"])
	require.NotContains(t, data, "initialPassword")
	assertNoApplyPII(t, data)

	// 3. 驳回理由可见（申请人得知道为什么没过）
	_, body = plat.do("POST", "/api/apply/open", map[string]interface{}{
		"name": "进度乙", "phone": "13500002222", "title": "销售",
	}, "")
	token2 := body["queryToken"].(string)
	rejectID := findApplyIDByPhone(t, plat, adminToken, "13500002222")
	_, body = plat.do("POST", fmt.Sprintf("/api/admin/apply/open/%d/reject", rejectID),
		map[string]interface{}{"reason": "资料不全，请补充"}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = plat.do("GET", "/api/apply/progress?token="+token2, nil, "")
	require.EqualValues(t, 0, body["code"])
	data = body["data"].(map[string]interface{})
	require.Equal(t, "rejected", data["status"])
	require.Equal(t, "资料不全，请补充", data["rejectReason"])
	assertNoApplyPII(t, data)

	// 4. 凭证被篡改：不能靠改 id 查别人的进度
	_, body = plat.do("GET", progressURL+"x", nil, "")
	require.NotEqualValues(t, 0, body["code"])
}

func assertNoApplyPII(t *testing.T, data map[string]interface{}) {
	t.Helper()
	for _, key := range []string{"name", "phone", "openid", "email", "avatar", "nickname", "password", "passwordHash"} {
		require.NotContains(t, data, key, "进度接口不得回传 %s", key)
	}
}

// 进度接口是无鉴权 GET：必须限流，否则脚本可以拿伪造 token 无限打库。
func TestApplyProgressRouteHasLimiter(t *testing.T) {
	src := readHandlerSource(t, "apply.go")
	idx := strings.Index(src, "\"/api/apply/progress\"")
	require.GreaterOrEqual(t, idx, 0, "应注册进度查询路由")
	window := src[idx:min(len(src), idx+300)]
	require.Contains(t, window, "applyProgressLimiter(db).Handler()", "进度查询必须挂限流中间件")
}
