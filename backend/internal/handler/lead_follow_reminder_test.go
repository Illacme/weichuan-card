package handler

import (
	"fmt"
	"testing"
	"time"

	"weichuan/internal/config"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 线索到点跟进提醒（0102，增长项 2 期 B）专项守门：
//  1. 到点（next_follow_at <= now）且未终结的线索才提醒，未到点 / 已成交 / 已放弃 /
//     已提醒过都不提醒；
//  2. 按企业聚合发一条管理员待办、按名片主人聚合发一条员工提醒，内容只有条数，
//     不带访客姓名 / 手机号（卡片会出现在锁屏上）；
//  3. 一次约定只提醒一次（写 next_follow_notified_at 去重），重扫不重发；
//  4. 新增跟进记录重设下次跟进时间时清回去重标记，新约定重新计时并可再次提醒。

func seedFollowReminderLead(t *testing.T, db *gorm.DB, companyID, staffID int64,
	suffix, status string, nextFollowAt, notifiedAt *time.Time) int64 {
	t.Helper()
	lead := model.Lead{
		CompanyID: companyID, StaffID: staffID, Status: status,
		VisitorBid: "v-" + suffix, SessionID: "s-" + suffix, Source: "scan",
		Name: "李四", Phone: "13900139000", Need: "想了解报价",
		RevokeBid:    "revoke-" + suffix,
		NextFollowAt: nextFollowAt, NextFollowNotifiedAt: notifiedAt,
	}
	require.NoError(t, db.Create(&lead).Error)
	return lead.ID
}

func TestCheckLeadFollowDueNotifiesEmployeeAndAdmin(t *testing.T) {
	_, db := setupSQLiteEngineWithDB(t)
	sent := stubSubscribe(t, nil)
	enableAdminTodoTemplate(t, "thing7,thing8,thing9")
	enableLeadNotifyTemplate(t, "thing7,thing8,thing9")

	seedLeadNotifyEmployee(t, db, 1, 101, "o-owner-on", true, "enabled")
	seedTodoAdmin(t, db, 1, "o-admin-on", true)
	seedTodoAdmin(t, db, 1, "o-admin-off", false)

	now := time.Now()
	due := now.Add(-time.Hour)
	future := now.Add(time.Hour)
	oldNotified := now.Add(-48 * time.Hour)

	// 两条到点线索（同企业、同名片主人）→ 聚合成管理员 1 条 + 员工 1 条。
	dueA := seedFollowReminderLead(t, db, 1, 101, "due-a", model.LeadStatusFollowing, &due, nil)
	dueB := seedFollowReminderLead(t, db, 1, 101, "due-b", model.LeadStatusNew, &due, nil)
	// 诱饵：都不该被扫描命中，也不该被标记。
	futureID := seedFollowReminderLead(t, db, 1, 101, "future", model.LeadStatusFollowing, &future, nil)
	wonID := seedFollowReminderLead(t, db, 1, 101, "won", model.LeadStatusWon, &due, nil)
	lostID := seedFollowReminderLead(t, db, 1, 101, "lost", model.LeadStatusLost, &due, nil)
	notifiedID := seedFollowReminderLead(t, db, 1, 101, "notified", model.LeadStatusFollowing, &due, &oldNotified)

	CheckLeadFollowDue(db, config.Config{}, now)

	require.Len(t, *sent, 2, "同企业同名片主人的两条到期线索应聚合为管理员 1 条 + 员工 1 条")

	var adminMsg, empMsg sentMsg
	for _, m := range *sent {
		switch m.msg.ToUser {
		case "o-admin-on":
			adminMsg = m
		case "o-owner-on":
			empMsg = m
		default:
			t.Fatalf("不该发给未开提醒/无关收件人：%s", m.msg.ToUser)
		}
	}
	require.Equal(t, "TPL-TODO", adminMsg.msg.TemplateID, "管理员走待办提醒模板")
	require.Equal(t, "pages/admin/leads/leads", adminMsg.msg.Page)
	require.Equal(t, "线索到点跟进", adminMsg.msg.Data["thing7"])
	require.Equal(t, "2 条线索待跟进", adminMsg.msg.Data["thing8"])

	require.Equal(t, "TPL-LEAD", empMsg.msg.TemplateID, "员工走新线索提醒模板")
	require.Equal(t, "pages/employee/leads/leads", empMsg.msg.Page)
	require.Equal(t, "跟进提醒", empMsg.msg.Data["thing7"])
	require.Equal(t, "2 条线索到点跟进", empMsg.msg.Data["thing8"])

	// 通知内容不得携带 PII（姓名 / 手机号）。
	for _, m := range *sent {
		for _, v := range m.msg.Data {
			require.NotContains(t, v, "李四")
			require.NotContains(t, v, "13900139000")
		}
	}

	// 到点线索已标记；未到点 / 已终结 / 已提醒过的不动。
	var a, b model.Lead
	require.NoError(t, db.First(&a, "id = ?", dueA).Error)
	require.NoError(t, db.First(&b, "id = ?", dueB).Error)
	require.NotNil(t, a.NextFollowNotifiedAt)
	require.NotNil(t, b.NextFollowNotifiedAt)

	for _, id := range []int64{futureID, wonID, lostID} {
		var row model.Lead
		require.NoError(t, db.First(&row, "id = ?", id).Error)
		require.Nil(t, row.NextFollowNotifiedAt, "未命中线索不该被标记 lead=%d", id)
	}
	var notifiedRow model.Lead
	require.NoError(t, db.First(&notifiedRow, "id = ?", notifiedID).Error)
	require.NotNil(t, notifiedRow.NextFollowNotifiedAt)
	require.True(t, notifiedRow.NextFollowNotifiedAt.Equal(oldNotified), "旧标记不应被覆盖")

	// 重扫不重发：同一批线索已标记，消息数不变。
	CheckLeadFollowDue(db, config.Config{}, now.Add(time.Minute))
	require.Len(t, *sent, 2, "一次约定只提醒一次")
}

func TestLeadFollowRecordResetsReminderMarker(t *testing.T) {
	r, db := setupStatEngine(t)
	sent := stubSubscribe(t, nil)
	enableAdminTodoTemplate(t, "thing7,thing8,thing9")
	enableLeadNotifyTemplate(t, "thing7,thing8,thing9")

	staff := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	require.NoError(t, db.Model(&model.Employee{}).Where("staff_id = ?", staff).
		Updates(map[string]any{"lead_notify": true, "openid": "o-owner-reset"}).Error)
	username := leadCompanyAdmin(t, db, 1, "followremindadmin")
	require.NoError(t, db.Model(&model.Admin{}).Where("username = ?", username).
		Updates(map[string]any{"todo_subscribe": true, "wx_openid": "o-admin-reset"}).Error)

	c := newTestClient(r, t)
	tok := leadLogin(t, c, username)
	leadID := createLeadForTest(t, c, staff)
	// 留资成功会立刻触发新线索提醒（管理员 + 员工各一条），与本用例无关，清掉再数。
	*sent = (*sent)[:0]
	path := fmt.Sprintf("/api/admin/leads/%d/follows", leadID)

	// 记一条跟进并约一个已经到点的时间 → 标记应为空（新约定重新计时）。
	past := time.Now().Add(-time.Hour)
	_, body := c.do("POST", path, map[string]interface{}{
		"content": "约了今天再确认", "nextFollowAt": past.Format(time.RFC3339),
	}, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	var lead model.Lead
	require.NoError(t, db.First(&lead, "id = ?", leadID).Error)
	require.NotNil(t, lead.NextFollowAt)
	require.Nil(t, lead.NextFollowNotifiedAt, "新约定应清空旧提醒标记")

	// 第一次扫描：管理员 + 员工各一条。
	CheckLeadFollowDue(db, config.Config{}, time.Now())
	require.Len(t, *sent, 2)
	var afterFirst model.Lead
	require.NoError(t, db.First(&afterFirst, "id = ?", leadID).Error)
	require.NotNil(t, afterFirst.NextFollowNotifiedAt)

	// 再记一条跟进并改约另一个已到点时间 → 标记清回 NULL，可再次提醒。
	_, body = c.do("POST", path, map[string]interface{}{
		"content": "客户说下午再打", "nextFollowAt": time.Now().Add(-time.Minute).Format(time.RFC3339),
	}, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	var afterReset model.Lead
	require.NoError(t, db.First(&afterReset, "id = ?", leadID).Error)
	require.Nil(t, afterReset.NextFollowNotifiedAt, "改约后应重新允许提醒")

	CheckLeadFollowDue(db, config.Config{}, time.Now())
	require.Len(t, *sent, 4, "新约定到点后应再次提醒")
}

func TestStartLeadFollowReminderStopsCleanly(t *testing.T) {
	_, db := setupStatEngine(t)
	stop := StartLeadFollowReminder(db, config.Config{}, 10*time.Millisecond)
	time.Sleep(30 * time.Millisecond)
	require.NotPanics(t, stop)
}
