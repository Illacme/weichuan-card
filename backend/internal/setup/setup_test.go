package setup

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"weichuan/internal/config"
	"weichuan/internal/dbopen"
	"weichuan/internal/pii"
)

func TestMain(m *testing.M) {
	gin.SetMode(gin.TestMode)
	m.Run()
}

// noConfigFile 把 CONFIG_FILE 指到一个不存在的临时路径：否则本机若跑过安装向导
// （./data/runtime.env 存在），文件里的值会渗进测试结果。
func noConfigFile(t *testing.T) {
	t.Helper()
	t.Setenv("CONFIG_FILE", filepath.Join(t.TempDir(), "absent.env"))
}

// 核心判据：只有「DB_DSN 根本没提供」才算未配置。
// DB_DSN 给了但连不上是线上真故障——若也算未配置，一次库抖动就会把引导页
// 暴露给终端用户（这正是本包刻意回避的行为）。
func TestUnconfiguredOnlyWhenDBDSNNotProvided(t *testing.T) {
	noConfigFile(t)
	cases := []struct {
		name string
		dsn  string
		want bool
	}{
		{"未设置", "", true},
		{"只有空白", "   ", true},
		{"已设置", "root:root@tcp(127.0.0.1:3306)/weichuan", false},
		{"设置了但明显是错的", "not-a-dsn", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Setenv("DB_DSN", c.dsn)
			if got := Unconfigured(); got != c.want {
				t.Fatalf("DB_DSN=%q: Unconfigured()=%v, want %v", c.dsn, got, c.want)
			}
		})
	}
}

// 默认值不能用来判断「有没有配」：DB_DSN/JWT_KEY 都有内置缺省，
// 用 config.Load() 之后的值判断会把「没配」误判成「配了」。
func TestUnconfiguredUsesRawEnvNotDefaultedValue(t *testing.T) {
	noConfigFile(t)
	t.Setenv("DB_DSN", "")
	if !Unconfigured() {
		t.Fatal("DB_DSN 未设置时必须判定为未配置（不能因为存在内置默认值就认为已配置）")
	}
}

// 安装向导把配置写进 CONFIG_FILE：重启后必须据此判定为「已配置」，
// 否则装完又回到引导页——这是配置层文件优先级的闭环点。
func TestUnconfiguredFalseWhenConfigFileHasDBDSN(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "runtime.env")
	t.Setenv("CONFIG_FILE", cfgPath)
	t.Setenv("DB_DSN", "")
	if !Unconfigured() {
		t.Fatal("环境变量和文件都没有 DB_DSN 时应判定为未配置")
	}
	if err := config.WriteFileValues(cfgPath, map[string]string{"DB_DSN": "sqlite:///data/weichuan.db"}); err != nil {
		t.Fatal(err)
	}
	if Unconfigured() {
		t.Fatal("配置文件里已有 DB_DSN，应判定为已配置")
	}
}

func TestStatusListsMissingAndMarksUnconfigured(t *testing.T) {
	noConfigFile(t)
	t.Setenv("DB_DSN", "")
	t.Setenv("JWT_KEY", "")
	t.Setenv("ADMIN_PASS", "")
	st := StatusPayload()
	if st.Configured {
		t.Fatal("三项都缺时应为未配置")
	}
	if len(st.Missing) != 3 {
		t.Fatalf("应列出 3 项缺失，实际 %d：%+v", len(st.Missing), st.Missing)
	}
	seen := map[string]bool{}
	for _, m := range st.Missing {
		seen[m.Env] = true
	}
	for _, k := range []string{"DB_DSN", "JWT_KEY", "ADMIN_PASS"} {
		if !seen[k] {
			t.Fatalf("缺失清单应包含 %s，实际 %+v", k, st.Missing)
		}
	}

	// 补齐后：已配置、无缺失，且不再生成这几行
	t.Setenv("DB_DSN", "root@tcp(1.1.1.1:3306)/x")
	t.Setenv("JWT_KEY", "0123456789abcdef0123456789abcdef")
	t.Setenv("ADMIN_PASS", "some-pass")
	st2 := StatusPayload()
	if !st2.Configured {
		t.Fatal("DB_DSN 已提供时应为已配置")
	}
	if len(st2.Missing) != 0 {
		t.Fatalf("补齐后不应有缺失项，实际 %+v", st2.Missing)
	}
	if strings.Contains(st2.EnvText, "JWT_KEY=") || strings.Contains(st2.EnvText, "DB_DSN=") {
		t.Fatalf("已配置的项不该再出现在建议配置里：\n%s", st2.EnvText)
	}
}

