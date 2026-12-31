package industrypack

// 行业包基线快照：开通 / 升级时记录「这个版本的包默认值是什么」。
//
// # 为什么需要它
//
// 升级要回答的唯一问题是「这项配置现在还是上次包写下的值，还是客户自己改过」。
// 只拿当前包的新默认值与租户的行比较做不到：客户把标题改成新默认恰好同名时会被
// 判成「没改过」，而把旧默认值改成别的值时，旧默认值又已经无从查起（包里只保留
// 当前版本）。所以每次成功应用都把**包当时给出的有效默认值**序列化进
// company.industry_pack_snapshot，升级时拿「当前值 vs 上次基线」判断是否被改过。
//
// # 为什么是有效默认值而不是只记包显式写了的字段
//
// 包里的 *T 字段为 nil 表示「本包不设定」（沿用建企业时的缺省）。若快照只记显式
// 值，旧包没设、新包开始设的字段就分不清「客户改过」还是「一直就是缺省」。
// 这里统一记「应用后租户行上应有的值」：包显式给了用包值，没给用建企业缺省
// （标题空串=端上回落默认名、留资入口默认开、承诺天数默认 0、外观默认
// default + 风格默认色）。该口径必须与 handler.defaultHomeLayout 一致，
// 由 handler 的 TestPackSnapshotDefaultsMatchNewCompanyLayout 对账。
//
// # 不含企业数据
//
// Snapshot 只描述包的默认值（以及上次应用时建立的分类骨架名称/排序），
// 不保存任何客户内容；category 不带 id：升级时按名称判断「已存在 / 客户删改」，
// 不靠租户行 id（不同企业 id 不同，快照也要保持与租户无关）。

import (
	"encoding/json"
	"errors"
	"strings"

	"weichuan/internal/model"
)

// SnapshotLayout 行业包应用后首页版式上应呈现的受管字段默认值。
type SnapshotLayout struct {
	StyleID      string  `json:"styleId"`
	BrandColorID *string `json:"brandColorId"`
	// BgGradientStrength 上次应用后的主色浓度。指针 + omitempty 是为了区分
	// 「老快照没有这一项」（nil）与「明确为 0」；nil 由升级计划按缺省 100 处理。
	BgGradientStrength *int   `json:"bgGradientStrength,omitempty"`
	IntroTitle         string `json:"introTitle"`
	AchievementTitle   string `json:"achievementTitle"`
	ServiceTitle       string `json:"serviceTitle"`
	LeadEntryTitle     string `json:"leadEntryTitle"`
	ShowLeadEntry      bool   `json:"showLeadEntry"`
	LeadPromiseDays    int    `json:"leadPromiseDays"`
	// LayoutVariants 应用后应落地的模块变体组合，形状与 home_layouts.layout_variants 完全相同；
	// 空串 = 沿用 styleId 兼容版式。老快照没有这个键，解码后是零值空串，向后兼容：
	// 老企业若自己改过变体，升级时会判成「客户改过」并保留，不会被静默覆盖。
	LayoutVariants string `json:"layoutVariants,omitempty"`
}

// SnapshotCategory 上次应用时包给的一条分类骨架（只记名称与排序）。
type SnapshotCategory struct {
	Name string `json:"name"`
	Sort int    `json:"sort"`
}

// SnapshotPoster 上次应用后企业海报模板上由行业包管理的企业级默认值：
// 版式 / 文字配色 / 默认字体 / 默认标语 / 朋友圈文案模板。
// 与 handler.PosterLayout 的同名字段口径一致；员工个人项与元素显隐 / 尺寸不在
// 包的管理范围内，不进基线、也不参与升级比较。
type SnapshotPoster struct {
	Template    string   `json:"template"`
	TextColor   string   `json:"textColor"`
	PosterFont  string   `json:"posterFont"`
	CustomText  string   `json:"customText"`
	Copywriting []string `json:"copywriting,omitempty"`
}

// Snapshot 一次成功应用后的基线。
type Snapshot struct {
	Version    string             `json:"version"`
	Layout     SnapshotLayout     `json:"layout"`
	Categories []SnapshotCategory `json:"categories"`
	// Poster 海报基线。指针 + omitempty：老快照没有这个键，解码为 nil；
	// nil 表示「上次应用时包没管理过海报模板」，升级时按内置默认版式判断客户改过没有。
	Poster *SnapshotPoster `json:"poster,omitempty"`
}

