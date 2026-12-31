package handler

import (
	"io/ioutil"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestPosterFontSubsetEndpoint(t *testing.T) {
	root := t.TempDir()
	require.NoError(t, os.MkdirAll(filepath.Join(root, "scripts"), 0755))
	// 用假脚本模拟 Python 子集器：把收到的参数写进目标文件，便于验证调用与缓存
	fake := "import sys\nopen(sys.argv[3], 'w').write(sys.argv[1] + '|' + sys.argv[2])\n"
	require.NoError(t, ioutil.WriteFile(filepath.Join(root, "scripts", "subset_poster_font.py"), []byte(fake), 0755))

	gin.SetMode(gin.TestMode)
	r := gin.New()
	RegisterPosterFont(r, root)
	get := func(target string) *httptest.ResponseRecorder {
		req, _ := http.NewRequest(http.MethodGet, target, nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	// 不支持的档位一律拒绝
	require.Contains(t, get("/api/public/poster-font-subset?family=evil&text=hello").Body.String(), `"code":1`)
	// 超长文本拒绝
	require.Contains(t, get("/api/public/poster-font-subset?family=kai&text="+strings.Repeat("张", posterSubsetMaxRunes+1)).Body.String(), `"code":1`)

	// 正常请求：返回 family 与 /poster-fonts/<hash>.woff，且文件确实落盘
	w := get("/api/public/poster-font-subset?family=kai&text=" + url.QueryEscape("张伟，销售总监"))
	require.Contains(t, w.Body.String(), `"code":0`)
	require.Contains(t, w.Body.String(), `"family":"WcPosterKai"`)
	require.Contains(t, w.Body.String(), `"path":"/poster-fonts/`)
	start := strings.Index(w.Body.String(), `"path":"`)
	rest := w.Body.String()[start+len(`"path":"`):]
	path := rest[:strings.Index(rest, `"`)]
	data, err := ioutil.ReadFile(filepath.Join(root, "data", "poster-fonts", strings.TrimPrefix(path, posterSubsetURLPrefix)))
	require.NoError(t, err)
	require.Contains(t, string(data), "kai|张伟，销售总监")

	// 相同字符集（不同顺序 / 重复字）命中同一缓存
	require.Equal(t, subsetKey("fangsong", "张伟销售"), subsetKey("fangsong", "销售张伟张"))
	w2 := get("/api/public/poster-font-subset?family=fangsong&text=" + url.QueryEscape("张伟销售"))
	require.Contains(t, w2.Body.String(), `"family":"WcPosterFangSong"`)
	// 缓存命中：同一文本第二次请求不重新跑脚本
	before, err := ioutil.ReadFile(filepath.Join(root, "data", "poster-fonts", subsetKey("fangsong", "张伟销售")+".woff"))
	require.NoError(t, err)
	get("/api/public/poster-font-subset?family=fangsong&text=" + url.QueryEscape("张伟销售"))
	after, err := ioutil.ReadFile(filepath.Join(root, "data", "poster-fonts", subsetKey("fangsong", "张伟销售")+".woff"))
	require.NoError(t, err)
	require.Equal(t, before, after)

	// 雅黑档走开源 Droid Sans Fallback 子集，与黑体 / 系统默认区分
	w3 := get("/api/public/poster-font-subset?family=yahei&text=" + url.QueryEscape("机电安装"))
	require.Contains(t, w3.Body.String(), `"code":0`)
	require.Contains(t, w3.Body.String(), `"family":"WcPosterYaHei"`)
	ydata, err := ioutil.ReadFile(filepath.Join(root, "data", "poster-fonts", subsetKey("yahei", "机电安装")+".woff"))
	require.NoError(t, err)
	require.Contains(t, string(ydata), "yahei|机电安装")

	// 得意黑 / 圆体 / 毛笔楷 / 行书：新增开源子集同样走白名单并改写保留字体名
	for _, tc := range []struct{ family, custom string }{
		{PosterFontSmiley, "WcPosterSmiley"},
		{PosterFontRound, "WcPosterRound"},
		{PosterFontMaShan, "WcPosterMaShan"},
		{PosterFontZhiMang, "WcPosterZhiMang"},
	} {
		w := get("/api/public/poster-font-subset?family=" + tc.family + "&text=" + url.QueryEscape("张伟机电"))
		require.Contains(t, w.Body.String(), `"code":0`)
		require.Contains(t, w.Body.String(), `"family":"`+tc.custom+`"`)
		data, err := ioutil.ReadFile(filepath.Join(root, "data", "poster-fonts", subsetKey(tc.family, "张伟机电")+".woff"))
		require.NoError(t, err)
		require.Contains(t, string(data), tc.family+"|张伟机电")
	}
}
