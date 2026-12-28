package handler

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 「已到点待跟进」筛选与提醒状态下发（第一百六十七轮）守门：
//  1. due=1 与 CheckLeadFollowDue 同口径：next_follow_at <= now 且状态未终结，
//     已提醒过的线索仍要在列表里（提醒过了不代表不用跟）；
//  2. 列表按到期时间升序，最久没跟的排最前；导出与列表共用 leadFilteredQuery；
//  3. 详情/列表只读下发 nextFollowNotifiedAt，非法 due 值拒绝。

func TestLeadDueFilterAndNotifiedField(t *testing.T) {
	r, db := setupStatEngine(t)
	staff := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	c := newTestClient(r, t)
	tok := leadLogin(t, c, leadCompanyAdmin(t, db, 1, "duefilteradmin"))

	now := time.Now()
	early := now.Add(-3 * time.Hour)
	late := now.Add(-time.Hour)
	future := now.Add(time.Hour)
	notified := now.Add(-2 * time.Hour)

	mk := func(suffix, name, status string, next, notifiedAt *time.Time) int64 {
		lead := model.Lead{
			CompanyID: 1, StaffID: staff, Status: status,
			VisitorBid: "v-" + suffix, SessionID: "s-" + suffix, Source: "scan",
			NextFollowAt: next, NextFollowNotifiedAt: notifiedAt,
			Name: name, Phone: "13900139000", Need: "想了解报价",
			RevokeBid: "revoke-" + suffix,
		}
		require.NoError(t, db.Create(&lead).Error)
		return lead.ID
	}

	earlyID := mk("due-early", "李四", model.LeadStatusFollowing, &early, nil)
	mk("due-late", "李四", model.LeadStatusNew, &late, nil)
	notifiedID := mk("due-notified", "李四", model.LeadStatusFollowing, &notified, &now)
	mk("due-future", "独特访客名", model.LeadStatusFollowing, &future, nil)
	mk("due-won", "李四", model.LeadStatusWon, &early, nil)

	_, body := c.do("GET", "/api/admin/leads?due=1&size=50", nil, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	require.EqualValues(t, 3, body["total"], "已到点未终结的三条都要出现（含已提醒过那条）")
	list := body["data"].([]interface{})
	require.Len(t, list, 3)
	first := list[0].(map[string]interface{})
	require.EqualValues(t, earlyID, first["id"], "最早到点的应排最前")
	require.Nil(t, first["nextFollowNotifiedAt"])
	found := false
	for _, it := range list {
		row := it.(map[string]interface{})
		if int64(row["id"].(float64)) == notifiedID {
			found = true
			require.NotNil(t, row["nextFollowNotifiedAt"])
		}
	}
	require.True(t, found)

	_, body = c.do("GET", "/api/admin/leads?due=2", nil, tok)
	require.EqualValues(t, 1, body["code"])
	require.Equal(t, "筛选参数错误", body["msg"])

	_, body = c.do("GET", "/api/admin/leads/"+strconv.FormatInt(notifiedID, 10), nil, tok)
	require.EqualValues(t, 0, body["code"])
	require.NotNil(t, body["data"].(map[string]interface{})["nextFollowNotifiedAt"])

	// 导出共用 leadFilteredQuery：只含到期三条，不含未来线索「独特访客名」。
	req := httptest.NewRequest(http.MethodGet, "/api/admin/leads/export?due=1", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code)
	require.Contains(t, w.Body.String(), "李四")
	require.NotContains(t, w.Body.String(), "独特访客名")
}
