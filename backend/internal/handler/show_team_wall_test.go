package handler

import (
	"fmt"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 门户员工名片墙开关（0094 / 0114 收口）：admin GET/PUT ↔ 公开 GET /api/home-layout ↔ /api/team 全链路。
//
// 守的是「后台关掉员工名片墙、门户或 /api/team 仍把员工名单吐出去」这类半接线故障，
// 以及「只改风格的保存把客户关掉的开关冲回缺省」这类指针语义回归。
//
// 0114 口径：关闭后**匿名访客**拿不到名单（data 空 / total 0），门面字段照常；
// 员工令牌（本企业在职员工）始终放行——员工端「我的 → 团队成员」由员工级授权控制。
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

	// 1. 存量企业（没有布局行，0094 之前建的老企业形态）：两个 home-layout 端点与
	// /api/team 仍按历史口径回落 true，员工名单可见——0115 改新企业默认关闭，但不能
	// 让这些无行老企业突然从「公开」变「隐藏」。
	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	require.EqualValues(t, true, body["data"].(map[string]interface{})["showTeamWall"])
	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, true, body["showTeamWall"])
	_, body = anon.do("GET", "/api/team?companyId=1", nil, "")
	require.EqualValues(t, true, body["showTeamWall"])
	require.Len(t, body["data"].([]interface{}), 1, "缺省应在门户展示员工名单")

	// 2. 显式关闭：开关管「企业门户页是否对匿名访客露出员工名单」（company-card 按
	// showTeamWall 收起整块宫格），同时 /api/team 对匿名访客也不再吐名单——
	// 否则绕过门户页直接调接口照样能拿到全员名录。门面字段必须照常下发。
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
	require.Len(t, body["data"].([]interface{}), 0, "关闭后匿名访客不得再拿到员工名单")
	require.EqualValues(t, 0, body["total"])
	require.EqualValues(t, false, body["hasMore"])
	require.EqualValues(t, false, body["viewerIsStaff"], "匿名访客口径")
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
	require.Len(t, body["data"].([]interface{}), 0)

	// 4. 员工个人分享链不受影响：开关只管门户/名片墙的名单露出，
	// 员工发给客户的个人名片仍照常打开。
	_, body = anon.do("GET", fmt.Sprintf("/api/card?staffId=%d", staffID), nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "张员工", body["employee"].(map[string]interface{})["name"])

	// 5. 新企业默认关闭 + 租户隔离：POST 新建的企业布局行显式落 false（0115），
	// 匿名访客拿不到名单；显式开启后只影响它自己，不受 1 号企业状态影响。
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
	require.EqualValues(t, false, body["showTeamWall"], "新企业门户员工名片墙默认关闭")
	require.Len(t, body["data"].([]interface{}), 0, "默认关闭时匿名访客拿不到名单")
	require.EqualValues(t, false, body["viewerIsStaff"])

	// 显式开启乙公司：只有乙公司公开名单，1 号企业保持关闭
	_, body = c.do("PUT", fmt.Sprintf("/api/admin/home-layout?companyId=%d", company2), map[string]interface{}{
		"showTeamWall": true,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = anon.do("GET", fmt.Sprintf("/api/team?companyId=%d", company2), nil, "")
	require.EqualValues(t, true, body["showTeamWall"], "管理员显式开启后生效")
	require.Len(t, body["data"].([]interface{}), 1, "开启后匿名访客可见员工")
	_, body = anon.do("GET", "/api/team?companyId=1", nil, "")
	require.EqualValues(t, false, body["showTeamWall"], "1 号企业不受乙公司开启影响")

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
	require.Len(t, body["data"].([]interface{}), 0, "关闭后匿名访客拿不到名单")
	_, body = anon.do("GET", "/api/team?companyId=1", nil, "")
	require.EqualValues(t, true, body["showTeamWall"])
	require.Len(t, body["data"].([]interface{}), 1)

	// 6. 新开通企业（defaultHomeLayout 建行点）默认关闭：即使有在职员工，匿名访客也
	// 拿不到名单，管理员显式开启后才公开。删掉配置行后的无行分支是历史企业形态，
	// 仍按历史口径回落开启（0115 只影响新建行，不改变存量无行企业）。
	_, body = c.do("POST", "/api/admin/companies", map[string]interface{}{
		"name": "丙公司", "seedCategories": false,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	company3 := int64(body["data"].(map[string]interface{})["id"].(float64))
	_, body = c.do("POST", fmt.Sprintf("/api/admin/employees?companyId=%d", company3), map[string]interface{}{
		"name": "丙员工", "phone": "13900000031", "title": "丙岗位",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])

	var row model.HomeLayout
	require.NoError(t, db.Where("company_id = ?", company3).First(&row).Error)
	require.False(t, row.ShowTeamWall, "defaultHomeLayout 建行点必须显式关闭（0115 新企业默认）")
	_, body = anon.do("GET", fmt.Sprintf("/api/team?companyId=%d", company3), nil, "")
	require.EqualValues(t, false, body["showTeamWall"], "新企业默认关闭门户员工名片墙")
	require.Len(t, body["data"].([]interface{}), 0, "默认关闭时匿名访客拿不到名单")
	require.EqualValues(t, 0, body["total"])
	require.EqualValues(t, false, body["hasMore"])
	require.EqualValues(t, false, body["viewerIsStaff"])

	// 管理员显式开启后生效
	_, body = c.do("PUT", fmt.Sprintf("/api/admin/home-layout?companyId=%d", company3), map[string]interface{}{
		"showTeamWall": true,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = anon.do("GET", fmt.Sprintf("/api/team?companyId=%d", company3), nil, "")
	require.EqualValues(t, true, body["showTeamWall"])
	require.Len(t, body["data"].([]interface{}), 1, "开启后匿名访客可见员工")

	require.NoError(t, db.Where("company_id = ?", company3).Delete(&model.HomeLayout{}).Error)
	_, body = anon.do("GET", fmt.Sprintf("/api/team?companyId=%d", company3), nil, "")
	require.EqualValues(t, true, body["showTeamWall"], "历史无行企业仍按开启回落，存量不变")
}

// 「我的 → 团队成员」入口只受员工级功能授权控制，与门户员工名片墙开关无关。
//
// 门户员工名片墙（showTeamWall）只管企业门户页是否对**匿名访客**露出员工名单；
// 员工端菜单授权（showTeamEntry）由后台「员工管理 → 功能授权」逐人控制。
// 两者是两套独立开关：企业关闭门户宫格时，已授权员工的入口仍须可见，
// 且带员工令牌调 /api/team 仍须拿到全员名单（否则点进去只剩空页）。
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

	// 1. 存量企业（无布局行）门户宫格按历史口径回落开启：入口可见，匿名访客也拿到名单。
	_, body = emp.do("GET", "/api/employee/me", nil, empToken)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, true, body["showTeamEntry"])
	_, body = newTestClient(r, t).do("GET", "/api/team?companyId=1", nil, "")
	require.EqualValues(t, true, body["showTeamWall"])
	require.EqualValues(t, false, body["viewerIsStaff"])
	require.Len(t, body["data"].([]interface{}), 1)

	// 2. 企业关闭门户员工名片墙：入口仍可见（只受员工级授权控制）；
	//    匿名访客拿不到名单，但带员工令牌仍能看到全员（员工内部页口径）。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"showTeamWall": false,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = emp.do("GET", "/api/employee/me", nil, empToken)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, true, body["showTeamEntry"], "门户宫格关闭不影响员工端团队成员授权")

	_, body = newTestClient(r, t).do("GET", "/api/team?companyId=1", nil, "")
	require.EqualValues(t, false, body["showTeamWall"], "门户宫格按开关收起")
	require.Len(t, body["data"].([]interface{}), 0, "关闭后匿名访客不得再拿到名单")

	_, body = emp.do("GET", "/api/team?companyId=1", nil, empToken)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, true, body["viewerIsStaff"], "本企业在职员工令牌口径")
	require.Len(t, body["data"].([]interface{}), 1, "员工从「我的 → 团队成员」进内部页要能看到全员")
	require.EqualValues(t, 1, body["total"])
	require.Len(t, body["data"].([]interface{}), 1)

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

// /api/team 的匿名/员工双口径边界（0114）。
//
// 公开接口认员工令牌只认「本企业在职员工」这一种身份：其它一切（管理员令牌、
// 别家企业的员工、已停用员工、过期/伪造令牌、根本没有令牌）都必须按匿名访客算，
// 否则就等于给了一个用别家令牌或管理员会话套出全员名录的口子。
func TestTeamViewerScope(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 1 号企业：在职员工甲、之后停用的员工乙
	_, body := c.do("POST", "/api/admin/employees", map[string]interface{}{
		"name": "在职甲", "phone": "13900000101",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	staffA := int64(body["staffId"].(float64))
	pwdA := body["initialPassword"].(string)

	_, body = c.do("POST", "/api/admin/employees", map[string]interface{}{
		"name": "停用乙", "phone": "13900000102",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	staffB := int64(body["staffId"].(float64))
	pwdB := body["initialPassword"].(string)

	empA := newTestClient(r, t)
	_, body = empA.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": "13900000101", "password": pwdA,
	}, "")
	require.EqualValues(t, 0, body["code"])
	tokenA := body["token"].(string)

	empB := newTestClient(r, t)
	_, body = empB.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": "13900000102", "password": pwdB,
	}, "")
	require.EqualValues(t, 0, body["code"])
	tokenB := body["token"].(string)
	// 乙在登录之后被停用：停下来是为了验证「停用员工的旧令牌」立即降级成匿名
	_, body = c.do("POST", fmt.Sprintf("/api/admin/employees/%d/disable", staffB), nil, adminToken)
	require.EqualValues(t, 0, body["code"])

	// 另一家企业 + 其在职员工（跨租户令牌）
	_, body = c.do("POST", "/api/admin/companies", map[string]interface{}{
		"name": "乙公司", "seedCategories": false,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	company2 := int64(body["data"].(map[string]interface{})["id"].(float64))
	_, body = c.do("POST", fmt.Sprintf("/api/admin/employees?companyId=%d", company2), map[string]interface{}{
		"name": "乙员工", "phone": "13900000103",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	pwdC := body["initialPassword"].(string)
	empC := newTestClient(r, t)
	_, body = empC.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": "13900000103", "password": pwdC,
	}, "")
	require.EqualValues(t, 0, body["code"])
	tokenC := body["token"].(string)

	// 关掉 1 号企业的门户员工名片墙
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"showTeamWall": false,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])

	const teamURL = "/api/team?companyId=1&size=50"
	anon := newTestClient(r, t)

	// 无令牌：匿名 → 关着拿不到名单（门面仍下发）
	_, body = anon.do("GET", teamURL, nil, "")
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, false, body["viewerIsStaff"])
	require.Len(t, body["data"].([]interface{}), 0)
	require.Contains(t, body["company"], "fullName")

	// 在职员工令牌：放行全员（在职甲、停用乙不在内）
	_, body = empA.do("GET", teamURL, nil, tokenA)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, true, body["viewerIsStaff"])
	require.Len(t, body["data"].([]interface{}), 1)
	require.EqualValues(t, 1, body["total"])

	// 管理员令牌不是员工身份：按匿名算
	_, body = c.do("GET", teamURL, nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, false, body["viewerIsStaff"])
	require.Len(t, body["data"].([]interface{}), 0)

	// 伪造 / 乱码令牌：不报 401，按匿名口径返回门面
	for _, bad := range []string{"not-a-jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.bad"} {
		_, body = anon.do("GET", teamURL, nil, bad)
		require.EqualValues(t, 0, body["code"], "公开接口不得因坏令牌变成 401")
		require.EqualValues(t, false, body["viewerIsStaff"])
		require.Len(t, body["data"].([]interface{}), 0)
	}

	// 员工被停用后：旧令牌立即降级成匿名
	_, body = empB.do("GET", teamURL, nil, tokenB)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, false, body["viewerIsStaff"], "停用员工的旧令牌不得再拿到名单")
	require.Len(t, body["data"].([]interface{}), 0)

	// 别家企业的员工令牌调 1 号企业：按匿名算（不得跨租户套名单）
	_, body = empC.do("GET", teamURL, nil, tokenC)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, false, body["viewerIsStaff"], "跨租户令牌不得套出别家名单")
	require.Len(t, body["data"].([]interface{}), 0)

	// 反向：乙公司是新企业、门户名片墙默认关闭，但乙员工用本企业令牌看乙公司仍放行
	// 全员（员工口径与匿名口径相互独立，viewerIsStaff 不受门户开关影响）
	_, body = empC.do("GET", fmt.Sprintf("/api/team?companyId=%d", company2), nil, tokenC)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, true, body["viewerIsStaff"])
	require.Len(t, body["data"].([]interface{}), 1)

	_ = staffA
}
