package handler

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"weichuan/internal/audit"
	"weichuan/internal/auth"
	"weichuan/internal/config"
	"weichuan/internal/model"
	"weichuan/internal/pii"
	"weichuan/internal/wechat"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 访客线索闭环专项守门。
//
// 重点不是「接口通了」，而是四条隐私 / 隔离边界：
//   1. 没明示同意绝不落库（同意是硬门槛，不是默认勾选项）；
//   2. 库里只有密文与盲索引，姓名 / 手机号 / 需求 / 备注都看不到明文；
//   3. 后台列表 / 详情 / 跟进按企业隔离，不能靠改 id 操作别家线索；
//   4. 撤回是物理删除，重复撤回不能靠 token 反推出任何残留信息。

func leadCompanyAdmin(t *testing.T, r *gorm.DB, companyID int64, username string) string {
	t.Helper()
	hash, err := auth.HashPassword("leadpass123")
	require.NoError(t, err)
	require.NoError(t, r.Create(&model.Admin{
		CompanyID: companyID, Username: username, PasswordHash: hash,
	}).Error)
	return username
}

func leadLogin(t *testing.T, c *testClient, username string) string {
	t.Helper()
	_, body := c.do("POST", "/api/admin/login", map[string]interface{}{
		"username": username, "password": "leadpass123",
	}, "")
	require.EqualValues(t, 0, body["code"], "登录失败：%v", body)
	token := c.cookies["access_token"]
	require.NotEmpty(t, token)
	return token
}

func leadSubmitBody(staffID int64, consent bool) map[string]interface{} {
	return map[string]interface{}{
		"staffId": staffID, "name": "张伟", "phone": "13800138000",
		"need": "想了解维保报价", "company": "某某公司",
		"source": "poster", "visitor": trackAnonVisitor,
		"sessionId": trackAnonSession, "consent": consent,
	}
}

func TestLeadCreateConsentAndValidation(t *testing.T) {
	r, db := setupStatEngine(t)
	staff := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	c := newTestClient(r, t)

	// 未同意：不落库，也不留下任何关于填写内容的痕迹。
	_, body := c.do("POST", "/api/lead", leadSubmitBody(staff, false), "")
	require.EqualValues(t, 1, body["code"])
	var count int64
	db.Model(&model.Lead{}).Count(&count)
	require.EqualValues(t, 0, count)

	for _, bad := range []map[string]interface{}{
		assign(leadSubmitBody(staff, true), "phone", "12345"),
		assign(leadSubmitBody(staff, true), "visitor", "not-a-uuid"),
		assign(leadSubmitBody(staff, true), "staffId", int64(99999)),
		assign(leadSubmitBody(staff, true), "need", strings.Repeat("多", 501)),
	} {
		_, body = c.do("POST", "/api/lead", bad, "")
		require.EqualValues(t, 1, body["code"])
	}
	db.Model(&model.Lead{}).Count(&count)
	require.EqualValues(t, 0, count)
}

// assign 返回浅拷贝 + 覆盖，避免每个坏样例手写整份 payload。
func assign(src map[string]interface{}, key string, v interface{}) map[string]interface{} {
	out := make(map[string]interface{}, len(src))
	for k, x := range src {
		out[k] = x
	}
	out[key] = v
	return out
}

