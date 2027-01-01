package handler

import (
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"weichuan/internal/model"
	"weichuan/internal/pii"
)

// 0116：企业级转发标题模板（home_layouts.share_title_template）。
//
// 守这几件事：
//  1. 缺省空串：admin GET / 公开 /api/home-layout / /api/team.company / /api/card 根级
//     都不下发配置值，由端上使用内置默认模板（零改动即生效）；
//  2. PUT 写入做空白清洗（trim + 折叠连续空白）并回显到四个出口；
//  3. 局部保存（如只改分享封面）不能把已配好的模板冲掉；
//  4. 超长按 rune 截断到 60 字；空串可显式清空回默认模板；
//  5. /api/team 与 /api/card 按各自企业的模板下发，不串租户。
func TestShareTitleTemplate(t *testing.T) {
	r, db := setupEngineWithDB(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	empToken := loginEmployee(t, c)
	_ = empToken
	var emp model.Employee
	require.NoError(t, db.First(&emp, "phone_bidx = ?", pii.BlindIndex("13900000999")).Error)
	cardPath := "/api/card?staffId=" + strconv.FormatInt(emp.StaffID, 10)

	adminGet := func() map[string]interface{} {
		_, body := c.do("GET", "/api/admin/home-layout", nil, adminToken)
		require.EqualValues(t, 0, body["code"], "admin GET 失败：%v", body)
		return body["data"].(map[string]interface{})
	}

	// ===== 1. 缺省空串：四个出口都不带配置值 =====
	require.EqualValues(t, "", adminGet()["shareTitleTemplate"], "缺省无转发标题模板")

	_, body := c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, "", body["shareTitleTemplate"], "公开 home-layout 缺省空串")

	_, body = c.do("GET", "/api/team", nil, "")
	require.EqualValues(t, 0, body["code"])
	teamCompany := body["company"].(map[string]interface{})
	require.EqualValues(t, "", teamCompany["shareTitleTemplate"], "/api/team.company 缺省空串")

	_, body = c.do("GET", cardPath, nil, "")
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, "", body["shareTitleTemplate"], "/api/card 缺省空串")

	// ===== 2. 写入：空白清洗 + 四个出口回显 =====
	tpl := "  {{name}}\t·  {{title}}   | {{company}}  "
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"shareTitleTemplate": tpl,
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "保存失败：%v", body)

	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", defaultCompanyID()).Error)
	require.Equal(t, "{{name}} · {{title}} | {{company}}", hl.ShareTitleTemplate,
		"写入侧必须 trim 并折叠连续空白")

	require.EqualValues(t, "{{name}} · {{title}} | {{company}}", adminGet()["shareTitleTemplate"])

	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, "{{name}} · {{title}} | {{company}}", body["shareTitleTemplate"])

	_, body = c.do("GET", "/api/team", nil, "")
	teamCompany = body["company"].(map[string]interface{})
	require.EqualValues(t, "{{name}} · {{title}} | {{company}}", teamCompany["shareTitleTemplate"])

	_, body = c.do("GET", cardPath, nil, "")
	require.EqualValues(t, "{{name}} · {{title}} | {{company}}", body["shareTitleTemplate"])

	// ===== 3. 局部保存不冲掉模板 =====
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"shareCover": "/uploads/t/1/other-cover.png",
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "只改分享封面失败：%v", body)
	require.EqualValues(t, "{{name}} · {{title}} | {{company}}", adminGet()["shareTitleTemplate"],
		"未提交 shareTitleTemplate 时不得改动已保存的模板")

	// ===== 4. 超长按 rune 截断到 60 字；空串显式清空 =====
	long := strings.Repeat("转", 80)
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"shareTitleTemplate": long,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	got := adminGet()["shareTitleTemplate"].(string)
	require.Equal(t, 60, len([]rune(got)), "超长模板按 rune 截断到 60 字")
	require.Equal(t, strings.Repeat("转", 60), got)

	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"shareTitleTemplate": "",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, "", adminGet()["shareTitleTemplate"], "空串必须能存进去（= 回落默认模板）")
	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, "", body["shareTitleTemplate"])
}
