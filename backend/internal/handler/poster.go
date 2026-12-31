package handler

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"weichuan/internal/middleware"
	"weichuan/internal/model"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// 海报个性化设置（自定义背景 + 版式）。
//
// 为什么需要后端存：海报页虽然在小程序里，但员工会换手机、换微信重装——
// 只在 wx.setStorageSync 里记，换设备就全丢，还得重挑一遍背景、重调一遍版式。
// 存后端跟着员工账号走，才是「设置」而不是「这一次的选择」。
//
// 为什么用 JSON 而不是拆列：版式可选项会随需求增删（现在 4 个模板 / 5 个开关 /
// 配色 / 位移 / 头像大小，以后还会加），拆列每加一项都要写迁移 + 改 GORM 模型。
// 代价是数据库层面看不出结构，所以**校验必须在写入前做**——本文件
// normalizePosterLayout / normalizePosterBackgrounds 是唯一的准入闸口，
// 白名单外的值一律归一成默认值，脏数据进不了库（也污染不了别人的渲染）。

// 版式模板（前端 poster.ts 的 TEMPLATES 与此一一对应）。
// 常量统一定义在 model，行业包校验（industrypack）与 handler 共用同一份白名单。
const (
	PosterTemplateClassic = model.PosterTemplateClassic // 经典名片：头像左上，右侧姓名职位，下方公司/地址/电话
	PosterTemplateCenter  = model.PosterTemplateCenter  // 居中：头像居中、文字居中
	PosterTemplateMinimal = model.PosterTemplateMinimal // 极简：只姓名 + 职位 + 码
	PosterTemplateCard    = model.PosterTemplateCard    // 卡片：信息装进半透明卡片
	PosterTemplateSplit   = model.PosterTemplateSplit   // 分栏：头像在左，文字全部右对齐
	PosterTemplateLeft    = model.PosterTemplateLeft    // 大字：姓名 27px 独占一行 + 主色短线
	PosterTemplateStack   = model.PosterTemplateStack   // 清单：每行「标签 + 值」两列对齐
	PosterTemplatePoster  = model.PosterTemplatePoster  // 画报：内容下沉到中下部，上方留给背景主体
	PosterTemplateGrid    = model.PosterTemplateGrid    // 双栏：联系方式拆两列「小标签 + 值」，信息密度最高
	PosterTemplateBanner  = model.PosterTemplateBanner  // 横幅：顶部主色刊头承载头像与姓名职位，下方信息左对齐
	PosterTemplateBadge   = model.PosterTemplateBadge   // 环徽：头像套主色圆环，信息居中紧凑收拢
	PosterTemplateOverlay = model.PosterTemplateOverlay // 压卡：头像骑跨圆角信息卡上沿，卡内信息居中
)

// 文字配色。auto = 按背景自动（有背景图用浅色字，白底用深色字）；
// 其余为色系档：light / warm 浅字系（深色图底），dark / navy / forest 深字系（浅色白底）。
const (
	PosterTextAuto   = model.PosterTextAuto
	PosterTextLight  = model.PosterTextLight
	PosterTextWarm   = model.PosterTextWarm
	PosterTextDark   = model.PosterTextDark
	PosterTextNavy   = model.PosterTextNavy
	PosterTextForest = model.PosterTextForest
)

// 当日风格的日期显示预设。
// 不是自由编辑器：位置/字号任由组合很容易压住名片主体，商业产品给有限档位即可。
// quiet = 左上角小字（默认），center = 顶部居中，bold = 左上角大字，right = 右上角小字。
// 与小程序端 DAILY_DATE_OPTIONS / dailyDateSpec 一一对应。
const (
	PosterDailyDateQuiet  = "quiet"
	PosterDailyDateCenter = "center"
	PosterDailyDateBold   = "bold"
	PosterDailyDateRight  = "right"
)

// 海报字体（与封面图名称字体同一套十档，见 model.CoverNameFont*）。
// 后台「海报模板」设企业默认字体；员工在小程序「文字」页可单独覆盖，
// 未表态（空串）时跟随企业默认（见 mergePosterLayout）。
// 画布依赖系统字库 + 动态 WOFF 子集，未知档位归一到 default，老租户升级逐像素不变。
const (
	PosterFontDefault  = model.CoverNameFontDefault
	PosterFontSerif    = model.CoverNameFontSerif
	PosterFontSans     = model.CoverNameFontSans
	PosterFontYaHei    = model.CoverNameFontYaHei
	PosterFontKai      = model.CoverNameFontKai
	PosterFontFangSong = model.CoverNameFontFangSong
	PosterFontSmiley   = model.CoverNameFontSmiley
	PosterFontRound    = model.CoverNameFontRound
	PosterFontMaShan   = model.CoverNameFontMaShan
	PosterFontZhiMang  = model.CoverNameFontZhiMang
)

func normalizePosterFont(v string) string {
	return model.NormalizeCoverNameFont(v)
}

// 头像尺寸三档（画布 320×460 坐标，非物理像素）。
// 不做连续滑条：小程序里拖动调尺寸的手感很差，且三档已够区分「小清新 / 标准 / 突出」。
var posterAvatarSizes = []int{56, 72, 88}

