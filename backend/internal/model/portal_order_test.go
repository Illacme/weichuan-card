package model

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestNormalizePortalOrder(t *testing.T) {
	// 空串 = 恢复默认
	got, err := NormalizePortalOrder("")
	require.NoError(t, err)
	require.Equal(t, "", got)

	got, err = NormalizePortalOrder("   ")
	require.NoError(t, err)
	require.Equal(t, "", got)

	// 合法全排列归一化
	got, err = NormalizePortalOrder(`["showcase","honors","intro","staff"]`)
	require.NoError(t, err)
	require.Equal(t, `["showcase","honors","intro","staff"]`, got)

	// 非法输入一律拒绝，不静默回落
	for _, bad := range []string{
		`[]`,
		`["intro","honors","showcase"]`,
		`["intro","intro","showcase","staff"]`,
		`["intro","honors","showcase","unknown"]`,
		`["intro","honors","showcase","staff","extra"]`,
		`not-json`,
		`{}`,
	} {
		_, err := NormalizePortalOrder(bad)
		require.ErrorIs(t, err, ErrInvalidPortalOrder, "bad=%s", bad)
	}
}

func TestResolvePortalBlocks(t *testing.T) {
	require.Equal(t, DefaultPortalBlocks, ResolvePortalBlocks(""))
	require.Equal(t, DefaultPortalBlocks, ResolvePortalBlocks(`bad-json`))
	require.Equal(t, DefaultPortalBlocks, ResolvePortalBlocks(`["intro"]`))
	require.Equal(t, DefaultPortalBlocks, ResolvePortalBlocks(`["intro","intro","showcase","staff"]`))
	require.Equal(t,
		[]string{"staff", "showcase", "honors", "intro"},
		ResolvePortalBlocks(`["staff","showcase","honors","intro"]`),
	)
	// 返回值不共享底层数组，避免调用方改到默认值
	b := ResolvePortalBlocks("")
	b[0] = "staff"
	require.Equal(t, "intro", DefaultPortalBlocks[0])
}
