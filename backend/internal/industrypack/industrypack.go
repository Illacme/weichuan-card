// Package industrypack 行业包清单：平台侧「开通企业时一步到位」的默认值。
//
// # 与 demoseed 的边界（最容易混，先说）
//
//   - `internal/demoseed` 是**演示租户**（朗汇机电），装的是业务数据：8 个员工、
//     假案例、假线索。它只在演示 / 联调库里存在，随演示需要随便改。
//   - 本包装的是**结构与默认值**：外观档位、分类骨架、文案、推荐素材标签、流程开关。
//     它随二进制分发到每一个部署，所以绝不能出现任何具体企业的数据——否则每个
//     新开通的客户打开小程序第一眼看到的都是「廊坊市朗汇机电设备有限公司」。
//     `TestPacksCarryNoTenantData` 把这条线钉在 CI 上。
//
// # 三条从设计文档继承的约束
//
//  1. 编译内置（go:embed），后台不能上传清单；包只读，不在数据库里做包编辑器。
//  2. 开通时**复制**成租户自己的行，运行时不继承——小程序永远不读 industryPackCode。
//  3. 包不能绕过授权：用了高级风格或品牌色系就必须在 features 里声明
//     mp_template_advanced，否则会给出「未授权也要开通」的包。
//
// # 为什么 JSON 用严格解码
//
// 包里写错一个键名（`categroies`、`titel`）时，encoding/json 默认**静默忽略**，
// 包就带着零分类、零风格被应用出去，而且不报错。所以解析一律 DisallowUnknownFields：
// 宁可启动/测试时报错，也不要静默丢字段。
//
// 注意 DisallowUnknownFields 只挡「拼错」，不挡「大小写不同」：encoding/json 的
// 字段匹配本身不区分大小写，`CODE`、`styleID` 都会被正常映射到 Code / StyleID。
// 别把这个既定行为当 bug，也别指望它兜住大小写笔误。
//
// 代价是包 JSON 里不能写注释——需要说明的事写在本文档和 Pack 字段的注释里。
package industrypack

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"

	"weichuan/internal/assets"
	"weichuan/internal/customfield"
	"weichuan/internal/model"
	"weichuan/internal/mptemplate"
	"weichuan/internal/stylepreset"
)

// 包状态。deprecated 表示已退役：清单保留（已绑定旧版本的企业还要读它做 diff），
// 但**不允许再被新开通使用**——这个判断在开通入口做，清单只负责如实记录状态。
const (
	StatusStable     = "stable"
	StatusDeprecated = "deprecated"
)

// FeatureAdvancedStyle 历史上高级风格 / 品牌色系依赖的授权特性键。
//
// 2026-12-17 起内置模板全部基础可用，当前 12 个包的 features 全空，不再依赖它；
// 保留常量只为通用授权机制的兼容与测试（将来真有增值能力可复用）。
//
// 这个串必须与授权层的 features 口径一致（见 internal/license：值来自
// sys_setting.license_features 与 tenant_license.features，逗号分隔）。
// 授权层目前没有编译期白名单，所以这里只声明「本包需要的键」，真正的
// 「该租户是否已授权」由开通事务用 license.Entitlement 判定，不在这里判。
const FeatureAdvancedStyle = "mp_template_advanced"

// 长度与数量上限。取值的依据：
//   - Code / Name 与 company.industry_pack_code（VARCHAR 64）、版式里的包名宽度对齐；
//   - Title 类与 HomeLayout 的板块标题同为 32 字（后台 maxlength=32，后端
//     normalizeModuleTitle 也按 32 rune 截断），别让包能写出后台手输不出来的长度；
//   - LeadPromiseDays 与后台一致为 0~30。
const (
	MaxCodeLen        = 64
	MaxNameLen        = 32
	MaxDescLen        = 200
	MaxCategories     = 50
	MaxCategoryName   = 32
	MaxTitleLen       = 32
	MaxAssetTagLen    = 16
	MaxLeadPromiseDay = 30
	// 海报默认标语与小程序 / 后台同一上限（320 宽画布 30 字已要折两行）。
	MaxPosterTextLen = 30
	// 朋友圈文案模板条数 3~5 条、单条 80 字：运营在后台可一键复制，太长会被微信折叠。
	MinPosterCopyCount = 3
	MaxPosterCopyCount = 5
	MaxPosterCopyLen   = 80
)

// DefaultBgGradientStrength 与 HomeLayout 的数据库缺省一致（100=原色）。
// 包不声明主色浓度时按它记快照，避免老企业升级时把「没管过这一项」误判成客户改过。
const DefaultBgGradientStrength = 100

// ErrNotFound 包不存在。调用方（开通入口）应把它翻成「参数错误」而不是 500。
var ErrNotFound = errors.New("行业包不存在")

