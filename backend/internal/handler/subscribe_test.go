package handler

import (
	"fmt"
	"testing"

	"weichuan/internal/config"
	"weichuan/internal/license"
	"weichuan/internal/model"
	"weichuan/internal/setting"
	"weichuan/internal/wechat"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 审核结果订阅消息的测试。
//
// 这条链路的失败模式都很安静——审批照样成功、页面照样返回 code:0，
// 只有员工手机上少了那条通知。所以测试必须钉住四件事：
//  1. 审批/驳回**真的会**触发通知（少接一个 dispatch 就静默失效）；
//  2. 模板字段按配置的顺序填，不是写死的 thing1/phrase2/thing3；
//  3. 没 openid / 没配模板 / 字段数不对时**不发**，且不影响审批结果；
//  4. 用户没订阅（43101）时审批仍然是成功——通知失败绝不能回滚业务。

// sentMsg 捕获到的一次发送。
type sentMsg struct {
	cfg wechat.Config
	msg wechat.SubscribeMsg
}

// stubSubscribe 把发送替换成同步记录器。
//
// 同时把 dispatch 改成同步执行：线上是 goroutine（http.Post 没有超时，
// 微信卡住会把审批接口一起拖死），但测试必须能同步断言，
// 否则断言与 goroutine 竞争，时绿时红。
func stubSubscribe(t *testing.T, err error) *[]sentMsg {
	t.Helper()
	got := []sentMsg{}
	oldSend, oldDispatch := sendSubscribe, dispatch
	sendSubscribe = func(cfg wechat.Config, m wechat.SubscribeMsg) error {
		got = append(got, sentMsg{cfg: cfg, msg: m})
		return err
	}
	dispatch = func(fn func()) { fn() }
	t.Cleanup(func() { sendSubscribe, dispatch = oldSend, oldDispatch })
	return &got
}

// useSetting 临时改一个系统设置项，用例结束还原（setting 是进程内单例，
// 不还原会污染后续用例——同 hardening_test.go 的做法）。
func useSetting(t *testing.T, key, val string) {
	t.Helper()
	old := setting.GetString(key, "")
	require.NoError(t, setting.Upsert(key, val))
	t.Cleanup(func() { _ = setting.Upsert(key, old) })
}

// enableAuditTemplate 把「审核结果通知」配成可用状态。
func enableAuditTemplate(t *testing.T, fields string) {
	t.Helper()
	useSetting(t, "wx_tmpl_audit", "TPL-AUDIT")
	if fields != "" {
		useSetting(t, "wx_tmpl_audit_fields", fields)
	}
}

// TestSubscribeConfigEndpoint 小程序在调 wx.requestSubscribeMessage 之前要知道模板 ID。
// 未配置时必须是**空串**而不是报错：小程序据此跳过授权请求，
// 否则会弹一个「没有任何模板」的窗（微信对空 tmplIds 直接 fail，用户看到点了没反应）。
func TestSubscribeConfigEndpoint(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)

	_, body := c.do("GET", "/api/subscribe/config", nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "", body["data"].(map[string]interface{})["auditTemplateId"],
		"未配置时应回空串，不是报错")

	enableAuditTemplate(t, "")
	_, body = c.do("GET", "/api/subscribe/config", nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "TPL-AUDIT", body["data"].(map[string]interface{})["auditTemplateId"])
}

