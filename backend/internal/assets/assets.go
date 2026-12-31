// Package assets 内嵌「常用开源素材库」：PC 后台所有需要图片的位置
// （分类图标 / 服务图标 / 项目封面 / 相册 / 公司简介封面 / 公司 LOGO /
// 员工头像 / 小程序首页背景）都可以直接选内置素材，免去四处找图、按尺寸处理图。
//
// 素材由同目录 gen_library.py 生成（Lucide ISC 图标 + 程序绘制封面/LOGO/背景），
// 按「构图 motif + 配色」解耦——同款换色即可派生新款式，扩充成本低。
// 通过 go:embed 编译进二进制——单文件部署（Dockerfile 只 COPY 二进制）无需额外挂载。
// 重新生成/扩充素材：改 gen_library.py 后运行，再提交 library/ 目录。
package assets

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"
	"sync"
)

// libraryFS 内嵌整个 library/ 目录（manifest.json + CREDITS.md + 各分类素材）。
// all: 前缀保证以 . / _ 开头的文件也纳入（当前没有，防御性写法）。
//
//go:embed all:library
var libraryFS embed.FS

// Category 素材分类（选择器顶部 tab）
type Category struct {
	Key  string `json:"key"`
	Name string `json:"name"`
}

// Item 单个素材项
type Item struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Category string `json:"category"` // icon / cover / logo / avatar / background / poster
	Style    string `json:"style"`    // 视觉调性：clean / nature / luxury / soft / vivid
	File     string `json:"file"`     // library 内相对路径，如 icons/icon-house.png
	Thumb    string `json:"thumb"`    // 预览图路径（缩略版，图标/LOGO/头像与 File 相同）
	Width    int    `json:"width"`
	Height   int    `json:"height"`
	// Light：浅色底素材（平均感知亮度 >= 180）。海报页要据此把画布文字切深字系、
	// 文字配色把选项分成深底浅字系 / 浅底深字系两组；缺省 false 即按深底处理。
	Light bool `json:"light,omitempty"`
	// Group：海报主题分组（term 节气 / festival 节日 / business 商务场景），
	// 供小程序背景筛选胶囊快速过滤；仅 poster 分类有值，其余素材留空。
	Group string   `json:"group,omitempty"`
	Tags  []string `json:"tags"` // 搜索标签（中文名/别名/调性名）
}

// StyleCount 某调性在当前筛选条件下的素材数（前端据此隐藏 0 结果的调性）
type StyleCount struct {
	Key   string `json:"key"`
	Name  string `json:"name"`
	Count int    `json:"count"`
}

// Query 素材分页查询条件（全部可选，缺省给出安全默认值）
type Query struct {
	Page    int    // 1-based，<1 回落 1
	Size    int    // 每页条数，<1 回落 DefaultPageSize，>MaxPageSize 截断
	Type    string // 分类过滤："" 全部；icon / cover / logo / avatar / background / poster
	Style   string // 调性过滤："" 全部；clean / nature / luxury / soft / vivid
	Keyword string // 关键字：匹配名称或标签（大小写不敏感，中文直接子串匹配）
	// Keywords 多关键字**任一命中**即保留（与 Keyword 是 AND 关系：两个都填要同时满足）。
	//
	// 为什么单独一个字段而不是让调用方拼成一个 Keyword：行业包给的是几个平级关键词
	// （「工程」「配电」），拼成字符串就只能当子串用，等于要求名称里出现「工程配电」，
	// 一条都查不到。这里的语义是并集，正好对应「本行业相关」。
	Keywords []string
}

// Result 分页结果
type Result struct {
	Items       []Item       `json:"items"`
	Total       int          `json:"total"` // 过滤后的总条数（非本页条数）
	Page        int          `json:"page"`
	Size        int          `json:"size"`
	Pages       int          `json:"pages"`       // 总页数
	StyleCounts []StyleCount `json:"styleCounts"` // 当前 分类+关键字 下各调性的素材数
}

const (
	// DefaultPageSize 选择器默认每页条数：15 = 5 列 × 3 排，弹窗内一次看全、
	// 无需滚动。选择器网格宽度约 830px、卡片最小 150px，正好排满 5 列。
	DefaultPageSize = 15
	// MaxPageSize 单页上限，防止一次拉全量
	MaxPageSize = 60
)

