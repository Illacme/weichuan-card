package handler

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// 风格预设只读接口守门（第 0 期合同层）：
//   - 企业管理员能读到预设清单与变体白名单，且 enabled=false（端上未渲染，不能让用户以为现在能选）；
//   - 数据与 internal/stylepreset 同源，不在 handler 里另写一份；
//   - 未登录 401，防止把「未来能力」暴露到公开面。
func TestStylePresetsReadOnly(t *testing.T) {
	r, _ := setupSQLiteEngineWithDB(t)
	admin := newTestClient(r, t)
	loginAdmin(t, admin)

	_, body := admin.doWithCookie("GET", "/api/admin/mp-style-presets", nil)
	require.EqualValues(t, 0, body["code"], "应能读到预设清单：%v", body["msg"])
	data := body["data"].(map[string]interface{})

	require.Equal(t, false, data["enabled"], "第 0 期端上未渲染，enabled 必须恒 false")

	presets := data["presets"].([]interface{})
	require.NotEmpty(t, presets, "至少要有兼容预设")
	first := presets[0].(map[string]interface{})
	require.Equal(t, "compat-default", first["id"], "兼容预设排第一，顺序稳定")
	require.Equal(t, "default", first["legacyStyleId"])
	require.Empty(t, first["variants"], "兼容预设是空组合：沿用旧版式")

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
