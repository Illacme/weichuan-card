package handler

// 企业自助注册的端到端守门。
//
// 覆盖两条开通路径 + 关键安全边界：
//   1. 入口开关下发（no-store）与「关闭时拒绝提交」（服务端兜底，防直调接口绕过）；
//   2. 自动开通：一次提交直接建 company + 管理员账号 + 试用授权，且密码 hash 可登录；
//   3. 人工审核：pending 入队 → 平台超管通过 → 同样落成企业；
//   4. 查重：企业名 / 管理员账号 / 手机号任一重复都拒绝；
//   5. PII：联系人姓名 / 手机落库是密文 + 盲索引，出参明文。
//
// 反向验证要点（改动后照做）：
//   1. 去掉自动开通分支 → 用例 2 红（企业建不出来）；
//   2. 把入口兜底判断删掉 → 用例 1 的「关闭拒绝」红；
//   3. 建企业时不写试用授权 → 用例 2/3 的 tenant_license 断言红。

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"testing"

	"weichuan/internal/auth"
	"weichuan/internal/model"
	"weichuan/internal/pii"
	"weichuan/internal/setting"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// regPayload 一条合法的企业注册申请。phone / company / username 每次用例内改，避免互相撞车。
func regPayload(company, username, phone string) map[string]interface{} {
	return map[string]interface{}{
		"companyName":   company,
		"shortName":     company,
		"contactName":   "联系人",
		"phone":         phone,
		"adminUsername": username,
		"adminPassword": "RegPass123",
		"openid":        "o-reg-openid-001",
		"agreed":        true,
	}
}

// setupRegisterEngine 建一个带注册接口的测试引擎，并关掉内容安全（让断言聚焦注册逻辑本身）。
func setupRegisterEngine(t *testing.T) (*testClient, *gorm.DB) {
	t.Helper()
	r, db := setupEngineWithDB(t)
	require.NoError(t, setting.Upsert("content_sec_enabled", "false"))
	require.NoError(t, setting.Upsert("mp_register_enabled", "true"))
	require.NoError(t, setting.Upsert("mp_register_auto_approve", "false"))
	return newTestClient(r, t), db
}

func TestCompanyRegisterConfigNoStore(t *testing.T) {
	r, _ := setupEngineWithDB(t)
	req := httptest.NewRequest("GET", "/api/company-register/config", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, "no-store", w.Header().Get("Cache-Control"),
		"注册开关必须 no-store，否则 CDN 缓存会让端上永远读到旧值")
	var body map[string]interface{}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.EqualValues(t, 0, body["code"])
	// 默认值：入口关、免审核关
	require.Equal(t, false, body["enabled"])
	require.Equal(t, false, body["autoApprove"])
}

func TestCompanyRegisterEntryOffRejectsSubmit(t *testing.T) {
	c, db := setupRegisterEngine(t)
	require.NoError(t, setting.Upsert("mp_register_enabled", "false"))
	_, body := c.do("POST", "/api/company-register/apply", regPayload("关闭时企业", "closereg", "13000000001"), "")
	require.EqualValues(t, 1, body["code"], "入口关闭时提交必须被服务端拒绝（端上藏入口不算防护）")
	var cnt int64
	require.NoError(t, db.Model(&model.CompanyRegisterApply{}).Count(&cnt).Error)
	require.EqualValues(t, 0, cnt, "被拒的提交不得落库")
}

