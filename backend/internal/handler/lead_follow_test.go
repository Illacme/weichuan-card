package handler

import (
	"fmt"
	"strconv"
	"strings"
	"testing"
	"time"

	"weichuan/internal/audit"
	"weichuan/internal/auth"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 线索跟进记录（0101）专项守门：
//   1. 管理端 / 员工端都能记与看，内容加密落库、出参按权限解密；
//   2. 权限边界：跨企业管理员看不到 / 记不了；员工只能碰自己名片带来的线索；
//   3. 跟进后线索摘要同步：last_follow_at / next_follow_at / status（未传状态时
//      待联系自动推进到跟进中，其它状态不动）；
//   4. 审计只记渠道 / 状态 / 是否约了下次，不记内容原文；
//   5. 访客撤回留资时跟进记录物理级联删除。

func leadFollowBody(content string) map[string]interface{} {
	return map[string]interface{}{
		"content": content, "channel": "phone", "nextFollowAt": "2026-12-30",
	}
}

func createLeadForTest(t *testing.T, c *testClient, staffID int64) int64 {
	t.Helper()
	_, body := c.do("POST", "/api/lead", leadSubmitBody(staffID, true), "")
	require.EqualValues(t, 0, body["code"], "留资回包：%v", body)
	return int64(body["data"].(map[string]interface{})["leadId"].(float64))
}

func TestLeadFollowRecordAdminFlow(t *testing.T) {
	r, db := setupStatEngine(t)
	staff := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	c := newTestClient(r, t)
	leadID := createLeadForTest(t, c, staff)

	username := leadCompanyAdmin(t, db, 1, "followadmin1")
	tok := leadLogin(t, c, username)
	path := fmt.Sprintf("/api/admin/leads/%d/follows", leadID)

	// 管理员记一条：默认渠道 phone、纯日期下次跟进按本地 09:00 落库
	_, body := c.do("POST", path, map[string]interface{}{
		"content": "已电话沟通，客户想周六到店看看", "nextFollowAt": "2026-12-30",
	}, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	d := body["data"].(map[string]interface{})
	require.Equal(t, "phone", d["channel"])
	require.Equal(t, model.LeadFollowActorAdmin, d["actorType"])
	require.Equal(t, username, d["actorName"])
	require.Equal(t, model.LeadStatusFollowing, d["statusAfter"], "待联系线索记跟进后应自动推进到跟进中")
	require.Equal(t, "已电话沟通，客户想周六到店看看", d["content"])
	require.NotNil(t, d["nextFollowAt"])

	var row model.LeadFollow
	require.NoError(t, db.First(&row, "lead_id = ?", leadID).Error)
	require.NotEmpty(t, row.ContentEnc)
	require.True(t, strings.HasPrefix(row.ContentEnc, "v1:"), "跟进内容必须加密落库")
	var rawContent string
	require.NoError(t, db.Table("lead_follows").Select("content").Where("id = ?", row.ID).Scan(&rawContent).Error)
	require.NotContains(t, rawContent, "周六到店")
	require.Equal(t, "已电话沟通，客户想周六到店看看", row.Content, "AfterFind 应解密")
	require.NotNil(t, row.NextFollowAt)
	require.Equal(t, "2026-12-30 09:00", row.NextFollowAt.In(time.Local).Format("2006-01-02 15:04"))

	// 线索摘要同步
	var lead model.Lead
	require.NoError(t, db.First(&lead, "id = ?", leadID).Error)
	require.Equal(t, model.LeadStatusFollowing, lead.Status)
	require.NotNil(t, lead.LastFollowAt)
	require.NotNil(t, lead.NextFollowAt)
	require.Equal(t, "2026-12-30 09:00", lead.NextFollowAt.In(time.Local).Format("2006-01-02 15:04"))

	// 第二条：显式状态 won + RFC3339，下次跟进不传 = 清空旧计划
	nextAt := time.Date(2027, 1, 5, 14, 30, 0, 0, time.Local)
	_, body = c.do("POST", path, map[string]interface{}{
		"content": "已签约", "channel": "visit", "status": "won",
		"nextFollowAt": nextAt.Format(time.RFC3339),
	}, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	require.Equal(t, "won", body["data"].(map[string]interface{})["statusAfter"])

	_, body = c.do("POST", path, map[string]interface{}{"content": "回访确认"}, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	require.Equal(t, "won", body["data"].(map[string]interface{})["statusAfter"], "未传状态时已成交不应被打回")

	// 注意：GORM 把 NULL 扫进已有非空指针字段不会清旧值，重读必须用全新变量。
	var leadAfter model.Lead
	require.NoError(t, db.First(&leadAfter, "id = ?", leadID).Error)
	require.Equal(t, model.LeadStatusWon, leadAfter.Status)
	require.Nil(t, leadAfter.NextFollowAt, "新记录未约下次跟进时应清空旧计划")
	require.NotNil(t, leadAfter.LastFollowAt)

	// 时间线：按时间倒序，明文内容、渠道、跟进人齐全
	_, body = c.do("GET", path, nil, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	list := body["data"].([]interface{})
	require.Len(t, list, 3)
	first := list[0].(map[string]interface{})
	require.Equal(t, "回访确认", first["content"])
	require.Equal(t, "phone", first["channel"])
	require.Equal(t, username, first["actorName"])

	// 详情 / 列表也带摘要字段
	_, body = c.do("GET", fmt.Sprintf("/api/admin/leads/%d", leadID), nil, tok)
	require.EqualValues(t, 0, body["code"])
	detail := body["data"].(map[string]interface{})
	require.NotNil(t, detail["lastFollowAt"])
	require.Nil(t, detail["nextFollowAt"])

	// 审计：三条 lead.follow.create，不记内容原文
	var logs []model.AuditLog
	require.NoError(t, db.Where("action = ?", audit.ActionLeadFollowCreate).Find(&logs).Error)
	require.Len(t, logs, 3)
	require.Equal(t, audit.ActorAdmin, logs[0].ActorType)
	for _, l := range logs {
		require.NotContains(t, l.Detail, "周六到店")
		require.NotContains(t, l.Detail, "已签约")
		require.Contains(t, l.Detail, "channel")
	}
}

func TestLeadFollowValidationAndIsolation(t *testing.T) {
	r, db := setupStatEngine(t)
	s1 := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	s2 := mkStatEmployee(t, db, 2, "李四", "销售", "13800000091")
	c := newTestClient(r, t)
	lead1 := createLeadForTest(t, c, s1)
	lead2 := createLeadForTest(t, c, s2)

	u1 := leadCompanyAdmin(t, db, 1, "followiso1")
	u2 := leadCompanyAdmin(t, db, 2, "followiso2")
	tok1, tok2 := leadLogin(t, c, u1), leadLogin(t, c, u2)
	path1 := fmt.Sprintf("/api/admin/leads/%d/follows", lead1)

	// 参数校验
	for _, bad := range []map[string]interface{}{
		{"content": "   "},
		{"content": strings.Repeat("长", 501)},
		{"content": "ok", "channel": "fax"},
		{"content": "ok", "status": "unknown"},
		{"content": "ok", "nextFollowAt": "not-a-date"},
	} {
		_, body := c.do("POST", path1, bad, tok1)
		require.EqualValues(t, 1, body["code"], "非法入参应拒绝：%v", bad)
	}
	var cnt int64
	db.Model(&model.LeadFollow{}).Count(&cnt)
	require.EqualValues(t, 0, cnt, "校验失败不应落库")

	// 跨企业管理员：看不到也记不了
	_, body := c.do("GET", path1, nil, tok2)
	require.EqualValues(t, 1, body["code"])
	_, body = c.do("POST", path1, leadFollowBody("越权"), tok2)
	require.EqualValues(t, 1, body["code"])
	_, body = c.do("GET", fmt.Sprintf("/api/admin/leads/%d/follows", lead2), nil, tok2)
	require.EqualValues(t, 0, body["code"])

	// 员工端：只能看/记自己的线索
	hash, err := auth.HashPassword("pass123456")
	require.NoError(t, err)
	var e1 model.Employee
	require.NoError(t, db.First(&e1, "staff_id = ?", s1).Error)
	require.NoError(t, db.Model(&e1).Updates(map[string]interface{}{"password_hash": hash, "status": "enabled"}).Error)
	_, body = c.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": e1.Phone, "password": "pass123456",
	}, "")
	require.EqualValues(t, 0, body["code"], "员工登录回包：%v", body)
	empTok := body["token"].(string)

	// 员工记自己线索：actorType=employee、actorName 是员工姓名
	_, body = c.do("POST", fmt.Sprintf("/api/employee/leads/%d/follows", lead1),
		map[string]interface{}{"content": "拨号后确认需求", "channel": "phone"}, empTok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	d := body["data"].(map[string]interface{})
	require.Equal(t, model.LeadFollowActorEmployee, d["actorType"])
	require.Equal(t, e1.Name, d["actorName"])

	// 员工看自己时间线
	_, body = c.do("GET", fmt.Sprintf("/api/employee/leads/%d/follows", lead1), nil, empTok)
	require.EqualValues(t, 0, body["code"])
	require.Len(t, body["data"].([]interface{}), 1)

	// 员工碰不到别人的线索（读/写都拒绝）
	_, body = c.do("GET", fmt.Sprintf("/api/employee/leads/%d/follows", lead2), nil, empTok)
	require.EqualValues(t, 1, body["code"])
	_, body = c.do("POST", fmt.Sprintf("/api/employee/leads/%d/follows", lead2),
		map[string]interface{}{"content": "越权"}, empTok)
	require.EqualValues(t, 1, body["code"])

	// 员工记跟进不改管理员备注（只写 status / last / next）
	adminTok := loginAdmin(t, c)
	_, body = c.do("PUT", fmt.Sprintf("/api/admin/leads/%d/follow", lead1),
		map[string]interface{}{"status": "following", "ownerAdminId": 0, "note": "管理员备注"}, adminTok)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("POST", fmt.Sprintf("/api/employee/leads/%d/follows", lead1),
		map[string]interface{}{"content": "再打一次", "status": "following"}, empTok)
	require.EqualValues(t, 0, body["code"])
	var lead model.Lead
	require.NoError(t, db.First(&lead, "id = ?", lead1).Error)
	require.Equal(t, "管理员备注", lead.Note, "员工记跟进不能清掉管理员备注")

	// 员工端列表也带跟进摘要字段
	_, body = c.do("GET", "/api/employee/leads", nil, empTok)
	require.EqualValues(t, 0, body["code"])
	rows := body["data"].([]interface{})
	require.Len(t, rows, 1)
	got := rows[0].(map[string]interface{})
	require.NotNil(t, got["lastFollowAt"])
	require.Contains(t, got, "nextFollowAt")
}

func TestLeadWithdrawCascadesFollows(t *testing.T) {
	r, db := setupStatEngine(t)
	staff := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	c := newTestClient(r, t)

	_, body := c.do("POST", "/api/lead", leadSubmitBody(staff, true), "")
	require.EqualValues(t, 0, body["code"])
	d := body["data"].(map[string]interface{})
	leadID := int64(d["leadId"].(float64))
	token := d["revokeToken"].(string)

	username := leadCompanyAdmin(t, db, 1, "followwithdraw")
	tok := leadLogin(t, c, username)
	_, body = c.do("POST", "/api/admin/leads/"+strconv.FormatInt(leadID, 10)+"/follows",
		map[string]interface{}{"content": "跟进内容里有手机号 13900139000"}, tok)
	require.EqualValues(t, 0, body["code"])
	var before int64
	db.Model(&model.LeadFollow{}).Where("lead_id = ?", leadID).Count(&before)
	require.EqualValues(t, 1, before)

	_, body = c.do("DELETE", "/api/lead", map[string]interface{}{"token": token}, "")
	require.EqualValues(t, 0, body["code"], "撤回回包：%v", body)
	var leads, follows int64
	db.Model(&model.Lead{}).Count(&leads)
	db.Model(&model.LeadFollow{}).Count(&follows)
	require.EqualValues(t, 0, leads, "线索必须物理删除")
	require.EqualValues(t, 0, follows, "跟进记录必须随线索物理级联删除，不留密文墓碑")

	// 撤回后管理端时间线也读不到
	_, body = c.do("GET", fmt.Sprintf("/api/admin/leads/%d/follows", leadID), nil, tok)
	require.EqualValues(t, 1, body["code"])
}