// 状态接口要带齐安装向导需要的预填信息，否则页面第一次渲染是全空的。
func TestStatusPayloadInstallerFields(t *testing.T) {
	noConfigFile(t)
	t.Setenv("DB_DSN", "")
	t.Setenv("MYSQL_ROOT_PASSWORD", "some-root-pass") // 模拟 compose 编排环境
	st := StatusPayload()
	if !st.Installable {
		t.Fatal("未配置时应允许安装")
	}
	if len(st.Engines) != 3 || st.Engines[0] != "mysql" || st.Engines[1] != "sqlite" ||
		st.Engines[2] != "postgres" {
		t.Fatalf("应支持 mysql/sqlite/postgres 三种引擎，实际 %+v", st.Engines)
	}
	if st.SQLitePath == "" || st.ConfigFile == "" || st.AdminUser == "" {
		t.Fatalf("安装向导预填信息不全：%+v", st)
	}
	if filepath.Base(st.SQLitePath) != "weichuan.db" {
		t.Fatalf("SQLite 建议路径应落在配置目录旁，实际 %q", st.SQLitePath)
	}
	if st.MySQLHint == nil || st.MySQLHint.Host != "mysql" || st.MySQLHint.Port != "3306" {
		t.Fatalf("检测到编排环境时应给出 MySQL 预填值，实际 %+v", st.MySQLHint)
	}
	if st.MySQLHint.Note == "" {
		t.Fatal("预填值应带说明（密码要运维自己从 .env 抄）")
	}
	// 非编排环境不给预填，免得把无关部署的用户带偏
	t.Setenv("MYSQL_ROOT_PASSWORD", "")
	if StatusPayload().MySQLHint != nil {
		t.Fatal("无 MYSQL_ROOT_PASSWORD 时不应给 MySQL 预填值")
	}
}

// 安装页必须把 PG SSL 选项真的渲染出来：只加后端字段、页面没控件的话，
// 用户依旧选不到，而且预览会继续显示 sslmode=disable，误导排查。
func TestInstallPagePGSSLControls(t *testing.T) {
	html := Page()
	for _, anchor := range []string{
		`id="f-pgSslMode"`, `value="require"`, `value="verify-full"`,
		`id="f-pgSslRootCert"`, `p.pgSslMode = pgSSLMode()`,
		`'?sslmode=' + encodeURIComponent(pgSSLMode())`,
	} {
		if !strings.Contains(html, anchor) {
			t.Fatalf("安装页缺少 SSL 控件锚点 %q（后端能收但页面选不到）", anchor)
		}
	}
	if !strings.Contains(html, `.grid [hidden] { display:none !important; }`) {
		t.Fatal("隐藏属性必须压过 .grid label / .chk 自带的 display，否则非 PG 引擎也会看到 SSL 控件")
	}
}

// 安装页必须把 MySQL 的 TLS 选项也真的渲染出来——只加后端字段、页面没控件，
// RDS 部署就会被逼去手写 DSN，首次部署「不用碰 .env」的体验直接断掉。
// 锚点同时覆盖：控件存在、payload 下发、预览映射、页面加载即显隐（MySQL 是默认引擎）。
func TestInstallPageMySQLTLSControls(t *testing.T) {
	html := Page()
	for _, anchor := range []string{
		`id="f-mysqlSslMode"`, `id="f-mysqlSslRootCert"`,
		`p.mysqlSslMode = mysqlSSLMode()`, `p.mysqlSslRootCert = val('f-mysqlSslRootCert')`,
		`syncMysqlSSL()`, `mysqlTLSPreview()`,
		`case 'require': return 'skip-verify';`,
		// 预览里的自定义配置名必须与服务端注册的名字一致，否则运维看到的 DSN 是假的
		dbopen.MySQLTLSVerifyCA, dbopen.MySQLTLSVerifyFull,
		`$('f-mysqlSslMode').addEventListener('change'`,
	} {
		if !strings.Contains(html, anchor) {
			t.Fatalf("安装页缺少 MySQL TLS 控件锚点 %q（后端能收但页面选不到）", anchor)
		}
	}
	// 默认引擎就是 mysql：必须开页就同步显隐，不能等用户点一次引擎卡片
	if !strings.Contains(html, "syncMysqlSSL();\n    fetch('/api/setup/status')") {
		t.Fatal("页面初始化时未同步 MySQL TLS 控件显隐，默认引擎下控件会一直 hidden")
	}
}

