package handler

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"weichuan/internal/model"
)

// TestCompanyOrgTagline 企业门面副标题（0113）：独立版「我的」页企业名下方
// 的定位语。留空回落到 model.DefaultMPOrgTagline，后台可逐企业定制，
// 公开 /api/company 白名单出参同步；超过 40 字符拒绝且不落库。
func TestCompanyOrgTagline(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 新建 / 未配置时公开接口回落默认文案
	_, body := c.do("GET", "/api/company", nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, model.DefaultMPOrgTagline, body["data"].(map[string]interface{})["orgTagline"])
	_, body = c.do("GET", "/api/admin/company-info", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "", body["data"].(map[string]interface{})["mpOrgTagline"])

	// 后台设置企业专属副标题
	_, body = c.do("PUT", "/api/admin/company-info", map[string]interface{}{
		"fullName": "朗汇机电设备有限公司", "shortName": "朗汇机电",
		"mpOrgTagline": "  朗汇官方商务名片门户  ",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "朗汇官方商务名片门户", body["data"].(map[string]interface{})["mpOrgTagline"])
	_, body = c.do("GET", "/api/company", nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "朗汇官方商务名片门户", body["data"].(map[string]interface{})["orgTagline"])

	// 超长（>40 字符）拒绝，且不改库
	_, body = c.do("PUT", "/api/admin/company-info", map[string]interface{}{
		"fullName": "朗汇机电设备有限公司", "mpOrgTagline": strings.Repeat("长", 41),
	}, adminToken)
	require.EqualValues(t, 1, body["code"])
	_, body = c.do("GET", "/api/company", nil, "")
	require.Equal(t, "朗汇官方商务名片门户", body["data"].(map[string]interface{})["orgTagline"])

	// 清空即回落默认文案
	_, body = c.do("PUT", "/api/admin/company-info", map[string]interface{}{
		"fullName": "朗汇机电设备有限公司", "mpOrgTagline": "",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/company", nil, "")
	require.Equal(t, model.DefaultMPOrgTagline, body["data"].(map[string]interface{})["orgTagline"])
}