func TestLeadCreateEncryptsPIIAndAuditsWithoutPII(t *testing.T) {
	r, db := setupStatEngine(t)
	staff := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	c := newTestClient(r, t)

	_, body := c.do("POST", "/api/lead", leadSubmitBody(staff, true), "")
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	data := body["data"].(map[string]interface{})
	token, ok := data["revokeToken"].(string)
	require.True(t, ok)
	require.Len(t, token, 48, "撤回凭据必须是 24 字节随机串的 hex，不能是可猜的短数字")
	leadID := int64(data["leadId"].(float64))
	require.Greater(t, leadID, int64(0))

	// 明文只在模型内存里：裸查库必须看不到姓名 / 手机号 / 需求 / 单位。
	var raw struct {
		Name, Phone, Need, Company, Note string
		NameBidx, PhoneBidx              string
		RevokeBid                        string `gorm:"column:revoke_bidx"`
	}
	require.NoError(t, db.Table("leads").
		Select("name, phone, need, company, note, name_bidx, phone_bidx, revoke_bidx").
		Where("id = ?", leadID).Scan(&raw).Error)
	for _, v := range []string{raw.Name, raw.Phone, raw.Need, raw.Company} {
		require.True(t, strings.HasPrefix(v, "v1:"), "PII 必须以密文落库，got %q", v)
	}
	require.NotContains(t, raw.Name, "张伟")
	require.NotContains(t, raw.Phone, "13800138000")
	require.Equal(t, pii.BlindIndex("张伟"), raw.NameBidx)
	require.Equal(t, pii.BlindIndex("13800138000"), raw.PhoneBidx)
	require.Equal(t, pii.BlindIndex(token), raw.RevokeBid, "库里只能有撤回凭据的盲索引")
	require.Equal(t, "poster", rawCompanySource(t, db, leadID))

	// 审计有提交记录，且 detail 里绝不出现 PII。
	var logs []model.AuditLog
	require.NoError(t, db.Where("action = ?", "lead.submit").Find(&logs).Error)
	require.Len(t, logs, 1)
	for _, s := range []string{"张伟", "13800138000", "想了解维保报价", token} {
		require.NotContains(t, logs[0].Detail, s)
	}
}

// 留资是商机，提交那一刻就要提醒管理员，不能等 SLA 超时（默认 3 天）才发现。
// 摘要必须不含 PII：订阅卡片可能直接显示在锁屏上。
func TestLeadCreateNotifiesAdminTodo(t *testing.T) {
	r, db := setupStatEngine(t)
	staff := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	sent := stubSubscribe(t, nil)
	enableAdminTodoTemplate(t, "thing7,thing8,thing9")
	seedTodoAdmin(t, db, 1, "o-lead-admin", true)
	c := newTestClient(r, t)

	_, body := c.do("POST", "/api/lead", leadSubmitBody(staff, true), "")
	require.EqualValues(t, 0, body["code"], "回包：%v", body)

	require.Len(t, *sent, 1, "留资成功后必须给开启提醒的管理员发一条待办")
	m := (*sent)[0].msg
	require.Equal(t, "o-lead-admin", m.ToUser)
	require.Equal(t, "pages/admin/leads/leads", m.Page, "点开卡片必须能直达线索页")
	require.Equal(t, "收到新访客线索", m.Data["thing7"])
	// 锁屏可见：姓名 / 手机号 / 需求一个都不能进通知内容。
	for k, v := range m.Data {
		for _, secret := range []string{"张伟", "13800138000", "想了解维保报价"} {
			require.NotContains(t, v, secret, "通知字段 %s 泄漏了 PII", k)
		}
	}
}

// 留资成功也要通知名片主人本人，且只通知他一个；摘要同样不带 PII。
func TestLeadCreateNotifiesOwner(t *testing.T) {
	r, db := setupStatEngine(t)
	// 用固定 staff_id 建一个开了提醒、绑了微信的员工。
	seedLeadNotifyEmployee(t, db, 1, 401, "o-lead-owner", true, "enabled")
	sent := stubSubscribe(t, nil)
	enableLeadNotifyTemplate(t, "thing7,thing8,thing9")
	seedTodoAdmin(t, db, 1, "o-lead-admin", true)
	enableAdminTodoTemplate(t, "")
	c := newTestClient(r, t)

	_, body := c.do("POST", "/api/lead", leadSubmitBody(401, true), "")
	require.EqualValues(t, 0, body["code"], "回包：%v", body)

	// 管理员一条 + 员工一条，各走各的模板。
	require.Len(t, *sent, 2, "管理员与名片主人应各收到一条")
	var ownerMsg *wechat.SubscribeMsg
	for i := range *sent {
		if (*sent)[i].msg.ToUser == "o-lead-owner" {
			ownerMsg = &(*sent)[i].msg
		}
	}
	require.NotNil(t, ownerMsg, "名片主人必须收到一条")
	require.Equal(t, "TPL-LEAD", ownerMsg.TemplateID)
	require.Equal(t, "pages/employee/leads/leads", ownerMsg.Page)
	// 锁屏可见：姓名 / 手机号 / 需求一个都不能进通知内容。
	for k, v := range ownerMsg.Data {
		for _, secret := range []string{"张伟", "13800138000", "想了解维保报价"} {
			require.NotContains(t, v, secret, "通知字段 %s 泄漏了 PII", k)
		}
	}
}

