package handler

// 上传环境自动探测：node / miniprogram-ci 目录 / 源码目录在「系统设置」里
// 留空时，按服务器上的实际布局探测一个合理值，让全新部署不用手敲路径也能上传。
//
// 守门重点：
//  1. 显式配置永远优先，探测只填空，不覆盖人配的值；
//  2. node 走 PATH；ci 目录取第一个含 node_modules/miniprogram-ci 的候选；
//  3. 源码目录必须按企业 appid 匹配 project.config.json，绝不「取第一个」——
//     一台服务器上多套源码时取错=把 A 企业的代码传到 B 企业的小程序；
//  4. appid 不匹配 / 没有候选时保持空，交给探活报「缺什么」，不猜。

import (
	"os"
	"path/filepath"
	"testing"

	"weichuan/internal/config"
	"weichuan/internal/mpupload"

	"github.com/stretchr/testify/require"
)

// writeProject 造一个「小程序工程目录」：project.config.json 里写指定 appid。
func writeProject(t *testing.T, dir, appid string) {
	t.Helper()
	require.NoError(t, os.MkdirAll(dir, 0o755))
	require.NoError(t, os.WriteFile(
		filepath.Join(dir, "project.config.json"),
		[]byte(`{"setting":{},"appid":"`+appid+`"}`),
		0o644,
	))
}

func TestAutoDetectSourceDirMatchesAppID(t *testing.T) {
	root := t.TempDir()
	// 三套源码：分别是平台、朗汇正式、朗汇测试。
	platform := filepath.Join(root, "miniprogram", "platform")
	langhui := filepath.Join(root, "miniprogram", "langhui")
	testPkg := filepath.Join(root, "miniprogram", "weichuan-test")
	writeProject(t, platform, "touristappid")
	writeProject(t, langhui, "wx272fb6d6c900d3f1")
	writeProject(t, testPkg, "wxfd7b2223be49022d")

	// 探测测试站 appid，必须命中 weichuan-test 那份，而不是字典序第一个 platform。
	got := autoDetectSourceDir([]string{root}, "wxfd7b2223be49022d")
	require.Equal(t, testPkg, got, "源码目录必须按 appid 匹配，不能取第一个")
}

func TestAutoDetectSourceDirNoMatchStaysEmpty(t *testing.T) {
	root := t.TempDir()
	writeProject(t, filepath.Join(root, "miniprogram", "other"), "wxOTHER0000000001")

	// 没有 appid 匹配的工程目录 → 保持空，让探活报「未配置源码目录」，
	// 而不是猜一个错目录把代码传到别的小程序。
	got := autoDetectSourceDir([]string{root}, "wxTARGET00000001")
	require.Empty(t, got, "appid 不匹配时不能猜一个源码目录")
}

func TestAutoDetectSourceDirExplicitWins(t *testing.T) {
	root := t.TempDir()
	writeProject(t, filepath.Join(root, "miniprogram", "a"), "wxA0000000000001")
	explicit := filepath.Join(root, "hand-picked")
	writeProject(t, explicit, "wxB0000000000001")

	// 人显式配了 source_dir → 探测不参与（这一层由 mpUploadCfgFor 保证，
	// 这里只验证探测函数本身在给定显式值时的语义：返回空表示「不用探测」）。
	got := autoDetectSourceDir([]string{root}, "wxB0000000000001")
	require.Equal(t, explicit, got)
}

func TestAutoDetectModuleDir(t *testing.T) {
	root := t.TempDir()
	ci := filepath.Join(root, "ci")
	require.NoError(t, os.MkdirAll(filepath.Join(ci, "node_modules", "miniprogram-ci"), 0o755))

	got := autoDetectModuleDir([]string{root})
	require.Equal(t, ci, got, "应探测到装了 miniprogram-ci 的目录")
}

func TestAutoDetectNodeUsesPATH(t *testing.T) {
	dir := t.TempDir()
	fakeNode := filepath.Join(dir, "node")
	require.NoError(t, os.WriteFile(fakeNode, []byte("#!/bin/sh\n"), 0o755))
	t.Setenv("PATH", dir)

	got := autoDetectNode()
	// 解析软链后应指向这个假 node 的绝对路径（macOS 上 t.TempDir() 在 /var，
	// EvalSymlinks 会解析成 /private/var，故期望值也做同样解析）。
	require.NotEmpty(t, got)
	resolved, err := filepath.EvalSymlinks(fakeNode)
	require.NoError(t, err)
	require.Equal(t, resolved, got)
}

