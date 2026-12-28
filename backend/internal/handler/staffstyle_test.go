package handler

import (
	"strconv"
	"testing"

	"github.com/stretchr/testify/require"

	"weichuan/internal/model"
	"weichuan/internal/pii"
)

// 0096：员工端有限自助（企业白名单 + 员工覆盖）+ 分享封面。
//
// 守这几件事：
//  1. 企业没开开关时，员工 PUT 直接被拒，/api/card 不下发 cardStyle；
//  2. 开了整体风格：白名单内可存，非法值拒绝；/api/card 根级下发 styleId；
//  3. 开了名片卡背景：只接受内置 cardbg 素材（外链/上传对象拒绝），
//     mode=none 时下发空串（明确无背景），遮罩钳到 0~100；
//  4. 企业关掉开关后覆盖保留但不生效，重新打开即恢复（企业锁定优先）；
//  5. /api/employee/me 根级下发两个开关；/api/employee/style-options 返回可选项；
//  6. shareCover 往返：缺省空串、内置素材原样保留、上传路径归一。
func TestStaffStyleAndShareCover(t *testing.T) {
	r, db := setupEngineWithDB(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 员工登录（loginEmployee 创建 13900000999 并登录，返回 token）。
	empToken := loginEmployee(t, c)
	var emp model.Employee
	require.NoError(t, db.First(&emp, "phone_bidx = ?", pii.BlindIndex("13900000999")).Error)
	require.NotZero(t, emp.StaffID)
	staffID := emp.StaffID
	cardPath := "/api/card?staffId=" + strconv.FormatInt(staffID, 10)

	// ===== 0. 缺省：两个开关都关，员工页没有入口 =====
	_, body := c.do("GET", "/api/employee/style-options", nil, empToken)
	require.EqualValues(t, 0, body["code"], "取可选项失败：%v", body)
	opt := body["data"].(map[string]interface{})
	require.EqualValues(t, false, opt["allowStyle"], "缺省不开放整体风格")
	require.EqualValues(t, false, opt["allowCardBg"], "缺省不开放名片卡背景")
	styles := opt["styles"].([]interface{})
	require.Len(t, styles, 4, "风格清单只给 4 套整体风格（不含品牌色系）")
	for _, it := range styles {
		require.NotEmpty(t, it.(map[string]interface{})["id"])
	}
	cardBgs := opt["cardBgs"].([]interface{})
	require.Len(t, cardBgs, 12, "内置名片卡背景 12 张")
	require.Equal(t, "/api/assets/file/cardbgs/cbg-noir-gold.jpg",
		cardBgs[0].(map[string]interface{})["file"])

	_, body = c.do("GET", "/api/employee/me", nil, empToken)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, false, body["staffStyleEnabled"])
	require.EqualValues(t, false, body["staffCardBgEnabled"])

	// 未登录不能访问员工样式接口。
	_, body = c.do("GET", "/api/employee/style-options", nil, "")
	require.NotEqualValues(t, 0, body["code"], "未登录必须被拒")

	// ===== 1. 开关都关时：越权保存被拒 =====
	_, body = c.do("PUT", "/api/employee/style", map[string]interface{}{
		"styleId": "ink",
	}, empToken)
	require.EqualValues(t, 1, body["code"], "企业未开放整体风格时保存必须被拒")
	require.Contains(t, body["msg"], "整体风格")

	_, body = c.do("PUT", "/api/employee/style", map[string]interface{}{
		"cardBgMode": "none",
	}, empToken)
	require.EqualValues(t, 1, body["code"], "企业未开放名片卡背景时保存必须被拒")
	require.Contains(t, body["msg"], "名片卡背景")

	_, body = c.do("GET", cardPath, nil, "")
	require.EqualValues(t, 0, body["code"])
	_, has := body["cardStyle"]
	require.False(t, has, "无覆盖时 /api/card 不带 cardStyle 键")

	// ===== 2. 开整体风格：白名单校验 + /api/card 下发 =====
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"staffStyleEnabled": true,
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "保存失败：%v", body)

	_, body = c.do("GET", "/api/employee/me", nil, empToken)
	require.EqualValues(t, true, body["staffStyleEnabled"])
	require.EqualValues(t, false, body["staffCardBgEnabled"], "另一维开关不受影响")

	_, body = c.do("GET", "/api/employee/style-options", nil, empToken)
	require.EqualValues(t, true, body["data"].(map[string]interface{})["allowStyle"])

	_, body = c.do("PUT", "/api/employee/style", map[string]interface{}{
		"styleId": "not-a-style",
	}, empToken)
	require.EqualValues(t, 1, body["code"], "非白名单风格必须拒绝")
	require.Contains(t, body["msg"], "整体风格无效")

	_, body = c.do("PUT", "/api/employee/style", map[string]interface{}{
		"styleId": "ink",
	}, empToken)
	require.EqualValues(t, 0, body["code"], "保存失败：%v", body)

	var ov model.StaffStyleOverride
	require.NoError(t, db.First(&ov, "staff_id = ?", staffID).Error)
	require.Equal(t, "ink", ov.StyleID)
	require.Equal(t, emp.CompanyID, ov.CompanyID)

	_, body = c.do("GET", cardPath, nil, "")
	cs, ok := body["cardStyle"].(map[string]interface{})
	require.True(t, ok, "开了开关且有覆盖时 /api/card 必须下发 cardStyle：%v", body)
	require.EqualValues(t, "ink", cs["styleId"])
	_, hasBg := cs["cardBgImage"]
	require.False(t, hasBg, "没选背景时不下发 cardBgImage")

	// ===== 3. 开名片卡背景：素材白名单 + mode=none 空串 + 遮罩钳制 =====
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"staffCardBgEnabled": true,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])

	builtin := "/api/assets/file/cardbgs/cbg-noir-gold.jpg"
	_, body = c.do("PUT", "/api/employee/style", map[string]interface{}{
		"cardBgMode": "image", "cardBgImage": "/uploads/t/1/hack.png", "cardBgMask": 50,
	}, empToken)
	require.EqualValues(t, 1, body["code"], "上传对象 / 外链一律拒绝（只能选内置素材）")
	require.Contains(t, body["msg"], "名片卡背景无效")

	_, body = c.do("PUT", "/api/employee/style", map[string]interface{}{
		"cardBgMode": "weird",
	}, empToken)
	require.EqualValues(t, 1, body["code"], "未知背景模式拒绝")

	_, body = c.do("PUT", "/api/employee/style", map[string]interface{}{
		"cardBgMode": "image", "cardBgImage": builtin, "cardBgMask": 999,
	}, empToken)
	require.EqualValues(t, 0, body["code"], "保存失败：%v", body)
	require.NoError(t, db.First(&ov, "staff_id = ?", staffID).Error)
	require.Equal(t, "image", ov.CardBgMode)
	require.Equal(t, builtin, ov.CardBgImage)
	require.Equal(t, 100, ov.CardBgMask, "遮罩越界必须钳到 100")

	_, body = c.do("GET", cardPath, nil, "")
	cs = body["cardStyle"].(map[string]interface{})
	require.EqualValues(t, "ink", cs["styleId"], "保存背景不应清掉已选风格")
	require.EqualValues(t, builtin, cs["cardBgImage"])
	require.EqualValues(t, 100, cs["cardBgMask"])

	// 明确无背景：必须下发空串（键存在），端上才会清掉企业背景。
	_, body = c.do("PUT", "/api/employee/style", map[string]interface{}{
		"styleId": "ink", "cardBgMode": "none",
	}, empToken)
	require.EqualValues(t, 0, body["code"], "保存失败：%v", body)
	_, body = c.do("GET", cardPath, nil, "")
	cs = body["cardStyle"].(map[string]interface{})
	bgVal, hasBg := cs["cardBgImage"]
	require.True(t, hasBg, "mode=none 必须下发 cardBgImage 键（空串表示明确无背景）")
	require.EqualValues(t, "", bgVal)
	require.EqualValues(t, 40, cs["cardBgMask"])

	// ===== 4. 企业关掉开关：覆盖保留但不生效；重开即恢复 =====
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"staffStyleEnabled": false, "staffCardBgEnabled": false,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])

	_, body = c.do("GET", cardPath, nil, "")
	_, has = body["cardStyle"]
	require.False(t, has, "企业关闭后员工覆盖不生效")
	require.NoError(t, db.First(&ov, "staff_id = ?", staffID).Error)
	require.Equal(t, "ink", ov.StyleID, "关闭开关不得清掉员工已保存的覆盖")
	require.Equal(t, "none", ov.CardBgMode)

	_, body = c.do("GET", "/api/employee/style-options", nil, empToken)
	opt = body["data"].(map[string]interface{})
	require.EqualValues(t, false, opt["allowStyle"])
	require.EqualValues(t, false, opt["allowCardBg"])
	o := opt["override"].(map[string]interface{})
	require.EqualValues(t, "ink", o["styleId"], "可选项接口回显已保存的覆盖（重开时选择还在）")
	require.EqualValues(t, "none", o["cardBgMode"])

	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"staffStyleEnabled": true,
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", cardPath, nil, "")
	cs = body["cardStyle"].(map[string]interface{})
	require.EqualValues(t, "ink", cs["styleId"], "重新打开后覆盖恢复生效")
	_, hasBg = cs["cardBgImage"]
	require.False(t, hasBg, "名片卡背景开关仍关着，不下发背景")

	// ===== 5. 分享封面：缺省空串、内置素材原样、上传路径归一 =====
	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	d := body["data"].(map[string]interface{})
	require.EqualValues(t, "", d["shareCover"], "缺省无分享封面")
	require.EqualValues(t, true, d["staffStyleEnabled"])
	require.EqualValues(t, false, d["staffCardBgEnabled"])
	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, "", body["shareCover"])

	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"shareCover": "/uploads/t/1/share-cover.png",
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "保存失败：%v", body)
	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", defaultCompanyID()).Error)
	require.Equal(t, "t/1/share-cover.png", hl.ShareCover, "上传路径必须归一成裸键")

	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	d = body["data"].(map[string]interface{})
	require.EqualValues(t, "/uploads/t/1/share-cover.png", d["shareCover"])
	require.EqualValues(t, true, d["staffStyleEnabled"], "只改分享封面不得冲掉员工自助开关")
	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, "/uploads/t/1/share-cover.png", body["shareCover"])

	// 空串清空。
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"shareCover": "",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/home-layout", nil, "")
	require.EqualValues(t, "", body["shareCover"])
}