// 员工开关接口：未绑微信拒绝开启；开了之后能关；重复点幂等不记审计。
func TestEmployeeLeadNotifyEndpoint(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	loginAdmin(t, c) // loginEmployee 内部要建员工，需 admin cookie
	// 建员工并登录：这里直接给该员工绑 openid。
	token := loginEmployee(t, c)
	var emp model.Employee
	require.NoError(t, db.Where("name_bidx = ?", pii.BlindIndex("设置测试员工")).First(&emp).Error)
	staffID := emp.StaffID

	// 先把 openid 清空，验证未绑微信时开启被拒。
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", staffID).
		Update("openid", "").Error)
	_, body := c.do("POST", "/api/employee/lead-notify", map[string]interface{}{"accepted": true}, token)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "绑定微信")

	// 绑上后开启成功。
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", staffID).
		Update("openid", "o-notify-on").Error)
	_, body = c.do("POST", "/api/employee/lead-notify", map[string]interface{}{"accepted": true}, token)
	require.EqualValues(t, 0, body["code"])
	require.NoError(t, db.First(&emp, "staff_id = ?", staffID).Error)
	require.True(t, emp.LeadNotify)

	// 重复开启幂等：审计仍只有一条。
	_, body = c.do("POST", "/api/employee/lead-notify", map[string]interface{}{"accepted": true}, token)
	require.EqualValues(t, 0, body["code"])
	var auditCount int64
	db.Model(&model.AuditLog{}).Where("action = ? AND target_id = ?",
		audit.ActionEmployeeLeadNotify, fmt.Sprint(staffID)).Count(&auditCount)
	require.EqualValues(t, 1, auditCount)

	// 关闭成功。
	_, body = c.do("POST", "/api/employee/lead-notify", map[string]interface{}{"accepted": false}, token)
	require.EqualValues(t, 0, body["code"])
	require.NoError(t, db.First(&emp, "staff_id = ?", staffID).Error)
	require.False(t, emp.LeadNotify)
}

// /api/employee/me 根级下发 leadNotify 开关，端上据此渲染开关态。
func TestEmployeeMeReturnsLeadNotify(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	loginAdmin(t, c) // loginEmployee 内部要建员工，需 admin cookie
	token := loginEmployee(t, c)
	var emp model.Employee
	require.NoError(t, db.Where("name_bidx = ?", pii.BlindIndex("设置测试员工")).First(&emp).Error)
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", emp.StaffID).
		Update("lead_notify", true).Error)

	_, body := c.do("GET", "/api/employee/me", nil, token)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, true, body["leadNotify"])
}

func rawCompanySource(t *testing.T, db *gorm.DB, id int64) string {
	t.Helper()
	var s string
	require.NoError(t, db.Table("leads").Select("source").Where("id = ?", id).Scan(&s).Error)
	return s
}

