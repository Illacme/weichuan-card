package handler

// 行业包详情的推荐素材缩略图守门。
//
// 包里原本只有 coverKeywords / posterKeywords 三个词，运营看不到实际图。
// 这层出参必须与企业素材选择器共用同一份关键词解析，否则会出现
// 「包详情写着专业/科技、素材弹窗却推荐生活/美学」的静默错位。

import (
	"testing"

	"github.com/stretchr/testify/require"

	"weichuan/internal/assets"
	"weichuan/internal/industrypack"
)

func TestPackViewExposesRecommendedAssetThumbs(t *testing.T) {
	p, err := industrypack.Get("engineering-electrical")
	require.NoError(t, err)

	v := toPackView(p)
	require.Len(t, v.RecommendedAssets, 3, "icon/cover/poster 三组恒存在")
	byCategory := make(map[string]packRecommendedGroupView, 3)
	for _, g := range v.RecommendedAssets {
		byCategory[g.Category] = g
		require.Equal(t, packAssetKeywords(p.Code, g.Category), g.Keywords,
			"包详情的关键词必须与企业素材选择器同源")
		require.LessOrEqual(t, len(g.Items), RecommendIconLimit, "推荐位一次不超过一屏两排")
	}

	for _, category := range []string{"icon", "cover", "poster"} {
		g := byCategory[category]
		require.NotEmpty(t, g.Items, "%s 组应有真实推荐素材", category)
		for _, it := range g.Items {
			item, findErr := assets.Find(it.ID)
			require.NoError(t, findErr, "%s 组推荐素材 %q 不存在", category, it.ID)
			require.Equal(t, item.Name, it.Name, "缩略图名要与素材库同源")
			require.Equal(t, item.Thumb, it.Thumb, "缩略图路径要与素材库同源")
		}
	}

	// 企业侧视图是同一份内容逐字段拷过去，不能只在平台侧有图。
	require.Equal(t, v.RecommendedAssets, toTenantPackView(p).RecommendedAssets)
}

func TestPackViewRecommendedAssetsEmptyForNoKeywords(t *testing.T) {
	v := toPackView(&industrypack.Pack{Code: "no-keywords-pack"})
	require.Len(t, v.RecommendedAssets, 3)
	for _, g := range v.RecommendedAssets {
		require.Empty(t, g.Keywords)
		require.Empty(t, g.Items)
	}
}
