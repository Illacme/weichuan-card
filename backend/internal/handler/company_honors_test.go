package handler

// 0122 企业资质荣誉（独立证书墙）：
//   - 独立表 company_honors 与业绩分类 / 项目案例彻底解耦，同一张证书不会在
//     员工名片页「经典业绩」与企业门户页重复出现；
//   - 后台 CRUD + 排序按租户隔离，公开 /api/honors 只出本企业数据并解析证书资源引用；
//   - 名称 / 颁发机构 / 获得时间有长度上限，空名称与非法资源引用整单拒绝；
//   - 写入后递增公开缓存版本，管理员配完立刻扫码可见。

import (
	"strconv"
	"strings"
	"testing"

	"weichuan/internal/model"
	"weichuan/internal/setting"

	"github.com/stretchr/testify/require"
)

func TestCompanyHonors(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)
	require.NoError(t, setting.Init(db))
	t.Cleanup(func() { require.NoError(t, setting.Upsert(setting.KeyPublicCacheVersion, "1")) })

	pub := func(query string) map[string]interface{} {
		t.Helper()
		_, body := c.do("GET", "/api/honors"+query, nil, "")
		require.EqualValues(t, 0, body["code"], "%v", body)
		return body
	}
	adminList := func() []interface{} {
		t.Helper()
		_, body := c.do("GET", "/api/admin/honors", nil, admin)
		require.EqualValues(t, 0, body["code"], "%v", body)
		return body["data"].([]interface{})
	}

	// 1) 缺省空列表；经典业绩（/api/achievements）也不含任何荣誉
	require.Empty(t, pub("")["data"])
	_, ach := c.do("GET", "/api/achievements", nil, "")
	require.EqualValues(t, 0, ach["code"])
	require.Empty(t, ach["categories"])
	require.Empty(t, ach["featured"])

	// 2) 新建两条资质荣誉（含颁发机构 / 获得时间 / 证书图）
	baseCV := setting.GetInt(setting.KeyPublicCacheVersion, 1)
	_, body := c.do("POST", "/api/admin/honors", map[string]interface{}{
		"name": "  ISO 9001 质量管理体系认证 ", "issuer": "中国质量认证中心",
		"issuedAt": " 2024-06 ", "certificate": "https://cdn.example.com/iso9001.png", "sort": 2,
	}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	created := body["data"].(map[string]interface{})
	require.Equal(t, "ISO 9001 质量管理体系认证", created["name"], "首尾空白应裁掉")
	require.Equal(t, "中国质量认证中心", created["issuer"])
	require.Equal(t, "2024-06", created["issuedAt"])
	require.EqualValues(t, baseCV+1, setting.GetInt(setting.KeyPublicCacheVersion, 1))

	_, body = c.do("POST", "/api/admin/honors", map[string]interface{}{
		"name": "守合同重信用企业", "issuer": "市市场监督管理局",
		"issuedAt": "2023", "certificate": "", "sort": 1,
	}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)

	// 3) 公开 /api/honors 按 sort asc 下发，且经典业绩依然为空（数据解耦的硬守门）
	rows := pub("")["data"].([]interface{})
	require.Len(t, rows, 2)
	first := rows[0].(map[string]interface{})
	require.Equal(t, "守合同重信用企业", first["name"])
	require.Equal(t, "", first["certificate"])
	second := rows[1].(map[string]interface{})
	require.Equal(t, "ISO 9001 质量管理体系认证", second["name"])
	require.Equal(t, "中国质量认证中心", second["issuer"])
	require.Equal(t, "2024-06", second["issuedAt"])
	require.Equal(t, "https://cdn.example.com/iso9001.png", second["certificate"])
	_, ach = c.do("GET", "/api/achievements", nil, "")
	require.Empty(t, ach["categories"], "资质荣誉不得混进经典业绩分类")
	require.Empty(t, ach["featured"], "资质荣誉不得混进精选案例")

	// 4) 后台列表与更新
	list := adminList()
	require.Len(t, list, 2)
	id := int64(created["id"].(float64))
	_, body = c.do("PUT", "/api/admin/honors/"+strconv.FormatInt(id, 10), map[string]interface{}{
		"name": "ISO 9001:2015 认证", "issuer": "新颁发机构",
		"issuedAt": "2025", "certificate": "", "sort": 0,
	}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	rows = pub("")["data"].([]interface{})
	require.Equal(t, "ISO 9001:2015 认证", rows[0].(map[string]interface{})["name"])
	require.Equal(t, "", rows[0].(map[string]interface{})["certificate"])
	require.Equal(t, "守合同重信用企业", rows[1].(map[string]interface{})["name"])

	// 5) 排序（与业务服务共用 registerSortRoute）
	_, body = c.do("PUT", "/api/admin/honors/sort", []map[string]interface{}{
		{"id": int64(list[1].(map[string]interface{})["id"].(float64)), "sort": 10},
	}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	rows = pub("")["data"].([]interface{})
	require.Equal(t, "守合同重信用企业", rows[0].(map[string]interface{})["name"])

	// 6) 非法输入整单拒绝且不落库
	cvBeforeReject := setting.GetInt(setting.KeyPublicCacheVersion, 1)
	for _, tc := range []struct {
		name, issuer, issuedAt, cert, want string
	}{
		{"", "", "", "", "请输入资质荣誉名称"},
		{strings.Repeat("荣", 61), "", "", "", "资质荣誉名称最多 60 字"},
		{"名称", strings.Repeat("机", 61), "", "", "颁发机构最多 60 字"},
		{"名称", "", strings.Repeat("2", 21), "", "获得时间最多 20 字"},
		{"名称", "", "", "/uploads/legacy/cert.png", "证书图片地址不合法，请重新上传"},
	} {
		_, b := c.do("POST", "/api/admin/honors", map[string]interface{}{
			"name": tc.name, "issuer": tc.issuer, "issuedAt": tc.issuedAt, "certificate": tc.cert,
		}, admin)
		require.EqualValues(t, 1, b["code"], "非法输入应被拒：%v", b)
		require.Equal(t, tc.want, b["msg"])
	}
	require.Len(t, adminList(), 2, "被拒的保存不得落库")
	require.EqualValues(t, cvBeforeReject, setting.GetInt(setting.KeyPublicCacheVersion, 1),
		"校验失败的保存不应递增缓存版本")

	// 7) 删除后公开列表同步收起
	_, body = c.do("DELETE", "/api/admin/honors/"+strconv.FormatInt(id, 10), nil, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	require.Len(t, adminList(), 1)
	require.Len(t, pub("")["data"].([]interface{}), 1)

	// 8) 跨企业隔离：2 号企业看不到 1 号企业的资质荣誉
	require.NoError(t, db.Create(&model.Company{ID: 2, Name: "第二家企业", ShortName: "第二家", Status: "enabled"}).Error)
	_, body = c.do("GET", "/api/honors?companyId=2", nil, "")
	require.EqualValues(t, 0, body["code"])
	require.Empty(t, body["data"])

	var n int64
	require.NoError(t, db.Model(&model.CompanyHonor{}).Where("company_id = ?", 1).Count(&n).Error)
	require.EqualValues(t, 1, n)
}
