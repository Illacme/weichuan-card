package handler

import (
	"fmt"
	"testing"
	"time"

	"weichuan/internal/model"
	"weichuan/internal/pii"

	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 线索转化看板（lead_funnel.go）守门：
//   1. 漏斗四步（访客 → 线索 → 已跟进 → 已成交）与各项比率口径正确；
//   2. 按来源 / 按员工 / 按天趋势拆分与排序正确，来源含 company 且不丢脏数据；
//   3. 平均首次跟进耗时只计有跟进记录的线索；
//   4. 租户隔离 + 日期区间过滤 + 非法日期拒绝 + 未登录 401。

func mkFunnelLead(t *testing.T, db *gorm.DB, companyID, staffID int64, source, status, visitor string, createdAt time.Time, lastFollowAt *time.Time) model.Lead {
	t.Helper()
	row := model.Lead{
		CompanyID: companyID, StaffID: staffID,
		VisitorBid: pii.BlindIndex(visitor), SessionID: "funnel-sess",
		Source: source, Status: status,
		RevokeBid: pii.BlindIndex(fmt.Sprintf("revoke-%d-%d-%s-%s", staffID, createdAt.UnixNano(), source, visitor)),
		Name:      "访客", Phone: "13800138000", Need: "咨询",
		CreatedAt: createdAt, LastFollowAt: lastFollowAt,
	}
	require.NoError(t, db.Create(&row).Error)
	return row
}

func mkFunnelFollow(t *testing.T, db *gorm.DB, lead model.Lead, at time.Time) {
	t.Helper()
	require.NoError(t, db.Create(&model.LeadFollow{
		CompanyID: lead.CompanyID, LeadID: lead.ID,
		ActorType: model.LeadFollowActorAdmin, ActorID: 1, ActorName: "管理员",
		Channel: model.LeadChannelPhone, StatusAfter: lead.Status,
		Content: "已电话联系", CreatedAt: at,
	}).Error)
}

func TestLeadFunnelDashboard(t *testing.T) {
	r, db := setupStatEngine(t)
	c := newTestClient(r, t)

	s1 := mkStatEmployee(t, db, 1, "张三", "销售", "13800000011")
	s2 := mkStatEmployee(t, db, 1, "李四", "销售", "13800000012")
	s3 := mkStatEmployee(t, db, 2, "王五", "销售", "13800000013")

	today := time.Now().Format("2006-01-02")
	yesterday := time.Now().AddDate(0, 0, -1).Format("2006-01-02")

	// 公司 1 昨日一位访客（不进入今日区间），今日 5 位访客：v1-v3 扫码、v4 海报（均看张三），v5 搜索（看李四）
	mkStatEventWithVisitor(t, db, s1, "visit", yesterday, "90000000-0000-4000-8000-000000000001", "scan")
	for _, v := range []string{
		"11111111-1111-4111-8111-111111111101",
		"11111111-1111-4111-8111-111111111102",
		"11111111-1111-4111-8111-111111111103",
	} {
		mkStatEventWithVisitor(t, db, s1, "visit", today, v, "scan")
	}
	mkStatEventWithVisitor(t, db, s1, "visit", today, "11111111-1111-4111-8111-111111111104", "poster")
	mkStatEventWithVisitor(t, db, s2, "visit", today, "11111111-1111-4111-8111-111111111105", "search")
	// 公司 2 今日一位访客
	mkStatEventWithVisitor(t, db, s3, "visit", today, "11111111-1111-4111-8111-111111111106", "scan")

	now := time.Now()
	// 公司 1 今日线索 5 条：
	//   A 张三 扫码 待联系（未跟进）
	//   B 张三 扫码 跟进中（有跟进记录，2 小时后首跟）
	//   C 张三 海报 已成交（有跟进记录，6 小时后首跟）
	//   D 李四 搜索 已放弃（无跟进记录，仅改状态）
	//   E 张三 扫码 待联系，访客不在今日区间访客集合里（不影响留资访客）
	leadA := mkFunnelLead(t, db, 1, s1, "scan", model.LeadStatusNew, "11111111-1111-4111-8111-111111111101", now, nil)
	_ = leadA
	fB := now
	leadB := mkFunnelLead(t, db, 1, s1, "scan", model.LeadStatusFollowing, "11111111-1111-4111-8111-111111111102", now, &fB)
	mkFunnelFollow(t, db, leadB, now.Add(2*time.Hour))
	fC := now
	leadC := mkFunnelLead(t, db, 1, s1, "poster", model.LeadStatusWon, "11111111-1111-4111-8111-111111111104", now, &fC)
	mkFunnelFollow(t, db, leadC, now.Add(6*time.Hour))
	mkFunnelLead(t, db, 1, s2, "search", model.LeadStatusLost, "11111111-1111-4111-8111-111111111105", now, nil)
	mkFunnelLead(t, db, 1, s1, "scan", model.LeadStatusNew, "11111111-1111-4111-8111-111111111199", now, nil)
	// 公司 2 今日线索 1 条（用于验租户隔离）
	mkFunnelLead(t, db, 2, s3, "scan", model.LeadStatusWon, "11111111-1111-4111-8111-111111111106", now, nil)
	// 公司 1 昨日线索 1 条（用于验区间过滤）
	mkFunnelLead(t, db, 1, s1, "scan", model.LeadStatusNew, "90000000-0000-4000-8000-000000000001",
		now.AddDate(0, 0, -1), nil)

	leadCompanyAdmin(t, db, 1, "funnelcomp1")
	tok1 := leadLogin(t, c, "funnelcomp1")
	leadCompanyAdmin(t, db, 2, "funnelcomp2")
	tok2 := leadLogin(t, c, "funnelcomp2")

	_, body := c.do("GET", "/api/admin/leads/funnel?from="+today+"&to="+today, nil, tok1)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	data := body["data"].(map[string]interface{})
	require.Equal(t, today, data["from"])
	require.Equal(t, today, data["to"])

	sm := data["summary"].(map[string]interface{})
	require.EqualValues(t, 5, sm["visitors"], "今日公司 1 独立访客 5 人")
	require.EqualValues(t, 5, sm["leads"], "今日公司 1 线索 5 条")
	require.EqualValues(t, 4, sm["convertedVisitors"], "其中 4 条线索的访客在今日访客集合内")
	require.EqualValues(t, 3, sm["contacted"], "已跟进 3 条（B/C 有跟进记录、D 已改状态）")
	require.EqualValues(t, 1, sm["won"], "已成交 1 条")
	require.EqualValues(t, 1, sm["lost"], "已放弃 1 条")
	require.InDelta(t, 0.8, sm["conversionRate"], 0.001, "访客留资率 4/5")
	require.InDelta(t, 0.6, sm["followRate"], 0.001, "跟进率 3/5")
	require.InDelta(t, 0.2, sm["wonRate"], 0.001, "成交率 1/5")
	require.InDelta(t, 4.0, sm["avgFirstFollowHours"], 0.001, "首跟耗时 (2h+6h)/2")

	funnel := data["funnel"].([]interface{})
	require.Len(t, funnel, 4)
	wantFunnel := []struct {
		key   string
		count float64
	}{{"visit", 5}, {"lead", 5}, {"contacted", 3}, {"won", 1}}
	for i, w := range wantFunnel {
		row := funnel[i].(map[string]interface{})
		require.Equal(t, w.key, row["key"])
		require.EqualValues(t, w.count, row["count"], "漏斗第 %d 步", i+1)
	}

	// 按来源：固定顺序 7 个来源全在（含 company），并断言关键来源数据
	bySource := data["bySource"].([]interface{})
	require.Len(t, bySource, 7)
	expectOrder := []string{"scan", "share_card", "search", "poster", "company", "unknown", "other"}
	for i, s := range expectOrder {
		require.Equal(t, s, bySource[i].(map[string]interface{})["source"])
	}
	scanRow := bySource[0].(map[string]interface{})
	require.EqualValues(t, 3, scanRow["visitors"])
	require.EqualValues(t, 3, scanRow["leads"])
	require.EqualValues(t, 2, scanRow["convertedVisitors"])
	require.InDelta(t, 0.6667, scanRow["conversionRate"], 0.001)
	require.EqualValues(t, 1, scanRow["contacted"])
	require.EqualValues(t, 0, scanRow["won"])
	posterRow := bySource[3].(map[string]interface{})
	require.EqualValues(t, 1, posterRow["visitors"])
	require.EqualValues(t, 1, posterRow["convertedVisitors"])
	require.EqualValues(t, 1, posterRow["won"])
	require.InDelta(t, 1.0, posterRow["wonRate"], 0.001)
	searchRow := bySource[2].(map[string]interface{})
	require.EqualValues(t, 1, searchRow["lost"])
	require.InDelta(t, 1.0, searchRow["followRate"], 0.001)
	companyRow := bySource[4].(map[string]interface{})
	require.EqualValues(t, 0, companyRow["leads"])

	// 按员工：张三线索 4 条排第一、李四 1 条第二（只列有线索的员工）
	byStaff := data["byStaff"].([]interface{})
	require.Len(t, byStaff, 2)
	st1 := byStaff[0].(map[string]interface{})
	require.EqualValues(t, s1, st1["staffId"])
	require.Equal(t, "张三", st1["staffName"])
	require.EqualValues(t, 4, st1["leads"])
	require.EqualValues(t, 2, st1["contacted"])
	require.EqualValues(t, 1, st1["won"])
	require.InDelta(t, 0.25, st1["wonRate"], 0.001)
	st2 := byStaff[1].(map[string]interface{})
	require.EqualValues(t, s2, st2["staffId"])
	require.EqualValues(t, 1, st2["leads"])
	require.EqualValues(t, 1, st2["lost"])
	require.EqualValues(t, 0, st2["won"])

	// 趋势：from/to 同一天 → 补零后应为 1 天，且计数与汇总一致
	trend := data["trend"].([]interface{})
	require.Len(t, trend, 1)
	tRow := trend[0].(map[string]interface{})
	require.Equal(t, today, tRow["date"])
	require.EqualValues(t, 5, tRow["leads"])
	require.EqualValues(t, 3, tRow["contacted"])
	require.EqualValues(t, 1, tRow["won"])
	require.EqualValues(t, 1, tRow["lost"])

	// 昨日区间：1 位访客、1 条线索，均未跟进
	_, body = c.do("GET", "/api/admin/leads/funnel?from="+yesterday+"&to="+yesterday, nil, tok1)
	require.EqualValues(t, 0, body["code"])
	yData := body["data"].(map[string]interface{})
	ySm := yData["summary"].(map[string]interface{})
	require.EqualValues(t, 1, ySm["visitors"])
	require.EqualValues(t, 1, ySm["leads"])
	require.EqualValues(t, 0, ySm["contacted"])
	require.InDelta(t, 1.0, ySm["conversionRate"], 0.001)

	// 未给区间（全部时间）：公司 1 线索 6 条（含昨日那条）
	_, body = c.do("GET", "/api/admin/leads/funnel", nil, tok1)
	require.EqualValues(t, 0, body["code"])
	allSm := body["data"].(map[string]interface{})["summary"].(map[string]interface{})
	require.EqualValues(t, 6, allSm["leads"])
	allTrend := body["data"].(map[string]interface{})["trend"].([]interface{})
	require.Len(t, allTrend, 2, "无区间时不补零，只回有线索的两天")

	// 租户隔离：公司 2 只看到自己的 1 位访客 / 1 条线索
	_, body = c.do("GET", "/api/admin/leads/funnel?from="+today+"&to="+today, nil, tok2)
	require.EqualValues(t, 0, body["code"])
	d2 := body["data"].(map[string]interface{})
	sm2 := d2["summary"].(map[string]interface{})
	require.EqualValues(t, 1, sm2["visitors"])
	require.EqualValues(t, 1, sm2["leads"])
	require.EqualValues(t, 1, sm2["won"])
	st2Rows := d2["byStaff"].([]interface{})
	require.Len(t, st2Rows, 1)
	require.Equal(t, "王五", st2Rows[0].(map[string]interface{})["staffName"])

	// 非法日期：拒绝并保持 HTTP 200 + code=1
	code, body := c.do("GET", "/api/admin/leads/funnel?from=2026-13-40", nil, tok1)
	require.Equal(t, 200, code)
	require.EqualValues(t, 1, body["code"])
	code, body = c.do("GET", "/api/admin/leads/funnel?from=2026-02-02&to=2026-01-01", nil, tok1)
	require.Equal(t, 200, code)
	require.EqualValues(t, 1, body["code"])

	// 未登录：401（HTTP 仍 200）
	_, body = c.do("GET", "/api/admin/leads/funnel", nil, "")
	require.EqualValues(t, 401, body["code"])
}

func TestLeadFunnelEmptyAndSourceExtras(t *testing.T) {
	r, db := setupStatEngine(t)
	c := newTestClient(r, t)
	leadCompanyAdmin(t, db, 1, "funnel-empty")
	tok := leadLogin(t, c, "funnel-empty")

	// 空库：所有计数为 0、数组为空而不是 null，平均首跟为 null
	_, body := c.do("GET", "/api/admin/leads/funnel", nil, tok)
	require.EqualValues(t, 0, body["code"], "回包：%v", body)
	data := body["data"].(map[string]interface{})
	sm := data["summary"].(map[string]interface{})
	require.EqualValues(t, 0, sm["leads"])
	require.Nil(t, sm["avgFirstFollowHours"])
	require.Len(t, data["byStaff"].([]interface{}), 0)
	require.Len(t, data["trend"].([]interface{}), 0)
	require.Len(t, data["bySource"].([]interface{}), 7, "空库也固定输出 7 个来源")

	// 直接写库的脏来源（非白名单历史数据）不丢行，追加在固定来源之后
	s1 := mkStatEmployee(t, db, 1, "赵六", "销售", "13800000014")
	mkFunnelLead(t, db, 1, s1, "legacy-vip", model.LeadStatusNew, "11111111-1111-4111-8111-111111111201", time.Now(), nil)
	_, body = c.do("GET", "/api/admin/leads/funnel", nil, tok)
	require.EqualValues(t, 0, body["code"])
	src := body["data"].(map[string]interface{})["bySource"].([]interface{})
	require.Len(t, src, 8)
	require.Equal(t, "legacy-vip", src[7].(map[string]interface{})["source"])
	require.EqualValues(t, 1, src[7].(map[string]interface{})["leads"])
}
