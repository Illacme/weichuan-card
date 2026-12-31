package industrypack

// 包维度的版本历史（只读）。
//
// 数据从哪来：每个已发布版本把当时的完整包 JSON 原样归档到 packs/history/<code>--<version>.json。
// 当前版本以 packs/<code>.json 为准，同时必须在 history 里留一份同名快照；两份必须逐字
// 等价（结构层面），否则说明有人改了包却没升版本，直接报错而不是给出一份对不上的历史。
//
// 为什么不手写「变更说明」：说明会很快和真实清单漂移，而设计文档 §9.1 要求每个版本
// 「必须可 diff」。这里从相邻两版的实际 JSON 结构化算出新增 / 修改 / 删除，运营看到什么
// 就是包里真改了什么。升版本流程：归档旧版快照 → 改 packs/<code>.json 的 version 与内容。

import (
	"embed"
	"fmt"
	"io/fs"
	"reflect"
	"sort"
	"strconv"
	"strings"
)

//go:embed packs/history/*.json
var packHistoryFS embed.FS

// HistoryChange 一条结构化变更。Kind 取 added / changed / removed。
type HistoryChange struct {
	Kind    string `json:"kind"`
	Section string `json:"section"`
	Target  string `json:"target"`
	Text    string `json:"text"`
}

// PackVersion 一个已归档版本；Current=true 表示它就是当前二进制里的包。
type PackVersion struct {
	Version string          `json:"version"`
	Current bool            `json:"current"`
	Changes []HistoryChange `json:"changes"`
}

// History 返回某个包的版本历史（新版本在前）。第一个版本没有上一版可比，
// 标成「初始版本」而不是伪造 diff。
func History(code string) ([]PackVersion, error) {
	return historyFromFS(packHistoryFS, code)
}

// historyFromFS 把文件系统参数化，测试可以用 fstest.MapFS 造两版清单验证 diff；
// 生产只传内嵌的 packHistoryFS。
func historyFromFS(fsys fs.FS, code string) ([]PackVersion, error) {
	current, err := Get(code)
	if err != nil {
		return nil, err
	}
	entries, err := fs.ReadDir(fsys, "packs/history")
	if err != nil {
		return nil, fmt.Errorf("读取版本历史目录失败：%w", err)
	}
	versions := make(map[string]*Pack)
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		base := strings.TrimSuffix(e.Name(), ".json")
		parts := strings.SplitN(base, "--", 2)
		if len(parts) != 2 || parts[0] != code {
			continue // 其它包的历史文件，不归本包管
		}
		version := parts[1]
		if !isSemver(version) {
			return nil, fmt.Errorf("%s：历史文件名里的版本 %q 不合法", e.Name(), version)
		}
		raw, err := fs.ReadFile(fsys, "packs/history/"+e.Name())
		if err != nil {
			return nil, fmt.Errorf("读取 %s 失败：%w", e.Name(), err)
		}
		p, err := decode(raw)
		if err != nil {
			return nil, fmt.Errorf("%s：%w", e.Name(), err)
		}
		if p.Code != code || p.Version != version {
			return nil, fmt.Errorf("%s：文件名是 %s--%s，但清单里是 %s / %s",
				e.Name(), code, version, p.Code, p.Version)
		}
		if _, dup := versions[version]; dup {
			return nil, fmt.Errorf("包 %s 的版本 %s 有两份历史快照", code, version)
		}
		if compareSemver(version, current.Version) > 0 {
			return nil, fmt.Errorf("包 %s 的历史版本 %s 高于当前版本 %s", code, version, current.Version)
		}
		versions[version] = p
	}
	if len(versions) == 0 {
		return nil, fmt.Errorf("包 %s 没有版本快照：请把当前清单归档为 packs/history/%s--%s.json",
			code, code, current.Version)
	}
	keys := make([]string, 0, len(versions))
	for v := range versions {
		keys = append(keys, v)
	}
	sort.Slice(keys, func(i, j int) bool { return compareSemver(keys[i], keys[j]) < 0 })
	if keys[len(keys)-1] != current.Version {
		return nil, fmt.Errorf("包 %s 当前版本 %s 没有历史快照（最大只到 %s）：升版本前必须先把旧清单归档",
			code, current.Version, keys[len(keys)-1])
	}
	if !reflect.DeepEqual(versions[current.Version], current) {
		return nil, fmt.Errorf("包 %s 当前版本 %s 的历史快照与 packs/%s.json 不一致：改清单必须升版本并归档旧版",
			code, current.Version, code)
	}

	out := make([]PackVersion, 0, len(keys))
	for i := len(keys) - 1; i >= 0; i-- {
		v := keys[i]
		var changes []HistoryChange
		if i == 0 {
			changes = []HistoryChange{{Kind: "added", Section: "版本", Target: v, Text: "初始版本"}}
		} else {
			changes = diffPack(versions[keys[i-1]], versions[v])
			if len(changes) == 0 {
				changes = []HistoryChange{{
					Kind: "changed", Section: "版本", Target: v, Text: "仅版本号变更，清单内容未变",
				}}
			}
		}
		out = append(out, PackVersion{Version: v, Current: v == current.Version, Changes: changes})
	}
	return out, nil
}

