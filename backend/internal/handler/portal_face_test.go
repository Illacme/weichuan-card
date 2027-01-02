package handler

// 0125 企业门户页专属门面配置：
//   - 只作用于企业门户页，不碰员工名片页与「企业门面」原有四项；
//   - 缺省与升级前逐字一致（头图空 / 遮罩 40 / 标语空 / 四项展示全开），存量零突变；
//   - PUT 全指针语义，局部保存不能互相冲掉；false 开关必须如实落库；
//   - 头图写入归一、公开出参按企业 origin 解析；遮罩夹 0~80、标语 ≤40 字。

import (
	"strings"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

func TestPortalFace(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)

	getLayout := func() map[string]interface{} {
		t.Helper()
		_, body := c.do("GET", "/api/admin/home-layout", nil, admin)
		require.EqualValues(t, 0, body["code"], "%v", body)
		return body["data"].(map[string]interface{})
	}
	putLayout := func(payload map[string]interface{}) map[string]interface{} {
		t.Helper()
		_, body := c.do("PUT", "/api/admin/home-layout", payload, admin)
		return body
	}
	teamFace := func(query string) map[string]interface{} {
		t.Helper()
		_, body := c.do("GET", "/api/team"+query, nil, "")
		require.EqualValues(t, 0, body["code"], "%v", body)
		return body["portalFace"].(map[string]interface{})
	}

	// 1) 无布局行（历史企业）时两处读侧均按缺省回落，门户页逐字零突变
	def := getLayout()
	require.Equal(t, "", def["portalHero"])
	require.EqualValues(t, 40, def["portalHeroMask"])
	require.Equal(t, "", def["portalHeadline"])
	for _, k := range []string{"portalShowContact", "portalShowIntro", "portalShowHonors", "portalShowShowcase"} {
		require.Equal(t, true, def[k], "%s 缺省应为 true", k)
	}
	pub := teamFace("?companyId=1")
	require.Equal(t, "", pub["hero"])
	require.EqualValues(t, 40, pub["heroMask"])
	require.Equal(t, true, pub["showContact"])
	require.Equal(t, true, pub["showShowcase"])

	// 2) 头图归一 + 遮罩夹取 + 标语截断校验 + false 开关如实落库
	require.EqualValues(t, 0, putLayout(map[string]any{
		"portalHero": "/uploads/t/1/portal/hero.jpg",
		"portalHeroMask": 999,
		"portalHeadline": "  精密制造与智能装备一站式服务  ",
		"portalShowContact": false,
		"portalShowHonors": false,
	})["code"])
	var hl model.HomeLayout
	require.NoError(t, db.First(&hl, "company_id = ?", 1).Error)
	require.Equal(t, "t/1/portal/hero.jpg", hl.PortalHero)
	require.Equal(t, 80, hl.PortalHeroMask)
	require.Equal(t, "精密制造与智能装备一站式服务", hl.PortalHeadline)
	require.False(t, hl.PortalShowContact, "false 必须能存进去，不能被 GORM default tag 覆盖")
	require.True(t, hl.PortalShowIntro, "未提交的开关应保持库中原值")
	require.False(t, hl.PortalShowHonors)
	require.True(t, hl.PortalShowShowcase)

	got := teamFace("?companyId=1")
	require.Equal(t, false, got["showContact"])
	require.Equal(t, false, got["showHonors"])
	require.Equal(t, true, got["showIntro"])
	require.Contains(t, got["hero"], "t/1/portal/hero.jpg")
	require.EqualValues(t, 80, got["heroMask"])
	require.Equal(t, "精密制造与智能装备一站式服务", got["headline"])

	// 3) 标语超长与非法头图显式拒绝，不落库
	require.EqualValues(t, 1, putLayout(map[string]any{"portalHeadline": strings.Repeat("长", 41)})["code"])
	require.EqualValues(t, 1, putLayout(map[string]any{"portalHero": "/uploads/t/9/other.jpg"})["code"])

	// 4) 指针语义：其它页签局部保存（如只改 showLeadEntry）不能冲掉门户页门面
	require.EqualValues(t, 0, putLayout(map[string]any{"showLeadEntry": false})["code"])
	require.NoError(t, db.First(&hl, "company_id = ?", 1).Error)
	require.Equal(t, "t/1/portal/hero.jpg", hl.PortalHero)
	require.Equal(t, 80, hl.PortalHeroMask)
	require.False(t, hl.PortalShowContact)

	// 5) 反向：门户页面板保存也不能冲掉留资开关与承接方配置
	require.EqualValues(t, 0, putLayout(map[string]any{"portalHeadline": "", "portalHeroMask": -10})["code"])
	require.NoError(t, db.First(&hl, "company_id = ?", 1).Error)
	require.Equal(t, "", hl.PortalHeadline)
	require.Equal(t, 0, hl.PortalHeroMask)
	require.False(t, hl.ShowLeadEntry)
	require.Equal(t, model.PortalLeadTargetAdmin, hl.PortalLeadTarget)
}
