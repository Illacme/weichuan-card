package handler

// P2 自定义字段接口的守门（见 handler/field.go）。
//
// 重点不是「接口返回 0」，而是几个静默失败方向：
//   - 平台超管不带 ?companyId= 会落到默认企业；字段写错租户在界面上照样显示；
//   - 选项收窄时旧值会变成不在选项里的脏值，端上渲染出一个没名字的标签；
//   - 批量保存值时一处非法就整单拒绝，不能留下半截已保存的值；
//   - 员工字段按 staffId 取，串到另一个员工头上不会报错，只会展示错的内容；
//   - 删定义必须同时删值，否则下次建同 key 字段会读到上一次的值。

import (
	"fmt"
	"strconv"
	"testing"

	"weichuan/internal/audit"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// fieldDo 统一走 cookie 鉴权（PC 后台的鉴权方式），避免 do("", token 空) 静默变成未登录。
func fieldDo(t *testing.T, c *testClient, method, path string, body interface{}) map[string]interface{} {
	t.Helper()
	_, resp := c.doWithCookie(method, path, body)
	return resp
}

// fieldCreateViaAPI 造一条字段定义并返回出参 data。
func fieldCreateViaAPI(t *testing.T, c *testClient, cid int64, body map[string]interface{}) map[string]interface{} {
	t.Helper()
	resp := fieldDo(t, c, "POST", fmt.Sprintf("/api/admin/fields?companyId=%d", cid), body)
	require.EqualValues(t, 0, resp["code"], "新增字段应成功：%v", resp["msg"])
	data, ok := resp["data"].(map[string]interface{})
	require.True(t, ok, "新增字段应回 data")
	return data
}

// fieldListViaAPI 读字段定义列表。
func fieldListViaAPI(t *testing.T, c *testClient, cid int64) []interface{} {
	t.Helper()
	resp := fieldDo(t, c, "GET", fmt.Sprintf("/api/admin/fields?companyId=%d", cid), nil)
	require.EqualValues(t, 0, resp["code"], "读取字段列表应成功：%v", resp["msg"])
	list, ok := resp["data"].([]interface{})
	require.True(t, ok, "字段列表应是数组")
	return list
}

// TestFieldDefCRUDAndTenantScope 守住字段定义的 CRUD、租户隔离与审计。
func TestFieldDefCRUDAndTenantScope(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "字段定义企业"}))
	other := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "另一家企业"}))

	data := fieldCreateViaAPI(t, plat, cid, map[string]interface{}{
		"key": "dealerLevel", "label": "经销等级", "type": "single_select",
		"scope": "company", "options": []string{"A", "B"}, "sort": 2,
	})
	require.Equal(t, "dealerLevel", data["fieldKey"])

	list := fieldListViaAPI(t, plat, cid)
	require.Len(t, list, 1)
	def := list[0].(map[string]interface{})
	require.Equal(t, "dealerLevel", def["key"])
	require.Equal(t, "经销等级", def["label"])
	require.Equal(t, "single_select", def["type"])
	require.Equal(t, "company", def["scope"])
	require.EqualValues(t, 2, def["sort"])
	require.Equal(t, []interface{}{"A", "B"}, def["options"], "选项出参必须是数组，不是 JSON 字符串")
	require.NotEmpty(t, def["createdAt"])

	// 平台超管未带 companyId 时固定落默认企业，不该顺手写到刚开通的企业
	resp := fieldDo(t, plat, "POST", "/api/admin/fields", map[string]interface{}{
		"key": "defaultScope", "label": "默认租户", "type": "text", "scope": "company",
	})
	require.EqualValues(t, 0, resp["code"])
	var defaultRow model.CompanyFieldDef
	require.NoError(t, db.Where("field_key = ?", "defaultScope").First(&defaultRow).Error)
	require.EqualValues(t, defaultCompanyID(), defaultRow.CompanyID)

	// 另一家企业看不到、也不该有这条字段
	require.Empty(t, fieldListViaAPI(t, plat, other))
	var otherRows int64
	require.NoError(t, db.Model(&model.CompanyFieldDef{}).Where("company_id = ?", other).Count(&otherRows).Error)
	require.Zero(t, otherRows)

	// 重复 key 整单拒绝（唯一键在租户内）
	resp = fieldDo(t, plat, "POST", fmt.Sprintf("/api/admin/fields?companyId=%d", cid), map[string]interface{}{
		"key": "dealerLevel", "label": "重复", "type": "text", "scope": "company",
	})
	require.EqualValues(t, 1, resp["code"])

	// 非法类型 / 空名称 / 选项重复都不该落库
	for _, bad := range []map[string]interface{}{
		{"key": "badType", "label": "非法类型", "type": "html", "scope": "company"},
		{"key": "badLabel", "label": "  ", "type": "text", "scope": "company"},
		{"key": "badOptions", "label": "重复选项", "type": "single_select", "scope": "company", "options": []string{"A", "A"}},
	} {
		resp = fieldDo(t, plat, "POST", fmt.Sprintf("/api/admin/fields?companyId=%d", cid), bad)
		require.EqualValues(t, 1, resp["code"], "非法字段定义应被拒绝：%v", bad)
	}
	require.Len(t, fieldListViaAPI(t, plat, cid), 1, "被拒的字段不该落库")

	id := int64(def["id"].(float64))
	resp = fieldDo(t, plat, "PUT", fmt.Sprintf("/api/admin/fields/%d?companyId=%d", id, cid), map[string]interface{}{
		"label": "渠道等级", "options": []string{"A", "B", "C"}, "sort": 5,
	})
	require.EqualValues(t, 0, resp["code"], "%v", resp["msg"])

	list = fieldListViaAPI(t, plat, cid)
	require.Len(t, list, 1)
	updated := list[0].(map[string]interface{})
	require.Equal(t, "渠道等级", updated["label"])
	require.Equal(t, []interface{}{"A", "B", "C"}, updated["options"])
	require.EqualValues(t, 5, updated["sort"])
	require.Equal(t, "dealerLevel", updated["key"], "key 创建后不可改，改的只能是 label")

	// 企业管理员不能用 ?companyId= 改别家字段：参数必须被忽略，字段落在自己企业
	loginCompanyAdmin(t, plat, db, other, "field-tenant-admin")
	resp = fieldDo(t, plat, "POST", fmt.Sprintf("/api/admin/fields?companyId=%d", cid), map[string]interface{}{
		"key": "tenantOwn", "label": "自有字段", "type": "text", "scope": "company",
	})
	require.EqualValues(t, 0, resp["code"])
	var own model.CompanyFieldDef
	require.NoError(t, db.Where("field_key = ?", "tenantOwn").First(&own).Error)
	require.Equal(t, other, own.CompanyID, "企业管理员的 ?companyId= 必须被忽略")
	resp = fieldDo(t, plat, "DELETE", fmt.Sprintf("/api/admin/fields/%d?companyId=%d", id, cid), nil)
	require.EqualValues(t, 1, resp["code"], "企业管理员不能删别家字段")
	require.Len(t, fieldListViaAPI(t, plat, cid), 1)

	// 回到平台超管删自己建的字段
	loginAdmin(t, plat)
	resp = fieldDo(t, plat, "DELETE", fmt.Sprintf("/api/admin/fields/%d?companyId=%d", id, cid), nil)
	require.EqualValues(t, 0, resp["code"], "%v", resp["msg"])
	require.Empty(t, fieldListViaAPI(t, plat, cid))

	var rows []model.AuditLog
	require.NoError(t, db.Where("target_type = ? AND target_id = ?", "company", strconv.FormatInt(cid, 10)).Find(&rows).Error)
	seen := map[string]bool{}
	for _, row := range rows {
		seen[row.Action] = true
	}
	for _, action := range []string{audit.ActionFieldCreate, audit.ActionFieldUpdate, audit.ActionFieldDelete} {
		require.True(t, seen[action], "缺少审计动作 %s", action)
	}
}

