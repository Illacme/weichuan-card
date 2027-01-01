package handler

import (
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// TestEmployeeMePosterRemind 「每日换一张」员工端提醒（第二百零九轮）。
//
// 不推送、不占订阅消息配额：/api/employee/me 根级下发 posterRemind，员工当天
// 尚未保存海报、有海报入口权限且平台开关开启时为 true。口径与周报海报统计共用
// stat_events.poster_save；只统计**当天**，昨天保存过今天仍应提示换一张。
func TestEmployeeMePosterRemind(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	loginAdmin(t, c)
	useSetting(t, "poster_remind_enabled", "true")

	_, body := c.do("POST", "/api/admin/employees", map[string]interface{}{
		"name": "提醒测试", "phone": "13922220002",
	}, c.cookies["access_token"])
	require.EqualValues(t, 0, body["code"])
	staffID := int64(body["staffId"].(float64))
	initPwd := body["initialPassword"].(string)

	_, body = c.do("POST", "/api/employee/login", map[string]interface{}{
		"phone": "13922220002", "password": initPwd,
	}, "")
	require.EqualValues(t, 0, body["code"])
	empToken := body["token"].(string)
	me := func() map[string]interface{} {
		_, b := c.do("GET", "/api/employee/me", nil, empToken)
		require.EqualValues(t, 0, b["code"])
		return b
	}

	today := time.Now().Format("2006-01-02")
	yesterday := time.Now().AddDate(0, 0, -1).Format("2006-01-02")

	// 1. 当天未保存海报 + 海报入口默认开 + 开关开 → 提醒
	require.Equal(t, true, me()["posterRemind"], "今天还没保存海报 → 显示今日新")

	// 2. 昨天保存过海报不影响今天（每日换一张：每天都要换）
	mkStatEvent(t, db, staffID, "poster_save", yesterday)
	require.Equal(t, true, me()["posterRemind"], "昨天保存过不应压掉今天的提醒")

	// 3. 今天保存过海报 → 不再提醒
	mkStatEvent(t, db, staffID, "poster_save", today)
	require.Equal(t, false, me()["posterRemind"], "今天保存过 → 收起提醒")

	// 4. 平台关掉开关 → 即使没保存也不提醒
	require.NoError(t, db.Exec("DELETE FROM stat_events").Error)
	useSetting(t, "poster_remind_enabled", "false")
	require.Equal(t, false, me()["posterRemind"], "平台关闭总开关 → 不提醒")

	// 5. 员工被关掉海报入口权限 → 也不提醒（入口都不显示了）
	useSetting(t, "poster_remind_enabled", "true")
	_, body = c.do("PUT", fmt.Sprintf("/api/admin/employees/%d/entries", staffID), map[string]interface{}{
		"showPosterEntry": false,
	}, c.cookies["access_token"])
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, false, me()["posterRemind"], "无海报入口权限 → 不提醒")
}