func TestLeadAdminListScopedFiltersAndSummary(t *testing.T) {
	r, db := setupStatEngine(t)
	s1 := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	s2 := mkStatEmployee(t, db, 2, "李四", "销售", "13800000091")
	c := newTestClient(r, t)

	for _, staff := range []int64{s1, s2} {
		_, body := c.do("POST", "/api/lead", leadSubmitBody(staff, true), "")
		require.EqualValues(t, 0, body["code"])
	}
	// 再把本企业第二条推到 following，验证状态筛选与汇总。
	p := leadSubmitBody(s1, true)
	p["name"], p["phone"] = "王芳", "13900139000"
	_, body := c.do("POST", "/api/lead", p, "")
	require.EqualValues(t, 0, body["code"])
	leadID := int64(body["data"].(map[string]interface{})["leadId"].(float64))
	require.NoError(t, db.Model(&model.Lead{}).Where("id = ?", leadID).
		Update("status", model.LeadStatusFollowing).Error)

	u1 := leadCompanyAdmin(t, db, 1, "leadcomp1")
	u2 := leadCompanyAdmin(t, db, 2, "leadcomp2")
	tok1, tok2 := leadLogin(t, c, u1), leadLogin(t, c, u2)

	_, body = c.do("GET", "/api/admin/leads", nil, tok1)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, 2, body["total"], "企业管理员只看本企业线索")
	summary := body["summary"].(map[string]interface{})
	require.EqualValues(t, 1, summary["new"])
	require.EqualValues(t, 1, summary["following"])
	list := body["data"].([]interface{})
	names := map[string]string{}
	for _, item := range list {
		row := item.(map[string]interface{})
		names[row["name"].(string)] = row["phone"].(string)
		require.Equal(t, "张三", row["staffName"], "同一员工的两条线索都应带出姓名")
	}
	require.Equal(t, "13800138000", names["张伟"], "后台要能读到解密后的明文")
	require.Equal(t, "13900139000", names["王芳"])

	_, body = c.do("GET", "/api/admin/leads", nil, tok2)
	require.EqualValues(t, 1, body["total"])

	// 状态 / 来源 / 精确keyword 三个筛选。
	_, body = c.do("GET", "/api/admin/leads?status=following", nil, tok1)
	require.EqualValues(t, 1, body["total"])
	_, body = c.do("GET", "/api/admin/leads?source=poster", nil, tok1)
	require.EqualValues(t, 2, body["total"])
	_, body = c.do("GET", "/api/admin/leads?keyword=13900139000", nil, tok1)
	require.EqualValues(t, 1, body["total"])
	_, body = c.do("GET", "/api/admin/leads?keyword=王芳", nil, tok1)
	require.EqualValues(t, 1, body["total"])

	// 坏参数必须显式拒绝，不能静默忽略成「筛了没生效」。
	for _, q := range []string{"?status=hack", "?source=hack", "?from=2026-02-31"} {
		_, body = c.do("GET", "/api/admin/leads"+q, nil, tok1)
		require.EqualValues(t, 1, body["code"], q)
	}
}

func TestLeadFollowAndCrossTenantGuard(t *testing.T) {
	r, db := setupStatEngine(t)
	s1 := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	s2 := mkStatEmployee(t, db, 2, "李四", "销售", "13800000091")
	c := newTestClient(r, t)

	_, body := c.do("POST", "/api/lead", leadSubmitBody(s1, true), "")
	require.EqualValues(t, 0, body["code"])
	id := int64(body["data"].(map[string]interface{})["leadId"].(float64))
	_, body = c.do("POST", "/api/lead", leadSubmitBody(s2, true), "")
	require.EqualValues(t, 0, body["code"])
	otherID := int64(body["data"].(map[string]interface{})["leadId"].(float64))

	u1 := leadCompanyAdmin(t, db, 1, "followcomp1")
	u2 := leadCompanyAdmin(t, db, 2, "followcomp2")
	tok1, tok2 := leadLogin(t, c, u1), leadLogin(t, c, u2)
	// 负责人必须是同企业账号。
	var owner model.Admin
	require.NoError(t, db.First(&owner, "username = ?", u1).Error)

	payload := map[string]interface{}{
		"status": model.LeadStatusWon, "ownerAdminId": owner.ID, "note": "已电话确认，下周到访",
	}
	_, body = c.do("PUT", "/api/admin/leads/"+strconv.FormatInt(id, 10)+"/follow", payload, tok1)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)

	var row model.Lead
	require.NoError(t, db.First(&row, "id = ?", id).Error)
	require.Equal(t, model.LeadStatusWon, row.Status)
	require.Equal(t, owner.ID, row.OwnerAdminID)
	require.Equal(t, "已电话确认，下周到访", row.Note, "AfterFind 应解密备注")

	var rawNote string
	require.NoError(t, db.Table("leads").Select("note").Where("id = ?", id).Scan(&rawNote).Error)
	require.True(t, strings.HasPrefix(rawNote, "v1:"), "跟进备注也必须加密落库")
	require.NotContains(t, rawNote, "下周到访")

	var logs []model.AuditLog
	require.NoError(t, db.Where("action = ?", "lead.follow").Find(&logs).Error)
	require.Len(t, logs, 1)
	require.NotContains(t, logs[0].Detail, "下周到访")

	// 别家管理员既看不到详情，也改不了状态。
	_, body = c.do("GET", "/api/admin/leads/"+strconv.FormatInt(id, 10), nil, tok2)
	require.EqualValues(t, 1, body["code"])
	_, body = c.do("PUT", "/api/admin/leads/"+strconv.FormatInt(id, 10)+"/follow", payload, tok2)
	require.EqualValues(t, 1, body["code"])
	// 把负责人设成别家企业账号也要拒绝。
	var otherAdmin model.Admin
	require.NoError(t, db.First(&otherAdmin, "username = ?", u2).Error)
	_, body = c.do("PUT", "/api/admin/leads/"+strconv.FormatInt(otherID, 10)+"/follow",
		assign(payload, "ownerAdminId", owner.ID), tok2)
	require.EqualValues(t, 1, body["code"])
}

