package main

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// 写库必须显式 --yes：生产库上误敲一次 apply 的代价远大于多打一个参数。
// --dry-run 只是换了个写法跑 plan，不该被这个保护挡住。
func TestParseFlagsApplyGuard(t *testing.T) {
	_, err := parseFlags("apply", []string{"--dsn", "file::memory:?cache=shared"}, true)
	require.Error(t, err)
	require.Contains(t, err.Error(), "--yes")

	f, err := parseFlags("apply", []string{"--dsn", "file::memory:?cache=shared", "--dry-run"}, true)
	require.NoError(t, err)
	require.True(t, f.dryRun)
	require.False(t, f.yes)

	f, err = parseFlags("apply", []string{"--dsn", "file::memory:?cache=shared", "--yes", "--company", "7"}, true)
	require.NoError(t, err)
	require.True(t, f.yes)
	require.EqualValues(t, 7, f.company)
}

func TestParseFlagsRequiresDSN(t *testing.T) {
	_, err := parseFlags("plan", nil, false)
	require.Error(t, err)
	require.Contains(t, err.Error(), "--dsn")
}
