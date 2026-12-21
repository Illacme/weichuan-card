package handler

// 企业自助注册申请的进度查询守门（与 apply/open 的进度链路严格分开）。
//
// 注册申请落在 company_register_applies 表、没有归属租户（提交时 company_id=0），
// 所以凭证、查询接口都独立：不能拿开通申请的 token 查这里，也不能把 PII /
// 管理员账号 / 密码哈希回给凭证持有者。
//
// 反向验证要点（改动后照做）：
//   1. 去掉提交回传 queryToken → TestCompanyRegisterProgress 第一行红；
//   2. 进度接口多回一个 adminUsername / companyName → 脱敏断言红；
//   3. 查询改成按 id 不校验凭证 kind → 跨链路隔离用例红。

import (
	"fmt"
	"strings"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

func TestCompanyRegisterProgress(t *testing.T) {
	c, db := setupRegisterEngine(t)
	plat := loginAdmin(t, c)

	// 提交 → pending 申请，必须回签名查询凭证
	_, body := c.do("POST", "/api/company-register/apply",
		regPayload("进度企业甲", "progapply1", "13200001111"), "")
	require.EqualValues(t, 0, body["code"])
	token, ok := body["queryToken"].(string)
	require.True(t, ok, "提交成功必须回查询凭证")
	require.NotEmpty(t, token)
	progressURL := "/api/company-register/progress?token=" + token

	var app model.CompanyRegisterApply
	require.NoError(t, db.First(&app, "admin_username = ?", "progapply1").Error)

	// 1. 待审核：只回状态和文案
	_, body = c.do("GET", progressURL, nil, "")
	require.EqualValues(t, 0, body["code"])
	data := body["data"].(map[string]interface{})
	require.Equal(t, "pending", data["status"])
	require.NotEmpty(t, data["statusText"])
	assertNoCompanyRegisterPII(t, data)

	// 2. 通过后同一凭证查到 approved；不能回落成企业的编号之外的任何 PII
	_, body = c.do("POST", fmt.Sprintf("/api/admin/company-registers/%d/approve", app.ID), nil, plat)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", progressURL, nil, "")
	require.EqualValues(t, 0, body["code"])
	data = body["data"].(map[string]interface{})
	require.Equal(t, "approved", data["status"])
	require.Contains(t, data["statusText"], "账号密码")
	assertNoCompanyRegisterPII(t, data)

	// 3. 驳回理由可见
	_, body = c.do("POST", "/api/company-register/apply",
		regPayload("进度企业乙", "progapply2", "13200002222"), "")
	require.EqualValues(t, 0, body["code"])
	token2 := body["queryToken"].(string)
	var app2 model.CompanyRegisterApply
	require.NoError(t, db.First(&app2, "admin_username = ?", "progapply2").Error)
	_, body = c.do("POST", fmt.Sprintf("/api/admin/company-registers/%d/reject", app2.ID),
		map[string]interface{}{"reason": "企业名不合规"}, plat)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/company-register/progress?token="+token2, nil, "")
	require.EqualValues(t, 0, body["code"])
	data = body["data"].(map[string]interface{})
	require.Equal(t, "rejected", data["status"])
	require.Equal(t, "企业名不合规", data["rejectReason"])
	assertNoCompanyRegisterPII(t, data)

	// 4. 篡改凭证：不能靠改 id 查别人的注册进度
	_, body = c.do("GET", progressURL+"x", nil, "")
	require.NotEqualValues(t, 0, body["code"])
}

func assertNoCompanyRegisterPII(t *testing.T, data map[string]interface{}) {
	t.Helper()
	for _, key := range []string{
		"contactName", "phone", "openid", "adminUsername", "adminPassword",
		"passwordHash", "companyName", "companyId", "shortName",
	} {
		require.NotContains(t, data, key, "注册进度接口不得回传 %s", key)
	}
}

// 进度查询是无鉴权 GET：必须限流，且桶键与提交、开通申请查询分开。
func TestCompanyRegisterProgressRouteHasLimiter(t *testing.T) {
	src := readHandlerSource(t, "company_register.go")
	idx := strings.Index(src, "\"/api/company-register/progress\"")
	require.GreaterOrEqual(t, idx, 0, "应注册企业注册进度查询路由")
	window := src[idx : min(len(src), idx+300)]
	require.Contains(t, window, "companyRegisterProgressLimiter(db).Handler()", "进度查询必须挂独立限流中间件")
}