func TestLeadWithdrawDeletesRowAndRejectsReplay(t *testing.T) {
	r, db := setupStatEngine(t)
	staff := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	c := newTestClient(r, t)

	_, body := c.do("POST", "/api/lead", leadSubmitBody(staff, true), "")
	require.EqualValues(t, 0, body["code"])
	d := body["data"].(map[string]interface{})
	token := d["revokeToken"].(string)

	_, body = c.do("DELETE", "/api/lead", map[string]interface{}{"token": token}, "")
	require.EqualValues(t, 0, body["code"])
	var count int64
	db.Model(&model.Lead{}).Count(&count)
	require.EqualValues(t, 0, count, "撤回必须物理删除，不留密文墓碑")

	_, body = c.do("DELETE", "/api/lead", map[string]interface{}{"token": token}, "")
	require.EqualValues(t, 1, body["code"])
	_, body = c.do("DELETE", "/api/lead", map[string]interface{}{"token": "bad-token"}, "")
	require.EqualValues(t, 1, body["code"])

	var logs []model.AuditLog
	require.NoError(t, db.Where("action = ?", "lead.withdraw").Find(&logs).Error)
	require.Len(t, logs, 1, "撤回执行过必须留痕，否则投诉时无从对账")
	require.NotContains(t, logs[0].Detail, token)
}

func TestLeadPublicRoutesHaveLimiter(t *testing.T) {
	src := stripGoComments(readHandlerSource(t, "lead.go"))
	calls := scanRouteCalls(src)
	var create []routeCall
	for _, call := range calls {
		if strings.Contains(call.text, `"/api/lead"`) {
			create = append(create, call)
		}
	}
	require.Len(t, create, 2, "应恰好有 POST / DELETE 两条公开留资路由")
	for _, call := range create {
		if strings.Contains(call.text, `r.POST`) {
			require.Contains(t, call.text, "leadLimiter(db).Handler()",
				"公开留资是写库端点，限流中间件必须在 handler 之前")
		}
	}
	require.Contains(t, src, `"lead:" + c.ClientIP()`, "限流桶键必须带前缀，不能与埋点桶串用")
}

// 让 HTTP 状态码也过一遍：公开接口错误语义必须是 200 + code:1，
// 而不是 4xx（端上 request.ts 只按 code 判业务失败）。
func TestLeadHTTPStatusAlways200(t *testing.T) {
	r, _ := setupStatEngine(t)
	c := newTestClient(r, t)
	code, _ := c.do(http.MethodPost, "/api/lead", map[string]interface{}{}, "")
	require.Equal(t, http.StatusOK, code)
}

