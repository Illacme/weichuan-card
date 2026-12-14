package assets

import (
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// 开源素材库是编译期内嵌的（go:embed），随二进制分发，部署时不需要额外挂载目录。
// 这组测试守的是三件事：
// 1) 清单与文件真的对得上（gen_library.py 生成后忘拷文件，线上就是一片裂图）；
// 2) 分页/过滤的边界不会把越界下标喂给切片（panic 在这里比 500 更难查）；
// 3) 路径读取不会被 ".." 穿越到 embed 根之外。

// TestManifestFilesExist 清单里每一条的 File/Thumb 都必须真能读到。
// 这条比任何字段断言都值钱：素材是脚本生成的，清单先落盘、文件后拷贝，
// 中间任何一步漏了，前端拿到的就是 404。
func TestManifestFilesExist(t *testing.T) {
	m, err := Load()
	require.NoError(t, err)
	require.NotEmpty(t, m.Items)

	for _, it := range m.Items {
		require.NotEmpty(t, it.ID)
		require.NotEmpty(t, it.File, "素材 %s 缺 file", it.ID)

		data, err := ReadFile(it.File)
		require.NoError(t, err, "素材 %s 的文件读不到：%s", it.ID, it.File)
		require.NotEmpty(t, data, "素材 %s 的文件是空的：%s", it.ID, it.File)

		if it.Thumb != "" {
			_, err = ReadFile(it.Thumb)
			require.NoError(t, err, "素材 %s 的缩略图读不到：%s", it.ID, it.Thumb)
		}
	}
}

// 分类与调性都在清单里声明过：前端 tab 是按这两个列表渲染的，
// 出现清单外的 category/style 会让素材「消失在所有筛选里」。
func TestItemsReferenceDeclaredTaxonomy(t *testing.T) {
	m, err := Load()
	require.NoError(t, err)

	cats := map[string]bool{}
	for _, c := range m.Categories {
		cats[c.Key] = true
	}
	styles := map[string]bool{}
	for _, s := range m.Styles {
		styles[s.Key] = true
	}
	require.NotEmpty(t, cats)
	require.NotEmpty(t, styles)

	for _, it := range m.Items {
		require.True(t, cats[it.Category], "素材 %s 的分类 %q 未在 categories 中声明", it.ID, it.Category)
		require.True(t, styles[it.Style], "素材 %s 的调性 %q 未在 styles 中声明", it.ID, it.Style)
	}
}

// 清单只解析一次并缓存：素材选择器会被频繁打开，重复解析 JSON 纯属浪费。
func TestLoadCachesManifest(t *testing.T) {
	m1, err := Load()
	require.NoError(t, err)
	m2, err := Load()
	require.NoError(t, err)
	require.Same(t, m1, m2)
}

func TestFindHitAndMiss(t *testing.T) {
	m, err := Load()
	require.NoError(t, err)

	got, err := Find(m.Items[0].ID)
	require.NoError(t, err)
	require.Equal(t, m.Items[0].ID, got.ID)

	_, err = Find("no-such-asset")
	require.Error(t, err)
	require.Contains(t, err.Error(), "素材不存在")
}

// ---- 分页边界 ----

// Page<1 / Size<1 走安全缺省，而不是把负下标喂给切片（那是 panic，不是 500）
func TestListAppliesDefaultPagingForInvalidInput(t *testing.T) {
	r := List(Query{Page: 0, Size: 0})

	require.Equal(t, 1, r.Page)
	require.Equal(t, DefaultPageSize, r.Size)
	require.LessOrEqual(t, len(r.Items), DefaultPageSize)
	require.NotNil(t, r.Items, "空结果也要是空切片，nil 会被序列化成 null")
}

func TestListCapsPageSize(t *testing.T) {
	r := List(Query{Page: 1, Size: 9999})

	require.Equal(t, MaxPageSize, r.Size)
	require.LessOrEqual(t, len(r.Items), MaxPageSize)
}

// 页码越界要夹到最后一页，而不是返回空列表（前端会以为「没有素材」）
func TestListClampsOutOfRangePage(t *testing.T) {
	r := List(Query{Page: 100000, Size: 1})

	require.Equal(t, r.Pages, r.Page)
	require.NotEmpty(t, r.Items)
}

func TestListPageCount(t *testing.T) {
	m, err := Load()
	require.NoError(t, err)

	const size = 5
	r := List(Query{Page: 1, Size: size})
	require.Equal(t, len(m.Items), r.Total)

	want := len(m.Items) / size
	if len(m.Items)%size != 0 {
		want++
	}
	require.Equal(t, want, r.Pages)

	// 最后一页的条数
	last := List(Query{Page: r.Pages, Size: size})
	require.Equal(t, r.Total-(r.Pages-1)*size, len(last.Items))
}

// ---- 过滤 ----

func TestListFiltersByCategory(t *testing.T) {
	m, err := Load()
	require.NoError(t, err)
	cat := m.Items[0].Category

	r := List(Query{Page: 1, Size: MaxPageSize, Type: cat})
	require.NotEmpty(t, r.Items)
	for _, it := range r.Items {
		require.Equal(t, cat, it.Category)
	}

	// 换个不存在的分类：空结果但结构完整
	empty := List(Query{Type: "no-such-category"})
	require.Equal(t, 0, empty.Total)
	require.Equal(t, 0, empty.Pages)
	require.Empty(t, empty.Items)
	require.NotNil(t, empty.Items)
}

func TestListFiltersByStyle(t *testing.T) {
	m, err := Load()
	require.NoError(t, err)
	style := m.Items[0].Style

	r := List(Query{Page: 1, Size: MaxPageSize, Style: style})
	require.NotEmpty(t, r.Items)
	for _, it := range r.Items {
		require.Equal(t, style, it.Style)
	}
}

// 关键字同时匹配名称与标签，大小写不敏感，前后空格要吃掉
func TestListKeywordMatchesNameAndTags(t *testing.T) {
	m, err := Load()
	require.NoError(t, err)
	target := m.Items[0]

	byName := List(Query{Page: 1, Size: MaxPageSize, Keyword: strings.ToUpper(target.Name)})
	require.NotEmpty(t, byName.Items, "关键字应按大小写不敏感命中名称")

	if len(target.Tags) > 0 {
		byTag := List(Query{Page: 1, Size: MaxPageSize, Keyword: "  " + target.Tags[0] + "  "})
		require.NotEmpty(t, byTag.Items, "关键字应命中标签，且忽略首尾空格")
	}

	none := List(Query{Keyword: "zzz-不存在的关键字-zzz"})
	require.Equal(t, 0, none.Total)
}

// Keywords 是并集语义（任一命中即保留），与 Keyword 的 AND 关系也是契约的一部分。
//
// 用两个**互不重叠**的标签量：如果实现退化成「拼成一个字符串查」或「只取第一个」，
// 并集条数会立刻对不上——而这类退化在界面上只表现为「少了几张图」，没人会报错。
func TestListKeywordsIsUnion(t *testing.T) {
	// Load 一次只为确认清单可用（List 内部也会 Load）；不复用它的 items，
	// 期望值全部从「独立查一次 Keyword」推出，不拿被测的过滤逻辑当尺子。
	_, err := Load()
	require.NoError(t, err)

	countWith := func(kw string) int {
		return List(Query{Page: 1, Size: MaxPageSize, Type: "icon", Keyword: kw}).Total
	}
	a, b := "工程", "交通"
	na, nb := countWith(a), countWith(b)
	require.Greater(t, na, 0, "量尺自检：%q 在图标里应有命中", a)
	require.Greater(t, nb, 0, "量尺自检：%q 在图标里应有命中", b)

	both := List(Query{Page: 1, Size: MaxPageSize, Type: "icon", Keywords: []string{a, b}})
	require.Equal(t, na+nb, both.Total, "两个不重叠标签的并集应等于各自条数之和")

	// 每个结果必须至少命中一个关键词（不是把整个图标库倒出来）
	for _, it := range both.Items {
		hit := strings.Contains(it.Name, a) || strings.Contains(it.Name, b)
		for _, tg := range it.Tags {
			hit = hit || strings.Contains(tg, a) || strings.Contains(tg, b)
		}
		require.True(t, hit, "%q 两个关键词都不沾", it.Name)
	}

	// 归一：空串不算关键词（否则空串是任意字符串的子串，会把全部素材都放进来）
	withBlank := List(Query{Page: 1, Size: MaxPageSize, Type: "icon", Keywords: []string{"", "  ", a}})
	require.Equal(t, na, withBlank.Total, "空串应被丢掉，只剩 %q 的命中数", a)

	// 与 Keyword 是 AND：名称/标签要同时满足两个条件
	andBoth := List(Query{Page: 1, Size: MaxPageSize, Type: "icon", Keyword: a, Keywords: []string{b}})
	require.Equal(t, 0, andBoth.Total, "%q 与 %q 在同一素材上不并存，AND 结果应为 0", a, b)

	// Keywords 全为空 = 不过滤（这是 List 的既有语义）。推荐端点必须自己拦住空关键词，
	// 否则「包没给关键词」会被当成「推荐整个图标库」。
	noFilter := List(Query{Page: 1, Size: MaxPageSize, Type: "icon", Keywords: []string{"", " "}})
	require.Equal(t, countWith(""), noFilter.Total, "全空关键词等于不过滤——调用方负责避免这种调用")
}

// styleCounts 必须先排除 style 自身的影响，否则用户选中「简约」后，
// 其它调性的计数全变 0，前端会把它们全部隐藏——等于选一次就锁死在一个调性里。
func TestStyleCountsIgnoreSelectedStyle(t *testing.T) {
	m, err := Load()
	require.NoError(t, err)
	require.NotEmpty(t, m.Styles)

	base := List(Query{Page: 1, Size: MaxPageSize})
	require.Len(t, base.StyleCounts, len(m.Styles))

	style := m.Styles[0].Key
	filtered := List(Query{Page: 1, Size: MaxPageSize, Style: style})

	require.Equal(t, base.StyleCounts, filtered.StyleCounts, "选中调性不应改变各调性的计数")

	// 顺序与 manifest.styles 一致（前端按这个顺序渲染 tab）
	for i, s := range m.Styles {
		require.Equal(t, s.Key, filtered.StyleCounts[i].Key)
		require.Equal(t, s.Name, filtered.StyleCounts[i].Name)
	}
}

// styleCounts 的计数要和该调性实际能查到的条数对得上
func TestStyleCountsMatchActualTotals(t *testing.T) {
	all := List(Query{Page: 1, Size: 1})
	for _, sc := range all.StyleCounts {
		r := List(Query{Page: 1, Size: 1, Style: sc.Key})
		require.Equal(t, sc.Count, r.Total, "调性 %s 的计数与实际条数不一致", sc.Key)
	}
}

// ---- ContentType ----

func TestContentType(t *testing.T) {
	cases := map[string]string{
		"a/b/icon.png":   "image/png",
		"cover.jpg":      "image/jpeg",
		"cover.JPEG":     "image/jpeg",
		"x.webp":         "image/webp",
		"x.gif":          "image/gif",
		"weird.pdf":      "application/octet-stream",
		"no-extension":   "application/octet-stream",
		"dir.d/name.svg": "application/octet-stream",
		"upper/case.PNG": "image/png",
		"trailing.dot.":  "application/octet-stream",
		"":               "application/octet-stream",
	}
	for rel, want := range cases {
		require.Equal(t, want, ContentType(rel), "ContentType(%q)", rel)
	}
}

// ---- ReadFile 的路径安全 ----

// 这里锁的是**行为契约**：embed 根之外的文件一律读不到，且返回的是
// fs.ErrNotExist（调用方据此回 404，而不是 500）。
//
// 实测结论（故意摘掉 ReadFile 里那行 `strings.Contains(rel, "..")` 后本测试仍通过）：
// io/fs 本身就拒绝含 ".." 的路径，那行显式判断只是「快速失败 + 意图明确」，
// 不是安全边界。别把它当成唯一的防线，也别以为删掉它测试会红。
func TestReadFileRejectsTraversal(t *testing.T) {
	for _, rel := range []string{"", "../assets.go", "icons/../../etc/passwd", "..", "a/../../b"} {
		_, err := ReadFile(rel)
		require.ErrorIs(t, err, os.ErrNotExist, "路径 %q 必须被拒绝", rel)
	}
}

// 前导斜杠要归一：调用方可能直接透传以 / 开头的 URL 路径
func TestReadFileAcceptsLeadingSlash(t *testing.T) {
	m, err := Load()
	require.NoError(t, err)
	target := m.Items[0]

	withSlash, err := ReadFile("/" + target.File)
	require.NoError(t, err)
	plain, err := ReadFile(target.File)
	require.NoError(t, err)
	require.Equal(t, plain, withSlash)
}

// 清单文件本身也在 embed 里（Load 依赖它，这里额外确认版本号有效）
func TestManifestVersion(t *testing.T) {
	m, err := Load()
	require.NoError(t, err)
	require.Greater(t, m.Version, 0)
	require.NotEmpty(t, m.Categories)
}

// revision 只跟海报 + 背景池有关：改一个图标不该让端上把 110 张海报缓存全判失效。
// 生成脚本调整条目顺序也不该重下，所以同时钉住「无关项不变」和「顺序无关」。
func TestPosterAssetRev(t *testing.T) {
	base := &Manifest{Items: []Item{
		{ID: "poster-a", Category: "poster", Thumb: "thumbs/posters/a.jpg"},
		{ID: "bg-a", Category: "background", Thumb: "thumbs/backgrounds/a.jpg"},
		{ID: "icon-a", Category: "icon", Thumb: "icons/a.png"},
	}}
	rev := posterAssetRev(base)
	require.Len(t, rev, 16)
	require.NotEmpty(t, rev)

	// 无关分类新增 / 改名 / 全局 Version 变化，都不影响 revision
	other := &Manifest{Version: base.Version + 1, Items: append([]Item{}, base.Items...)}
	other.Items[2].ID = "icon-b"
	other.Items = append(other.Items, Item{ID: "cover-x", Category: "cover", Thumb: "thumbs/covers/x.jpg"})
	require.Equal(t, rev, posterAssetRev(other), "图标/封面变化不应重下海报缓存")

	// 清单顺序变化也不影响
	reordered := &Manifest{Items: []Item{base.Items[2], base.Items[1], base.Items[0]}}
	require.Equal(t, rev, posterAssetRev(reordered), "revision 应与清单顺序无关")

	// 海报缩略图换图 / 背景池增减，必须让 revision 变化
	changed := &Manifest{Items: append([]Item{}, base.Items...)}
	changed.Items[0].Thumb = "thumbs/posters/a-v2.jpg"
	require.NotEqual(t, rev, posterAssetRev(changed), "海报换图必须让缓存失效")

	removed := &Manifest{Items: []Item{base.Items[0], base.Items[2]}}
	require.NotEqual(t, rev, posterAssetRev(removed), "背景池变化必须让缓存失效")
}

// 「每日换一张」按 (dayOfYear-1) % 池长 选图。池长若与 365 或 366 有公约数，
// 一年只能轮到 池长/gcd 张——用户看到同一张反复出现，但不会有任何报错。
// 新增背景素材时这条守门先把这种静默退化拦下来（75 与 365 公约数 5 → 只轮 15 张）。
func TestDailyBackgroundPoolCoprimeWithYear(t *testing.T) {
	m, err := Load()
	require.NoError(t, err)

	n := 0
	for _, it := range m.Items {
		if it.Category == "background" {
			n++
		}
	}
	require.GreaterOrEqual(t, n, 60, "纯背景池不能退化成小池")

	gcd := func(a, b int) int {
		for b != 0 {
			a, b = b, a%b
		}
		return a
	}
	require.Equal(t, 1, gcd(n, 365), "池长 %d 与平年不互质，一年只能轮到 %d 张", n, n/gcd(n, 365))
	require.Equal(t, 1, gcd(n, 366), "池长 %d 与闰年不互质，一年只能轮到 %d 张", n, n/gcd(n, 366))
}