// TestApproveSendsAuditNotification 开通申请通过 → 给申请人发一条。
func TestApproveSendsAuditNotification(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	sent := stubSubscribe(t, nil)
	enableAuditTemplate(t, "")

	_, body := c.do("POST", "/api/apply/open", map[string]interface{}{
		"name": "订阅甲", "phone": "13800002001", "title": "销售", "openid": "o-sub-1",
	}, "")
	require.EqualValues(t, 0, body["code"])

	id := findApplyIDByPhone(t, c, adminToken, "13800002001")
	require.NotZero(t, id)
	_, body = c.do("POST", fmt.Sprintf("/api/admin/apply/open/%d/approve", id), nil, adminToken)
	require.EqualValues(t, 0, body["code"], "审批本身必须成功")

	require.Len(t, *sent, 1, "审批通过必须发出一条通知")
	m := (*sent)[0].msg
	require.Equal(t, "o-sub-1", m.ToUser, "接收者是申请人（申请时带的 openid 已写进员工记录）")
	require.Equal(t, "TPL-AUDIT", m.TemplateID)
	// 审核结果通知统一落到免登录结果页：申请人拿着签名凭证就能看到进度与驳回理由，
	// 不再甩到 login 页（访客根本没账号、点开只能看到登录框）。
	require.Equal(t, "pages/apply/result/result?kind=open", m.Page)
	require.Equal(t, "名片开通申请", m.Data["thing1"])
	require.Equal(t, "审核通过", m.Data["phrase2"])
	// 备注里绝不能出现初始密码：订阅消息会进微信服务通知，可能直接显示在锁屏上。
	// 而且他不需要密码——点开小程序就能微信一键登录。
	require.NotContains(t, m.Data["thing3"], body["initialPassword"], "通知里不能带初始密码")
	require.Contains(t, m.Data["thing3"], "微信一键登录")
}

// TestRejectSendsAuditNotification 驳回也要发——「没通过」比「通过了」更需要通知，
// 否则申请人只会一直等，而管理员以为已经告诉他了。
func TestRejectSendsAuditNotification(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	sent := stubSubscribe(t, nil)
	enableAuditTemplate(t, "")

	_, body := c.do("POST", "/api/apply/open", map[string]interface{}{
		"name": "订阅乙", "phone": "13800002002", "openid": "o-sub-2",
	}, "")
	require.EqualValues(t, 0, body["code"])
	id := findApplyIDByPhone(t, c, adminToken, "13800002002")
	require.NotZero(t, id)

	_, body = c.do("POST", fmt.Sprintf("/api/admin/apply/open/%d/reject", id),
		map[string]interface{}{"reason": "手机号不属于本公司"}, adminToken)
	require.EqualValues(t, 0, body["code"])

	require.Len(t, *sent, 1)
	m := (*sent)[0].msg
	require.Equal(t, "o-sub-2", m.ToUser)
	require.Equal(t, "未通过", m.Data["phrase2"])
	require.Equal(t, "手机号不属于本公司", m.Data["thing3"], "驳回理由就是用户最想知道的东西")
	require.Equal(t, "pages/apply/result/result?kind=open", m.Page, "驳回也要落到结果页，让申请人能查到驳回理由")
}