func TestLeadConversionAnalysis(t *testing.T) {
	r, db := setupStatEngine(t)
	s1 := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	c := newTestClient(r, t)

	// 三个访客看张三的名片（visit），两个留资
	v1, v2, v3 := "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "11111111-2222-4ccc-8ddd-eeeeeeeeeeee", "33333333-4444-4ccc-8ddd-eeeeeeeeeeee"
	for _, v := range []string{v1, v2, v3} {
		mkStatEventWithVisitor(t, db, s1, "visit", dayOffset(0), v, "scan")
	}
	for _, v := range []string{v1, v2} {
		_, body := c.do("POST", "/api/lead", map[string]interface{}{
			"staffId": s1, "name": "访客" + v[:4], "phone": "13800138000",
			"need": "咨询", "visitor": v, "sessionId": trackAnonSession, "consent": true,
			"source": "scan",
		}, "")
		require.EqualValues(t, 0, body["code"])
	}

	leadCompanyAdmin(t, db, 1, "convcomp1")
	tok1 := leadLogin(t, c, "convcomp1")

	_, body := c.do("GET", "/api/admin/leads/conversion", nil, tok1)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	data := body["data"].(map[string]interface{})
	require.EqualValues(t, 3, data["totalVisitors"], "三个独立访客")
	require.EqualValues(t, 2, data["totalLeads"], "两条线索")
	require.EqualValues(t, 2, data["convertedVisitors"], "两个访客留了资")
	require.InDelta(t, 0.6667, data["conversionRate"], 0.01, "转化率 2/3")

	bySource := data["bySource"].([]interface{})
	require.Len(t, bySource, 6, "六个来源各一行")
	scan := bySource[0].(map[string]interface{})
	require.Equal(t, "scan", scan["source"])
	require.EqualValues(t, 3, scan["visitors"])
	require.EqualValues(t, 2, scan["leads"])

	// 企业 2 看不到企业 1 的转化
	u2 := leadCompanyAdmin(t, db, 2, "convcomp2")
	tok2 := leadLogin(t, c, u2)
	_, body = c.do("GET", "/api/admin/leads/conversion", nil, tok2)
	require.EqualValues(t, 0, body["code"])
	data2 := body["data"].(map[string]interface{})
	require.EqualValues(t, 0, data2["totalVisitors"], "企业 2 没有访客")
}

func mkStatEventWithVisitor(t *testing.T, db *gorm.DB, staffID int64, eventType, date, visitor, source string) {
	t.Helper()
	require.NoError(t, db.Create(&model.StatEvent{
		StaffID: staffID, EventType: eventType, StatDate: date, Source: source,
		VisitorBid: pii.BlindIndex(visitor), SessionID: trackAnonSession,
	}).Error)
}

func TestCheckLeadSLASendsNotificationAndMarksNotified(t *testing.T) {
	_, db := setupStatEngine(t)
	s1 := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	// 两条新线索：一条 5 天前（超时），一条今天（未超时）
	oldLead := model.Lead{
		CompanyID: 1, StaffID: s1, Status: model.LeadStatusNew,
		VisitorBid: pii.BlindIndex("v-old"), SessionID: "cccc-dddd",
		Source: "scan", CreatedAt: time.Now().AddDate(0, 0, -5),
		Name: "旧访客", Phone: "13800138000", Need: "旧需求",
		RevokeBid: pii.BlindIndex("token-old"),
	}
	require.NoError(t, db.Create(&oldLead).Error)
	newLead := model.Lead{
		CompanyID: 1, StaffID: s1, Status: model.LeadStatusNew,
		VisitorBid: pii.BlindIndex("v-new"), SessionID: "gggg-hhhh",
		Source: "scan", CreatedAt: time.Now(),
		Name: "新访客", Phone: "13900139000", Need: "新需求",
		RevokeBid: pii.BlindIndex("token-new"),
	}
	require.NoError(t, db.Create(&newLead).Error)

	leadCompanyAdmin(t, db, 1, "slacomp1")
	// 开启待办提醒 + 绑定微信
	require.NoError(t, db.Model(&model.Admin{}).
		Where("username = ?", "slacomp1").
		Updates(map[string]any{"todo_subscribe": true, "wx_openid": "test_openid_1"}).Error)

	// 手动触发检查
	CheckLeadSLA(db, config.Config{}, time.Now())

	// 旧线索应被标记
	var oldRow model.Lead
	require.NoError(t, db.First(&oldRow, "id = ?", oldLead.ID).Error)
	require.NotNil(t, oldRow.SLANotifiedAt, "超时线索应标记 sla_notified_at")

	// 新线索不应被标记
	var newRow model.Lead
	require.NoError(t, db.First(&newRow, "id = ?", newLead.ID).Error)
	require.Nil(t, newRow.SLANotifiedAt, "未超时线索不应标记")

	// 再次触发不应重复发（旧线索已标记）
	CheckLeadSLA(db, config.Config{}, time.Now())
	var oldRow2 model.Lead
	require.NoError(t, db.First(&oldRow2, "id = ?", oldLead.ID).Error)
	// sla_notified_at 不应被覆盖（值不变）
	require.Equal(t, oldRow.SLANotifiedAt, oldRow2.SLANotifiedAt)
}

