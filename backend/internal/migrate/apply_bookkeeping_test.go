package migrate

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/gorm"

	"weichuan/internal/dbopen"
)

// 记账逻辑用 SQLite + 临时 migrations 目录覆盖：把 WEICHUAN_MIGRATIONS_DIR 指向
// 一个自制目录，就不必依赖真实 MySQL 也能验证「只应用未记录的 / 失败不记录 /
// 幂等重放」这三条——生产（MySQL）走的是同一段代码，锁与方言差异只在
// isMySQL 两个分支里，由 CI 的 MySQL parity 用例（TestMySQLMigrations）兜住。

func newTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, _, err := dbopen.Open(filepath.Join(t.TempDir(), "migrate.db"))
	require.NoError(t, err)
	return db
}

// writeMigrations 在临时目录里写入若干迁移文件，并把环境变量指过去。
func writeMigrations(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, sql := range files {
		require.NoError(t, os.WriteFile(filepath.Join(dir, name), []byte(sql), 0o600))
	}
	t.Setenv("WEICHUAN_MIGRATIONS_DIR", dir)
	return dir
}

func recordedVersions(t *testing.T, db *gorm.DB) []string {
	t.Helper()
	var vs []string
	require.NoError(t, db.Raw("SELECT version FROM "+migrationsTable+" ORDER BY version").Scan(&vs).Error)
	return vs
}

// 记账的核心承诺：已应用过的迁移不重放；新增文件只应用增量。
func TestApplyRecordsVersionsAndAppliesOnlyPending(t *testing.T) {
	db := newTestDB(t)
	dir := writeMigrations(t, map[string]string{
		"0001_a.sql": "CREATE TABLE t1 (id INTEGER PRIMARY KEY);",
		"0002_b.sql": "CREATE TABLE t2 (id INTEGER PRIMARY KEY);",
	})

	applied, err := ApplyWithReport(db)
	require.NoError(t, err)
	require.Equal(t, []string{"0001_a.sql", "0002_b.sql"}, applied, "首次应应用全部且按文件顺序")
	require.Equal(t, []string{"0001_a.sql", "0002_b.sql"}, recordedVersions(t, db))
	require.True(t, db.Migrator().HasTable("t1"))
	require.True(t, db.Migrator().HasTable("t2"))

	// 第二次：无待应用迁移，applied 为空且不再执行（若重放，CREATE TABLE 会报重复）
	applied2, err := ApplyWithReport(db)
	require.NoError(t, err)
	require.Empty(t, applied2, "已记录的迁移不应被重放")

	// 增量：只应用新文件
	require.NoError(t, os.WriteFile(filepath.Join(dir, "0003_c.sql"),
		[]byte("CREATE TABLE t3 (id INTEGER PRIMARY KEY);"), 0o600))
	applied3, err := ApplyWithReport(db)
	require.NoError(t, err)
	require.Equal(t, []string{"0003_c.sql"}, applied3, "只应应用新增的那一个")
	require.True(t, db.Migrator().HasTable("t3"))
}

// 迁移失败时绝不能把版本记成已应用：否则下次启动会跳过它，留下一个
// 「表结构对不上、却没人知道」的静默缺口（与 P0「不报错的失败更贵」同源）。
func TestApplyFailureIsNotRecorded(t *testing.T) {
	db := newTestDB(t)
	dir := writeMigrations(t, map[string]string{
		"0001_ok.sql":    "CREATE TABLE t1 (id INTEGER PRIMARY KEY);",
		"0002_bad.sql":   "CREATE TABLE t2 (id INTEGER PRIMARY KEY);\nTHIS IS NOT SQL;",
		"0003_after.sql": "CREATE TABLE t3 (id INTEGER PRIMARY KEY);",
	})

	_, err := ApplyWithReport(db)
	require.Error(t, err, "非法 SQL 必须报错")
	require.Contains(t, err.Error(), "0002_bad.sql")
	require.Equal(t, []string{"0001_ok.sql"}, recordedVersions(t, db),
		"失败的迁移不得记账，且后续文件应中止（避免跳过顺序依赖）")
	require.False(t, db.Migrator().HasTable("t3"), "失败后不应继续应用后面的迁移")

	// 修好后重跑：从失败处继续，而不是当作已应用跳过去
	require.NoError(t, os.WriteFile(filepath.Join(dir, "0002_bad.sql"),
		[]byte("CREATE TABLE t2 (id INTEGER PRIMARY KEY);"), 0o600))
	applied, err := ApplyWithReport(db)
	require.NoError(t, err)
	require.Equal(t, []string{"0002_bad.sql", "0003_after.sql"}, applied)
	require.True(t, db.Migrator().HasTable("t2"))
	require.True(t, db.Migrator().HasTable("t3"))
}