// 二维码尺寸档位（画布像素）。0 = 自动（客户端按内容高度自适应）。
//
// 中档 104 就是改造前自动算出的上限——「没动过设置的人」选自动和选中间看到
// 的是同一张图。大档 140 是给「扫得到最重要」的场景（贴群里、打印出来），
// 320 宽画布上占 44%，还能和文字共存。
// 与小程序端 QR_SIZES 一一对应；客户端另有「不与内容重叠」的夹紧。
var posterQrSizes = []int{0, 76, 104, 140}

// 位移上限：信息区 / 二维码各自平移的画布像素（画布 320×460）。
//
// 这里曾经写死纵向 ±60、横向 ±16——那是「猜」出来的安全区，结果是两字姓名
// 拖到 16px 就被卡住，而居中模板的长公司名拖过去照样被裁掉尾字：真正的可用
// 余量取决于文字实际多宽、内容实际多高，服务端根本算不出来。
//
// 现在夹紧交给客户端按**内容包围盒**算（miniprogram/pages/poster/poster.ts
// 的 shiftRange），后端只挡「离谱值」：超过画布长边的位移在任何情况下都画不
// 出来，没有入库的理由。两边用同一个上限，客户端再怎么被改也污染不了库。
const (
	posterOffsetLimit = 480 // ≥ 画布长边 460，正常拖拽永远够用
	// maxPosterBackgrounds 自定义背景上限。上传的图会占对象存储，且选择条太长反而难挑。
	maxPosterBackgrounds = 9
	// maxPosterBgNameLen / maxPosterBgFileLen 单个背景的名称与路径长度上限（按 rune 计）。
	maxPosterBgNameLen = 24
	maxPosterBgFileLen = 512
	// maxPosterTextLen 自定义文字（一句话宣传语）上限，按 rune 计。
	// 320px 宽的画布上 30 字已经要折两行，再长只能靠省略号收尾，不如从入口拦住。
	maxPosterTextLen = 30
	// 标语样式：字号三档 + 字重两档属员工个人项，不开放个人字体家族
	// （跨机型字库不一致，也会破坏整张海报统一的字体层级）；字体族走 posterFont 企业默认 + 员工覆盖。
	posterCustomTextSizeDefault = 13
	PosterCustomTextNormal      = "normal"
	PosterCustomTextBold        = "bold"
)

var posterCustomTextSizes = []int{11, 13, 16}

