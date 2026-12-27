// Package stylepreset 是风格系统 v2 的「合同层」：模块变体（module variant）、
// 设计令牌（design token）与预设组合（style preset）的唯一白名单定义。
//
// 这是风格系统 v2 的合同层：模块变体白名单 + 预设组合的唯一真值。
// 现有 44 组风格（4 布局族 × 11 色系）的真值仍在 mptemplate 包，观感逐字不变；
// 本包定义的 variant/preset 由端上 `.mv-*` 规则与后台「风格模板」第 4 步消费：
//   - 兼容预设（compat-*）的 variants 为空 = 沿用旧版式、零突变；
//   - 复用变体（见 reuse）= 逐字借用某套整体风格的单个模块版式，供逐模块微调；
//   - 成套预设（preset-*）= 自有独立版式族（magazine / directory / gallery），
//     不与任何整体风格重复，展开后经 PUT /api/admin/home-layout 的 layoutVariants
//     写入，仍过本包白名单校验。
//
// 为什么预设与单模块变体共用同一份 layout_variants 列而不另起一列：
// 两套写入口会互相覆盖且无法判断「当前是选了预设还是逐模块微调」。预设只是
// 一份快捷组合，落库后与手动选择完全等价；后端不需要知道自己是被「一键套用」的。
//
// 与 mptemplate 的边界（重要，别混）：
//   - mptemplate 答「整页布局族 + 品牌色系」——现在真正驱动小程序的存储真值；
//   - stylepreset 答「每个模块用哪个变体 + 一组令牌」——第 1 期才落地的目标模型；
//   - 兼容预设把旧的 4 个 styleId 映射成一组默认变体，保证将来切换过来时零突变。
//
// 变体是代码里实现好的有限枚举，不是自由 CSS：新增变体 = 改代码 + 发版，
// 这里的白名单就是那道「不允许任意值」的闸门。
package stylepreset

import (
	"encoding/json"
	"strings"
)

// Module 是首页可被单独换版的模块。顺序即管理端展示顺序。
// 只列真正有版式差异的模块：留资入口在 v2 里仍是内联/悬浮两档，
// 但它不承载企业内容，优先级最低，放最后。
const (
	ModuleHero         = "hero"
	ModuleProfile      = "profile"
	ModuleAchievements = "achievements"
	ModuleServices     = "services"
	ModuleLead         = "lead"
)

// Modules 全部模块 id，顺序稳定（守门测试按此比对）。
var Modules = []string{ModuleHero, ModuleProfile, ModuleAchievements, ModuleServices, ModuleLead}

// variants 是每个模块允许的变体白名单。
//
// 变体分两类，各有清楚边界：
//   - 复用变体（badge / portrait / sidebar 等 12 个）：逐字复用现有 .wc-style-* 版式，
//     供逐模块微调时「借用某一套整体风格的单个模块」；
//   - 自有变体（magazine / directory / gallery 各 4 个模块）：app.wxss 里独立的 .mv-*
//     版式，不属于任何一套整体风格，专供「整套预设一键套用」体现真正不同的特色。
//     否则「整体风格=疏排透气」与「侧栏疏排套用」会是同一套视觉换名（用户 2026-12-28 反馈）。
//
// 没有差异化视觉的摆设变体（hero.minimal / lead 的 inline|floating|bottom）一律移除。
// lead 模块 4 套整体风格与 3 套自有族都没有差异化 CSS，只留 default。
var variants = map[string][]string{
	ModuleHero:         {"default", "badge", "portrait", "sidebar", "magazine", "directory", "gallery"},
	ModuleProfile:      {"default", "split", "cover", "compact", "magazine", "directory", "gallery"},
	ModuleAchievements: {"default", "grid", "horizontal", "featured", "magazine", "directory", "gallery"},
	ModuleServices:     {"default", "icon-grid", "list", "cards", "magazine", "directory", "gallery"},
	ModuleLead:         {"default"},
}