// Appearance 推荐外观：只引用 mptemplate 已有的风格与色系，不新造皮肤。
type Appearance struct {
	// StyleID 必需，必须在 mptemplate 的风格白名单里。
	StyleID string `json:"styleId"`
	// BrandColorID 为 nil 表示「用该风格的默认色」。
	// 用指针而不是空串：空串是「明确要一个空色系」这种不存在的状态，
	// 让它无法表达，比事后到处判空串更省事。
	BrandColorID *string `json:"brandColorId"`
	// BgGradientStrength 首页顶部品牌主色浓度 0~100（100=原色）。
	// nil = 本包不设定，沿用端上缺省 100；用指针才能表达「明确要 0」。
	// 只在无背景图时生效，和 HomeLayout.bg_gradient_strength 同一列。
	BgGradientStrength *int `json:"bgGradientStrength,omitempty"`
	// StylePresetID 风格系统 v2 预设 id（stylepreset.Preset.ID），空 = 不套预设。
	// 兼容预设的 variants 为空，指定它也不会改变现有观感；只有带变体的行业预设
	// 才会真正改版式。omit 空值是为了让存量 3 个包的 JSON 一个字都不用改。
	StylePresetID string `json:"stylePresetId,omitempty"`
	// Variants 在预设之上按模块覆盖的变体，只写非 default 的覆盖项。
	// 空 = 完全沿用预设；预设也为空则沿用 styleId 的兼容版式（零视觉变化）。
	// 这里的键 / 值都过 stylepreset 白名单，不让包写出端上不认识的 class。
	Variants map[string]string `json:"variants,omitempty"`
}

// EffectiveVariants 计算包应用后应落地的模块变体组合：预设打底，包的覆盖项盖在上面。
//
// 这是「预设 + override」的唯一合并口：开通首装写库、快照构建、后台出参都调它，
// 三处各写一份迟早会出现「界面说套了预设、库里却是另一套」的静默错位。
// 兼容预设的 Variants 为空，所以存量包即使指定 compat-* 也保持空组合、零视觉变化。
func EffectiveVariants(p *Pack) stylepreset.VariantMap {
	out := stylepreset.VariantMap{}
	if id := strings.TrimSpace(p.Appearance.StylePresetID); id != "" {
		if preset, ok := stylepreset.PresetByID(id); ok {
			for k, v := range preset.Variants {
				out[k] = v
			}
		}
	}
	for k, v := range p.Appearance.Variants {
		out[k] = v
	}
	return out
}

// EncodeVariants 把变体组合编码成 home_layouts.layout_variants 的存储形状：
// 空组合落空串（与第 1 期缺省一致），非空用 encoding/json 编 map（key 顺序确定）。
// 比较基线 / 落库 / 出参数都走这里，避免「语义相同、字符串不同」被误判成客户改过。
func EncodeVariants(m stylepreset.VariantMap) string {
	if len(m) == 0 {
		return ""
	}
	b, err := json.Marshal(m)
	if err != nil {
		// map[string]string 的 Marshal 没有失败路径；真失败说明数据结构被改坏，
		// 宁可落空串（= 沿用兼容版式、零视觉突变），也不要把半截 JSON 写进基线。
		return ""
	}
	return string(b)
}

// Category 分类骨架的一条。名称与排序是结构；IconAssetID 可选声明默认封面图素材引用：
//
//   - 只接受内嵌素材库里 category=icon 的素材 ID（不是 URL、不是图片文件），
//     否则包校验直接拒绝——避免写错 ID 后静默落一张空图；
//   - 应用时把它复制进上传存储（与后台「素材采用」同一条 p/library/<id>.<ext> 路径），
//     新分类写入 Icon；已有同名分类仅在 Icon 为空时补，客户换过的图绝不覆盖；
//   - 空串 = 不设默认封面（旧包 / 不需要封面的包无需补字段）。
//
// 锁定标记不在这里：is_locked 是演示租户保设计稿用的，不随包分发。
type Category struct {
	Name string `json:"name"`
	Sort int    `json:"sort"`
	// IconAssetID 分类默认封面图引用的内嵌素材 ID（assets.Item.ID，必须属于 icon 分类）。
	IconAssetID string `json:"iconAssetId,omitempty"`
}

// Poster 行业海报默认值（P0-1）：开通 / 绑包 / 换包 / 升级时写入企业自己的
// PosterTemplate（复制，不运行时继承），后台「海报模板」页可预览与一键套用。
//
// 只含企业级品牌维度：版式、文字配色、默认字体、默认标语与朋友圈文案模板。
// 元素显隐 / 头像与小程序码尺寸不放进包：各行业模板默认即可，企业管理员可自行调整；
// 员工的个人标语、字体覆盖、拖动位移与当日日期样式始终归员工自己。
// 背景推荐关键词仍由 assets.posterKeywords 表达（素材库按风格词检索），不在这里重复。
type Poster struct {
	// Template 必需，必须在 model 的 12 款版式白名单内。
	Template string `json:"template"`
	// TextColor 可选：auto / light / warm / dark / navy / forest，空串按 auto。
	TextColor string `json:"textColor,omitempty"`
	// PosterFont 可选：与封面图名称同档十种字体，空串按 default。
	PosterFont string `json:"posterFont,omitempty"`
	// CustomText 默认标语（≤30 字）；员工未填个人标语时显示，填了就覆盖。
	CustomText string `json:"customText,omitempty"`
	// Copywriting 朋友圈文案模板 3~5 条，可含 {{name}} / {{company}} 等占位符，
	// 后台展示供运营 / 企业管理员复制使用（不参与海报渲染）。
	Copywriting []string `json:"copywriting,omitempty"`
}

