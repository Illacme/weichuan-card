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

	// 2. 显式关闭：三个端点一律 false，/api/team 不吐任何员工名单，
	// 但企业门面（抬头 / 电话 / 地址 / 简介 / 视频）照常下发。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"showTeamWall": false,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	require.EqualValues(t, false, body["data"].(map[string]interface{})["showTeamWall"])
	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, false, body["showTeamWall"])

	_, body = anon.do("GET", "/api/team?companyId=1", nil, "")
	require.EqualValues(t, false, body["showTeamWall"])
	require.Empty(t, body["data"].([]interface{}), "关掉员工名片墙后 /api/team 不得泄露员工名单")
	require.EqualValues(t, 0, body["total"])
	require.EqualValues(t, false, body["hasMore"])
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
	require.Empty(t, body["data"].([]interface{}))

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
	require.Empty(t, body["data"].([]interface{}))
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
