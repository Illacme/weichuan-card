package handler

import (
	"testing"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/model"
	"weichuan/internal/pii"
	"weichuan/internal/wechat"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 0099：订阅消息「未送达」标记。
//
// 一次性订阅没有查配额接口，43101（未授权 / 配额用尽）以前只打一行日志，
// 用户端看到的是「开了提醒却一条都没收到」。这组用例钉住四件事：
//  1. 43101 落标记，发送成功清标记，其它错误（47003 等）不落——只有补充授权能解决的那类才提示；
//  2. /api/admin/me 与 /api/employee/me 根级布尔随之变化；
//  3. 重新授权 / 续期 / 关闭提醒都清标记；
//  4. 平台超管路径与普通管理员路径口径一致。

// reloadAdminRow / reloadEmployeeRow 每次用全新结构体重读：
// GORM 把 NULL 扫进已有非空指针字段时不会清掉旧值，复用变量会读到陈旧的「已落标记」。
func reloadAdminRow(t *testing.T, db *gorm.DB, id int64) model.Admin {
	t.Helper()
	var a model.Admin
	require.NoError(t, db.First(&a, id).Error)
	return a
}

func reloadEmployeeRow(t *testing.T, db *gorm.DB, staffID int64) model.Employee {
	t.Helper()
	var e model.Employee
	require.NoError(t, db.First(&e, "staff_id = ?", staffID).Error)
	return e
}

// TestAdminTodoNotifyFailedFlagAndMe 管理员待办提醒：43101 落标记、成功清除、其它错误不落。
func TestAdminTodoNotifyFailedFlagAndMe(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	enableAdminTodoTemplate(t, "")

	username := leadCompanyAdmin(t, db, 1, "notify-boss")
	require.NoError(t, db.Model(&model.Admin{}).Where("username = ?", username).
		Updates(map[string]any{"wx_openid": "o-boss", "todo_subscribe": true}).Error)
	var a model.Admin
	require.NoError(t, db.Where("username = ?", username).First(&a).Error)

	c := newTestClient(r, t)
	tok := leadLogin(t, c, username)
	notice := adminTodoNotice{
		CompanyID: 1, Subject: "开通申请待审核", Summary: "1 条新申请待处理",
		Remark: "点开卡片直达开通队列", Page: "pages/admin/apply/apply?tab=open",
	}

	// 43101：落标记，/api/admin/me 回 true
	stubSubscribe(t, &wechat.APIError{Code: wechat.ErrSubscribeNoPermission, Msg: "no quota"})
	notifyAdminTodo(db, config.Config{}, notice)()
	a = reloadAdminRow(t, db, a.ID)
	require.NotNil(t, a.TodoNotifyFailedAt, "43101 必须落「未送达」标记")
	_, body := c.do("GET", "/api/admin/me", nil, tok)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, true, body["data"].(map[string]interface{})["todoNotifyFailed"])

	// 其它错误（如字段不符 47003）：不落标记，不能提示用户「补充授权」
	require.NoError(t, db.Model(&model.Admin{}).Where("id = ?", a.ID).
		UpdateColumn("todo_notify_failed_at", nil).Error)
	stubSubscribe(t, &wechat.APIError{Code: 47003, Msg: "argument invalid"})
	notifyAdminTodo(db, config.Config{}, notice)()
	a = reloadAdminRow(t, db, a.ID)
	require.Nil(t, a.TodoNotifyFailedAt, "非 43101 错误不是授权问题，不落标记")

	// 再次 43101 落标记，随后发送成功清除
	stubSubscribe(t, &wechat.APIError{Code: wechat.ErrSubscribeNoPermission, Msg: "no quota"})
	notifyAdminTodo(db, config.Config{}, notice)()
	a = reloadAdminRow(t, db, a.ID)
	require.NotNil(t, a.TodoNotifyFailedAt)

	stubSubscribe(t, nil)
	notifyAdminTodo(db, config.Config{}, notice)()
	a = reloadAdminRow(t, db, a.ID)
	require.Nil(t, a.TodoNotifyFailedAt, "送达成功必须清掉旧标记")
	_, body = c.do("GET", "/api/admin/me", nil, tok)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, false, body["data"].(map[string]interface{})["todoNotifyFailed"])
}