// Content 默认文案。全部用指针：nil = 本包不设定（沿用代码里的默认名），
// 空串 = 明确要「回落默认名」（0079 里留资标题就是这个语义）。
// 两者对小程序的呈现相同，但保留区别是为了以后做「升级 diff」时能分辨
// 「客户清空过」和「包没给过」。
type Content struct {
	IntroTitle       *string `json:"introTitle"`
	AchievementTitle *string `json:"achievementTitle"`
	ServiceTitle     *string `json:"serviceTitle"`
	LeadEntryTitle   *string `json:"leadEntryTitle"`
}

// Workflow 现有流程开关的默认值。同样用指针表达「本包不设定」。
//
// 刻意只放已经存在的开关：包的边界是「把现有列填成行业默认值」，
// 不是「新增能力」。想加新开关，先去 HomeLayout 加列，再回来扩展这里。
type Workflow struct {
	ShowLeadEntry   *bool `json:"showLeadEntry"`
	LeadPromiseDays *int  `json:"leadPromiseDays"`
}

// Assets 推荐素材：只放**标签与关键字**，不放素材 ID、更不放图片文件。
//
// 为什么不引用素材 ID：素材库会随版本增删（1018 项不是恒定的），把 id 写进包
// 等于给「包版本」与「素材库版本」绑死；标签是稳定的检索口径，且换一批素材
// 也不用改包。唯一的例外是分类级可选默认封面（Category.IconAssetID）：它是一条
// 明确的「建分类时复制一份」引用，不是推荐检索口径，校验期要求素材真实存在。
//
// **只有图标有关键词，这不是漏写**：素材库的行业维度只存在于 icon（交通/安全/
// 工程/运维/楼宇/仓储/物流/医疗/教育…每类 4 个风格变体）。
//
// 封面 / 海报是抽象构图（skyline/arcs/hex、立春/雨水…），本身无行业语义。素材库
// 给这两类按视觉调性打**风格场景词**（clean→专业/科技、luxury→高端/尊贵 等五组，
// 见 gen_library.py 的 STYLE_SCENE_TAGS），包据此拉开推荐风格——这是 coverKeywords /
// posterKeywords 的取值来源。素材上另有全库通用的行业兜底标签（商务/企业/服务，
// GENERIC_INDUSTRY_TAGS），但包不拿它做推荐（那样三包推荐完全一样、没有区分度）。
// 此前第一版按直觉写的这两组关键词在旧词表上全库 0 命中（工程/施工/电力只在图标上），
// 是永远空的静默推荐位，已删除；现在词表补齐，按分类存在性校验（见 assetTagsIn）重新接回。
// 三组关键词都按**分类**校验存在性，跨分类写标签直接报错，避免「校验过却查不到」。
type Assets struct {
	IconKeywords   []string `json:"iconKeywords"`
	CoverKeywords  []string `json:"coverKeywords,omitempty"`
	PosterKeywords []string `json:"posterKeywords,omitempty"`
}

// Dashboard 行业看板预置：维度字段名与卡片指标名。
// 已接平台跨企业看板 /api/admin/stats/industry：维度必须是本包 company 级单选/文本字段，
// 卡片必须在 ValidDashboardCard 白名单内，否则包校验直接拒绝——不是只给运营看的说明文字。
// 端上小程序不消费这里，只看落地后的企业字段值与统计接口结果。
type Dashboard struct {
	Dimensions []string `json:"dimensions"`
	Cards      []string `json:"cards"`
}

// 看板卡片白名单：只有这三种指标有真实统计口径（口径见统计接口 stat.go）。
// 导出 ValidDashboardCard 给统计接口复用，避免包校验与指标计算各写一份名单而漂移。
const (
	CardShareRate  = "shareRate"
	CardLeadCount  = "leadCount"
	CardPosterRate = "posterRate"
)

func ValidDashboardCard(key string) bool {
	switch key {
	case CardShareRate, CardLeadCount, CardPosterRate:
		return true
	default:
		return false
	}
}

// Field 行业包自带的自定义字段定义（P2）。
//
// 包只描述「结构」：key / 名称 / 类型 / 范围 / 选项 / 排序。开通 / 绑包 / 换包 /
// 升级时按 key 幂等补成租户自己的行；已存在的同名字段一律不覆盖——那是客户
// 自己的定义与值，包改版不能改掉它。校验规则复用 internal/customfield，避免
// 「包里合法、后台存不进去」这种只在客户身上现形的漂移。
type Field struct {
	Key     string   `json:"key"`
	Label   string   `json:"label"`
	Type    string   `json:"type"`
	Scope   string   `json:"scope"`
	Options []string `json:"options"`
	Sort    int      `json:"sort"`
}

