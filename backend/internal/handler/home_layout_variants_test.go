package handler

import (
	"encoding/json"
	"net/http/httptest"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 风格系统 v2 第 1 期：layout_variants 的读/下发管道。
//
// 本期刻意不做后台写入口（设计文档 §14.5：第二期才开放单模块选择），所以这批测试守的是
// 一条「端上先行、数据后补」的管道不会变成半接线或静默故障：
//  1. 存量行 / 空值 → 公开接口下发空 map {}，端上不挂 .mv-*，视觉零突变；
//  2. 库里有合法组合 → 两条接口都下发已解析的变体（端上据此挂类）；
//  3. 脏值（绕过后台改库）→ 回落空 map，不为一条装饰性坏数据牺牲整页可用性；
//  4. 后台回显与公开接口同源；PUT 不提交该字段时不得把它冲成空（第 2 期直接接上）。
func TestHomeLayoutVariantsPipeline(t *testing.T) {
	r, db := dbWriteEngine(t)
	c := newTestClient(r, t)
	tok := loginAdmin(t, c)

	publicGet := func() map[string]interface{} {
		t.Helper()
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest("GET", "/api/home-layout", nil))
		var body map[string]interface{}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		require.EqualValues(t, 0, body["code"], "公开配置失败：%v", body)
		return body
	}
	adminGet := func() map[string]interface{} {
		t.Helper()
		_, body := c.do("GET", "/api/admin/home-layout", nil, tok)
		require.EqualValues(t, 0, body["code"], "后台回显失败：%v", body)
		return body["data"].(map[string]interface{})
	}
	setRaw := func(raw string) {
		t.Helper()
		// 测试库是空表，先确保 company_id=1 有行——Updates 对不存在的行静默 no-op，
		// 否则下面的断言全在拿空行做假验证。
		var hl model.HomeLayout
		if db.Where("company_id = ?", 1).First(&hl).Error != nil {
			require.NoError(t, db.Create(&model.HomeLayout{CompanyID: 1,
				Order: `["achievement","service"]`}).Error)
		}
		require.NoError(t, db.Model(&model.HomeLayout{}).
			Where("company_id = ?", 1).
			Update("layout_variants", raw).Error)
	}

	t.Run("空值与缺列都下发空 map（零突变）", func(t *testing.T) {
		for _, raw := range []string{"", "   ", "null", "{}"} {
			setRaw(raw)
			pub := publicGet()
			m, ok := pub["layoutVariants"].(map[string]interface{})
			require.True(t, ok, "公开接口必须下发 layoutVariants 对象：%v", pub)
			require.Empty(t, m, "raw=%q 时应为空组合，端上零突变", raw)
		}
	})

	t.Run("合法组合在公开与后台接口一致下发", func(t *testing.T) {
		const raw = `{"hero":"sidebar","services":"icon-grid"}`
		setRaw(raw)
		want := map[string]interface{}{"hero": "sidebar", "services": "icon-grid"}
		require.Equal(t, want, publicGet()["layoutVariants"])
		require.Equal(t, want, adminGet()["layoutVariants"])
	})

	t.Run("脏值回落空 map 且不打不开页", func(t *testing.T) {
		for _, raw := range []string{`{"hero":"bogus"}`, `{"ghost":"default"}`, `not-json`, `[]`} {
			setRaw(raw)
			m, ok := publicGet()["layoutVariants"].(map[string]interface{})
			require.True(t, ok, "raw=%q 仍须是对象", raw)
			require.Empty(t, m, "脏值 raw=%q 应回落空组合", raw)
		}
	})

	t.Run("PUT 不提交该字段时不得冲掉库值", func(t *testing.T) {
		const raw = `{"hero":"portrait"}`
		setRaw(raw)
		// 只提交板块顺序这一页签的字段，不能把另一页签的变体组合冲成空。
		_, body := c.do("PUT", "/api/admin/home-layout",
			map[string]any{"order": []string{"service", "achievement"}}, tok)
		require.EqualValues(t, 0, body["code"], "保存失败：%v", body)
		var hl model.HomeLayout
		require.NoError(t, db.First(&hl, "company_id = ?", 1).Error)
		require.Equal(t, raw, hl.LayoutVariants, "PUT 未提交变体时不得改动该列")
	})

	t.Run("第 2 期：PUT 写入合法变体、公开接口可见、版本递增", func(t *testing.T) {
		setRaw("")
		var before model.HomeLayout
		require.NoError(t, db.First(&before, "company_id = ?", 1).Error)
		_, body := c.do("PUT", "/api/admin/home-layout",
			map[string]any{
				"styleId":        "default",
				"layoutVariants": map[string]string{"hero": "sidebar", "services": "cards"},
			}, tok)
		require.EqualValues(t, 0, body["code"], "保存失败：%v", body)
		var after model.HomeLayout
		require.NoError(t, db.First(&after, "company_id = ?", 1).Error)
		require.JSONEq(t, `{"hero":"sidebar","services":"cards"}`, after.LayoutVariants)
		require.Greater(t, after.ConfigVersion, before.ConfigVersion, "变体保存须递增版本，端上才会重拉")
		// 公开接口拿到已解析的组合
		require.Equal(t, map[string]interface{}{"hero": "sidebar", "services": "cards"},
			publicGet()["layoutVariants"])
	})

	t.Run("第 2 期：非法变体整单拒绝，不写库", func(t *testing.T) {
		setRaw(`{"hero":"portrait"}`)
		for _, bad := range []map[string]string{
			{"hero": "bogus"},    // 非法变体
			{"hero": "minimal"},  // 第 2 期收敛后已移除
			{"lead": "bottom"},   // lead 只留 default
			{"ghost": "sidebar"}, // 未知模块
		} {
			_, body := c.do("PUT", "/api/admin/home-layout",
				map[string]any{"layoutVariants": bad}, tok)
			require.EqualValues(t, 1, body["code"], "非法组合 %v 应拒绝", bad)
		}
		var hl model.HomeLayout
		require.NoError(t, db.First(&hl, "company_id = ?", 1).Error)
		require.Equal(t, `{"hero":"portrait"}`, hl.LayoutVariants, "非法请求不得改动库值")
	})

	t.Run("第 2 期：显式空对象清空覆盖", func(t *testing.T) {
		setRaw(`{"hero":"sidebar"}`)
		_, body := c.do("PUT", "/api/admin/home-layout",
			map[string]any{"layoutVariants": map[string]string{}}, tok)
		require.EqualValues(t, 0, body["code"], "保存失败：%v", body)
		var hl model.HomeLayout
		require.NoError(t, db.First(&hl, "company_id = ?", 1).Error)
		require.Empty(t, hl.LayoutVariants, "显式空对象应清空为空串（与第 1 期缺省口径一致）")
		require.Empty(t, publicGet()["layoutVariants"], "清空后公开接口回落空组合")
	})
}
