package handler

import (
	"testing"
	"time"

	"weichuan/internal/auth"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 员工端「已到点待跟进」（第一百六十八轮）守门：
// 与管理员 due=1 / 到点提醒同口径，按到期时间升序，且 staff_id 隔离不变。

func TestEmployeeLeadDueFilter(t *testing.T) {
	r, db := setupStatEngine(t)
	s1 := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000091")
	s2 := mkStatEmployee(t, db, 1, "李四", "工程师", "13800000092")
	c := newTestClient(r, t)

	hash, err := auth.HashPassword("pass123456")
	require.NoError(t, err)
	var e1 model.Employee
	require.NoError(t, db.First(&e1, "staff_id = ?", s1).Error)
	require.NoError(t, db.Model(&e1).Update("password_hash", hash).Error)
	_, body := c.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": e1.Phone, "password": "pass123456",
	}, "")
	require.EqualValues(t, 0, body["code"], "员工登录回包：%v", body)
	empTok := body["token"].(string)

	now := time.Now()
	early := now.Add(-3 * time.Hour)
	late := now.Add(-time.Hour)
	future := now.Add(time.Hour)
	notified := now.Add(-2 * time.Hour)

	mk := func(staffID int64, suffix, status string, next, notifiedAt *time.Time) int64 {
		lead := model.Lead{
			CompanyID: 1, StaffID: staffID, Status: status,
			VisitorBid: "v-" + suffix, SessionID: "s-" + suffix, Source: "scan",
			NextFollowAt: next, NextFollowNotifiedAt: notifiedAt,
			Name: "访客" + suffix, Phone: "13900139000", Need: "想了解报价",
			RevokeBid: "revoke-" + suffix,
		}
		require.NoError(t, db.Create(&lead).Error)
		return lead.ID
	}

	earlyID := mk(s1, "emp-early", model.LeadStatusFollowing, &early, nil)
	mk(s1, "emp-late", model.LeadStatusNew, &late, nil)
	notifiedID := mk(s1, "emp-notified", model.LeadStatusFollowing, &notified, &now)
	mk(s1, "emp-future", model.LeadStatusFollowing, &future, nil)
	mk(s1, "emp-won", model.LeadStatusWon, &early, nil)
	otherID := mk(s2, "emp-other", model.LeadStatusFollowing, &early, nil)

	_, body = c.do("GET", "/api/employee/leads?due=1&size=50", nil, empTok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	require.EqualValues(t, 3, body["total"], "只看本人已到点未终结的三条（含已提醒过那条）")
	rows := body["data"].([]interface{})
	require.Len(t, rows, 3)
	first := rows[0].(map[string]interface{})
	require.EqualValues(t, earlyID, first["id"], "最早到点的排最前")
	require.Contains(t, first, "nextFollowNotifiedAt")
	require.Nil(t, first["nextFollowNotifiedAt"])
	found := false
	for _, it := range rows {
		row := it.(map[string]interface{})
		require.NotEqualValues(t, otherID, int64(row["id"].(float64)), "别人的线索不能串进来")
		if int64(row["id"].(float64)) == notifiedID {
			found = true
			require.NotNil(t, row["nextFollowNotifiedAt"])
		}
	}
	require.True(t, found)
	// summary 不受 due 筛选影响
	sum := body["summary"].(map[string]interface{})
	require.EqualValues(t, 1, sum["new"])
	require.EqualValues(t, 3, sum["following"])

	_, body = c.do("GET", "/api/employee/leads?due=2", nil, empTok)
	require.EqualValues(t, 1, body["code"])
	require.Equal(t, "筛选参数错误", body["msg"])

	// 与其它员工线索叠加状态筛选时口径仍然一致
	_, body = c.do("GET", "/api/employee/leads?due=1&status=won", nil, empTok)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, 0, body["total"])

	_, body = c.do("GET", "/api/employee/leads?due=1&status="+model.LeadStatusFollowing, nil, empTok)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, 2, body["total"])
}
