package handler

import (
	"testing"

	"weichuan/internal/auth"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 站内未读红点（0098）：GET /api/admin/leads/unread + POST /api/admin/leads/seen。
//
// 钉四件事：
//  1. 未读口径 = 本企业 status=new 且 created_at 晚于该管理员上次查看水位；
//     从没看过（NULL）时所有待联系线索都算未读；
//  2. 水位按管理员各记各的：同一企业两位管理员互不影响，另一家企业更不受影响；
//  3. 打开线索页（seen）即清零，之后新来的线索重新计入未读；
//  4. 跟进过的（非 new）线索不进未读；员工令牌 / 未登录调不了。
func TestLeadUnreadAndSeen(t *testing.T) {
	r, db := setupStatEngine(t)
	s1 := mkStatEmployee(t, db, 1, "张三", "工程师", "13800000090")
	s2 := mkStatEmployee(t, db, 2, "李四", "销售", "13800000091")
	c := newTestClient(r, t)

	submit := func(staffID int64, name, phone string) int64 {
		p := leadSubmitBody(staffID, true)
		p["name"], p["phone"] = name, phone
		_, body := c.do("POST", "/api/lead", p, "")
		require.EqualValues(t, 0, body["code"], "回包：%v", body)
		return int64(body["data"].(map[string]interface{})["leadId"].(float64))
	}

	// 企业 1 两条待联系；企业 2 一条待联系。
	submit(s1, "张伟", "13800138000")
	submit(s1, "王芳", "13900139000")
	submit(s2, "赵敏", "13700137000")

	// 企业 1 两位管理员 + 企业 2 一位管理员。
	u1 := leadCompanyAdmin(t, db, 1, "leadunread1")
	u2 := leadCompanyAdmin(t, db, 1, "leadunread2")
	u3 := leadCompanyAdmin(t, db, 2, "leadunread3")
	tok1, tok2, tok3 := leadLogin(t, c, u1), leadLogin(t, c, u2), leadLogin(t, c, u3)

	unread := func(tok string) float64 {
		_, body := c.do("GET", "/api/admin/leads/unread", nil, tok)
		require.EqualValues(t, 0, body["code"], "回包：%v", body)
		data := body["data"].(map[string]interface{})
		return data["count"].(float64)
	}

	// 1) 从没看过：全部待联系线索都算未读；按企业隔离。
	require.EqualValues(t, 2, unread(tok1))
	require.EqualValues(t, 2, unread(tok2), "同一企业另一位管理员各记各的，没看过也全是未读")
	require.EqualValues(t, 1, unread(tok3), "企业 2 只看到自己的 1 条")

	// 2) 管理员 1 打开线索页：自己清零，同事与企业 2 不受影响。
	_, body := c.do("POST", "/api/admin/leads/seen", map[string]interface{}{}, tok1)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, 0, unread(tok1))
	require.EqualValues(t, 2, unread(tok2), "别人打开线索页不能清掉我的红点")
	require.EqualValues(t, 1, unread(tok3))

	// 3) 水位落库：admins.lead_seen_at 有值。
	var a1 model.Admin
	require.NoError(t, db.Where("username = ?", u1).First(&a1).Error)
	require.NotNil(t, a1.LeadSeenAt)

	// 4) seen 之后新来的线索重新计入未读；跟进过的（following）不计入。
	submit(s1, "孙丽", "13600136000")
	require.EqualValues(t, 1, unread(tok1))
	require.EqualValues(t, 3, unread(tok2), "同事没看过，新线索照旧计入他的未读")

	leadID := submit(s1, "周强", "13500135000")
	require.NoError(t, db.Model(&model.Lead{}).Where("id = ?", leadID).
		Update("status", model.LeadStatusFollowing).Error)
	require.EqualValues(t, 1, unread(tok1), "已跟进的线索不算未读")

	// 5) 企业 2 的新线索只进企业 2 的未读。
	submit(s2, "钱多", "13400134000")
	require.EqualValues(t, 1, unread(tok1))
	require.EqualValues(t, 2, unread(tok3))

	// 6) 重复 seen 幂等。
	_, body = c.do("POST", "/api/admin/leads/seen", map[string]interface{}{}, tok1)
	require.EqualValues(t, 0, body["code"])
	require.EqualValues(t, 0, unread(tok1))

	// 7) 鉴权：未登录 401；员工令牌 403（未读是管理端接口）。
	_, body = c.do("GET", "/api/admin/leads/unread", nil, "")
	require.EqualValues(t, 401, body["code"])
	_, body = c.do("POST", "/api/admin/leads/seen", map[string]interface{}{}, "")
	require.EqualValues(t, 401, body["code"])
	empTok, _, _, err := auth.IssueTokens(s1, "employee", 0, 1)
	require.NoError(t, err)
	_, body = c.do("GET", "/api/admin/leads/unread", nil, empTok)
	require.EqualValues(t, 403, body["code"])
	_, body = c.do("POST", "/api/admin/leads/seen", map[string]interface{}{}, empTok)
	require.EqualValues(t, 403, body["code"])
}