// 员工端线索：只看自己名下的，改状态只动 status。
//
// 钉两条边界：
//  1. staff_id 是最严的隔离——别人的线索连 count 都不该出现；
//  2. 员工改状态不能碰 note：管理端 /follow 是全字段覆盖，员工端若复用它，
//     点一下「已联系」就把管理员写的跟进备注清成空串。
func TestEmployeeLeadScopedToSelfAndStatusOnly(t *testing.T) {
	r, db := setupStatEngine(t)
	hash, err := auth.HashPassword("pass123456")
	require.NoError(t, err)
	mk := func(name, phone string) model.Employee {
		e := model.Employee{
			CompanyID: 1, Name: name, Title: "工程师", Phone: phone,
			Status: "enabled", PasswordHash: hash,
		}
		require.NoError(t, db.Create(&e).Error)
		return e
	}
	e1, e2 := mk("张三", "13800000101"), mk("李四", "13800000102")
	c := newTestClient(r, t)

	// 两位员工各收到一条留资
	leadIDs := make([]int64, 0, 2)
	for _, sid := range []int64{e1.StaffID, e2.StaffID} {
		_, body := c.do("POST", "/api/lead", leadSubmitBody(sid, true), "")
		require.EqualValues(t, 0, body["code"], "回包：%v", body)
		leadIDs = append(leadIDs, int64(body["data"].(map[string]interface{})["leadId"].(float64)))
	}

	// 员工 A 登录
	_, body := c.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": e1.Phone, "password": "pass123456",
	}, "")
	require.EqualValues(t, 0, body["code"], "登录回包：%v", body)
	empToken := body["token"].(string)

	_, body = c.do("GET", "/api/employee/leads", nil, empToken)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, 1, body["total"], "员工只能看到自己名片带来的线索")
	rows := body["data"].([]interface{})
	require.Len(t, rows, 1)
	got := rows[0].(map[string]interface{})
	require.EqualValues(t, leadIDs[0], got["id"])
	require.Equal(t, "张伟", got["name"], "员工要看得到访客明文，否则没法联系")
	// 管理字段不进员工端：负责人与备注是管理动作，员工看到也无从操作。
	require.NotContains(t, got, "ownerAdminId")
	require.NotContains(t, got, "note")

	// 改不到别人的线索
	_, body = c.do("PUT", fmt.Sprintf("/api/employee/leads/%d/status", leadIDs[1]),
		map[string]interface{}{"status": "won"}, empToken)
	require.EqualValues(t, 1, body["code"], "跨员工改线索必须拒绝")

	// 管理员先写备注，员工改状态后不能被清掉
	adminToken := loginAdmin(t, c)
	_, body = c.do("PUT", fmt.Sprintf("/api/admin/leads/%d/follow", leadIDs[0]),
		map[string]interface{}{"status": "following", "ownerAdminId": 0, "note": "已加微信"},
		adminToken)
	require.EqualValues(t, 0, body["code"], "管理端跟进回包：%v", body)

	_, body = c.do("PUT", fmt.Sprintf("/api/employee/leads/%d/status", leadIDs[0]),
		map[string]interface{}{"status": "won"}, empToken)
	require.EqualValues(t, 0, body["code"], "员工改状态回包：%v", body)

	var row model.Lead
	require.NoError(t, db.First(&row, "id = ?", leadIDs[0]).Error)
	require.Equal(t, model.LeadStatusWon, row.Status)
	require.Equal(t, "已加微信", row.Note, "员工改状态不能覆盖管理员写的备注")
}