// TestPlatformAdminTodoNotifyFailedFlag 平台超管路径（company_id=0）同样落标记与清除。
func TestPlatformAdminTodoNotifyFailedFlag(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	enableAdminTodoTemplate(t, "")

	require.NoError(t, db.Create(&model.Admin{
		CompanyID: 0, Username: "platform-boss", PasswordHash: "unused",
		WXOpenID: "o-platform", TodoSubscribe: true,
	}).Error)
	var a model.Admin
	require.NoError(t, db.Where("username = ?", "platform-boss").First(&a).Error)

	stubSubscribe(t, &wechat.APIError{Code: wechat.ErrSubscribeNoPermission, Msg: "no quota"})
	notifyPlatformAdminTodo(db, config.Config{}, adminTodoNotice{
		Subject: "企业注册申请", Summary: "1 条新申请待处理", Remark: "点开卡片查看",
		Page: "pages/admin/apply/apply?tab=register",
	})()
	a = reloadAdminRow(t, db, a.ID)
	require.NotNil(t, a.TodoNotifyFailedAt, "平台超管 43101 也要落标记")

	stubSubscribe(t, nil)
	notifyPlatformAdminTodo(db, config.Config{}, adminTodoNotice{
		Subject: "企业注册申请", Summary: "1 条新申请待处理", Remark: "点开卡片查看",
		Page: "pages/admin/apply/apply?tab=register",
	})()
	a = reloadAdminRow(t, db, a.ID)
	require.Nil(t, a.TodoNotifyFailedAt, "平台超管送达成功要清标记")
}

// TestEmployeeLeadNotifyFailedFlagAndMe 员工新线索提醒：43101 落标记、成功清除，me 接口回布尔。
func TestEmployeeLeadNotifyFailedFlagAndMe(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	enableLeadNotifyTemplate(t, "thing7,thing8,thing9")

	c := newTestClient(r, t)
	loginAdmin(t, c) // loginEmployee 内部要建员工，需 admin cookie
	tok := loginEmployee(t, c)
	var emp model.Employee
	require.NoError(t, db.Where("name_bidx = ?", pii.BlindIndex("设置测试员工")).First(&emp).Error)
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", emp.StaffID).
		Updates(map[string]any{"openid": "o-lead-owner", "lead_notify": true}).Error)

	notice := employeeLeadNotice{
		CompanyID: emp.CompanyID, StaffID: emp.StaffID,
		Subject: "收到新访客线索", Summary: "1条新线索", Remark: "点开查看并联系",
		Page: "pages/employee/leads/leads",
	}

	// 43101：落标记，/api/employee/me 回 true
	stubSubscribe(t, &wechat.APIError{Code: wechat.ErrSubscribeNoPermission, Msg: "no quota"})
	notifyEmployeeLead(db, config.Config{}, notice)()
	emp = reloadEmployeeRow(t, db, emp.StaffID)
	require.NotNil(t, emp.LeadNotifyFailedAt, "43101 必须落「未送达」标记")
	_, body := c.do("GET", "/api/employee/me", nil, tok)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, true, body["leadNotifyFailed"])

	// 其它错误：不落标记
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", emp.StaffID).
		UpdateColumn("lead_notify_failed_at", nil).Error)
	stubSubscribe(t, &wechat.APIError{Code: 47003, Msg: "argument invalid"})
	notifyEmployeeLead(db, config.Config{}, notice)()
	emp = reloadEmployeeRow(t, db, emp.StaffID)
	require.Nil(t, emp.LeadNotifyFailedAt, "非 43101 错误不落标记")

	// 再落一次，随后发送成功清除
	stubSubscribe(t, &wechat.APIError{Code: wechat.ErrSubscribeNoPermission, Msg: "no quota"})
	notifyEmployeeLead(db, config.Config{}, notice)()
	emp = reloadEmployeeRow(t, db, emp.StaffID)
	require.NotNil(t, emp.LeadNotifyFailedAt)

	stubSubscribe(t, nil)
	notifyEmployeeLead(db, config.Config{}, notice)()
	emp = reloadEmployeeRow(t, db, emp.StaffID)
	require.Nil(t, emp.LeadNotifyFailedAt, "送达成功必须清掉旧标记")
	_, body = c.do("GET", "/api/employee/me", nil, tok)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, false, body["leadNotifyFailed"])
}