// posterBgIDRe 背景 id 白名单：内置素材是 poster-xxx，自定义是 c-xxxxxxxx。
// 限制字符集是为了让 id 能安全地出现在 URL / 本地存储键里，不必再转义。
var posterBgIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{0,64}$`)

// PosterBackground 一张自定义背景图。
// ID 由客户端生成（c- + 8 位随机），后端只校验格式——服务端不需要为它建表，
// 一张图的全部信息就在这三个字段里。
type PosterBackground struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	File string `json:"file"` // /uploads/... 或 https://cdn...
}

// PosterLayout 海报版式（完整形态：每个字段都有具体值）。
// 存库与回传给客户端都用它——客户端不必再猜「这个字段没给是不是要默认」。
type PosterLayout struct {
	Template   string `json:"template"`
	ShowAvatar bool   `json:"showAvatar"`
	// 姓名可以关掉：活动海报 / 只做品牌曝光时不想露个人名字。
	// 关掉后客户端会把职位升为标题行，不会在头像旁留一条孤零零的小字。
	ShowName    bool `json:"showName"`
	ShowTitle   bool `json:"showTitle"`
	ShowCompany bool `json:"showCompany"`
	ShowAddress bool `json:"showAddress"`
	ShowPhone   bool `json:"showPhone"`
	// 座机 / 邮箱默认关：这两行以前从不出现在海报上，升级后不该让老用户
	// 突然多出两行。需要的人在「元素」里打开。
	ShowLandline bool `json:"showLandline"`
	ShowEmail    bool `json:"showEmail"`
	// 小程序码开关：关掉是纯形象海报，没有扫码入口。默认开。
	ShowQr    bool   `json:"showQr"`
	TextColor string `json:"textColor"`
	// 海报字体（内容 / 日期 / 标语全部文字共用）：企业默认 + 员工个人覆盖，
	// 空串仅用于「员工未表态」，回传给客户端的生效版式总是具体档位。
	PosterFont string `json:"posterFont"`
	// 自定义文字：一句话宣传语 / 服务承诺 / 活动信息，画在名片信息下方。
	// 存这里而不是每次现填——它更像「我的签名」，调好一次以后每张海报都带着。
	CustomText string `json:"customText"`
	// 标语字号（11/13/16）与字重（normal/bold），属员工个人项。
	CustomTextSize   int    `json:"customTextSize"`
	CustomTextWeight string `json:"customTextWeight"`
	// 信息区位移（拖动海报调整），±posterOffsetLimit。真实可用区间由客户端
	// 按内容包围盒算，这里只保证不出现画布量级的离谱值。
	OffsetX int `json:"offsetX"`
	OffsetY int `json:"offsetY"`
	// 自定义文字位移：叠在信息区位移之上，标语可单独挪到背景留白处
	CustomTextOffsetX int `json:"customTextOffsetX"`
	CustomTextOffsetY int `json:"customTextOffsetY"`
	// 二维码位移：与信息区各自独立，两者互不牵连
	QrOffsetX int `json:"qrOffsetX"`
	QrOffsetY int `json:"qrOffsetY"`
	// 二维码尺寸档位：0 = 自动（跟着内容高度自适应），其余见 posterQrSizes
	QrSize     int `json:"qrSize"`
	AvatarSize int `json:"avatarSize"`
	// 当日风格日期的有限预设。只在「跟随当日」且有当日背景时由客户端绘制，
	// 存版式里跟着员工跨设备走；不另开迁移（版式本身就是 JSON 槽）。
	DailyDateStyle string `json:"dailyDateStyle"`
}

// posterLayoutPatch 写入请求 / 读库解析用的「补丁」形态：布尔用指针。
//
// 为什么不能直接用 PosterLayout 接请求：bool 的零值就是 false，
// 无法区分「客户端没传这个字段」和「客户端明确要关掉」。
// 用完整结构接 `{}` 会得到「五个元素全关」的海报——用户发出去是一张
// 只有背景和二维码的白板，而他只是没升级客户端。指针一区分就没了歧义。
type posterLayoutPatch struct {
	Template          *string `json:"template"`
	ShowAvatar        *bool   `json:"showAvatar"`
	ShowName          *bool   `json:"showName"`
	ShowTitle         *bool   `json:"showTitle"`
	ShowCompany       *bool   `json:"showCompany"`
	ShowAddress       *bool   `json:"showAddress"`
	ShowPhone         *bool   `json:"showPhone"`
	ShowLandline      *bool   `json:"showLandline"`
	ShowEmail         *bool   `json:"showEmail"`
	ShowQr            *bool   `json:"showQr"`
	TextColor         *string `json:"textColor"`
	PosterFont        *string `json:"posterFont"`
	CustomText        *string `json:"customText"`
	CustomTextSize    *int    `json:"customTextSize"`
	CustomTextWeight  *string `json:"customTextWeight"`
	OffsetX           *int    `json:"offsetX"`
	OffsetY           *int    `json:"offsetY"`
	CustomTextOffsetX *int    `json:"customTextOffsetX"`
	CustomTextOffsetY *int    `json:"customTextOffsetY"`
	QrOffsetX         *int    `json:"qrOffsetX"`
	QrOffsetY         *int    `json:"qrOffsetY"`
	QrSize            *int    `json:"qrSize"`
	AvatarSize        *int    `json:"avatarSize"`
	DailyDateStyle    *string `json:"dailyDateStyle"`
}

// DefaultPosterLayout 新员工的初始版式：与改造前的海报完全一致，
// 保证「没调过设置的人」看到的海报和以前一模一样（升级不惊吓）。
func DefaultPosterLayout() PosterLayout {
	return PosterLayout{
		Template:         PosterTemplateClassic,
		ShowAvatar:       true,
		ShowName:         true,
		ShowTitle:        true,
		ShowCompany:      true,
		ShowAddress:      true,
		ShowPhone:        true,
		ShowLandline:     false,
		ShowEmail:        false,
		ShowQr:           true,
		TextColor:        PosterTextAuto,
		PosterFont:       PosterFontDefault,
		CustomText:       "",
		CustomTextSize:   posterCustomTextSizeDefault,
		CustomTextWeight: PosterCustomTextNormal,
		OffsetY:          0,
		AvatarSize:       72,
		DailyDateStyle:   PosterDailyDateQuiet,
	}
}

// resolve 把补丁合并到默认值上，得到合法版式。
// 白名单外的枚举值落默认、越界数值夹紧、头像尺寸取最近档位。
//
// **不报错**：版式是体验项，用户传了个错值不该让整次保存失败（他还得重调
// 一遍）；静默纠正成默认值即可。
func (p posterLayoutPatch) resolve() PosterLayout {
	out := DefaultPosterLayout()

	if p.Template != nil {
		switch *p.Template {
		case PosterTemplateClassic, PosterTemplateCenter, PosterTemplateMinimal, PosterTemplateCard,
			PosterTemplateSplit, PosterTemplateLeft, PosterTemplateStack, PosterTemplatePoster,
			PosterTemplateGrid, PosterTemplateBanner, PosterTemplateBadge, PosterTemplateOverlay:
			out.Template = *p.Template
		}
	}
	if p.TextColor != nil {
		switch *p.TextColor {
		case PosterTextAuto, PosterTextLight, PosterTextWarm, PosterTextDark, PosterTextNavy, PosterTextForest:
			out.TextColor = *p.TextColor
		}
	}
	if p.PosterFont != nil && *p.PosterFont != "" {
		out.PosterFont = normalizePosterFont(*p.PosterFont)
	} else {
		// 没表态 / 空串哨兵：合并时继承企业默认字体，
		// 与员工显式选「系统默认」（'default'）区分开。
		out.PosterFont = ""
	}
	if p.ShowAvatar != nil {
		out.ShowAvatar = *p.ShowAvatar
	}
	if p.ShowName != nil {
		out.ShowName = *p.ShowName
	}
	if p.CustomText != nil {
		out.CustomText = normalizePosterText(*p.CustomText)
	}
	if p.CustomTextSize != nil {
		out.CustomTextSize = nearestPosterCustomTextSize(*p.CustomTextSize)
	}
	if p.CustomTextWeight != nil {
		switch *p.CustomTextWeight {
		case PosterCustomTextNormal, PosterCustomTextBold:
			out.CustomTextWeight = *p.CustomTextWeight
		}
	}
	if p.ShowTitle != nil {
		out.ShowTitle = *p.ShowTitle
	}
	if p.ShowCompany != nil {
		out.ShowCompany = *p.ShowCompany
	}
	if p.ShowAddress != nil {
		out.ShowAddress = *p.ShowAddress
	}
	if p.ShowPhone != nil {
		out.ShowPhone = *p.ShowPhone
	}
	if p.ShowLandline != nil {
		out.ShowLandline = *p.ShowLandline
	}
	if p.ShowEmail != nil {
		out.ShowEmail = *p.ShowEmail
	}
	if p.ShowQr != nil {
		out.ShowQr = *p.ShowQr
	}
	if p.OffsetX != nil {
		out.OffsetX = clampInt(*p.OffsetX, -posterOffsetLimit, posterOffsetLimit)
	}
	if p.OffsetY != nil {
		out.OffsetY = clampInt(*p.OffsetY, -posterOffsetLimit, posterOffsetLimit)
	}
	if p.CustomTextOffsetX != nil {
		out.CustomTextOffsetX = clampInt(*p.CustomTextOffsetX, -posterOffsetLimit, posterOffsetLimit)
	}
	if p.CustomTextOffsetY != nil {
		out.CustomTextOffsetY = clampInt(*p.CustomTextOffsetY, -posterOffsetLimit, posterOffsetLimit)
	}
	if p.QrOffsetX != nil {
		out.QrOffsetX = clampInt(*p.QrOffsetX, -posterOffsetLimit, posterOffsetLimit)
	}
	if p.QrOffsetY != nil {
		out.QrOffsetY = clampInt(*p.QrOffsetY, -posterOffsetLimit, posterOffsetLimit)
	}
	if p.QrSize != nil {
		out.QrSize = nearestPosterQrSize(*p.QrSize)
	}
	if p.AvatarSize != nil {
		out.AvatarSize = nearestAvatarSize(*p.AvatarSize)
	}
	if p.DailyDateStyle != nil {
		switch *p.DailyDateStyle {
		case PosterDailyDateQuiet, PosterDailyDateCenter, PosterDailyDateBold, PosterDailyDateRight:
			out.DailyDateStyle = *p.DailyDateStyle
		}
	}
	return out
}

// normalizePosterBackgrounds 校验自定义背景清单：格式不对的**整条丢弃**
// （不是报错），条数超限截断。返回 nil 表示「没有自定义背景」。
//
// 为什么 file 只认相对路径或 http(s)：这个值最终会进 canvas 的 img.src。
// 放行 javascript: / data: 之类伪协议没有意义，还会给以后某个不小心的
// <web-view> 或原生渲染留口子。
func normalizePosterBackgrounds(in []PosterBackground) []PosterBackground {
	if len(in) == 0 {
		return nil
	}
	out := make([]PosterBackground, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, bg := range in {
		bg.ID = strings.TrimSpace(bg.ID)
		bg.Name = strings.TrimSpace(bg.Name)
		bg.File = strings.TrimSpace(bg.File)
		if !posterBgIDRe.MatchString(bg.ID) || bg.ID == "" {
			continue
		}
		if seen[bg.ID] { // 同 id 重复：后者覆盖前者，避免选择条出现两张一样的图
			continue
		}
		if !validPosterFile(bg.File) {
			continue
		}
		if len([]rune(bg.Name)) > maxPosterBgNameLen {
			bg.Name = string([]rune(bg.Name)[:maxPosterBgNameLen])
		}
		if bg.Name == "" {
			bg.Name = "我的背景"
		}
		seen[bg.ID] = true
		out = append(out, bg)
		if len(out) >= maxPosterBackgrounds {
			break
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// normalizePosterText 自定义文字归一：控制字符（含换行 / 制表）压成空格、
// 连续空白折成一个、去首尾空白、按 rune 截断。
//
// 为什么必须压平换行：canvas 的 fillText 不认 \n，会画出缺字或方块，
// 而输入框里用户很自然会敲回车——不处理就会得到一条莫名其妙缺字的标语。
// 与小程序端 normalizeCustomText 同一套规则（两边都做，缺一边就会出现
// 「接口正常但海报画错」这种最难查的问题）。
func normalizePosterText(s string) string {
	var b strings.Builder
	space := false
	for _, r := range s {
		if r < 0x20 || r == 0x7f || r == '\u3000' {
			r = ' '
		}
		if r == ' ' {
			if space {
				continue
			}
			space = true
			b.WriteRune(' ')
			continue
		}
		space = false
		b.WriteRune(r)
	}
	out := strings.TrimSpace(b.String())
	if rs := []rune(out); len(rs) > maxPosterTextLen {
		out = string(rs[:maxPosterTextLen])
	}
	return out
}

// validPosterFile 只接受站内相对路径（/ 开头）或 http(s) 绝对地址。
func validPosterFile(file string) bool {
	if file == "" || len(file) > maxPosterBgFileLen {
		return false
	}
	if strings.HasPrefix(file, "/") {
		// 拒绝 //evil.com 这种协议相对地址（浏览器/canvas 会当成跨站绝对地址）
		return !strings.HasPrefix(file, "//")
	}
	lower := strings.ToLower(file)
	return strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "http://")
}

// nearestPosterCustomTextSize 标语字号吸附到最近档位（等距取小），
// 与小程序端 nearestCustomTextSize 同一规则。
func nearestPosterCustomTextSize(v int) int {
	best := posterCustomTextSizes[1]
	bestDiff := -1
	for _, s := range posterCustomTextSizes {
		d := v - s
		if d < 0 {
			d = -d
		}
		if bestDiff < 0 || d < bestDiff {
			best, bestDiff = s, d
		}
	}
	return best
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// nearestAvatarSize 取最接近的合法档位：用户传 70 → 72，传 200 → 88。
// 等距时取较小档（80 距 72 和 88 都是 8 → 72），不让人「莫名其妙变大一号」。
func nearestAvatarSize(v int) int {
	best := posterAvatarSizes[1] // 默认 72
	bestDiff := -1
	for _, s := range posterAvatarSizes {
		d := v - s
		if d < 0 {
			d = -d
		}
		if bestDiff < 0 || d < bestDiff {
			best, bestDiff = s, d
		}
	}
	return best
}

// nearestPosterQrSize 二维码尺寸吸附到最近档位。
// 0（自动）不参与「最近」比较：传 30 说明用户要的是固定大小，吸到 76 而不是自动。
// 与小程序端 nearestQrSize 同一规则——库里不留界面表达不出来的值，
// 否则下次进页面「选中态」会凭空消失。
func nearestPosterQrSize(v int) int {
	if v <= 0 {
		return 0
	}
	best := posterQrSizes[1]
	bestDiff := -1
	for _, s := range posterQrSizes {
		if s == 0 {
			continue
		}
		d := v - s
		if d < 0 {
			d = -d
		}
		if bestDiff < 0 || d < bestDiff {
			best, bestDiff = s, d
		}
	}
	return best
}

// RegisterPoster 注册海报个性化设置接口。
//
// 两套端点，读的是同一行数据，暴露的字段不同：
//   - /api/employee/poster-prefs（员工鉴权）：读写完整设置，含**全部**自定义背景
//     （员工自己的素材库，他有权增删）。
//   - /api/poster-prefs?staffId=（公开）：只读快照，只含「渲染这一张海报」所需的最小集。
//
// 为什么必须有公开快照（2026-10-28 补）：
// 原先的注释写的是「访客不需要这些配置，因为他渲染的是已生成的图片」——
// 这个前提是错的。海报页是**编辑器**，转发链接只带 staffId，访客打开时是
// 当场用「员工名片数据 + 客户端默认版式」重新生成一张，员工调的排版、挑的
// 自定义背景、写的那句 slogan 全都传不出去。海报作为「可传播的营销物料」，
// 物料本身并没有被传递，被传递的只是一个生成器的链接。
// 公开快照让「访客看到的」=「员工排的」，是海报能成立的前提。
func RegisterPoster(r *gin.Engine, db *gorm.DB) {
	emp := middleware.AuthMiddleware(db, "employee")

	// 公开快照按 IP 限流：staffId 是可枚举整数，不限流时一个脚本能把这张表
	// 刷成全表扫描。桶键带 posterpref: 前缀——rate_limit_hits 是 login:/refresh:
	// /track: 共用的，裸 IP 当键会挤进同一行计数，把同 IP 的登录打到 429。
	publicLimiter := middleware.NewRateLimiter(func() int { return 60 }, 60, time.Minute).
		WithKey(func(c *gin.Context) string { return "posterpref:" + c.ClientIP() }).
		WithMessage("请求过于频繁，请稍后再试").
		WithCounter(dbRateCounter{db: db})

	r.GET("/api/poster-prefs", publicLimiter.Handler(), func(c *gin.Context) {
		staffID, _ := strconv.ParseInt(c.Query("staffId"), 10, 64)
		if staffID <= 0 {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "缺少 staffId"})
			return
		}
		// 存在性与停用判定与 /api/card 同一口径（code:1 不存在 / code:2 停用）：
		// 停用的员工不该继续对外发他的版式与自定义背景。
		var e model.Employee
		if err := db.Select("staff_id, status, company_id").Where("staff_id = ?", staffID).First(&e).Error; err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "员工不存在"})
			return
		}
		if e.Status == "disabled" {
			c.JSON(http.StatusOK, gin.H{"code": 2, "msg": "该员工名片已停用"})
			return
		}
		var p model.PosterPref
		if err := db.Where("staff_id = ?", staffID).First(&p).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				// 没存过（新员工 / 从没调过版式）：回默认而不是 404——
				// 客户端据此照旧走内置默认款、当天节日/节气或当日风格，几种
				// 情况渲染结果本来就一样。exists=false 让端上不必区分。
				// 0097：没有行时按跟随企业处理，layout 是企业模板（未配置即内置默认），
				// 访客看到的和员工进页面看到的必须是同一张。
				layout, followCompany, companyLayout, configured := effectivePosterLayout(db, e.CompanyID, nil)
				c.JSON(http.StatusOK, gin.H{"code": 0, "data": posterPrefPayload(
					staffID, "", nil, layout, false, true, followCompany, companyLayout, configured, nil)})
				return
			}
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		// 只回当前选中那一张自定义背景，不回整份清单（见 publicPosterBackgrounds）
		bgs := decodePosterBackgrounds(p.Backgrounds)
		layout, followCompany, companyLayout, configured := effectivePosterLayout(db, e.CompanyID, &p)
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": posterPrefPayload(
			staffID, p.BgID, publicPosterBackgrounds(p.BgID, bgs), layout, true, p.FollowDaily,
			followCompany, companyLayout, configured, nil)})
	})

	r.GET("/api/employee/poster-prefs", emp, func(c *gin.Context) {
		staffID := c.GetInt64("staffId")
		companyID := c.GetInt64("companyId")
		var p model.PosterPref
		if err := db.Where("staff_id = ?", staffID).First(&p).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				// 没存过：返回默认值而不是 404。客户端不必区分「新用户」和
				// 「老用户但没调过」——两种情况渲染结果本来就一样。
				// exists=false 是给客户端的一个信号：服务端没有可信记录，
				// 请沿用本机缓存的选择（否则换新账号第一进页面会把手挑的背景冲掉）。
				// 0097：没有行时按跟随企业处理，layout 为企业模板（未配置即内置默认）。
				// staffId 一并返回：海报页会被转发给任何人，登录员工也可能打开
				// **别人**的海报页，端上要靠它判断「这张是不是我的」才能决定给不给
				// 编辑入口——否则还得为这个判断单独打一次 /api/employee/me。
				layout, followCompany, companyLayout, configured := effectivePosterLayout(db, companyID, nil)
				c.JSON(http.StatusOK, gin.H{"code": 0, "data": posterPrefPayload(
					staffID, "", nil, layout, false, true, followCompany, companyLayout, configured,
					effectivePosterCopywriting(db, companyID))})
				return
			}
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "查询失败"})
			return
		}
		layout, followCompany, companyLayout, configured := effectivePosterLayout(db, companyID, &p)
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": posterPrefPayload(
			staffID, p.BgID, decodePosterBackgrounds(p.Backgrounds), layout, true, p.FollowDaily,
			followCompany, companyLayout, configured, effectivePosterCopywriting(db, companyID))})
	})

	r.PUT("/api/employee/poster-prefs", emp, func(c *gin.Context) {
		staffID := c.GetInt64("staffId")
		companyID := c.GetInt64("companyId")
		var req struct {
			BgID        string             `json:"bgId"`
			Backgrounds []PosterBackground `json:"backgrounds"`
			Layout      posterLayoutPatch  `json:"layout"`
			// *bool：nil = 没表态 = 默认开（遵循项目「没表态 vs 明确不要」约定），
			// false = 员工手挑了背景、明确退出跟随。老客户端不传这个字段时
			// 不会被存成 false，升级后自动落到默认开的新行为。
			FollowDaily *bool `json:"followDaily"`
			// FollowCompany（0097）：是否跟随企业海报模板。
			// nil 的语义分两种（同 followDaily）：新行 = false（老客户端不认这个字段，
			// 它提交的版式必须照旧生效，否则老客户端调了版式却被企业模板盖掉）；
			// 已有行 = 保持库里的值（一次普通保存不该改掉员工的跟随选择）。
			FollowCompany *bool `json:"followCompany"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "参数错误"})
			return
		}

		// 归一（白名单 + 边界夹紧 + 超限截断），脏值在这里被吸收掉
		bgID := strings.TrimSpace(req.BgID)
		if !posterBgIDRe.MatchString(bgID) {
			bgID = ""
		}
		bgs := normalizePosterBackgrounds(req.Backgrounds)
		layout := req.Layout.resolve()
		// 老客户端 / 员工未表态字体：留空串表示「跟随企业默认字体」，
		// 不把企业当前档固化进个人行，企业之后换字体员工仍能跟上。
		if req.Layout.PosterFont == nil {
			layout.PosterFont = ""
		}

		// 选中的背景必须真实存在：内置素材 id 客户端会自己回落到默认款，
		// 但自定义背景被删了还留着 bgId，下次进页面就会渲染一张空背景。
		if bgID != "" && !isPosterBgAvailable(bgID, bgs) {
			bgID = ""
		}

		bgJSON, _ := json.Marshal(bgs) // nil → "null"，读取侧 decode 后即空切片
		layoutJSON, _ := json.Marshal(layout)

		// followDaily 分两种「没表态」，不能一刀切：
		//  - 新建行：nil = 默认开（产品初始值降低配置成本，老员工升级也走这条）；
		//  - 已有行：nil = 保持库里的值。老客户端不传这个字段，一次普通保存
		//    不该把用户已经关掉的跟随重新打开（静默改回用户的显式选择）。
		followDaily := true
		if req.FollowDaily != nil {
			followDaily = *req.FollowDaily
		}

		var p model.PosterPref
		err := db.Where("staff_id = ?", staffID).First(&p).Error
		switch {
		case errors.Is(err, gorm.ErrRecordNotFound):
			// 新行且老客户端没传 followCompany：按「自定义」存，保证它提交的版式照旧生效。
			followCompany := false
			if req.FollowCompany != nil {
				followCompany = *req.FollowCompany
			}
			p = model.PosterPref{
				StaffID: staffID, CompanyID: companyID,
				BgID: bgID, Backgrounds: string(bgJSON), Layout: string(layoutJSON),
				FollowDaily: followDaily, FollowCompany: followCompany,
			}
			if err := db.Create(&p).Error; err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "保存失败"})
				return
			}
		case err != nil:
			c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "保存失败"})
			return
		default:
			p.BgID, p.Backgrounds, p.Layout = bgID, string(bgJSON), string(layoutJSON)
			if req.FollowDaily != nil {
				p.FollowDaily = followDaily // 只有明确表态才覆盖，nil 保持原值
			}
			if req.FollowCompany != nil {
				p.FollowCompany = *req.FollowCompany // 同上：nil 保持原值
			}
			if p.CompanyID == 0 {
				p.CompanyID = companyID // 历史行 / 早期未写租户：顺手补上
			}
			if err := db.Save(&p).Error; err != nil {
				c.JSON(http.StatusOK, gin.H{"code": 1, "msg": "保存失败"})
				return
			}
			followDaily = p.FollowDaily // 回传库里的真实值，别回 nil 折算的默认值
		}

		// 回传归一后的结果：客户端据此纠正自己的本地状态（比如上传了第 10 张被截断、
		// 或者选中的自定义背景刚好被这次保存丢掉），避免「本地显示有、后端没有」的错位。
		// layout 回传的是**生效版式**：跟随企业时把刚存的个人项与企业模板合并后再回。
		effLayout, effFollow, companyLayout, configured := effectivePosterLayout(db, companyID, &p)
		c.JSON(http.StatusOK, gin.H{"code": 0, "data": posterPrefPayload(
			staffID, bgID, bgs, effLayout, true, followDaily, effFollow, companyLayout, configured,
			effectivePosterCopywriting(db, companyID))})
	})
}

