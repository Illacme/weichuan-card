package handler

// 0117 平台门户企业卡片展示字段（portal_industry / portal_tagline / portal_address）：
//   - 由企业在后台「公司信息」配置，/api/public/portal-companies 三项随卡片下发；
//   - 空白归一 + 长度校验（超长整单拒绝、不静默截断），显式空串可清空；
//   - /api/admin/company-info 指针语义：只提交公司信息页字段时不得清空门面副标题与门户卡片三项；
//   - q 搜索可命中行业标签；保存后递增公开缓存版本让 CDN 副本立刻失效。

import (
	"strings"
	"testing"

	"weichuan/internal/setting"

	"github.com/stretchr/testify/require"
)

func TestPortalCardFields(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)
	require.NoError(t, setting.Init(db))
	t.Cleanup(func() { require.NoError(t, setting.Upsert(setting.KeyPublicCacheVersion, "1")) })

	// 把 1 号企业挂进白名单（保存白名单本身会递增缓存版本，之后取基线）
	_, body := c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_ids": "1"}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	baseCV := setting.GetInt(setting.KeyPublicCacheVersion, 1)

	firstRow := func() map[string]interface{} {
		t.Helper()
		code, body := c.do("GET", "/api/public/portal-companies", nil, "")
		require.Equal(t, 200, code)
		require.EqualValues(t, 0, body["code"], "%v", body)
		list := body["data"].([]interface{})
		require.Len(t, list, 1, "%v", body)
		return list[0].(map[string]interface{})
	}

	// 1) 未配置：公开接口与后台回显都是空串（端上不展示该项，存量企业零变化）
	row := firstRow()
	require.Equal(t, "", row["industry"])
	require.Equal(t, "", row["tagline"])
	require.Equal(t, "", row["address"])
	_, body = c.do("GET", "/api/admin/company-info", nil, admin)
	ci := body["data"].(map[string]interface{})
	require.Equal(t, "", ci["portalIndustry"])
	require.Equal(t, "", ci["portalTagline"])
	require.Equal(t, "", ci["portalAddress"])

	// 2) 企业配置三项：首尾空白裁掉、换行 / 连续空白压成单空格
	_, body = c.do("PUT", "/api/admin/company-info", map[string]interface{}{
		"fullName": "廊坊市朗汇机电设备有限公司", "shortName": "朗汇机电",
		"portalIndustry": "  工业除尘 ",
		"portalTagline":  "专注车间除尘\n 20 年",
		"portalAddress":  " 江苏 · 苏州 ",
		"mpOrgTagline":   "朗汇官方数字名片",
	}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	data := body["data"].(map[string]interface{})
	require.Equal(t, "工业除尘", data["portalIndustry"])
	require.Equal(t, "专注车间除尘 20 年", data["portalTagline"])
	require.Equal(t, "江苏 · 苏州", data["portalAddress"])
	require.EqualValues(t, baseCV+1, setting.GetInt(setting.KeyPublicCacheVersion, 1),
		"保存公司信息后应递增公开缓存版本，门户列表 CDN 副本立刻失效")

	// 3) 公开门户列表下发三项
	row = firstRow()
	require.Equal(t, "工业除尘", row["industry"])
	require.Equal(t, "专注车间除尘 20 年", row["tagline"])
	require.Equal(t, "江苏 · 苏州", row["address"])

	// 4) q 搜索命中行业标签；不匹配的行业返回空
	_, body = c.do("GET", "/api/public/portal-companies?q=%E5%B7%A5%E4%B8%9A%E9%99%A4%E5%B0%98", nil, "")
	require.Len(t, body["data"].([]interface{}), 1, "应能按行业「工业除尘」搜到企业：%v", body)
	_, body = c.do("GET", "/api/public/portal-companies?q=%E7%8E%AF%E4%BF%9D", nil, "")
	require.Empty(t, body["data"].([]interface{}), "不匹配的行业不应命中：%v", body)

	// 5) 只提交公司信息页字段（不传 mpOrgTagline / portal*）：不得清空已有配置
	_, body = c.do("PUT", "/api/admin/company-info", map[string]interface{}{
		"fullName": "廊坊市朗汇机电设备有限公司", "shortName": "朗汇机电",
		"address": "上海市某路 1 号", "tel": "021-12345678", "logo": "",
	}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	ci = body["data"].(map[string]interface{})
	require.Equal(t, "工业除尘", ci["portalIndustry"], "未提交的门户字段必须保持原值")
	require.Equal(t, "专注车间除尘 20 年", ci["portalTagline"])
	require.Equal(t, "江苏 · 苏州", ci["portalAddress"])
	require.Equal(t, "朗汇官方数字名片", ci["mpOrgTagline"], "未提交的门面副标题不得被公司信息页保存冲掉")

	// 6) 超长整单拒绝且不落库（阈值 20 / 40 / 40 字符）
	cvBeforeReject := setting.GetInt(setting.KeyPublicCacheVersion, 1)
	for _, tc := range []struct{ field, val, want string }{
		{"portalIndustry", strings.Repeat("行", 21), "行业标签最多 20 字"},
		{"portalTagline", strings.Repeat("介", 41), "一句话简介最多 40 字"},
		{"portalAddress", strings.Repeat("址", 41), "区域地址最多 40 字"},
	} {
		_, body = c.do("PUT", "/api/admin/company-info", map[string]interface{}{
			"fullName": "廊坊市朗汇机电设备有限公司", tc.field: tc.val,
		}, admin)
		require.EqualValues(t, 1, body["code"], "%s 超长应被拒：%v", tc.field, body)
		require.Equal(t, tc.want, body["msg"])
	}
	_, body = c.do("GET", "/api/admin/company-info", nil, admin)
	ci = body["data"].(map[string]interface{})
	require.Equal(t, "工业除尘", ci["portalIndustry"], "被拒的保存不得改动已存值")
	require.Equal(t, "专注车间除尘 20 年", ci["portalTagline"])
	require.Equal(t, "江苏 · 苏州", ci["portalAddress"])
	require.EqualValues(t, cvBeforeReject, setting.GetInt(setting.KeyPublicCacheVersion, 1),
		"校验失败的保存不应递增缓存版本")

	// 7) 显式空串 = 清空三项，公开列表回到空串
	_, body = c.do("PUT", "/api/admin/company-info", map[string]interface{}{
		"fullName":       "廊坊市朗汇机电设备有限公司",
		"portalIndustry": "", "portalTagline": "", "portalAddress": "",
	}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	row = firstRow()
	require.Equal(t, "", row["industry"])
	require.Equal(t, "", row["tagline"])
	require.Equal(t, "", row["address"])
}