// TestFieldValuesSaveReadAndPublicCard 守住值归一化、员工隔离与公开出参。
func TestFieldValuesSaveReadAndPublicCard(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "字段值企业"}))
	staffID := int64(991010)
	otherStaff := int64(991011)
	for _, sid := range []int64{staffID, otherStaff} {
		require.NoError(t, db.Create(&model.Employee{
			StaffID: sid, CompanyID: cid, Name: "字段员工", Status: "enabled",
		}).Error)
	}

	fieldCreateViaAPI(t, plat, cid, map[string]interface{}{
		"key": "serviceTags", "label": "服务标签", "type": "multi_select",
		"scope": "company", "options": []string{"安装", "维保"}, "sort": 1,
	})
	fieldCreateViaAPI(t, plat, cid, map[string]interface{}{
		"key": "foundedAt", "label": "成立日", "type": "date", "scope": "company",
	})
	fieldCreateViaAPI(t, plat, cid, map[string]interface{}{
		"key": "staffLevel", "label": "员工等级", "type": "single_select",
		"scope": "employee", "options": []string{"初级", "高级"},
	})

	// 企业值：多选是数组入参，日期原样落库，数字归一化交给单测覆盖
	resp := fieldDo(t, plat, "PUT", fmt.Sprintf("/api/admin/fields/values?companyId=%d", cid), map[string]interface{}{
		"scope": "company", "values": map[string]interface{}{
			"serviceTags": []string{"安装", "维保"}, "foundedAt": "2020-01-02",
		},
	})
	require.EqualValues(t, 0, resp["code"], "%v", resp["msg"])
	require.EqualValues(t, 2, resp["data"].(map[string]interface{})["saved"])

	resp = fieldDo(t, plat, "GET", fmt.Sprintf("/api/admin/fields/values?companyId=%d&scope=company", cid), nil)
	require.EqualValues(t, 0, resp["code"])
	vals := resp["data"].(map[string]interface{})
	require.Equal(t, []interface{}{"安装", "维保"}, vals["serviceTags"])
	require.Equal(t, "2020-01-02", vals["foundedAt"])

	// 员工值按 staffId 归属，另一个员工读不到
	resp = fieldDo(t, plat, "PUT", fmt.Sprintf("/api/admin/fields/values?companyId=%d", cid), map[string]interface{}{
		"scope": "employee", "staffId": staffID, "values": map[string]interface{}{"staffLevel": "高级"},
	})
	require.EqualValues(t, 0, resp["code"], "%v", resp["msg"])
	resp = fieldDo(t, plat, "GET", fmt.Sprintf("/api/admin/fields/values?companyId=%d&scope=employee&staffId=%d", cid, otherStaff), nil)
	require.EqualValues(t, 0, resp["code"])
	require.Equal(t, "", resp["data"].(map[string]interface{})["staffLevel"])

	// 公开名片：只下发有值的字段，员工的字段按当前 staffId 取
	resp = fieldDo(t, plat, "GET", fmt.Sprintf("/api/card?staffId=%d", staffID), nil)
	require.EqualValues(t, 0, resp["code"], "%v", resp["msg"])
	fields, ok := resp["fields"].([]interface{})
	require.True(t, ok, "公开名片应带 fields 数组")
	require.Len(t, fields, 3)
	public := map[string]map[string]interface{}{}
	for _, raw := range fields {
		m := raw.(map[string]interface{})
		public[m["key"].(string)] = m
	}
	require.Equal(t, []interface{}{"安装", "维保"}, public["serviceTags"]["value"])
	require.Equal(t, "高级", public["staffLevel"]["value"])
	require.Equal(t, "服务标签", public["serviceTags"]["label"])
	require.Equal(t, "multi_select", public["serviceTags"]["type"])

	resp = fieldDo(t, plat, "GET", fmt.Sprintf("/api/card?staffId=%d", otherStaff), nil)
	require.EqualValues(t, 0, resp["code"])
	fields = resp["fields"].([]interface{})
	require.Len(t, fields, 2, "另一个员工不该看到别人的员工字段")
	for _, raw := range fields {
		require.NotEqual(t, "staffLevel", raw.(map[string]interface{})["key"])
	}

	// 一处非法整单拒绝：合法字段也不该被写入
	resp = fieldDo(t, plat, "PUT", fmt.Sprintf("/api/admin/fields/values?companyId=%d", cid), map[string]interface{}{
		"scope": "company", "values": map[string]interface{}{
			"foundedAt": "2021-03-04", "serviceTags": []string{"不存在的标签"},
		},
	})
	require.EqualValues(t, 1, resp["code"])
	resp = fieldDo(t, plat, "GET", fmt.Sprintf("/api/admin/fields/values?companyId=%d&scope=company", cid), nil)
	require.EqualValues(t, 0, resp["code"])
	require.Equal(t, "2020-01-02", resp["data"].(map[string]interface{})["foundedAt"], "非法批次不能留下半截写入")

	// 员工字段不能当企业字段写；不存在的员工编号也不能写值
	resp = fieldDo(t, plat, "PUT", fmt.Sprintf("/api/admin/fields/values?companyId=%d", cid), map[string]interface{}{
		"scope": "company", "values": map[string]interface{}{"staffLevel": "高级"},
	})
	require.EqualValues(t, 1, resp["code"])
	resp = fieldDo(t, plat, "PUT", fmt.Sprintf("/api/admin/fields/values?companyId=%d", cid), map[string]interface{}{
		"scope": "employee", "staffId": otherStaff + 999, "values": map[string]interface{}{"staffLevel": "高级"},
	})
	require.EqualValues(t, 1, resp["code"])
}