func TestCompanyRegisterAutoApprove(t *testing.T) {
	c, db := setupRegisterEngine(t)
	require.NoError(t, setting.Upsert("mp_register_auto_approve", "true"))

	_, body := c.do("POST", "/api/company-register/apply", regPayload("自动开通企业", "autoreg", "13000000002"), "")
	require.EqualValues(t, 0, body["code"], "自动开通应成功：%v", body)
	companyID := int64(body["companyId"].(float64))
	require.Greater(t, companyID, int64(0))

	// 企业建成，mp_mode=platform（自助注册建的是平台统一版租户）
	var comp model.Company
	require.NoError(t, db.First(&comp, "id = ?", companyID).Error)
	require.Equal(t, "自动开通企业", comp.Name)
	require.Equal(t, MPModePlatform, comp.MPMode)

	// 管理员账号建成，且密码 hash 真能登录（不是空哈希永不能登录）
	var admin model.Admin
	require.NoError(t, db.First(&admin, "company_id = ? AND username = ?", companyID, "autoreg").Error)
	require.True(t, auth.CheckPassword(admin.PasswordHash, "RegPass123"), "申请人设的密码必须能登录")

	// 试用授权落行
	var lic model.TenantLicense
	require.NoError(t, db.First(&lic, "company_id = ?", companyID).Error)
	require.Equal(t, "trial", lic.Edition)

	// 申请标记 approved + company_id
	var app model.CompanyRegisterApply
	require.NoError(t, db.First(&app, "company_id = ?", companyID).Error)
	require.Equal(t, "approved", app.Status)

	// PII 落库是密文 + 盲索引，不是明文
	var raw struct {
		ContactName string
		Phone       string
		PhoneBidx   string
	}
	require.NoError(t, db.Table("company_register_applies").
		Select("contact_name, phone, phone_bidx").Where("id = ?", app.ID).Scan(&raw).Error)
	require.NotEqual(t, "联系人", raw.ContactName, "联系人姓名必须密文落库")
	require.NotEqual(t, "13000000002", raw.Phone, "手机号必须密文落库")
	require.Equal(t, pii.BlindIndex("13000000002"), raw.PhoneBidx, "盲索引供查重")
}

func TestCompanyRegisterManualApproveFlow(t *testing.T) {
	c, db := setupRegisterEngine(t)
	platToken := loginAdmin(t, c)

	// 提交 → pending
	_, body := c.do("POST", "/api/company-register/apply", regPayload("人工审核企业", "manualreg", "13000000003"), "")
	require.EqualValues(t, 0, body["code"], "提交应成功：%v", body)
	var app model.CompanyRegisterApply
	require.NoError(t, db.First(&app, "admin_username = ?", "manualreg").Error)
	require.Equal(t, "pending", app.Status)
	require.EqualValues(t, 0, app.CompanyID, "审核前不该有企业")

	// 未登录不能查审核队列
	_, body = c.do("GET", "/api/admin/company-registers", nil, "")
	require.EqualValues(t, 401, body["code"], "审核队列必须平台超管可见")

	// 超管列表能看到
	_, body = c.do("GET", "/api/admin/company-registers?status=pending", nil, platToken)
	require.EqualValues(t, 0, body["code"])
	require.GreaterOrEqual(t, int(body["total"].(float64)), 1)

	// keyword 按企业名 / 管理员账号过滤（明文列）
	_, body = c.do("GET", "/api/admin/company-registers?keyword=人工审核", nil, platToken)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, 1, body["total"], "keyword 应命中 1 条")
	_, body = c.do("GET", "/api/admin/company-registers?keyword=不存在的企业", nil, platToken)
	require.EqualValues(t, 0, body["total"], "keyword 不命中应返回 0 条")

	// 通过 → 建企业
	_, body = c.do("POST", fmt.Sprintf("/api/admin/company-registers/%d/approve", app.ID), nil, platToken)
	require.EqualValues(t, 0, body["code"], "审核通过应成功：%v", body)
	require.NoError(t, db.First(&app, "id = ?", app.ID).Error)
	require.Equal(t, "approved", app.Status)
	require.Greater(t, app.CompanyID, int64(0))
	var admin model.Admin
	require.NoError(t, db.First(&admin, "company_id = ? AND username = ?", app.CompanyID, "manualreg").Error)
	require.True(t, auth.CheckPassword(admin.PasswordHash, "RegPass123"))

	// 重复通过被拒
	_, body = c.do("POST", fmt.Sprintf("/api/admin/company-registers/%d/approve", app.ID), nil, platToken)
	require.EqualValues(t, 1, body["code"], "已处理的申请不能重复通过")
}