// reuse 是每个「非 default 变体」复用的现有风格 id（mptemplate 的 styleId）。
//
// 这是第 2 期视觉的真实来源：app.wxss 里 .mv-<module>--<variant> 规则的声明逐字复制
// .wc-style-<style> 在该模块的版式规则（只复制模块选择器，不碰 token 层）。端上不变色值，
// 颜色仍由 styleId + brandColorId 两轴决定——变体只换版式，符合设计文档 §14.4
// 「变体只改结构、列数、对齐、密度、圆角、图片比例，不改变数据含义」。
//
// 语义对齐：badge=工牌单栏(ink) / portrait=竖版居中(warm) / sidebar=左色块侧栏(teal)；
// split=两栏(ink) / cover=居中大封面(warm) / compact=左图右文(teal)；
// grid=5列密(ink) / horizontal=单列横向(warm) / featured=3列阴影(teal)；
// icon-grid=方角小图标(ink) / list=3列放宽(warm) / cards=阴影卡(teal)。
var reuse = map[string]map[string]string{
	ModuleHero:         {"badge": "ink", "portrait": "warm", "sidebar": "teal"},
	ModuleProfile:      {"split": "ink", "cover": "warm", "compact": "teal"},
	ModuleAchievements: {"grid": "ink", "horizontal": "warm", "featured": "teal"},
	ModuleServices:     {"icon-grid": "ink", "list": "warm", "cards": "teal"},
}

// ReuseStyle 返回某变体复用的现有风格 id。default 与自有成套变体
// （magazine / directory / gallery）都不复用现有风格，返回空串；
// 无效 (module, variant) 也返回空串。
func ReuseStyle(module, variant string) string {
	if variant == "default" {
		return ""
	}
	return reuse[module][variant]
}

// VariantList 返回某模块的变体白名单副本；未知模块返回 nil。
// 返回副本是为了调用方改它不会污染包内状态（与 cattemplate/mptemplate 同约定）。
func VariantList(module string) []string {
	list, ok := variants[module]
	if !ok {
		return nil
	}
	return append([]string(nil), list...)
}

// IsValidVariant 判断 (module, variant) 是否在白名单内。
// 空 variant 视为非法：组合必须显式给出每个模块的取值，不许靠缺省偷偷回落。
func IsValidVariant(module, variant string) bool {
	list, ok := variants[module]
	if !ok || strings.TrimSpace(variant) == "" {
		return false
	}
	for _, v := range list {
		if v == variant {
			return true
		}
	}
	return false
}

// VariantMap 是一组模块→变体的组合值，JSON 下车即为 HomeLayout.layout_variants 的形状。
type VariantMap map[string]string

// ValidVariantMap 校验一份组合值：
//   - 每个 key 必须是已知模块；
//   - 每个 value 必须在该模块的变体白名单内。
//
// 空 map 合法：表示「没有覆盖，按兼容预设渲染」。
// 未知 key / 非法 value 一律拒绝，不做静默丢弃——写库前挡住脏值，
// 否则第 1 期端上读到未知变体会渲染成空白，而后台毫无提示。
func ValidVariantMap(m VariantMap) bool {
	for module, variant := range m {
		if !IsValidVariant(module, variant) {
			return false
		}
	}
	return true
}

// ParseVariantMap 把 HomeLayout.layout_variants 里存的 JSON 串解析成已校验的组合。
//
// 这是「公开接口下发已解析变体」的唯一解析口：写库侧与读库侧都过
// 同一份白名单，避免两处各写一套解析后一边认一边不认。
//
// 关键取舍——脏值一律回落空 map，**不返回 error**：
//   - 这一列在 0084 之前不存在，存量行读到的是空串；
//   - 绕过后台直接改库的脏值仍可能出现；
//   - 若解析失败就报错中断，访客会看到一个打不开的名片页——为一个装饰性变体
//     牺牲整页可用性不划算。空 map 的语义是「没有覆盖，沿用旧版式」，正好是
//     最安全的降级。是否留痕由调用方决定（本函数不碰全局 logger）。
//
// 返回值保证非 nil，调用方可以直接 marshal 成 {} 下发，端上拿到空对象不挂任何 .mv-*。
func ParseVariantMap(raw string) VariantMap {
	out := VariantMap{}
	v := strings.TrimSpace(raw)
	if v == "" || v == "null" {
		return out
	}
	var m VariantMap
	if err := json.Unmarshal([]byte(v), &m); err != nil {
		return out
	}
	if m == nil || !ValidVariantMap(m) {
		return out
	}
	return m
}

// Preset 是一个风格预设：一组模块变体组合 + 可读名。
//
// 注意这里没有 tokens 字段。设计文档 §14.2 的完整模型里有 design token，
// 但当前真正驱动颜色的仍是 mptemplate 的色系 + app.wxss 的 CSS 变量；
// 第 0 期不引入第二套色值真值，避免「预设里写一套色、wxss 里另一套色」的漂移。
// 令牌层等第 1 期端上能真正消费时再立，届时它取代而非并存于 mptemplate 色系。
type Preset struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	// LegacyStyleID 非空表示这是旧 4 套风格的兼容预设：端上仍按该 styleId
	// 渲染现有观感，Variants 描述的是「将来切换过来时的等价组合」。
	LegacyStyleID string     `json:"legacyStyleId,omitempty"`
	Variants      VariantMap `json:"variants"`
}