// 管理员侧员工样式覆盖管理：已自定义人数统计 + 一键恢复企业默认。
//
// 守这几件事：
//  1. 未登录 / 员工令牌不能访问管理接口；
//  2. 员工保存覆盖后计数为 1；员工自己改回「跟随企业」（空串）后计数归零；
//  3. DELETE 清空本企业全部覆盖行，返回 cleared=人数，/api/card 不再下发 cardStyle；
//  4. 重复 DELETE 返回 cleared=0 且不报错；清空后员工仍可重新保存。
func TestStaffStyleAdminOverrides(t *testing.T) {
	r, db := setupEngineWithDB(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	empToken := loginEmployee(t, c)
	var emp model.Employee
	require.NoError(t, db.First(&emp, "phone_bidx = ?", pii.BlindIndex("13900000999")).Error)
	staffID := emp.StaffID
	cardPath := "/api/card?staffId=" + strconv.FormatInt(staffID, 10)

	_, body := c.do("GET", "/api/admin/staff-style/overrides", nil, "")
	require.NotEqualValues(t, 0, body["code"], "未登录必须被拒")
	_, body = c.do("GET", "/api/admin/staff-style/overrides", nil, empToken)
	require.NotEqualValues(t, 0, body["code"], "员工令牌不能访问管理员接口")

	_, body = c.do("GET", "/api/admin/staff-style/overrides", nil, adminToken)
	require.EqualValues(t, 0, body["code"], "查询失败：%v", body)
	require.EqualValues(t, 0, body["data"].(map[string]interface{})["count"], "初始应为 0")

	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{"staffStyleEnabled": true}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("PUT", "/api/employee/style", map[string]interface{}{"styleId": "ink"}, empToken)
	require.EqualValues(t, 0, body["code"], "员工保存失败：%v", body)

	_, body = c.do("GET", "/api/admin/staff-style/overrides", nil, adminToken)
	require.EqualValues(t, 1, body["data"].(map[string]interface{})["count"], "有 1 人自定义后计数应为 1")

	// 员工改回「跟随企业」→ 不再算自定义（空值行不虚增计数）
	_, body = c.do("PUT", "/api/employee/style", map[string]interface{}{"styleId": ""}, empToken)
	require.EqualValues(t, 0, body["code"], "改回跟随企业失败：%v", body)
	_, body = c.do("GET", "/api/admin/staff-style/overrides", nil, adminToken)
	require.EqualValues(t, 0, body["data"].(map[string]interface{})["count"], "改回跟随企业后计数应归零")

	// 再存一次，一键恢复企业默认
	_, body = c.do("PUT", "/api/employee/style", map[string]interface{}{"styleId": "ink"}, empToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("DELETE", "/api/admin/staff-style/overrides", nil, adminToken)
	require.EqualValues(t, 0, body["code"], "重置失败：%v", body)
	require.EqualValues(t, 1, body["data"].(map[string]interface{})["cleared"])

	var cnt int64
	require.NoError(t, db.Model(&model.StaffStyleOverride{}).Where("company_id = ?", emp.CompanyID).Count(&cnt).Error)
	require.EqualValues(t, 0, cnt, "重置后本企业覆盖行必须全部删除")

	_, body = c.do("GET", cardPath, nil, "")
	_, has := body["cardStyle"]
	require.False(t, has, "清空覆盖后 /api/card 不下发 cardStyle")

	// 重复删除：cleared=0 且不报错
	_, body = c.do("DELETE", "/api/admin/staff-style/overrides", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, 0, body["data"].(map[string]interface{})["cleared"])

	// 清空不影响企业开关：员工可重新保存覆盖
	_, body = c.do("PUT", "/api/employee/style", map[string]interface{}{"styleId": "warm"}, empToken)
	require.EqualValues(t, 0, body["code"], "清空后员工应仍可保存：%v", body)
}
