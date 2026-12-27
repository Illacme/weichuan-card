package handler

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// 风格预设只读接口守门：
//   - 企业管理员能读到预设清单与变体白名单，enabled=true（整套预设一键套用已开放）；
//   - 至少三套非空 variants 的可套用预设，compat-* 仍在最前且空组合（零突变基线）；
//   - 数据与 internal/stylepreset 同源，不在 handler 里另写一份；
//   - 未登录 401，防止把预设清单暴露到公开面。
func TestStylePresetsReadOnly(t *testing.T) {
	r, _ := setupSQLiteEngineWithDB(t)
	admin := newTestClient(r, t)
	loginAdmin(t, admin)

	_, body := admin.doWithCookie("GET", "/api/admin/mp-style-presets", nil)
	require.EqualValues(t, 0, body["code"], "应能读到预设清单：%v", body["msg"])
	data := body["data"].(map[string]interface{})

	require.Equal(t, true, data["enabled"], "整套预设一键套用已开放，enabled 必须为 true")

	presets := data["presets"].([]interface{})
	require.NotEmpty(t, presets, "至少要有兼容预设")
	first := presets[0].(map[string]interface{})
	require.Equal(t, "compat-default", first["id"], "兼容预设排第一，顺序稳定")
	require.Equal(t, "default", first["legacyStyleId"])
	require.Empty(t, first["variants"], "兼容预设是空组合：沿用旧版式")

	applyable := 0
	for _, raw := range presets {
		p := raw.(map[string]interface{})
		if p["legacyStyleId"] == nil || p["legacyStyleId"] == "" {
			require.NotEmpty(t, p["variants"], "可套用预设 %v 必须带非空变体组合", p["id"])
			applyable++
		}
	}
	require.GreaterOrEqual(t, applyable, 3, "至少三套可一键套用的成套预设")

	variants := data["variants"].([]interface{})
	require.Len(t, variants, 5, "5 个模块各有一组变体白名单")
	modules := map[string]bool{}
	for _, v := range variants {
		item := v.(map[string]interface{})
		modules[item["module"].(string)] = true
		require.NotEmpty(t, item["variants"], "每个模块都要有变体白名单")
	}
	for _, want := range []string{"hero", "profile", "achievements", "services", "lead"} {
		require.True(t, modules[want], "缺模块 %s 的变体定义", want)
	}
}

func TestStylePresetsRequireAuth(t *testing.T) {
	r, _ := setupSQLiteEngineWithDB(t)
	anon := newTestClient(r, t)
	_, body := anon.do("GET", "/api/admin/mp-style-presets", nil, "")
	require.EqualValues(t, 401, body["code"], "未登录不得读预设清单")
}