// TestAdminTodoSubscribeClearsFailedFlag 开启 / 续期（幂等重复同意）/ 关闭都要清标记。
func TestAdminTodoSubscribeClearsFailedFlag(t *testing.T) {
	r, db := adminMobileEngine(t, "openid-todo-failed")
	c := newTestClient(r, t)
	body := mobileAdminLogin(t, c, "admin", "admin123456")
	require.EqualValues(t, 0, body["code"])
	tok, _ := body["token"].(string)
	require.NotEmpty(t, tok)

	var a model.Admin
	require.NoError(t, db.Where("username = ?", "admin").First(&a).Error)
	setFailed := func() {
		require.NoError(t, db.Model(&model.Admin{}).Where("id = ?", a.ID).
			UpdateColumn("todo_notify_failed_at", time.Now()).Error)
	}
	failed := func() bool {
		a = reloadAdminRow(t, db, a.ID)
		return a.TodoNotifyFailedAt != nil
	}

	// 开启：落过标记后重新授权（accepted=true 带 code）→ 清
	setFailed()
	_, body = c.do("POST", "/api/admin/wechat/subscribe", map[string]interface{}{
		"code": "any", "accepted": true,
	}, tok)
	require.EqualValues(t, 0, body["code"])
	require.False(t, failed(), "重新授权开启应清标记")
	_, body = c.do("GET", "/api/admin/me", nil, tok)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, false, body["data"].(map[string]interface{})["todoNotifyFailed"])

	// 续期：开关本来就是开的，再上报 accepted=true → 也要清
	setFailed()
	_, body = c.do("POST", "/api/admin/wechat/subscribe", map[string]interface{}{
		"code": "any", "accepted": true,
	}, tok)
	require.EqualValues(t, 0, body["code"])
	require.False(t, failed(), "续期（重复同意）应清标记")

	// 关闭：明确关掉提醒，提示也该消失
	setFailed()
	_, body = c.do("POST", "/api/admin/wechat/subscribe", map[string]interface{}{
		"accepted": false,
	}, tok)
	require.EqualValues(t, 0, body["code"])
	require.False(t, failed(), "关闭提醒应清标记")
}

// TestEmployeeLeadNotifyClearsFailedFlag 员工侧幂等分支（续期）与关闭分支都要清标记。
func TestEmployeeLeadNotifyClearsFailedFlag(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	loginAdmin(t, c)
	tok := loginEmployee(t, c)
	var emp model.Employee
	require.NoError(t, db.Where("name_bidx = ?", pii.BlindIndex("设置测试员工")).First(&emp).Error)
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", emp.StaffID).
		Updates(map[string]any{"openid": "o-lead-on", "lead_notify": true}).Error)

	setFailed := func() {
		require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", emp.StaffID).
			UpdateColumn("lead_notify_failed_at", time.Now()).Error)
	}
	failed := func() bool {
		emp = reloadEmployeeRow(t, db, emp.StaffID)
		return emp.LeadNotifyFailedAt != nil
	}

	// 幂等分支：开关已开，再上报 accepted=true（续期）→ 清标记
	setFailed()
	_, body := c.do("POST", "/api/employee/lead-notify", map[string]interface{}{"accepted": true}, tok)
	require.EqualValues(t, 0, body["code"])
	require.False(t, failed(), "续期（幂等重复同意）应清标记")

	// 关闭分支：accepted=false → 清标记
	setFailed()
	_, body = c.do("POST", "/api/employee/lead-notify", map[string]interface{}{"accepted": false}, tok)
	require.EqualValues(t, 0, body["code"])
	require.False(t, failed(), "关闭提醒应清标记")
}
