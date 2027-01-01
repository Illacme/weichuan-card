package handler

// 名片修改申请的「无变更拒绝」与列表 avatarChanged 出参（第二百零六轮）。
//
// 旧实现把 PUT /api/employee/me 收到的**全部字段**原样打包进快照：员工什么都没改
// 也提交 → 生成一条「看起来什么都变了」的申请，且快照里的 avatar 是**当前头像**——
// 审核端显示「头像：已更换」实际根本没换。现在：
//  1. 提交侧逐字段与现状 diff，只把真正变更的字段写进快照；无任何变更直接拒绝，
//     不再进审核队列（PUT 是全字段 PATCH：空串=清空，语义不变）。
//  2. 列表出参附加 avatarChanged（快照 avatar 与员工当前头像比对），端上据此把
//     存量「没换头像」的申请显示成「头像：未更换」，不再渲染预览图。

import (
	"fmt"
	"testing"

	"weichuan/internal/model"
	"weichuan/internal/pii"

	"github.com/stretchr/testify/require"
)

// TestEmployeeMeDiffRejectsNoChangeAndTrimsUnchanged 覆盖提交侧 diff。
func TestEmployeeMeDiffRejectsNoChangeAndTrimsUnchanged(t *testing.T) {
	r, db := setupEngineWithDB(t)
	c := newTestClient(r, t)
	loginAdmin(t, c) // loginEmployee 依赖 admin 已登录（cookie 里的 access_token）
	empToken := loginEmployee(t, c)

	// 员工初始资料（loginEmployee 固定）：name=设置测试员工 phone=13900000999
	// email=s@a.com title=测试，avatar/phone2/landline 为空。
	// 全字段原样回传 → 没有任何变更 → 拒绝，且不落申请。
	_, body := c.do("PUT", "/api/employee/me", map[string]interface{}{
		"name": "设置测试员工", "phone": "13900000999", "email": "s@a.com",
		"title": "测试", "avatar": "", "phone2": "", "landline": "",
	}, empToken)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "没有修改")

	var n int64
	require.NoError(t, db.Model(&model.CardModifyApply{}).Count(&n).Error)
	require.Zero(t, n, "无变更的提交不能生成申请")

	// 只改 title（其余字段原样回传，avatar 传空与现值相同）→ code:0，
	// 且快照只含真正变更的字段：avatar / name / phone 等原样字段不得出现。
	_, body = c.do("PUT", "/api/employee/me", map[string]interface{}{
		"name": "设置测试员工", "phone": "13900000999", "email": "s@a.com",
		"title": "高级销售", "avatar": "", "phone2": "", "landline": "",
	}, empToken)
	require.EqualValues(t, 0, body["code"])

	var a model.CardModifyApply
	require.NoError(t, db.Last(&a).Error)
	require.JSONEq(t, `{"title":"高级销售"}`, a.Snapshot,
		"快照必须只含真正变更的字段")
}

// TestModifyListAvatarChanged 覆盖列表出参：快照头像与员工当前头像比对。
func TestModifyListAvatarChanged(t *testing.T) {
	r, db := setupEngineWithDB(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	empToken := loginEmployee(t, c)

	// 员工当前头像设为 cur.jpg（直改库：avatar 非 PII，无加密钩子）
	var me model.Employee
	require.NoError(t, db.Where("phone_bidx = ?", pii.BlindIndex("13900000999")).First(&me).Error)
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", me.StaffID).
		Update("avatar", "t/1/avatar/cur.jpg").Error)

	// 存量全量快照单：avatar 是**当前头像**（根本没换），其余字段也无实际变更
	stale := model.CardModifyApply{CompanyID: me.CompanyID, StaffID: me.StaffID, Status: "pending",
		Snapshot: `{"avatar":"t/1/avatar/cur.jpg","name":"设置测试员工"}`}
	require.NoError(t, db.Create(&stale).Error)

	_, body := c.do("GET", "/api/admin/apply/modify?status=all", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	rows := body["data"].([]interface{})
	require.Len(t, rows, 1)
	m := rows[0].(map[string]interface{})
	require.Equal(t, false, m["avatarChanged"], "快照头像与当前头像相同 → 不是更换")
	require.Equal(t, "/uploads/t/1/avatar/cur.jpg", m["avatarUrl"])

	// 员工提交一次真换头像：快照只含 avatar（其余字段与现状相同被剔除）
	_, body = c.do("PUT", "/api/employee/me", map[string]interface{}{
		"name": "设置测试员工", "phone": "13900000999", "email": "s@a.com",
		"title": "测试", "phone2": "", "landline": "",
		"avatar": "t/1/avatar/new.jpg",
	}, empToken)
	require.EqualValues(t, 0, body["code"])
	var fresh model.CardModifyApply
	require.NoError(t, db.Last(&fresh).Error)
	require.JSONEq(t, `{"avatar":"t/1/avatar/new.jpg"}`, fresh.Snapshot,
		"快照必须只含真正变更的字段")

	_, body = c.do("GET", "/api/admin/apply/modify?status=all", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	rows = body["data"].([]interface{})
	require.Len(t, rows, 2)
	changed := map[string]bool{}
	for _, row := range rows {
		mm := row.(map[string]interface{})
		changed[fmt.Sprint(mm["id"])] = mm["avatarChanged"].(bool)
	}
	require.Equal(t, false, changed[fmt.Sprint(stale.ID)], "存量单仍标为未更换")
	require.True(t, changed[fmt.Sprint(fresh.ID)], "新提交的单应标为已更换")
}
