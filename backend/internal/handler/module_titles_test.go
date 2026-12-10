package handler

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// 三模块标题（0076）：显示开关缺省 true、名称缺省空串，改名后公开接口下发新名。
// 守的是「后台保存成功、小程序却永远读不到」这类半接线静默故障。

func TestModuleTitlesRoundTrip(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	// 缺省逐字等于写死默认名：三个开关开、三个名称空串
	_, body := c.do("GET", "/api/admin/home-layout", nil, adminToken)
	require.EqualValues(t, 0, body["code"])
	data := body["data"].(map[string]interface{})
	for _, k := range []string{"showIntroTitle", "showAchievementTitle", "showServiceTitle"} {
		require.EqualValues(t, true, data[k], "缺省 %s 必须为 true", k)
	}
	for _, k := range []string{"introTitle", "achievementTitle", "serviceTitle"} {
		require.EqualValues(t, "", data[k], "缺省 %s 必须为空串", k)
	}
	_, body = c.do("GET", "/api/home-layout", nil, "")
	for _, k := range []string{"showIntroTitle", "showAchievementTitle", "showServiceTitle"} {
		require.EqualValues(t, true, body[k], "公开缺省 %s 必须为 true", k)
	}

	// 改名 + 关显示：两端都要读回
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"showIntroTitle":       false,
		"showAchievementTitle": false,
		"showServiceTitle":     false,
		"introTitle":           "企业简介",
		"achievementTitle":     "经典案例",
		"serviceTitle":         "服务项目",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])

	for _, ep := range []struct {
		name string
		path string
		tok  string
	}{{"admin", "/api/admin/home-layout", adminToken}, {"public", "/api/home-layout", ""}} {
		_, body = c.do("GET", ep.path, nil, ep.tok)
		got := body
		if ep.name == "admin" {
			got = body["data"].(map[string]interface{})
		}
		require.EqualValues(t, false, got["showIntroTitle"], "%s 回读 showIntroTitle", ep.name)
		require.EqualValues(t, false, got["showAchievementTitle"], "%s 回读 showAchievementTitle", ep.name)
		require.EqualValues(t, false, got["showServiceTitle"], "%s 回读 showServiceTitle", ep.name)
		require.EqualValues(t, "企业简介", got["introTitle"], "%s 回读 introTitle", ep.name)
		require.EqualValues(t, "经典案例", got["achievementTitle"], "%s 回读 achievementTitle", ep.name)
		require.EqualValues(t, "服务项目", got["serviceTitle"], "%s 回读 serviceTitle", ep.name)
	}
}

func TestModuleTitleNormalize(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	long := strings.Repeat("标", 40)
	_, body := c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"introTitle":       "  客户案例  ",
		"achievementTitle": long,
		"serviceTitle":     "   ",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	data := body["data"].(map[string]interface{})
	require.EqualValues(t, "客户案例", data["introTitle"], "首尾空白要 trim")
	require.EqualValues(t, strings.Repeat("标", 32), data["achievementTitle"], "超长按 rune 截断到 32")
	require.EqualValues(t, "", data["serviceTitle"], "纯空白归一成空串=回落默认名")
}

// 指针语义：风格页只提交两轴时不能把客户关掉的标题重新打开、或抹掉已改的名字。
func TestModuleTitlesPointerSemantics(t *testing.T) {
	r := setupSQLiteEngine(t)
	c := newTestClient(r, t)
	adminToken := loginAdmin(t, c)

	_, body := c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"showServiceTitle": false, "serviceTitle": "我的服务",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("PUT", "/api/admin/home-layout", map[string]interface{}{
		"styleId": "ink",
	}, adminToken)
	require.EqualValues(t, 0, body["code"])
	_, body = c.do("GET", "/api/admin/home-layout", nil, adminToken)
	data := body["data"].(map[string]interface{})
	require.EqualValues(t, false, data["showServiceTitle"], "只改风格不能把关掉的标题重新打开")
	require.EqualValues(t, "我的服务", data["serviceTitle"], "只改风格不能抹掉已改的名字")
}

// 静态守门：三处端点（admin GET/PUT、公开 GET）都要接上 6 个字段。
func TestModuleTitlesAllEndpointsWired(t *testing.T) {
	content, err := os.ReadFile("content.go")
	require.NoError(t, err)
	public, err := os.ReadFile("handler.go")
	require.NoError(t, err)
	for _, field := range []string{
		"showIntroTitle", "showAchievementTitle", "showServiceTitle",
		"introTitle", "achievementTitle", "serviceTitle",
	} {
		require.Contains(t, string(content), `"`+field+`"`, "content.go 缺 "+field)
		require.Contains(t, string(public), `"`+field+`"`, "handler.go 缺 "+field)
	}
	for _, col := range []string{
		"show_intro_title", "show_achievement_title", "show_service_title",
		"intro_title", "achievement_title", "service_title",
	} {
		require.Contains(t, string(content), `upd["`+col+`"]`, "PUT 写库缺 "+col)
	}
}

// 真机踩坑：演示租户 seed 建的 HomeLayout 行没带三个开关，bool 无 gorm default tag
// 时零值被照常写入 false，导致三个标题全隐藏、运营后台看正常但小程序全没了。
// 静态守门：所有「带字段的 HomeLayout 建行点」都必须显式给三个 true。
// 空结构 `model.HomeLayout{}`（AutoMigrate / 迁移计划里的类型引用）不算建行，跳过。
func TestModuleTitlesAllCreateSitesDefaultTrue(t *testing.T) {
	root := filepath.Join("..") // backend/internal
	var sites []string
	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if info.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		b, e := os.ReadFile(path)
		if e != nil {
			return e
		}
		text := string(b)
		const needle = "model.HomeLayout{"
		for {
			off := strings.Index(text, needle)
			if off < 0 {
				break
			}
			start := off + len(needle)
			// 空结构 `model.HomeLayout{}`（AutoMigrate / 迁移计划的类型引用）不算建行。
			lim := 4
			if len(text)-start < lim {
				lim = len(text) - start
			}
			after := strings.TrimLeft(text[start:start+lim], " \t\r\n")
			next := strings.Index(text[start:], needle)
			end := len(text)
			if next >= 0 {
				end = start + next
			}
			seg := text[start:end]
			if !strings.HasPrefix(after, "}") {
				sites = append(sites, path)
				for _, flag := range []string{"ShowIntroTitle", "ShowAchievementTitle", "ShowServiceTitle"} {
					require.Contains(t, seg, flag+": true",
						"建行点 %s 缺 %s: true（bool 无 default tag，漏写即写库 false 把标题藏掉）", path, flag)
				}
			}
			text = text[end:] // 推进到下一段，避免相对偏移累积
		}
		return nil
	})
	require.NoError(t, err)
	// 至少盯住三处已知建行点：admin PUT 新建、演示 seed、新公司注册。
	require.GreaterOrEqual(t, len(sites), 3, "应至少扫到 3 处带字段的 HomeLayout 建行点")
}