func TestCompanyRegisterReject(t *testing.T) {
	c, db := setupRegisterEngine(t)
	platToken := loginAdmin(t, c)
	_, body := c.do("POST", "/api/company-register/apply", regPayload("被驳回企业", "rejectreg", "13000000004"), "")
	require.EqualValues(t, 0, body["code"])
	var app model.CompanyRegisterApply
	require.NoError(t, db.First(&app, "admin_username = ?", "rejectreg").Error)

	_, body = c.do("POST", fmt.Sprintf("/api/admin/company-registers/%d/reject", app.ID),
		map[string]interface{}{"reason": "企业名不合规"}, platToken)
	require.EqualValues(t, 0, body["code"])
	require.NoError(t, db.First(&app, "id = ?", app.ID).Error)
	require.Equal(t, "rejected", app.Status)
	require.Equal(t, "企业名不合规", app.RejectReason)
	require.EqualValues(t, 0, app.CompanyID, "驳回不该建企业")
}

// 审核结果通知必须落到免登录结果页：申请人拿到的是 companyRegisterProgressToken，
// 用它在结果页自查驳回理由；跳到 admin/home 会让访客进到与自己无关的管理员首页。
func TestCompanyRegisterRejectNotifiesResultPage(t *testing.T) {
	c, db := setupRegisterEngine(t)
	platToken := loginAdmin(t, c)
	enableAuditTemplate(t, "")
	sent := stubSubscribe(t, nil)

	_, body := c.do("POST", "/api/company-register/apply", regPayload("驳回落地页企业", "resultpg", "13000000031"), "")
	require.EqualValues(t, 0, body["code"])
	var app model.CompanyRegisterApply
	require.NoError(t, db.First(&app, "admin_username = ?", "resultpg").Error)

	_, body = c.do("POST", fmt.Sprintf("/api/admin/company-registers/%d/reject", app.ID),
		map[string]interface{}{"reason": "名称重复"}, platToken)
	require.EqualValues(t, 0, body["code"])
	require.Len(t, *sent, 1, "驳回应发出一条结果通知")
	require.Equal(t, "pages/apply/result/result?kind=company-register", (*sent)[0].msg.Page)
}

func TestCompanyRegisterDedup(t *testing.T) {
	c, _ := setupRegisterEngine(t)
	// 第一提交成功（人工审核模式，落 pending）
	_, body := c.do("POST", "/api/company-register/apply", regPayload("查重企业", "dedupreg", "13000000005"), "")
	require.EqualValues(t, 0, body["code"], "首次提交应成功：%v", body)

	// 同企业名 → 拒
	_, body = c.do("POST", "/api/company-register/apply", regPayload("查重企业", "dedupreg2", "13000000006"), "")
	require.EqualValues(t, 1, body["code"])
	// 同管理员账号 → 拒
	_, body = c.do("POST", "/api/company-register/apply", regPayload("另一个企业", "dedupreg", "13000000007"), "")
	require.EqualValues(t, 1, body["code"])
	// 同手机号 → 拒
	_, body = c.do("POST", "/api/company-register/apply", regPayload("第三个企业", "dedupreg3", "13000000005"), "")
	require.EqualValues(t, 1, body["code"])
}

// seedPlatformTodoAdmin 建一个「开启了待办提醒」的平台超管（company_id=0）。
func seedPlatformTodoAdmin(t *testing.T, db *gorm.DB, username, openid string, subscribed bool) {
	t.Helper()
	require.NoError(t, db.Create(&model.Admin{
		CompanyID: 0, Username: username, PasswordHash: "unused",
		WXOpenID: openid, TodoSubscribe: subscribed,
	}).Error)
}

