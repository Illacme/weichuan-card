package handler

// 朋友圈文案模板（0109）用例：
//   - 企业未配置文案：员工端拿到系统通用模板，后台/公开快照的口径正确；
//   - 后台可编辑文案（严格校验：条数 / 字数 / 去重），老客户端不传文案时保持原值；
//   - 公开快照 /api/poster-prefs 不下发文案（企业物料不对访客公开）；
//   - 行业包升级：老快照没管理过文案时自动采用新包文案；客户改过文案时进冲突
//     保留，可用 adoptFields 的 posterCopywriting 逐项采用。

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	"weichuan/internal/industrypack"
	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

func jsonStrings(t *testing.T, v interface{}) []string {
	t.Helper()
	arr, ok := v.([]interface{})
	require.True(t, ok, "期望 JSON 字符串数组，实际为 %T", v)
	out := make([]string, 0, len(arr))
	for _, it := range arr {
		s, ok := it.(string)
		require.True(t, ok, "数组元素应为字符串，实际为 %T", it)
		out = append(out, s)
	}
	return out
}

func TestPosterCopywritingAdminAndEmployeePayload(t *testing.T) {
	r, db := setupEngineWithDB(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)
	empToken := loginEmployee(t, c)
	staffID := empStaffID(t, db)

	// 未配置：后台回空数组；员工端回系统通用模板；公开快照不含文案字段
	_, body := c.do("GET", "/api/admin/poster-template", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	data := body["data"].(map[string]interface{})
	require.Empty(t, jsonStrings(t, data["copywriting"]), "未配置企业文案时后台应为空数组")

	_, body = c.do("GET", "/api/employee/poster-prefs", nil, empToken)
	require.EqualValues(t, 0, body["code"])
	empData := body["data"].(map[string]interface{})
	require.Equal(t, defaultPosterCopywriting(), jsonStrings(t, empData["copywriting"]),
		"未配置企业文案时员工端回落系统通用模板")

	_, body = c.do("GET", "/api/poster-prefs?staffId="+strconv.FormatInt(staffID, 10), nil, "")
	require.EqualValues(t, 0, body["code"])
	pub := body["data"].(map[string]interface{})
	_, hasCopy := pub["copywriting"]
	require.False(t, hasCopy, "公开快照不得下发企业朋友圈文案")

	// 后台保存文案（带首尾空白会被裁掉）+ 模板
	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout": map[string]interface{}{"template": "center"},
		"copywriting": []string{
			"  文案一：{{company}} {{name}} {{phone}}  ",
			"文案二：欢迎咨询",
			"",
		},
	}, adminToken)
	require.EqualValues(t, 0, body["code"], "保存失败：%v", body["msg"])
	saved := body["data"].(map[string]interface{})
	require.Equal(t, []string{"文案一：{{company}} {{name}} {{phone}}", "文案二：欢迎咨询"},
		jsonStrings(t, saved["copywriting"]), "保存回显应裁掉空白并忽略空行")

	// 员工端立即读到企业文案
	_, body = c.do("GET", "/api/employee/poster-prefs", nil, empToken)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, []string{"文案一：{{company}} {{name}} {{phone}}", "文案二：欢迎咨询"},
		jsonStrings(t, body["data"].(map[string]interface{})["copywriting"]))

	// 校验：超过 5 条 / 超过 80 字 / 重复
	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout":      map[string]interface{}{"template": "center"},
		"copywriting": []string{"一", "二", "三", "四", "五", "六"},
	}, adminToken)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "最多 5 条")

	longText := strings.Repeat("长", 81)
	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout":      map[string]interface{}{"template": "center"},
		"copywriting": []string{longText},
	}, adminToken)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "不能超过 80 字")

	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout":      map[string]interface{}{"template": "center"},
		"copywriting": []string{"重复文案", "重复文案"},
	}, adminToken)
	require.EqualValues(t, 1, body["code"])
	require.Contains(t, body["msg"], "重复")

	// 老客户端不传 copywriting：保持库里的文案不动
	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout": map[string]interface{}{"template": "card"},
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, []string{"文案一：{{company}} {{name}} {{phone}}", "文案二：欢迎咨询"},
		jsonStrings(t, body["data"].(map[string]interface{})["copywriting"]),
		"不传 copywriting 的旧客户端保存不应清空企业文案")

	// 显式传空数组：清空企业文案，员工端回落通用模板
	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout":      map[string]interface{}{"template": "card"},
		"copywriting": []string{},
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.Empty(t, jsonStrings(t, body["data"].(map[string]interface{})["copywriting"]))
	_, body = c.do("GET", "/api/employee/poster-prefs", nil, empToken)
	require.EqualValues(t, 0, body["code"])
	require.Equal(t, defaultPosterCopywriting(), jsonStrings(t, body["data"].(map[string]interface{})["copywriting"]))

	// DELETE 恢复默认同时清空文案
	_, body = c.do("PUT", "/api/admin/poster-template", map[string]interface{}{
		"layout":      map[string]interface{}{"template": "center"},
		"copywriting": []string{"将被清空的文案"},
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("DELETE", "/api/admin/poster-template", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	require.Empty(t, jsonStrings(t, body["data"].(map[string]interface{})["copywriting"]))
	_, body = c.do("GET", "/api/employee/poster-prefs", nil, empToken)
	require.Equal(t, defaultPosterCopywriting(), jsonStrings(t, body["data"].(map[string]interface{})["copywriting"]))
}

func TestPackPosterCopywritingUpgradeAppliesAndRespectsCustomerEdit(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	loginAdmin(t, plat)

	pack, err := industrypack.Get(packCode)
	require.NoError(t, err)
	require.NotNil(t, pack.Poster)
	require.NotEmpty(t, pack.Poster.Copywriting)

	// 企业 A：老快照没有 poster 键（从未被包管理过文案）→ 升级应自动采用新包文案
	cid := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "老版本文案升级企业", "industryPackCode": packCode,
	}))
	legacy := industrypack.BuildSnapshot(pack)
	legacy.Version = "0.9.0"
	legacy.Poster = nil
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid).Updates(map[string]any{
		"industry_pack_version":  "0.9.0",
		"industry_pack_snapshot": mustSnapshotJSON(t, legacy),
	}).Error)
	// 模拟老企业：还没写过文案（列空串），版式也回到内置默认（不算客户改过海报）
	require.NoError(t, db.Where("company_id = ?", cid).Delete(&model.PosterTemplate{}).Error)

	_, body := plat.doWithCookie("POST", "/api/admin/companies/"+strconv.FormatInt(cid, 10)+"/industry-pack/upgrade", nil)
	require.EqualValues(t, 0, body["code"], "升级应成功：%v", body["msg"])
	d := body["data"].(map[string]interface{})
	require.Contains(t, outcomeFields(t, d, "applied"), "posterCopywriting", "老企业没改过文案应采用新包文案")
	require.Contains(t, outcomeFields(t, d, "applied"), "posterTemplate")

	var row model.PosterTemplate
	require.NoError(t, db.Where("company_id = ?", cid).First(&row).Error)
	var gotCopy []string
	require.NoError(t, json.Unmarshal([]byte(row.Copywriting), &gotCopy))
	require.Equal(t, pack.Poster.Copywriting, gotCopy, "升级后企业文案应落库为新包文案")

	// 快照记下了新文案，供下一次升级判断
	var comp model.Company
	require.NoError(t, db.First(&comp, "id = ?", cid).Error)
	snap, err := industrypack.DecodeSnapshot(*comp.IndustryPackSnapshot)
	require.NoError(t, err)
	require.NotNil(t, snap.Poster)
	require.Equal(t, pack.Poster.Copywriting, snap.Poster.Copywriting)

	// 企业 B：客户改过文案，且旧基线是上一版包（文案不同）→ 升级进冲突保留，
	// adoptFields 的 posterCopywriting 可显式采用新包文案。
	cid2 := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "客户改过文案升级企业", "industryPackCode": packCode,
	}))
	prev := industrypack.BuildSnapshot(pack)
	prev.Version = "0.9.0"
	prev.Poster.Copywriting = []string{"旧版本包的老文案"}
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid2).Updates(map[string]any{
		"industry_pack_version":  "0.9.0",
		"industry_pack_snapshot": mustSnapshotJSON(t, prev),
	}).Error)
	customerCopy := encodePosterCopywriting([]string{"客户自己改的朋友圈文案"})
	require.NoError(t, db.Model(&model.PosterTemplate{}).Where("company_id = ?", cid2).
		Updates(map[string]any{"copywriting": customerCopy}).Error)

	// 预览（只读）先确认客户改过的文案进冲突保留，且未写入
	previewPath := "/api/admin/companies/" + strconv.FormatInt(cid2, 10) + "/industry-pack/preview"
	_, body = plat.doWithCookie("POST", previewPath, nil)
	require.EqualValues(t, 0, body["code"], "预览应成功：%v", body["msg"])
	pv := body["data"].(map[string]interface{})
	require.Contains(t, outcomeFields(t, pv, "kept"), "posterCopywriting", "客户改过的文案必须进冲突保留")
	require.NotContains(t, outcomeFields(t, pv, "applied"), "posterCopywriting")
	var row2 model.PosterTemplate
	require.NoError(t, db.Where("company_id = ?", cid2).First(&row2).Error)
	var keptCopy []string
	require.NoError(t, json.Unmarshal([]byte(row2.Copywriting), &keptCopy))
	require.Equal(t, []string{"客户自己改的朋友圈文案"}, keptCopy, "预览不得改动客户文案")

	// 默认升级（不勾选）：保留客户文案
	upgradePath := "/api/admin/companies/" + strconv.FormatInt(cid2, 10) + "/industry-pack/upgrade"
	_, body = plat.doWithCookie("POST", upgradePath, nil)
	require.EqualValues(t, 0, body["code"], "升级应成功：%v", body["msg"])
	d2 := body["data"].(map[string]interface{})
	require.Contains(t, outcomeFields(t, d2, "kept"), "posterCopywriting")
	require.NotContains(t, outcomeFields(t, d2, "applied"), "posterCopywriting")
	require.NoError(t, db.Where("company_id = ?", cid2).First(&row2).Error)
	require.NoError(t, json.Unmarshal([]byte(row2.Copywriting), &keptCopy))
	require.Equal(t, []string{"客户自己改的朋友圈文案"}, keptCopy)

	// 企业 C：同样改过文案，升级时直接勾选采用 → 换成新包文案
	cid3 := openedCompanyID(t, openCompany(t, plat, map[string]interface{}{
		"name": "勾选采用文案升级企业", "industryPackCode": packCode,
	}))
	prev3 := industrypack.BuildSnapshot(pack)
	prev3.Version = "0.9.0"
	prev3.Poster.Copywriting = []string{"旧版本包的老文案"}
	require.NoError(t, db.Model(&model.Company{}).Where("id = ?", cid3).Updates(map[string]any{
		"industry_pack_version":  "0.9.0",
		"industry_pack_snapshot": mustSnapshotJSON(t, prev3),
	}).Error)
	require.NoError(t, db.Model(&model.PosterTemplate{}).Where("company_id = ?", cid3).
		Updates(map[string]any{"copywriting": customerCopy}).Error)
	upgradePath3 := "/api/admin/companies/" + strconv.FormatInt(cid3, 10) + "/industry-pack/upgrade"
	_, body = plat.doWithCookie("POST", upgradePath3, map[string]interface{}{
		"adoptFields": []string{"posterCopywriting"},
	})
	require.EqualValues(t, 0, body["code"], "升级应成功：%v", body["msg"])
	d3 := body["data"].(map[string]interface{})
	require.Contains(t, outcomeFields(t, d3, "applied"), "posterCopywriting")
	require.NotContains(t, outcomeFields(t, d3, "kept"), "posterCopywriting")
	var row3 model.PosterTemplate
	require.NoError(t, db.Where("company_id = ?", cid3).First(&row3).Error)
	var adoptedCopy []string
	require.NoError(t, json.Unmarshal([]byte(row3.Copywriting), &adoptedCopy))
	require.Equal(t, pack.Poster.Copywriting, adoptedCopy, "勾选采用后应换成新包文案")
}
