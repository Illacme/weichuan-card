package model

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestNormalizePortalOrder(t *testing.T) {
	// 空串 = 恢复默认
	for _, empty := range []string{"", "   "} {
		got, err := NormalizePortalOrder(empty)
		require.NoError(t, err)
		require.Equal(t, "", got)
	}

	// 合法六键全排列归一化
	got, err := NormalizePortalOrder(`["showcase","projects","honors","intro","staff"]`)
	require.ErrorIs(t, err, ErrInvalidPortalOrder, "0127 起不再接受四键 showcase 旧值")
	got, err = NormalizePortalOrder(`["projects","honors","showcase","staff","intro"]`)
	require.ErrorIs(t, err, ErrInvalidPortalOrder, "showcase 不是合法 key")

	got, err = NormalizePortalOrder(`["services","projects","honors","intro","staff","categories"]`)
	require.NoError(t, err)
	require.Equal(t, `["services","projects","honors","intro","staff","categories"]`, got)
	got, err = NormalizePortalOrder(`["categories","staff","services","projects","honors","intro"]`)
	require.NoError(t, err)
	require.Equal(t, `["categories","staff","services","projects","honors","intro"]`, got)

	// 非法输入一律拒绝，不静默回落
	for _, bad := range []string{
		`[]`,
		`["intro","honors","projects","services","staff"]`, // 0130 起缺 categories
		`["intro","honors","projects","services","staff","extra"]`,
		`["intro","intro","projects","services","staff","categories"]`,
		`["intro","honors","projects","services","unknown","categories"]`,
		`not-json`,
		`{}`,
	} {
		_, err := NormalizePortalOrder(bad)
		require.ErrorIs(t, err, ErrInvalidPortalOrder, "bad=%s", bad)
	}
}

func TestResolvePortalBlocks(t *testing.T) {
	wantDefault := []string{"intro", "honors", "projects", "services", "staff", "categories"}
	require.Equal(t, wantDefault, ResolvePortalBlocks(""))
	require.Equal(t, wantDefault, ResolvePortalBlocks(`bad-json`))
	require.Equal(t, wantDefault, ResolvePortalBlocks(`["intro"]`))
	require.Equal(t, wantDefault, ResolvePortalBlocks(`["intro","intro","projects","services","staff"]`))
	require.Equal(t,
		[]string{"staff", "services", "projects", "honors", "intro", "categories"},
		ResolvePortalBlocks(`["staff","services","projects","honors","intro","categories"]`),
	)
	// 0130：categories 可参与排序，不固定末尾
	require.Equal(t,
		[]string{"categories", "projects", "intro", "honors", "services", "staff"},
		ResolvePortalBlocks(`["categories","projects","intro","honors","services","staff"]`),
	)

	// 0127 五键旧值末尾补 categories（默认关闭，存量渲染零突变）
	require.Equal(t,
		[]string{"staff", "services", "projects", "honors", "intro", "categories"},
		ResolvePortalBlocks(`["staff","services","projects","honors","intro"]`),
	)

	// 0126 四键旧值原位展开 showcase 后补 categories，不丢企业已选顺序
	require.Equal(t,
		[]string{"projects", "services", "honors", "intro", "staff", "categories"},
		ResolvePortalBlocks(`["showcase","honors","intro","staff"]`),
	)
	require.Equal(t,
		[]string{"intro", "honors", "staff", "projects", "services", "categories"},
		ResolvePortalBlocks(`["intro","honors","staff","showcase"]`),
	)
	require.Equal(t, wantDefault, ResolvePortalBlocks(`["showcase","showcase","intro","staff"]`))

	// 返回值不共享底层数组，避免调用方改到默认值
	b := ResolvePortalBlocks("")
	b[0] = "staff"
	require.Equal(t, "intro", DefaultPortalBlocks[0])
}
