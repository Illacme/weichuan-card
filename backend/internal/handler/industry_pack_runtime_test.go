package handler

// 行业包运行时启用/停用守门。
//
// 守住三件事：
//   - 判据唯一：缺覆盖行跟随清单、退役包不能被开关复活、别的包的覆盖不影响本包；
//   - 覆盖行真的落库（gorm 的 false 零值必须显式写，不能「看着成功、库里没变」）；
//   - 四处选用入口全部拦截：开通 / 首次绑定 / 换包 / 升级，缺一处就会出现
//     「后台已停用、运营还能选到」的半接线；启用后全部恢复。
// 已开通企业不受影响：本测试不碰租户配置，只验证「把包套到企业上」的入口。

import (
	"fmt"
	"testing"

	"weichuan/internal/audit"
	"weichuan/internal/industrypack"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

func TestPackRuntimeEnabledJudgement(t *testing.T) {
	stable := &industrypack.Pack{Code: "p", Status: industrypack.StatusStable}
	retired := &industrypack.Pack{Code: "p", Status: industrypack.StatusDeprecated}

	require.True(t, packRuntimeEnabled(stable, nil), "未配置覆盖时跟随清单 status")
	require.False(t, packRuntimeEnabled(stable, map[string]bool{"p": false}), "后台停用应生效")
	require.True(t, packRuntimeEnabled(stable, map[string]bool{"p": true}), "显式启用应生效")
	require.True(t, packRuntimeEnabled(stable, map[string]bool{"other": false}), "别的包的覆盖不能串味")
	require.False(t, packRuntimeEnabled(retired, map[string]bool{"p": true}), "退役包不能靠开关复活")
	require.False(t, packRuntimeEnabled(retired, nil), "未覆盖的退役包同样不可用")
}

func TestIndustryPackStatusControl(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	statusPath := "/api/admin/industry-packs/" + pack.Code + "/status"

	packRow := func() map[string]interface{} {
		t.Helper()
		_, body := plat.doWithCookie("GET", "/api/admin/industry-packs", nil)
		require.EqualValues(t, 0, body["code"], "%v", body["msg"])
		for _, raw := range body["data"].([]interface{}) {
			m := raw.(map[string]interface{})
			if m["code"] == pack.Code {
				return m
			}
		}
		t.Fatalf("列表里找不到包 %s", pack.Code)
		return nil
	}
	require.EqualValues(t, true, packRow()["runtimeEnabled"], "默认应跟随清单可用")
	require.EqualValues(t, false, packRow()["runtimeOverride"], "默认没有覆盖行")

	// 缺 enabled 必须拒绝：bool 零值分不清「没传」和「明确传 false」。
	_, body := plat.doWithCookie("POST", statusPath, map[string]interface{}{})
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "明确指定")

	_, body = plat.doWithCookie("POST", statusPath, map[string]interface{}{"enabled": false})
	require.EqualValues(t, 0, body["code"], "停用应成功：%v", body["msg"])
	row := packRow()
	require.EqualValues(t, false, row["runtimeEnabled"], "列表要反映停用")
	require.EqualValues(t, true, row["runtimeOverride"], "列表要标出这是显式覆盖")

	// 详情与列表同源：只在一处接线会让刷新单个包显示另一个状态。
	_, body = plat.doWithCookie("GET", "/api/admin/industry-packs/"+pack.Code, nil)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, false, body["data"].(map[string]interface{})["runtimeEnabled"])

	var setting model.IndustryPackSetting
	require.NoError(t, db.Where("code = ?", pack.Code).First(&setting).Error)
	require.False(t, setting.Enabled, "覆盖行必须真的写成 false，不能被 gorm 零值跳过")

	// 四处选用入口逐个验证。换包 / 升级先给企业绑上另一个包并造一个旧版本记账号。
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "停用包测试企业", "seedCategories": false,
	}))
	_, body = plat.doWithCookie("POST", bindPath(cid), map[string]interface{}{"industryPackCode": pack.Code})
	require.EqualValues(t, 1, body["code"], "停用后不能绑定")
	require.Contains(t, body["msg"], "已被后台停用")

	_, body = plat.doWithCookie("POST", "/api/admin/companies", map[string]interface{}{
		"name": "停用包开通测试", "industryPackCode": pack.Code,
	})
	require.EqualValues(t, 1, body["code"], "停用后不能按包开通")
	require.Contains(t, body["msg"], "已被后台停用")

	_, body = plat.doWithCookie("POST", bindPath(cid), map[string]interface{}{"industryPackCode": dealerPackCode})
	require.EqualValues(t, 0, body["code"], "换个未停用的包应正常：%v", body["msg"])
	_, body = plat.doWithCookie("POST", fmt.Sprintf("/api/admin/companies/%d/industry-pack/switch-preview", cid),
		map[string]interface{}{"industryPackCode": pack.Code})
	require.EqualValues(t, 1, body["code"], "停用后不能换包")
	require.Contains(t, body["msg"], "已被后台停用")

	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid).Updates(map[string]any{
		"industry_pack_code": pack.Code, "industry_pack_version": "0.0.1",
	}).Error)
	_, body = plat.doWithCookie("POST", fmt.Sprintf("/api/admin/companies/%d/industry-pack/preview", cid), nil)
	require.EqualValues(t, 1, body["code"], "停用后不能升级")
	require.Contains(t, body["msg"], "已被后台停用")

	var auditCount int64
	require.NoError(t, db.Model(&model.AuditLog{}).Where("action = ?", audit.ActionIndustryPackStatus).Count(&auditCount).Error)
	require.EqualValues(t, 1, auditCount, "停用动作要留痕，失败尝试不该重复记")

	// 恢复启用：四处入口同时恢复，覆盖行显式为 true。
	_, body = plat.doWithCookie("POST", statusPath, map[string]interface{}{"enabled": true})
	require.EqualValues(t, 0, body["code"], "启用应成功：%v", body["msg"])
	require.NoError(t, db.Where("code = ?", pack.Code).First(&setting).Error)
	require.True(t, setting.Enabled)
	_, err = checkPackUsable(db, func(string) bool { return true }, pack.Code)
	require.NoError(t, err, "启用后准入应恢复")
	row = packRow()
	require.EqualValues(t, true, row["runtimeEnabled"])
	require.EqualValues(t, true, row["runtimeOverride"])

	// 不认识的包不能靠开关造出一个可用资产。
	_, body = plat.doWithCookie("POST", "/api/admin/industry-packs/no-such-pack/status", map[string]interface{}{"enabled": false})
	require.EqualValues(t, 1, body["code"])
}
