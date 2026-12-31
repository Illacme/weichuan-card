package handler

import (
	"fmt"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 门户员工名片墙开关（0094）：admin GET/PUT ↔ 公开 GET /api/home-layout ↔ /api/team 全链路。
//
// 守的是「后台关掉员工名片墙、门户或 /api/team 仍把员工名单吐出去」这类半接线故障，
// 以及「只改风格的保存把客户关掉的开关冲回缺省」这类指针语义回归。
func TestShowTeamWallRoundTrip(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	anon := newTestClient(r, t)

	// 给 1 号企业造一位员工，让「墙上有名单」这件事可被证明。
	_, body := c.do("POST", "/api/admin/employees", map[string]interface{}{
		"name": "张员工", "phone": "13900000011", "title": "销售经理",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	staffID := int64(body["staffId"].(float64))

	// 1. 缺省开启：两个 home-layout 端点与 /api/team 都报 true，且员工名单可见。
	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	require.EqualValues(t, true, body["data"].(map[string]interface{})["showTeamWall"])
	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, true, body["showTeamWall"])
	_, body = anon.do("GET", "/api/team?companyId=1", nil, "")
	require.EqualValues(t, true, body["showTeamWall"])
	require.Len(t, body["data"].([]interface{}), 1, "缺省应在门户展示员工名单")

	// 2. 显式关闭：开关只管「企业门户页底部员工宫格」的露出（company-card 按
	// showTeamWall 收起整块），/api/team 仍照常下发名单——小程序「我的 → 团队成员」
	// 由员工级授权控制，不能因门户关闭把已授权员工拦成空白页。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"showTeamWall": false,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	require.EqualValues(t, false, body["data"].(map[string]interface{})["showTeamWall"])
	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, false, body["showTeamWall"])

	_, body = anon.do("GET", "/api/team?companyId=1", nil, "")
	require.EqualValues(t, false, body["showTeamWall"], "门户宫格开关关闭")
	require.Len(t, body["data"].([]interface{}), 1, "开关不拦名单：团队成员页仍要能展示全员")
	require.EqualValues(t, 1, body["total"])
	comp, ok := body["company"].(map[string]interface{})
	require.True(t, ok, "企业门面字段必须照常下发")
	for _, key := range []string{"tel", "address", "introText", "video"} {
		require.Contains(t, comp, key)
	}

	// 3. 指针语义：只提交风格的保存不能把客户关掉的开关重新打开。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"styleId": "ink",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = anon.do("GET", "/api/team?companyId=1", nil, "")
	require.EqualValues(t, false, body["showTeamWall"])
	require.Len(t, body["data"].([]interface{}), 1)

	// 4. 员工个人分享链不受影响：开关只管门户/名片墙的名单露出，
	// 员工发给客户的个人名片仍照常打开。
	_, body = anon.do("GET", fmt.Sprintf("/api/card?staffId=%d", staffID), nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "张员工", body["employee"].(map[string]interface{})["name"])

	// 5. 租户隔离：另一家企业开着自己的员工名片墙，不受 1 号企业关闭影响。
	_, body = c.do("POST", "/api/admin/companies", map[string]interface{}{
		"name": "乙公司", "seedCategories": false,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	company2 := int64(body["data"].(map[string]interface{})["id"].(float64))
	_, body = c.do("POST", fmt.Sprintf("/api/admin/employees?companyId=%d", company2), map[string]interface{}{
		"name": "李员工", "phone": "13900000012", "title": "乙岗位",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])

	_, body = anon.do("GET", fmt.Sprintf("/api/team?companyId=%d", company2), nil, "")
	require.EqualValues(t, true, body["showTeamWall"])
	require.Len(t, body["data"].([]interface{}), 1, "别家企业的员工名片墙不应被连带关闭")

	// 按企业单独关闭乙公司，同时打开 1 号企业，验证互不影响。
	_, body = c.do("PUT", fmt.Sprintf("/api/admin/home-layout?companyId=%d", company2), map[string]interface{}{
		"showTeamWall": false,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"showTeamWall": true,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = anon.do("GET", fmt.Sprintf("/api/team?companyId=%d", company2), nil, "")
	require.EqualValues(t, false, body["showTeamWall"])
	require.Len(t, body["data"].([]interface{}), 1, "开关只隐藏门户宫格，名单照常下发")
	_, body = anon.do("GET", "/api/team?companyId=1", nil, "")
	require.EqualValues(t, true, body["showTeamWall"])
	require.Len(t, body["data"].([]interface{}), 1)

	// 6. 新开通企业（defaultHomeLayout 建行点）缺省显示；删掉配置行后的无行分支
	// 同样缺省显示，避免新企业一开通就「员工名单凭空消失」。
	_, body = c.do("POST", "/api/admin/companies", map[string]interface{}{
		"name": "丙公司", "seedCategories": false,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	company3 := int64(body["data"].(map[string]interface{})["id"].(float64))
	var row model.HomeLayout
	require.NoError(t, db.Where("company_id = ?", company3).First(&row).Error)
	require.True(t, row.ShowTeamWall, "defaultHomeLayout 建行点必须显式 true")
	_, body = anon.do("GET", fmt.Sprintf("/api/team?companyId=%d", company3), nil, "")
	require.EqualValues(t, true, body["showTeamWall"])

	require.NoError(t, db.Where("company_id = ?", company3).Delete(&model.HomeLayout{}).Error)
	_, body = anon.do("GET", fmt.Sprintf("/api/team?companyId=%d", company3), nil, "")
	require.EqualValues(t, true, body["showTeamWall"])
}

// 「我的 → 团队成员」入口只受员工级功能授权控制，与门户员工名片墙开关无关。
//
// 门户员工名片墙（showTeamWall）只管企业门户页底部的员工宫格是否露出；员工端
// 菜单授权（showTeamEntry）由后台「员工管理 → 功能授权」逐人控制。两者是两套
// 独立开关：企业关闭门户宫格时，已授权员工的入口仍须可见，且 /api/team 仍须
// 返回名单，否则点进去只剩导航栏（空白页）。
func TestTeamEntryIndependentOfPortalWall(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	_, body := c.do("POST", "/api/admin/employees", map[string]interface{}{
		"name": "团队入口", "phone": "13900000013",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	staffID := int64(body["staffId"].(float64))
	initPwd := body["initialPassword"].(string)

	// 员工授权开「团队成员」
	_, body = c.do("PUT", fmt.Sprintf("/api/admin/employees/%d/entries", staffID), map[string]interface{}{
		"showTeamEntry": true,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])

	emp := newTestClient(r, t)
	_, body = emp.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": "13900000013", "password": initPwd,
	}, "")
	require.EqualValues(t, 0, body["code"])
	empToken := body["token"].(string)

	// 1. 门户宫格缺省开启：入口可见，/api/team 下发名单。
	_, body = emp.do("GET", "/api/employee/me", nil, empToken)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, true, body["showTeamEntry"])
	_, body = newTestClient(r, t).do("GET", "/api/team?companyId=1", nil, "")
	require.EqualValues(t, true, body["showTeamWall"])
	require.Len(t, body["data"].([]interface{}), 1)

	// 2. 企业关闭门户员工名片墙：入口仍可见（只受员工级授权控制），且名单仍下发。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"showTeamWall": false,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = emp.do("GET", "/api/employee/me", nil, empToken)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, true, body["showTeamEntry"], "门户宫格关闭不影响员工端团队成员授权")
	_, body = newTestClient(r, t).do("GET", "/api/team?companyId=1", nil, "")
	require.EqualValues(t, false, body["showTeamWall"], "门户宫格按开关收起")
	require.Len(t, body["data"].([]interface{}), 1, "团队成员页仍需拿到名单，不能空白")

	// 3. 员工级授权关闭后入口才隐藏，与门户开关无关。
	_, body = c.do("PUT", fmt.Sprintf("/api/admin/employees/%d/entries", staffID), map[string]interface{}{
		"showTeamEntry": false,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = emp.do("GET", "/api/employee/me", nil, empToken)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, false, body["showTeamEntry"], "关闭员工级授权后入口隐藏")
	var e model.Employee
	require.NoError(t, db.First(&e, staffID).Error)
	require.False(t, e.ShowTeamEntry)
}