// Manifest 素材清单（gen_library.py 生成）
type Manifest struct {
	Version    int        `json:"version"`
	Styles     []Category `json:"styles"`     // 视觉调性（第二筛选维度）
	Categories []Category `json:"categories"` // 用途分类（第一筛选维度）
	Items      []Item     `json:"items"`
}

var (
	loadOnce sync.Once
	manifest *Manifest
	loadErr  error
)

// Load 读取并缓存内嵌 manifest.json（首次调用解析，之后零成本）
func Load() (*Manifest, error) {
	loadOnce.Do(func() {
		data, err := libraryFS.ReadFile("library/manifest.json")
		if err != nil {
			loadErr = fmt.Errorf("读取素材清单失败: %w", err)
			return
		}
		var m Manifest
		if err := json.Unmarshal(data, &m); err != nil {
			loadErr = fmt.Errorf("解析素材清单失败: %w", err)
			return
		}
		if len(m.Items) == 0 {
			loadErr = fmt.Errorf("素材清单为空")
			return
		}
		manifest = &m
	})
	return manifest, loadErr
}

// PosterAssetRev 海报缩略图缓存的 revision：只由 poster / background 两类素材
// 的 id + 缩略图路径派生，与 Manifest.Version（全库 974 项）刻意分开。
// 用全库版本会让「改了一个图标」也把小程序里 110 张海报缓存全部判失效，
// 下一进海报页就后台重下 1MB——用户什么都没看到，只觉得突然变慢。
// 读不到清单时返回空串，端上据此走远端，不拿假版本号骗缓存。
func PosterAssetRev() string {
	m, err := Load()
	if err != nil {
		return ""
	}
	return posterAssetRev(m)
}

func posterAssetRev(m *Manifest) string {
	rows := make([]string, 0, len(m.Items))
	for _, it := range m.Items {
		if it.Category != "poster" && it.Category != "background" {
			continue
		}
		thumb := it.Thumb
		if thumb == "" {
			thumb = it.File
		}
		rows = append(rows, it.Category+"|"+it.ID+"|"+thumb)
	}
	// 排序让 revision 与清单顺序无关：生成脚本调整派生顺序时不应重下缓存。
	sort.Strings(rows)
	var b strings.Builder
	for _, r := range rows {
		b.WriteString(r)
		b.WriteByte('\n')
	}
	sum := sha256.Sum256([]byte(b.String()))
	return hex.EncodeToString(sum[:])[:16]
}

// Find 按素材 ID 查找（不存在返回 error）
func Find(id string) (*Item, error) {
	m, err := Load()
	if err != nil {
		return nil, err
	}
	for i := range m.Items {
		if m.Items[i].ID == id {
			return &m.Items[i], nil
		}
	}
	return nil, fmt.Errorf("素材不存在: %s", id)
}