// Pack 一个行业包的完整清单。
//
// 字段顺序即「开通时写入的顺序」：外观 → 分类 → 文案 → 流程，读起来像一次开通。
type Pack struct {
	Code        string     `json:"code"`
	Name        string     `json:"name"`
	Version     string     `json:"version"`
	Status      string     `json:"status"`
	Description string     `json:"description"`
	Appearance  Appearance `json:"appearance"`
	Categories  []Category `json:"categories"`
	Content     Content    `json:"content"`
	// Poster 海报默认值（可选：老包 / 老历史快照没有这个键，解码为零值 nil）。
	// nil 表示本包不设定海报默认值，不影响企业自己的海报模板。
	Poster *Poster `json:"poster,omitempty"`
	// Fields 行业专属字段定义：只负责首次补定义，运行期不读包。
	Fields    []Field   `json:"fields"`
	Assets    Assets    `json:"assets"`
	Workflow  Workflow  `json:"workflow"`
	Dashboard Dashboard `json:"dashboard"`
	// Features 本包依赖的授权特性键。空 = 只要基础版就能开通。
	Features []string `json:"features"`
}

//go:embed packs/*.json
var packFS embed.FS

var (
	loadOnce sync.Once
	packs    []*Pack
	loadErr  error
)

// All 返回全部包（按 code 升序），以及清单整体是否可用。
//
// 返回切片副本而不是内部切片：调用方一旦就地排序 / 截取，下一次调用拿到的
// 就是被动过的那份——这类 bug 只在「同一个进程里开通两家企业」时才现形。
// Pack 本身按约定只读；需要改值时先深拷贝。
func All() ([]*Pack, error) {
	loadOnce.Do(func() { packs, loadErr = parseAll() })
	if loadErr != nil {
		return nil, loadErr
	}
	return append([]*Pack(nil), packs...), nil
}

// Get 按 code 取一个包。找不到返回 ErrNotFound（不是空包 + nil error——
// 那样调用方会拿一个零值包去开通企业）。
func Get(code string) (*Pack, error) {
	list, err := All()
	if err != nil {
		return nil, err
	}
	code = strings.TrimSpace(code)
	for _, p := range list {
		if p.Code == code {
			return p, nil
		}
	}
	return nil, fmt.Errorf("%w：%s", ErrNotFound, code)
}

// parseAll 解析并校验内嵌的全部清单。
//
// 任何一个包不合法都整体失败：这层是编译期资产，坏一个说明这次提交本身有问题，
// 让它在测试和启动时报错，比「跳过坏包、用剩下的开工」安全得多。
func parseAll() ([]*Pack, error) {
	entries, err := packFS.ReadDir("packs")
	if err != nil {
		return nil, fmt.Errorf("读取内嵌包目录失败：%w", err)
	}
	out := make([]*Pack, 0, len(entries))
	seen := make(map[string]string, len(entries))
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		raw, err := packFS.ReadFile("packs/" + e.Name())
		if err != nil {
			return nil, fmt.Errorf("读取 %s 失败：%w", e.Name(), err)
		}
		p, err := decode(raw)
		if err != nil {
			return nil, fmt.Errorf("%s：%w", e.Name(), err)
		}
		if prev, dup := seen[p.Code]; dup {
			return nil, fmt.Errorf("%s：code %q 与 %s 重复", e.Name(), p.Code, prev)
		}
		seen[p.Code] = e.Name()
		if err := validate(p); err != nil {
			return nil, fmt.Errorf("%s：%w", e.Name(), err)
		}
		out = append(out, p)
	}
	if len(out) == 0 {
		// 空清单也要报错：否则「忘了提交 JSON」会表现为「开通时一个包都选不到」，
		// 而那时的日志只会说「包不存在」，没人会想到是 embed 目录空了。
		return nil, errors.New("没有找到任何行业包清单（packs/*.json 为空）")
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out, nil
}

// decode 严格解析：未知键、尾部多余内容一律报错（理由见包文档）。
func decode(raw []byte) (*Pack, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	var p Pack
	if err := dec.Decode(&p); err != nil {
		return nil, fmt.Errorf("JSON 解析失败（键名拼错或结构不符）：%w", err)
	}
	// 尾部还有内容说明文件里塞了两份 JSON，或者括号没闭合——都是明显的编辑事故。
	if dec.More() {
		return nil, errors.New("JSON 尾部有多余内容（检查括号是否闭合、是否误粘了两份清单）")
	}
	return &p, nil
}