// TestFieldUpdateNarrowingAndDeleteCleansValues 守住两个不可逆点：选项收窄会让旧值变成
// 端上无法显示的脏标签；删定义不清值会让同 key 重建后读到上一次的内容。
func TestFieldUpdateNarrowingAndDeleteCleansValues(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{"name": "收窄选项企业"}))
	fieldCreateViaAPI(t, plat, cid, map[string]interface{}{
		"key": "level", "label": "等级", "type": "single_select",
		"scope": "company", "options": []string{"A", "B"},
	})
	list := fieldListViaAPI(t, plat, cid)
	require.Len(t, list, 1)
	id := int64(list[0].(map[string]interface{})["id"].(float64))

	resp := fieldDo(t, plat, "PUT", fmt.Sprintf("/api/admin/fields/values?companyId=%d", cid), map[string]interface{}{
		"scope": "company", "values": map[string]interface{}{"level": "B"},
	})
	require.EqualValues(t, 0, resp["code"], "%v", resp["msg"])

	// 收窄到只剩 A：B 已经是非法值，必须整单拒绝并保留原选项
	resp = fieldDo(t, plat, "PUT", fmt.Sprintf("/api/admin/fields/%d?companyId=%d", id, cid), map[string]interface{}{
		"label": "等级（收窄）", "options": []string{"A"}, "sort": 0,
	})
	require.EqualValues(t, 1, resp["code"])
	require.Contains(t, resp["msg"], "不在新选项里")
	resp = fieldDo(t, plat, "GET", fmt.Sprintf("/api/admin/fields?companyId=%d", cid), nil)
	require.EqualValues(t, 0, resp["code"])
	require.Equal(t, []interface{}{"A", "B"}, resp["data"].([]interface{})[0].(map[string]interface{})["options"])

	// 保留 B 就能改名称（key 不变，值不丢）
	resp = fieldDo(t, plat, "PUT", fmt.Sprintf("/api/admin/fields/%d?companyId=%d", id, cid), map[string]interface{}{
		"label": "渠道等级", "options": []string{"A", "B"}, "sort": 3,
	})
	require.EqualValues(t, 0, resp["code"], "%v", resp["msg"])
	resp = fieldDo(t, plat, "GET", fmt.Sprintf("/api/admin/fields/values?companyId=%d&scope=company", cid), nil)
	require.EqualValues(t, 0, resp["code"])
	require.Equal(t, "B", resp["data"].(map[string]interface{})["level"])

	resp = fieldDo(t, plat, "DELETE", fmt.Sprintf("/api/admin/fields/%d?companyId=%d", id, cid), nil)
	require.EqualValues(t, 0, resp["code"], "%v", resp["msg"])
	var values int64
	require.NoError(t, db.Model(&model.CompanyFieldValue{}).Where("company_id = ? AND field_id = ?", cid, id).Count(&values).Error)
	require.Zero(t, values, "删定义必须同时删值")

	// 同 key 重建后读到的应是空值，不是上一次的 B
	fieldCreateViaAPI(t, plat, cid, map[string]interface{}{
		"key": "level", "label": "新等级", "type": "single_select",
		"scope": "company", "options": []string{"A", "B"},
	})
	resp = fieldDo(t, plat, "GET", fmt.Sprintf("/api/admin/fields/values?companyId=%d&scope=company", cid), nil)
	require.EqualValues(t, 0, resp["code"])
	require.Equal(t, "", resp["data"].(map[string]interface{})["level"])

	var rows []model.AuditLog
	require.NoError(t, db.Where("target_type = ? AND target_id = ? AND action = ?",
		"company", strconv.FormatInt(cid, 10), audit.ActionFieldValueSave).Find(&rows).Error)
	require.NotEmpty(t, rows, "保存字段值必须留痕")
	for _, row := range rows {
		require.NotContains(t, row.Detail, "B", "值本身不该落进审计")
	}
}
