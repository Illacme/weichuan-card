package handler

// 0118 门户行业筛选：
//   - 顶层 industries 是当前范围出现过的非空行业标签（大小写不敏感去重、按企业数降序、
//     同数保持首次出现顺序），不受 q / industry 筛选影响——访客点开一个行业后胶囊不消失；
//   - ?industry= 精确匹配（去首尾空白、大小写不敏感），可与 ?q= 叠加，total 为叠加后的命中数；
//   - 未配置行业的企业不出现在任何行业胶囊下，但仍留在「全部」列表里。

import (
	"net/http"
	"net/url"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

func TestPortalIndustryFilter(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)

	// 1 号是 loginAdmin 自带的平台企业；再建 4 家覆盖同行业 / 单行业 / 英文大小写 / 未配置
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", 1).Update("mp_mode", MPModePlatform).Error)
	seed := []struct {
		id       int64
		name     string
		short    string
		industry string
	}{
		{2, "乙公司", "乙", "工业除尘"},
		{3, "丙环保科技", "丙", "环保设备"},
		{4, "丁机械", "丁", "Alpha Tech"},
		{5, "戊未配置", "戊", ""},
	}
	for _, s := range seed {
		require.NoError(t, db.Create(&model.Company{
			ID: s.id, Name: s.name, ShortName: s.short, Status: "enabled", MPMode: MPModePlatform,
		}).Error)
		require.NoError(t, db.Create(&model.CompanyInfo{
			CompanyID: s.id, ShortName: s.short, FullName: s.name, PortalIndustry: s.industry,
		}).Error)
	}
	// 1 号故意存带首尾空白的行业标签：验证胶囊汇总与筛选比较都做 TrimSpace
	require.NoError(t, db.Create(&model.CompanyInfo{
		CompanyID: 1, ShortName: "朗汇机电", FullName: "廊坊市朗汇机电设备有限公司", PortalIndustry: " 工业除尘 ",
	}).Error)

	_, body := c.do("PUT", "/api/admin/settings", map[string]string{"portal_company_scope": "all"}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)

	type result struct {
		ids        []float64
		industries []string
		total      float64
		hasMore    bool
	}
	get := func(query string) result {
		t.Helper()
		code, body := c.do("GET", "/api/public/portal-companies"+query, nil, "")
		require.Equal(t, http.StatusOK, code)
		require.EqualValues(t, 0, body["code"], "%v", body)
		list, ok := body["data"].([]interface{})
		require.True(t, ok, "data 应为数组：%v", body)
		ids := make([]float64, 0, len(list))
		for _, item := range list {
			ids = append(ids, item.(map[string]interface{})["id"].(float64))
		}
		raw, ok := body["industries"].([]interface{})
		require.True(t, ok, "顶层应下发 industries 数组：%v", body)
		inds := make([]string, 0, len(raw))
		for _, v := range raw {
			inds = append(inds, v.(string))
		}
		return result{
			ids: ids, industries: inds,
			total: body["total"].(float64), hasMore: body["hasMore"].(bool),
		}
	}

	// 1) 不筛选：5 家全列；行业胶囊按企业数降序（工业除尘 2 家在前），同数保持首次出现顺序；
	//    空行业不进胶囊
	all := get("")
	require.Equal(t, []float64{1, 2, 3, 4, 5}, all.ids)
	require.Equal(t, []string{"工业除尘", "环保设备", "Alpha Tech"}, all.industries)
	require.EqualValues(t, 5, all.total)

	// 2) ?industry= 精确筛选：只列该行业企业；industries 仍是范围全量，total 为筛选命中数
	ind := get("?industry=" + url.QueryEscape("工业除尘"))
	require.Equal(t, []float64{1, 2}, ind.ids)
	require.EqualValues(t, 2, ind.total)
	require.Equal(t, []string{"工业除尘", "环保设备", "Alpha Tech"}, ind.industries)

	// 3) 大小写不敏感 + 去首尾空白（传参带空白也能命中「Alpha Tech」）
	ind = get("?industry=" + url.QueryEscape("  alpha TECH "))
	require.Equal(t, []float64{4}, ind.ids)
	require.EqualValues(t, 1, ind.total)

	// 4) 无匹配行业：空列表、total=0，胶囊仍全量（不会因为空结果把筛选栏清掉）
	ind = get("?industry=" + url.QueryEscape("不存在的行业"))
	require.Empty(t, ind.ids)
	require.EqualValues(t, 0, ind.total)
	require.Len(t, ind.industries, 3)

	// 5) 与 q 叠加：q=环保 + 行业=环保设备 → 命中丙；q=环保 + 行业=工业除尘 → 0
	ind = get("?q=" + url.QueryEscape("环保") + "&industry=" + url.QueryEscape("环保设备"))
	require.Equal(t, []float64{3}, ind.ids)
	require.EqualValues(t, 1, ind.total)
	ind = get("?q=" + url.QueryEscape("环保") + "&industry=" + url.QueryEscape("工业除尘"))
	require.Empty(t, ind.ids)
	require.EqualValues(t, 0, ind.total)

	// 6) 行业筛选 + 分页：total 是行业命中数，按页切分、hasMore 正确
	ind = get("?industry=" + url.QueryEscape("工业除尘") + "&page=2&size=1")
	require.Equal(t, []float64{2}, ind.ids)
	require.EqualValues(t, 2, ind.total)
	require.False(t, ind.hasMore, "第 2 页（共 2 条、每页 1 条）不应再 hasMore")
}