// 存量库接管：表已存在（如 compose initdb.d 已建好）时重放会报重复，
// 这类错误必须忽略并补记版本——否则每次启动都失败，升级就永远推不动。
func TestApplyToleratesPreexistingSchema(t *testing.T) {
	db := newTestDB(t)
	require.NoError(t, db.Exec("CREATE TABLE t1 (id INTEGER PRIMARY KEY)").Error)

	writeMigrations(t, map[string]string{
		"0001_a.sql": "CREATE TABLE t1 (id INTEGER PRIMARY KEY);", // 无 IF NOT EXISTS
	})

	applied, err := ApplyWithReport(db)
	require.NoError(t, err, "已存在的对象应被忽略（Duplicate / already exists）")
	require.Equal(t, []string{"0001_a.sql"}, applied)
	require.Equal(t, []string{"0001_a.sql"}, recordedVersions(t, db))
}

// 记账表的 applied_at 应写入实际时间（用注入的 nowFunc 断言，不依赖真实时钟）。
func TestRecordVersionStoresAppliedAt(t *testing.T) {
	db := newTestDB(t)
	writeMigrations(t, map[string]string{
		"0001_a.sql": "CREATE TABLE t1 (id INTEGER PRIMARY KEY);",
	})
	want := time.Date(2026, 10, 23, 6, 0, 0, 0, time.UTC)
	orig := nowFunc
	nowFunc = func() time.Time { return want }
	t.Cleanup(func() { nowFunc = orig })

	_, err := ApplyWithReport(db)
	require.NoError(t, err)

	var got time.Time
	require.NoError(t, db.Raw(
		"SELECT applied_at FROM "+migrationsTable+" WHERE version = ?", "0001_a.sql").Scan(&got).Error)
	require.WithinDuration(t, want, got, time.Second)
}

// Apply 是无返回值的包装：行为与 ApplyWithReport 一致（现有调用方不必改）。
func TestApplyWrapsReport(t *testing.T) {
	db := newTestDB(t)
	writeMigrations(t, map[string]string{
		"0001_a.sql": "CREATE TABLE t1 (id INTEGER PRIMARY KEY);",
	})
	require.NoError(t, Apply(db))
	require.NoError(t, Apply(db), "重复 Apply 必须幂等")
}

// 部署包完整性守门（2026-11-03 线上事故）：记账表里有、目录里没有 → 报错。
//
// 事故形态：升级只替换了二进制、没同步 migrations/ 目录。程序对着旧目录
// （全是已记账的文件）得出「数据库已是最新」，运行期才撞 Unknown column，
// 且启动日志没有任何异常——这是「静默失败」的典型。
//
// 两层语义都要钉住：
//  1. 必须报错，且错误里点名缺失的文件与处置办法（否则运维仍然不知道要同步目录）；
//  2. 报错发生在应用任何文件之前——目录不可信时不能拿旧包去改新库。
func TestApplyRejectsIncompleteDeploymentPackage(t *testing.T) {
	db := newTestDB(t)
	dir := writeMigrations(t, map[string]string{
		"0001_a.sql": "CREATE TABLE t1 (id INTEGER PRIMARY KEY);",
	})
	_, err := ApplyWithReport(db)
	require.NoError(t, err)

	// 模拟「新二进制带着新目录来了，但旧目录里的文件丢了」：
	// 换成本版本目录（只有新文件），记账表里仍是 0001。
	require.NoError(t, os.Remove(filepath.Join(dir, "0001_a.sql")))
	require.NoError(t, os.WriteFile(
		filepath.Join(dir, "0002_b.sql"), []byte("CREATE TABLE t2 (id INTEGER PRIMARY KEY);"), 0o600))

	_, err = ApplyWithReport(db)
	require.Error(t, err, "记账表与目录对不上时必须报错，不能静默「已是最新」")
	require.Contains(t, err.Error(), "部署包不完整")
	require.Contains(t, err.Error(), "0001_a.sql", "错误里要点名缺失的文件")
	require.Contains(t, err.Error(), "migrations/ 目录", "错误里要给出处置办法")

	// 守门先于执行：可疑时不能顺手把「看起来待执行」的 0002 应用到库里
	require.False(t, db.Migrator().HasTable("t2"), "守门失败时不应继续应用任何迁移")
	require.Equal(t, []string{"0001_a.sql"}, recordedVersions(t, db), "不得新增记账")

	// 目录补齐后恢复正常：0002 得到应用，0001 不重放
	require.NoError(t, os.WriteFile(
		filepath.Join(dir, "0001_a.sql"), []byte("CREATE TABLE t1 (id INTEGER PRIMARY KEY);"), 0o600))
	applied, err := ApplyWithReport(db)
	require.NoError(t, err)
	require.Equal(t, []string{"0002_b.sql"}, applied)
}

