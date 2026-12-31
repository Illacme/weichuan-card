package handler

import (
	"bytes"
	"fmt"
	"log"
	"regexp"
	"testing"

	"weichuan/internal/model"

	"github.com/stretchr/testify/require"
)

// 读「自己写出去」的 JSON（album / order / 海报布局）时，脏值不能让访客整页打不开，
// 但也不能一声不响地降级：相册消失、模块顺序清空、海报样式不生效，
// 运营只会以为「数据没了」。本文件守的就是「降级 + 留痕」两条同时成立。

func captureLog(t *testing.T, fn func()) string {
	t.Helper()
	var buf bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&buf)
	defer func() {
		log.SetOutput(prev)
		log.SetFlags(log.Flags())
	}()
	fn()
	return buf.String()
}

// 量尺自检：合法 JSON 时保持安静，别把正常路径也刷成 WARN。
func TestDirtyJSONValidStaysQuiet(t *testing.T) {
	out := captureLog(t, func() {
		require.Equal(t, model.FeatDotStyleBar, model.NormalizeFeatDotStyle("bar"))
		// 合法值必须真被解析出来（量尺非空），而不是碰巧等于缺省
		got := decodePosterLayout(`{"template":"card"}`)
		require.Equal(t, PosterTemplateCard, got.Template)
		require.NotEqual(t, DefaultPosterLayout().Template, got.Template)
	})
	require.NotContains(t, out, "解析失败", "合法值不该打 WARN：%q", out)
}

// 海报布局：纯函数，最容易直接验证「回缺省 + 留痕」。
func TestDecodePosterLayoutLogsOnDirtyJSON(t *testing.T) {
	out := captureLog(t, func() {
		require.Equal(t, defaultDecodedLayout(), decodePosterLayout("{not json"))
	})
	require.Contains(t, out, "[POSTER][WARN]", "脏 JSON 必须留痕：%q", out)
	require.Contains(t, out, "缺省布局", "日志要说明降级成什么：%q", out)
}

// 公开案例详情：库里 album 是脏 JSON 时，接口仍要 200 且给出空相册，
// 同时留下带 project id 的 WARN 供排障。
func TestProjectDetailLogsOnDirtyAlbum(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)

	require.NoError(t, db.Create(&model.ProjectCase{
		CompanyID: 1, Name: "脏相册", Album: "{bad json", Enabled: true,
	}).Error)
	var p model.ProjectCase
	require.NoError(t, db.Where("name = ?", "脏相册").First(&p).Error)

	var body map[string]interface{}
	out := captureLog(t, func() {
		_, body = c.do("GET", fmt.Sprintf("/api/projects/%d", p.ID), nil, "")
	})
	require.EqualValues(t, 0, body["code"], "脏相册不能让整页打不开")
	data := body["data"].(map[string]interface{})
	require.Empty(t, data["album"], "降级为空相册")
	require.Contains(t, out, "[PROJECT][WARN]", "必须留痕：%q", out)
	require.Contains(t, out, fmt.Sprintf("project=%d", p.ID), "日志要能定位是哪条案例：%q", out)
}

// admin 案例列表：后台编辑页也不该因为脏相册打不开，同样要留痕。
func TestAdminProjectsLogsOnDirtyAlbum(t *testing.T) {
	r, db := setupSQLiteEngineWithDB(t)
	c := newTestClient(r, t)
	require.NoError(t, db.Create(&model.ProjectCase{
		CompanyID: 1, Name: "后台脏相册", Album: "[broken", Enabled: true,
	}).Error)

	adminToken := loginAdmin(t, c)
	var body map[string]interface{}
	out := captureLog(t, func() {
		_, body = c.do("GET", "/api/admin/projects", nil, adminToken)
	})
	require.EqualValues(t, 0, body["code"])
	require.Contains(t, out, "[CONTENT][WARN]", "后台出参解析失败必须留痕：%q", out)
}

// 静态守门：这几处不许再回到 `_ = json.Unmarshal(...)`，也不许再出现裸的
// `_ = db.Find(...).Error`。逐个文件扫，避免只修一处另一处回退。
func TestDirtyReadsNotSwallowedInSource(t *testing.T) {
	cases := []struct {
		file string
		bad  []string
		good []string
	}{
		{
			"handler.go",
			[]string{`_ = json.Unmarshal([]byte(p.Album)`, `_ = json.Unmarshal([]byte(l.Order)`},
			[]string{`[PROJECT][WARN]`, `[HOME][WARN]`},
		},
		{
			"content.go",
			[]string{`_ = json.Unmarshal([]byte(hl.Order)`, `_ = json.Unmarshal([]byte(p.Album)`},
			[]string{`[CONTENT][WARN] 模块顺序解析失败`, `[CONTENT][WARN] 案例相册解析失败`},
		},
		{
			"storage_profile.go",
			[]string{`_ = db.Find(&storageRows)`, `_ = db.Find(&deliveryRows)`},
			[]string{`[STORAGE][WARN] 读取文件存储配置名失败`, `[STORAGE][WARN] 读取 CDN 分发配置名失败`},
		},
		{"poster.go", []string{`_ = json.Unmarshal([]byte(raw), &p)`}, []string{`[POSTER][WARN] 布局解析失败`}},
	}
	for _, tc := range cases {
		src := string(readHandlerSource(t, tc.file))
		for _, bad := range tc.bad {
			require.NotContains(t, src, bad, tc.file+" 不许再静默吞掉：%s", bad)
		}
		for _, good := range tc.good {
			require.Regexp(t, regexp.QuoteMeta(good), src, tc.file+" 缺少留痕：%s", good)
		}
	}
}
