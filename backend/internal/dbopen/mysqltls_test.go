package dbopen

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-sql-driver/mysql"
)

func testCA(t *testing.T) string {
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

// TestEnsureMySQLTLSRestartScenario 钉住这次的回归：安装向导把自定义 TLS 名写进
// DSN，驱动按名字查**进程内**注册表（dsn.go:135），重启后注册表是空的。
// EnsureMySQLTLS 必须在每次 Open 前按配置里的根证书路径重建注册，否则
// verify-* 装完一重启就报 unknown config name、服务起不来。
func TestEnsureMySQLTLSRestartScenario(t *testing.T) {
	ca := testCA(t)
	// 模拟全新进程：先删掉注册表里的名字，证明「不重建就解析不了」。
	mysql.DeregisterTLSConfig(MySQLTLSVerifyCA)
	mysql.DeregisterTLSConfig(MySQLTLSVerifyFull)
	dsn := "u:pw@tcp(db.internal:3306)/weichuan?charset=utf8mb4&parseTime=true&tls=" + MySQLTLSVerifyCA
	if _, err := mysql.ParseDSN(dsn); err == nil {
		t.Fatal("未注册时 ParseDSN 本应报 unknown config name（测试前提，证明这是真回归）")
	}

	// 配置没给根证书路径时不动——安装进程里 composeDSN 已注册，交给驱动/friendlyErr
	t.Setenv(MySQLTLSRootCertEnv, "")
	if err := EnsureMySQLTLS(dsn); err != nil {
		t.Fatalf("未配置根证书路径时应静默跳过，实际：%v", err)
	}

	// 重启后的真实路径：配置里只有根证书路径，注册表是空的。
	t.Setenv(MySQLTLSRootCertEnv, ca)
	if err := EnsureMySQLTLS(dsn); err != nil {
		t.Fatalf("按配置重建 TLS 注册失败：%v", err)
	}
	cfg, err := mysql.ParseDSN(dsn)
	if err != nil {
		t.Fatalf("重建注册后 ParseDSN 应成功：%v", err)
	}
	if cfg.TLS == nil {
		t.Fatal("verify-ca 应有 TLS 配置")
	}

	mysql.DeregisterTLSConfig(MySQLTLSVerifyCA)
}

// TestEnsureMySQLTLSIgnoresUnrelatedDSN 非自定义 TLS 名的 DSN（disable / require /
// 别人的 DSN）不能被误注册，否则会拿一份不相干的 CA 覆盖驱动内置配置。
func TestEnsureMySQLTLSIgnoresUnrelatedDSN(t *testing.T) {
	t.Setenv(MySQLTLSRootCertEnv, testCA(t))
	for _, dsn := range []string{
		"u:pw@tcp(h:3306)/d?charset=utf8mb4&parseTime=true",
		"u:pw@tcp(h:3306)/d?tls=skip-verify",
		"u:pw@tcp(h:3306)/d?tls=true",
		"sqlite:///data/weichuan.db",
	} {
		if err := EnsureMySQLTLS(dsn); err != nil {
			t.Fatalf("无关 DSN %q 应跳过，实际：%v", dsn, err)
		}
	}
	// 自定义名但配置损坏：必须报错，不能静默降级到无 TLS。
	t.Setenv(MySQLTLSRootCertEnv, filepath.Join(t.TempDir(), "missing.pem"))
	err := EnsureMySQLTLS("u:pw@tcp(h:3306)/d?tls=" + MySQLTLSVerifyFull)
	if err == nil || !strings.Contains(err.Error(), "根证书") {
		t.Fatalf("根证书不可用时应显式报错，实际：%v", err)
	}
}

// TestOpenWiresEnsureMySQLTLS 源码级守门：EnsureMySQLTLS 必须在 dbopen.Open 里、
// 且**早于** mysql.Open(dsn) 调用。放在 helper 里不接进 Open 等于没修——
// 这正是本轮 bug 的形态（setup 里注册了，但重启后走 dbopen.Open 的进程没注册）。
// 用ldb 逐行剥注释后按位置比对，避免注释里出现同名字符串骗过守门。
func TestOpenWiresEnsureMySQLTLS(t *testing.T) {
	b, err := os.ReadFile("open.go")
	if err != nil {
		t.Fatal(err)
	}
	var lines []string
	for _, line := range strings.Split(string(b), "\n") {
		s := strings.TrimSpace(line)
		if strings.HasPrefix(s, "//") || strings.HasPrefix(s, "/*") || strings.HasPrefix(s, "*") {
			continue
		}
		lines = append(lines, line)
	}
	ensureAt, openAt := -1, -1
	for i, line := range lines {
		if strings.Contains(line, "EnsureMySQLTLS(dsn)") && ensureAt < 0 {
			ensureAt = i
		}
		if strings.Contains(line, "mysql.Open(dsn)") && openAt < 0 {
			openAt = i
		}
	}
	if ensureAt < 0 {
		t.Fatal("dbopen.Open 没有调用 EnsureMySQLTLS：verify-* 重启后会连不上库")
	}
	if openAt < 0 || ensureAt > openAt {
		t.Fatalf("EnsureMySQLTLS(行 %d) 必须在 mysql.Open(行 %d) 之前调用", ensureAt, openAt)
	}
}

// TestRegisterMySQLTLSServerName verify-full 的主机名校验由驱动在 ParseDSN 里按
// 地址补 ServerName（dsn.go:142），这里的注册不能再预设成带端口的 host。
func TestRegisterMySQLTLSServerName(t *testing.T) {
	ca := testCA(t)
	if err := RegisterMySQLTLS(MySQLTLSVerifyFull, ca); err != nil {
		t.Fatal(err)
	}
	defer mysql.DeregisterTLSConfig(MySQLTLSVerifyFull)
	cfg, err := mysql.ParseDSN("u:pw@tcp(db.internal:3306)/d?tls=" + MySQLTLSVerifyFull)
	if err != nil {
		t.Fatal(err)
	}
	if got := cfg.TLS.ServerName; got != "db.internal" {
		t.Fatalf("ServerName=%q want db.internal（不能带端口）", got)
	}
}