// publicPosterBackgrounds 公开快照只回「当前选中的那一张」自定义背景，
// 而不是整份清单（最多 9 条）。
//
// 为什么必须收窄：backgrounds 是员工自己上传的私有素材，未被选中的那几张
// 从未打算公开；而渲染这一张海报只需要 bgId 指向的那一张。全量下发等于把
// 员工整个私有图库挂在无鉴权接口上——任何人拿到 staffId（本来就是公开的，
// /api/card 同样靠它取数）就能翻遍他传过的所有背景。
// 内置素材（poster-*）客户端自带清单，白底不需要任何图，都回空。
func publicPosterBackgrounds(bgID string, bgs []PosterBackground) []PosterBackground {
	if !strings.HasPrefix(bgID, "c-") {
		return nil
	}
	for _, bg := range bgs {
		if bg.ID == bgID {
			return []PosterBackground{bg}
		}
	}
	return nil
}

// isPosterBgAvailable 判断选中的背景是否还在。
// 内置素材（poster-*）本地清单由客户端负责校验，这里只拦自定义背景。
func isPosterBgAvailable(bgID string, bgs []PosterBackground) bool {
	if !strings.HasPrefix(bgID, "c-") {
		return true
	}
	for _, bg := range bgs {
		if bg.ID == bgID {
			return true
		}
	}
	return false
}