// validate 逐项校验一个包。错误信息要能让人直接改 JSON，所以都带字段名与当前值。
func validate(p *Pack) error {
	if err := validateIdentity(p); err != nil {
		return err
	}
	if err := validateAppearance(p); err != nil {
		return err
	}
	if err := validateCategories(p.Categories); err != nil {
		return err
	}
	if err := validateContent(&p.Content); err != nil {
		return err
	}
	if err := validatePoster(p.Poster); err != nil {
		return err
	}
	if err := validateFields(p.Fields); err != nil {
		return err
	}
	if err := validateAssets(&p.Assets); err != nil {
		return err
	}
	if err := validateWorkflow(&p.Workflow); err != nil {
		return err
	}
	if err := validateDashboard(&p.Dashboard, p.Fields); err != nil {
		return err
	}
	return validateFeatures(p)
}

func validateIdentity(p *Pack) error {
	if !isPackCode(p.Code) {
		return fmt.Errorf("code %q 不合法：只能是小写字母、数字、连字符，且不能以连字符开头或结尾（≤%d 字符）", p.Code, MaxCodeLen)
	}
	if n := runeLen(p.Name); n == 0 || n > MaxNameLen {
		return fmt.Errorf("name %q 不合法：1~%d 个字", p.Name, MaxNameLen)
	}
	if !isSemver(p.Version) {
		return fmt.Errorf("version %q 不合法：必须是 MAJOR.MINOR.PATCH 三段数字，如 1.0.0", p.Version)
	}
	if p.Status != StatusStable && p.Status != StatusDeprecated {
		return fmt.Errorf("status %q 不合法：只能是 %q 或 %q", p.Status, StatusStable, StatusDeprecated)
	}
	if n := runeLen(p.Description); n > MaxDescLen {
		return fmt.Errorf("description 有 %d 个字，超过上限 %d", n, MaxDescLen)
	}
	return nil
}

func validateAppearance(p *Pack) error {
	if !mptemplate.IsValidCombo(p.Appearance.StyleID, p.Appearance.BrandColorID) {
		return fmt.Errorf("appearance 组合不合法：styleId=%q brandColorId=%v（风格与色系必须在 mptemplate 白名单里）",
			p.Appearance.StyleID, strOrNil(p.Appearance.BrandColorID))
	}
	if v := p.Appearance.BgGradientStrength; v != nil && (*v < 0 || *v > 100) {
		return fmt.Errorf("appearance.bgGradientStrength=%d 越界：只能是 0~100", *v)
	}
	// 预设 id 必须真实存在：写错一个字母不该变成「悄悄没套预设」，
	// 包是编译期资产，宁可在测试 / 启动时报错。
	if id := strings.TrimSpace(p.Appearance.StylePresetID); id != "" {
		preset, ok := stylepreset.PresetByID(id)
		if !ok {
			return fmt.Errorf("appearance.stylePresetId %q 不存在（可用预设见 stylepreset 清单）", id)
		}
		// 兼容预设是某个旧 styleId 的等价组合：它与 appearance.styleId 不一致时，
		// 库里会同时出现「风格 A 的色/全局版式」和「风格 B 的兼容语义」，没人会看懂。
		if preset.LegacyStyleID != "" && preset.LegacyStyleID != p.Appearance.StyleID {
			return fmt.Errorf("appearance.stylePresetId %q 是 %q 的兼容预设，与 appearance.styleId=%q 不一致",
				id, preset.LegacyStyleID, p.Appearance.StyleID)
		}
	}
	// 覆盖项逐个过白名单：未知模块 / 不存在的变体写进库，端上只会挂一个没有
	// CSS 规则的 class——不报错、无变化，正是最难的静默失败。
	for module, variant := range p.Appearance.Variants {
		if !stylepreset.IsValidVariant(module, variant) {
			return fmt.Errorf("appearance.variants[%q]=%q 不在变体白名单内", module, variant)
		}
	}
	return nil
}

// validateFields 校验包里的字段定义。空数组合法（大部分包不需要额外字段）。
// key 重复按整个包拒绝：两条同 key 的 JSON 条目在幂等补写时会互相覆盖，
// 结果依赖数组顺序，运营根本解释不清为什么某个字段没生效。
func validateFields(fields []Field) error {
	seen := make(map[string]bool, len(fields))
	for i, f := range fields {
		if err := customfield.ValidateKey(f.Key); err != nil {
			return fmt.Errorf("fields[%d]：%w", i, err)
		}
		if seen[f.Key] {
			return fmt.Errorf("fields[%d] key %q 重复", i, f.Key)
		}
		seen[f.Key] = true
		if err := customfield.ValidateLabel(f.Label); err != nil {
			return fmt.Errorf("fields[%d]：%w", i, err)
		}
		if !customfield.ValidType(f.Type) {
			return fmt.Errorf("fields[%d] 类型 %q 不在白名单里", i, f.Type)
		}
		if !customfield.ValidScope(f.Scope) {
			return fmt.Errorf("fields[%d] 范围 %q 只能是 company / employee", i, f.Scope)
		}
		if _, err := customfield.EncodeOptions(customfield.Type(f.Type), f.Options); err != nil {
			return fmt.Errorf("fields[%d] 选项不合法：%w", i, err)
		}
		if f.Sort < 0 {
			return fmt.Errorf("fields[%d] sort=%d 不能为负", i, f.Sort)
		}
	}
	return nil
}