// 人工审核落 pending 后，平台超管必须收到待办（收件人口径：company_id=0 且显式开过提醒）。
// 未开启提醒的平台超管、企业管理员（company_id>0）都不能收到——后者本来也收不到
// 平台模板（企业维度解析，未配企业模板即视为关闭）。
func TestCompanyRegisterNotifiesPlatformAdminOnPending(t *testing.T) {
	c, db := setupRegisterEngine(t)
	enableAdminTodoTemplate(t, "thing7,thing8,thing9")
	sent := stubSubscribe(t, nil)
	seedPlatformTodoAdmin(t, db, "plat-on", "o-plat-on", true)
	seedPlatformTodoAdmin(t, db, "plat-off", "o-plat-off", false)
	seedTodoAdmin(t, db, 1, "o-tenant-admin", true)

	_, body := c.do("POST", "/api/company-register/apply", regPayload("平台提醒企业", "platnotify", "13000000041"), "")
	require.EqualValues(t, 0, body["code"], "提交应成功：%v", body)

	require.Len(t, *sent, 1, "只发给开启提醒的平台超管")
	m := (*sent)[0].msg
	require.Equal(t, "o-plat-on", m.ToUser)
	require.Equal(t, "TPL-TODO", m.TemplateID)
	require.Equal(t, "pages/admin/company-register/company-register", m.Page)
	require.Equal(t, "企业注册待审核", m.Data["thing7"])
	require.Equal(t, "平台提醒企业", m.Data["thing8"])
	require.Equal(t, "点击查看并处理", m.Data["thing9"])
}

// 自动开通路径：申请人收到结果通知（平台模板），平台超管也收到「已开通」提醒。
// 申请人 openid 属于平台小程序，模板与凭据必须走 CompanyID=0——
// 即使新企业将来配了自有凭据，也不能拿企业模板去发平台 openid。
func TestCompanyRegisterAutoApproveNotifiesApplicantAndPlatform(t *testing.T) {
	c, db := setupRegisterEngine(t)
	require.NoError(t, setting.Upsert("mp_register_auto_approve", "true"))
	enableAuditTemplate(t, "thing1,phrase2,thing3")
	enableAdminTodoTemplate(t, "")
	sent := stubSubscribe(t, nil)
	seedPlatformTodoAdmin(t, db, "plat-auto", "o-plat-auto", true)
	_, body := c.do("POST", "/api/company-register/apply", regPayload("自动通知企业", "autonotify", "13000000042"), "")
	require.EqualValues(t, 0, body["code"], "自动开通应成功：%v", body)

	// 两条：一条审核结果给申请人（o-reg-openid-001），一条待办给平台超管。
	var audit, todo *sentMsg
	for i := range *sent {
		switch (*sent)[i].msg.ToUser {
		case "o-reg-openid-001":
			audit = &(*sent)[i]
		case "o-plat-auto":
			todo = &(*sent)[i]
		}
	}
	require.NotNil(t, audit, "申请人必须收到审核结果通知")
	require.Equal(t, "TPL-AUDIT", audit.msg.TemplateID)
	require.Equal(t, "pages/apply/result/result?kind=company-register", audit.msg.Page)
	require.Equal(t, "企业名片开通", audit.msg.Data["thing1"])
	require.Equal(t, "审核通过", audit.msg.Data["phrase2"])

	require.NotNil(t, todo, "平台超管必须收到已开通提醒")
	require.Equal(t, "TPL-TODO", todo.msg.TemplateID)
	require.Equal(t, "企业已自助开通", todo.msg.Data["thing1"])
	require.Equal(t, "自动通知企业", todo.msg.Data["thing2"])
}