// companyPosterTemplate 读取企业的海报模板（0097）。
// 未配置（没有行）时返回内置默认版式与 configured=false——存量租户与没配过模板的
// 企业升级前后行为完全一致；读取失败也只记日志并回落默认（模板是体验项，不能因为
// 一行脏数据让整个海报页打不开）。
func companyPosterTemplate(db *gorm.DB, companyID int64) (PosterLayout, bool) {
	if companyID <= 0 {
		return DefaultPosterLayout(), false
	}
	var tpl model.PosterTemplate
	if err := db.Where("company_id = ?", companyID).First(&tpl).Error; err != nil {
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			log.Printf("[POSTER][WARN] 读取企业海报模板失败（company=%d，已回落默认版式）：%v", companyID, err)
		}
		return DefaultPosterLayout(), false
	}
	layout := decodePosterLayout(tpl.Layout)
	if layout.PosterFont == "" {
		layout.PosterFont = PosterFontDefault // 历史模板行缺字体字段：补具体默认档
	}
	return layout, true
}

// mergePosterLayout 把「企业模板（或内置默认）」与「员工个人项」合成生效版式：
// 版式 / 文字配色 / 元素显隐 / 头像与小程序码尺寸取 base（企业统一品牌口径）；
// 个人标语（customText）、字体、位移与当日日期样式取 personal（员工自己的内容与微调）。
//
// 企业默认兜底：员工没填标语时沿用企业模板的默认标语（填了就覆盖）；
// 员工没表态字体（空串哨兵）时沿用企业默认字体（明确选了档位就覆盖）。
// 这样企业能给出品牌基调，又不必剥夺员工的一句话签名与字体偏好。
func mergePosterLayout(base, personal PosterLayout) PosterLayout {
	out := base
	out.CustomText = personal.CustomText
	if out.CustomText == "" {
		out.CustomText = base.CustomText
	}
	out.PosterFont = personal.PosterFont
	if out.PosterFont == "" {
		out.PosterFont = base.PosterFont
	}
	out.CustomTextSize = personal.CustomTextSize
	out.CustomTextWeight = personal.CustomTextWeight
	out.OffsetX = personal.OffsetX
	out.OffsetY = personal.OffsetY
	out.CustomTextOffsetX = personal.CustomTextOffsetX
	out.CustomTextOffsetY = personal.CustomTextOffsetY
	out.QrOffsetX = personal.QrOffsetX
	out.QrOffsetY = personal.QrOffsetY
	out.DailyDateStyle = personal.DailyDateStyle
	return out
}

