package handler

import (
	"encoding/json"
	"strconv"
	"testing"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"weichuan/internal/audit"
	"weichuan/internal/model"
	"weichuan/internal/pii"
)

// 0097：企业海报模板 + 员工是否跟随企业模板。
//
// 守这几件事：
//  1. 管理员 GET/PUT/DELETE /api/admin/poster-template：未配置回默认 + configured=false；
//     PUT 白名单归一、个人项（标语/位移/日期样式）不入库；DELETE 恢复默认并记审计；
//  2. 越权：未登录 401、员工令牌 403；
//  3. 有效版式：没有设置行的员工按跟随企业（企业模板 / 未配置即默认）；
//     跟随员工的版式/配色/元素/尺寸用企业模板，个人标语/位移/日期样式保留自己的；
//  4. 员工改版式后 followCompany=false 自定义生效；恢复跟随企业后企业模板重新盖回来，
//     个人标语不丢；企业之后改模板，跟随员工立即跟着变；
//  5. 老客户端（不传 followCompany）：新行按自定义存（它提交的版式照旧生效），
//     已有行保持库里的值（不静默改掉员工的跟随选择）；
//  6. 公开快照与员工端看到同一张（有效版式）。
func TestPosterTemplateAdminAndEffective(t *testing.T) {
	r, db := setupEngineWithDB(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	empToken := loginEmployee(t, c)

	// ===== 0. 越权 =====
	_, body := c.do("GET", "/api/admin/poster-template", nil, "")
	require.EqualValues(t, 401, body["code"], "未登录必须被拒")
	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout": map[string]interface{}{"template": "center"},
	}, empToken)
	require.EqualValues(t, 403, body["code"], "员工令牌不能改企业海报模板")

	// ===== 1. 未配置：回内置默认 + configured=false =====
	_, body = c.do("GET", "/api/admin/poster-template", nil, adminToken)
	require.EqualValues(t, 0, body["code"], "读取失败：%v", body)
	data := body["data"].(map[string]interface{})
	require.EqualValues(t, false, data["configured"])
	require.EqualValues(t, PosterTemplateClassic, data["layout"].(map[string]interface{})["template"])

	// 未配置企业模板时，没有设置行的员工按跟随企业处理，拿到的是内置默认版式。
	_, body = c.do("GET", "/api/employee/poster-prefs", nil, empToken)
	require.EqualValues(t, 0, body["code"])
	empData := body["data"].(map[string]interface{})
	require.EqualValues(t, true, empData["followCompany"], "没有设置行时默认跟随企业")
	require.EqualValues(t, false, empData["companyTemplate"])
	require.EqualValues(t, PosterTemplateClassic, empData["layout"].(map[string]interface{})["template"])

	// ===== 2. 保存企业模板：白名单归一，个人项不入库 =====
	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout": map[string]interface{}{
			"template": "center", "textColor": "light", "showPhone": false,
			"avatarSize": 88, "qrSize": 104, "posterFont": "kai",
			"customText": "企业默认标语",
			// 个人项：企业模板不该收
			"customTextSize": 16, "customTextWeight": "bold",
			"offsetX": 50, "customTextOffsetX": 33, "customTextOffsetY": -24,
			"dailyDateStyle": "bold",
		},
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "保存失败：%v", body)
	saved := body["data"].(map[string]interface{})
	require.EqualValues(t, true, saved["configured"])
	sl := saved["layout"].(map[string]interface{})
	require.EqualValues(t, "center", sl["template"])
	require.EqualValues(t, "light", sl["textColor"])
	require.EqualValues(t, false, sl["showPhone"])
	require.EqualValues(t, float64(88), sl["avatarSize"])
	require.EqualValues(t, float64(104), sl["qrSize"])
	require.EqualValues(t, "企业默认标语", sl["customText"], "企业默认标语作为员工未填时的兜底")
	require.EqualValues(t, PosterFontKai, sl["posterFont"], "企业默认字体")
	require.EqualValues(t, float64(13), sl["customTextSize"], "企业模板不收个人标语字号")
	require.EqualValues(t, PosterCustomTextNormal, sl["customTextWeight"], "企业模板不收个人标语字重")
	require.EqualValues(t, float64(0), sl["offsetX"], "企业模板不收个人位移")
	require.EqualValues(t, float64(0), sl["customTextOffsetX"], "企业模板不收个人标语位移")
	require.EqualValues(t, float64(0), sl["customTextOffsetY"], "企业模板不收个人标语位移")
	require.EqualValues(t, PosterDailyDateQuiet, sl["dailyDateStyle"], "企业模板不收个人日期样式")

	// 白名单外的值落默认（脏值吸收）。
	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout": map[string]interface{}{"template": "evil", "textColor": "rainbow"},
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, PosterTemplateClassic, body["data"].(map[string]interface{})["layout"].(map[string]interface{})["template"])

	// 重新存回有辨识度的模板，供后续有效版式断言使用。
	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout": map[string]interface{}{
			"template": "center", "textColor": "light", "showPhone": false, "avatarSize": 88,
		},
	}, adminToken)
	require.EqualValues(t, 0, body["code"])

	// 审计：保存有留痕
	var n int64
	require.NoError(t, db.Model(&model.AuditLog{}).Where("action = ?", audit.ActionPosterTemplateSave).Count(&n).Error)
	require.EqualValues(t, 3, n, "三次成功保存都应记审计")

	// ===== 3. 没有设置行的员工：跟随企业模板 =====
	_, body = c.do("GET", "/api/employee/poster-prefs", nil, empToken)
	empData = body["data"].(map[string]interface{})
	require.EqualValues(t, true, empData["followCompany"])
	require.EqualValues(t, true, empData["companyTemplate"])
	el := empData["layout"].(map[string]interface{})
	require.EqualValues(t, "center", el["template"], "没设置行的员工拿到企业模板")
	require.EqualValues(t, false, el["showPhone"])
	require.EqualValues(t, "light", el["textColor"])
	require.EqualValues(t, float64(88), el["avatarSize"])

	// 公开快照与员工端看到同一张
	_, body = c.do("GET", "/api/poster-prefs?staffId="+strconv.FormatInt(empStaffID(t, db), 10), nil, "")
	require.EqualValues(t, 0, body["code"])
	pub := body["data"].(map[string]interface{})
	require.EqualValues(t, true, pub["followCompany"])
	require.EqualValues(t, true, pub["companyTemplate"])
	require.EqualValues(t, "center", pub["layout"].(map[string]interface{})["template"])

	// ===== 4. 跟随企业时保存个人项：版式/元素/尺寸仍用企业模板 =====
	_, body = c.do("PUT", "/api/employee/poster-prefs", map[string]interface{}{
		"bgId": "poster-brand", "backgrounds": []map[string]interface{}{},
		"followCompany": true,
		"layout": map[string]interface{}{
			// 客户端把当前生效版式整份回传，其中 template/showPhone 等属于企业维度
			"template": "card", "showPhone": true, "textColor": "dark",
			"customText": "我的标语", "customTextSize": 16, "customTextWeight": "bold",
			"offsetX": 12, "offsetY": -8,
			"customTextOffsetX": 30, "customTextOffsetY": -40,
			"dailyDateStyle": "bold",
		},
	}, empToken)
	require.EqualValues(t, 0, body["code"], "保存失败：%v", body)
	put := body["data"].(map[string]interface{})
	require.EqualValues(t, true, put["followCompany"])
	pl := put["layout"].(map[string]interface{})
	require.EqualValues(t, "center", pl["template"], "跟随企业时企业模板优先于提交的 template")
	require.EqualValues(t, false, pl["showPhone"])
	require.EqualValues(t, "light", pl["textColor"])
	require.EqualValues(t, "我的标语", pl["customText"], "个人标语保留")
	require.EqualValues(t, float64(16), pl["customTextSize"], "个人标语字号保留")
	require.EqualValues(t, PosterCustomTextBold, pl["customTextWeight"], "个人标语字重保留")
	require.EqualValues(t, float64(12), pl["offsetX"], "个人位移保留")
	require.EqualValues(t, float64(30), pl["customTextOffsetX"], "个人标语独立位移保留")
	require.EqualValues(t, float64(-40), pl["customTextOffsetY"], "个人标语独立位移保留")
	require.EqualValues(t, "bold", pl["dailyDateStyle"], "个人日期样式保留")

	// 公开快照同样合并企业模板 + 个人项
	_, body = c.do("GET", "/api/poster-prefs?staffId="+strconv.FormatInt(empStaffID(t, db), 10), nil, "")
	pub = body["data"].(map[string]interface{})
	require.EqualValues(t, true, pub["followCompany"])
	publ := pub["layout"].(map[string]interface{})
	require.EqualValues(t, "center", publ["template"])
	require.EqualValues(t, "我的标语", publ["customText"])
	require.EqualValues(t, float64(16), publ["customTextSize"])
	require.EqualValues(t, PosterCustomTextBold, publ["customTextWeight"])
	require.EqualValues(t, float64(12), publ["offsetX"])
	require.EqualValues(t, float64(30), publ["customTextOffsetX"])
	require.EqualValues(t, float64(-40), publ["customTextOffsetY"])

	// ===== 5. 员工自定义：整份版式生效 =====
	_, body = c.do("PUT", "/api/employee/poster-prefs", map[string]interface{}{
		"bgId": "poster-brand", "backgrounds": []map[string]interface{}{},
		"followCompany": false,
		"layout": map[string]interface{}{
			"template": "stack", "showPhone": true, "textColor": "dark",
			"customText": "我的标语", "offsetX": 12,
		},
	}, empToken)
	require.EqualValues(t, 0, body["code"])
	put = body["data"].(map[string]interface{})
	require.EqualValues(t, false, put["followCompany"])
	require.EqualValues(t, "stack", put["layout"].(map[string]interface{})["template"])

	_, body = c.do("GET", "/api/poster-prefs?staffId="+strconv.FormatInt(empStaffID(t, db), 10), nil, "")
	pub = body["data"].(map[string]interface{})
	require.EqualValues(t, false, pub["followCompany"])
	require.EqualValues(t, "stack", pub["layout"].(map[string]interface{})["template"])
	require.EqualValues(t, true, pub["layout"].(map[string]interface{})["showPhone"])

	// 老客户端的一次普通保存（不传 followCompany）：保持库里的 false，不能静默改回跟随
	_, body = c.do("PUT", "/api/employee/poster-prefs", map[string]interface{}{
		"bgId": "poster-brand", "backgrounds": []map[string]interface{}{},
		"layout": map[string]interface{}{"template": "stack", "showPhone": true, "customText": "我的标语"},
	}, empToken)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, false, body["data"].(map[string]interface{})["followCompany"],
		"不传 followCompany 的保存不能把已有行的自定义改回跟随")

	// ===== 6. 恢复跟随企业：企业模板重新盖回来，个人标语不丢 =====
	_, body = c.do("PUT", "/api/employee/poster-prefs", map[string]interface{}{
		"bgId": "poster-brand", "backgrounds": []map[string]interface{}{},
		"followCompany": true,
		"layout": map[string]interface{}{
			"template": "stack", "customText": "我的标语", "offsetX": 12,
			"customTextSize": 16, "customTextWeight": "bold",
			"customTextOffsetX": 18, "customTextOffsetY": -16,
		},
	}, empToken)
	require.EqualValues(t, 0, body["code"])
	restored := body["data"].(map[string]interface{})
	require.EqualValues(t, true, restored["followCompany"])
	require.EqualValues(t, "center", restored["layout"].(map[string]interface{})["template"])
	require.EqualValues(t, "我的标语", restored["layout"].(map[string]interface{})["customText"])
	require.EqualValues(t, float64(16), restored["layout"].(map[string]interface{})["customTextSize"])
	require.EqualValues(t, PosterCustomTextBold, restored["layout"].(map[string]interface{})["customTextWeight"])
	require.EqualValues(t, float64(18), restored["layout"].(map[string]interface{})["customTextOffsetX"])
	require.EqualValues(t, float64(-16), restored["layout"].(map[string]interface{})["customTextOffsetY"])

	// 企业之后改模板：跟随员工立即跟着变，个人标语仍在
	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout": map[string]interface{}{"template": "poster", "showQr": false},
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/employee/poster-prefs", nil, empToken)
	el = body["data"].(map[string]interface{})["layout"].(map[string]interface{})
	require.EqualValues(t, "poster", el["template"])
	require.EqualValues(t, false, el["showQr"])
	require.EqualValues(t, "我的标语", el["customText"])

	// ===== 7. 老客户端新行（不传 followCompany）：按自定义存，它提交的版式照旧生效 =====
	oldTok := createAndLoginEmployee(t, c, "13900000888", "老客户端员工")
	_, body = c.do("PUT", "/api/employee/poster-prefs", map[string]interface{}{
		"bgId": "poster-brand", "backgrounds": []map[string]interface{}{},
		"layout": map[string]interface{}{"template": "minimal"},
	}, oldTok)
	require.EqualValues(t, 0, body["code"])
	od := body["data"].(map[string]interface{})
	require.EqualValues(t, false, od["followCompany"], "老客户端不传 followCompany 的新行按自定义存")
	require.EqualValues(t, "minimal", od["layout"].(map[string]interface{})["template"],
		"老客户端提交的版式不能被企业模板盖掉")

	// ===== 8. DELETE 恢复默认：configured=false、员工回落内置默认版式，并记审计 =====
	_, body = c.do("DELETE", "/api/admin/poster-template", nil, adminToken)
	require.EqualValues(t, 0, body["code"], "重置失败：%v", body)
	dd := body["data"].(map[string]interface{})
	require.EqualValues(t, false, dd["configured"])
	require.EqualValues(t, PosterTemplateClassic, dd["layout"].(map[string]interface{})["template"])

	_, body = c.do("GET", "/api/admin/poster-template", nil, adminToken)
	require.EqualValues(t, false, body["data"].(map[string]interface{})["configured"])

	_, body = c.do("GET", "/api/employee/poster-prefs", nil, empToken)
	after := body["data"].(map[string]interface{})
	require.EqualValues(t, true, after["followCompany"])
	require.EqualValues(t, false, after["companyTemplate"])
	al := after["layout"].(map[string]interface{})
	require.EqualValues(t, PosterTemplateClassic, al["template"], "企业模板删除后跟随员工回落内置默认")
	require.EqualValues(t, "我的标语", al["customText"], "个人标语仍在")

	require.NoError(t, db.Model(&model.AuditLog{}).Where("action = ?", audit.ActionPosterTemplateReset).Count(&n).Error)
	require.EqualValues(t, 1, n, "恢复默认应记审计")

	// 重复 DELETE：幂等成功且不再记审计
	_, body = c.do("DELETE", "/api/admin/poster-template", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.NoError(t, db.Model(&model.AuditLog{}).Where("action = ?", audit.ActionPosterTemplateReset).Count(&n).Error)
	require.EqualValues(t, 1, n, "没有模板行时重复删除不重复记审计")
}