// missingVersions 是纯函数：目录多出文件不算缺失（那是正常的待应用增量）。
func TestMissingVersions(t *testing.T) {
	done := map[string]bool{"0001_a.sql": true, "0002_b.sql": true}
	require.Empty(t, missingVersions(done, []string{"0001_a.sql", "0002_b.sql", "0003_c.sql"}),
		"目录多出文件是正常的待应用增量，不算缺失")
	require.Equal(t, []string{"0002_b.sql"}, missingVersions(done, []string{"0001_a.sql"}))
	require.Empty(t, missingVersions(map[string]bool{}, []string{"0001_a.sql"}),
		"空记账（首次接管存量库）不算缺失")
}

// TestApplyRejectsDirMissingManifestFile 守门 1 的正面验证：目录缺清单里的文件时
// 必须在**执行任何 SQL 之前**返回错误。
//
// 不用伪造目录，直接把清单临时加一个幽灵文件名——这正是线上形态的反向模拟
// （二进制带着 0035 的清单，磁盘目录里没有它）。注意本用例不设
// WEICHUAN_MIGRATIONS_DIR，因此走真实仓库目录；守门在 run 之前返回，
// 不会把 MySQL 方言迁移应用到 SQLite 上（否则本用例会在别处炸）。
func TestApplyRejectsDirMissingManifestFile(t *testing.T) {
	orig := expectedMigrations
	expectedMigrations = append(append([]string{}, orig...), "9999_ghost.sql")
	t.Cleanup(func() { expectedMigrations = orig })

	_, err := ApplyWithReport(newTestDB(t))
	require.Error(t, err, "目录缺本版本应有的文件时必须报错，不能静默「已是最新」")
	require.Contains(t, err.Error(), "部署包不完整")
	require.Contains(t, err.Error(), "9999_ghost.sql", "错误里要点名缺失的文件")
	require.Contains(t, err.Error(), "migrations/ 目录", "错误里要给出处置办法")
}

// TestIsIgnoredToleratesMySQLMissingDropTarget 钉住 0043 的幂等前提：
// MySQL 8.0 只能用裸 DROP COLUMN，列已不存在时报 1091，必须被当成
// 「已经删过了」跳过，否则「列被手工删掉但版本没记账」的库会永远 FATAL。
//
// 同时守住反面：忽略表不能宽到把语法错误 / 未知列 / 外键占用 / 权限不足
// 一并吞掉——那会把真故障变成静默跳过（与 P0「不报错的失败更贵」同源）。
func TestIsIgnoredToleratesMySQLMissingDropTarget(t *testing.T) {
	// 真实 MySQL 8.0.46 的错误文本（docker wc-mysql-ci 上复现过）
	missing := errors.New("Error 1091 (42000): Can't DROP 'template_id'; check that column/key exists")
	require.True(t, isIgnored(missing), "1091 必须被忽略，否则 0043 无法幂等重放")
	require.Contains(t, ignoredErrs, "Can't DROP",
		"忽略规则必须显式写在 ignoredErrs 里，不能靠某个驱动恰好不报错")

	for _, tc := range []struct{ name, msg string }{
		{"1064 语法错误（0043 事故本体）", "Error 1064 (42000): You have an error in your SQL syntax; near 'IF EXISTS template_id'"},
		{"1054 查询未知列", "Error 1054 (42S22): Unknown column 'template_id' in 'field list'"},
		{"1553 外键占用", "Error 1553 (HY000): Cannot drop index 'idx_x': needed in a foreign key constraint"},
		{"1142 权限不足", "Error 1142 (42000): ALTER command denied to user 'x'@'localhost'"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			require.False(t, isIgnored(errors.New(tc.msg)),
				"真故障不能被当成幂等跳过：%s", tc.name)
		})
	}
}