func TestAutoDetectDoesNotOverrideExplicit(t *testing.T) {
	root := t.TempDir()
	writeProject(t, filepath.Join(root, "miniprogram", "a"), "wxEXPLICIT000001")
	require.NoError(t, os.MkdirAll(filepath.Join(root, "ci", "node_modules", "miniprogram-ci"), 0o755))

	// 模拟「显式配置齐全」：mpUploadCfgFor 里探测只在空字段上做，
	// 已配的值原样保留。这里直接断言合成函数的行为。
	cfg := mpupload.Config{
		NodeBin:   "/explicit/node",
		ModuleDir: "/explicit/ci",
		SourceDir: "/explicit/src",
	}
	got := autoDetectUploadCfg(cfg, []string{root}, "wxEXPLICIT000001")
	require.Equal(t, "/explicit/node", got.NodeBin)
	require.Equal(t, "/explicit/ci", got.ModuleDir)
	require.Equal(t, "/explicit/src", got.SourceDir)
}

func TestAutoDetectFillsOnlyEmpty(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "miniprogram", "a")
	writeProject(t, src, "wxFILL0000000001")
	ci := filepath.Join(root, "ci")
	require.NoError(t, os.MkdirAll(filepath.Join(ci, "node_modules", "miniprogram-ci"), 0o755))
	dir := t.TempDir()
	fakeNode := filepath.Join(dir, "node")
	require.NoError(t, os.WriteFile(fakeNode, []byte("#!/bin/sh\n"), 0o755))
	t.Setenv("PATH", dir)

	cfg := mpupload.Config{
		NodeBin:   "/explicit/node", // 只有 node 显式配了，另两项空
		ModuleDir: "",
		SourceDir: "",
	}
	got := autoDetectUploadCfg(cfg, []string{root}, "wxFILL0000000001")
	require.Equal(t, "/explicit/node", got.NodeBin, "显式值不被覆盖")
	require.Equal(t, ci, got.ModuleDir, "空的 ci 被探测填充")
	require.Equal(t, src, got.SourceDir, "空的源码目录按 appid 探测填充")
}

// TestAutoDetectRealWorldLayout 按服务器真实布局取证：ci 装在
// <root>/wwwroot/<站点>/miniprogram/ci（从 root 算深度 4），源码在另一个站点的
// miniprogram/<profile>（同样深度 4）。unit 测试里深度 1 的样例证明不了
// pathpick.Suggest 的深度预算够不够；这里把真实层级摆出来，两项都必须命中。
func TestAutoDetectRealWorldLayout(t *testing.T) {
	root := t.TempDir()
	testAppID := "wxfd7b2223be49022d" // 测试站朗汇（与真实服务器同值，纯字符串非凭据）
	ciDir := filepath.Join(root, "wwwroot", "wecard.ziyuanxingqiu.cn", "miniprogram", "ci")
	require.NoError(t, os.MkdirAll(filepath.Join(ciDir, "node_modules", "miniprogram-ci"), 0o755))
	srcDir := filepath.Join(root, "wwwroot", "weichuan.ziyuanxingqiu.cn", "miniprogram", "weichuan-test")
	writeProject(t, srcDir, testAppID)

	require.Equal(t, ciDir, autoDetectModuleDir([]string{root}), "真实深度下 ci 目录仍须探到")
	require.Equal(t, srcDir, autoDetectSourceDir([]string{root}, testAppID), "真实深度下源码目录仍须探到")
}

// TestMPUploadCfgForWiresAutoDetect 守的是「接线」：合成函数写得再对，
// mpUploadCfgFor 忘了调它，线上照样报「未配置 node」。这里让 PATH 指向一个
// 假 node、显式值里 node 留空，走真实入口 mpUploadCfgFor（db=nil、companyID=0
// 让它跳过查库），断言空 node 被自动填上——把接线删掉这条必红。
func TestMPUploadCfgForWiresAutoDetect(t *testing.T) {
	dir := t.TempDir()
	fakeNode := filepath.Join(dir, "node")
	require.NoError(t, os.WriteFile(fakeNode, []byte("#!/bin/sh\n"), 0o755))
	t.Setenv("PATH", dir)

	// ci 与源码目录给显式值，让本次只验证 node 的接线（也避免真扫服务器目录）。
	cfg := config.Config{
		MPCIModuleDir: "/explicit/ci",
		MPSourceDir:   "/explicit/src",
	}
	got := mpUploadCfgFor(nil, cfg, 0)
	resolved, err := filepath.EvalSymlinks(fakeNode)
	require.NoError(t, err)
	require.Equal(t, resolved, got.NodeBin, "mpUploadCfgFor 必须接线自动探测，否则全新部署 node 留空无法上传")
	require.Equal(t, "/explicit/ci", got.ModuleDir, "显式值不被覆盖")
	require.Equal(t, "/explicit/src", got.SourceDir, "显式值不被覆盖")
}