// 审批通过路径：申请人用平台模板收到「已通过」；驳回路径已有测试覆盖。
func TestCompanyRegisterApprovedNotifiesApplicantWithPlatformTemplate(t *testing.T) {
	c, db := setupRegisterEngine(t)
	platToken := loginAdmin(t, c)
	// 模板字段用非默认名字，钉住「按配置顺序填」。
	enableAuditTemplate(t, "thing1,phrase2,thing3")
	sent := stubSubscribe(t, nil)

	_, body := c.do("POST", "/api/company-register/apply", regPayload("审批通过通知企业", "approvenotify", "13000000043"), "")
	require.EqualValues(t, 0, body["code"])
	var app model.CompanyRegisterApply
	require.NoError(t, db.First(&app, "admin_username = ?", "approvenotify").Error)

	_, body = c.do("POST", fmt.Sprintf("/api/admin/company-registers/%d/approve", app.ID), nil, platToken)
	require.EqualValues(t, 0, body["code"], "审核通过应成功：%v", body)
	require.Len(t, *sent, 1, "审批通过应发出一条结果通知")
	m := (*sent)[0].msg
	require.Equal(t, "o-reg-openid-001", m.ToUser)
	require.Equal(t, "TPL-AUDIT", m.TemplateID)
	require.Equal(t, "pages/apply/result/result?kind=company-register", m.Page)
	require.Equal(t, "审核通过", m.Data["phrase2"])
	require.Equal(t, "已通过，请登录后台定制", m.Data["thing3"])
}

// 注册进度查询：待审核 / 已通过 / 已驳回三态各回对应文案与驳回理由。
func TestCompanyRegisterProgressEndpoint(t *testing.T) {
	c, db := setupRegisterEngine(t)
	platToken := loginAdmin(t, c)

	_, body := c.do("POST", "/api/company-register/apply", regPayload("进度查询企业", "progressq", "13000000044"), "")
	require.EqualValues(t, 0, body["code"])
	token := body["queryToken"].(string)
	require.NotEmpty(t, token, "人工审核必须签发进度查询凭证")

	// pending
	_, body = c.do("GET", "/api/company-register/progress?token="+token, nil, "")
	require.EqualValues(t, 0, body["code"])
	d := body["data"].(map[string]interface{})
	require.Equal(t, "pending", d["status"])
	require.Equal(t, "审核中，请稍后再查", d["statusText"])

	// 无凭证 → 拒；伪造凭证 → 拒
	_, body = c.do("GET", "/api/company-register/progress", nil, "")
	require.EqualValues(t, 1, body["code"])
	_, body = c.do("GET", "/api/company-register/progress?token=bogus", nil, "")
	require.EqualValues(t, 1, body["code"])

	var app model.CompanyRegisterApply
	require.NoError(t, db.First(&app, "admin_username = ?", "progressq").Error)

	// 驳回后查：状态 rejected + 理由
	_, body = c.do("POST", fmt.Sprintf("/api/admin/company-registers/%d/reject", app.ID),
		map[string]interface{}{"reason": "企业名不合规"}, platToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/company-register/progress?token="+token, nil, "")
	require.EqualValues(t, 0, body["code"])
	d = body["data"].(map[string]interface{})
	require.Equal(t, "rejected", d["status"])
	require.Equal(t, "企业名不合规", d["rejectReason"])

	// 再提交一条并通过，查 approved
	_, body = c.do("POST", "/api/company-register/apply", regPayload("进度通过企业", "progressok", "13000000045"), "")
	require.EqualValues(t, 0, body["code"])
	token2 := body["queryToken"].(string)
	var app2 model.CompanyRegisterApply
	require.NoError(t, db.First(&app2, "admin_username = ?", "progressok").Error)
	_, body = c.do("POST", fmt.Sprintf("/api/admin/company-registers/%d/approve", app2.ID), nil, platToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/company-register/progress?token="+token2, nil, "")
	require.EqualValues(t, 0, body["code"])
	d = body["data"].(map[string]interface{})
	require.Equal(t, "approved", d["status"])
	require.Equal(t, "已开通，请用注册时设置的管理员账号密码登录后台", d["statusText"])
}