func validateCategories(cats []Category) error {
	if len(cats) == 0 {
		return errors.New("categories 不能为空：新开通企业的业绩页会连 Tab 都渲染不出来")
	}
	if len(cats) > MaxCategories {
		return fmt.Errorf("categories 有 %d 条，超过上限 %d", len(cats), MaxCategories)
	}
	seen := make(map[string]bool, len(cats))
	prevSort := 0
	for i, c := range cats {
		name := strings.TrimSpace(c.Name)
		if name == "" {
			return fmt.Errorf("categories[%d] 名称为空", i)
		}
		if name != c.Name {
			return fmt.Errorf("categories[%d] 名称 %q 首尾有空白", i, c.Name)
		}
		if n := runeLen(name); n > MaxCategoryName {
			return fmt.Errorf("categories[%d] 名称 %q 有 %d 个字，超过上限 %d", i, name, n, MaxCategoryName)
		}
		if seen[name] {
			return fmt.Errorf("categories[%d] 名称 %q 重复", i, name)
		}
		seen[name] = true
		// 排序必须严格递增：数组顺序就是小程序的 Tab 顺序，重复的 sort 会让
		// 「谁在前」变得依赖数据库的返回顺序——那种顺序没人能预期。
		if c.Sort <= prevSort {
			return fmt.Errorf("categories[%d] %q 的 sort=%d 必须大于前一条的 %d", i, name, c.Sort, prevSort)
		}
		prevSort = c.Sort
		// 默认封面素材引用：可选，但写了就必须真实存在且是图标分类素材。
		// 不能只校验「全库里存在」——把封面/海报素材写进分类封面图，运行期
		// 复制出来是一张 16:9 的构图图，界面不报错但显然不是图标。
		if c.IconAssetID != "" {
			item, err := assets.Find(c.IconAssetID)
			if err != nil {
				return fmt.Errorf("categories[%d] %q 的 iconAssetId %q 不可用：%w（必须引用素材库内真实存在的素材）",
					i, name, c.IconAssetID, err)
			}
			if item.Category != "icon" {
				return fmt.Errorf("categories[%d] %q 的 iconAssetId %q 属于素材分类 %q，分类默认封面图只能引用 icon 分类素材",
					i, name, c.IconAssetID, item.Category)
			}
		}
	}
	return nil
}

// validatePoster 校验海报默认值：版式 / 配色 / 字体都必须是端上白名单内的值，
// 默认标语与文案模板不能超长、不能为空串，模板条数必须在 3~5 之间。
// 包是编译内置资产，宁可启动时报错，也不能把端上不认识的字体或超长标语写进企业模板。
func validatePoster(p *Poster) error {
	if p == nil {
		return nil
	}
	if !model.ValidPosterTemplate(p.Template) {
		return fmt.Errorf("poster.template=%q 不在版式白名单内", p.Template)
	}
	if c := strings.TrimSpace(p.TextColor); c != p.TextColor || (c != "" && !model.ValidPosterTextColor(c)) {
		return fmt.Errorf("poster.textColor=%q 不合法：只能是 auto / light / warm / dark / navy / forest 或留空", p.TextColor)
	}
	if f := strings.TrimSpace(p.PosterFont); f != p.PosterFont || (f != "" && model.NormalizeCoverNameFont(f) != f) {
		return fmt.Errorf("poster.posterFont=%q 不在字体白名单内", p.PosterFont)
	}
	if p.CustomText != "" && strings.TrimSpace(p.CustomText) != p.CustomText {
		return fmt.Errorf("poster.customText 首尾有空白")
	}
	if n := runeLen(p.CustomText); n > MaxPosterTextLen {
		return fmt.Errorf("poster.customText 有 %d 个字，超过上限 %d", n, MaxPosterTextLen)
	}
	if len(p.Copywriting) < MinPosterCopyCount || len(p.Copywriting) > MaxPosterCopyCount {
		return fmt.Errorf("poster.copywriting 有 %d 条，必须是 %d~%d 条", len(p.Copywriting), MinPosterCopyCount, MaxPosterCopyCount)
	}
	seen := make(map[string]bool, len(p.Copywriting))
	for i, s := range p.Copywriting {
		if strings.TrimSpace(s) == "" {
			return fmt.Errorf("poster.copywriting[%d] 为空", i)
		}
		if s != strings.TrimSpace(s) {
			return fmt.Errorf("poster.copywriting[%d] 首尾有空白", i)
		}
		if n := runeLen(s); n > MaxPosterCopyLen {
			return fmt.Errorf("poster.copywriting[%d] 有 %d 个字，超过上限 %d", i, n, MaxPosterCopyLen)
		}
		if seen[s] {
			return fmt.Errorf("poster.copywriting[%d] 与前面的模板重复", i)
		}
		seen[s] = true
	}
	return nil
}