// 驳回没填理由：给一句中性的说明，而不是把空串塞进模板（空值会被微信回 47003）。
func TestRejectWithoutReasonUsesFallback(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	sent := stubSubscribe(t, nil)
	enableAuditTemplate(t, "")

	_, body := c.do("POST", "/api/apply/open", map[string]interface{}{
		"name": "订阅丙", "phone": "13800002003", "openid": "o-sub-3",
	}, "")
	require.EqualValues(t, 0, body["code"])
	id := findApplyIDByPhone(t, c, adminToken, "13800002003")

	_, body = c.do("POST", fmt.Sprintf("/api/admin/apply/open/%d/reject", id), nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.Len(t, *sent, 1)
	require.NotEmpty(t, (*sent)[0].msg.Data["thing3"], "空备注会被微信回 47003")
}

// 申请时没带 openid（老客户端 / 未同意隐私）：没有可送达的通道，静默跳过。
// 不能因此让审批失败——没绑微信的员工照样要能开通。
func TestApproveSkipsWhenNoOpenID(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	sent := stubSubscribe(t, nil)
	enableAuditTemplate(t, "")

	_, body := c.do("POST", "/api/apply/open", map[string]interface{}{
		"name": "订阅丁", "phone": "13800002004",
	}, "")
	require.EqualValues(t, 0, body["code"])
	id := findApplyIDByPhone(t, c, adminToken, "13800002004")

	_, body = c.do("POST", fmt.Sprintf("/api/admin/apply/open/%d/approve", id), nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.Empty(t, *sent, "没有 openid 就不该尝试发送")
}

// 未配置模板 ID：功能未启用，静默跳过（不是错误）。
func TestApproveSkipsWhenTemplateUnset(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	sent := stubSubscribe(t, nil)
	useSetting(t, "wx_tmpl_audit", "") // 显式置空

	_, body := c.do("POST", "/api/apply/open", map[string]interface{}{
		"name": "订阅戊", "phone": "13800002005", "openid": "o-sub-5",
	}, "")
	require.EqualValues(t, 0, body["code"])
	id := findApplyIDByPhone(t, c, adminToken, "13800002005")

	_, body = c.do("POST", fmt.Sprintf("/api/admin/apply/open/%d/approve", id), nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.Empty(t, *sent)
}

// 字段数不是 3：配置写错了。宁可不发也不发一条字段错位的通知
// （字段错位会被微信回 47003，而 47003 的原始 errmsg 完全看不出是「少填了一项」）。
func TestAuditNotifySkipsOnBadFieldConfig(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	sent := stubSubscribe(t, nil)
	enableAuditTemplate(t, "thing1,phrase2") // 少一项

	_, body := c.do("POST", "/api/apply/open", map[string]interface{}{
		"name": "订阅己", "phone": "13800002006", "openid": "o-sub-6",
	}, "")
	require.EqualValues(t, 0, body["code"])
	id := findApplyIDByPhone(t, c, adminToken, "13800002006")

	_, body = c.do("POST", fmt.Sprintf("/api/admin/apply/open/%d/approve", id), nil, adminToken)
	require.EqualValues(t, 0, body["code"], "配置错误不能让审批失败")
	require.Empty(t, *sent, "字段数不对时不发")
}

// 字段名按配置走，不写死：运营换个模板（thing2/thing3/phrase1）时不该改代码。
func TestAuditNotifyUsesConfiguredFields(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	sent := stubSubscribe(t, nil)
	enableAuditTemplate(t, " thing4 , phrase9 , thing7 ") // 带空格，应被 trim

	_, body := c.do("POST", "/api/apply/open", map[string]interface{}{
		"name": "订阅庚", "phone": "13800002007", "openid": "o-sub-7",
	}, "")
	require.EqualValues(t, 0, body["code"])
	id := findApplyIDByPhone(t, c, adminToken, "13800002007")
	_, body = c.do("POST", fmt.Sprintf("/api/admin/apply/open/%d/approve", id), nil, adminToken)
	require.EqualValues(t, 0, body["code"])

	require.Len(t, *sent, 1)
	m := (*sent)[0].msg
	require.Equal(t, "名片开通申请", m.Data["thing4"])
	require.Equal(t, "审核通过", m.Data["phrase9"])
	require.Contains(t, m.Data, "thing7")
}

// 用户没订阅（43101）：审批必须照样成功。一次性订阅「同意一次只能发一条」，
// 所以这个失败每天都会发生很多次，它绝不能回滚业务，也不能让审批接口报错。
func TestAuditNotifyNotGrantedStillApproves(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	stubSubscribe(t, &wechat.APIError{Code: wechat.ErrSubscribeNoPermission, Msg: "user refuse"})
	enableAuditTemplate(t, "")

	_, body := c.do("POST", "/api/apply/open", map[string]interface{}{
		"name": "订阅辛", "phone": "13800002008", "openid": "o-sub-8",
	}, "")
	require.EqualValues(t, 0, body["code"])
	id := findApplyIDByPhone(t, c, adminToken, "13800002008")

	_, body = c.do("POST", fmt.Sprintf("/api/admin/apply/open/%d/approve", id), nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.NotZero(t, body["staffId"], "员工照建，账号照发")

	// 员工确实建出来了：用返回的初始密码能登录
	_, body = c.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": "13800002008", "password": body["initialPassword"],
	}, "")
	require.EqualValues(t, 0, body["code"])
}

// 修改审核通过 → 通知员工本人（接收者 openid 在员工记录上，不在申请行上）。
func TestModifyApproveSendsAuditNotification(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	sent := stubSubscribe(t, nil)
	enableAuditTemplate(t, "")

	// 先走开通申请建出一个带 openid 的员工
	_, body := c.do("POST", "/api/apply/open", map[string]interface{}{
		"name": "改资料甲", "phone": "13800002009", "openid": "o-mod-1",
	}, "")
	require.EqualValues(t, 0, body["code"])
	openID := findApplyIDByPhone(t, c, adminToken, "13800002009")
	_, body = c.do("POST", fmt.Sprintf("/api/admin/apply/open/%d/approve", openID), nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	staffID := int64(body["staffId"].(float64))
	initPwd := body["initialPassword"].(string)
	*sent = (*sent)[:0] // 清掉开通那一条

	_, body = c.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": "13800002009", "password": initPwd,
	}, "")
	require.EqualValues(t, 0, body["code"])
	empToken := body["token"].(string)

	// 员工提交资料修改（进 pending）
	_, body = c.do("PUT", "/api/employee/me", map[string]interface{}{"title": "销售总监"}, empToken)
	require.EqualValues(t, 0, body["code"])

	// 找到这条修改申请并审批通过
	_, body = c.do("GET", "/api/admin/apply/modify?status=pending", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	var modID int64
	for _, it := range body["data"].([]interface{}) {
		m := it.(map[string]interface{})
		if int64(m["staffId"].(float64)) == staffID {
			modID = int64(m["id"].(float64))
		}
	}
	require.NotZero(t, modID, "应能找到刚提交的修改申请")

	_, body = c.do("POST", fmt.Sprintf("/api/admin/apply/modify/%d/approve", modID), nil, adminToken)
	require.EqualValues(t, 0, body["code"])

	require.Len(t, *sent, 1)
	m := (*sent)[0].msg
	require.Equal(t, "o-mod-1", m.ToUser, "接收者是员工本人的 openid")
	require.Equal(t, "名片资料修改", m.Data["thing1"])
	require.Equal(t, "审核通过", m.Data["phrase2"])
	require.Equal(t, "pages/employee/me/me", m.Page)
}

// clipRunes 按字符截断：微信的 thing ≤20 字符、phrase ≤5 字符都按字符算。
// 按字节切会把汉字劈成半个，微信收到非法 UTF-8 回 47003，
// 现象是「明明配好了却发不出去」。
func TestClipRunes(t *testing.T) {
	require.Equal(t, "短", clipRunes("短", 20))
	require.Equal(t, "一二三", clipRunes("一二三四五", 3))
	require.Equal(t, "", clipRunes("   ", 20))
	// 20 个汉字正好不被截断
	long := "一二三四五六七八九十一二三四五六七八九十"
	require.Equal(t, long, clipRunes(long, 20))
	require.Equal(t, 20, len([]rune(clipRunes(long+"多", 20))))
}

// TestSubscribeConfigPerCompany 走 HTTP 验证：配置接口按 companyId 返回对应模板。
// 取值链与 wxAppOf 一致：
//   - 企业独立版（own AppID+AppSecret 且配了模板）→ 自家模板；
//   - 不传 companyId → 回落全局 sys_setting.wx_tmpl_audit；
//   - 企业独立版但没配模板 → 视为关闭（不回落平台模板，AppID 不同必失败），回空串；
//   - 凭据不完整（只有 AppID 没 AppSecret，与 wxAppOf 同口径算「走全局 token」）→ 回落全局。
func TestSubscribeConfigPerCompany(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	useSetting(t, "wx_tmpl_audit", "TPL-GLOBAL")

	// 给 2 号企业配独立凭据 + 订阅模板
	_, body := c.do("PUT", "/api/admin/companies/2/wechat", map[string]interface{}{
		"appId": "wxent222", "appSecret": "secret222",
		"subscribeTmplId": "TPL-ENT-2", "subscribeTmplFields": "thing9,thing8,thing7",
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "响应：%v", body)

	// 查配置带 companyId=2 → 自家模板
	_, body = c.do("GET", "/api/subscribe/config?companyId=2", nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "TPL-ENT-2", body["data"].(map[string]interface{})["auditTemplateId"])

	// 不传 companyId → 回落全局
	_, body = c.do("GET", "/api/subscribe/config", nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "TPL-GLOBAL", body["data"].(map[string]interface{})["auditTemplateId"])

	// 配了独立凭据但没配模板的企业（3 号）→ 视为关闭，配置接口回空串
	_, body = c.do("PUT", "/api/admin/companies/3/wechat", map[string]interface{}{
		"appId": "wxent333", "appSecret": "secret333",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/subscribe/config?companyId=3", nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "", body["data"].(map[string]interface{})["auditTemplateId"])

	// 凭据不完整（只有 AppID 没有 AppSecret）→ 与 wxAppOf 同口径走全局 token，
	// 模板也该走全局而不是用企业自己那个（那会因 AppID 不匹配而失败）
	_, body = c.do("PUT", "/api/admin/companies/4/wechat", map[string]interface{}{
		"appId": "wxent444", "subscribeTmplId": "TPL-SHOULD-NOT-USE",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/subscribe/config?companyId=4", nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, "TPL-GLOBAL", body["data"].(map[string]interface{})["auditTemplateId"],
		"凭据不完整时回落全局模板")
}

// ---- 管理员待办提醒 ----

// enableAdminTodoTemplate 把「管理员待办提醒」配成可用状态。
func enableAdminTodoTemplate(t *testing.T, fields string) {
	t.Helper()
	useSetting(t, "wx_tmpl_admin_todo", "TPL-TODO")
	if fields != "" {
		useSetting(t, "wx_tmpl_admin_todo_fields", fields)
	}
}

func seedTodoAdmin(t *testing.T, db *gorm.DB, companyID int64, openid string, subscribed bool) {
	t.Helper()
	require.NoError(t, db.Create(&model.Admin{
		CompanyID: companyID, Username: "todo-" + openid, PasswordHash: "unused",
		WXOpenID: openid, TodoSubscribe: subscribed,
	}).Error)
}

// 只有显式开启过提醒的管理员才收得到：绑定微信只是为了免密登录，
// 不能据此推断他愿意收推送。字段顺序也必须用配置值，不能写死。
func TestNotifyAdminTodoOnlyToSubscribedAdmins(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	sent := stubSubscribe(t, nil)
	enableAdminTodoTemplate(t, "thing7,thing8,thing9")
	seedTodoAdmin(t, db, 1, "o-admin-on", true)
	seedTodoAdmin(t, db, 1, "o-admin-off", false)

	notifyAdminTodo(db, config.Config{}, adminTodoNotice{
		CompanyID: 1,
		Subject:   "开通申请待审核",
		Summary:   "1 条新申请待处理",
		Remark:    "点开卡片直达开通队列",
		Page:      "pages/admin/apply/apply?tab=open",
	})()

	require.Len(t, *sent, 1, "未开启提醒的管理员不能收到推送")
	m := (*sent)[0].msg
	require.Equal(t, "o-admin-on", m.ToUser)
	require.Equal(t, "TPL-TODO", m.TemplateID)
	require.Equal(t, "pages/admin/apply/apply?tab=open", m.Page)
	require.Equal(t, "开通申请待审核", m.Data["thing7"])
	require.Equal(t, "1 条新申请待处理", m.Data["thing8"])
	require.Equal(t, "点开卡片直达开通队列", m.Data["thing9"])
}

func TestAdminTodoConfigEndpoint(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	_, body := c.do("GET", "/api/subscribe/config", nil, "")
	require.Equal(t, "", body["data"].(map[string]interface{})["adminTodoTemplateId"])

	enableAdminTodoTemplate(t, "")
	_, body = c.do("GET", "/api/subscribe/config", nil, "")
	require.Equal(t, "TPL-TODO", body["data"].(map[string]interface{})["adminTodoTemplateId"])

	// 企业独立版必须用自己的模板，与审核模板分开配；配了凭据却没配待办模板时视为关闭。
	_, body = c.do("PUT", "/api/admin/companies/2/wechat", map[string]interface{}{
		"appId": "wxent222", "appSecret": "secret222",
		"subscribeTmplId": "TPL-AUDIT-ENT", "adminTodoTmplId": "TPL-TODO-ENT",
		"adminTodoTmplFields": "thing6,thing5,thing4",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/subscribe/config?companyId=2", nil, "")
	data := body["data"].(map[string]interface{})
	require.Equal(t, "TPL-AUDIT-ENT", data["auditTemplateId"])
	require.Equal(t, "TPL-TODO-ENT", data["adminTodoTemplateId"], "待办模板不能借审核模板")

	_, body = c.do("PUT", "/api/admin/companies/3/wechat", map[string]interface{}{
		"appId": "wxent333", "appSecret": "secret333", "subscribeTmplId": "TPL-AUDIT-3",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/subscribe/config?companyId=3", nil, "")
	require.Equal(t, "", body["data"].(map[string]interface{})["adminTodoTemplateId"],
		"独立凭据却没配待办模板：不回落平台模板")
}

func TestOpenApplyTriggersAdminTodo(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	sent := stubSubscribe(t, nil)
	enableAdminTodoTemplate(t, "")
	seedTodoAdmin(t, db, 1, "o-boss", true)

	_, body := c.do("POST", "/api/apply/open", map[string]interface{}{
		"name": "待办通知甲", "phone": "13800003001", "title": "销售",
	}, "")
	require.EqualValues(t, 0, body["code"])
	require.Len(t, *sent, 1, "提交开通申请必须触发一条管理员待办")
	require.Equal(t, "o-boss", (*sent)[0].msg.ToUser)
	require.Contains(t, (*sent)[0].msg.Page, "tab=open")
	require.NotContains(t, (*sent)[0].msg.Data["thing1"], "待办通知甲",
		"待办卡片可能显示在锁屏上，不写申请人姓名")
}

func TestModifyApplyTriggersAdminTodo(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	sent := stubSubscribe(t, nil)
	enableAdminTodoTemplate(t, "")
	seedTodoAdmin(t, db, 1, "o-boss", true)
	// loginEmployee 要先有 admin Cookie 才能建员工，这里补上登录（见 settings_test.go）。
	loginAdmin(t, c)
	empToken := loginEmployee(t, c)

	_, body := c.do("PUT", "/api/employee/me", map[string]interface{}{
		"name": "资料改名", "phone": "13900000999", "title": "新职位",
	}, empToken)
	require.EqualValues(t, 0, body["code"])
	require.Len(t, *sent, 1, "提交名片修改必须触发一条管理员待办")
	require.Contains(t, (*sent)[0].msg.Page, "tab=modify")
}

func TestRiskyMediaTriggersAdminTodoOnce(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	sent := stubSubscribe(t, nil)
	enableAdminTodoTemplate(t, "")
	seedTodoAdmin(t, db, 1, "o-boss", true)
	row := seedCheckRow(t, db, model.MediaCheckPending, "todo/a.jpg")

	ev := wechat.MediaCheckEvent{TraceID: row.TraceID, Suggest: "risky", Label: 20001}
	require.NoError(t, applyMediaCheckEvent(db, config.Config{}, ev))
	require.Len(t, *sent, 1)
	require.Equal(t, "pages/admin/sec/sec", (*sent)[0].msg.Page)

	// 微信会对同一结论重推；重推不该再消耗管理员的一次性订阅配额。
	require.NoError(t, applyMediaCheckEvent(db, config.Config{}, ev))
	require.Len(t, *sent, 1)
}

func TestLicenseReminderNotifierTargetsTenantAdminsOnly(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	sent := stubSubscribe(t, nil)
	enableAdminTodoTemplate(t, "")
	seedTodoAdmin(t, db, 1, "o-boss", true)
	notify := LicenseReminderNotifier(db, config.Config{})

	notify(license.Reminder{
		Scope: "tenant", CompanyID: 1,
		Status: license.ExpiryStatus{Level: license.ExpiryLevelWarn, DaysLeft: 21},
	})
	require.Len(t, *sent, 1)
	require.Equal(t, "pages/admin/home/home", (*sent)[0].msg.Page)
	require.Contains(t, (*sent)[0].msg.Data["thing1"], "授权临期")
	require.Contains(t, (*sent)[0].msg.Data["thing2"], "21 天")

	// 平台全局授权由运维日志 / webhook 负责，没有「本企业管理员」这个收件人集合。
	notify(license.Reminder{Scope: "platform", CompanyID: 0,
		Status: license.ExpiryStatus{Level: license.ExpiryLevelExpired}})
	require.Len(t, *sent, 1)
}

// ---- 名片主人新线索提醒 ----

func enableLeadNotifyTemplate(t *testing.T, fields string) {
	t.Helper()
	useSetting(t, "wx_tmpl_lead_notify", "TPL-LEAD")
	if fields != "" {
		useSetting(t, "wx_tmpl_lead_notify_fields", fields)
	}
}

// seedLeadNotifyEmployee 建一个员工；openid / 开关 / 状态由用例指定。
func seedLeadNotifyEmployee(t *testing.T, db *gorm.DB, companyID int64, staffID int64,
	openid string, notify bool, status string) {
	t.Helper()
	require.NoError(t, db.Create(&model.Employee{
		StaffID: staffID, CompanyID: companyID, Name: "收件员工", Phone: "13800009999",
		OpenID: openid, LeadNotify: notify, Status: status,
	}).Error)
}

// 只有「本人开了提醒 + 绑了微信 + 仍在职」的同企业员工才收得到。
// 绝不按 company_id 群发：访客是冲着某个人来的。
func TestNotifyEmployeeLeadOnlyToSubscribedOwner(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	sent := stubSubscribe(t, nil)
	enableLeadNotifyTemplate(t, "thing7,thing8,thing9")
	seedLeadNotifyEmployee(t, db, 1, 101, "o-owner-on", true, "enabled")
	// 诱饵：同企业、同样开了提醒且绑了微信的在职员工。若实现误按 company_id 群发，
	// 会多出这一条，测试必须变红——只放一个符合条件的人抓不到「群发」这个坏实现。
	seedLeadNotifyEmployee(t, db, 1, 102, "o-decoy-on", true, "enabled")
	seedLeadNotifyEmployee(t, db, 1, 103, "o-owner-off", false, "enabled")
	seedLeadNotifyEmployee(t, db, 1, 104, "", true, "enabled")
	seedLeadNotifyEmployee(t, db, 1, 105, "o-owner-disabled", true, "disabled")
	// 跨企业的干扰收件人。
	seedLeadNotifyEmployee(t, db, 2, 106, "o-other-company", true, "enabled")

	notifyEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: 101,
		Subject: "收到新访客线索", Summary: "1条新线索", Remark: "点开查看并联系",
		Page: "pages/employee/leads/leads",
	})()

	require.Len(t, *sent, 1, "只发给这一个开了提醒的名片主人")
	m := (*sent)[0].msg
	require.Equal(t, "o-owner-on", m.ToUser)
	require.Equal(t, "TPL-LEAD", m.TemplateID, "必须用第三套模板，不能借审核/待办模板")
	require.Equal(t, "pages/employee/leads/leads", m.Page)
	require.Equal(t, "收到新访客线索", m.Data["thing7"])
	require.Equal(t, "1条新线索", m.Data["thing8"])
	require.Equal(t, "点开查看并联系", m.Data["thing9"])
}

// 目标员工没开提醒时，绝不能把他的线索「顺手」发给同企业其他开了提醒的人。
// 这是「按 staff_id 定向」与「按 company_id 群发」的分水岭：群发实现会在这条用例上
// 把线索发给诱饵员工，测试必须变红。
func TestNotifyEmployeeLeadNeverFallsBackToOtherStaff(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	sent := stubSubscribe(t, nil)
	enableLeadNotifyTemplate(t, "")
	seedLeadNotifyEmployee(t, db, 1, 501, "o-target-off", false, "enabled")
	seedLeadNotifyEmployee(t, db, 1, 502, "o-decoy-on", true, "enabled")

	notifyEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: 501,
		Subject: "收到新访客线索", Summary: "1条新线索", Remark: "点开查看并联系",
		Page: "pages/employee/leads/leads",
	})()

	require.Empty(t, *sent, "目标员工没开提醒时，不能退而求其次发给别人")
}

// 目标员工开了提醒但没绑微信时不能发：没有可送达通道，发出去也是空 openid。
func TestNotifyEmployeeLeadRequiresOpenID(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	sent := stubSubscribe(t, nil)
	enableLeadNotifyTemplate(t, "")
	// 只有这一个员工符合条件（除 openid 外），去掉 openid 条件就会多发一条。
	seedLeadNotifyEmployee(t, db, 1, 601, "", true, "enabled")

	notifyEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: 601,
		Subject: "收到新访客线索", Summary: "1条新线索", Remark: "点开查看并联系",
		Page: "pages/employee/leads/leads",
	})()

	require.Empty(t, *sent, "没绑微信的员工不能收到推送（没有可送达通道）")
}

// 模板未配置 = 功能未启用；收件人条件不满足时不发。都不该报错。
func TestNotifyEmployeeLeadSilentWhenNotConfiguredOrNoRecipient(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	sent := stubSubscribe(t, nil)
	// 不配模板
	seedLeadNotifyEmployee(t, db, 1, 201, "o-owner", true, "enabled")
	notifyEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: 201, Subject: "x", Summary: "y", Remark: "z", Page: "p",
	})()
	require.Empty(t, *sent, "模板未配时不发送")

	enableLeadNotifyTemplate(t, "")
	// 收件人不存在
	notifyEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: 999, Subject: "x", Summary: "y", Remark: "z", Page: "p",
	})()
	require.Empty(t, *sent, "收件人不存在时不发送")
}

