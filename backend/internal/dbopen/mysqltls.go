package dbopen

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strings"

	"github.com/go-sql-driver/mysql"

	"weichuan/internal/config"
)

// MySQL 自定义 TLS 注册名。**必须与安装向导写进 DSN 的值、页面预览的值逐字一致**：
// 驱动在 ParseDSN 阶段按名字查进程内注册表（dsn.go:135 getTLSConfigClone），
// 查不到直接报 "invalid value / unknown config name"，连库都开始不了。
const (
	MySQLTLSVerifyCA   = "weichuan_install_verify_ca"
	MySQLTLSVerifyFull = "weichuan_install_verify_full"

	// MySQLTLSRootCertEnv 是根证书路径的配置键。安装向导在 verify-* 模式下把它
	// 与 DSN 一起写进 runtime.env；每次启动由 EnsureMySQLTLS 读出来重建注册。
	// 没有这个键，重启后的进程只有 DSN 里的名字、没有对应的 tls.Config。
	MySQLTLSRootCertEnv = "MYSQL_SSL_ROOT_CERT"
)

// EnsureMySQLTLS 在 dbopen.Open 里、真正建连接之前调用：DSN 若用了本项目的自定义
// TLS 名，就从配置读回根证书路径并重建注册。放在唯一连库入口而不是各个 main，
// 是为了让 server / devserver / storage-backfill / nginx-snippets 全部自动覆盖——
// 漏掉任何一个入口的症状都是「装的时候连得上，重启后那个工具连不上」，极难排查。
//
// 配置里没有路径时静默跳过：安装进程里 composeDSN 已用请求里的路径注册过；
// 真正缺配置的场景由驱动报 unknown config name（friendlyErr 会翻译成可操作提示），
// 不会在这里吞掉错误。
func EnsureMySQLTLS(dsn string) error {
	name := mysqlTLSNameFromDSN(dsn)
	if name != MySQLTLSVerifyCA && name != MySQLTLSVerifyFull {
		return nil
	}
	rootCert := strings.TrimSpace(config.Resolved(MySQLTLSRootCertEnv))
	if rootCert == "" {
		return nil
	}
	return RegisterMySQLTLS(name, rootCert)
}

// RegisterMySQLTLS 构造 tls.Config 并注册到驱动。幂等：同名重复注册直接覆盖，
// 所以每次启动重建、安装期先注册一次都不会出问题。
func RegisterMySQLTLS(name, rootCert string) error {
	rootCert = strings.TrimSpace(rootCert)
	if strings.ContainsAny(rootCert, "\n\r") {
		return errors.New("MySQL 根证书路径不能包含换行")
	}
	switch name {
	case MySQLTLSVerifyCA, MySQLTLSVerifyFull:
		if rootCert == "" {
			return fmt.Errorf("SSL 模式 %s 必须填写根证书路径（服务进程可见的路径）", name)
		}
	default:
		return fmt.Errorf("未知的自定义 MySQL TLS 配置名 %q", name)
	}
	pool, err := MySQLRootCAs(rootCert)
	if err != nil {
		return err
	}
	cfg := &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	if name == MySQLTLSVerifyCA {
		// Go 标准库没有「只校验证书链、不校验主机名」的开关：InsecureSkipVerify
		// 会连同证书链一起跳过。这里显式接管校验，只做链校验。
		cfg.InsecureSkipVerify = true
		cfg.VerifyPeerCertificate = func(rawCerts [][]byte, _ [][]*x509.Certificate) error {
			if len(rawCerts) == 0 {
				return errors.New("MySQL 服务端未返回 TLS 证书")
			}
			cert, err := x509.ParseCertificate(rawCerts[0])
			if err != nil {
				return fmt.Errorf("解析 MySQL 服务端证书失败：%w", err)
			}
			_, err = cert.Verify(x509.VerifyOptions{
				Roots:     pool,
				KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
			})
			return err
		}
	}
	// verify-full 的 ServerName 由驱动在 ParseDSN 里按地址补齐（dsn.go:142），
	// 这里不预设——预设成表单里的 host 反而会在 host 带端口时校验错。
	return mysql.RegisterTLSConfig(name, cfg)
}

// MySQLRootCAs 读取并解析 PEM 根证书。AppendCertsFromPEM 返回 false 时必须报错：
// 否则 verify-* 会在连接阶段以 unknown authority 失败，与「根证书填错」很难关联。
func MySQLRootCAs(path string) (*x509.CertPool, error) {
	pem, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("读取 MySQL 根证书 %s 失败：%w", path, err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(pem) {
		return nil, fmt.Errorf("MySQL 根证书 %s 不含有效 PEM 证书", path)
	}
	return pool, nil
}

// MySQLServerName 从向导主机字段取出用于证书域名校验的 ServerName。
// 现在 verify-full 交给驱动自动补 ServerName，此函数只保留给测试与将来手动构造用。
func MySQLServerName(host string) string {
	if h, _, err := net.SplitHostPort(host); err == nil {
		return h
	}
	return strings.Trim(host, "[]")
}

// mysqlTLSNameFromDSN 只取 DSN 查询串里的 tls 值，不用 mysql.ParseDSN——
// 后者在解析阶段就会因为「未知配置名」报错，而我们要在报错前先把它注册好。
func mysqlTLSNameFromDSN(dsn string) string {
	i := strings.IndexByte(dsn, '?')
	if i < 0 {
		return ""
	}
	q, err := url.ParseQuery(dsn[i+1:])
	if err != nil {
		return ""
	}
	return q.Get("tls")
}