func validateContent(c *Content) error {
	for _, f := range []struct {
		key string
		v   *string
	}{
		{"introTitle", c.IntroTitle},
		{"achievementTitle", c.AchievementTitle},
		{"serviceTitle", c.ServiceTitle},
		{"leadEntryTitle", c.LeadEntryTitle},
	} {
		if f.v == nil {
			continue
		}
		if n := runeLen(*f.v); n > MaxTitleLen {
			return fmt.Errorf("content.%s 有 %d 个字，超过上限 %d（后台输入框也是这个上限）", f.key, n, MaxTitleLen)
		}
	}
	return nil
}

// validateAssets 校验素材关键词：非空、不超长、不重复，且**必须在本分类真实存在**。
//
// 存在性必须按分类查（assetTagsIn("icon")），不能查全库并集——这是第一版的坑：
// 全库并集里 `工程` 确实存在（图标上有），于是「封面关键词写 工程」也能过校验，
// 而封面里根本没有这个标签，接出去就是永远空的推荐位。校验通过 ≠ 能查出东西，
// 这种假通过比不校验更糟：它让人以为已经验过了。
func validateAssets(a *Assets) error {
	// 三组关键词各自按**本分类**校验：icon 的行业词、cover/poster 的风格词
	// 不能互串（assetTagsIn 按分类建索引）。空切片 = 该分类不提供推荐，合法。
	for _, group := range []struct {
		field    string
		category string
		label    string
		keywords []string
	}{
		{"iconKeywords", "icon", "图标", a.IconKeywords},
		{"coverKeywords", "cover", "封面", a.CoverKeywords},
		{"posterKeywords", "poster", "海报", a.PosterKeywords},
	} {
		if err := validateKeywords(group.field, group.category, group.label, group.keywords); err != nil {
			return err
		}
	}
	return nil
}

// validateKeywords 校验一组关键词：非空、不超长、不重复，且必须在本分类真实存在。
//
// 存在性按分类查（assetTagsIn(category)），不能查全库并集——这是第一版的坑：
// 全库并集里 `工程` 确实存在（图标上有），于是「封面关键词写 工程」也能过校验，
// 而封面里根本没有这个标签，接出去就是永远空的推荐位。校验通过 ≠ 能查出东西，
// 这种假通过比不校验更糟：它让人以为已经验过了。
func validateKeywords(field, category, label string, keywords []string) error {
	tags, err := assetTagsIn(category)
	if err != nil {
		// 素材清单读不出来就不给过：否则标签校验会退化成「什么都不校验」，
		// 而包照样被应用出去。
		return fmt.Errorf("无法读取素材库清单，无法校验 assets：%w", err)
	}
	seen := make(map[string]bool, len(keywords))
	for i, t := range keywords {
		if t == "" {
			return fmt.Errorf("assets.%s[%d] 为空串", field, i)
		}
		if n := runeLen(t); n > MaxAssetTagLen {
			return fmt.Errorf("assets.%s[%d] %q 有 %d 个字，超过上限 %d", field, i, t, n, MaxAssetTagLen)
		}
		if seen[t] {
			return fmt.Errorf("assets.%s 里 %q 重复", field, t)
		}
		seen[t] = true
		if !tags[t] {
			return fmt.Errorf("assets.%s 引用了%s分类里不存在的标签 %q（可用标签见 manifest 中 category=%s 各项的 tags）", field, label, t, category)
		}
	}
	return nil
}

func validateWorkflow(w *Workflow) error {
	if w.LeadPromiseDays == nil {
		return nil
	}
	d := *w.LeadPromiseDays
	if d < 0 || d > MaxLeadPromiseDay {
		return fmt.Errorf("workflow.leadPromiseDays=%d 越界：0~%d（0 = 不承诺）", d, MaxLeadPromiseDay)
	}
	return nil
}

