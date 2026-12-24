package handler

import (
	"encoding/json"
	"net/http/httptest"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 0092：弹码入口标识样式（corner/dot/pill/none）与弹层背景（classic/brand/frost/ink）。
// 守四类故障：
//  1. 新租户缺省必须等于 0090 既有观感（corner / classic），存量零突变；
//  2. 写入侧必须归一非法值，绕过后台直接塞脏值不能把端上样式打坏；
//  3. 指针语义：只提交其中一项不得冲掉另一项，也不得冲掉 showCardCodeEntry=false；
//  4. 后台 GET 与公开 GET 必须逐项一致，否则后台选了样式而小程序永远不变。
func TestCardCodeStyles(t *testing.T) {
	r, _ := dbWriteEngine(t)
	c := newTestClient(r, t)
	tok := loginAdmin(t, c)

	adminGet := func() map[string]interface{} {
		t.Helper()
		_, body := c.do("GET", "/api/admin/home-layout", nil, tok)
		require.EqualValues(t, 0, body["code"])
		return body["data"].(map[string]interface{})
	}
	publicGet := func() map[string]interface{} {
		t.Helper()
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest("GET", "/api/home-layout", nil))
		var body map[string]interface{}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		require.EqualValues(t, 0, body["code"])
		return body
	}

	// 缺省 = 0090 既有观感
	require.Equal(t, "corner", adminGet()["cardCodeBadgeStyle"])
	require.Equal(t, "classic", adminGet()["codeModalStyle"])
	require.Equal(t, "corner", publicGet()["cardCodeBadgeStyle"])
	require.Equal(t, "classic", publicGet()["codeModalStyle"])

	// 四档标识 × 四档弹层背景，后台与公开接口逐项对齐
	badges := []string{"corner", "dot", "pill", "none"}
	modals := []string{"classic", "brand", "frost", "ink"}
	for _, badge := range badges {
		for _, modal := range modals {
			_, body := c.do("PUT", "/api/admin/home-layout", map[string]any{
				"cardCodeBadgeStyle": badge,
				"codeModalStyle":     modal,
			}, tok)
			require.EqualValues(t, 0, body["code"], "保存失败：%v", body)
			ad, pub := adminGet(), publicGet()
			require.Equal(t, badge, ad["cardCodeBadgeStyle"])
			require.Equal(t, modal, ad["codeModalStyle"])
			require.Equal(t, badge, pub["cardCodeBadgeStyle"], "公开接口漏下发标识样式")
			require.Equal(t, modal, pub["codeModalStyle"], "公开接口漏下发弹层背景")
		}
	}

	// 非法值归一，不把端上打坏
	_, body := c.do("PUT", "/api/admin/home-layout", map[string]any{
		"cardCodeBadgeStyle": "evil",
		"codeModalStyle":     "dark",
	}, tok)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, model.DefaultCardCodeBadge, publicGet()["cardCodeBadgeStyle"])
	require.Equal(t, model.DefaultCodeModal, publicGet()["codeModalStyle"])

	// 指针语义：关闭弹码后只改样式，不得把开关冲回 true
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]any{
		"showCardCodeEntry":  false,
		"cardCodeBadgeStyle": "none",
	}, tok)
	require.EqualValues(t, 0, body["code"])
	pub := publicGet()
	require.Equal(t, false, pub["showCardCodeEntry"])
	require.Equal(t, "none", pub["cardCodeBadgeStyle"])
	require.Equal(t, "classic", pub["codeModalStyle"], "局部更新不得冲掉另一项样式")
}
