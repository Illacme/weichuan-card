package handler

import (
	"testing"

	"weichuan/internal/auth"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 企业名片页视频播放（A 口径）：staffId=0 时按 companyId 落企业维度 video_play，
// 后台统计必须看得见、且严格按企业隔离，不能因为「没有员工归属」静默丢失或被别家看到。
func TestCompanyVideoPlayTrackAndStats(t *testing.T) {
	r, db := setupStatEngine(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)
	trackBody := map[string]interface{}{
		"eventType": "video_play",
		"companyId": 1,
		"source":    "company",
		"visitor":   "11111111-1111-4111-8111-111111111111",
		"sessionId": "22222222-2222-4222-8222-222222222222",
	}

	_, body := c.do("POST", "/api/stat/track", trackBody, "")
	require.EqualValues(t, 0, body["code"], "企业维度 video_play 应接收：%v", body)

	var ev model.StatEvent
	require.NoError(t, db.Order("id desc").First(&ev).Error)
	require.EqualValues(t, 0, ev.StaffID)
	require.EqualValues(t, 1, ev.CompanyID)
	require.Equal(t, "video_play", ev.EventType)
	require.Equal(t, "company", ev.Source)

	// 非 video_play 事件不允许用 staffId=0 绕过员工归属校验
	bad := map[string]interface{}{}
	for k, v := range trackBody {
		bad[k] = v
	}
	bad["eventType"] = "visit"
	_, body = c.do("POST", "/api/stat/track", bad, "")
	require.EqualValues(t, 1, body["code"])

	// 停用企业不得上报
	require.NoError(t, db.Create(&model.Company{ID: 3, Name: "停用企业", Status: "disabled"}).Error)
	bad["eventType"] = "video_play"
	bad["companyId"] = 3
	_, body = c.do("POST", "/api/stat/track", bad, "")
	require.EqualValues(t, 1, body["code"])

	// 员工事件仍按员工所属企业落 company_id
	s1 := mkStatEmployee(t, db, 1, "张三", "经理", "13800000001")
	_, body = c.do("POST", "/api/stat/track", map[string]interface{}{
		"staffId": s1, "eventType": "visit", "source": "scan",
		"visitor":   "11111111-1111-4111-8111-111111111111",
		"sessionId": "22222222-2222-4222-8222-222222222222",
	}, "")
	require.EqualValues(t, 0, body["code"])
	ev = model.StatEvent{}
	require.NoError(t, db.Where("staff_id = ?", s1).First(&ev).Error)
	require.EqualValues(t, 1, ev.CompanyID)

	// 乙公司也有 1 次企业视频播放，用于验证租户隔离
	require.NoError(t, db.Create(&model.StatEvent{
		StaffID: 0, CompanyID: 2, EventType: "video_play", Source: "company",
		StatDate: ev.StatDate, VisitorBid: testStatVisitorBid, SessionID: trackAnonSession,
	}).Error)

	_, body = c.do("GET", "/api/admin/stats", nil, admin)
	require.EqualValues(t, 0, body["code"])
	data := body["data"].(map[string]interface{})
	sum := data["summary"].(map[string]interface{})
	// 员工 visit 不带 video_play；企业视频播放 2 次（1 号 + 2 号）应进总视频播放
	require.EqualValues(t, 2, sum["videoPlay"])
	require.EqualValues(t, 2, sum["companyVideoPlay"])
	bySource := data["companyVideoBySource"].([]interface{})
	require.Len(t, bySource, 1)
	require.Equal(t, "company", bySource[0].(map[string]interface{})["source"])
	require.EqualValues(t, 2, bySource[0].(map[string]interface{})["count"])
	// 趋势的 video_play 与汇总一致
	var trendVideo int64
	for _, item := range data["trend"].([]interface{}) {
		trendVideo += int64(item.(map[string]interface{})["videoPlay"].(float64))
	}
	require.EqualValues(t, 2, trendVideo)

	// 企业管理员只看本企业（1 号）的 1 次企业视频播放
	hash, err := auth.HashPassword("comp1pass")
	require.NoError(t, err)
	require.NoError(t, db.Create(&model.Admin{
		CompanyID: 1, Username: "comp1", PasswordHash: hash,
	}).Error)
	_, body = c.do("POST", "/api/admin/login", map[string]interface{}{
		"username": "comp1", "password": "comp1pass",
	}, "")
	require.EqualValues(t, 0, body["code"])
	comp1 := c.cookies["access_token"]
	_, body = c.do("GET", "/api/admin/stats", nil, comp1)
	require.EqualValues(t, 0, body["code"])
	sum = body["data"].(map[string]interface{})["summary"].(map[string]interface{})
	require.EqualValues(t, 1, sum["companyVideoPlay"])
	require.EqualValues(t, 1, sum["videoPlay"])

	// 明细下钻能看到企业视频行，姓名列回落「企业视频」
	_, body = c.do("GET", "/api/admin/stats/detail?eventType=video_play", nil, comp1)
	require.EqualValues(t, 0, body["code"])
	detail := body["data"].([]interface{})
	require.Len(t, detail, 1)
	require.Equal(t, "企业视频", detail[0].(map[string]interface{})["name"])
}

func TestTeamCompanyVideoFields(t *testing.T) {
	r, db := setupStatEngine(t)
	c := newTestClient(r, t)
	require.NoError(t, db.Create(&model.CompanyProfile{
		CompanyID: 1, VideoSource: model.VideoSourceUpload,
		VideoURL: "/uploads/p/demo.mp4", Cover: "/uploads/p/cover.jpg",
		VideoFallbackURL: true, VideoAutoplay: false,
	}).Error)

	_, body := c.do("GET", "/api/team?companyId=1", nil, "")
	require.EqualValues(t, 0, body["code"])
	comp := body["company"].(map[string]interface{})
	video := comp["video"].(map[string]interface{})
	require.Equal(t, model.VideoSourceUpload, video["videoSource"])
	// 未配置企业私有存储时 publicOriginFor 返回空串，资源保持 /uploads/... 相对键，
	// 端上统一经 assetUrl 拼绝对地址（与 /api/card.profile 同一口径）。
	require.Equal(t, "/uploads/p/demo.mp4", video["videoUrl"])
	require.Equal(t, "/uploads/p/cover.jpg", video["cover"])
	require.EqualValues(t, true, video["fallback"])
	require.EqualValues(t, false, video["autoplay"])
}
