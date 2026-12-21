package handler

import (
	"strconv"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 缺省租户从环境变量覆盖，默认 1（第一期朗汇）；正式站克隆成 101 后设 101。
// 这条量尺盯住：配置写错不能把公开接口打到不存在的企业。
func TestDefaultCompanyIDFromEnv(t *testing.T) {
	t.Run("未设置回落 1", func(t *testing.T) {
		t.Setenv("DEFAULT_COMPANY_ID", "")
		require.EqualValues(t, 1, defaultCompanyID())
	})
	t.Run("合法正整数生效", func(t *testing.T) {
		t.Setenv("DEFAULT_COMPANY_ID", "101")
		require.EqualValues(t, 101, defaultCompanyID())
	})
	t.Run("带空白也能解析", func(t *testing.T) {
		t.Setenv("DEFAULT_COMPANY_ID", "  101  ")
		require.EqualValues(t, 101, defaultCompanyID())
	})
	t.Run("零和负数回落 1", func(t *testing.T) {
		t.Setenv("DEFAULT_COMPANY_ID", "0")
		require.EqualValues(t, 1, defaultCompanyID())
		t.Setenv("DEFAULT_COMPANY_ID", "-3")
		require.EqualValues(t, 1, defaultCompanyID())
	})
	t.Run("非数字回落 1", func(t *testing.T) {
		t.Setenv("DEFAULT_COMPANY_ID", "abc")
		require.EqualValues(t, 1, defaultCompanyID())
	})
}

// 缺省租户后台可配（用户 2026-12-21 明确要求）：过去它只是部署侧的
// DEFAULT_COMPANY_ID，运营在「系统设置」里找不到入口，换缺省企业要登服务器
// 改 runtime.env 再重启。这里钉死语义：
//   - 后台显式设置（存在且启用的企业）优先于部署配置，改完立即生效；
//   - 后台留空 = 未在界面设置，回退部署配置（正式站仍可用 env=101 平滑升级）；
//   - 填了不存在 / 停用的企业在保存时就被拒，不把公开接口打到空租户。
func TestDefaultCompanyIDFromSetting(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	var seeded model.Company
	require.NoError(t, db.First(&seeded, 1).Error)
	require.Equal(t, "enabled", seeded.Status, "夹具企业应为启用态")

	alt := model.Company{Name: "缺省租户测试企业", ShortName: "测试租户", Status: "enabled"}
	require.NoError(t, db.Create(&alt).Error)

	// env 值就是 seed 的那家企业；「后台留空」时应回到它。
	t.Setenv("DEFAULT_COMPANY_ID", "1")

	// 1) seed 缺省为空串 → 回退部署配置
	require.EqualValues(t, 1, defaultCompanyID())

	// 2) 后台设为另一家 → 立即覆盖 env，无需重启
	_, body := c.do("PUT", "/api/admin/settings", map[string]string{
		"default_company_id": strconv.FormatInt(alt.ID, 10),
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "保存应成功，msg=%v", body["msg"])
	require.EqualValues(t, alt.ID, defaultCompanyID(), "后台设置必须优先于 env")

	// 3) 清空 → 重新回退部署配置
	_, body = c.do("PUT", "/api/admin/settings", map[string]string{"default_company_id": ""}, adminToken)
	require.EqualValues(t, 0, body["code"], "清空应成功，msg=%v", body["msg"])
	require.EqualValues(t, 1, defaultCompanyID(), "清空后应回退 env")
}

// TestDefaultCompanyIDSettingValidation 缺省租户填错会直接让所有裸启动的小程序
// 落到空企业（比「配置没生效」更隐蔽：接口 200，只是内容全空），故必须在保存时拦住。
func TestDefaultCompanyIDSettingValidation(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	for _, bad := range []string{"0", "-1", "abc", "999999"} {
		_, body := c.do("PUT", "/api/admin/settings", map[string]string{"default_company_id": bad}, adminToken)
		require.EqualValues(t, 1, body["code"], "非法值 %q 应被拒：%v", bad, body)
	}

	// 停用企业同样不能当缺省租户
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", 1).Update("status", "disabled").Error)
	_, body := c.do("PUT", "/api/admin/settings", map[string]string{"default_company_id": "1"}, adminToken)
	require.EqualValues(t, 1, body["code"], "停用企业应被拒：%v", body)
}
