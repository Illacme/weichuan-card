package setup

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-sql-driver/mysql"
	"github.com/jackc/pgx/v5"
	"gorm.io/gorm"

	"weichuan/internal/auth"
	"weichuan/internal/config"
	"weichuan/internal/dbopen"
	"weichuan/internal/demoseed"
	"weichuan/internal/model"
	"weichuan/internal/pii"
)

// resetInstallState 清掉进程内一次性锁：每个安装用例都应是「全新进程」视角。
// installDone 是包级变量，同包测试可以直接重置（生产路径由进程重启天然重置）。
func resetInstallState(t *testing.T) {
	t.Helper()
	installMu.Lock()
	installDone = false
	installMu.Unlock()
}

// sqliteEnv 准备一套干净的未配置环境：CONFIG_FILE 与 SQLite 数据文件都在临时目录。
// 数据目录先建好——modernc 对「目录不存在」报的是 unable to open database file:
// out of memory，错误信息有误导性，测试里不踩这个坑。
func sqliteEnv(t *testing.T) (cfgPath, dbPath string) {
	t.Helper()
	dir := t.TempDir()
	cfgPath = filepath.Join(dir, "data", "runtime.env")
	dbPath = filepath.Join(dir, "data", "weichuan.db")
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o750); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CONFIG_FILE", cfgPath)
	t.Setenv("DB_DSN", "")
	t.Setenv("JWT_KEY", "")
	t.Setenv("ADMIN_PASS", "")
	t.Setenv("MYSQL_ROOT_PASSWORD", "")
	t.Setenv(pii.KeyEnvVar, "")
	return cfgPath, dbPath
}

// 端到端：SQLite 全流程安装。这是「填好检测正常保存，后面就能顺利登录」的保底用例——
// 库文件、表、超管、配置文件四样都必须真实落地。
func TestInstallSQLiteEndToEnd(t *testing.T) {
	resetInstallState(t)
	cfgPath, dbPath := sqliteEnv(t)

	res, err := Install(InstallReq{
		Engine:     "sqlite",
		SQLitePath: dbPath,
		AdminUser:  "admin",
		AdminPass:  "installer-pass-123",
		AdminPass2: "installer-pass-123",
	})
	if err != nil {
		t.Fatalf("安装失败：%v", err)
	}
	if !res.OK || res.Driver != dbopen.DriverSQLite || !res.Restarted {
		t.Fatalf("安装结果异常：%+v", res)
	}
	if res.DSN == "" || strings.Contains(res.DSN, "installer-pass") {
		t.Fatalf("回显的 DSN 不应含口令：%q", res.DSN)
	}

	// 1) 库文件与表结构
	db, _, err := dbopen.Open("sqlite://" + dbPath)
	if err != nil {
		t.Fatalf("打开装好的库失败：%v", err)
	}
	defer closeDB(db)
	var admins int64
	if err := db.Model(&model.Admin{}).Where("username = ?", "admin").Count(&admins).Error; err != nil {
		t.Fatalf("查询管理员失败：%v", err)
	}
	if admins != 1 {
		t.Fatalf("应种子出 1 个管理员，实际 %d", admins)
	}
	// 登录能校验哈希：SeedAdmin 用的是 HashPassword，这里反查 hash 存在且非明文
	var a model.Admin
	if err := db.Where("username = ?", "admin").First(&a).Error; err != nil {
		t.Fatal(err)
	}
	if a.PasswordHash == "" || a.PasswordHash == "installer-pass-123" {
		t.Fatal("管理员密码必须存哈希，不能是明文")
	}
	// sys_setting 已 seed（后台系统设置的缺省值）
	var settings int64
	if err := db.Table("sys_setting").Count(&settings).Error; err != nil {
		t.Fatalf("sys_setting 应已建表并 seed：%v", err)
	}
	if settings == 0 {
		t.Fatal("sys_setting 不应为空")
	}

	// 2) 配置文件：内容、权限、以及「重启后已配置」的闭环
	data, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatalf("配置文件应已写入：%v", err)
	}
	text := string(data)
	for _, want := range []string{"DB_DSN=sqlite://" + dbPath, "JWT_KEY=", "ADMIN_USER=admin", "ADMIN_PASS=installer-pass-123", "PII_ENC_KEY="} {
		if !strings.Contains(text, want) {
			t.Fatalf("配置文件应包含 %q，实际：\n%s", want, text)
		}
	}
	// PII 密钥必须随安装一起签发，走的是 cmd/server 读取它的同一条路径
	// （config.Resolved）。漏了它，装完重启会直接被启动门槛拒绝——
	// 表现是「刚装好就起不来」，而原因却写在完全不同的地方，最难排查。
	if k := config.Resolved(pii.KeyEnvVar); k == "" {
		t.Fatal("安装应自动生成并写入 PII_ENC_KEY")
	}
	if fi, err := os.Stat(cfgPath); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("配置文件权限应 0600，实际 %v (%v)", fi.Mode().Perm(), err)
	}
	if Unconfigured() {
		t.Fatal("安装完成后必须判定为已配置（否则重启后又回到引导页）")
	}
	cfg := config.Load()
	if cfg.DBDSN != "sqlite://"+dbPath || cfg.AdminPass != "installer-pass-123" {
		t.Fatalf("重启后的配置应来自文件：dsn=%q pass=%q", cfg.DBDSN, cfg.AdminPass)
	}
	if len(cfg.InsecureGates()) != 0 {
		t.Fatalf("安装向导产出的配置应通过安全门槛：%v", cfg.InsecureGates())
	}

	// 3) 一次性锁：同进程再装一次应被拒
	if _, err := Install(InstallReq{Engine: "sqlite", SQLitePath: dbPath, AdminPass: "x", AdminPass2: "x"}); err == nil {
		t.Fatal("同进程第二次安装应被拒绝")
	}
}

// 已配置（DB_DSN 由环境变量给出）时安装器必须拒绝：这是「不被重放成重置」的底线。
func TestInstallRefusesWhenAlreadyConfigured(t *testing.T) {
	resetInstallState(t)
	noConfigFile(t)
	t.Setenv("DB_DSN", "root:root@tcp(127.0.0.1:3306)/weichuan")
	_, err := Install(InstallReq{
		Engine: "sqlite", SQLitePath: filepath.Join(t.TempDir(), "x.db"),
		AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123",
	})
	if err == nil {
		t.Fatal("已配置时安装应被拒绝")
	}
	if !strings.Contains(err.Error(), "已完成配置") {
		t.Fatalf("拒绝原因应说清「已完成配置」，实际：%v", err)
	}
}