// 企业默认标语 + 员工个人覆盖；海报字体企业默认 + 员工在「文字」页可覆盖。
func TestPosterSloganAndFontDefaults(t *testing.T) {
	r, db := setupEngineWithDB(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	empToken := loginEmployee(t, c)
	staff := empStaffID(t, db)

	// 未配置时默认系统字体、无默认标语
	_, body := c.do("GET", "/api/employee/poster-prefs", nil, empToken)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, PosterFontDefault, body["data"].(map[string]interface{})["layout"].(map[string]interface{})["posterFont"])

	// 管理员设六档字体 + 默认标语；脏字体落默认
	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout": map[string]interface{}{"posterFont": "evil-font", "customText": "企业默认标语"},
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, PosterFontDefault, body["data"].(map[string]interface{})["layout"].(map[string]interface{})["posterFont"])

	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout": map[string]interface{}{"posterFont": "kai", "customText": "企业默认标语"},
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, PosterFontKai, body["data"].(map[string]interface{})["layout"].(map[string]interface{})["posterFont"])

	// 员工未填标语 / 未表态字体 → 跟随企业默认（公开快照同理）
	_, body = c.do("GET", "/api/employee/poster-prefs", nil, empToken)
	el := body["data"].(map[string]interface{})["layout"].(map[string]interface{})
	require.EqualValues(t, PosterFontKai, el["posterFont"])
	require.EqualValues(t, "企业默认标语", el["customText"])
	_, body = c.do("GET", "/api/poster-prefs?staffId="+strconv.FormatInt(staff, 10), nil, "")
	require.EqualValues(t, "企业默认标语", body["data"].(map[string]interface{})["layout"].(map[string]interface{})["customText"])

	// 老客户端/未表态保存（不带 posterFont）：库里留空串哨兵，企业之后换字体仍跟上
	_, body = c.do("PUT", "/api/employee/poster-prefs", map[string]interface{}{
		"followCompany": true,
		"layout":        map[string]interface{}{"template": "classic"},
	}, empToken)
	require.EqualValues(t, 0, body["code"])
	var pref model.PosterPref
	require.NoError(t, db.Where("staff_id = ?", staff).First(&pref).Error)
	var stored posterLayoutPatch
	require.NoError(t, json.Unmarshal([]byte(pref.Layout), &stored))
	require.Equal(t, "", stored.resolve().PosterFont, "未表态时落空串，不固化企业当前档")

	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout": map[string]interface{}{"posterFont": "serif", "customText": "企业默认标语"},
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/employee/poster-prefs", nil, empToken)
	require.EqualValues(t, PosterFontSerif, body["data"].(map[string]interface{})["layout"].(map[string]interface{})["posterFont"])

	// 员工填个人标语 + 选个人字体（含显式选「系统默认」覆盖企业宋体）：个人优先，且不退出跟随
	_, body = c.do("PUT", "/api/employee/poster-prefs", map[string]interface{}{
		"followCompany": true,
		"layout":        map[string]interface{}{"customText": "我的标语", "posterFont": PosterFontDefault},
	}, empToken)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, true, body["data"].(map[string]interface{})["followCompany"])
	el = body["data"].(map[string]interface{})["layout"].(map[string]interface{})
	require.EqualValues(t, "我的标语", el["customText"])
	require.EqualValues(t, PosterFontDefault, el["posterFont"], "显式选系统默认应覆盖企业字体")

	// 员工清空个人标语 + 发空串哨兵恢复企业默认：标语与字体都回到企业档
	_, body = c.do("PUT", "/api/employee/poster-prefs", map[string]interface{}{
		"followCompany": true,
		"layout":        map[string]interface{}{"customText": "", "posterFont": ""},
	}, empToken)
	require.EqualValues(t, 0, body["code"])
	el = body["data"].(map[string]interface{})["layout"].(map[string]interface{})
	require.EqualValues(t, "企业默认标语", el["customText"])
	require.EqualValues(t, PosterFontSerif, el["posterFont"])

	// 退出跟随（自定义版式）时，留空的标语 / 字体也从企业默认兜底
	_, body = c.do("PUT", "/api/employee/poster-prefs", map[string]interface{}{
		"followCompany": false,
		"layout":        map[string]interface{}{"template": "card", "customText": "", "posterFont": ""},
	}, empToken)
	require.EqualValues(t, 0, body["code"])
	el = body["data"].(map[string]interface{})["layout"].(map[string]interface{})
	require.EqualValues(t, "card", el["template"])
	require.EqualValues(t, "企业默认标语", el["customText"])
	require.EqualValues(t, PosterFontSerif, el["posterFont"])

	// 企业恢复默认模板后，员工标语与字体一并回落内置默认
	_, body = c.do("DELETE", "/api/admin/poster-template", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/employee/poster-prefs", nil, empToken)
	el = body["data"].(map[string]interface{})["layout"].(map[string]interface{})
	require.EqualValues(t, "", el["customText"])
	require.EqualValues(t, PosterFontDefault, el["posterFont"])
}

func empStaffID(t *testing.T, db *gorm.DB) int64 {
	t.Helper()
	var e model.Employee
	require.NoError(t, db.First(&e, "phone_bidx = ?", pii.BlindIndex("13900000999")).Error)
	return e.StaffID
}

// createAndLoginEmployee 新建一个员工并登录，返回其令牌。
func createAndLoginEmployee(t *testing.T, c *testClient, phone, name string) string {
	t.Helper()
	_, body := c.do("POST", "/api/admin/employees", map[string]interface{}{
		"name": name, "phone": phone, "email": phone + "@a.com", "title": "测试",
	}, c.cookies["access_token"])
	require.EqualValues(t, 0, body["code"], "新增员工失败：%v", body)
	initPwd := body["initialPassword"].(string)
	_, body = c.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": phone, "password": initPwd,
	}, "")
	require.EqualValues(t, 0, body["code"], "员工登录失败：%v", body)
	return body["token"].(string)
}
