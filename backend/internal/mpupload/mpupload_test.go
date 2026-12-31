package mpupload

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// 用一个假 node 可执行文件跑通 Go 侧逻辑：它按约定读 stdin、打结果行，
// 并按入参里的暗号决定成功或失败。这样不必真装 Node + miniprogram-ci
// 也能守住「参数怎么拼、结果怎么解、失败怎么报」这几件事——
// 而这几件事恰恰是上传功能最常见的翻车点（参数拼错 → 微信报一句听不懂的错）。

// fakeNode 生成一个假 node 脚本，把 stdin 原样写到 $FAKE_NODE_IN 供断言，
// 入参含 "boom" 时模拟上传失败。
func fakeNode(t *testing.T, dir string) string {
	t.Helper()
	inFile := filepath.Join(dir, "node-stdin.json")
	t.Setenv("FAKE_NODE_IN", inFile)

	script := "#!/bin/sh\n" +
		"cat > \"$FAKE_NODE_IN\"\n" +
		"if grep -q '\"boom\"' \"$FAKE_NODE_IN\"; then\n" +
		"  printf '%s{\"ok\":false,\"error\":\"假微信：代码上传密钥不正确\"}\\n' '__WEICHUAN_MP_UPLOAD__'\n" +
		"  exit 1\n" +
		"fi\n" +
		"if grep -q '\"silent\"' \"$FAKE_NODE_IN\"; then\n" +
		"  echo 'compiling...' >&2\n" +
		"  exit 3\n" +
		"fi\n" +
		"echo 'compiling...'\n" +
		"printf '%s{\"ok\":true}\\n' '__WEICHUAN_MP_UPLOAD__'\n"
	p := filepath.Join(dir, "fake-node")
	if err := os.WriteFile(p, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

// env 搭一套「看起来就绪」的环境：源码目录 + 装了 miniprogram-ci 的目录。
func env(t *testing.T, nodeBin string) (Config, string) {
	t.Helper()
	root := t.TempDir()
	src := filepath.Join(root, "miniprogram")
	mod := filepath.Join(root, "ci")
	for _, d := range []string{
		src,
		filepath.Join(mod, "node_modules", "miniprogram-ci"),
	} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(src, "project.config.json"), []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	return Config{NodeBin: nodeBin, ModuleDir: mod, SourceDir: src, Timeout: 0}, root
}

func TestUploadSuccessPassesRightPayload(t *testing.T) {
	dir := t.TempDir()
	cfg, root := env(t, fakeNode(t, dir))
	inFile := filepath.Join(dir, "node-stdin.json")

	if err := Upload(context.Background(), cfg, Request{
		AppID:   "wxabc123",
		Version: "1.2.0",
		Desc:    "补齐节日海报",
		Key:     "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----",
	}); err != nil {
		t.Fatalf("应上传成功，实际报错：%v", err)
	}

	got, err := os.ReadFile(inFile)
	if err != nil {
		t.Fatalf("假 node 没收到配置：%v", err)
	}
	s := string(got)
	for _, want := range []string{`"appid":"wxabc123"`, `"version":"1.2.0"`, `"desc":"补齐节日海报"`} {
		if !strings.Contains(s, want) {
			t.Errorf("传给 node 的配置里应有 %s，实际：%s", want, s)
		}
	}
	// 密钥不能出现在配置里：只允许出现临时文件路径
	if strings.Contains(s, "BEGIN RSA PRIVATE KEY") {
		t.Error("密钥内容不应进 node 入参（会出现在进程列表/临时文件里）")
	}
	if !strings.Contains(s, `"privateKeyPath":"`) {
		t.Errorf("应以文件路径传递密钥，实际：%s", s)
	}
	// 源码目录要原样传给 node（miniprogram-ci 按它找工程）
	if !strings.Contains(s, `"projectPath":"`+root+"/miniprogram\"") {
		t.Errorf("projectPath 应为源码目录，实际：%s", s)
	}
}

func TestUploadSurfacesWeChatError(t *testing.T) {
	dir := t.TempDir()
	cfg, _ := env(t, fakeNode(t, dir))

	err := Upload(context.Background(), cfg, Request{
		AppID:   "wxabc123",
		Version: "boom",
		Key:     "-----BEGIN RSA PRIVATE KEY-----\nx\n-----END RSA PRIVATE KEY-----",
	})
	if err == nil {
		t.Fatal("微信侧失败时必须报错，不能当成成功")
	}
	if !strings.Contains(err.Error(), "代码上传密钥不正确") {
		t.Errorf("错误信息应带上微信给的原因，实际：%v", err)
	}
}

func TestUploadNonZeroExitWithoutResultIsNotSuccess(t *testing.T) {
	dir := t.TempDir()
	cfg, _ := env(t, fakeNode(t, dir))

	err := Upload(context.Background(), cfg, Request{
		AppID:   "wxabc123",
		Version: "silent",
		Key:     "-----BEGIN RSA PRIVATE KEY-----\nx\n-----END RSA PRIVATE KEY-----",
	})
	if err == nil {
		t.Fatal("node 非 0 退出且没有结果行时必须报错——静默失败比报错危险")
	}
	if !strings.Contains(err.Error(), "compiling...") {
		t.Errorf("应把 stderr 尾部带进错误信息，实际：%v", err)
	}
}

func TestUploadBlockedWhenEnvNotReady(t *testing.T) {
	dir := t.TempDir()
	cfg, _ := env(t, fakeNode(t, dir))
	cfg.ModuleDir = filepath.Join(dir, "not-installed")

	err := Upload(context.Background(), cfg, Request{
		AppID: "wxabc", Version: "1.0.0",
		Key: "-----BEGIN RSA PRIVATE KEY-----\nx\n-----END RSA PRIVATE KEY-----",
	})
	if err == nil {
		t.Fatal("环境不就绪时不应真的去跑 node")
	}
	if !strings.Contains(err.Error(), "miniprogram-ci") {
		t.Errorf("应点名缺的是 miniprogram-ci，实际：%v", err)
	}
}

func TestProblemsListsEverything(t *testing.T) {
	// 用一个不存在的 node 路径把「node 找不到」也触发出来。
	// 不能假设测试机上没装 node——开发机通常装着，那样这项就不会出现。
	cfg := Config{NodeBin: filepath.Join(t.TempDir(), "no-such-node")}
	ps := cfg.Problems()
	if len(ps) < 3 {
		t.Fatalf("全空配置应列出多个缺失项（而不是只报第一个），实际：%v", ps)
	}
	joined := strings.Join(ps, "|")
	for _, want := range []string{"node", "miniprogram-ci", "源码目录"} {
		if !strings.Contains(joined, want) {
			t.Errorf("缺失项里应提到 %s，实际：%v", want, ps)
		}
	}
}

func TestKeyProblems(t *testing.T) {
	ok := "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----"
	if ps := KeyProblems(ok); len(ps) > 0 {
		t.Errorf("正常密钥不应报问题：%v", ps)
	}
	if ps := KeyProblems("  \n\t "); len(ps) == 0 {
		t.Error("空密钥必须报问题")
	}
	// 贴成 AppSecret 是最常见的误操作
	if ps := KeyProblems("a1b2c3d4e5f6g7h8i9j0"); len(ps) == 0 {
		t.Error("把 AppSecret 当密钥贴上必须报问题")
	}
	// 粘贴被截断
	if ps := KeyProblems("-----BEGIN RSA PRIVATE KEY-----\nMIIabc"); len(ps) == 0 {
		t.Error("不完整的密钥必须报问题")
	}
}

func TestNormalizeKeyStripsCRLF(t *testing.T) {
	got := normalizeKey("  -----BEGIN RSA PRIVATE KEY-----\r\nMIIabc\r\n-----END RSA PRIVATE KEY-----\r\n  ")
	want := "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----"
	if got != want {
		t.Errorf("应去掉首尾空白并把 CRLF 转成 LF\n期望：%q\n实际：%q", want, got)
	}
}

// 静默退出：node 以 0 退出但不打结果行（miniprogram-ci 已知偶发）。
// 第一次静默退出、第二次成功 → 应自动重试并最终成功。
func TestUploadRetriesSilentExitThenSucceeds(t *testing.T) {
	dir := t.TempDir()
	cfg, _ := env(t, fakeNode(t, dir))

	// 让假 node 第一次静默退出、第二次走成功分支：用计数器文件控制。
	counter := filepath.Join(dir, "attempts")
	script := "#!/bin/sh\n" +
		"n=0; [ -f \"" + counter + "\" ] && n=$(cat \"" + counter + "\")\n" +
		"n=$((n+1)); echo $n > \"" + counter + "\"\n" +
		"if [ \"$n\" = \"1\" ]; then\n" +
		"  echo 'child process stdout: getCodeFiles: count: 150'\n" +
		"  exit 0\n" +
		"fi\n" +
		"printf '%s{\"ok\":true}\\n' '__WEICHUAN_MP_UPLOAD__'\n"
	node := filepath.Join(dir, "flaky-node")
	if err := os.WriteFile(node, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	cfg.NodeBin = node

	err := Upload(context.Background(), cfg, Request{
		AppID:   "wxabc123",
		Version: "1.0.1",
		// KeyProblems 只要求含 PRIVATE KEY 且以 ----- 结尾；这里不写成完整 PEM，
		// 避免测试夹具被 gitleaks 的 private-key 规则当成真私钥拦下。
		Key: "fake upload PRIVATE KEY-----",
	})
	if err != nil {
		t.Fatalf("第一次静默退出应自动重试并成功，实际：%v", err)
	}
}

// 静默退出连续 silentExitMaxAttempts 次仍失败 → 必须报错，不能当成功。
func TestUploadSilentExitExhaustsRetriesAndFails(t *testing.T) {
	dir := t.TempDir()
	cfg, _ := env(t, fakeNode(t, dir))

	node := filepath.Join(dir, "always-silent-node")
	script := "#!/bin/sh\necho 'compiling...'\nexit 0\n"
	if err := os.WriteFile(node, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	cfg.NodeBin = node

	err := Upload(context.Background(), cfg, Request{
		AppID:   "wxabc123",
		Version: "1.0.1",
		Key:     "fake upload PRIVATE KEY-----",
	})
	if err == nil {
		t.Fatal("静默退出重试耗尽后仍应报错")
	}
	if !strings.Contains(err.Error(), "上传结果无法解析") {
		t.Errorf("应保留原错误文案，实际：%v", err)
	}
}

// upload.js 必须撑住 Node 事件循环：miniprogram-ci 的 forkProcess 对编译子进程
// 调用了 child.unref()，父进程等 IPC 结果期间若没有 ref 的 handle 会以 exit 0
// 静默退出（2026-12-27 线上 1.0.71 上传真实复现）。同时要有小于 Go 侧 5 分钟
// 的硬超时，避免网络挂死时只留一句进程被杀。
func TestUploadScriptKeepsEventLoopAlive(t *testing.T) {
	s := string(uploadJS)
	for _, want := range []string{
		"const keepAlive = setInterval(",
		"clearInterval(keepAlive)",
		"UPLOAD_HARD_TIMEOUT_MS",
		"setTimeout(",
	} {
		if !strings.Contains(s, want) {
			t.Errorf("内嵌 upload.js 缺少事件循环保活/硬超时保护：%s", want)
		}
	}
	if !strings.Contains(s, "function finish()") || !strings.Contains(s, "clearInterval(keepAlive)") {
		t.Error("finish() 必须清理保活计时器")
	}
	if n := strings.Count(s, "finish()"); n < 4 {
		t.Errorf("成功、异常、硬超时与早期参数错误路径都须调用 finish()，实际 %d 处", n)
	}
}

// 代码上传密钥经 JSON 序列化入库后换行可能变成字面量 \n（反斜杠 + n），
// Node crypto 解析不了单行 PEM，会让 miniprogram-ci 反复静默退出 / 编译卡死。
// normalizeKey 必须把字面量转义还原为真实换行，再走既有的空格复活规则。
func TestNormalizeKeyUnescapesLiteralPEMNewlines(t *testing.T) {
	// 拼接标记，避免测试常量触发 gitleaks 的 private-key 规则
	begin := "-----BEGIN " + "TEST PRIVATE KEY" + "-----"
	end := "-----END " + "TEST PRIVATE KEY" + "-----"
	escaped := begin + `\nAAAABBBB\n` + end + `\n`
	want := begin + "\nAAAABBBB\n" + end
	got := normalizeKey(escaped)
	if got != want {
		t.Fatalf("字面量 \\n 未还原为真实换行：got=%q want=%q", got, want)
	}
	if len(KeyProblems(escaped)) != 0 {
		t.Errorf("还原后的 PEM 应通过 KeyProblems：%v", KeyProblems(escaped))
	}
	// CRLF 字面量同样要还原
	crlfEscaped := begin + `\r\nAAAABBBB\r\n` + end + `\r\n`
	if got := normalizeKey(crlfEscaped); got != want {
		t.Fatalf("字面量 \\r\\n 未还原：got=%q want=%q", got, want)
	}
	// 真实换行与既有空格形态不能被破坏
	real := begin + "\nAAAABBBB\n" + end
	if got := normalizeKey(real); got != want {
		t.Fatalf("真实换行 PEM 被误改：got=%q", got)
	}
}

// upload.js 必须看住 miniprogram-ci fork 出的编译子进程（summer-compiler node，
// RSS 峰值约 600MB）：被内核 OOM 杀掉（SIGKILL）或非零退出时立刻失败并点明原因，
// 不能干等 4 分钟硬超时；上传结束后还要清掉残留子进程，别让它们继续占内存。
func TestUploadScriptWatchesCompilerChild(t *testing.T) {
	s := string(uploadJS)
	for _, want := range []string{
		"cp.fork = function",
		"编译子进程异常退出",
		"OOM",
		"killChildren()",
		"uploadSettled",
	} {
		if !strings.Contains(s, want) {
			t.Errorf("内嵌 upload.js 缺少编译子进程看护：%s", want)
		}
	}
	finishIdx := strings.Index(s, "function finish()")
	if finishIdx < 0 {
		t.Fatal("找不到 finish()")
	}
	body := s[finishIdx:]
	if end := strings.Index(body, "}"); end < 0 || !strings.Contains(body[:end], "killChildren()") {
		t.Error("finish() 必须调用 killChildren() 清理残留编译子进程")
	}
	if strings.Contains(s, "emit({ ok: true })\n  process.exit(0)") {
		t.Error("成功路径不能立刻 process.exit(0)：管道写 stdout 可能被截断丢结果行")
	}
}

// 真实 node 行为用例：编译子进程被 SIGKILL（模拟 OOM）杀掉时，必须立刻拿到
// 结构化错误（含「编译子进程异常退出」/SIGKILL/OOM），而不是挂满 4 分钟。
func TestUploadFailsFastWhenCompilerChildKilled(t *testing.T) {
	nodeBin, err := exec.LookPath("node")
	if err != nil {
		t.Skip("环境里没有 node，跳过真实 node 行为用例（静态守门仍覆盖）")
	}
	cfg, _ := env(t, nodeBin)
	ciDir := filepath.Join(cfg.ModuleDir, "node_modules", "miniprogram-ci")
	write := func(name, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(ciDir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("package.json", `{"name":"miniprogram-ci","version":"0.0.0","main":"index.js"}`)
	write("index.js",
		"const cp = require('child_process')\n"+
			"exports.Project = class { constructor(o) { this.o = o } }\n"+
			"exports.upload = function () {\n"+
			"  const child = cp.fork(require.resolve('./child.js'), [], { stdio: ['pipe', 'pipe', 'pipe', 'ipc'] })\n"+
			"  child.unref()\n"+
			"  return new Promise(function () {})\n"+
			"}\n")
	write("child.js", "process.kill(process.pid, 'SIGKILL')\n")

	// 给一个短超时：万一回归成「挂到硬超时」，用例 5 秒就红，不会拖住 CI 5 分钟
	cfg.Timeout = 5 * time.Second
	start := time.Now()
	err = Upload(context.Background(), cfg, Request{
		AppID:   "wxabc123",
		Version: "1.0.1",
		Key:     "fake upload PRIVATE KEY-----",
	})
	if err == nil {
		t.Fatal("编译子进程被 SIGKILL 杀掉时必须失败，不能当成功")
	}
	msg := err.Error()
	for _, want := range []string{"编译子进程异常退出", "SIGKILL", "OOM"} {
		if !strings.Contains(msg, want) {
			t.Errorf("错误信息应包含 %q，实际：%s", want, msg)
		}
	}
	if d := time.Since(start); d > 15*time.Second {
		t.Errorf("应快速失败（不等 4 分钟硬超时），实际耗时 %s", d)
	}
}

// 真实 node 行为用例：上传成功后残留的编译子进程必须被收掉，不能继续占着内存。
func TestUploadKillsLingeringCompilerChildOnSuccess(t *testing.T) {
	nodeBin, err := exec.LookPath("node")
	if err != nil {
		t.Skip("环境里没有 node，跳过真实 node 行为用例（静态守门仍覆盖）")
	}
	cfg, _ := env(t, nodeBin)
	dir := t.TempDir()
	pidFile := filepath.Join(dir, "linger.pid")
	t.Setenv("FAKE_LINGER_PID", pidFile)
	ciDir := filepath.Join(cfg.ModuleDir, "node_modules", "miniprogram-ci")
	write := func(name, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(ciDir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("package.json", `{"name":"miniprogram-ci","version":"0.0.0","main":"index.js"}`)
	write("index.js",
		"const cp = require('child_process')\n"+
			"const fs = require('fs')\n"+
			"exports.Project = class { constructor(o) { this.o = o } }\n"+
			"exports.upload = async function () {\n"+
			"  const child = cp.fork(require.resolve('./linger.js'), [], { stdio: ['pipe', 'pipe', 'pipe', 'ipc'] })\n"+
			"  child.unref()\n"+
			"  const f = process.env.FAKE_LINGER_PID\n"+
			"  for (let i = 0; i < 200; i++) {\n"+
			"    if (fs.existsSync(f)) break\n"+
			"    await new Promise((r) => setTimeout(r, 20))\n"+
			"  }\n"+
			"}\n")
	write("linger.js",
		"const fs = require('fs')\n"+
			"fs.writeFileSync(process.env.FAKE_LINGER_PID, String(process.pid))\n"+
			"setInterval(function () {}, 1000)\n")

	cfg.Timeout = 5 * time.Second
	if err := Upload(context.Background(), cfg, Request{
		AppID:   "wxabc123",
		Version: "1.0.1",
		Key:     "fake upload PRIVATE KEY-----",
	}); err != nil {
		t.Fatalf("假上传应成功，实际：%v", err)
	}
	raw, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatalf("残留子进程没写出 pid：%v", err)
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil {
		t.Fatalf("pid 不合法：%q", raw)
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		if err := syscall.Kill(pid, 0); err != nil {
			return // ESRCH：已被收掉
		}
		if time.Now().After(deadline) {
			_ = syscall.Kill(pid, syscall.SIGKILL)
			t.Fatalf("上传成功后残留编译子进程 pid=%d 仍存活，应被 finish() 清理", pid)
		}
		time.Sleep(50 * time.Millisecond)
	}
}
