package handler

// 平台门户首页的守门（方向 2 + 3）：
//   - 企业入口列表只放「平台后台勾白名单」的企业，不把正式站那 100 个空占位企业漏出去；
//   - 公开接口只回四个白名单字段，不泄露 login_code / status / 管理员等；
//   - 白名单里填不存在 / 停用的企业，保存时就被拒——否则门户点进去全是空页。
//   - 平台介绍文案通过公开设置下发，运营改文案不用重发小程序。

import (
	"net/http"
	"testing"

	"weichuan/internal/model"
	"weichuan/internal/setting"

	"github.com/stretchr/testify/require"
)

func TestPortalCompaniesWhitelist(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)

	require.NoError(t, db.Create(&model.Company{ID: 2, Name: "甲公司", ShortName: "甲", Status: "enabled", MPMode: MPModePlatform}).Error)
	require.NoError(t, db.Create(&model.Company{ID: 3, Name: "乙公司", ShortName: "乙", Status: "disabled", MPMode: MPModePlatform}).Error)
	// 门户的 shortName / logo 与 /api/company 同源，取自 company_info 而非 company
	require.NoError(t, db.Create(&model.CompanyInfo{CompanyID: 2, ShortName: "甲", FullName: "甲公司"}).Error)

	// 1) 白名单未配 → 空列表（不是回落缺省租户，更不能列全部企业）
	code, body := c.do("GET", "/api/public/portal-companies", nil, "")
	require.Equal(t, http.StatusOK, code)
	require.EqualValues(t, 0, body["code"])
	require.Empty(t, body["data"], "未配白名单时不应列出任何企业：%v", body)

	// 2) 白名单里混入停用企业 → 保存被拒
	_, body = c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_ids": "2,3"}, admin)
	require.EqualValues(t, 1, body["code"], "停用企业不能进白名单：%v", body)
	require.Contains(t, body["msg"], "停用")

	// 3) 白名单里混入不存在的企业 → 保存被拒
	_, body = c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_ids": "2,999"}, admin)
	require.EqualValues(t, 1, body["code"], "不存在企业不能进白名单：%v", body)

	// 4) 合法白名单：带空格也归一化，只列白名单内且启用的企业
	_, body = c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_ids": " 2 , 2 "}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)

	code, body = c.do("GET", "/api/public/portal-companies", nil, "")
	require.Equal(t, http.StatusOK, code)
	require.EqualValues(t, 0, body["code"])
	list, ok := body["data"].([]interface{})
	require.True(t, ok, "data 应为数组：%v", body)
	require.Len(t, list, 1, "重复 ID 应去重，停用/未入白名单的企业不应出现")
	row := list[0].(map[string]interface{})
	require.EqualValues(t, 2, row["id"])
	require.Equal(t, "甲公司", row["name"])
	require.Equal(t, "甲", row["shortName"])

	// 字段白名单：这四个键是门户卡片真正要用的，其余一律不许出现
	require.ElementsMatch(t, []string{"id", "name", "shortName", "logo"}, keysOfMap(row))
	for _, k := range []string{"loginCode", "status", "mpMode", "industryPackCode"} {
		_, leaked := row[k]
		require.False(t, leaked, "公开接口泄露了 %s", k)
	}
}

func TestPortalCompanyIDsValidation(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)

	for _, bad := range []string{"abc", "2,x", "-1", "0", "2,,3", "1.5"} {
		_, body := c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_ids": bad}, admin)
		require.EqualValues(t, 1, body["code"], "非法白名单 %q 应被拒：%v", bad, body)
	}
	// 清空 = 门户不显示企业入口，合法
	require.NoError(t, setting.Upsert("portal_company_ids", ""))
}

func TestPortalIntroPublicSetting(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)

	_, body := c.do("GET", "/api/public/settings", nil, "")
	require.EqualValues(t, 0, body["code"])
	pub := body["data"].(map[string]interface{})
	v, present := pub["portal_intro_desc"]
	require.True(t, present, "门户介绍文案应随公开设置下发：%v", pub)
	require.Equal(t, "", v, "缺省介绍文案为空，端上自有兜底")
}

func keysOfMap(m map[string]interface{}) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}