// 43101（用户未订阅 / 配额用尽）是正常现象，通知函数吞掉它不 panic。
func TestNotifyEmployeeLeadSwallowsNoPermission(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	stubSubscribe(t, &wechat.APIError{Code: wechat.ErrSubscribeNoPermission, Msg: "no quota"})
	enableLeadNotifyTemplate(t, "")
	seedLeadNotifyEmployee(t, db, 1, 301, "o-no-quota", true, "enabled")

	require.NotPanics(t, func() {
		notifyEmployeeLead(db, config.Config{}, employeeLeadNotice{
			CompanyID: 1, StaffID: 301, Subject: "x", Summary: "y", Remark: "z", Page: "p",
		})()
	})
}

func TestLeadNotifyConfigEndpoint(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	_, body := c.do("GET", "/api/subscribe/config", nil, "")
	require.Equal(t, "", body["data"].(map[string]interface{})["leadNotifyTemplateId"])

	enableLeadNotifyTemplate(t, "")
	_, body = c.do("GET", "/api/subscribe/config", nil, "")
	require.Equal(t, "TPL-LEAD", body["data"].(map[string]interface{})["leadNotifyTemplateId"])

	// 独立版用自己的模板，与审核 / 待办各配各的；配了凭据却没配新线索模板视为关闭。
	_, body = c.do("PUT", "/api/admin/companies/2/wechat", map[string]interface{}{
		"appId": "wxent222", "appSecret": "secret222",
		"subscribeTmplId": "TPL-AUDIT-ENT", "adminTodoTmplId": "TPL-TODO-ENT",
		"leadNotifyTmplId": "TPL-LEAD-ENT",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/subscribe/config?companyId=2", nil, "")
	data := body["data"].(map[string]interface{})
	require.Equal(t, "TPL-LEAD-ENT", data["leadNotifyTemplateId"], "新线索模板不能借其它两套")
	require.Equal(t, "TPL-TODO-ENT", data["adminTodoTemplateId"])

	_, body = c.do("PUT", "/api/admin/companies/3/wechat", map[string]interface{}{
		"appId": "wxent333", "appSecret": "secret333", "subscribeTmplId": "TPL-AUDIT-3",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/subscribe/config?companyId=3", nil, "")
	require.Equal(t, "", body["data"].(map[string]interface{})["leadNotifyTemplateId"],
		"独立凭据却没配新线索模板：不回落平台模板")
}

// 新线索「留言内容」按 thing 类型显示，必须能放完整（≤20 字符），不再迁就 phrase 的 5 字限制。
// 用户实际模板第二项是 thing2（留言内容），截成 5 字会让运营看到的通知永远半截话。
func TestLeadNotifySummaryKeepsFullMessage(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	sent := stubSubscribe(t, nil)
	enableLeadNotifyTemplate(t, "thing7,thing8,thing9")
	seedLeadNotifyEmployee(t, db, 1, 101, "o-owner-on", true, "enabled")

	full := "想咨询贵公司大型设备的维保与报价" // 16 字，>5 且 <20
	notifyEmployeeLead(db, config.Config{}, employeeLeadNotice{
		CompanyID: 1, StaffID: 101,
		Subject: "收到新访客线索", Summary: full, Remark: "点开查看并联系",
		Page: "pages/employee/leads/leads",
	})()

	require.Len(t, *sent, 1)
	require.Equal(t, full, (*sent)[0].msg.Data["thing8"], "留言内容不得被截成 5 字")
}
