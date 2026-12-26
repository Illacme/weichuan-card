package handler

import (
	"testing"
	"time"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// TestAuditLogFilters 操作日志的 actorId 与 from/to 日期范围筛选。
// 后端早有 actorId 参数却没接进界面，且没有日期区间：日志攒多后只能翻页找，
// 无法回答「昨天谁改过设置」。这里钉住组合筛选与闭开区间边界。
func TestAuditLogFilters(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	loginAdmin(t, c)

	day := func(d int, hour int) time.Time {
		return time.Date(2026, 1, d, hour, 0, 0, 0, time.Local)
	}
	for _, l := range []model.AuditLog{
		{ActorType: "admin", ActorID: 9001, ActorName: "ops_a", Action: "setting.update", Result: "success", CreatedAt: day(1, 0)},
		{ActorType: "admin", ActorID: 9001, ActorName: "ops_a", Action: "admin.create", Result: "success", CreatedAt: day(1, 23)},
		{ActorType: "admin", ActorID: 9002, ActorName: "ops_b", Action: "setting.update", Result: "fail", CreatedAt: day(2, 0)},
		{ActorType: "anonymous", ActorID: 0, ActorName: "admin", Action: "login.fail", Result: "fail", CreatedAt: day(2, 12)},
	} {
		require.NoError(t, db.Create(&l).Error)
	}

	// actorId 精确匹配（与 action / result 可组合）
	_, body := c.doWithCookie("GET", "/api/admin/audit-logs?actorId=9001", nil)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, 2, body["total"])
	_, body = c.doWithCookie("GET", "/api/admin/audit-logs?actorId=9001&action=setting.update&result=success", nil)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, 1, body["total"])

	// 日期闭开区间：from 当天 00:00:00 含、to 次日 00:00:00 不含
	_, body = c.doWithCookie("GET", "/api/admin/audit-logs?from=2026-01-01&to=2026-01-01", nil)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, 2, body["total"], "1 号 00:00:00 与 23:00:00 都应命中，2 号 00:00:00 不应命中")

	_, body = c.doWithCookie("GET", "/api/admin/audit-logs?from=2026-01-02", nil)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, 2, body["total"])

	// 组合：actorId + 日期范围
	_, body = c.doWithCookie("GET", "/api/admin/audit-logs?actorId=9001&from=2026-01-01&to=2026-01-01", nil)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, 2, body["total"])

	// 非法参数明确报错，不静默返回空列表造成「查不到」误判
	for _, q := range []string{
		"?from=2026-02-31",
		"?to=2026-13-01",
		"?from=2026-01-02&to=2026-01-01",
		"?actorId=abc",
		"?actorId=-1",
	} {
		_, body = c.doWithCookie("GET", "/api/admin/audit-logs"+q, nil)
		require.EqualValues(t, 1, body["code"], q)
	}
}