// TestMySQLApplyFileDropMissingColumnIsIdempotent 用真实 MySQL 8.0 验证
// 「同一份裸 DROP 连跑两次不报错」，而不是只靠字符串匹配自证。
// 未设 TEST_MYSQL_DSN 时跳过；CI 的 MySQL service 与本地 parity 都会跑。
func TestMySQLApplyFileDropMissingColumnIsIdempotent(t *testing.T) {
	dsn := os.Getenv("TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("set TEST_MYSQL_DSN to run MySQL DROP idempotency check")
	}
	db, err := gorm.Open(mysql.Open(dsn), &gorm.Config{})
	require.NoError(t, err)

	const table = "t_migrate_drop_probe"
	require.NoError(t, db.Exec("DROP TABLE IF EXISTS "+table).Error)
	require.NoError(t, db.Exec("CREATE TABLE "+table+
		" (id INT PRIMARY KEY, gone VARCHAR(8))").Error)
	t.Cleanup(func() {
		// 清理失败不影响断言结果（parity 库每次会 TRUNCATE 全库），只留痕不判错
		if err := db.Exec("DROP TABLE IF EXISTS " + table).Error; err != nil {
			t.Logf("[WARN] 清理探针表失败（不影响本用例）：%v", err)
		}
	})

	dir := t.TempDir()
	name := "0001_drop.sql"
	require.NoError(t, os.WriteFile(filepath.Join(dir, name),
		[]byte("ALTER TABLE "+table+" DROP COLUMN gone;"), 0o600))

	require.NoError(t, applyFile(db, dir, name), "第一次：列还在，应正常删除")
	assertProbeColumnGone(t, db, table)

	require.NoError(t, applyFile(db, dir, name),
		"第二次：列已不存在，MySQL 报 1091 必须被忽略，否则 0043 应急会一直 FATAL")
	assertProbeColumnGone(t, db, table)
}

func assertProbeColumnGone(t *testing.T, db *gorm.DB, table string) {
	t.Helper()
	var cnt int64
	require.NoError(t, db.Raw(
		"SELECT COUNT(*) FROM information_schema.columns "+
			"WHERE table_schema = DATABASE() AND table_name = ? AND column_name = 'gone'",
		table,
	).Scan(&cnt).Error)
	require.Zero(t, cnt, "探针列应已被 DROP")
}

// TestMigration0068RejectsNonEmptyStatEvents：0068 加 NOT NULL 无默认值的两列，
// 只能在空埋点表上执行。非空表必须 fail-fast，不能依赖 MySQL sql_mode 去猜
// 是会报错还是默填空串——后者会让新聚合把空串当成一个访客/会话。
func TestMigration0068RejectsNonEmptyStatEvents(t *testing.T) {
	db := newTestDB(t)
	require.NoError(t, db.Exec(`CREATE TABLE stat_events (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		staff_id INTEGER NOT NULL,
		event_type VARCHAR(16) NOT NULL,
		stat_date DATE NOT NULL
	)`).Error)
	require.NoError(t, db.Exec(
		"INSERT INTO stat_events (staff_id, event_type, stat_date) VALUES (1, 'visit', '2026-11-29')",
	).Error)

	dir := t.TempDir()
	name := "0068_stat_visitor_session.sql"
	require.NoError(t, os.WriteFile(filepath.Join(dir, name),
		[]byte("ALTER TABLE stat_events ADD COLUMN probe INTEGER;"), 0o600))

	err := applyFile(db, dir, name)
	require.Error(t, err)
	require.Contains(t, err.Error(), "只能在空埋点表上执行")
	require.NotContains(t, err.Error(), "probe", "前置检查应在执行 DDL 之前拦下")

	var n int64
	require.NoError(t, db.Raw("SELECT COUNT(*) FROM pragma_table_info('stat_events') WHERE name = 'probe'").Scan(&n).Error)
	require.Zero(t, n, "被拒的迁移不应留下半截列")
}

// TestMigration0068AllowsEmptyStatEvents：空表必须放行，避免把正常全新安装挡住。
func TestMigration0068AllowsEmptyStatEvents(t *testing.T) {
	db := newTestDB(t)
	require.NoError(t, db.Exec(`CREATE TABLE stat_events (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		staff_id INTEGER NOT NULL,
		event_type VARCHAR(16) NOT NULL,
		stat_date DATE NOT NULL
	)`).Error)

	dir := t.TempDir()
	name := "0068_stat_visitor_session.sql"
	require.NoError(t, os.WriteFile(filepath.Join(dir, name),
		[]byte("ALTER TABLE stat_events ADD COLUMN probe INTEGER;"), 0o600))
	require.NoError(t, applyFile(db, dir, name))

	var n int64
	require.NoError(t, db.Raw("SELECT COUNT(*) FROM pragma_table_info('stat_events') WHERE name = 'probe'").Scan(&n).Error)
	require.EqualValues(t, 1, n)
}
