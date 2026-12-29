package migrate

// 迁移目录守门测试：全新库走顶层纯净基线；记账版本在目录里缺失时 fail-closed。
// 已删除「老库 flat 迁移自动切换到 history/」的历史兼容路径——所有在役部署
// 都使用 migrations/history/ 增量目录，无需再保留双形态判定。

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
)

// writeDir 在给定目录写文件（自动建父目录）。
func writeDir(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, sql := range files {
		p := filepath.Join(dir, name)
		require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
		require.NoError(t, os.WriteFile(p, []byte(sql), 0o600))
	}
}

// 全新库：记账为空，顶层纯净基线正常应用，不受 history 影响。
func TestFreshDBUsesTopLevelBaseline(t *testing.T) {
	t.Setenv(envMigrationsDir, "")
	db := newTestDB(t)
	dir := t.TempDir()
	writeDir(t, dir, map[string]string{
		"0001_init.sql": "CREATE TABLE pure (id INTEGER PRIMARY KEY);",
	})
	writeDir(t, filepath.Join(dir, "history"), map[string]string{
		"0001_init.sql": "CREATE TABLE old1 (id INTEGER PRIMARY KEY);",
	})

	applied, err := applyFromDir(db, dir)
	require.NoError(t, err)
	require.Equal(t, []string{"0001_init.sql"}, applied)
	require.True(t, db.Migrator().HasTable("pure"), "全新库应建顶层纯净基线")
	require.False(t, db.Migrator().HasTable("old1"), "全新库不应碰 history")
}

// fail-closed：记账里有目录不认识的版本时，必须拒绝启动，不能猜。
func TestUnknownAppliedVersionFailsClosed(t *testing.T) {
	t.Setenv(envMigrationsDir, "")
	db := newTestDB(t)
	dir := t.TempDir()
	writeDir(t, dir, map[string]string{
		"0001_init.sql": "CREATE TABLE pure (id INTEGER PRIMARY KEY);",
	})
	_, err := appliedVersions(db)
	require.NoError(t, err)
	require.NoError(t, recordVersion(db, "0005_future.sql"))

	_, err = applyFromDir(db, dir)
	require.Error(t, err, "目录补不齐已记账版本时必须 fail-closed")
	require.Contains(t, err.Error(), "部署包不完整")
}
