package handler

import (
	"encoding/json"
	"errors"
	"os"
	"regexp"
	"sync/atomic"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 配置状态里的 pending / risky 是管理员判断「还有没有违规图等着下架」的唯一数字。
// 计数一旦吞错，DB 抖动时显示 0——恰好是最不能显示 0 的时候。这里把两条失败路径
// 都真实打穿：注入 Count 错误 → 接口必须失败 → 不回显底层错误（可能带连接串）。

// injectMediaCheckCountError 只在 MediaCheck 的 Count 上注入错误。
// 判据同时看 Dest(*int64) 与 Model(*model.MediaCheck)：接口里还有别的查询，
// 全局注入会让「登录失败」等无关原因伪装成计数失败，测试就失去意义。
func injectMediaCheckCountError(t *testing.T, db *gorm.DB, nth int32) *int32 {
	t.Helper()
	var calls int32
	const cbName = "test:media_check_count_fail"
	require.NoError(t, db.Callback().Query().Before("gorm:query").Register(cbName, func(tx *gorm.DB) {
		if _, ok := tx.Statement.Dest.(*int64); !ok {
			return
		}
		if _, ok := tx.Statement.Model.(*model.MediaCheck); !ok {
			return
		}
		if atomic.AddInt32(&calls, 1) == nth {
			// 故意用带敏感信息的文案：任何回显到响应体的写法都要被抓到
			tx.AddError(errors.New("INJECTED-DB-FAILURE-dsn=mysql://user:pwd@host"))
		}
	}))
	t.Cleanup(func() { require.NoError(t, db.Callback().Query().Remove(cbName)) })
	return &calls
}

// 量尺自检：库里确实各有一条，正常路径必须数得出来。
// 少了这一条，坏实现把两个计数都写死 0 时，失败路径用例照样全绿。
func TestMediaCheckConfigCountsPendingAndRisky(t *testing.T) {
	r, db, _ := setupMediaEngine(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)
	seedCheckRow(t, db, model.MediaCheckPending, "2026/10/p.jpg")
	seedCheckRow(t, db, model.MediaCheckRisky, "2026/10/r.jpg")

	_, body := c.do("GET", "/api/admin/media-checks/config", nil, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	data, ok := body["data"].(map[string]interface{})
	require.True(t, ok, "成功路径必须回 data：%v", body)
	require.EqualValues(t, 1, data["pending"])
	require.EqualValues(t, 1, data["risky"])
}

func TestMediaCheckConfigRejectsCountFailure(t *testing.T) {
	cases := []struct {
		name string
		nth  int32
		msg  string
	}{
		{"待审核计数失败", 1, "读取待审核数量失败，请稍后重试"},
		{"违规未处置计数失败", 2, "读取违规未处置数量失败，请稍后重试"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r, db, _ := setupMediaEngine(t)
			c := newTestClient(r, t)
			admin := loginAdmin(t, c)
			seedCheckRow(t, db, model.MediaCheckPending, "2026/10/p.jpg")
			seedCheckRow(t, db, model.MediaCheckRisky, "2026/10/r.jpg")

			calls := injectMediaCheckCountError(t, db, tc.nth)
			_, body := c.do("GET", "/api/admin/media-checks/config", nil, admin)

			// 注入点确实被打到、且次数与预期一致：失败不能是「查询压根没发生」。
			require.EqualValues(t, tc.nth, atomic.LoadInt32(calls))
			require.EqualValues(t, 1, body["code"], "计数失败不能伪装成成功：%v", body)
			require.Equal(t, tc.msg, body["msg"])
			require.NotContains(t, body, "data", "失败时不能回出可能被当成真实值的计数")

			raw, err := json.Marshal(body)
			require.NoError(t, err)
			require.NotContains(t, string(raw), "INJECTED-DB-FAILURE", "底层 DB 错误不得出参")
			require.NotContains(t, string(raw), "mysql://")
			require.NotContains(t, string(raw), "pending")
			require.NotContains(t, string(raw), "risky")
		})
	}
}

// 静态守门：防止有人为「让页面别报错」把错误 again 吞回 0。
// 正则本身先要抓到现状，否则 NotRegexp 会全体空转。
func TestMediaCheckCountErrorsAreNotSwallowed(t *testing.T) {
	src, err := os.ReadFile("media_check.go")
	require.NoError(t, err)
	s := string(src)
	s = regexp.MustCompile(`(?s)//[^\n]*|/\*.*?\*/`).ReplaceAllString(s, "")

	require.Regexp(t, `func countMediaChecks\([^)]*\)\s*\(int64, error\)`, s,
		"量尺自检：计数函数必须回传错误")
	require.Regexp(t, `(?s)q\.Count\(&n\)\.Error; err != nil \{\s*return 0, err\s*\}`, s,
		"Count 失败必须往上抛，不能留 n=0")
	require.Regexp(t, `(?s)pending, err := countMediaChecks\(.*?\n\t\tif err != nil \{`, s,
		"待审核计数必须判错")
	require.Regexp(t, `(?s)risky, err := countMediaChecks\(.*?\n\t\tif err != nil \{`, s,
		"违规计数必须判错")
	require.NotRegexp(t, `(?:pending|risky),\s*_\s*:?=\s*countMediaChecks`, s,
		"禁止把计数错误再赋给 _")

	// 固定文案必须留在源码里：回显 err.Error() 会把连接串带到前端红条上
	require.Contains(t, s, "读取待审核数量失败，请稍后重试")
	require.Contains(t, s, "读取违规未处置数量失败，请稍后重试")
}