// 生成的密钥必须够强且每次不同：绝不能回落到「已知默认值」——
// 那等于把公开文档里的凭据写进客户配置。
func TestGeneratedSecretsAreStrongAndUnique(t *testing.T) {
	noConfigFile(t)
	t.Setenv("DB_DSN", "")
	t.Setenv("JWT_KEY", "")
	t.Setenv("ADMIN_PASS", "")
	first := EnvText()
	second := EnvText()

	jwt1 := valueOf(t, first, "JWT_KEY")
	jwt2 := valueOf(t, second, "JWT_KEY")
	if len(jwt1) < 16 {
		t.Fatalf("生成的 JWT_KEY 太短（%d 字符），低于 16 位下限", len(jwt1))
	}
	if jwt1 == "change-me" {
		t.Fatal("绝不能生成内置缺省密钥 change-me")
	}
	if jwt1 == jwt2 {
		t.Fatal("两次生成的 JWT_KEY 相同，随机源有问题")
	}
	if valueOf(t, first, "ADMIN_PASS") == valueOf(t, second, "ADMIN_PASS") {
		t.Fatal("两次生成的 ADMIN_PASS 相同")
	}
}

// 生成的 PII 密钥必须能被 pii 包原样接受。
//
// 这条专门防一个隐蔽的坑：pii 按 base64.StdEncoding 解码并要求恰好 32 字节，
// 而同文件里的 secret() 用的是 RawURLEncoding（- / _ 是合法字符）。
// 直接拿 secret(32) 当 PII_ENC_KEY，只有在随机值里恰好出现 - 或 _ 时才会
// 「密钥格式错误」——本地跑十次都正常、上线某次就起不来，极难归因。
func TestGeneratedPIIKeyAcceptedByPIIPackage(t *testing.T) {
	raw := piiKey()
	if raw == "" {
		t.Fatal("piiKey() 不应返回空串（随机源可用）")
	}
	b, err := base64.StdEncoding.DecodeString(raw)
	if err != nil {
		t.Fatalf("生成的 PII 密钥不是合法标准 base64：%v（值 %q）", err, raw)
	}
	if len(b) != 32 {
		t.Fatalf("生成的 PII 密钥应解码为 32 字节，实际 %d", len(b))
	}

	// 真正交给 pii 校验，而不是只比对编码规则
	t.Setenv(pii.KeyEnvVar, raw)
	pii.Reload()
	t.Cleanup(func() {
		os.Unsetenv(pii.KeyEnvVar)
		pii.Reload()
	})
	if err := pii.KeyError(); err != nil {
		t.Fatalf("生成的密钥被 pii 判为格式错误：%v", err)
	}
	if pii.UsingPlaceholderKey() {
		t.Fatal("给了真密钥后不应再报告占位密钥")
	}
}

// DB_DSN 是唯一无法存进库的项（配置本身就存在库里），建议里必须给出可改写的模板
func TestEnvTextContainsDBDSNTemplateAndCookieNote(t *testing.T) {
	noConfigFile(t)
	t.Setenv("DB_DSN", "")
	txt := EnvText()
	for _, want := range []string{"DB_DSN=", "sqlite://", "JWT_KEY=", "ADMIN_PASS=", "COOKIE_SECURE="} {
		if !strings.Contains(txt, want) {
			t.Fatalf("建议配置应包含 %q，实际：\n%s", want, txt)
		}
	}
}