func semverParts(v string) ([3]int, bool) {
	var out [3]int
	if !isSemver(v) {
		return out, false
	}
	for i, s := range strings.Split(v, ".") {
		n, err := strconv.Atoi(s)
		if err != nil {
			return [3]int{}, false
		}
		out[i] = n
	}
	return out, true
}

func compareSemver(a, b string) int {
	pa, oka := semverParts(a)
	pb, okb := semverParts(b)
	if !oka || !okb {
		return strings.Compare(a, b)
	}
	for i := 0; i < 3; i++ {
		if pa[i] < pb[i] {
			return -1
		}
		if pa[i] > pb[i] {
			return 1
		}
	}
	return 0
}

func addChange(out *[]HistoryChange, kind, section, target, old, new string) {
	var text string
	switch kind {
	case "added":
		if new == "" || new == target {
			text = fmt.Sprintf("新增%s「%s」", section, target)
		} else {
			text = fmt.Sprintf("新增%s「%s」：%s", section, target, new)
		}
	case "removed":
		if old == "" || old == target {
			text = fmt.Sprintf("移除%s「%s」", section, target)
		} else {
			text = fmt.Sprintf("移除%s「%s」（原：%s）", section, target, old)
		}
	default:
		text = fmt.Sprintf("%s「%s」：%s → %s", section, target, old, new)
	}
	*out = append(*out, HistoryChange{Kind: kind, Section: section, Target: target, Text: text})
}

func strPtr(s *string) string {
	if s == nil {
		return "未设定"
	}
	return *s
}

func boolPtr(b *bool) string {
	if b == nil {
		return "未设定"
	}
	if *b {
		return "开启"
	}
	return "关闭"
}

func intPtr(n *int) string {
	if n == nil {
		return "未设定"
	}
	return strconv.Itoa(*n)
}

func scalarChange(out *[]HistoryChange, kind, section, target, old, new string) {
	if old == new {
		return
	}
	addChange(out, kind, section, target, old, new)
}

