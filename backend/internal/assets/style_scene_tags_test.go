package assets

// 封面/海报「风格场景词」守门。
//
// gen_library.py 给 cover/poster 打两类标签：通用行业词（全库）+ 按调性分组的
// 风格场景词（每档一组）。行业包的 coverKeywords/posterKeywords 用这些词推荐，
// 所以「一个词只落一个调性」是区分度的前提：一旦两档调性共用一词，包配这个词
// 就会把两种风格一起推出来，推荐位串味、区分度归零——而界面上一切都正常，
// 没人会怀疑。这里在 go test 里钉住分组互斥，不依赖 Python 环境。
//
// 分组表在本测试里独立写死，不读 gen_library.py 的常量、也不读 manifest 的
// 派生字段当尺子（不拿被测对象自证）。改词组必须同时改这里 + 重出 manifest，
// 两处对不上就会红。

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// sceneGroups 是真值：调性 key → 该调性的风格场景词。与 gen_library.py
// 的 STYLE_SCENE_TAGS 对齐；每组两词、组间互不重叠。
var sceneGroups = map[string][]string{
	"clean":  {"专业", "科技"},
	"nature": {"民生", "健康"},
	"luxury": {"高端", "尊贵"},
	"soft":   {"生活", "美学"},
	"vivid":  {"营销", "活力"},
}

var genericIndustryTags = []string{"商务", "企业", "服务"}

func hasTag(tags []string, want string) bool {
	for _, t := range tags {
		if t == want {
			return true
		}
	}
	return false
}

// cover/poster 全集，分类过滤后才是推荐命中面（图标上也调性词，但不能混进来判定）。
func coverPoster() []Item {
	out := make([]Item, 0)
	for _, cat := range []string{"cover", "poster"} {
		out = append(out, All(cat)...)
	}
	return out
}

// TestGenericIndustryTagsCoverAll 通用行业词必须打满每一张封面/海报：
// 包若想「任何行业都能用」就配它，命中面必须覆盖全库，否则会出现漏网素材。
func TestGenericIndustryTagsCoverAll(t *testing.T) {
	items := coverPoster()
	require.NotEmpty(t, items, "量尺自检：封面海报不能为空，否则全覆盖断言恒真")
	for _, tag := range genericIndustryTags {
		for _, it := range items {
			require.True(t, hasTag(it.Tags, tag),
				"通用词 %q 必须打在每张封面/海报上，%s(%s) 缺失", tag, it.Name, it.ID)
		}
	}
}

// TestStyleSceneTagsAreExclusive 每个风格场景词只落在一个调性的封面/海报上，
// 且该调性的每张素材都带齐本组两词。
//
// 双向断言：
//   - 正向：词只能出现在它所属的调性（串味 → 区分度归零）；
//   - 反向：该调性每张素材都得带这个词（只打部分 → 包配词推荐不满、行为飘忽）。
func TestStyleSceneTagsAreExclusive(t *testing.T) {
	items := coverPoster()
	require.NotEmpty(t, items, "量尺自检：封面海报不能为空")

	// 量尺自检：每组词非空、组间不重复，否则「词只落一个调性」恒真。
	seenWord := map[string]string{}
	for style, words := range sceneGroups {
		require.NotEmpty(t, words, "调性 %s 必须有风格词", style)
		for _, w := range words {
			prev, dup := seenWord[w]
			require.False(t, dup, "风格词 %q 同时登记在 %s 和 %s，区分度归零", w, prev, style)
			seenWord[w] = style
		}
	}

	for style, words := range sceneGroups {
		groupItems := 0
		for _, it := range items {
			if it.Style != style {
				continue
			}
			groupItems++
			for _, w := range words {
				require.True(t, hasTag(it.Tags, w),
					"调性 %s 的 %s(%s) 缺本组风格词 %q", style, it.Name, it.ID, w)
			}
		}
		require.Greater(t, groupItems, 0, "调性 %s 必须有封面/海报素材，否则该组推荐位恒空", style)
	}

	// 反向扫描：任一素材上出现的风格词，其调性必须等于该词登记的调性。
	for _, it := range items {
		for w, ownerStyle := range seenWord {
			if hasTag(it.Tags, w) {
				require.Equal(t, ownerStyle, it.Style,
					"风格词 %q 落在 %s(%s，调性 %s) 上，应只在 %s", w, it.Name, it.ID, it.Style, ownerStyle)
			}
		}
	}
}