// validateDashboard 校验看板预置。维度有两条硬约束，都是为了不让看板静默空白：
//  1. dimension 必须引用本包 fields 里的一个 key——否则后台说「按区域看」，
//     客户填值的字段却根本不存在，图永远是空的；
//  2. 该字段必须 company 级、单选或文本——多选一个企业会有多个值，分组会
//     重复计数；员工级字段是「每个员工一个值」，跨企业看分布时用不上。
//
// card 必须在白名单里：统计接口只为白名单里的卡片实现了口径，写一个没实现的
// key 等于答应了运营一个永远不出现的数据。
func validateDashboard(d *Dashboard, fields []Field) error {
	byKey := make(map[string]Field, len(fields))
	for _, f := range fields {
		byKey[f.Key] = f
	}
	dimSeen := make(map[string]bool, len(d.Dimensions))
	for i, key := range d.Dimensions {
		if strings.TrimSpace(key) == "" {
			return fmt.Errorf("dashboard.dimensions[%d] 为空", i)
		}
		if dimSeen[key] {
			return fmt.Errorf("dashboard.dimensions 里 %q 重复", key)
		}
		dimSeen[key] = true
		f, ok := byKey[key]
		if !ok {
			return fmt.Errorf("dashboard.dimensions[%d] %q 在本包 fields 里不存在：看板会查不到值而静默空白", i, key)
		}
		if f.Scope != string(customfield.ScopeCompany) {
			return fmt.Errorf("dashboard.dimensions %q 字段 scope=%q，跨企业分组只能用 company 级字段", key, f.Scope)
		}
		if f.Type != string(customfield.TypeSingle) && f.Type != string(customfield.TypeText) {
			return fmt.Errorf("dashboard.dimensions %q 字段 type=%q，只能用单选/文本（多选分组会重复计数）", key, f.Type)
		}
	}
	cardSeen := make(map[string]bool, len(d.Cards))
	for i, key := range d.Cards {
		if strings.TrimSpace(key) == "" {
			return fmt.Errorf("dashboard.cards[%d] 为空", i)
		}
		if cardSeen[key] {
			return fmt.Errorf("dashboard.cards 里 %q 重复", key)
		}
		cardSeen[key] = true
		if !ValidDashboardCard(key) {
			return fmt.Errorf("dashboard.cards[%d] %q 不在卡片白名单里（shareRate/leadCount/posterRate）", i, key)
		}
	}
	return nil
}

// validateFeatures 校验授权依赖声明的键名格式与重复。
//
// 2026-12-17 起内置 4 风格 + 10 配色全部基础可用，不再有「高级组合必须声明依赖」
// 这条特化规则；通用 features 机制保留给将来真正需要授权的增值能力使用。
// 包里提前声明一个还没用到的键仍故意不报错，避免把「预声明」误判成错误。
func validateFeatures(p *Pack) error {
	seen := make(map[string]bool, len(p.Features))
	for i, f := range p.Features {
		if !isFeatureKey(f) {
			return fmt.Errorf("features[%d] %q 不合法：只能是小写字母、数字、下划线", i, f)
		}
		if seen[f] {
			return fmt.Errorf("features 里 %q 重复", f)
		}
		seen[f] = true
	}
	return nil
}

// assetTags 素材库里出现过的全部标签（惰性构建一次）。
// assetTagsIn 返回某分类下**真实出现过**的标签集合（首次调用建整份分类索引）。
//
// 按分类而不是全库并集：icon 的行业词与 cover/poster 的风格词是不同词表，
// 并集查询会让「把图标标签写进封面/海报」这种错配全部通过，而运行时一条都查不到。
func assetTagsIn(category string) (map[string]bool, error) {
	assetOnce.Do(func() {
		m, err := assets.Load()
		if err != nil {
			assetErr = err
			return
		}
		idx := make(map[string]map[string]bool, len(m.Categories))
		for _, it := range m.Items {
			set := idx[it.Category]
			if set == nil {
				set = make(map[string]bool, 32)
				idx[it.Category] = set
			}
			for _, t := range it.Tags {
				set[t] = true
			}
		}
		assetIdx = idx
	})
	if assetErr != nil {
		return nil, assetErr
	}
	return assetIdx[category], nil
}

var (
	assetOnce sync.Once
	assetIdx  map[string]map[string]bool
	assetErr  error
)

// isPackCode 小写字母 / 数字 / 连字符，首尾不能是连字符。
func isPackCode(s string) bool {
	if s == "" || len(s) > MaxCodeLen {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= 'a' && c <= 'z', c >= '0' && c <= '9':
		case c == '-':
			if i == 0 || i == len(s)-1 {
				return false
			}
		default:
			return false
		}
	}
	return true
}

// isSemver 只认 MAJOR.MINOR.PATCH 三段数字。
// 不接受 -beta / +build 这类预发布后缀：包是编译内置的，「半成品包」应该
// 干脆不提交，而不是靠版本号后缀让人以为它可以上线。
func isSemver(s string) bool {
	parts := strings.Split(s, ".")
	if len(parts) != 3 {
		return false
	}
	for _, p := range parts {
		if p == "" || len(p) > 4 {
			return false
		}
		for i := 0; i < len(p); i++ {
			if p[i] < '0' || p[i] > '9' {
				return false
			}
		}
		// 禁止前导零（01.0.0），否则 1.0.0 与 01.0.0 会被当成两个版本
		if len(p) > 1 && p[0] == '0' {
			return false
		}
	}
	return true
}

func isFeatureKey(s string) bool {
	if s == "" || len(s) > 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' {
			continue
		}
		return false
	}
	return true
}

func runeLen(s string) int {
	return len([]rune(strings.TrimSpace(s)))
}

func strOrNil(s *string) string {
	if s == nil {
		return "nil（用风格默认色）"
	}
	return fmt.Sprintf("%q", *s)
}
