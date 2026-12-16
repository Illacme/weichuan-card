// Package stylepreset 是风格系统 v2 的「合同层」：模块变体（module variant）、
// 设计令牌（design token）与预设组合（style preset）的唯一白名单定义。
//
// 这是第 0 期的地基，只做数据定义与校验，**不接端上渲染**：
//   - 现有 44 组风格（4 布局族 × 11 色系）的真值仍在 mptemplate 包，观感逐字不变；
//   - 本包定义的 variant/preset 是「未来端上会渲染什么」的合同，端上当前不使用它们；
//   - 因此这里任何改动都不会改变小程序画面，等第 1 期端上渲染落地后才有视觉意义。
//
// 为什么现在就建这个包而不是等端上一起做：
//  1. 让「行业包将来如何表达风格差异」有一次明确的、可评审的数据定义；
//  2. 白名单与校验先立住，第 1 期端上实现照此消费，避免端上各写一套 id 后对不上；
//  3. 只用纯数据 + 单元测试闭环，不碰数据库、不改公开接口、不需要真机验收。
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
// 第 2 期收敛原则（用户 2026-12-16 定）：**只保留有现成视觉的变体**。每个非 default
// 变体都映射到现有 4 套风格之一的模块版式（见 reuse 映射），视觉来自已真机验收的
// .wc-style-* 规则，不凭空设计；没有差异化视觉的变体（hero.minimal / profile.stacked /
// achievements.list / services.grid / lead 的 inline|floating|bottom）一律移除，
// 避免「选了却没变化」的摆设。lead 模块现有 4 套风格没有差异化 CSS，只留 default。
var variants = map[string][]string{
	ModuleHero:         {"default", "badge", "portrait", "sidebar"},
	ModuleProfile:      {"default", "split", "cover", "compact"},
	ModuleAchievements: {"default", "grid", "horizontal", "featured"},
	ModuleServices:     {"default", "icon-grid", "list", "cards"},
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

// ReuseStyle 返回某变体复用的现有风格 id。default 变体不挂 class、不复用（返回空串），
// 该模块沿用全局 styleId 的版式；无效 (module, variant) 也返回空串。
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
// 第 0 期只在合同层使用，尚未写入数据库或下发端上。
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
// 这是「公开接口下发已解析变体」的唯一解析口：写库侧（第 2 期才开放）与读库侧都过
// 同一份白名单，避免两处各写一套解析后一边认一边不认。
//
// 关键取舍——脏值一律回落空 map，**不返回 error**：
//   - 这一列在 0084 之前不存在，存量行读到的是空串；
//   - 第 2 期才有后台写入口，但绕过后台直接改库的脏值仍可能出现；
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