// presets 顺序即下发顺序；4 个兼容预设排前面且顺序与 mptemplate 的布局族一致。
// 每个兼容预设的 Variants 全用 default——那正是「沿用旧布局」的语义。
var presets = []Preset{
	{
		ID:            "compat-default",
		Name:          "标准均衡（兼容）",
		Description:   "沿用现有标准均衡风格的版式，零视觉变化；作为新预设体系的基线。",
		LegacyStyleID: "default",
		Variants:      VariantMap{},
	},
	{
		ID:            "compat-ink",
		Name:          "紧凑信息（兼容）",
		Description:   "沿用现有紧凑信息风格的版式，零视觉变化。",
		LegacyStyleID: "ink",
		Variants:      VariantMap{},
	},
	{
		ID:            "compat-warm",
		Name:          "宽松亲和（兼容）",
		Description:   "沿用现有宽松亲和风格的版式，零视觉变化。",
		LegacyStyleID: "warm",
		Variants:      VariantMap{},
	},
	{
		ID:            "compat-teal",
		Name:          "疏排透气（兼容）",
		Description:   "沿用现有疏排透气风格的版式，零视觉变化。",
		LegacyStyleID: "teal",
		Variants:      VariantMap{},
	},
	// 以下三套是「整套预设一键套用」的可选组合：每套四模块同属一套自有版式族
	// （magazine / directory / gallery），均不复用任何整体风格的 .wc-style-* 版式，
	// 因此无论当前整体风格选哪一款，套用后都是一套辨识度鲜明的新观感；
	// 只换版式、不改品牌配色，套用后仍可逐模块微调。
	{
		ID:          "preset-magazine",
		Name:        "杂志封面",
		Description: "方角大头像与大字号姓名、通栏横幅下左名右文、首图跨栏大图、2 列编辑式服务卡；利落硬朗的刊物排版。",
		Variants: VariantMap{
			ModuleHero:         "magazine",
			ModuleProfile:      "magazine",
			ModuleAchievements: "magazine",
			ModuleServices:     "magazine",
		},
	},
	{
		ID:          "preset-directory",
		Name:        "商务名录",
		Description: "紧凑小方头像与双列细线联系表、左窄视频右宽简介、5 列描边分类、3 列细线服务格；信息密度高的名录感。",
		Variants: VariantMap{
			ModuleHero:         "directory",
			ModuleProfile:      "directory",
			ModuleAchievements: "directory",
			ModuleServices:     "directory",
		},
	},
	{
		ID:          "preset-gallery",
		Name:        "画廊展陈",
		Description: "顶部粗色带配居中大圆头像、全宽大圆角封面配居中文字、圆形图标与大圆角柔影图卡；留白舒展的展陈感。",
		Variants: VariantMap{
			ModuleHero:         "gallery",
			ModuleProfile:      "gallery",
			ModuleAchievements: "gallery",
			ModuleServices:     "gallery",
		},
	},
}

// IsApplyable 判断一份预设是否可用于「整套一键套用」。
// 兼容预设（LegacyStyleID 非空、Variants 空）不是可套用组合——它的语义是
// 「沿用旧版式」，等价于清空覆盖；前端不得把它误当成一套新预设套用。
func IsApplyable(p Preset) bool {
	return p.LegacyStyleID == "" && len(p.Variants) > 0
}

// AllPresets 返回预设清单副本。
func AllPresets() []Preset {
	out := make([]Preset, 0, len(presets))
	for _, p := range presets {
		cp := p
		cp.Variants = VariantMap{}
		for k, v := range p.Variants {
			cp.Variants[k] = v
		}
		out = append(out, cp)
	}
	return out
}

// PresetByID 按 id 找预设，找不到返回 false。
func PresetByID(id string) (Preset, bool) {
	for _, p := range presets {
		if p.ID == id {
			return p, true
		}
	}
	return Preset{}, false
}

// CompatPresetForStyle 返回某旧 styleId 对应的兼容预设 id。
// 未知 styleId 返回空串——调用方据此拒绝，不静默兜底到 default，
// 否则一个拼错的 id 会被悄悄当成标准款，运营以为选对了。
func CompatPresetForStyle(styleID string) string {
	for _, p := range presets {
		if p.LegacyStyleID != "" && p.LegacyStyleID == styleID {
			return p.ID
		}
	}
	return ""
}