func diffPack(prev, next *Pack) []HistoryChange {
	out := make([]HistoryChange, 0)
	scalarChange(&out, "changed", "名称", "包名称", prev.Name, next.Name)
	scalarChange(&out, "changed", "描述", "包描述", prev.Description, next.Description)
	scalarChange(&out, "changed", "状态", "包状态", prev.Status, next.Status)

	scalarChange(&out, "changed", "外观风格", "styleId", prev.Appearance.StyleID, next.Appearance.StyleID)
	scalarChange(&out, "changed", "品牌色", "brandColorId", strPtr(prev.Appearance.BrandColorID), strPtr(next.Appearance.BrandColorID))
	scalarChange(&out, "changed", "主色浓度", "bgGradientStrength", intPtr(prev.Appearance.BgGradientStrength), intPtr(next.Appearance.BgGradientStrength))
	scalarChange(&out, "changed", "风格预设", "stylePresetId", prev.Appearance.StylePresetID, next.Appearance.StylePresetID)
	diffStringMap(&out, "模块变体", prev.Appearance.Variants, next.Appearance.Variants)

	type textField struct {
		label      string
		prev, next *string
	}
	for _, f := range []textField{
		{"企业简介标题", prev.Content.IntroTitle, next.Content.IntroTitle},
		{"业绩标题", prev.Content.AchievementTitle, next.Content.AchievementTitle},
		{"服务标题", prev.Content.ServiceTitle, next.Content.ServiceTitle},
		{"留资标题", prev.Content.LeadEntryTitle, next.Content.LeadEntryTitle},
	} {
		scalarChange(&out, "changed", "板块标题", f.label, strPtr(f.prev), strPtr(f.next))
	}
	scalarChange(&out, "changed", "流程开关", "留资入口", boolPtr(prev.Workflow.ShowLeadEntry), boolPtr(next.Workflow.ShowLeadEntry))
	scalarChange(&out, "changed", "流程开关", "留资承诺天数", intPtr(prev.Workflow.LeadPromiseDays), intPtr(next.Workflow.LeadPromiseDays))

	diffCategories(&out, prev.Categories, next.Categories)
	diffFields(&out, prev.Fields, next.Fields)
	diffSet(&out, "推荐图标", prev.Assets.IconKeywords, next.Assets.IconKeywords)
	diffSet(&out, "推荐封面", prev.Assets.CoverKeywords, next.Assets.CoverKeywords)
	diffSet(&out, "推荐海报", prev.Assets.PosterKeywords, next.Assets.PosterKeywords)
	diffPoster(&out, prev.Poster, next.Poster)
	diffSet(&out, "看板维度", prev.Dashboard.Dimensions, next.Dashboard.Dimensions)
	diffSet(&out, "看板卡片", prev.Dashboard.Cards, next.Dashboard.Cards)
	diffSet(&out, "授权依赖", prev.Features, next.Features)

	sort.Slice(out, func(i, j int) bool {
		if out[i].Section != out[j].Section {
			return out[i].Section < out[j].Section
		}
		if out[i].Target != out[j].Target {
			return out[i].Target < out[j].Target
		}
		if out[i].Kind != out[j].Kind {
			return out[i].Kind < out[j].Kind
		}
		return out[i].Text < out[j].Text
	})
	return out
}

// diffPoster 海报默认值变更：模板 / 字体 / 文字配色 / 默认标语四个标量 +
// 朋友圈文案模板按集合增删。老版本没有 poster 时按空值比较（新增项都会显示为「新增」）。
func diffPoster(out *[]HistoryChange, prev, next *Poster) {
	pick := func(p *Poster, f func(*Poster) string) string {
		if p == nil {
			return ""
		}
		return f(p)
	}
	scalarChange(out, "changed", "海报版式", "template",
		pick(prev, func(p *Poster) string { return p.Template }),
		pick(next, func(p *Poster) string { return p.Template }))
	scalarChange(out, "changed", "海报文字配色", "textColor",
		pick(prev, func(p *Poster) string { return p.TextColor }),
		pick(next, func(p *Poster) string { return p.TextColor }))
	scalarChange(out, "changed", "海报字体", "posterFont",
		pick(prev, func(p *Poster) string { return p.PosterFont }),
		pick(next, func(p *Poster) string { return p.PosterFont }))
	scalarChange(out, "changed", "海报默认标语", "customText",
		pick(prev, func(p *Poster) string { return p.CustomText }),
		pick(next, func(p *Poster) string { return p.CustomText }))
	var pc, nc []string
	if prev != nil {
		pc = prev.Copywriting
	}
	if next != nil {
		nc = next.Copywriting
	}
	diffSet(out, "朋友圈文案", pc, nc)
}