// effectivePosterLayout 计算某员工此刻生效的版式、是否跟随企业，以及企业模板本身。
// p 为 nil 表示员工没有海报设置行（新员工 / 从没调过）：按跟随企业处理，个人项取默认。
//
// 三种情形：
//   - 没有行：跟随企业（个人项默认），layout = 企业模板（未配置即内置默认）；
//   - 有行且 follow_company=true：企业模板 + 该行里的个人项；
//   - 有行且 follow_company=false：员工自定义，整份 layout 生效（企业模板只作回传，
//     供端上「恢复跟随企业」时本地即可切换）。
func effectivePosterLayout(db *gorm.DB, companyID int64, p *model.PosterPref) (layout PosterLayout, followCompany bool, companyLayout PosterLayout, configured bool) {
	companyLayout, configured = companyPosterTemplate(db, companyID)
	if p == nil {
		personal := DefaultPosterLayout()
		personal.CustomText, personal.PosterFont = "", ""
		layout = mergePosterLayout(companyLayout, personal)
		followCompany = true
	} else {
		personal := decodePosterLayout(p.Layout)
		followCompany = p.FollowCompany
		if followCompany {
			layout = mergePosterLayout(companyLayout, personal)
		} else {
			layout = personal
			// 员工自定义版式时，标语与字体仍从企业默认兜底（未填 / 未表态时）
			if layout.CustomText == "" {
				layout.CustomText = companyLayout.CustomText
			}
			if layout.PosterFont == "" {
				layout.PosterFont = companyLayout.PosterFont
			}
		}
	}
	return layout, followCompany, companyLayout, configured
}

