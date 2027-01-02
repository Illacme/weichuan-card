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

	// 合法五键全排列归一化
	got, err := NormalizePortalOrder(`["showcase","projects","honors","intro","staff"]`)
	require.ErrorIs(t, err, ErrInvalidPortalOrder, "0127 起不再接受四键 showcase 旧值")
	got, err = NormalizePortalOrder(`["projects","honors","showcase","staff","intro"]`)
	require.ErrorIs(t, err, ErrInvalidPortalOrder, "showcase 不是合法 key")

	got, err = NormalizePortalOrder(`["services","projects","honors","intro","staff"]`)
	require.NoError(t, err)
	require.Equal(t, `["services","projects","honors","intro","staff"]`, got)

	// 非法输入一律拒绝，不静默回落
	for _, bad := range []string{
		`[]`,
		`["intro","honors","projects","services"]`,
		`["intro","intro","projects","services","staff"]`,
		`["intro","honors","projects","services","unknown"]`,
		`["intro","honors","projects","services","staff","extra"]`,
		`not-json`,
		`{}`,
	} {
		_, err := NormalizePortalOrder(bad)
		require.ErrorIs(t, err, ErrInvalidPortalOrder, "bad=%s", bad)
	}
}

func TestResolvePortalBlocks(t *testing.T) {
	wantDefault := []string{"intro", "honors", "projects", "services", "staff"}
	require.Equal(t, wantDefault, ResolvePortalBlocks(""))
	require.Equal(t, wantDefault, ResolvePortalBlocks(`bad-json`))
	require.Equal(t, wantDefault, ResolvePortalBlocks(`["intro"]`))
	require.Equal(t, wantDefault, ResolvePortalBlocks(`["intro","intro","projects","services","staff"]`))
	require.Equal(t,
		[]string{"staff", "services", "projects", "honors", "intro"},
		ResolvePortalBlocks(`["staff","services","projects","honors","intro"]`),
	)

	// 0126 四键旧值原位展开 showcase，不丢企业已选顺序
	require.Equal(t,
		[]string{"projects", "services", "honors", "intro", "staff"},
		ResolvePortalBlocks(`["showcase","honors","intro","staff"]`),
	)
	require.Equal(t,
		[]string{"intro", "honors", "staff", "projects", "services"},
		ResolvePortalBlocks(`["intro","honors","staff","showcase"]`),
	)
	require.Equal(t, wantDefault, ResolvePortalBlocks(`["showcase","showcase","intro","staff"]`))

	// 返回值不共享底层数组，避免调用方改到默认值
	b := ResolvePortalBlocks("")
	b[0] = "staff"
	require.Equal(t, "intro", DefaultPortalBlocks[0])
}