// errEmptySnapshotVersion 快照缺少版本号（空对象 / 被手工写坏）。
var errEmptySnapshotVersion = errors.New("快照缺少版本号")

// BuildSnapshot 由包构建「应用后应有的基线」。
//
// 指针 / 切片都复制一份：包是包级缓存，快照可能被调用方继续修改后写库。
func BuildSnapshot(p *Pack) Snapshot {
	gradient := DefaultBgGradientStrength
	if p.Appearance.BgGradientStrength != nil {
		gradient = *p.Appearance.BgGradientStrength
	}
	layout := SnapshotLayout{
		StyleID: p.Appearance.StyleID,
		// 与 HomeLayout 的数据库缺省一致：包不设定就是原色 100。
		BgGradientStrength: &gradient,
		// 与 defaultHomeLayout 的缺省一致：留资入口开、不承诺联系天数。
		ShowLeadEntry:   true,
		LeadPromiseDays: 0,
		// 预设打底 + 包的模块覆盖，编码形状与落库列一致（比较时不需再序列化）。
		LayoutVariants: EncodeVariants(EffectiveVariants(p)),
	}
	if p.Appearance.BrandColorID != nil {
		v := *p.Appearance.BrandColorID
		layout.BrandColorID = &v
	}
	if p.Content.IntroTitle != nil {
		layout.IntroTitle = *p.Content.IntroTitle
	}
	if p.Content.AchievementTitle != nil {
		layout.AchievementTitle = *p.Content.AchievementTitle
	}
	if p.Content.ServiceTitle != nil {
		layout.ServiceTitle = *p.Content.ServiceTitle
	}
	if p.Content.LeadEntryTitle != nil {
		layout.LeadEntryTitle = *p.Content.LeadEntryTitle
	}
	if p.Workflow.ShowLeadEntry != nil {
		layout.ShowLeadEntry = *p.Workflow.ShowLeadEntry
	}
	if p.Workflow.LeadPromiseDays != nil {
		layout.LeadPromiseDays = *p.Workflow.LeadPromiseDays
	}
	cats := make([]SnapshotCategory, 0, len(p.Categories))
	for _, c := range p.Categories {
		// 快照只记名称与排序：升级按名称判断分类是否已存在；默认封面素材只在
		// 首次建分类 / 补空时用，不参与基线比较（客户换过图要看现网 Icon 判断）。
		cats = append(cats, SnapshotCategory{Name: c.Name, Sort: c.Sort})
	}
	var poster *SnapshotPoster
	if p.Poster != nil {
		pc := SnapshotPoster{
			Template:   p.Poster.Template,
			TextColor:  p.Poster.TextColor,
			PosterFont: p.Poster.PosterFont,
			CustomText: p.Poster.CustomText,
		}
		// 空值按端上缺省补齐：包里没写与写明默认值在企业模板上呈现相同，
		// 基线必须是「应用后的有效值」，否则升级时会把客户没动过的项误判成改过。
		if pc.TextColor == "" {
			pc.TextColor = model.PosterTextAuto
		}
		if pc.PosterFont == "" {
			pc.PosterFont = model.CoverNameFontDefault
		}
		poster = &pc
		// 朋友圈文案也复制一份：升级时据此判断客户是否改过企业文案。
		// omitempty：老快照没有这个键，解码为 nil，由升级计划按「未配置」比较。
		if len(p.Poster.Copywriting) > 0 {
			pc.Copywriting = append([]string(nil), p.Poster.Copywriting...)
		}
	}
	return Snapshot{Version: p.Version, Layout: layout, Categories: cats, Poster: poster}
}

// EncodeSnapshot 序列化快照。
func EncodeSnapshot(s Snapshot) (string, error) {
	if s.Categories == nil {
		s.Categories = []SnapshotCategory{}
	}
	b, err := json.Marshal(s)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// DecodeSnapshot 严格解析快照：未知键 / 缺版本都报错。
//
// 快照损坏时不能「解到多少算多少」——把解析失败当成空基线再去比，会把所有字段
// 判成客户改过而静默不动，或者更糟当成没改过而覆盖客户内容。宁可拒升级。
func DecodeSnapshot(raw string) (*Snapshot, error) {
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	var s Snapshot
	if err := dec.Decode(&s); err != nil {
		return nil, err
	}
	if strings.TrimSpace(s.Version) == "" {
		return nil, errEmptySnapshotVersion
	}
	if s.Categories == nil {
		s.Categories = []SnapshotCategory{}
	}
	return &s, nil
}
