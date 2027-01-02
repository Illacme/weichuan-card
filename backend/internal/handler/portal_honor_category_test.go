package handler

// 0121 企业门户页「资质荣誉」区块的分类配置（company_infos.portal_honor_category_id）：
//   - 0 = 自动识别（端上按分类名含「资质 / 荣誉」关键词回落，0120 行为，缺省零回归）；
//   - -1 = 关闭；>0 = 指定本企业业绩分类 ID（后台「企业门面」下拉选择）；
//   - /api/admin/company-info 指针语义：nil = 不写保持原值；>0 必须是本企业已存在的
//     业绩分类（防串企业、防悬空 ID），< -1 整单拒绝；
//   - 配置随 /api/team.company 下发（企业门户页主接口，不多一次请求）。

import (
	"testing"

	"weichuan/internal/model"
	"weichuan/internal/setting"

	"github.com/stretchr/testify/require"
)

func TestPortalHonorCategoryConfig(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	admin := loginAdmin(t, c)
	require.NoError(t, setting.Init(db))
	t.Cleanup(func() { require.NoError(t, setting.Upsert(setting.KeyPublicCacheVersion, "1")) })

	// 建一个 1 号企业的业绩分类（后台真实链路：POST /api/admin/categories）
	_, body := c.do("POST", "/api/admin/categories", map[string]interface{}{"name": "资质荣誉"}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	var cat model.AchievementCategory
	require.NoError(t, db.First(&cat, "company_id = ? AND name = ?", 1, "资质荣誉").Error)

	// 再建一家别家企业的分类，用于校验「>0 必须是本企业分类」
	otherCat := model.AchievementCategory{CompanyID: 2, Name: "别家分类", Enabled: true, Sort: 1}
	require.NoError(t, db.Create(&otherCat).Error)

	teamHonorID := func() int64 {
		t.Helper()
		_, b := c.do("GET", "/api/team", nil, "")
		require.EqualValues(t, 0, b["code"], "%v", b)
		comp := b["company"].(map[string]interface{})
		v, ok := comp["portalHonorCategoryID"]
		require.True(t, ok, "/api/team.company 应下发 portalHonorCategoryID：%v", comp)
		n, _ := v.(float64)
		return int64(n)
	}
	adminHonorID := func() int64 {
		t.Helper()
		_, b := c.do("GET", "/api/admin/company-info", nil, admin)
		require.EqualValues(t, 0, b["code"], "%v", b)
		return int64(b["data"].(map[string]interface{})["portalHonorCategoryID"].(float64))
	}

	// 1) 缺省 0 = 自动识别：后台回显与 /api/team.company 都是 0，0120 行为零回归
	require.EqualValues(t, 0, adminHonorID(), "缺省应为 0（自动识别）")
	require.EqualValues(t, 0, teamHonorID(), "/api/team.company 缺省应为 0")

	// 2) 指定本企业分类：写入成功、两个出口都回显，保存后递增公开缓存版本
	baseCV := setting.GetInt(setting.KeyPublicCacheVersion, 1)
	_, body = c.do("PUT", "/api/admin/company-info", map[string]interface{}{
		"fullName": "廊坊市朗汇机电设备有限公司", "shortName": "朗汇机电",
		"portalHonorCategoryID": cat.ID,
	}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	data := body["data"].(map[string]interface{})
	require.EqualValues(t, cat.ID, data["portalHonorCategoryID"], "保存回包应带回分类 ID")
	require.EqualValues(t, baseCV+1, setting.GetInt(setting.KeyPublicCacheVersion, 1),
		"保存公司信息后应递增公开缓存版本")
	require.EqualValues(t, cat.ID, adminHonorID())
	require.EqualValues(t, cat.ID, teamHonorID(), "/api/team.company 应下发指定分类 ID")

	// 3) 只提交公司信息基础字段（不传 portalHonorCategoryID）：不得清空已选分类
	_, body = c.do("PUT", "/api/admin/company-info", map[string]interface{}{
		"fullName": "廊坊市朗汇机电设备有限公司", "shortName": "朗汇机电",
		"address": "上海市某路 1 号", "tel": "021-12345678", "logo": "",
	}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	require.EqualValues(t, cat.ID, adminHonorID(), "未提交时必须保持原值（指针语义）")
	require.EqualValues(t, cat.ID, teamHonorID())

	// 4) -1 = 关闭、0 = 回到自动识别，两档都能存进去
	_, body = c.do("PUT", "/api/admin/company-info", map[string]interface{}{
		"fullName": "廊坊市朗汇机电设备有限公司", "portalHonorCategoryID": -1,
	}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	require.EqualValues(t, -1, adminHonorID(), "-1 应表示关闭")
	require.EqualValues(t, -1, teamHonorID())
	_, body = c.do("PUT", "/api/admin/company-info", map[string]interface{}{
		"fullName": "廊坊市朗汇机电设备有限公司", "portalHonorCategoryID": 0,
	}, admin)
	require.EqualValues(t, 0, body["code"], "%v", body)
	require.EqualValues(t, 0, adminHonorID(), "0 应回到自动识别")

	// 5) 非法值整单拒绝且不落库：不存在的分类 ID / 别家企业的分类 / < -1
	reject := func(v int64, want string) {
		t.Helper()
		_, b := c.do("PUT", "/api/admin/company-info", map[string]interface{}{
			"fullName": "廊坊市朗汇机电设备有限公司", "portalHonorCategoryID": v,
		}, admin)
		require.EqualValues(t, 1, b["code"], "值 %d 应被拒：%v", v, b)
		require.Equal(t, want, b["msg"])
		require.EqualValues(t, 0, adminHonorID(), "被拒的保存不得改动已存值")
	}
	reject(999999, "资质荣誉分类不存在或已删除，请重新选择")
	reject(otherCat.ID, "资质荣誉分类不存在或已删除，请重新选择") // 别家企业的分类
	reject(-5, "资质荣誉分类配置不合法")
}