// exportLeadsCSV 直发请求拿原始响应体：CSV 不是 JSON，走 c.do 会在解析那一步失败。
// cookie 从 jar 里带（PC 后台是 httpOnly Cookie 鉴权）。
func exportLeadsCSV(t *testing.T, c *testClient, query string) (http.Header, []byte) {
	t.Helper()
	pairs := make([]string, 0, len(c.cookies))
	for k, v := range c.cookies {
		pairs = append(pairs, k+"="+v)
	}
	req := httptest.NewRequest("GET", "/api/admin/leads/export"+query, nil)
	req.Header.Set("Cookie", strings.Join(pairs, "; "))
	w := httptest.NewRecorder()
	c.r.ServeHTTP(w, req)
	return w.Header(), w.Body.Bytes()
}

func readCSV(t *testing.T, raw []byte) [][]string {
	t.Helper()
	rd := csv.NewReader(bytes.NewReader(bytes.TrimPrefix(raw, []byte("\xEF\xBB\xBF"))))
	rows, err := rd.ReadAll()
	require.NoError(t, err)
	return rows
}

// 线索导出：明文出表、中文标签、筛选生效、空结果报错、审计留痕。
//
// 跨租户隔离没在这里重复测：本用例登录的是平台超管（本就跨租户），
// 企业管理员那层由 leadFilteredQuery 的 scopeCond 保证，
// 列表用例 TestLeadAdminListScopedFiltersAndSummary 覆盖的是同一个函数。
func TestLeadExportCSVContentFilterAndAudit(t *testing.T) {
	r, db := setupStatEngine(t)
	s1 := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	c := newTestClient(r, t)
	loginAdmin(t, c)

	_, body := c.do("POST", "/api/lead", leadSubmitBody(s1, true), "")
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	leadID := int64(body["data"].(map[string]interface{})["leadId"].(float64))
	_, body = c.doWithCookie("PUT", fmt.Sprintf("/api/admin/leads/%d/follow", leadID),
		map[string]interface{}{"status": "won", "ownerAdminId": 0, "note": "已成交，走合同"})
	require.EqualValues(t, 0, body["code"], "跟进回包：%v", body)

	hdr, raw := exportLeadsCSV(t, c, "")
	require.Contains(t, hdr.Get("Content-Type"), "text/csv")
	require.Contains(t, hdr.Get("Content-Disposition"), "leads.csv")
	// 没有 BOM 时 Excel 按本地代码页解析，中文全乱码——而「用 Excel 打开」
	// 正是这个接口存在的理由。
	require.True(t, bytes.HasPrefix(raw, []byte("\xEF\xBB\xBF")), "CSV 必须带 UTF-8 BOM")

	rows := readCSV(t, raw)
	require.Equal(t, []string{"提交时间", "姓名", "手机号", "来访单位", "需求",
		"来源", "所属员工", "状态", "负责人", "备注"}, rows[0])
	require.Len(t, rows, 2, "表头 + 一条线索")
	row := rows[1]
	require.Equal(t, "张伟", row[1], "导出的必须是解密后的明文")
	require.Equal(t, "13800138000", row[2])
	require.Equal(t, "某某公司", row[3])
	require.Equal(t, "海报", row[5], "来源要出中文，不能把 poster 丢给客户猜")
	require.Equal(t, "张三", row[6])
	require.Equal(t, "已成交", row[7])
	require.Equal(t, "已成交，走合同", row[9])

	// 筛选后无数据：报错，不给只有表头的空文件——空文件会让人以为
	// 「导出成功了只是没数据」，实际是筛选条件选错了。
	hdr2, raw2 := exportLeadsCSV(t, c, "?status=new")
	require.Contains(t, hdr2.Get("Content-Type"), "json")
	var fail map[string]interface{}
	require.NoError(t, json.Unmarshal(raw2, &fail))
	require.EqualValues(t, 1, fail["code"])
	require.Contains(t, fail["msg"], "没有线索")

	// 审计：导出这件事必须能追溯到人，但 detail 里不能出现任何 PII。
	var logs []model.AuditLog
	require.NoError(t, db.Where("action = ?", "lead.export").Find(&logs).Error)
	require.Len(t, logs, 1, "失败的导出不记审计，成功的记一条")
	require.Contains(t, logs[0].Detail, `"count":1`)
	for _, secret := range []string{"张伟", "13800138000", "已成交，走合同"} {
		require.NotContains(t, logs[0].Detail, secret, "审计日志本身是明文可查的，不能塞 PII")
	}
}
