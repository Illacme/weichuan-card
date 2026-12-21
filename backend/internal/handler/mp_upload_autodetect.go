package handler

// 上传环境自动探测：让全新部署在系统设置里留空时也能上传代码。
//
// 为什么要探测：node / miniprogram-ci 目录 / 源码目录都是「服务器上有什么」
// 的部署事实，不是业务决策。新装一套系统时，运维往往还没在界面配这些路径，
// 就直接点了上传——探活报「未配置 xxx」，他得先去查 node 装在哪、ci 装在哪、
// 源码放哪，纯体力活。这里按服务器实际布局探测一个合理值填进去。
//
// 边界（很重要）：
//   - 探测只填空，不覆盖显式配置。显式值（系统设置 / 环境变量）永远优先。
//   - 探测是请求期的临时值，不写库、不改 env——下次请求重新探测，
//     运维在界面配了值就立刻以配的为准，不存在「探测值被缓存住」。
//   - node / ci 目录是服务器级共享事实，探测相对安全。
//   - 源码目录承载「哪个企业的代码」的业务语义，不能取第一个工程目录——
//     一台服务器上常有多套源码（平台 / 各企业）。这里按企业 appid 匹配
//     project.config.json 里的 appid，匹配才采用，匹配不上就保持空。
//
// 调用点：mpUploadCfgFor —— 探活与上传的唯一汇合处，保证两者口径一致。

import (
	"encoding/json"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"weichuan/internal/mpupload"
	"weichuan/internal/pathpick"
)

// autoDetectRoots 探测起点：pathpick 的默认白名单根（/www /opt /home ...）。
// 复用 pathpick 的候选集合，避免两处各维护一份根目录清单。pathpick 不导出
// defaultRoots，这里用一次 Suggest 间接拿到——但更直接的是列一份等价的默认值；
// 为避免漂移，改为对每种 Kind 直接用 pathpick.Suggest 的候选，源码目录除外
// （Suggest 深度不够，见 autoDetectSourceDir 的说明）。
func autoDetectRoots() []string {
	return []string{"/www", "/opt", "/srv", "/usr/local", "/usr/src", "/var/www", "/home", "/root", "/data", "/app", "/mnt"}
}

// autoDetectNode 探测 node 可执行文件。
// PATH 优先（与 DefaultNodeBin="node" 同口径），解析软链后回绝对路径，
// 避免每次上传都依赖进程的 PATH 是否恰好带了 node。
func autoDetectNode() string {
	p, err := exec.LookPath("node")
	if err != nil {
		return ""
	}
	if rp, rerr := filepath.EvalSymlinks(p); rerr == nil {
		p = rp
	}
	return p
}

// autoDetectModuleDir 探测装了 miniprogram-ci 的目录。
// 复用 pathpick.Suggest（它只做浅扫 + 白名单 + 徽标识别，安全且有预算），
// 取第一个命中「已装 miniprogram-ci」的候选。ci 目录是服务器级共享依赖，
// 取第一个不会串企业。
func autoDetectModuleDir(roots []string) string {
	for _, s := range pathpick.Suggest(mpupload.KindModuleDir, roots) {
		if ok, _ := mpupload.CheckPath(mpupload.KindModuleDir, s.Path); ok {
			return s.Path
		}
	}
	return ""
}

// autoDetectSourceDir 按 appid 探测该企业的小程序源码目录。
//
// 不能用 pathpick.Suggest 的第一个工程目录：一台服务器上平台包 / 各企业包并存，
// 取错就把 A 的代码传到 B 的小程序。这里遍历候选根下的工程目录，读
// project.config.json 的 appid，只有与当前企业 appid 完全一致才采用。
//
// 深度：产物常放在 <root>/wwwroot/<站点>/miniprogram/<profile>/，从 /www 算深度 4，
// 比 pathpick 的 scanMaxDepth=3 深一层，所以这里单独扫、放到 5。仍设上限防扫爆。
func autoDetectSourceDir(roots []string, appid string) string {
	appid = strings.TrimSpace(appid)
	if appid == "" || strings.EqualFold(appid, "touristappid") {
		// 平台包用 touristappid，不对应任何真实企业；别拿它去匹配。
		return ""
	}
	const (
		maxDepth = 5
		maxVisit = 3000
	)
	visited := 0
	var found string
	for _, raw := range roots {
		root := filepath.Clean(raw)
		if root == "" {
			continue
		}
		// 根本身可能不存在（如 /mnt 空挂载），跳过。
		if _, err := os.Stat(root); err != nil {
			continue
		}
		_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil || found != "" || visited >= maxVisit {
				if found != "" || visited >= maxVisit {
					return filepath.SkipAll
				}
				return nil // 单个条目读不到就跳过，不中断整次探测
			}
			if !d.IsDir() {
				return nil
			}
			visited++
			depth := depthFrom(path, root)
			if depth > maxDepth {
				return filepath.SkipDir
			}
			// 敏感点目录不进（与 pathpick 同口径，避免探测变成文件枚举）。
			if strings.HasPrefix(d.Name(), ".") && d.Name() != "." {
				return filepath.SkipDir
			}
			cfgPath := filepath.Join(path, "project.config.json")
			b, rerr := os.ReadFile(cfgPath)
			if rerr != nil {
				return nil
			}
			var proj struct {
				AppID string `json:"appid"`
			}
			if json.Unmarshal(b, &proj) != nil || strings.TrimSpace(proj.AppID) != appid {
				return nil
			}
			found = path
			return filepath.SkipAll
		})
		if found != "" {
			break
		}
	}
	return found
}

// depthFrom 返回 path 相对 root 的目录层级（root 自身算 0）。
func depthFrom(path, root string) int {
	rel, err := filepath.Rel(root, path)
	if err != nil || rel == "." {
		return 0
	}
	return len(strings.Split(filepath.ToSlash(rel), "/"))
}

// autoDetectUploadCfg 只填空：显式配了的字段原样保留，空的才探测。
// roots 是探测起点（源码目录 / ci 目录），appid 是当前企业的 AppID。
func autoDetectUploadCfg(cfg mpupload.Config, roots []string, appid string) mpupload.Config {
	if strings.TrimSpace(cfg.NodeBin) == "" {
		cfg.NodeBin = autoDetectNode()
	}
	if strings.TrimSpace(cfg.ModuleDir) == "" {
		cfg.ModuleDir = autoDetectModuleDir(roots)
	}
	if strings.TrimSpace(cfg.SourceDir) == "" {
		cfg.SourceDir = autoDetectSourceDir(roots, appid)
	}
	return cfg
}
