package handler

// 业绩分类「启用开关」（0081）的接口用例。
//
// 这组守的是「逐分类停用 = 整组隐藏」这条规则的两个方向：
//   - 停用后：分类从公开接口消失（首页分类墙与「更多案例」分类条同源），
//     其下案例不进精选 / 不进列表 / 按分类查空、详情直链按下架；
//   - 后台仍列得出停用项、PUT 不传 enabled 不会把它悄悄重新启用（否则运营
//     改个名字分类就自己回来了）。
//
// 静默失败风险：这些分支错了不会报错，只会让访客看到不该看的（或看不到该看的）。

import (
	"fmt"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// createCategoryViaAPI 走接口建分类，返回其 id 与出参。
func createCategoryViaAPI(t *testing.T, c *testClient, tok string, body map[string]interface{}) (int64, map[string]interface{}) {
	t.Helper()
	_, resp := c.do("POST", "/api/admin/categories", body, tok)
	require.EqualValues(t, 0, resp["code"], "建分类应成功：%v", resp["msg"])
	data := resp["data"].(map[string]interface{})
	return int64(data["id"].(float64)), data
}

func TestCategoryCreateEnabledDefaultsTrue(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	tok := loginAdmin(t, plat)

	// 1. 不传 enabled = 缺省启用。绑 model 的旧写法这里会落成 false（零值），
	//    不报错但新分类一建出来就是停用、首页看不到。
	id, data := createCategoryViaAPI(t, plat, tok, map[string]interface{}{"name": "未表态分类", "sort": 1})
	require.Equal(t, true, data["enabled"], "没传 enabled 必须缺省启用")
	var row model.AchievementCategory
	require.NoError(t, db.First(&row, "id = ?", id).Error)
	require.True(t, row.Enabled, "库里也必须是启用，不能只是出参好看")

	// 2. 明确传 false：新建即停用，必须如实存进库（模型刻意没有 default:true tag，
	//    否则 GORM 会把 false 当零值省略、被数据库 DEFAULT 1 覆盖）。
	id2, data2 := createCategoryViaAPI(t, plat, tok, map[string]interface{}{
		"name": "新建即停用分类", "sort": 2, "enabled": false,
	})
	require.Equal(t, false, data2["enabled"])
	var row2 model.AchievementCategory
	require.NoError(t, db.First(&row2, "id = ?", id2).Error)
	require.False(t, row2.Enabled, "明确停用必须落库 false")

	// 3. 后台列表仍列出停用项，并带回 enabled 供开关回显——否则停掉就找不回来。
	_, resp := plat.doWithCookie("GET", "/api/admin/categories", nil)
	require.EqualValues(t, 0, resp["code"])
	list := resp["data"].([]interface{})
	require.Len(t, list, 2)
	flags := map[string]bool{}
	for _, raw := range list {
		m := raw.(map[string]interface{})
		flags[m["name"].(string)] = m["enabled"].(bool)
	}
	require.Equal(t, map[string]bool{"未表态分类": true, "新建即停用分类": false}, flags)
}

func TestCategoryUpdateEnabledRoundTrip(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	tok := loginAdmin(t, plat)

	id, _ := createCategoryViaAPI(t, plat, tok, map[string]interface{}{"name": "开关往返分类", "sort": 1})
	put := func(body map[string]interface{}) {
		t.Helper()
		_, resp := plat.do("PUT", fmt.Sprintf("/api/admin/categories/%d", id), body, tok)
		require.EqualValues(t, 0, resp["code"], "更新应成功：%v", resp["msg"])
	}
	enabledOf := func() bool {
		t.Helper()
		var row model.AchievementCategory
		require.NoError(t, db.First(&row, "id = ?", id).Error)
		return row.Enabled
	}

	// 关掉：必须走 map 更新才能存进 false（结构体 Updates 会把 false 当没填跳过）
	put(map[string]interface{}{"name": "开关往返分类", "sort": 1, "enabled": false})
	require.False(t, enabledOf(), "停用必须落库")

	// 不带 enabled 的更新（老调用方 / 只改名字）：不得把停用悄悄改回启用
	put(map[string]interface{}{"name": "改了个名", "sort": 1})
	require.False(t, enabledOf(), "没传 enabled 不应改动启用状态")

	// 重新启用
	put(map[string]interface{}{"name": "改了个名", "sort": 1, "enabled": true})
	require.True(t, enabledOf(), "重新启用必须落库")
}

func TestCategoryDisabledHidesWholeGroup(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	plat := newTestClient(r, t)
	tok := loginAdmin(t, plat)
	pub := newTestClient(r, t)

	catA, _ := createCategoryViaAPI(t, plat, tok, map[string]interface{}{"name": "分类甲", "sort": 1})
	catB, _ := createCategoryViaAPI(t, plat, tok, map[string]interface{}{"name": "分类乙", "sort": 2})

	// 案例：甲的精选 + 甲的普通 + 乙的普通
	mk := func(name string, cat int64, featured bool) model.ProjectCase {
		t.Helper()
		p := model.ProjectCase{
			CompanyID: 1, CategoryID: cat, Name: name, Enabled: true, IsHomeFeatured: featured,
		}
		require.NoError(t, db.Create(&p).Error)
		return p
	}
	aFeat := mk("甲的精选", catA, true)
	aPlain := mk("甲的普通", catA, false)
	bPlain := mk("乙的普通", catB, false)

	catNames := func() []string {
		t.Helper()
		_, body := pub.do("GET", "/api/achievements", nil, "")
		require.EqualValues(t, 0, body["code"])
		var out []string
		for _, raw := range body["categories"].([]interface{}) {
			out = append(out, raw.(map[string]interface{})["name"].(string))
		}
		return out
	}
	featNames := func() []string {
		t.Helper()
		_, body := pub.do("GET", "/api/achievements", nil, "")
		var out []string
		for _, raw := range body["featured"].([]interface{}) {
			out = append(out, raw.(map[string]interface{})["name"].(string))
		}
		return out
	}
	projectNames := func(query string) []string {
		t.Helper()
		_, body := pub.do("GET", "/api/projects"+query, nil, "")
		require.EqualValues(t, 0, body["code"])
		var out []string
		for _, raw := range body["data"].([]interface{}) {
			out = append(out, raw.(map[string]interface{})["name"].(string))
		}
		return out
	}

	// 停用前：全都在
	require.ElementsMatch(t, []string{"分类甲", "分类乙"}, catNames())
	require.Equal(t, []string{"甲的精选"}, featNames())
	require.ElementsMatch(t, []string{"甲的精选", "甲的普通", "乙的普通"}, projectNames(""))

	// 停用分类甲
	_, resp := plat.do("PUT", fmt.Sprintf("/api/admin/categories/%d", catA), map[string]interface{}{
		"name": "分类甲", "sort": 1, "enabled": false,
	}, tok)
	require.EqualValues(t, 0, resp["code"], "%v", resp["msg"])

	require.Equal(t, []string{"分类乙"}, catNames(), "停用分类不能出现在分类列表（首页墙与更多案例分类条同源）")
	require.Empty(t, featNames(), "停用分类下的案例不能再出现在首页精选")
	require.Equal(t, []string{"乙的普通"}, projectNames(""), "「全部案例」里不能出现停用分类的案例")
	require.Empty(t, projectNames(fmt.Sprintf("?categoryId=%d", catA)), "按停用分类查询应为空")

	// 详情直链：停用分类下的案例按下架处理（与下架案例同一出口）
	_, resp = pub.do("GET", fmt.Sprintf("/api/projects/%d", aFeat.ID), nil, "")
	require.EqualValues(t, 1, resp["code"], "停用分类的案例详情应视为已下架")
	_, resp = pub.do("GET", fmt.Sprintf("/api/projects/%d", aPlain.ID), nil, "")
	require.EqualValues(t, 1, resp["code"], "停用分类的普通案例详情同样下架")
	// 对照：正常分类的案例详情仍可打开（证明不是详情接口整体坏了）
	_, resp = pub.do("GET", fmt.Sprintf("/api/projects/%d", bPlain.ID), nil, "")
	require.EqualValues(t, 0, resp["code"], "乙的案例应正常可看：%v", resp["msg"])

	// 后台列表照常含停用分类（否则停掉找不回来）
	_, resp = plat.doWithCookie("GET", "/api/admin/categories", nil)
	require.Len(t, resp["data"].([]interface{}), 2)

	// 重新启用：全部恢复
	_, resp = plat.do("PUT", fmt.Sprintf("/api/admin/categories/%d", catA), map[string]interface{}{
		"name": "分类甲", "sort": 1, "enabled": true,
	}, tok)
	require.EqualValues(t, 0, resp["code"])
	require.ElementsMatch(t, []string{"分类甲", "分类乙"}, catNames())
	require.Equal(t, []string{"甲的精选"}, featNames())
	require.ElementsMatch(t, []string{"甲的精选", "甲的普通", "乙的普通"}, projectNames(""))
	_, resp = pub.do("GET", fmt.Sprintf("/api/projects/%d", aFeat.ID), nil, "")
	require.EqualValues(t, 0, resp["code"])
}
