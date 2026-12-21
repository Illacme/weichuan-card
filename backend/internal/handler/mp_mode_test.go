package handler

import (
	"os"
	"strings"
	"testing"

	"weichuan/internal/config"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

func TestNormalizeMPMode(t *testing.T) {
	v, ok := normalizeMPMode("")
	require.True(t, ok)
	require.Equal(t, MPModePlatform, v, "空值按缺省平台版")

	v, ok = normalizeMPMode(" INDEPENDENT ")
	require.True(t, ok)
	require.Equal(t, MPModeIndependent, v, "大小写与首尾空白都应规整")

	_, ok = normalizeMPMode("unknown")
	require.False(t, ok, "未知形态不能原样落库")
}

// 模式守门：平台版企业不该有凭据/版本能力；切回平台版必须显式确认清理凭据。
func TestMPModeGuardsWrites(t *testing.T) {
	db := newSeedDB(t)
	require.NoError(t, db.Create(&model.Company{ID: 2, Name: "平台版", Status: "enabled", MPMode: MPModePlatform}).Error)
	require.NoError(t, db.Create(&model.Company{ID: 3, Name: "独立版", Status: "enabled", MPMode: MPModeIndependent}).Error)

	uploadDir, err := os.MkdirTemp("", "weichuan-mpmode-")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(uploadDir) })
	cfg := config.Config{
		UploadDir: uploadDir, UploadBaseURL: "http://final", StorageDriver: "local",
		JWTKey: "test-jwt-key", AdminUser: "admin", AdminPass: "admin123456",
		WXAppID: "wx-global", WXAppSecret: "global-secret",
	}
	r := buildEngine(t, db, cfg, fakeUploader{}, &fakeRefresher{})
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 平台版：凭据写入被拒（前端已隐藏入口，这里防直接调接口绕过）
	_, body := c.do("PUT", "/api/admin/companies/2/wechat", map[string]any{
		"appId": "wx-platform-should-not-have", "appSecret": "x",
	}, adminToken)
	require.EqualValues(t, 1, body["code"])
	require.True(t, strings.Contains(body["msg"].(string), "平台统一版"))

	// 独立版：凭据写入正常
	_, body = c.do("PUT", "/api/admin/companies/3/wechat", map[string]any{
		"appId": "wx-own-3", "appSecret": "secret-3",
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	allowed, _ := releaseAllowed(db, 3)
	require.True(t, allowed)

	// 切回平台版：没确认清理凭据时拒绝，带确认后删除凭据并生效
	_, body = c.do("PUT", "/api/admin/companies/3/mp-mode", map[string]any{"mpMode": "platform"}, adminToken)
	require.EqualValues(t, 1, body["code"])
	_, body = c.do("PUT", "/api/admin/companies/3/mp-mode", map[string]any{
		"mpMode": "platform", "clearCredentials": true,
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "响应：%v", body)
	require.False(t, wxCredentialsConfigured(db, 3))
	allowed, msg := releaseAllowed(db, 3)
	require.False(t, allowed)
	require.Contains(t, msg, "平台统一版")

	// 再切回独立版：版本发布能力随之恢复
	_, body = c.do("PUT", "/api/admin/companies/3/mp-mode", map[string]any{"mpMode": "independent"}, adminToken)
	require.EqualValues(t, 0, body["code"])
	allowed, _ = releaseAllowed(db, 3)
	require.True(t, allowed)
}

func TestCompanyListExposesMPMode(t *testing.T) {
	db := newSeedDB(t)
	require.NoError(t, db.Create(&model.Company{ID: 2, Name: "独立版", Status: "enabled", MPMode: MPModeIndependent}).Error)

	uploadDir, err := os.MkdirTemp("", "weichuan-mpmode-list-")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(uploadDir) })
	cfg := config.Config{
		UploadDir: uploadDir, UploadBaseURL: "http://final", StorageDriver: "local",
		JWTKey: "test-jwt-key", AdminUser: "admin", AdminPass: "admin123456",
	}
	r := buildEngine(t, db, cfg, fakeUploader{}, &fakeRefresher{})
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	_, body := c.do("GET", "/api/admin/companies", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	data := body["data"].([]any)
	modes := map[float64]string{}
	for _, raw := range data {
		row := raw.(map[string]any)
		modes[row["id"].(float64)] = row["mpMode"].(string)
	}
	require.Equal(t, MPModeIndependent, modes[2], "这里建的 2 号企业应为独立版")
	require.Equal(t, MPModePlatform, modes[1], "旧企业字段为空时列表也应回显 platform")
}