// 目标库已有数据（admins 非空）时拒绝：安装向导只初始化空库。
func TestInstallRefusesExistingData(t *testing.T) {
	resetInstallState(t)
	_, dbPath := sqliteEnv(t)

	// 预置一个「已初始化」的库
	pre, _, err := dbopen.Open("sqlite://" + dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := pre.AutoMigrate(&model.Admin{}); err != nil {
		t.Fatal(err)
	}
	if err := pre.Create(&model.Admin{CompanyID: 0, Username: "old-admin", PasswordHash: "x"}).Error; err != nil {
		t.Fatal(err)
	}
	closeDB(pre)

	_, err = Install(InstallReq{
		Engine: "sqlite", SQLitePath: dbPath,
		AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123",
	})
	if err == nil {
		t.Fatal("已有数据的库应被拒绝")
	}
	if !strings.Contains(err.Error(), "已初始化") {
		t.Fatalf("拒绝原因应说明库已初始化，实际：%v", err)
	}
	// 被拒时不能写配置文件（否则半配置状态起不来）
	if _, err := os.Stat(config.ConfigFilePath()); err == nil {
		t.Fatal("安装失败时不应留下配置文件")
	}
}

func TestInstallValidationErrors(t *testing.T) {
	resetInstallState(t)
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "runtime.env")
	t.Setenv("CONFIG_FILE", cfgPath)
	t.Setenv("DB_DSN", "")
	t.Setenv("JWT_KEY", "")
	t.Setenv("ADMIN_PASS", "")

	cases := []struct {
		name    string
		req     InstallReq
		wantSub string
	}{
		{
			"MySQL 字段不全",
			InstallReq{Engine: "mysql", DBHost: "127.0.0.1", AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123"},
			"完整的 MySQL",
		},
		{
			"库名含非法字符",
			InstallReq{Engine: "mysql", DBHost: "h", DBUser: "u", DBName: "lang-hui;drop", AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123"},
			"库名",
		},
		{
			"端口非法",
			InstallReq{Engine: "mysql", DBHost: "h", DBPort: "abc", DBUser: "u", DBName: "weichuan", AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123"},
			"端口",
		},
		{
			"未知引擎",
			InstallReq{Engine: "oracle", AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123"},
			"不支持的数据库类型",
		},
		{
			"SQLite 路径为空",
			InstallReq{Engine: "sqlite", AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123"},
			"SQLite 数据文件路径",
		},
		{
			"密码太短",
			InstallReq{Engine: "sqlite", SQLitePath: filepath.Join(dir, "a.db"), AdminPass: "short", AdminPass2: "short"},
			"至少 8 位",
		},
		{
			"两次密码不一致",
			InstallReq{Engine: "sqlite", SQLitePath: filepath.Join(dir, "b.db"), AdminPass: "installer-pass-123", AdminPass2: "installer-pass-124"},
			"不一致",
		},
		{
			"使用内置缺省口令",
			InstallReq{Engine: "sqlite", SQLitePath: filepath.Join(dir, "c.db"), AdminPass: config.DefaultAdminPass, AdminPass2: config.DefaultAdminPass},
			"内置缺省口令",
		},
		{
			"自定义 JWT 密钥过短",
			InstallReq{Engine: "sqlite", SQLitePath: filepath.Join(dir, "d.db"), AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123", JWTKey: "short"},
			"JWT 密钥至少",
		},
		{
			"使用内置缺省 JWT 密钥",
			InstallReq{Engine: "sqlite", SQLitePath: filepath.Join(dir, "e.db"), AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123", JWTKey: config.DefaultJWTKey},
			"内置缺省密钥",
		},
		{
			"用户名含空格",
			InstallReq{Engine: "sqlite", SQLitePath: filepath.Join(dir, "u.db"), AdminUser: "ad min", AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123"},
			"管理员用户名",
		},
		{
			"用户名超长",
			InstallReq{Engine: "sqlite", SQLitePath: filepath.Join(dir, "u2.db"), AdminUser: strings.Repeat("a", 65), AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123"},
			"管理员用户名",
		},
		{
			// 注意 validateAdmin 先 TrimSpace：尾部换行被静默剥掉（宽容），
			// 只有**内部**换行才会触发拒绝——用例必须打在内部，打尾部会假绿。
			"JWT 密钥含换行",
			InstallReq{Engine: "sqlite", SQLitePath: filepath.Join(dir, "u3.db"), AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123", JWTKey: strings.Repeat("k", 8) + "\n" + strings.Repeat("k", 8)},
			"JWT 密钥不能包含换行",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := Install(c.req)
			if err == nil {
				t.Fatalf("应报错：%s", c.name)
			}
			if !strings.Contains(err.Error(), c.wantSub) {
				t.Fatalf("错误信息应包含 %q，实际：%v", c.wantSub, err)
			}
			if _, err := os.Stat(cfgPath); err == nil {
				t.Fatal("校验失败的安装不应留下配置文件")
			}
		})
	}
}

// DSN 组装：端口缺省、库名白名单、sqlite 建目录。
func TestComposeDSN(t *testing.T) {
	dsn, driver, err := composeDSN(InstallReq{
		Engine: "mysql", DBHost: "db.internal", DBUser: "u", DBPassword: "p@ss/w:rd", DBName: "weichuan",
	})
	if err != nil {
		t.Fatal(err)
	}
	if driver != dbopen.DriverMySQL {
		t.Fatalf("driver=%q", driver)
	}
	want := "u:p@ss/w:rd@tcp(db.internal:3306)/weichuan?charset=utf8mb4&parseTime=true"
	if dsn != want {
		t.Fatalf("DSN 组装错误：\n got %q\nwant %q", dsn, want)
	}

	// 空 engine 按 mysql 兜底
	if _, driver, _ = composeDSN(InstallReq{DBHost: "h", DBUser: "u", DBName: "weichuan"}); driver != dbopen.DriverMySQL {
		t.Fatalf("空 engine 应按 mysql 处理，实际 %q", driver)
	}

	// sqlite：路径落盘目录不存在时应自动创建
	dir := filepath.Join(t.TempDir(), "nested", "deep")
	dsn, driver, err = composeDSN(InstallReq{Engine: "sqlite", SQLitePath: filepath.Join(dir, "weichuan.db")})
	if err != nil {
		t.Fatal(err)
	}
	if driver != dbopen.DriverSQLite || dsn != "sqlite://"+filepath.Join(dir, "weichuan.db") {
		t.Fatalf("sqlite DSN 异常：%q %q", dsn, driver)
	}
	if fi, err := os.Stat(dir); err != nil || !fi.IsDir() {
		t.Fatalf("数据目录应被自动创建：%v", err)
	}
}

// 服务器连接串拆分：切分规则必须与 go-sql-driver 一致（最后一个 @、最后一个 /），
// 否则密码里含这两个字符时 CREATE DATABASE 会连错库。
func TestMysqlServerDSN(t *testing.T) {
	cases := []struct {
		name     string
		dsn      string
		wantSrv  string
		wantName string
		wantErr  bool
	}{
		{
			"常规",
			"root:root@tcp(127.0.0.1:3306)/weichuan?charset=utf8mb4&parseTime=true",
			"root:root@tcp(127.0.0.1:3306)/?charset=utf8mb4&parseTime=true",
			"weichuan", false,
		},
		{
			"密码含@和/",
			"root:p@ss/w@rd@tcp(h:3307)/db1",
			"root:p@ss/w@rd@tcp(h:3307)/",
			"db1", false,
		},
		{"缺@", "rootroottcp(h:3306)/db", "", "", true},
		{"缺库名", "root:p@tcp(h:3306)/", "", "", true},
		{"库名非法", "root:p@tcp(h:3306)/db-1", "", "", true},
		{"无参数串", "root:p@tcp(h:3306)/db2", "root:p@tcp(h:3306)/", "db2", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			srv, name, err := mysqlServerDSN(c.dsn)
			if c.wantErr {
				if err == nil {
					t.Fatalf("应报错，实际 srv=%q name=%q", srv, name)
				}
				return
			}
			if err != nil {
				t.Fatalf("不应报错：%v", err)
			}
			if srv != c.wantSrv || name != c.wantName {
				t.Fatalf("srv=%q name=%q, want srv=%q name=%q", srv, name, c.wantSrv, c.wantName)
			}
		})
	}
}

func TestMaskDSN(t *testing.T) {
	if got := maskDSN("root:s3cret@tcp(h:3306)/db?x=1"); got != "root:******@tcp(h:3306)/db?x=1" {
		t.Fatalf("MySQL DSN 密码应被掩码：%q", got)
	}
	if got := maskDSN("sqlite:///data/weichuan.db"); got != "sqlite:///data/weichuan.db" {
		t.Fatalf("SQLite 无凭据不应改动：%q", got)
	}
	if got := maskDSN("garbage"); got != "garbage" {
		t.Fatalf("无法解析时应原样返回：%q", got)
	}
}

// 连接测试：SQLite 一路应直接通过并回显 driver。
func TestTestConnectionSQLite(t *testing.T) {
	resetInstallState(t)
	sqliteEnv(t)
	dbPath := filepath.Join(t.TempDir(), "weichuan.db")
	res, err := TestConnection(InstallReq{Engine: "sqlite", SQLitePath: dbPath})
	if err != nil {
		t.Fatalf("SQLite 连接测试应通过：%v", err)
	}
	if res.Driver != dbopen.DriverSQLite {
		t.Fatalf("driver=%q", res.Driver)
	}
	if res.DSN != "sqlite://"+dbPath {
		t.Fatalf("回显 DSN 异常：%q", res.DSN)
	}
}

// HTTP 层：安装接口信封形状 + 一次性锁 + 重启可被测试替换。
func TestInstallEndpointEnvelope(t *testing.T) {
	resetInstallState(t)
	cfgPath, dbPath := sqliteEnv(t)

	// 替换掉真实自重启：单测绝不能把测试进程 exec 掉
	orig := ScheduleRestart
	restarted := 0
	ScheduleRestart = func() { restarted++ }
	defer func() { ScheduleRestart = orig }()

	r := Engine()
	body := `{"engine":"sqlite","sqlitePath":"` + dbPath +
		`","adminUser":"admin","adminPass":"installer-pass-123","adminPass2":"installer-pass-123","cookieSecure":true}`
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/setup/install", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)

	var resp struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
		Data struct {
			OK         bool   `json:"ok"`
			Driver     string `json:"driver"`
			ConfigFile string `json:"configFile"`
			Restarted  bool   `json:"restarted"`
		} `json:"data"`
	}
	if err := jsonUnmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("响应不是合法 JSON：%v（body=%s）", err, w.Body.String())
	}
	if resp.Code != 0 || !resp.Data.OK || resp.Data.Driver != dbopen.DriverSQLite {
		t.Fatalf("安装接口响应异常：%+v", resp)
	}
	if resp.Data.ConfigFile != cfgPath {
		t.Fatalf("应回显配置文件路径 %q，实际 %q", cfgPath, resp.Data.ConfigFile)
	}
	if restarted != 1 {
		t.Fatalf("安装成功后应安排一次自重启，实际 %d 次", restarted)
	}
	if _, err := os.Stat(cfgPath); err != nil {
		t.Fatalf("配置文件应已写入：%v", err)
	}
	// 勾选「Cookie 强制 HTTPS」必须落盘：宝塔等 HTTPS 部署全靠它，
	// 漏了的表现是「装完能登录，换个浏览器或走代理就丢登录态」，极难关联到安装页。
	if data, rerr := os.ReadFile(cfgPath); rerr != nil || !strings.Contains(string(data), "COOKIE_SECURE=true") {
		t.Fatalf("cookieSecure=true 应写进配置文件（err=%v）：\n%s", rerr, data)
	}
}

// 连接测试接口：坏请求给可读错误，不崩不挂。
func TestTestEndpointRejectsBadRequest(t *testing.T) {
	resetInstallState(t)
	sqliteEnv(t)
	r := Engine()
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/setup/test", strings.NewReader(`{"engine":"mysql"}`))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	var resp struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
	}
	if err := jsonUnmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("响应不是合法 JSON：%v", err)
	}
	if resp.Code == 0 || resp.Msg == "" {
		t.Fatalf("字段不全时应返回可读错误：%+v", resp)
	}
}

// MySQL 全流程（含 CREATE DATABASE）：需要真实 MySQL，门控见 TEST_MYSQL_DSN。
// 库名带 _inst 后缀，避免碰到开发机上已有的库。
func TestInstallMySQLEndToEnd(t *testing.T) {
	base := os.Getenv("TEST_MYSQL_DSN")
	if base == "" {
		t.Skip("set TEST_MYSQL_DSN (e.g. root:root@tcp(127.0.0.1:3306)/weichuan?charset=utf8mb4&parseTime=true) to run MySQL install path")
	}
	resetInstallState(t)
	cfgPath, _ := sqliteEnv(t)
	t.Setenv("DB_DSN", "")

	user, pass, host, port, baseName, err := splitMySQLDSN(base)
	if err != nil {
		t.Fatalf("TEST_MYSQL_DSN 无法解析：%v", err)
	}
	dbName := baseName + "_inst"
	if len(dbName) > 64 {
		dbName = dbName[:64]
	}

	// 先连服务器确认可用，并确保目标库不存在（模拟全新安装）
	serverDSN, _, err := mysqlServerDSN(base)
	if err != nil {
		t.Fatal(err)
	}
	sdb, _, err := dbopen.Open(serverDSN)
	if err != nil {
		t.Skipf("MySQL 不可达，跳过：%v", err)
	}
	defer closeDB(sdb)
	if err := sdb.Exec("DROP DATABASE IF EXISTS `" + dbName + "`").Error; err != nil {
		t.Fatalf("清理测试库失败：%v", err)
	}

	req := InstallReq{
		Engine: "mysql", DBHost: host, DBPort: port, DBUser: user, DBPassword: pass,
		DBName: dbName, CreateDatabase: true,
		AdminUser: "admin", AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123",
	}
	// 测试连接：库不存在 + 勾了自动创建 → 应通过并提示「将创建」
	testRes, err := TestConnection(req)
	if err != nil {
		t.Fatalf("勾了自动建库时连接测试应通过：%v", err)
	}
	if !testRes.WillCreate {
		t.Fatalf("库不存在时应提示将创建，实际 %+v", testRes)
	}

	res, err := Install(req)
	if err != nil {
		t.Fatalf("MySQL 安装失败（请确认 TEST_MYSQL_DSN 的账号有建库权限）：%v", err)
	}
	if !res.OK || res.Driver != dbopen.DriverMySQL {
		t.Fatalf("安装结果异常：%+v", res)
	}
	if _, err := os.Stat(cfgPath); err != nil {
		t.Fatalf("配置文件应已写入：%v", err)
	}
	// 验证库与管理员真实存在
	dsn, _, err := composeDSN(req)
	if err != nil {
		t.Fatal(err)
	}
	db, _, err := dbopen.Open(dsn)
	if err != nil {
		t.Fatalf("打开装好的 MySQL 库失败：%v", err)
	}
	defer closeDB(db)
	var admins int64
	if err := db.Model(&model.Admin{}).Count(&admins).Error; err != nil {
		t.Fatalf("查询管理员失败：%v", err)
	}
	if admins != 1 {
		t.Fatalf("应种子出 1 个管理员，实际 %d", admins)
	}
	// 清理
	if err := sdb.Exec("DROP DATABASE IF EXISTS `" + dbName + "`").Error; err != nil {
		t.Logf("清理测试库失败（可手动删）：%v", err)
	}
}

// PostgreSQL 全流程：需要真实 PG，门控见 TEST_POSTGRES_DSN。
// 与 MySQL 不同，页面不提供「自动创建数据库」——库必须预建；
// 本用例先 DROP 掉目标库，确保测的是真正的全新安装。
func TestInstallPostgresEndToEnd(t *testing.T) {
	base := os.Getenv("TEST_POSTGRES_DSN")
	if base == "" {
		t.Skip("set TEST_POSTGRES_DSN (e.g. host=127.0.0.1 port=5432 user=postgres password=root dbname=weichuan_test sslmode=disable) to run PostgreSQL install path")
	}
	cfg, err := pgx.ParseConfig(base)
	if err != nil {
		t.Fatalf("TEST_POSTGRES_DSN 无法解析：%v", err)
	}
	host, port := cfg.Host, cfg.Port
	user, pass := cfg.User, cfg.Password
	if host == "" || user == "" {
		t.Fatalf("TEST_POSTGRES_DSN 缺少 host/user：%+v", cfg)
	}
	if port == 0 {
		port = 5432
	}
	baseName := cfg.Database
	if baseName == "" {
		baseName = "weichuan_test"
	}
	dbName := baseName + "_inst"
	if len(dbName) > 64 {
		dbName = dbName[:64]
	}

	// 用 URL 形式拼 DSN：用户名/密码交给 url.UserPassword 转义，
	// 与 install.go 的 composeDSN 同一套规则。
	pgDSN := func(name string) string {
		u := &url.URL{
			Scheme: "postgres",
			User:   url.UserPassword(user, pass),
			Host:   net.JoinHostPort(host, strconv.Itoa(int(port))),
			Path:   "/" + name,
		}
		q := u.Query()
		q.Set("sslmode", "disable")
		u.RawQuery = q.Encode()
		return u.String()
	}

	resetInstallState(t)
	cfgPath, _ := sqliteEnv(t)
	t.Setenv("DB_DSN", "")

	// 连 postgres 库做清理；DROP DATABASE 必须不在事务块里，单条 Exec 即可。
	sdb, _, err := dbopen.Open(pgDSN("postgres"))
	if err != nil {
		t.Skipf("PostgreSQL 不可达，跳过：%v", err)
	}
	defer closeDB(sdb)
	if err := sdb.Exec(`DROP DATABASE IF EXISTS "` + dbName + `"`).Error; err != nil {
		t.Fatalf("清理测试库失败：%v", err)
	}
	// PG 页面不提供自动建库，运维必须预建空库——这里如实模拟这一步。
	if err := sdb.Exec(`CREATE DATABASE "` + dbName + `"`).Error; err != nil {
		t.Fatalf("预建测试库失败：%v", err)
	}

	req := InstallReq{
		Engine: "postgres", DBHost: host, DBPort: strconv.Itoa(int(port)),
		DBUser: user, DBPassword: pass, DBName: dbName,
		AdminUser: "admin", AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123",
	}
	// PG 页面没有自动建库：连接测试必须直接通过，且不提示 WillCreate。
	testRes, err := TestConnection(req)
	if err != nil {
		t.Fatalf("PostgreSQL 连接测试应通过：%v", err)
	}
	if testRes.WillCreate || testRes.Driver != dbopen.DriverPostgreSQL {
		t.Fatalf("连接测试结果异常：%+v", testRes)
	}

	res, err := Install(req)
	if err != nil {
		t.Fatalf("PostgreSQL 安装失败：%v", err)
	}
	if !res.OK || res.Driver != dbopen.DriverPostgreSQL {
		t.Fatalf("安装结果异常：%+v", res)
	}
	if _, err := os.Stat(cfgPath); err != nil {
		t.Fatalf("配置文件应已写入：%v", err)
	}

	dsn, _, err := composeDSN(req)
	if err != nil {
		t.Fatal(err)
	}
	db, _, err := dbopen.Open(dsn)
	if err != nil {
		t.Fatalf("打开装好的 PostgreSQL 库失败：%v", err)
	}
	var admins int64
	if err := db.Model(&model.Admin{}).Count(&admins).Error; err != nil {
		closeDB(db)
		t.Fatalf("查询管理员失败：%v", err)
	}
	if admins != 1 {
		closeDB(db)
		t.Fatalf("应种子出 1 个管理员，实际 %d", admins)
	}
	var settings int64
	if err := db.Table("sys_setting").Count(&settings).Error; err != nil {
		closeDB(db)
		t.Fatalf("查询系统设置失败：%v", err)
	}
	if settings == 0 {
		closeDB(db)
		t.Fatal("系统设置应已播种，实际 0 行")
	}
	closeDB(db)

	if err := sdb.Exec(`DROP DATABASE IF EXISTS "` + dbName + `"`).Error; err != nil {
		t.Logf("清理测试库失败（可手动删）：%v", err)
	}
}

// splitMySQLDSN 测试专用：把 go-sql-driver DSN 拆成表单字段，
// 与 composeDSN 互为逆运算（MySQL 用例要靠它把 TEST_MYSQL_DSN 搬进请求体）。
func splitMySQLDSN(dsn string) (user, pass, host, port, name string, err error) {
	query := ""
	if i := strings.IndexByte(dsn, '?'); i >= 0 {
		query = dsn[i:]
		dsn = dsn[:i]
	}
	at := strings.LastIndexByte(dsn, '@')
	if at < 0 {
		return "", "", "", "", "", errors.New("缺少 @")
	}
	cred := dsn[:at]
	colon := strings.IndexByte(cred, ':')
	if colon < 0 {
		return "", "", "", "", "", errors.New("凭据段缺少 :")
	}
	user, pass = cred[:colon], cred[colon+1:]
	rest := dsn[at+1:]
	slash := strings.LastIndexByte(rest, '/')
	if slash < 0 {
		return "", "", "", "", "", errors.New("缺少 /库名")
	}
	name = rest[slash+1:]
	addr := rest[:slash]
	if i := strings.IndexByte(addr, '('); i >= 0 {
		addr = addr[i+1:]
		if j := strings.IndexByte(addr, ')'); j >= 0 {
			addr = addr[:j]
		}
	}
	host, port = addr, "3306"
	if i := strings.LastIndexByte(addr, ':'); i >= 0 {
		host, port = addr[:i], addr[i+1:]
	}
	_ = query
	return user, pass, host, port, name, nil
}

// jsonUnmarshal 包一层，避免每个用例都 import encoding/json。
func jsonUnmarshal(data []byte, v any) error {
	return json.Unmarshal(data, v)
}

// installDemoCase 准备一套「SQLite + 独立上传目录」的安装环境并执行安装。
// UPLOAD_DIR 必须指到临时目录：演示素材是真实 PNG，默认会写进进程工作目录下的
// ./uploads，跑一次测试就往仓库里塞 27 个占位图。
func installDemoCase(t *testing.T, loadDemo bool) (InstallResult, string, string) {
	t.Helper()
	resetInstallState(t)
	_, dbPath := sqliteEnv(t)
	upDir := t.TempDir()
	t.Setenv("UPLOAD_DIR", upDir)

	res, err := Install(InstallReq{
		Engine:       "sqlite",
		SQLitePath:   dbPath,
		AdminUser:    "admin",
		AdminPass:    "installer-pass-123",
		AdminPass2:   "installer-pass-123",
		LoadDemoData: loadDemo,
	})
	if err != nil {
		t.Fatalf("安装失败：%v", err)
	}
	return res, dbPath, upDir
}

// tableCount 统计某张表的行数（用 Table 走原始表名，避免模型钩子/软删除干扰）。
func tableCount(t *testing.T, db *gorm.DB, table string) int64 {
	t.Helper()
	var n int64
	if err := db.Table(table).Count(&n).Error; err != nil {
		t.Fatalf("统计 %s 失败：%v", table, err)
	}
	return n
}

// 商用版默认必须是**零业务数据**：装完只有平台超管一个账号，企业、分类、案例、
// 服务、员工、企业信息全部为空，由运维自己建企业、录内容。
//
// 这条用例挡的是两次真实回退：migrations/0001 曾硬插 7 条业绩分类、
// migrations/0011 曾硬插「朗汇机电」企业——两个文件都已摘除，回归即红。
func TestInstallLeavesNoBusinessData(t *testing.T) {
	res, dbPath, upDir := installDemoCase(t, false)

	if res.Demo != nil {
		t.Fatalf("未勾选演示数据时不应返回演示结果：%+v", res.Demo)
	}
	if len(res.Warnings) != 0 {
		t.Fatalf("未勾选演示数据不应有告警：%v", res.Warnings)
	}

	db, _, err := dbopen.Open("sqlite://" + dbPath)
	if err != nil {
		t.Fatalf("打开装好的库失败：%v", err)
	}
	defer closeDB(db)

	for _, table := range []string{
		"company", "company_infos", "company_profiles", "achievement_categories",
		"project_cases", "biz_services", "home_layouts", "employees",
	} {
		if n := tableCount(t, db, table); n != 0 {
			t.Errorf("零数据安装后 %s 应为空，实际 %d 行", table, n)
		}
	}

	// 平台超管仍要有，且必须是 company_id = 0（否则登录后看不到「企业管理」入口）
	var admins []model.Admin
	if err := db.Find(&admins).Error; err != nil {
		t.Fatalf("查询管理员失败：%v", err)
	}
	if len(admins) != 1 {
		t.Fatalf("应只有 1 个平台超管，实际 %d 个", len(admins))
	}
	if admins[0].CompanyID != 0 {
		t.Fatalf("平台超管 company_id 必须为 0，实际 %d", admins[0].CompanyID)
	}

	// 素材一个都不该落盘（27 个 PNG 是演示数据的一部分）
	entries, err := os.ReadDir(upDir)
	if err != nil {
		t.Fatalf("读取上传目录失败：%v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("零数据安装不应写入任何素材，实际 %d 个文件", len(entries))
	}
}

// 勾选演示数据：整套样板内容 + 素材落盘 + 两个随机口令的演示账号，
// 并且账号口令**真的能登录**（回显口令和库里哈希必须是一对）。
func TestInstallWithDemoData(t *testing.T) {
	res, dbPath, upDir := installDemoCase(t, true)

	if res.Demo == nil {
		t.Fatal("勾选演示数据后应返回 Demo 结果")
	}
	if len(res.Warnings) != 0 {
		t.Fatalf("正常安装不应有告警：%v", res.Warnings)
	}
	if len(res.Demo.Accounts) != 2 {
		t.Fatalf("应有 2 个演示账号，实际 %+v", res.Demo.Accounts)
	}
	for _, a := range res.Demo.Accounts {
		if a.Pass == "" {
			t.Errorf("演示账号 %s 没回显口令，运维将无法登录", a.User)
		}
	}

	db, _, err := dbopen.Open("sqlite://" + dbPath)
	if err != nil {
		t.Fatalf("打开装好的库失败：%v", err)
	}
	defer closeDB(db)

	want := map[string]int64{
		"company": 1, "company_infos": 1, "company_profiles": 1,
		"achievement_categories": 8, "project_cases": 10, "biz_services": 4,
		"home_layouts": 1, "employees": 1, "admins": 2,
	}
	for table, n := range want {
		if got := tableCount(t, db, table); got != n {
			t.Errorf("%s 应有 %d 行，实际 %d 行", table, n, got)
		}
	}

	entries, err := os.ReadDir(upDir)
	if err != nil {
		t.Fatalf("读取上传目录失败：%v", err)
	}
	// AssetCount 只数内嵌原图；每个 jpg/png 还会生成 _thumb 兄弟图，
	// 故目录文件数会多于 AssetCount，但至少要覆盖全部原图。
	if len(entries) < int(res.Demo.AssetCount) || len(entries) == 0 {
		t.Fatalf("素材应全部落盘：目录 %d 个文件，结果报告原图 %d", len(entries), res.Demo.AssetCount)
	}
	// 精选封面缩略图必须存在：小程序列表先请求 _thumb，缺它会先吃一次 404。
	if info, err := os.Stat(filepath.Join(upDir, "cover-daxing_thumb.jpg")); err != nil || info.Size() == 0 {
		t.Errorf("精选封面缩略图应随种子生成：%v", err)
	}

	// ---- 最贵的一条守卫：盲索引必须用「最终写进配置文件的那把密钥」算 ----
	// 若安装时先写演示员工、后签发 PII_ENC_KEY（历史顺序），下面这次查询会 0 行：
	// 线上表现是小程序登录报「账号不存在」，而错误信息与密钥毫无关联。
	pii.Reload() // 环境变量未设 → 回落内置 dev 密钥，模拟「重启后还没同步配置文件」
	if err := pii.SetKey(config.Resolved(pii.KeyEnvVar)); err != nil {
		t.Fatalf("按配置文件里的密钥装载失败：%v", err)
	}
	var emp model.Employee
	if err := db.Where("phone_bidx = ?", pii.BlindIndex(demoseed.DemoEmployeePhone)).First(&emp).Error; err != nil {
		t.Fatalf("用配置文件里的 PII 密钥查不到演示员工（安装顺序写反了？）：%v", err)
	}
	var empPass string
	for _, a := range res.Demo.Accounts {
		if a.User == demoseed.DemoEmployeePhone {
			empPass = a.Pass
		}
	}
	if !auth.CheckPassword(emp.PasswordHash, empPass) {
		t.Fatal("回显的员工口令与库里哈希不匹配，运维拿着口令登不进去")
	}

	// 企业管理员同理（另一套账号体系，走 admins 表）
	var adm model.Admin
	if err := db.Where("username = ?", demoseed.DemoAdminUser).First(&adm).Error; err != nil {
		t.Fatalf("读不到演示企业管理员：%v", err)
	}
	if adm.CompanyID != demoseed.DemoCompanyID {
		t.Fatalf("企业管理员应归属 1 号企业，实际 %d", adm.CompanyID)
	}
	var admPass string
	for _, a := range res.Demo.Accounts {
		if a.User == demoseed.DemoAdminUser {
			admPass = a.Pass
		}
	}
	if !auth.CheckPassword(adm.PasswordHash, admPass) {
		t.Fatal("回显的企业管理员口令与库里哈希不匹配")
	}
}

// 配置文件写不进去（目录名被一个文件占位 → MkdirAll 必失败）→ 走到
// 「数据库已初始化，但写入配置文件失败」这个最微妙的半配置分支：
// 库就绪、超管已建，只差最后落盘一步。三件事必须同时成立：
//  1. 报错且指明自救办法（手动创建配置文件）——运维能自己救回来；
//  2. 不留残缺配置文件误导重启；
//  3. **重试必被新鲜库守卫拦下**——「安装中途失败不可重试」的执行者就是它。
//     若有人把守卫改成「清空重装」，重放安装页就成了重置漏洞，这条断言第一个红。
func TestInstallConfigFileWriteFailureNotRetryable(t *testing.T) {
	resetInstallState(t)
	dir := t.TempDir()
	blocker := filepath.Join(dir, "blocker")
	if err := os.WriteFile(blocker, []byte("占位：同名文件让 MkdirAll 失败"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfgPath := filepath.Join(blocker, "data", "runtime.env")
	t.Setenv("CONFIG_FILE", cfgPath)
	t.Setenv("DB_DSN", "")
	t.Setenv("JWT_KEY", "")
	t.Setenv("ADMIN_PASS", "")
	t.Setenv(pii.KeyEnvVar, "")

	dbPath := filepath.Join(dir, "weichuan.db")
	req := InstallReq{
		Engine: "sqlite", SQLitePath: dbPath,
		AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123",
	}
	res, err := Install(req)
	if err == nil {
		t.Fatalf("配置目录不可写时安装应失败，实际 %+v", res)
	}
	if !strings.Contains(err.Error(), "写入配置文件失败") || !strings.Contains(err.Error(), "手动创建") {
		t.Fatalf("错误信息应指明失败点与自救办法，实际：%v", err)
	}
	if res.OK {
		t.Fatal("失败分支不应返回 OK=true")
	}
	if _, serr := os.Stat(cfgPath); serr == nil {
		t.Fatal("写失败的配置文件不应存在（哪怕残缺的）")
	}

	// 数据库那一半是真实完成的：超管已建——错误信息才要说「手动创建配置文件」
	// 而不是「从头再来」
	db, _, oerr := dbopen.Open("sqlite://" + dbPath)
	if oerr != nil {
		t.Fatal(oerr)
	}
	defer closeDB(db)
	var admins int64
	if err := db.Model(&model.Admin{}).Count(&admins).Error; err != nil {
		t.Fatal(err)
	}
	if admins != 1 {
		t.Fatalf("库应已初始化（超管已建），实际 %d 个管理员", admins)
	}

	// 运维看到报错的第一反应多半是「再点一次安装」——必须被守卫拦下并说明原因
	if _, rerr := Install(req); rerr == nil || !strings.Contains(rerr.Error(), "已初始化") {
		t.Fatalf("半配置状态重试应被新鲜库守卫拦下，实际：%v", rerr)
	}
}

// 演示数据写失败必须**降级为告警**而不是让整个安装报错：
// 此刻数据库与管理员都已就绪，报错重试会被新鲜库守卫挡住，运维会被卡死在
// 「装不成、也进不去」的半路——这是「安装中途失败不可重试」的直接推论，
// 也是 install.go 里「演示数据是额外赠品」注释的行为契约。
func TestInstallDemoDataFailureDegradesToWarning(t *testing.T) {
	resetInstallState(t)
	_, dbPath := sqliteEnv(t)
	// 把 UPLOAD_DIR 指向一个「已存在的文件」：demoseed 建素材目录的 MkdirAll 必失败
	upBlocker := filepath.Join(t.TempDir(), "uploads")
	if err := os.WriteFile(upBlocker, []byte("占位：不是目录"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("UPLOAD_DIR", upBlocker)

	res, err := Install(InstallReq{
		Engine: "sqlite", SQLitePath: dbPath,
		AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123",
		LoadDemoData: true,
	})
	if err != nil {
		t.Fatalf("演示数据失败不应让安装失败：%v", err)
	}
	if !res.OK {
		t.Fatalf("安装应判定成功：%+v", res)
	}
	if res.Demo == nil {
		t.Fatal("应返回 Demo 结果（哪怕不完整），页面才有东西可展示")
	}
	found := false
	for _, w := range res.Warnings {
		if strings.Contains(w, "演示数据未完全写入") {
			found = true
		}
	}
	if !found {
		t.Fatalf("应包含「演示数据未完全写入」告警，实际：%v", res.Warnings)
	}

	// 核心数据不受牵连：企业已写入、能登录
	db, _, oerr := dbopen.Open("sqlite://" + dbPath)
	if oerr != nil {
		t.Fatal(oerr)
	}
	defer closeDB(db)
	if n := tableCount(t, db, "company"); n != 1 {
		t.Fatalf("企业应已写入，实际 %d 行", n)
	}
}

// PII 密钥已由环境提供时**不写进配置文件**：install.go 刻意只在「现场签发」时落盘。
// 已存在的钥匙不该被复制或覆盖——重装场景覆盖它会让存量密文变成天书（无 re-key）。
// 测试密钥按仓库约定用 32 个相同字节的 base64：合法 32 字节、pii 包接受、熵极低一眼即假。
func TestInstallKeepsExistingPIIKey(t *testing.T) {
	resetInstallState(t)
	cfgPath, dbPath := sqliteEnv(t)
	const fakeKey = "QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE="
	t.Setenv(pii.KeyEnvVar, fakeKey)

	if _, err := Install(InstallReq{
		Engine: "sqlite", SQLitePath: dbPath,
		AdminPass: "installer-pass-123", AdminPass2: "installer-pass-123",
	}); err != nil {
		t.Fatalf("安装失败：%v", err)
	}
	data, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "PII_ENC_KEY") {
		t.Fatalf("环境已提供 PII 密钥时不应再写进配置文件：\n%s", data)
	}
	// 演示数据（如果装）将用环境里的钥加密——这里不装，只验证落盘行为
}

// TestComposeDSNPostgres 钉住 PG DSN 生成：必须用 postgres:// URL 形式（dbopen
// 一眼可判），且密码里的 @ : / 等字符要百分号转义，否则 URL 会被截断连错库。
func TestComposeDSNPostgres(t *testing.T) {
	dsn, driver, err := composeDSN(InstallReq{
		Engine: "postgres", DBHost: "db.internal", DBUser: "u",
		DBPassword: "p@ss/w:rd", DBName: "weichuan",
	})
	if err != nil {
		t.Fatal(err)
	}
	if driver != dbopen.DriverPostgreSQL {
		t.Fatalf("driver=%q want %q", driver, dbopen.DriverPostgreSQL)
	}
	if !strings.HasPrefix(dsn, "postgres://") {
		t.Fatalf("DSN 应以 postgres:// 开头，实际 %q", dsn)
	}
	if !strings.Contains(dsn, "p%40ss%2Fw%3Ard") {
		t.Fatalf("密码中的 @ / : 应做 URL 转义，实际 %q", dsn)
	}
	if !strings.Contains(dsn, "sslmode=disable") || !strings.Contains(dsn, ":5432/") {
		t.Fatalf("应含默认端口 5432 与 sslmode，实际 %q", dsn)
	}
	if !dbopen.IsPostgresDSN(dsn) {
		t.Fatalf("生成的 DSN 必须能被 dbopen 判为 PG：%q", dsn)
	}

	// postgresql 写法是同义词，默认端口同样 5432
	dsn2, drv2, err := composeDSN(InstallReq{
		Engine: "postgresql", DBHost: "h", DBUser: "u", DBName: "d",
	})
	if err != nil || drv2 != dbopen.DriverPostgreSQL || !strings.Contains(dsn2, ":5432/") {
		t.Fatalf("postgresql 别名：dsn=%q driver=%q err=%v", dsn2, drv2, err)
	}

	// 字段不全要报错（对齐 mysql 分支的校验口径）
	if _, _, err := composeDSN(InstallReq{Engine: "postgres", DBHost: "h"}); err == nil {
		t.Fatal("PG 缺用户名/库名应报错")
	}
}

// TestComposeDSNPostgresSSLMode 钉住向导暴露的 SSL 选项：
// 留空仍按 disable（老部署零变化）；四种模式白名单；verify-* 必须给根证书，
// 且根证书只写进 verify-* 的 DSN——require 只加密不校验证书，别给用户假安全感。
func TestComposeDSNPostgresSSLMode(t *testing.T) {
	cases := []struct {
		name, mode, cert, wantMode, wantCert string
		wantErr                              bool
	}{
		{"留空默认不加密", "", "", "disable", "", false},
		{"require 只加密", "require", "", "require", "", false},
		{"大小写归一", " REQUIRE ", "", "require", "", false},
		{"verify-ca 带根证书", "verify-ca", "/etc/ssl/ca.crt", "verify-ca", "/etc/ssl/ca.crt", false},
		{"verify-full 带根证书", "verify-full", "/etc/ssl/ca.crt", "verify-full", "/etc/ssl/ca.crt", false},
		{"未知模式拒绝", "insecure", "", "", "", true},
		{"verify 缺根证书拒绝", "verify-ca", "", "", "", true},
		{"非 verify 给根证书拒绝", "require", "/etc/ssl/ca.crt", "", "", true},
		{"根证书含换行拒绝", "verify-full", "/etc/ssl/ca.crt\nother", "", "", true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			dsn, drv, err := composeDSN(InstallReq{
				Engine: "postgres", DBHost: "db.internal", DBUser: "u",
				DBPassword: "p@ss/w:rd", DBName: "weichuan",
				PGSSLMode: c.mode, PGSSLRootCert: c.cert,
			})
			if c.wantErr {
				if err == nil {
					t.Fatalf("应拒绝非法输入，实际生成 DSN：%q", dsn)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if drv != dbopen.DriverPostgreSQL || !dbopen.IsPostgresDSN(dsn) {
				t.Fatalf("driver=%q dsn=%q", drv, dsn)
			}
			u, perr := url.Parse(dsn)
			if perr != nil {
				t.Fatalf("生成的 DSN 不是合法 URL：%v", perr)
			}
			if got := u.Query().Get("sslmode"); got != c.wantMode {
				t.Fatalf("sslmode=%q want %q（dsn=%q）", got, c.wantMode, dsn)
			}
			if got := u.Query().Get("sslrootcert"); got != c.wantCert {
				t.Fatalf("sslrootcert=%q want %q（dsn=%q）", got, c.wantCert, dsn)
			}
			// disable / require 不依赖证书文件，交给 pgx 真实解析一次：
			// disable 必须无 TLS 配置，require 必须有——防止只改字符串不改语义。
			if c.wantMode == "disable" || c.wantMode == "require" {
				cfg, perr := pgx.ParseConfig(dsn)
				if perr != nil {
					t.Fatalf("pgx 应能解析 DSN：%v", perr)
				}
				if c.wantMode == "disable" && cfg.TLSConfig != nil {
					t.Fatal("disable 不应产生 TLS 配置")
				}
				if c.wantMode == "require" && cfg.TLSConfig == nil {
					t.Fatal("require 应产生 TLS 配置（但不校验证书）")
				}
			}
		})
	}
}

// TLS 失败必须给出可操作的提示，而不是把驱动原文丢给用户——
// 「服务端没开 SSL」和「CA 不对」是两种完全不同的修法。
func TestFriendlyErrPostgresSSL(t *testing.T) {
	cases := []struct{ raw, want string }{
		{"server does not support SSL connections", "未开启 SSL"},
		{"SSL is not enabled on the server", "未开启 SSL"},
		{"certificate verify failed", "证书校验失败"},
		{"x509: certificate signed by unknown authority", "证书校验失败"},
	}
	for _, c := range cases {
		got := friendlyErr(dbopen.DriverPostgreSQL, "postgres://u:p@h/d", errors.New(c.raw)).Error()
		if !strings.Contains(got, c.want) {
			t.Fatalf("原始错误 %q 应翻译成含 %q 的提示，实际 %q", c.raw, c.want, got)
		}
	}
}

// writeTestCA 生成一张自签名测试 CA，供 MySQL verify-* 用例读取真实 PEM。
// 不能只塞一段假字符串：mysqlTLSParam 真的会用 x509 解析并注册 TLS 配置。
func writeTestCA(t *testing.T) string {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "weichuan-test-ca"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(24 * time.Hour),
		IsCA:                  true,
		BasicConstraintsValid: true,
		KeyUsage:              x509.KeyUsageCertSign,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

// TestComposeDSNMySQLTLSMode 钉住 MySQL 向导暴露的四档 TLS：
// 留空仍按 disable（老部署零变化）；require 映射驱动 skip-verify（强制加密但不校验）；
// verify-* 注册自定义 tls.Config（校验证书链 / 链+域名），且根证书只接受 verify-*。
func TestComposeDSNMySQLTLSMode(t *testing.T) {
	ca := writeTestCA(t)
	cases := []struct {
		name, mode, cert, wantTLS string
		wantErr                   bool
	}{
		{"留空默认不加密", "", "", "", false},
		{"require 映射 skip-verify", "require", "", "skip-verify", false},
		{"大小写与空白归一", " REQUIRE ", "", "skip-verify", false},
		{"verify-ca 注册自定义配置", "verify-ca", ca, dbopen.MySQLTLSVerifyCA, false},
		{"verify-full 注册自定义配置", "verify-full", ca, dbopen.MySQLTLSVerifyFull, false},
		{"未知模式拒绝", "insecure", "", "", true},
		{"verify 缺根证书拒绝", "verify-ca", "", "", true},
		{"非 verify 给根证书拒绝", "require", ca, "", true},
		{"根证书含换行拒绝", "verify-full", ca + "\nx", "", true},
		{"根证书文件不存在拒绝", "verify-full", ca + ".missing", "", true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			dsn, drv, err := composeDSN(InstallReq{
				Engine: "mysql", DBHost: "db.internal", DBUser: "u", DBPassword: "pw", DBName: "weichuan",
				MySQLSSLMode: c.mode, MySQLSSLRootCert: c.cert,
			})
			if c.wantErr {
				if err == nil {
					t.Fatalf("应拒绝非法输入，实际生成 DSN：%q", dsn)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if drv != dbopen.DriverMySQL {
				t.Fatalf("driver=%q", drv)
			}
			cfg, perr := mysql.ParseDSN(dsn)
			if perr != nil {
				t.Fatalf("go-sql-driver 应能解析生成的 DSN %q：%v", dsn, perr)
			}
			if cfg.TLSConfig != c.wantTLS {
				t.Fatalf("tls=%q want %q（dsn=%q）", cfg.TLSConfig, c.wantTLS, dsn)
			}
			if c.wantTLS == "" && strings.Contains(dsn, "tls=") {
				t.Fatalf("disable 档不应出现 tls 参数：%q", dsn)
			}
		})
	}
}

// TestMySQLTLSHelpers 钉住 verify-full 主机名提取与 CA 读取的失败路径。
// 失败要发生在向导阶段；拖到连接阶段只报 "unknown authority"，很难关联到填错的根证书。
func TestMySQLTLSHelpers(t *testing.T) {
	for _, c := range []struct{ host, want string }{
		{"db.internal", "db.internal"},
		{"db.internal:3306", "db.internal"},
		{"[::1]:3306", "::1"},
		{"[::1]", "::1"},
	} {
		if got := dbopen.MySQLServerName(c.host); got != c.want {
			t.Fatalf("MySQLServerName(%q)=%q want %q", c.host, got, c.want)
		}
	}
	if _, err := dbopen.MySQLRootCAs(filepath.Join(t.TempDir(), "missing.pem")); err == nil {
		t.Fatal("根证书文件不存在时应报错")
	}
	bad := filepath.Join(t.TempDir(), "bad.pem")
	if err := os.WriteFile(bad, []byte("not a certificate"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := dbopen.MySQLRootCAs(bad); err == nil {
		t.Fatal("根证书不是 PEM 时应报错")
	}
}

// TLS 失败要翻译成可操作提示，区分「服务端没开 TLS」与「CA / 模式不匹配」。
func TestFriendlyErrMySQLTLS(t *testing.T) {
	cases := []struct{ raw, want string }{
		{"tls: unknown config name", "TLS 校验失败"},
		{"x509: certificate signed by unknown authority", "TLS 校验失败"},
		{"certificate verify failed", "TLS 校验失败"},
	}
	for _, c := range cases {
		got := friendlyErr(dbopen.DriverMySQL, "u:pw@tcp(h:3306)/d", errors.New(c.raw)).Error()
		if !strings.Contains(got, c.want) {
			t.Fatalf("原始错误 %q 应翻译成含 %q 的提示，实际 %q", c.raw, c.want, got)
		}
	}
}