func diffStringMap(out *[]HistoryChange, section string, prev, next map[string]string) {
	keys := make(map[string]bool, len(prev)+len(next))
	for k := range prev {
		keys[k] = true
	}
	for k := range next {
		keys[k] = true
	}
	list := make([]string, 0, len(keys))
	for k := range keys {
		list = append(list, k)
	}
	sort.Strings(list)
	for _, k := range list {
		pv, pok := prev[k]
		nv, nok := next[k]
		switch {
		case !pok:
			addChange(out, "added", section, k, "", nv)
		case !nok:
			addChange(out, "removed", section, k, pv, "")
		default:
			scalarChange(out, "changed", section, k, pv, nv)
		}
	}
}

func diffSet(out *[]HistoryChange, section string, prev, next []string) {
	a := make(map[string]bool, len(prev))
	b := make(map[string]bool, len(next))
	for _, s := range prev {
		a[s] = true
	}
	for _, s := range next {
		b[s] = true
	}
	keys := make(map[string]bool, len(a)+len(b))
	for s := range a {
		keys[s] = true
	}
	for s := range b {
		keys[s] = true
	}
	list := make([]string, 0, len(keys))
	for s := range keys {
		list = append(list, s)
	}
	sort.Strings(list)
	for _, s := range list {
		switch {
		case !a[s]:
			addChange(out, "added", section, s, "", s)
		case !b[s]:
			addChange(out, "removed", section, s, s, "")
		}
	}
}

func diffCategories(out *[]HistoryChange, prev, next []Category) {
	a := make(map[string]Category, len(prev))
	b := make(map[string]Category, len(next))
	for _, c := range prev {
		a[c.Name] = c
	}
	for _, c := range next {
		b[c.Name] = c
	}
	names := make(map[string]bool, len(a)+len(b))
	for n := range a {
		names[n] = true
	}
	for n := range b {
		names[n] = true
	}
	list := make([]string, 0, len(names))
	for n := range names {
		list = append(list, n)
	}
	sort.Strings(list)
	for _, n := range list {
		old, oka := a[n]
		cur, okb := b[n]
		switch {
		case !oka:
			addChange(out, "added", "分类", n, "", strconv.Itoa(cur.Sort))
			// 新增分类时若声明了默认封面，也要能看出用的是哪张图，
			// 否则运营在版本历史里只看到分类名和排序，不知道换了素材。
			scalarChange(out, "added", "分类默认封面", n, "", cur.IconAssetID)
		case !okb:
			addChange(out, "removed", "分类", n, strconv.Itoa(old.Sort), "")
			scalarChange(out, "removed", "分类默认封面", n, old.IconAssetID, "")
		default:
			scalarChange(out, "changed", "分类排序", n, strconv.Itoa(old.Sort), strconv.Itoa(cur.Sort))
			scalarChange(out, "changed", "分类默认封面", n, old.IconAssetID, cur.IconAssetID)
		}
	}
}

func diffFields(out *[]HistoryChange, prev, next []Field) {
	a := make(map[string]Field, len(prev))
	b := make(map[string]Field, len(next))
	for _, f := range prev {
		a[f.Key] = f
	}
	for _, f := range next {
		b[f.Key] = f
	}
	keys := make(map[string]bool, len(a)+len(b))
	for k := range a {
		keys[k] = true
	}
	for k := range b {
		keys[k] = true
	}
	list := make([]string, 0, len(keys))
	for k := range keys {
		list = append(list, k)
	}
	sort.Strings(list)
	for _, k := range list {
		old, oka := a[k]
		cur, okb := b[k]
		switch {
		case !oka:
			addChange(out, "added", "字段", k, "", cur.Label)
		case !okb:
			addChange(out, "removed", "字段", k, old.Label, "")
		default:
			scalarChange(out, "changed", "字段名称", k, old.Label, cur.Label)
			scalarChange(out, "changed", "字段类型", k, old.Type, cur.Type)
			scalarChange(out, "changed", "填写范围", k, old.Scope, cur.Scope)
			scalarChange(out, "changed", "字段选项", k, strings.Join(old.Options, "、"), strings.Join(cur.Options, "、"))
			scalarChange(out, "changed", "字段排序", k, strconv.Itoa(old.Sort), strconv.Itoa(cur.Sort))
		}
	}
}