func TestStatusEndpointJSONShape(t *testing.T) {
	noConfigFile(t)
	t.Setenv("DB_DSN", "")
	r := gin.New()
	RegisterStatus(r)
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/setup/status", nil)
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("状态接口应 200，实际 %d", w.Code)
	}
	var body struct {
		Code int `json:"code"`
		Data struct {
			Configured bool     `json:"configured"`
			Missing    []string `json:"-"`
			EnvText    string   `json:"envText"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("响应不是合法 JSON：%v（body=%s）", err, w.Body.String())
	}
	if body.Code != 0 {
		t.Fatalf("code 应为 0，实际 %d", body.Code)
	}
	if body.Data.Configured {
		t.Fatal("DB_DSN 未设置时接口应返回 configured=false")
	}
	if body.Data.EnvText == "" {
		t.Fatal("接口应返回可复制的配置文本")
	}
}

// 引导模式：根路径跳到 /setup；/healthz 是纯索引页恒 200（标注 configured=false），
// 真正表达「进程在但业务不可用」的是 /healthz/ready —— 它必须 503，否则编排的
// depends_on/service_healthy 与外部探活都会误判为「装完了、能接流量」。
func TestSetupModeRoutes(t *testing.T) {
	noConfigFile(t)
	t.Setenv("DB_DSN", "")
	r := Engine()

	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/", nil))
	if w.Code != http.StatusFound || w.Header().Get("Location") != "/setup" {
		t.Fatalf("/ 应 302 到 /setup，实际 %d %q", w.Code, w.Header().Get("Location"))
	}

	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/setup", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "安装向导") {
		t.Fatalf("/setup 应返回安装向导页，实际 %d", w.Code)
	}
	if !strings.Contains(w.Body.String(), "手动配置") {
		t.Fatal("安装页应保留手动配置入口（老 .env 用户的退路）")
	}

	// 索引页：状态码恒 200，但必须如实标注「还没配置」，否则人手 curl 会以为装好了。
	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("索引页恒 200（不做健康判断），实际 %d", w.Code)
	}
	var idx map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &idx); err != nil {
		t.Fatalf("/healthz 应返回 JSON，实际 %q", w.Body.String())
	}
	if idx["configured"] != false {
		t.Fatalf("未配置时 /healthz 应标注 configured=false，实际 %v", idx["configured"])
	}

	// 就绪探针：配置都没有，业务不可用，必须如实 503。
	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/healthz/ready", nil))
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("未配置时 /healthz/ready 应 503，实际 %d", w.Code)
	}

	// 存活探针：进程确实活着，安装阶段报错会让编排反复重启、打断安装。
	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/healthz/live", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("未配置时 /healthz/live 应 200，实际 %d", w.Code)
	}
}

// 正常模式下 /setup 只是别名：安装完成后还有人手动敲 /setup，302 回首页，
// 而不是一屏裸 404，更不是又把安装页挂回来（重放漏洞）。
func TestNormalModeSetupIsAliasOnly(t *testing.T) {
	noConfigFile(t)
	t.Setenv("DB_DSN", "root@tcp(127.0.0.1:3306)/weichuan")
	r := gin.New()
	RegisterStatus(r)
	RegisterSetupAlias(r)

	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/setup", nil))
	if w.Code != http.StatusFound || w.Header().Get("Location") != "/" {
		t.Fatalf("已配置时 /setup 应 302 回 /，实际 %d %q", w.Code, w.Header().Get("Location"))
	}
	// 正常模式绝不挂写接口：装完还能再装一次 = 重置漏洞
	for _, m := range []string{http.MethodPost, http.MethodPut} {
		w = httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(m, "/api/setup/install", strings.NewReader("{}")))
		if w.Code != http.StatusNotFound {
			t.Fatalf("正常模式不应有安装写接口：%s /api/setup/install 返回 %d", m, w.Code)
		}
	}
}

// 安装模式的写接口必须带同源检查：这是未鉴权页面挡 CSRF / DNS rebinding 的底线。
func TestWriteEndpointsRequireSameOrigin(t *testing.T) {
	noConfigFile(t)
	t.Setenv("DB_DSN", "")
	r := Engine()

	cross := httptest.NewRequest(http.MethodPost, "/api/setup/install", strings.NewReader("{}"))
	cross.Header.Set("Origin", "http://evil.example")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, cross)
	if w.Code != http.StatusForbidden {
		t.Fatalf("跨源 POST 应 403，实际 %d", w.Code)
	}

	cross2 := httptest.NewRequest(http.MethodPost, "/api/setup/test", strings.NewReader("{}"))
	cross2.Header.Set("Referer", "http://evil.example/page")
	w = httptest.NewRecorder()
	r.ServeHTTP(w, cross2)
	if w.Code != http.StatusForbidden {
		t.Fatalf("跨源 Referer POST 应 403，实际 %d", w.Code)
	}

	// 同源放行（这里会走到参数校验，返回 400 而不是 403）
	same := httptest.NewRequest(http.MethodPost, "/api/setup/test", strings.NewReader("{}"))
	same.Header.Set("Origin", "http://127.0.0.1:8080")
	same.Host = "127.0.0.1:8080"
	w = httptest.NewRecorder()
	r.ServeHTTP(w, same)
	if w.Code == http.StatusForbidden {
		t.Fatal("同源请求不应被 403 拦下")
	}
}

// 反代改写 Host 是「安装向导第一步就 403」的最常见原因：nginx 的
// proxy_set_header 默认值是 $proxy_host，面板类工具（宝塔等）没显式写
// `proxy_set_header Host $host;` 时，后端收到的就是 127.0.0.1:8080，
// 与浏览器 Origin 里的域名必然不等，于是第一次「测试连接」就跨源。
//
// 钉住四件事：透传了 X-Forwarded-Host 就放行、多级反代的逗号链取最左、
// 什么都没透传时 403 **且错误里能看出 Host 变成了什么**（否则运维只看到
// 一句 "Request failed with status code 403"，无从下手）、
// 以及 Host 已是公网域名时不采信 X-Forwarded-Host（不给伪造留口子）。
func TestSameOriginBehindReverseProxy(t *testing.T) {
	noConfigFile(t)
	t.Setenv("DB_DSN", "")
	r := Engine()

	post := func(host, origin, xfh string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/setup/test", strings.NewReader("{}"))
		req.Host = host
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		if xfh != "" {
			req.Header.Set("X-Forwarded-Host", xfh)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	// 1) 反代把 Host 改写成上游地址、但透传了 X-Forwarded-Host → 放行。
	//    放行后会走到参数校验，返回 400 而不是 403。
	if w := post("127.0.0.1:8080", "https://card.example.com", "card.example.com"); w.Code == http.StatusForbidden {
		t.Fatalf("反代透传 X-Forwarded-Host 时应放行，实际 403：%s", w.Body.String())
	}

	// 2) 多级反代：X-Forwarded-Host 是逗号链，取最左的原始 Host
	if w := post("127.0.0.1:8080", "https://card.example.com", "card.example.com, inner.proxy:8080"); w.Code == http.StatusForbidden {
		t.Fatalf("X-Forwarded-Host 为逗号链时应取最左值，实际 403：%s", w.Body.String())
	}

	// 3) 什么都没透传 → 403，且响应必须带着「后端收到的 Host」与改法
	w := post("127.0.0.1:8080", "https://card.example.com", "")
	if w.Code != http.StatusForbidden {
		t.Fatalf("反代未透传 Host 时应 403，实际 %d", w.Code)
	}
	body := w.Body.String()
	for _, want := range []string{"127.0.0.1:8080", "card.example.com", "proxy_set_header Host $host"} {
		if !strings.Contains(body, want) {
			t.Fatalf("403 响应应包含 %q 以便自助排查，实际：%s", want, body)
		}
	}

	// 4) Host 已是公网域名 → 不采信 X-Forwarded-Host。
	//    否则任何能直连后端的人都能靠伪造这个头把跨源请求洗成同源，
	//    同源检查（CSRF 防护）就形同虚设。
	if w := post("card.example.com", "https://evil.example", "evil.example"); w.Code != http.StatusForbidden {
		t.Fatalf("公网 Host 下伪造 X-Forwarded-Host 不应绕过同源检查，实际 %d", w.Code)
	}
}

// internalHost 决定「要不要采信 X-Forwarded-Host」，判错任何一边都有代价：
// 判太严 → 反代部署永远 403；判太松 → 公网域名也去看客户端可写的头。
func TestInternalHost(t *testing.T) {
	cases := map[string]bool{
		"127.0.0.1:8080":   true,
		"localhost:3000":   true,
		"[::1]:8080":       true,
		"10.0.0.5":         true,
		"192.168.1.10:80":  true,
		"172.16.0.1:3306":  true,
		"card.example.com": false,
		// 公网域名带端口同样不采信（这里曾想把端口剥掉再判，结果会误放行）
		"card.example.com:8443": false,
		"8.8.8.8:80":            false,
		"":                      false,
	}
	for in, want := range cases {
		if got := internalHost(in); got != want {
			t.Errorf("internalHost(%q) = %v，期望 %v", in, got, want)
		}
	}
}

// 引导模式不提供业务写接口：安装向导是唯一的写入口，且自带护栏。
func TestSetupModeHasNoBusinessWriteEndpoints(t *testing.T) {
	noConfigFile(t)
	t.Setenv("DB_DSN", "")
	r := Engine()
	for _, m := range []string{http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodPatch} {
		for _, p := range []string{"/setup", "/api/setup/status", "/api/admin/settings", "/api/admin/login"} {
			w := httptest.NewRecorder()
			r.ServeHTTP(w, httptest.NewRequest(m, p, nil))
			if w.Code == http.StatusOK {
				t.Fatalf("引导模式不应提供业务写接口：%s %s 返回 200", m, p)
			}
		}
	}
}

func valueOf(t *testing.T, envText, key string) string {
	t.Helper()
	for _, line := range strings.Split(envText, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, key+"=") {
			return strings.TrimPrefix(line, key+"=")
		}
	}
	t.Fatalf("配置文本中找不到 %s：\n%s", key, envText)
	return ""
}