// List 按条件分页查询素材（纯内存过滤：素材静态内嵌且量级百级，无需索引）。
// 参数非法时不报错，按安全默认处理（Page<1 → 1；Size<1 → 24；Size>60 → 60）。
func List(q Query) Result {
	m, err := Load()
	if err != nil {
		return Result{Items: []Item{}, Page: 1, Size: DefaultPageSize}
	}
	kw := strings.ToLower(strings.TrimSpace(q.Keyword))
	typ := strings.TrimSpace(q.Type)
	sty := strings.TrimSpace(q.Style)
	// 多关键字先归一（去空 / 去重 / 小写）：每项都要比一遍，别在循环里反复 Trim+Lower。
	// 归一后为空 = 不过滤，所以「关键词为空」必须由调用方拦掉，否则会返回全部素材
	// （推荐位会把整个图标库当成本行业常用）。
	kws := make([]string, 0, len(q.Keywords))
	seenKw := make(map[string]bool, len(q.Keywords))
	for _, k := range q.Keywords {
		k = strings.ToLower(strings.TrimSpace(k))
		if k == "" || seenKw[k] {
			continue
		}
		seenKw[k] = true
		kws = append(kws, k)
	}

	// 第一遍：按 分类 + 关键字 过滤，得到 styleCounts 的统计基数。
	// 调性计数必须排除 style 本身的影响，否则前端选中某调性后其余调性全变 0。
	base := make([]Item, 0, len(m.Items))
	for _, it := range m.Items {
		if typ != "" && it.Category != typ {
			continue
		}
		if kw != "" && !matchKeyword(it, kw) {
			continue
		}
		if len(kws) > 0 && !matchAnyKeyword(it, kws) {
			continue
		}
		base = append(base, it)
	}
	counts := styleCounts(m, base)

	matched := base
	if sty != "" {
		matched = make([]Item, 0, len(base))
		for _, it := range base {
			if it.Style == sty {
				matched = append(matched, it)
			}
		}
	}
	total := len(matched)

	size := q.Size
	if size < 1 {
		size = DefaultPageSize
	}
	if size > MaxPageSize {
		size = MaxPageSize
	}
	pages := total / size
	if total%size != 0 {
		pages++
	}
	page := q.Page
	if page < 1 {
		page = 1
	}
	if pages > 0 && page > pages {
		page = pages
	}
	start := (page - 1) * size
	end := start + size
	if start > total {
		start, end = total, total
	}
	if end > total {
		end = total
	}
	return Result{
		Items:       matched[start:end],
		Total:       total,
		Page:        page,
		Size:        size,
		Pages:       pages,
		StyleCounts: counts,
	}
}

// All 返回某分类的全部素材，不分页。
// 公开海报端点专用：海报已 89 张、背景池 77 张，超过 MaxPageSize(60)，
// 走 List 会静默截断后面 17 张——员工看不到这些图，而且没有任何报错。
// 管理端列表仍走 List 分页，不受影响。
func All(category string) []Item {
	m, err := Load()
	if err != nil {
		return []Item{}
	}
	out := make([]Item, 0, len(m.Items))
	for _, it := range m.Items {
		if it.Category == category {
			out = append(out, it)
		}
	}
	return out
}

// styleCounts 统计 base 中各调性的素材数，顺序与 manifest.styles 一致。
// 前端据此隐藏当前条件下 0 结果的调性（例如图标分类下只有「简约清晰」）。
func styleCounts(m *Manifest, base []Item) []StyleCount {
	if len(m.Styles) == 0 {
		return nil
	}
	idx := make(map[string]int, len(m.Styles))
	for _, it := range base {
		if it.Style != "" {
			idx[it.Style]++
		}
	}
	out := make([]StyleCount, 0, len(m.Styles))
	for _, s := range m.Styles {
		out = append(out, StyleCount{Key: s.Key, Name: s.Name, Count: idx[s.Key]})
	}
	return out
}

// matchKeyword 关键字匹配：名称或任一标签含关键字即命中（kw 已小写）
func matchKeyword(it Item, kw string) bool {
	if strings.Contains(strings.ToLower(it.Name), kw) {
		return true
	}
	for _, t := range it.Tags {
		if strings.Contains(strings.ToLower(t), kw) {
			return true
		}
	}
	return false
}

// matchAnyKeyword 多个关键字任一命中即算相关（kws 已小写、去重、非空）
func matchAnyKeyword(it Item, kws []string) bool {
	for _, k := range kws {
		if matchKeyword(it, k) {
			return true
		}
	}
	return false
}

// ContentType 按扩展名推断素材 MIME（采用时写入存储用）
func ContentType(rel string) string {
	switch strings.ToLower(rel[strings.LastIndex(rel, ".")+1:]) {
	case "png":
		return "image/png"
	case "jpg", "jpeg":
		return "image/jpeg"
	case "webp":
		return "image/webp"
	case "gif":
		return "image/gif"
	default:
		return "application/octet-stream"
	}
}

// ReadFile 读取 library 内素材字节（rel 为 Item.File / Item.Thumb）。
// 安全：io/fs 语义拒绝含 ".." 的路径，embed 根外的文件不可达。
func ReadFile(rel string) ([]byte, error) {
	if rel == "" || strings.Contains(rel, "..") {
		return nil, os.ErrNotExist
	}
	return libraryFS.ReadFile("library/" + strings.TrimPrefix(rel, "/"))
}