// posterPrefPayload 统一响应形状：员工端与公开快照共用，端上不必分两套解析。
//
// followDaily 也要下发：访客打开别人分享的海报时要按「员工是否跟随当日」决定
// 默认选哪张——员工关掉了跟随，访客看到的就是他手挑的那张，而不是被当日风格
// 覆盖成另一张。两端看到同一张，是海报能当营销物料的前提（见 RegisterPoster 注释）。
//
// followCompany / companyTemplate / companyLayout（0097）：layout 已是**生效版式**
// （跟随企业时已合并企业模板），端上直接照 layout 渲染即可；companyLayout 单独回传
// 是为了「恢复跟随企业」时本地立即切回企业模板，不必再打一次接口。
func posterPrefPayload(staffID int64, bgID string, bgs []PosterBackground, layout PosterLayout, exists bool, followDaily bool, followCompany bool, companyLayout PosterLayout, companyTemplate bool, copywriting []string) gin.H {
	if bgs == nil {
		bgs = []PosterBackground{} // 序列化成 []，客户端不必判 null
	}
	payload := gin.H{
		"staffId": staffID, "bgId": bgID, "backgrounds": bgs, "layout": layout, "exists": exists,
		"followDaily": followDaily, "followCompany": followCompany,
		"companyLayout": companyLayout, "companyTemplate": companyTemplate,
	}
	// 朋友圈文案（0109）只下发给登录员工本人端：公开快照（访客）不传该参数，
	// 避免把企业物料挂到无鉴权接口上。员工端恒非空（未配置时回落通用模板）。
	if copywriting != nil {
		payload["copywriting"] = copywriting
	}
	return payload
}

// decodePosterLayout 读库并归一。库里可能有历史脏值（改过白名单 / 手工改库），
// 读取侧同样走一遍归一，保证返回给客户端的永远合法。
// 用 patch 形态解析：老版本存的行缺字段时按默认值补，而不是当成「关闭」。
func decodePosterLayout(raw string) PosterLayout {
	var p posterLayoutPatch
	if raw != "" {
		// 脏 JSON 时按缺省布局出参（海报仍能生成），但必须留痕——
		// 否则客户改了海报样式却「一点没变」，没有任何线索可查。
		if err := json.Unmarshal([]byte(raw), &p); err != nil {
			log.Printf("[POSTER][WARN] 布局解析失败（已按缺省布局出参）：%v", err)
			p = posterLayoutPatch{}
		}
	}
	return p.resolve()
}

func decodePosterBackgrounds(raw string) []PosterBackground {
	if raw == "" {
		return nil
	}
	var bgs []PosterBackground
	if err := json.Unmarshal([]byte(raw), &bgs); err != nil {
		return nil
	}
	return normalizePosterBackgrounds(bgs)
}
