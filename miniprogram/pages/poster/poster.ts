import { request, assetUrl, apiBaseUrl } from '../../utils/request'
import { track } from '../../utils/track'
import { solarTermOfDate, termFirst, type SolarTerm } from '../../utils/solarTerm'
import { festivalOfDate, festivalFirst, type Festival } from '../../utils/festival'
import { pickDailyBackground, type DailyBackground } from '../../utils/dailyPoster'
import { ensurePrivacy } from '../../utils/privacy'
import { saveImageToAlbum } from '../../utils/albumSave'
import { applyBrandTitle } from '../../utils/brand'
// 0116：企业级转发标题模板（海报页转发时按模板渲染，模板取自 /api/card 根级）
import { renderShareTitle, shareCompanyName } from '../../utils/share'
import { onImgFail } from '../../utils/thumb'
import { readPosterSnap, writePosterSnap } from '../../utils/postersnap'
import { resolveThumb, syncPosterAssets } from '../../utils/posterAssetCache'
import { currentPosterPalette } from '../../utils/themePalette'
import { POSTER_FONT_SUBSET_FAMILIES, collectPosterText, ensurePosterFont, isPosterFontReady } from '../../utils/posterFontLoader'

// 默认海报背景：节气会过时（立春的图在十月发很怪），商务款才能一直用。
// 取不到清单或清单里没有这张时退回白底（BG_NONE）。
// 只有「当天正好是节日 / 节气」时才让位给当天那张，见 buildState。
const DEFAULT_BG = 'poster-brand'
// 「不换背景」的哨兵值：空串 = 白底卡片（海报素材拉不到时的兜底形态）
const BG_NONE = ''
// 本地存储键（按员工分键：同一台手机可能看过不同同事的名片）
const BG_KEY = 'posterBg'
const LAYOUT_KEY = 'posterLayout'
// 「原样」的本地存储哨兵：空串在 wx.getStorageSync 里与「键不存在」同义，
// 不区分开就无法判断「用户明确选了白底」还是「这人从没选过」。
const BG_NONE_STORE = 'none'

// 画布逻辑尺寸（CSS px）。素材是它的精确 2 倍（640×920），零裁切。
const CANVAS_W = 320
const CANVAS_H = 460
// 内置海报素材顶部烧了标题（节气名 / 场景名），员工信息必须从这之下开始，
// 否则会压在标题上。自定义背景和白底没有这段标题，内容可以更靠上。
const TITLE_ZONE = 150
const PLAIN_TOP = 24
// 「长按识别名片」基线：贴着画布底，留 14px 呼吸
const HINT_Y = CANVAS_H - 14
// 二维码底边：给下面的提示文字让出位置
const QR_BOTTOM = HINT_Y - 18
const QR_MAX = 104
const QR_MIN = 56
// 用户可选的二维码尺寸档位。0 = 自动（按内容高度自适应，内容越高码越小）。
//
// 中档 104 就是改造前自动算出的上限——「没动过设置的人看到的海报一模一样」。
// 大档 140 是给「扫得到最重要」的场景（贴群里、打印出来）：320 宽画布上占 44%，
// 还能和文字共存；再大就必须压掉联系方式了。
// 文案与尺寸绑在一起，wxml 直接渲染，不用在模板里套三元。
const QR_OPTIONS = [
  { size: 0, label: '自动' },
  { size: 76, label: '小' },
  { size: 104, label: '中' },
  { size: 140, label: '大' },
]
const QR_SIZES = QR_OPTIONS.map((o) => o.size)
const QR_MAX_EXPLICIT = 140
// 二维码与上方内容的最小间距
const QR_GAP = 14
// 图片加载失败的锁定时长（毫秒）：见 loadCached 注释
const IMG_FAIL_TTL = 3000
// 背景条首屏只挂可见的几张真图，剩下的用一张尾部占位卡顶住宽度，
// 滑到它附近再追加下一批。此前 59 张内置素材全量下发 + lazy-load，
// 首屏仍会发几十个图片请求，把画布真正要用的背景/头像/码挤到队尾。
const BG_STRIP_INIT = 8
const BG_STRIP_STEP = 12
// scroll-view 报的是 px；240px ≈ 三张缩略图，滑到这个距离就续批，
// 用户还没摸到占位卡时下一批已经挂上了。
const BG_STRIP_TAIL_PX = 240

// 背景筛选胶囊：89 张内置素材一维横滑要滑十几屏，按「明暗 / 主题 / 我的」筛掉
// 大部分才找得快。浅色 / 深色看素材的 light 标记；节气 / 节日 / 商务看清单的 group
// 字段（后端 /api/assets/posters 下发）；「我的」= 简洁白 + 上传 + 自己上传的背景。
export const BG_FILTERS = [
  { key: 'all', name: '全部' },
  { key: 'light', name: '浅色' },
  { key: 'dark', name: '深色' },
  { key: 'term', name: '节气' },
  { key: 'festival', name: '节日' },
  { key: 'business', name: '商务' },
  { key: 'mine', name: '我的' },
]
// 纯函数：按筛选键过滤内置海报清单。未知键 / 空输入回落全部候选；
// 「我的」不返回内置素材（自定义背景在 customs 里单独渲染）。
export function filterBgPosters<T extends { light?: boolean; group?: string }>(
  posters: T[],
  filter: string
): T[] {
  if (!Array.isArray(posters)) return []
  switch (filter) {
    case 'light':
      return posters.filter((p) => !!p.light)
    case 'dark':
      return posters.filter((p) => !p.light)
    case 'term':
      return posters.filter((p) => p.group === 'term')
    case 'festival':
      return posters.filter((p) => p.group === 'festival')
    case 'business':
      return posters.filter((p) => p.group === 'business')
    case 'mine':
      return []
    default:
      return posters.slice()
  }
}

// 版式模板。key 必须与后端 handler/poster.go 的 PosterTemplate* 常量一致，
// 否则保存回去会被白名单归一成 classic（用户选了「居中」却变回「经典」）。
const TEMPLATES = [
  { key: 'classic', name: '经典' },
  { key: 'center', name: '居中' },
  { key: 'minimal', name: '极简' },
  { key: 'card', name: '卡片' },
  { key: 'split', name: '分栏' },
  { key: 'left', name: '大字' },
  { key: 'stack', name: '清单' },
  { key: 'poster', name: '画报' },
  { key: 'grid', name: '双栏' },
  { key: 'banner', name: '横幅' },
  { key: 'badge', name: '环徽' },
  { key: 'overlay', name: '压卡' },
]
// 底部工具条：一个工具一行选项。
//
// 为什么不是「背景 / 版式」两个 tab + 五行选项：海报画布本身就占 920rpx，
// 五行选项（模板 / 元素 / 配色 / 头像 / 位置）全铺开必然把「位置」和
// 「保存/分享」顶到屏幕外，用户得先滚动才够得着——而「位置」恰恰是最需要
// 边看海报边调的一项。改成工具条后每次只渲染当前工具的那一行，
// 面板高度从 5 行降到 1 行，全部选项都在一屏内，且「位置」一点就到。
//
// 分组按「调哪个维度」而不是「调哪个对象」：「大小」里同时放头像和码——
// 想「把码放大点」的人不会先去点「头像」找；「位置」里同时放内容区和码，
// 各自一组按钮 + 读数。按对象分（头像 / 位置）会逼用户先想「码算哪个对象的」，
// 而它两个都沾。
const TOOLS = [
  { key: 'bg', name: '背景' },
  { key: 'tpl', name: '版式' },
  { key: 'show', name: '元素' },
  { key: 'text', name: '文字' },
  { key: 'size', name: '大小' },
  { key: 'pos', name: '位置' },
]
// 头像三档（画布坐标）。不做连续滑条：小程序里拖动调尺寸手感很差，
// 且三档已够区分「不抢戏 / 标准 / 突出」。
// 和二维码档位一样带文案，wxml 直接渲染 label——不用在模板里套三元，
// 以后调档位只改这里一处。
const AVATAR_OPTIONS = [
  { size: 56, label: '小' },
  { size: 72, label: '中' },
  { size: 88, label: '大' },
]
const AVATAR_SIZES = AVATAR_OPTIONS.map((o) => o.size)

// 位移：内容块和二维码各有自己的一对偏移，能拖到画布内任意位置。
//
// 「能拖多远」不写死，而是按内容实际包围盒算（见 computeGeometry / shiftRange）：
// 两字姓名和二十字公司全称的可用横向余量差很远，固定区间要么让人拖不动，
// 要么把字拖出画布裁掉。这里只保留按钮微调的步长，和一个挡脏数据的存储上限。
const OFFSET_STEP = 10
// OFFSET_LIMIT 只是「脏数据闸口」（手工改存储 / 老版本写进来的离谱值）。
// 真正的可拖区间由几何算出来，见 Geo.range。与后端 posterOffsetLimit 对齐。
const OFFSET_LIMIT = 480
// EDGE_MARGIN 内容/二维码贴边时四周至少留出的空隙：
// 0 会让文字被画布边缘切掉半个字，太多又浪费本就只有 320px 的宽度。
const EDGE_MARGIN = 8
// HINT_GAP 码底边到提示基线的间距。由默认位置反推：
// 码在默认位置时提示正好落在 HINT_Y，与改造前逐像素一致（升级不惊吓）。
const HINT_GAP = HINT_Y - QR_BOTTOM

// 当日风格日期的有限预设。只开放四档「建议选项」放在日期右侧，
// 不暴露坐标 / 颜色 / 字体：自由组合很容易把日期压到姓名或二维码上，
// 那是把产品该做对的默认值甩给用户。与后端 PosterDailyDate* 一一对应。
type DailyDateStyle = 'quiet' | 'center' | 'bold' | 'right'
const DAILY_DATE_OPTIONS: Array<{ key: DailyDateStyle; name: string }> = [
  { key: 'quiet', name: '简洁' },
  { key: 'center', name: '居中' },
  { key: 'bold', name: '醒目' },
  { key: 'right', name: '右上' },
]
const DAILY_DATE_KEYS = DAILY_DATE_OPTIONS.map((o) => o.key)

// 字体探测与单字族解析抽到 utils/posterFont，供海报绘制与「版本诊断」共用；
// 这里 re-export 保持既有调用与单测导入路径不变。
export {
  POSTER_FONT_OPTIONS,
  POSTER_FONT_KEYS,
  posterFontGeneric,
  posterFontPlatform,
  resolvePosterCanvasFont,
  clearPosterFontCache,
  posterFontStack,
  posterFontDecl,
  diagnosePosterFonts,
} from '../../utils/posterFont'
import {
  POSTER_FONT_OPTIONS,
  POSTER_FONT_KEYS,
  resolvePosterCanvasFont,
  posterFontDecl,
} from '../../utils/posterFont'

// 文字配色白名单（与后端 model.PosterText* 同口径）：auto 按背景明暗自动切换；
// 其余为带明暗归属的色系档——浅字系（深色图底）light 白 / warm 暖白，
// 深字系（浅色白底）dark 墨黑 / navy 墨蓝 / forest 墨绿。漏一档会被归一成 auto，
// 企业模板下发的档位就丢色系。
export const POSTER_TEXT_COLORS = ['auto', 'light', 'warm', 'dark', 'navy', 'forest']
// 浅字系：light / warm 在画布上走深底浅字那一套（白字加投影、主色提亮等）。
export function isLightTextColor(v: string): boolean {
  return v === 'light' || v === 'warm'
}
// 色系档取色：主文字与次要文字。light 由 computeGeometry 算好（含 auto 跟随背景），
// 色值只在自己的明暗系内生效：暖白只作用浅字系，墨蓝 / 墨绿只作用深字系，
// 避免硬选错系时出现低对比的不可读色。
export function posterTextToneOf(textColor: string, light: boolean): { main: string; dim: string } {
  if (light) {
    return textColor === 'warm'
      ? { main: '#f7ead2', dim: 'rgba(247, 234, 210, 0.84)' }
      : { main: '#ffffff', dim: 'rgba(255, 255, 255, 0.82)' }
  }
  if (textColor === 'navy') return { main: '#1b3a5e', dim: '#4d6885' }
  if (textColor === 'forest') return { main: '#1d4d3a', dim: '#4f7362' }
  return { main: '#222222', dim: '#666666' }
}
// 配色与当前背景明暗是否匹配：auto 永远匹配；浅字系（light / warm）要压深色底上，
// 深字系（dark / navy / forest）要压浅色底上。第二个参数是「当前背景是否为深色底」：
// 深色素材图、自定义图算深色；简洁白与浅色素材（light 标记）算浅色。
// 不匹配的档位按「自动」兜底，选项也按背景明暗分组，避免选了也看不清。
export function textColorFitsBg(textColor: string, darkBg: boolean): boolean {
  if (textColor === 'auto') return true
  return darkBg ? isLightTextColor(textColor) : !isLightTextColor(textColor)
}
// 当前背景下的实际生效配色：不匹配（深色背景选了深字，或浅底选了浅字）时退回 auto，
// 保证任何组合文字都可读；存储值不改，切回匹配背景时原色系恢复。
export function effectiveTextColor(textColor: string, darkBg: boolean): string {
  return textColorFitsBg(textColor, darkBg) ? textColor : 'auto'
}

const DEFAULT_LAYOUT = {
  template: 'classic',
  showAvatar: true,
  // 姓名可以关掉：有些场景（活动海报 / 只做品牌曝光）不想露个人名字，
  // 关掉后职位自动升为标题行，不会在头像旁边留一条孤零零的小字。
  showName: true,
  showTitle: true,
  showCompany: true,
  showAddress: true,
  showPhone: true,
  // 座机 / 邮箱默认**关**：这两行以前从不出现在海报上，升级后不该让老用户
  // 突然多出两行（他的版式是调好的）。需要的人在「元素」里打开即可。
  showLandline: false,
  showEmail: false,
  // 小程序码开关：关掉就是一张纯形象海报，没有扫码入口。
  // 默认开——它是整张海报唯一的落地入口，关掉要有明确意图。
  showQr: true,
  textColor: 'auto', // auto / light / warm / dark / navy / forest，见 POSTER_TEXT_COLORS
  // 企业级统一字体（内容 / 日期 / 标语共用），个人项里没有字体维度
  posterFont: 'default',
  // 自定义文字（一句话宣传语 / 服务承诺 / 活动信息）。
  // 存在版式里而不是每次现填：它更像「我的签名」，调好一次以后每张海报都带着；
  // 想临时改也只是改一次，改完就记住了。
  customText: '',
  customTextSize: 13,
  customTextWeight: 'normal' as CustomTextWeight,
  offsetX: 0,
  offsetY: 0,
  // 自定义文字的单独位置：在信息区整体位移之上再微调，和二维码一样互不牵连。
  // 标语常常要落在背景留白处而不是跟着姓名走，不能只靠整块信息位移。
  customTextOffsetX: 0,
  customTextOffsetY: 0,
  // 二维码单独的位置：与内容互不影响（想码居中就居中，想码靠角就靠角）
  qrOffsetX: 0,
  qrOffsetY: 0,
  // 二维码尺寸档位：0 = 自动（跟着内容高度自适应）。见 QR_SIZES。
  qrSize: 0,
  avatarSize: 72,
  // 当日风格日期：默认左上角小字，不抢姓名焦点。只在 followDaily 为真、
  // 且当天真选中了纯背景时才绘制；节日/节气素材自己烧了标题，不叠字。
  dailyDateStyle: 'quiet' as DailyDateStyle,
}
// 自定义文字长度上限（按字符算）。30 字在 320px 画布上已经要折两行，
// 再长只能靠省略号收尾，不如从输入处就拦住。
const CUSTOM_TEXT_MAX = 30
// 标语字号三档与字重两档属个人项：个人不开放字体家族（字体由企业统一 posterFont，
// 避免员工各自改字体破坏品牌调性），只给有限的字号 / 字重档位。
// 默认 13px 常规与改造前逐像素一致，升级不惊吓。
type CustomTextWeight = 'normal' | 'bold'
const CUSTOM_TEXT_SIZE_OPTIONS = [
  { size: 11, label: '小' },
  { size: 13, label: '中' },
  { size: 16, label: '大' },
]
const CUSTOM_TEXT_SIZES = CUSTOM_TEXT_SIZE_OPTIONS.map((o) => o.size)
const CUSTOM_TEXT_WEIGHT_OPTIONS: Array<{ key: CustomTextWeight; label: string }> = [
  { key: 'normal', label: '常规' },
  { key: 'bold', label: '加粗' },
]
const CUSTOM_TEXT_WEIGHT_KEYS = CUSTOM_TEXT_WEIGHT_OPTIONS.map((o) => o.key)

type Layout = typeof DEFAULT_LAYOUT
// 一个文字块：computeGeometry 只算位置，drawContent 负责画。
// 拆开是为了让版式计算成为纯函数（单测可断言坐标，不必跑 canvas）。
type TextItem = {
  text: string
  x: number
  y: number
  size: number
  weight?: string
  align?: 'left' | 'center' | 'right'
  maxWidth: number
  dim?: boolean // 次要信息（职位/地址）用半透明，弱化层级
  accent?: boolean // 自定义文字用主色强调，和名片信息区分开
  customText?: boolean // 标记自定义文字那一行（拖动热区 / 独立偏移只作用于它）
  invert?: boolean // 压在主色横幅上的白字：不跟 geo.light 走，也不加文字投影
}
type Geo = {
  items: TextItem[]
  avatar: { x: number; y: number; size: number } | null
  qr: { x: number; y: number; size: number }
  card: { x: number; y: number; w: number; h: number } | null
  band: { x: number; y: number; w: number; h: number } | null // 横幅版式的主色刊头
  ring: { x: number; y: number; size: number } | null // 环徽版式的头像外圈
  // 主色分隔线（大字 / 画报模板用）：姓名与信息之间的一道细线，
  // 比再加一行文字更省空间，也更容易「看起来像设计过」
  rule: { x: number; y: number; w: number } | null
  light: boolean
  // 企业级统一字体：绘制与量宽都按它走，保证文字不溢出、日期胶囊宽度准确
  font: string
  // 提示文字跟着二维码走（码被拖到画布上方时，提示不能还钉在底部）
  // show=false：码被拖到贴近底边，提示放不下，宁可不画也别压在码上
  hint: { x: number; y: number; show: boolean } | null
  // 自定义文字行的实际包围盒（画布坐标，已含内容位移与独立位移），供独立热区定位
  customText: { left: number; top: number; right: number; bottom: number } | null
  // 夹紧后的**实际**位移：拖动时想给的值可能越界，回写存储要用这个值，
  // 否则「拖到边界后松手」会把一个画不出来的偏移存进去
  offsetX: number
  offsetY: number
  customTextOffsetX: number
  customTextOffsetY: number
  qrOffsetX: number
  qrOffsetY: number
  // 可拖区间（相对默认位置的位移，px）。由内容包围盒算出，
  // 拖动时直接按它夹紧——不必每帧重新量文字，也不会把内容拖出画布。
  range: {
    contentXMin: number
    contentXMax: number
    contentYMin: number
    contentYMax: number
    customTextXMin: number
    customTextXMax: number
    customTextYMin: number
    customTextYMax: number
    qrXMin: number
    qrXMax: number
    qrYMin: number
    qrYMax: number
  }
}

// ===== 固定舞台 + 可展开配置抽屉（视口分层） =====
// 画布内部绘制永远是 CANVAS_W × CANVAS_H（backing store 另乘 dpr），
// 只把舞台上 CSS 显示尺寸按「窗口剩余高度」等比缩放：导出清晰度不变，
// 且预览与配置不再争抢同一条滚动轴——舞台固定在上方，抽屉固定在底栏之上。
const STAGE_PAD_GAP = 4 // 画布下方呼吸空间（px）；上方留白按剩余空间对称下发
const STAGE_PAD_X = 16 // 舞台左右合计留白（px）：收起档预览铺满可用宽度，两侧各 8px
const STAGE_VISITOR_TIP_H = 24 // 只读态舞台内说明行（.visitor-tip）预算
const DRAWER_HANDLE_H = 32 // 抽屉把手（px），与 .drawer-handle 同口径
const DRAWER_TOOLS_H = 44 // 常驻工具条（px），与 .poster-tools 同口径
const DRAWER_BOTTOM_PAD = 0 // 抽屉底部不再留空白条：滚动区直接贴到底栏，配置区不被空白裁掉
// 收起档只留「把手 + 工具条」，把舞台让给预览：常规机型画布可保持 1:1 完整高清。
const DRAWER_BASE_H = DRAWER_HANDLE_H + DRAWER_TOOLS_H + DRAWER_BOTTOM_PAD
// 所有工具页展开档统一用背景页的配置区高度：切标签时抽屉与舞台都不跳高，
// 任何标签都能看到和背景页一样多的配置项（背景页是内容最多的一档）。
// 实测背景页展开内容（每日条 + 筛选胶囊行 + 背景条与提示）约 215px：
// 第一百九十八轮后新增筛选胶囊行约 29px，再留少量余量取 220px；背景缩略图
// 下边沿与提示行完整露出，不再被滚动区裁切。
// scroll-view 仍保留滚动兜底，极低屏上也能滑到全部配置。
const DRAWER_SCROLL_H = 220
const ACTIONS_TOP_PAD = 4 // 底栏顶部呼吸（px）：只留 4px，不再和抽屉底部叠出空白条
const ACTIONS_PAD_Y = 8 // 底栏底部呼吸（px，另加安全区）
const ACTIONS_BASE_H = ACTIONS_TOP_PAD + 44 + ACTIONS_PAD_Y // 4 上 + 44 按钮 + 8 下（不含安全区）
const MIN_STAGE_SCALE = 0.35
// 预览允许等比放大超过 1:1，把收起档的可用宽度用满（原先封顶 1 导致宽屏两侧空出
// 一大截）；上限 1.5 防止平板/折叠屏上画布被放得过大。canvas backing store 同步
// 按放大倍数提升，避免 CSS 拉伸发虚。
const MAX_STAGE_SCALE = 1.5
// 跟手滑动：位移超过行程 40% 或速度超过 0.35px/ms 即吸附到该方向；
// 小于 8px 视为点击，保留「点把手展开/收起」老路径。
const SNAP_PROGRESS = 0.4
const SNAP_VELOCITY = 0.35
const TAP_SLOP = 8

export function safeBottomOf(info: any): number {
  if (info && typeof info.screenHeight === 'number' && info.safeArea && typeof info.safeArea.bottom === 'number') {
    return Math.max(0, info.screenHeight - info.safeArea.bottom)
  }
  return Math.max(0, Number(info && info.safeAreaInsets && info.safeAreaInsets.bottom) || 0)
}

export function drawerHeightFor(_tool: string, expanded: boolean): number {
  if (!expanded) return DRAWER_BASE_H
  return DRAWER_BASE_H + DRAWER_SCROLL_H
}

// 画布上方留白按舞台剩余空间对称下发（舞台用 flex-start 对齐），
// 避免「固定 12px + justify-content:center」在大屏上叠出明显的上方空白。
export function stagePadTopOf(stageAreaH: number, stageH: number, hasTip: boolean): number {
  const contentH = stageH + (hasTip ? STAGE_VISITOR_TIP_H : 0) + STAGE_PAD_GAP
  return Math.max(0, Math.round((stageAreaH - contentH) / 2))
}

// 纯函数：由窗口信息算舞台显示尺寸与抽屉/底栏占位。
// 所有高度统一以 px 输出并内联到 WXML：抽屉与底栏都是 fixed（脱离文档流），
// 舞台区必须用 stageAreaH 显式扣除它们，否则 flex:1 会吃满整屏、画布被居中
// 后出现大片空白且下半截被抽屉盖住。
// 拿不到真实 windowHeight（老基础库 / 测试桩）时不臆测缩放，保持 1:1。
export function stageMetrics(info: any, expanded: boolean, canEdit = true, _tool = 'bg') {
  const winH = Number(info && info.windowHeight)
  const safeBottom = safeBottomOf(info)
  const actionsH = ACTIONS_BASE_H + safeBottom
  const actionsPadBottom = ACTIONS_PAD_Y + safeBottom
  const hasDrawer = canEdit !== false
  const drawerH = hasDrawer ? drawerHeightFor(_tool, expanded) : 0
  const scrollH = hasDrawer && expanded ? Math.max(0, drawerH - DRAWER_BASE_H) : 0
  const baseH = Number.isFinite(winH) && winH > 0 ? winH : 667
  const stageAreaH = Math.max(120, baseH - actionsH - drawerH)
  if (!Number.isFinite(winH) || winH <= 0) {
    return {
      scale: 1,
      stageW: CANVAS_W,
      stageH: CANVAS_H,
      stageAreaH,
      stagePadTop: stagePadTopOf(stageAreaH, CANVAS_H, !hasDrawer),
      drawerH,
      scrollH,
      actionsH,
      actionsPadBottom,
    }
  }
  const winW = Math.max(240, Number(info && info.windowWidth) || 375)
  const pagePadX = STAGE_PAD_X
  const availW = Math.max(160, winW - pagePadX)
  const availH = Math.max(120, stageAreaH - STAGE_PAD_GAP - (hasDrawer ? 0 : STAGE_VISITOR_TIP_H))
  const raw = Math.min(MAX_STAGE_SCALE, availW / CANVAS_W, availH / CANVAS_H)
  const scale = Math.max(MIN_STAGE_SCALE, Math.min(MAX_STAGE_SCALE, Math.round(raw * 10000) / 10000))
  const stageH = Math.round(CANVAS_H * scale)
  return {
    scale,
    stageW: Math.round(CANVAS_W * scale),
    stageH,
    stageAreaH,
    stagePadTop: stagePadTopOf(stageAreaH, stageH, !hasDrawer),
    drawerH,
    scrollH,
    actionsH,
    actionsPadBottom,
  }
}

export function drawerTravel(_tool: string): number {
  return DRAWER_SCROLL_H
}

// 跟手阶段的渲染状态：抽屉按最大展开高度常驻，靠 translateY 露出对应部分；
// 舞台画布以收起档 1:1 尺寸为基准，用 translateY + scale 联动缩放，
// 两端与 stageMetrics(false/true) 的落位一致，全程只改 transform 不重排。
// progress: 0 = 完全收起，1 = 完全展开。
export function drawerGestureState(info: any, _tool: string, progress: number, canEdit = true) {
  const mc = stageMetrics(info, false, canEdit, _tool)
  const me = stageMetrics(info, true, canEdit, _tool)
  const travel = Math.max(0, me.drawerH - mc.drawerH)
  const p = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0))
  const k = mc.stageH > 0 ? (mc.stageH + (me.stageH - mc.stageH) * p) / mc.stageH : 1
  // scale 以画布中心为原点：要让视觉顶边落在 visualTop，布局顶边需补偿 (k-1)*半高
  const visualTop = mc.stagePadTop + (me.stagePadTop - mc.stagePadTop) * p
  const stageShiftY = visualTop - mc.stagePadTop + (mc.stageH / 2) * (k - 1)
  return {
    travel,
    drawerMaxH: me.drawerH,
    drawerOffset: travel * (1 - p),
    scrollH: travel,
    stageAreaH: mc.stageAreaH,
    stagePadTop: mc.stagePadTop,
    stageW: mc.stageW,
    stageH: mc.stageH,
    stageK: k,
    stageShiftY,
    // 视觉缩放（手指屏幕位移 → 画布坐标）与布局缩放（热区在 .poster-stage 内的坐标）分开：
    // .poster-stage 自带 transform:scale(stageK)，热区不能再乘一次，否则轮廓会偏小错位。
    stageScale: mc.scale * k,
    stageLayoutScale: mc.scale,
    visibleStageH: mc.stageAreaH + (me.stageAreaH - mc.stageAreaH) * p,
  }
}

// velocityPxPerMs：上滑为正、下滑为负；快速甩动优先于位移阈值。
export function shouldSnapExpand(progress: number, velocityPxPerMs: number): boolean {
  if (velocityPxPerMs > SNAP_VELOCITY) return true
  if (velocityPxPerMs < -SNAP_VELOCITY) return false
  return progress >= SNAP_PROGRESS
}

// 元素胶囊与海报绘制共用同一套「有没有数据」判据：
// 绘制时都是 `L.showX && data`，所以没填的字段点开也不会多出一行，
// 端上必须提前把它标成「未填」并解释原因，不能让用户以为开关坏了。
export const ELEMENT_OPTIONS = [
  { field: 'showAvatar', label: '头像' },
  { field: 'showName', label: '姓名' },
  { field: 'showTitle', label: '职位' },
  { field: 'showCompany', label: '公司' },
  { field: 'showAddress', label: '地址' },
  { field: 'showPhone', label: '手机' },
  { field: 'showLandline', label: '座机' },
  { field: 'showEmail', label: '邮箱' },
  { field: 'showQr', label: '小程序码' },
]

// 企业未配置朋友圈文案时的通用兜底（与后端 defaultPosterCopywriting 同文）。
// 占位符约定：{{name}} 姓名、{{company}} 公司全称、{{phone}} 手机、{{title}} 职位。
export const DEFAULT_POSTER_COPYWRITING = [
  '我是{{company}}的{{name}}，有需要随时联系我：{{phone}}',
  '{{company}} · {{name}}｜专业服务，欢迎随时咨询 {{phone}}',
  '交个朋友，我是{{name}}（{{company}}），电话 {{phone}}，需要时找我。',
]

// 访客态的转发文案（第二百零七轮）：收到别人海报的人在访客态也能一键复制，
// 但文案必须是**第三人称推荐**——第一人称「我是…」让访客以自己的名义发出
// 写着员工信息的话术，等于冒充员工。占位符仍替换成海报主人员工的信息，
// 由 fillPosterCopywriting 统一填充（与本人文案同一套约定）。
export const DEFAULT_POSTER_SHARE_COPYWRITING = [
  '推荐一位靠谱的朋友：{{company}} {{title}} {{name}}，电话 {{phone}}，有需要可以找他。',
  '我的朋友 {{name}}（{{company}}{{title}}）专业靠谱，有需要可以联系 {{phone}}。',
  '身边有需要的朋友可以找 {{company}} 的{{title}}{{name}}，联系方式 {{phone}}，帮忙推荐一下。',
]

// 把一条文案模板里的占位符替换成当前员工信息；缺失字段替换为空串。
export function fillPosterCopywriting(tpl: string, card: any): string {
  const emp = (card && card.employee) || {}
  const comp = (card && card.company) || {}
  const values: Record<string, string> = {
    name: String(emp.name || '').trim(),
    title: String(emp.title || '').trim(),
    company: String(comp.fullName || comp.shortName || '').trim(),
    phone: String(emp.phone || '').trim(),
  }
  return String(tpl || '')
    .replace(/\{\{\s*(name|company|phone|title)\s*\}\}/g, (_m, key: string) => values[key] || '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

// 生成「可复制」的朋友圈文案列表：逐条替换占位符、去空、去重，保持企业配置顺序。
export function buildCopywritingList(templates: any, card: any): string[] {
  const list: string[] = []
  const seen: Record<string, boolean> = {}
  if (!Array.isArray(templates)) return list
  for (const t of templates) {
    if (typeof t !== 'string') continue
    const filled = fillPosterCopywriting(t, card)
    if (!filled || seen[filled]) continue
    seen[filled] = true
    list.push(filled)
  }
  return list
}

export function emptyElementFields(card: any, qrUrl: string): string[] {
  const emp = (card && card.employee) || {}
  const comp = (card && card.company) || {}
  const has: Record<string, boolean> = {
    showAvatar: !!emp.avatar,
    showName: !!emp.name,
    showTitle: !!emp.title,
    showCompany: !!comp.fullName,
    showAddress: !!comp.address,
    showPhone: !!emp.phone,
    showLandline: !!emp.landline,
    showEmail: !!emp.email,
    showQr: !!qrUrl,
  }
  return ELEMENT_OPTIONS.filter((o) => !has[o.field]).map((o) => o.field)
}

// 画布几何（320×460 坐标系）→ 舞台 CSS 像素坐标。
// 二维码热区按缩放比换算；拖动增量则反向除以缩放比（见 onDragMove）。
export function scaleQrRect(geo: Geo, scale: number) {
  const s = scale > 0 ? scale : 1
  return {
    left: Math.round(geo.qr.x * s),
    top: Math.round(geo.qr.y * s),
    size: Math.round(geo.qr.size * s),
  }
}

// 自定义文字热区：由几何包围盒换算到舞台 CSS 像素。
// 与二维码一样只乘 stageLayoutScale（.poster-stage 自带 stageK 变换，不能再乘一次）。
// 热区四周外扩 8px 画布坐标，让 13px 的小字也有顺手的触控面积。
const CUSTOM_TEXT_HIT_PAD = 8
export function scaleCustomTextRect(geo: Geo, scale: number) {
  const s = scale > 0 ? scale : 1
  const box = geo && geo.customText
  if (!box) return { left: 0, top: 0, width: 0, height: 0 }
  const left = Math.max(0, box.left - CUSTOM_TEXT_HIT_PAD)
  const top = Math.max(0, box.top - CUSTOM_TEXT_HIT_PAD)
  const right = Math.min(CANVAS_W, box.right + CUSTOM_TEXT_HIT_PAD)
  const bottom = Math.min(CANVAS_H, box.bottom + CUSTOM_TEXT_HIT_PAD)
  return {
    left: Math.round(left * s),
    top: Math.round(top * s),
    width: Math.round(Math.max(0, right - left) * s),
    height: Math.round(Math.max(0, bottom - top) * s),
  }
}

Page({
  data: {
    staffId: 0,
    card: null as any,
    qrUrl: '',
    tempFilePath: '',
    // 微信隐私授权弹窗是否显示（由 ensurePrivacy 控制）：
    // 选图上传背景、存海报到相册前都要先取得用户对隐私政策的同意。
    privacyVisible: false,
    // 加载 / 失败态：海报是「先取数据 → 再画 canvas → 再导出图片」三步串起来的，
    // 任一步挂了都必须落到失败态并给重试入口——否则用户只看到一块白板，
    // 既不知道在加载也不知道失败了，只能退出重进（此前 Promise.all 没有 catch，
    // 断网时 reject 直接冒泡出 async 函数，页面永远停在空白）。
    loading: true,
    error: false,
    errorText: '海报生成失败',
    // 背景：posters 为内置素材（节日 / 节气 / 商务场景，数量以后端清单为准），customs 为员工自己上传的，
    // bgId 为当前选中（BG_NONE = 白底）。清单拉不到时两者为空、bgId 落 BG_NONE，
    // 页面退化成白底海报，不报错。
    posters: [] as any[],
    // 当前背景筛选键（全部 / 浅色 / 深色 / 节气 / 节日 / 商务 / 我的）与展示名；
    // 初始化恒回落「全部」，切走工具再回来不丢当前筛选（都是页面 data）。
    bgFilter: 'all',
    bgFilterName: '全部',
    bgFilterOptions: BG_FILTERS,
    // 当前筛选命中的内置海报完整清单（bgFiltered），横滑条只渲染其前缀 stripPosters，
    // 尾部占位卡按 bgFiltered.length 算「还有几张」；posters 仍是完整候选池。
    bgFiltered: [] as any[],
    // 横滑条 scroll-left 绑定：切筛选时在 0 / 1 间交替，值变化才会真的把条滚回起点
    bgStripLeft: 0,
    // 「网格」选择弹层：89 张横滑不便于对比，4 列网格一屏看 12–16 张直接点选
    bgSheetOpen: false,
    // 背景横滑条当前实际渲染的前缀（见 BG_STRIP_INIT）。posters 仍是完整候选池，
    // 供 resolveBgId / currentBg 用；两者不能合成一个，否则「选中了没渲染的图」
    // 会把背景判成不存在，静默退回白底。
    stripPosters: [] as any[],
    customs: [] as any[],
    // 缩略图加载失败的地址（按下标记）：WXML 用 `url && xxxFail[index] !== url` 判断。
    // 记 URL 而不是布尔标记——素材列表会重排（节气排最前）、会增删（上传 / 删除），
    // 下标会错位；比较 URL 时错位只会让标记失效（多画一次图），不会误藏别的图。
    customFail: [] as string[],
    posterFail: [] as string[],
    bgId: BG_NONE,
    // 当日风格的候选对象：buildState 选中 bg-topo 这类纯背景时挂这里，供 currentBg() 取图。
    // 为什么不塞进 posters：posters 是背景横滑条的候选池（配合 stripPosters 分页），
    // 77 张纯背景混进去会让「快速分享」变成滑半天；但它又必须能被 currentBg 找到，
    // 否则画布取不到图、铺白底，日期还压在没有留白区的姓名上（实测反馈过的 bug）。
    dailyBg: null as any,
    // 当天命中的素材 id（见 buildState）：空串表示今天既不是节日也不是节气，
    // 或年份超出内置表。wxml 用它给那张缩略图打角标。
    todayId: '',
    // 角标文案（节日名 / 节气名）
    todayName: '',
    // 角标类型：'festival' 节日 / 'term' 节气 / '' 无。两者配色不同，
    // 用户能看出「这张是因为过节」而不是「上次选的」。
    todayKind: '',
    // 当日风格（非节日/非节气日按 dayOfYear 从纯背景池轮换）：
    // todayId/Name/Kind 保持给节日节气用，日常风格的角标走 dailyLabel 单独一条，
    // 两套互不覆盖——今天既是节日又有当日风格时，只显示节日那张。
    dailyLabel: '',
    // bgAuto：当前这张背景是「当天自动挑的」（节日/节气/当日风格），不是用户自己选的。
    // 存偏好时要写回默认款而不是这张当天图——否则用户在节日日顺手调了下版式，
    // 偏好就被固化成「春节」，一个月后进页面还是春节（正是 DEFAULT_BG 注释里
    // 说的「会过时」）。用户一点背景就清零。
    bgAuto: false,
    // followDaily：是否跟随当日风格。默认开（后端列 default 1，端上初值也 true），
    // 员工手挑背景时置 false 退出，重开走设置项。老后端不回这个字段时保持 true。
    followDaily: true,
    // 企业海报模板（0097）：followCompany = 是否跟随企业模板；companyTemplate =
    // 企业是否配置过模板；companyLayout = 企业模板本身（恢复跟随时本地立即切换）。
    // 初值 false / null：老后端不下发这些字段时行为与以前完全一致（自有版式生效）。
    followCompany: false,
    companyTemplate: false,
    companyLayout: null as any,
    // 字体默认跟随企业档；员工在「文字」页选过不同档位才置 true，
    // 保存时发送空串哨兵表示「跟随企业」，恢复跟随企业时置回 false。
    posterFontOverride: false,
    // 企业模板的默认标语：员工未填个人标语时生效，输入框据此给提示
    companySlogan: '',
    // 恢复企业模板前的自定义确认弹窗（右上角 × / 点遮罩 / 取消都可关闭）
    restoreConfirmVisible: false,
    // 朋友圈文案弹层（0109）：copywritingList 是已替换当前员工信息的可复制文案，
    // 由 buildState 从 /api/employee/poster-prefs 下发（缺省回落通用模板）。
    copywritingOpen: false,
    copywritingList: [] as string[],
    // 底部面板：工具条（背景 / 版式 / 元素 / 配色 / 头像 / 位置）+ 只显示
    // 当前工具的那一行选项。默认落在背景上——换背景是最高频的操作。
    tool: 'bg',
    // 首次素材缓存的一行状态：固定渲染在背景提示行，不新增块、不顶画布。
    // 只在真有新图下载时出现，热缓存时始终为空。
    cacheHint: '',
    tools: TOOLS,
    layout: { ...DEFAULT_LAYOUT } as Layout,
    // 当前背景是否为深色底：有图且不是浅色素材（自定义图按深色处理）。
    // 文字页配色分组与兜底都看它，不再拿「有没有 bgId」判断——浅色素材图
    // 如果按有图就只给浅字系，深字会选不到、浅字又看不清。
    bgDark: false,
    // 当前实际生效的配色档位（与背景明暗不匹配的存储档位会退回 auto），
    // 供文字页配色两组选项（深色底浅字系 / 浅色底深字系）的选中态高亮
    colorTone: 'auto',
    templates: TEMPLATES,
    avatarOptions: AVATAR_OPTIONS,
    qrOptions: QR_OPTIONS,
    dailyDateOptions: DAILY_DATE_OPTIONS,
    posterFontOptions: POSTER_FONT_OPTIONS,
    // 输入框 maxlength 由常量提供：两处各写一个 30，改了一边就会静默不一致
    customMax: CUSTOM_TEXT_MAX,
    customTextSizeOptions: CUSTOM_TEXT_SIZE_OPTIONS,
    customTextWeightOptions: CUSTOM_TEXT_WEIGHT_OPTIONS,
    // 小程序码取不到时（后端未配 AppID / 微信接口抖动）不能静默留白：
    // 海报上画一个占位框 + 页面顶部给一条可重试的提示，
    // 否则用户会拿到一张「长按识别名片」却什么都没有的废图。
    qrError: false,
    qrMsg: '',
    // canUpload：有员工登录态才允许上传自定义背景（/api/employee/upload 要鉴权）。
    // 访客扫海报进来也能调版式（本地生效），但传不了自己的图。
    canUpload: false,
    // canEdit：这张海报归不归我编辑（== 登录员工 && 页面 staffId 就是我自己）。
    // 与 canUpload 分家是必要的：海报页会被转发给任何人，登录员工也完全可能
    // 打开**别人**的海报页——那时他不该拿到编辑入口。
    // 只读态下隐藏拖动层 / 工具条 / 上传，只留「保存」「转发」两个传播动作：
    // 海报是发给外人看的营销物料，被收件人改写再转发出去，品牌就不可控了。
    canEdit: false,
    // 只读态的一行说明：告诉访客这是谁的名片、他能做什么（见 wxml）
    visitorTip: '',
    uploading: false,
    // 二维码的透明热区（舞台 CSS 像素 = 画布几何 × stageScale）。
    // 独立成一个热区而不是靠算触摸点：算坐标要拿 canvas 的 boundingClientRect，
    // 而拖动是同步的、拿不到异步查询结果，第一下必然错位。热区由几何直接给出，
    // 天然准，且手指按下时就已经锁定在码上，拖的过程中热区不用跟着动。
    qrRect: { left: 0, top: 0, size: 0 },
    // 自定义文字热区（同样按 stageLayoutScale 换算，避免舞台缩放导致双重缩小）
    customTextRect: { left: 0, top: 0, width: 0, height: 0 },
    // 固定舞台 + 跟手滑出配置抽屉：抽屉常驻最大展开高度，靠 translateY 露出收起/展开档；
    // 舞台以收起档 1:1 画布为基准，用 transform 同步缩放，全程不触发布局重排。
    stageScale: 1,
    stageLayoutScale: 1,
    stageW: CANVAS_W,
    stageH: CANVAS_H,
    stageAreaH: 667 - ACTIONS_BASE_H - DRAWER_BASE_H,
    stagePadTop: 0,
    stageK: 1,
    stageShiftY: 0,
    drawerExpanded: false,
    drawerH: DRAWER_BASE_H,
    drawerMaxH: DRAWER_BASE_H + drawerTravel('bg'),
    drawerOffset: drawerTravel('bg'),
    scrollH: drawerTravel('bg'),
    dragActive: false,
    actionsH: ACTIONS_BASE_H,
    actionsPadBottom: ACTIONS_PAD_Y,
    // 元素胶囊的「未填写」状态（按当前员工/企业真实字段算）
    emptyFields: [] as string[],
    elementOptions: ELEMENT_OPTIONS.map((o) => ({ ...o, on: false, empty: false })),
  },
  windowInfo() {
    return typeof wx.getWindowInfo === 'function'
      ? wx.getWindowInfo()
      : (typeof wx.getSystemInfoSync === 'function' ? wx.getSystemInfoSync() : {})
  },
  // 按窗口当前可用高度和当前工具算落位（收起 progress=0 / 展开 progress=1）。
  // 抽屉 DOM 恒为最大展开高度，由 drawerOffset 控制露出多少；画布 DOM 恒为收起档
  // 尺寸，由 stageK / stageShiftY 控制视觉缩放。切换抽屉档位 / 工具、canEdit 落定时调用。
  applyStageFit() {
    const info = this.windowInfo()
    const expanded = !!this.data.drawerExpanded
    const g = drawerGestureState(info, this.data.tool, expanded ? 1 : 0, this.data.canEdit)
    const a = stageMetrics(info, expanded, this.data.canEdit, this.data.tool)
    this.setData({
      stageScale: g.stageScale,
      stageLayoutScale: g.stageLayoutScale,
      stageW: g.stageW,
      stageH: g.stageH,
      stageAreaH: g.stageAreaH,
      stagePadTop: g.stagePadTop,
      stageK: g.stageK,
      stageShiftY: g.stageShiftY,
      drawerH: a.drawerH,
      drawerMaxH: g.drawerMaxH,
      drawerOffset: g.drawerOffset,
      scrollH: g.scrollH,
      dragActive: false,
      actionsH: a.actionsH,
      actionsPadBottom: a.actionsPadBottom,
    })
    if (this._geo) this.syncQrRect(this._geo)
  },
  // 抽屉两档滑出/收回：收起看 1:1 大图，展开看当前工具的全部配置项。
  toggleDrawer() {
    if (this._suppressTap) {
      this._suppressTap = false
      return
    }
    const expanded = !this.data.drawerExpanded
    this.setData({ drawerExpanded: expanded })
    this.applyStageFit()
  },
  // 跟手滑动：只在抽屉把手 + 工具条响应，配置区仍由 scroll-view 自己滚。
  onDrawerTouchStart(e: any) {
    const t = e && e.touches && e.touches[0]
    if (!t || !this.data.canEdit) return
    const info = this.windowInfo()
    const g = drawerGestureState(info, this.data.tool, this.data.drawerExpanded ? 1 : 0, this.data.canEdit)
    this._suppressTap = false
    this._drawDrag = {
      startY: t.clientY,
      lastY: t.clientY,
      lastT: Date.now(),
      velocity: 0,
      moved: false,
      p0: this.data.drawerExpanded ? 1 : 0,
      progress: this.data.drawerExpanded ? 1 : 0,
      travel: g.travel,
      info,
    }
    this.setData({ dragActive: true })
  },
  onDrawerTouchMove(e: any) {
    const d = this._drawDrag
    const t = e && e.touches && e.touches[0]
    if (!d || !t || !d.travel) return
    const delta = d.startY - t.clientY // 上滑为正
    if (Math.abs(delta) > TAP_SLOP) d.moved = true
    const now = Date.now()
    const dt = Math.max(1, now - d.lastT)
    const instV = (d.lastY - t.clientY) / dt
    d.velocity = d.velocity * 0.6 + instV * 0.4
    d.lastY = t.clientY
    d.lastT = now
    const p = Math.max(0, Math.min(1, d.p0 + delta / d.travel))
    d.progress = p
    const g = drawerGestureState(d.info, this.data.tool, p, this.data.canEdit)
    this.setData({
      drawerOffset: g.drawerOffset,
      stageK: g.stageK,
      stageShiftY: g.stageShiftY,
    })
  },
  onDrawerTouchEnd() {
    const d = this._drawDrag
    this._drawDrag = null
    if (!d) return
    if (!d.moved) {
      this.setData({ dragActive: false })
      return
    }
    this._suppressTap = true
    const expand = shouldSnapExpand(d.progress, d.velocity)
    this.setData({ drawerExpanded: expand })
    this.applyStageFit()
  },
  // 元素项的「未填写」状态与绘制条件同源；卡片/二维码/版式变化时都要刷新。
  syncElementStatus() {
    const empty = emptyElementFields(this.data.card, this.data.qrUrl)
    const layout = this.data.layout || ({} as any)
    this.setData({
      emptyFields: empty,
      elementOptions: ELEMENT_OPTIONS.map((o) => ({
        ...o,
        on: !!layout[o.field],
        empty: empty.indexOf(o.field) >= 0,
      })),
    })
  },
  onLoad(query: any) {
    let staffId = parseInt(query.staffId || '0', 10)
    if (!staffId && query.scene) {
      const params = decodeURIComponent(query.scene)
      const m = /staffId=(\d+)/.exec(params)
      if (m) staffId = parseInt(m[1], 10)
    }
    this.setData({ staffId, canUpload: !!wx.getStorageSync('empToken') })
    this.applyStageFit()
    // 先起跑图片预热，与下面的接口请求**并行**（顺序有意义：预热是同步发请求，
    // 放前面能让三张图的首字节更早出网络）。拿不到快照时它什么也不做，
    // 行为与改造前一模一样。
    this.warmFromSnap()
    this.prepare()
  },
  // 预热：用本地快照里的三个地址先把图下载进 loadCached 的内存缓存，
  // 不等接口回来。这样 prepare() 拿到新数据后 draw() 直接从缓存取图，
  // 原本串行的「等图」那一波被吸收掉（实测省 0.7~1.1 秒，见 utils/postersnap.ts）。
  //
  // 离屏 canvas 只是拿一个能 createImage 的壳，不画任何东西；基础库太低
  // （< 2.16.1）或机型不支持时静默跳过——那些环境只是没变快，不会变慢。
  warmFromSnap() {
    const snap = readPosterSnap(this.data.staffId)
    if (!snap) return
    let canvas: any = null
    try {
      canvas = typeof wx.createOffscreenCanvas === 'function'
        ? wx.createOffscreenCanvas({ type: '2d', width: 1, height: 1 } as any)
        : null
    } catch (e) {
      canvas = null
    }
    if (!canvas || typeof canvas.createImage !== 'function') return
    const that = this
    const urls = [snap.bg, snap.avatar, snap.qr]
    urls.forEach((u: string) => {
      if (!u) return
      that.loadCached(canvas, u, (img: any) => {
        // 预热失败**不能**留着 3 秒失败锁：draw() 会在半秒后用到同一个地址，
        // 一次网络抖动就会让整张海报的背景变成白块。失败锁本来是给「拖动时
        // 每帧重试」兜底的，预热这一次不该占坑。
        if (!img && that._imgFails) delete that._imgFails[u]
      })
    })
  },
  // 把这次出图用到的三个图片地址存进本地快照。下次进页面靠它提前起跑。
  // 只记地址、不记内容：真正的数据永远以接口返回为准，快照错了最多白跑一次下载。
  saveSnap() {
    const bg = this.currentBg()
    writePosterSnap(this.data.staffId, {
      bg: (bg && bg.fileUrl) || '',
      avatar: empAvatar(this.data.card),
      qr: this.data.qrUrl || '',
    })
  },
  async prepare() {
    const sid = this.data.staffId
    // 重试时必须清掉上一张的 tempFilePath：否则导出失败后按钮还拿着旧图，
    // 用户点「保存/分享」会拿到上一版海报（数据可能已变），且不报错。
    this.setData({ loading: true, error: false, tempFilePath: '' })
    try {
      const [card, code, posters, prefs] = await Promise.all([
        request('GET', '/api/card?staffId=' + sid),
        // from=poster：后端把该标记埋进小程序码 scene（staffId=12&from=poster），
        // 访客扫海报上的码打开名片时，scene 含 from=poster → 来源归为 poster，
        // 与「扫普通码」区分开（两者 scene 都是 scan 区间，只能靠这个标记区分）。
        request('GET', '/api/wechat/wxacode?staffId=' + sid + '&from=poster'),
        // 海报背景清单拉不到（老后端 / 断流）不该拖垮出图：退化成白底即可，
        // 所以单独立 catch，不能让它把 Promise.all 带崩——海报本身才是主功能。
        request('GET', '/api/assets/posters').catch(() => null),
        // 个性化设置同理：拉不到就用本地缓存，绝不影响出图。
        //
        // 本人走员工接口（读写 + 完整背景清单）；访客走公开快照
        // （GET /api/poster-prefs?staffId=，只回渲染这一张海报所需的最小集）。
        // 没有这一支，访客看到的就是「员工名片数据 + 客户端默认版式」重新生成的
        // 一张——员工调的排版、挑的背景、写的 slogan 全都传不出去。
        this.data.canUpload
          ? request('GET', '/api/employee/poster-prefs').catch(() => null)
          : request('GET', '/api/poster-prefs?staffId=' + sid).catch(() => null),
      ])
      // /api/wechat/wxacode 成功返回 {code:0,data:{url}}（data.url 正确）；
      // /api/card 的 employee/company/profile 在响应根级（非 data 包裹），故此处直接存整个响应。
      //
      // 小程序码取不到是**必须显式处理**的一种失败：它是整张海报唯一的入口
      // （扫码看名片），悄悄画一张没有码的图发出去，等于发了一张废纸。
      // 常见原因是后端没配 AppID/AppSecret（接口直接回 code:1 + msg）。
      const codeResp = code as any
      const qrUrl = assetUrl(codeResp && codeResp.code === 0 && codeResp.data ? codeResp.data.url : '')
      const qrMsg = qrUrl ? '' : (codeResp && codeResp.msg) || '小程序码生成失败'
      // 头像为后端相对路径，canvas 的 img.src 需绝对 URL 才能加载
      const cardAny = card as any
      if (cardAny.employee) cardAny.employee.avatar = assetUrl(cardAny.employee.avatar)
      // 缓存两份原始响应：跟随开关切换时要重算默认背景（见 toggleFollowDaily），
      // 不能拿 this.data 里已经被 buildState 加工过的 posters 反推。
      ;(this as any)._postersResp = posters
      ;(this as any)._prefsResp = prefs
      ;(this as any)._cardResp = cardAny
      this.setData({ card, qrUrl, qrError: !qrUrl, qrMsg, ...this.buildState(posters, prefs, cardAny) })
      this.syncElementStatus()
      // canEdit 到这一步才落定：只读态没有抽屉，舞台区要占满底栏之上的全部高度
      this.applyStageFit()
      // setData 之后再存：saveSnap 从 this.data 里取「这一版最终选中的背景」，
      // 放在前面会存到上一版的 bgId。
      this.saveSnap()
      // 导航栏标题按**员工所属企业**设置（海报在这里是替企业做的营销物料）。
      // 全局标题只有产品名，不覆盖就永远是「微传名片」——多租户下等于没品牌。
      // 放在 setData 之后：企业信息随 card 一起回来，此时才拿得到简称。
      applyBrandTitle(cardAny.company)
      // 缩略图缓存必须等在 canvas 三张图取完、海报导出落定之后再起跑：
      // 早一步就会和画布真正要用的背景/头像/码抢同一条网络，首尾一起变慢。
      // 不 await：首屏不能等 110 张图下载完才能看和切预览。
      // 同步内部已逐张吞掉失败；这里再兜一层，绝不能让它冒泡到 prepare 的
      // catch 里把整页判成「名片信息加载失败」（缓存只是加速，不是主功能）。
      const that = this
      this.draw(() => {
        // 蜂窝网络下不跑 1MB 全量预热，只补「这次一定看得到」的几张：
        // 首屏横滑条的前 8 张 + 当前选中的那张（当日风格不在横滑条里）。
        const visible = (that.data.stripPosters || [])
          .map((p: any) => p.thumbUrl)
          .filter((u: string) => !!u)
        const current = that.currentBg()
        if (current && current.thumbUrl) visible.push(current.thumbUrl)
        const essential = Array.from(new Set(visible)) as string[]

        let lastHint = 0
        syncPosterAssets(posters, {
          essential,
          // 提示只占背景面板里已有的那一行，不新增块、不顶画布。
          // 110 张逐张 setData 会让这一行疯狂跳数，按十分之一粒度节流。
          onProgress: (done, total) => {
            const step = Math.max(1, Math.ceil(total / 10))
            if (done !== total && done - lastHint < step) return
            lastHint = done
            that.setData({ cacheHint: '正在优化切换速度 ' + done + '/' + total })
          },
        })
          .then((r) => {
            if (r.skipped) that.setData({ cacheHint: '仅 Wi-Fi 下自动优化切换速度' })
            else if (r.failed) that.setData({ cacheHint: '网络恢复后自动优化' })
            else if (r.downloaded) that.setData({ cacheHint: '已优化，切换更快' })
            else return // 已是热缓存：别每次进页面都弹一句
            // 一行状态看完就收，长期占着提示位反而像报错。
            // 先清上次的定时器：用户 2 秒内退出再进来时，旧定时器不能把新提示抹掉。
            if ((that as any)._cacheHintTimer) clearTimeout((that as any)._cacheHintTimer)
            ;(that as any)._cacheHintTimer = setTimeout(() => that.setData({ cacheHint: '' }), 2000)
          })
          .catch(() => {})
      })
    } catch (e) {
      this.setData({ loading: false, error: true, errorText: '名片信息加载失败，请检查网络' })
    }
  },
  // 单独重取小程序码：码是唯一会因为「后端配置」而失败的部分，
  // 不该逼用户为了它把整页（背景 + 版式）重新加载一遍。
  retryQr() {
    const that = this
    request('GET', '/api/wechat/wxacode?staffId=' + this.data.staffId + '&from=poster')
      .then((res: any) => {
        const url = assetUrl(res && res.code === 0 && res.data ? res.data.url : '')
        if (!url) {
          that.setData({ qrError: true, qrMsg: (res && res.msg) || '小程序码生成失败' })
          wx.showToast({ title: (res && res.msg) || '小程序码生成失败', icon: 'none' })
          return
        }
        // 换 URL 必须让缓存失效：同一 staffId 的码对象名固定，重生成后 URL 可能不变
        // 但内容已更新（TTL 覆盖写），缓存里那张旧图会被继续用。
        that._imgs = {}
        that._imgFails = {}
        that.setData({ qrUrl: url, qrError: false, qrMsg: '', tempFilePath: '' })
        // 码的地址可能换了（见上面清缓存那段注释）：快照跟着更新，
        // 否则下次进页面预热的还是那张旧码，白跑一次下载。
        that.saveSnap()
        that.draw()
      })
      .catch(() => that.setData({ qrError: true, qrMsg: '网络异常，小程序码获取失败' }))
  },
  // 把「内置素材 + 后端设置 + 本地缓存」合成页面状态。
  // 优先级：后端有记录就用后端的（跨设备一致）；后端说没记录（exists=false）
  // 或拉取失败，则用本机上次的选择——否则换新账号第一进页面会把手挑的背景冲掉。
  //
  // 节气自动选（`solarTermOfDate`）：当天正好是节气日时，把该节气的内置素材
  // 排到背景条第一位，并在用户没有自己的选择时直接选中它。非节气日与改造前
  // 完全一致（默认商务款），不会出现「十月还在发立春图」。
  //
  // 节日优先（`festivalOfDate`）：**先判节日，再判节气**。同一天既是节日又是
  // 节气时（2020-2040 有 14 处，如 2026-03-20 龙抬头撞春分、2038-02-04 春节
  // 撞立春）用节日那张——正月初四用户想看到「春节」而不是「立春」。
  // 判节日是纯查表 + 几次判等，比节气还便宜，放前面不心疼。
  buildState(postersResp: any, prefsResp: any, cardResp?: any) {
    const raw: any[] = postersResp && postersResp.code === 0 && postersResp.data && postersResp.data.items
      ? postersResp.data.items
      : []
    const now = new Date()
    const festival: Festival | null = festivalOfDate(now)
    const term: SolarTerm | null = solarTermOfDate(now)
    // 当日风格只有「今天既不是节日也不是节气」时才算出来——特殊日子让位给
    // 节日/节气那张（产品口径：节日 > 节气 > 当日风格 > 默认款）。
    // 同时受 followDaily 开关控制：员工手挑过背景后不再自动换。
    const rawDaily: DailyBackground[] = postersResp && postersResp.code === 0 && postersResp.data && postersResp.data.backgrounds
      ? postersResp.data.backgrounds
      : []
    const daily = !festival && !term ? pickDailyBackground(rawDaily, now) : null
    const dailyPick = daily
      ? {
          ...daily.bg,
          id: daily.bg.id,
          name: daily.bg.name,
          // 当日风格给的就是缩略图路径，可直接用本地缓存；fileUrl 仍保留远端原地址
          thumbUrl: resolveThumb(assetUrl(daily.bg.file)),
          fileUrl: assetUrl(daily.bg.file),
          custom: false,
          daily: true,
          light: !!daily.bg.light,
        }
      : null
    const posters = festivalFirst(
      termFirst(
        raw
          .filter((p) => p && p.id)
          .map((p) => ({
            id: p.id,
            name: p.name || '',
            // 预览缩略图走本地缓存；原图留给画布出图，不能拿缩略图喂 640×920 画布
            thumbUrl: resolveThumb(assetUrl(p.thumb || p.file)),
            fileUrl: assetUrl(p.file),
            custom: false,
            // 浅色素材（清单里带 light: true）：文字配色要切深字系，不能一律当深底
            light: !!p.light,
            // 主题分组（term / festival / business）：背景筛选胶囊与网格弹层用
            group: p.group || '',
          })),
        term
      ),
      festival
    )
    // 当天该自动选的那张：节日优先，见 pickToday
    const today = pickToday(festival, term, posters)

    const pd = prefsResp && prefsResp.code === 0 && prefsResp.data ? prefsResp.data : null
    const customs = (pd && pd.backgrounds ? pd.backgrounds : [])
      .filter((b: any) => b && b.id && b.file)
      .map((b: any) => ({
        id: b.id,
        name: b.name || '我的背景',
        thumbUrl: assetUrl(b.file),
        fileUrl: assetUrl(b.file),
        // raw 保留后端原始值（相对路径或绝对 CDN URL）：回存时原样提交，
        // 不能拿 fileUrl 反推——CDN 域名和 API 域名可能不同，反推会拼错。
        raw: b.file,
        custom: true,
        // 员工随手拍的图亮度未知：按深色底处理（沿用白字 + 压暗遮罩的既有兜底）
        light: false,
      }))

    // canEdit：这张海报归不归我编辑。判据是「我的 staffId == 页面 staffId」，
    // 而不是「有没有登录」——登录员工完全可能打开**别人**转发来的海报页，
    // 那时把我的版式套在他的名片上既怪异又危险（改动会存进我自己的设置里）。
    //
    // 我的 staffId 有两个来源，缺一不可少：
    //  1. 员工接口回的 staffId（2026-10-28 起后端带）；
    //  2. 登录时写进 globalData.myStaffId 的那份（「我的」页会写，海报页的主入口
    //     正是「我的 → 生成海报」，进去时必然已就绪）。
    // 只认 1 会让**老后端 + 新小程序**的员工自己也变成只读（他自己排的版式
    // 突然改不动了）；只认 2 则覆盖不到「换设备后没开过『我的』页」的路径。
    // 两个都没有时才降级只读——宁可少给编辑权，也不能把别人的名片开放给他改。
    const myStaff = Number(pd && pd.staffId) || myStaffId()
    const owner = !!this.data.canUpload && myStaff > 0 && myStaff === this.data.staffId

    // 版式来源：服务端有记录就用它；没有时**只有本人**才回落到本机缓存——
    // 本机那份是员工自己手机上的偏好，跟访客无关。访客一律从默认重新算，
    // 这样「别人看到的」永远等于「员工排的」（公开快照 exists=false 时
    // 说明员工根本没调过，此时默认版式本来就是他要的效果）。
    // 0097：跟随企业的员工即使没有设置行（exists=false），也以服务端下发的生效版式
    // （企业模板）为准——否则新员工永远看不到企业模板，只有自己改过的人看得到。
    // 朋友圈文案（0109）：仅本人端计算并展示入口；公开快照不下发文案，访客也不需要。
    // 第二百零七轮：访客态改用**第三人称转发文案**（内置模板），收到海报的人
    // 也能一键复制帮员工转发——第一人称「我是…」让访客冒充员工，不合适。
    const rawCopy = pd && Array.isArray(pd.copywriting) && pd.copywriting.length
      ? pd.copywriting
      : DEFAULT_POSTER_COPYWRITING
    const copywritingList = owner
      ? buildCopywritingList(rawCopy, cardResp)
      : buildCopywritingList(DEFAULT_POSTER_SHARE_COPYWRITING, cardResp)
    const followCompany = !!(pd && pd.followCompany === true)
    const companyTemplate = !!(pd && pd.companyTemplate === true)
    const companyLayout = pd && pd.companyLayout ? normalizeLayout(pd.companyLayout) : null
    const useServerLayout = !!(pd && (pd.exists || followCompany))
    const layout = normalizeLayout(useServerLayout ? pd.layout : owner ? this.readLayout() : null)
    // 员工生效字体与企业默认不同 → 说明员工已单独选过字体；相同则视为跟随企业
    const posterFontOverride = !!(companyLayout && companyLayout.posterFont && layout.posterFont !== companyLayout.posterFont)
    const savedBg = pd && pd.exists ? pd.bgId || BG_NONE : owner ? this.readBg() : null
    // followDaily：后端有值用后端（含公开快照，保证访客看到的是员工的选择）；
    // 老后端没下发时保持端上默认 true，不能因为字段缺失就退出新行为。
    const followDaily = pd && typeof pd.followDaily === 'boolean' ? pd.followDaily : true
    // 「存的正好是默认商务款」也算没自己选过：见 resolveBgId 里同一处的说明。
    // 不这么判的话，第一次在节日日调了下版式就会把偏好固化成默认款，
    // 之后每个节日日都不再自动换了——而当天图的意义就在于「当天」。
    // 叠加跟随开关：关掉时即便存的是默认款也算「用户明确要这个」，不再自动换。
    const noChoice = followDaily && (savedBg === null || savedBg === DEFAULT_BG)
    // 当天图取节日那张，节日没有（或素材不在清单里）时才落到节气；两者都没有
    // 且跟随开启时用当日风格。逐级回落，缺图不中断。
    const preferId = today ? today.id : dailyPick ? dailyPick.id : undefined
    // 当日风格不进可视横滑条（51 张塞进去会把「快速分享」变成滑半天），
    // 但要进 resolveBgId 的候选池，否则选中一个不存在的 id 会渲染空背景。
    const bgPool = dailyPick ? [...posters, dailyPick] : posters
    const bgId = noChoice
      ? resolveBgId(null, bgPool, customs, preferId)
      : resolveBgId(savedBg, bgPool, customs)
    // 当前选中背景的明暗：浅色素材（light）与简洁白算浅底，深色素材与自定义图算深底
    const pickedBg = bgId
      ? customs.find((c: any) => c.id === bgId) || bgPool.find((p: any) => p.id === bgId) || null
      : null
    const bgDark = !!pickedBg && !pickedBg.light
    // 背景筛选：buildState 可能被 toggleFollowDaily 等再次调用，沿用当前筛选键，
    // 不要把用户正在看的筛选结果悄悄重置回「全部」。
    const activeFilter = BG_FILTERS.some((f) => f.key === this.data.bgFilter)
      ? this.data.bgFilter
      : 'all'
    const activeFilterName = (BG_FILTERS.find((f) => f.key === activeFilter) || BG_FILTERS[0]).name
    const bgFiltered = filterBgPosters(posters, activeFilter)

    return {
      posters,
      bgFilter: activeFilter,
      bgFilterName: activeFilterName,
      bgFiltered,
      stripPosters: bgFiltered.slice(0, BG_STRIP_INIT),
      customs,
      layout,
      bgId,
      bgDark,
      // 只有当日海报真被选中时才挂候选对象。节日/节气日 dailyPick 为 null，
      // 或用户手挑了别的背景，都为 null——currentBg 不会误取到它。
      dailyBg: dailyPick && bgId === dailyPick.id ? dailyPick : null,
      canEdit: owner,
      copywritingList,
      followDaily,
      followCompany,
      companyTemplate,
      companyLayout,
      posterFontOverride,
      companySlogan: companyLayout ? companyLayout.customText || '' : '',
      // 只读态的一行说明：访客进来看见的是一整块海报加两个按钮，
      // 不写清楚「这是谁的、我能做什么」，他会以为这是个打不开的页面。
      visitorTip: owner || !cardResp ? '' : visitorTipOf(cardResp),
      // 当天命中的素材 id（非节日/非节气日、表外年份为空串）。wxml 用它给那张
      // 缩略图打一个名字角标：自动选中只靠蓝色边框看不出来是因为当天，
      // 用户会以为是上次的选择。
      todayId: today ? today.id : '',
      // 角标文案（节日名优先，与 todayId 同源）
      todayName: today ? today.name : '',
      todayKind: today ? today.kind : '',
      // 当日风格的日期文案：只有它真被选中时才显示（节日/节气日不写，
      // 那些素材顶部已经烧了标题，再写字会重叠）。
      dailyLabel: dailyPick && bgId === dailyPick.id ? daily.label : '',
      // 只有「没选过 + 当天命中 + 当天图真在清单里」才算自动挑的
      bgAuto: !!(noChoice && bgId === (today ? today.id : dailyPick ? dailyPick.id : '')),
    }
  },
  readBg(): string | null {
    try {
      // null = 从没选过（与「明确选了原样」区分开）：
      // wx.getStorageSync 对「键不存在」和「存的是空串」都返回 ''，
      // 所以「原样」落库时写哨兵值 'none'，空串只代表没存过。
      const raw = wx.getStorageSync(BG_KEY + ':' + this.data.staffId)
      if (!raw) return null
      return raw === BG_NONE_STORE ? BG_NONE : String(raw)
    } catch (e) {
      return null
    }
  },
  saveBg(id: string) {
    try {
      wx.setStorageSync(BG_KEY + ':' + this.data.staffId, id || BG_NONE_STORE)
    } catch (e) {
      // 存不下（存储满 / 隐私模式）不影响本次出图，下次进来退回默认即可
    }
  },
  readLayout(): Layout {
    try {
      const raw = wx.getStorageSync(LAYOUT_KEY + ':' + this.data.staffId)
      return normalizeLayout(raw ? JSON.parse(raw) : null)
    } catch (e) {
      // 存储里是脏值（老版本 / 手工改过）：回落默认，不让页面白屏
      return { ...DEFAULT_LAYOUT }
    }
  },
  saveLayout(layout: Layout) {
    try {
      wx.setStorageSync(LAYOUT_KEY + ':' + this.data.staffId, JSON.stringify(layout))
    } catch (e) {
      // 同上：存不下不影响本次出图
    }
  },
  // 当前选中的背景对象（内置或自定义），没选/找不到返回 null（= 白底）
  currentBg(): any {
    const id = this.data.bgId
    if (!id) return null
    return (
      this.data.customs.find((p: any) => p.id === id) ||
      this.data.posters.find((p: any) => p.id === id) ||
      // 当日风格的纯背景不进 posters（避免污染横滑条），但必须在这里能找到，
      // 否则 bgId 有值、画布却取不到图 → 白底 + 日期压姓名。
      (this.data.dailyBg && this.data.dailyBg.id === id ? this.data.dailyBg : null)
    )
  },

  // ---- 背景 ----

  // 背景缩略图加载失败：记下失败的地址，WXML 据此换成同尺寸灰块（见 utils/thumb.ts）。
  // 这里不做「缩略图 → 原图」回退：自定义背景的 thumbUrl 与 fileUrl 是同一个地址，
  // 内置素材的 thumb 由素材清单直出（清单里没有的图根本不会列出来），
  // 真挂了再退一次原图也是同一份坏文件，不如直接给干净占位。
  onImgFail,

  // 背景条续批：只在「已经滑到接近尾部」时多挂一批真实缩略图。
  //
  // 不按 scroll 事件计数、也不在 onLoad 里全量渲染：真机上 59 张缩略图即使带
  // lazy-load，首屏仍会排几十个图片请求，画布那三张要等它们让路（用户看到
  // 「背景浏览区迟迟不出图」）。占位卡保证 scroll-view 的宽度足够触发滚动，
  // 续批只改前缀数组、不碰 posters 候选池——已保存的背景即便排在后面也找得到。
  onBgScroll(e: any) {
    const d = (e && e.detail) || {}
    const left = Number(d.scrollLeft) || 0
    const view = Number(d.clientWidth) || 0
    const total = Number(d.scrollWidth) || 0
    // 老基础库可能不给 clientWidth/scrollWidth：这里不猜总宽，交给 scrolltolower
    // （onBgReachEnd）在真滑到尾部时兜底续批，避免拿 0 当总宽在每次 scroll 里 setData。
    if (!view || !total) return
    if (left + view < total - BG_STRIP_TAIL_PX) return
    this.growBgStrip()
  },
  // scroll-view 的 scrolltolower：不依赖事件 detail 里的 scrollWidth/clientWidth，
  // 滑到距尾部 lower-threshold（240px）内就触发，作为旧基础库/事件字段缺失时的兜底。
  onBgReachEnd() {
    this.growBgStrip()
  },
  // 续批只改前缀数组、不碰完整候选池——已保存的背景即便排在后面也找得到。
  // 续批对象是当前筛选命中的清单（bgFiltered），不是未筛选的 posters，
  // 否则切到「浅色」后再滑会把深色素材也补进来。
  growBgStrip() {
    const all = Array.isArray(this.data.bgFiltered) ? this.data.bgFiltered : (this.data.posters || [])
    const shown = (this.data.stripPosters || []).length
    if (shown >= all.length) return
    this.setData({ stripPosters: all.slice(0, shown + BG_STRIP_STEP) })
  },

  // 切换背景筛选胶囊：横滑条与网格弹层共用同一份筛选状态，切完立刻各自重排；
  // 横滑条清回起点（scroll-left 在 0/1 间交替一次，值有变化才生效）。
  pickBgFilter(e: any) {
    const key = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.key) || 'all'
    const hit = BG_FILTERS.find((f) => f.key === key)
    if (!hit || key === this.data.bgFilter) return
    const list = filterBgPosters(this.data.posters || [], key)
    this.setData({
      bgFilter: key,
      bgFilterName: hit.name,
      bgFiltered: list,
      stripPosters: list.slice(0, BG_STRIP_INIT),
      bgStripLeft: this.data.bgStripLeft === 0 ? 1 : 0,
    })
  },
  openBgSheet() {
    this.setData({ bgSheetOpen: true })
  },
  closeBgSheet() {
    this.setData({ bgSheetOpen: false })
  },
  // 网格里点一张：选中并收起弹层。同一张再点一次 pickBg 会提前 return，
  // 但弹层仍要关——所以关闭放在 pickBg 之后无条件执行。
  pickBgFromSheet(e: any) {
    this.pickBg(e)
    this.setData({ bgSheetOpen: false })
  },
  // 网格里的「上传」：先收起弹层再走原来的选图上传流程，避免弹层盖住系统选图后的反馈
  uploadBgFromSheet() {
    this.setData({ bgSheetOpen: false })
    this.uploadBg()
  },

  // 切换底部工具：白名单外的值直接忽略（防止模板里写错 key 导致面板空白）
  switchTool(e: any) {
    const tool = e.currentTarget.dataset.tool
    if (!TOOLS.some((t) => t.key === tool)) return
    this.setData({ tool })
    // 抽屉高度全工具统一：切工具只换配置内容，舞台不再跳高/缩放
    this.applyStageFit()
  },
  // 切换海报背景：记住选择并整张重画（画布内容全变，必须重走导出流程，
  // 否则保存/分享按钮拿到的还是上一版背景的图）。
  pickBg(e: any) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || BG_NONE
    if (id === this.data.bgId) return
    // 手挑背景 = 明确退出跟随：否则下次进来又被当日风格覆盖，用户会以为
    // 自己的选择没生效。这是零报错的静默失败，必须显式关掉。
    // dailyBg 一并清掉：手挑后当前图不再是当日海报，留着它虽因 id 不匹配取不到，
    // 但会让状态语义变脏（followDaily 已 false 却还挂着当日候选）。
    // 不设 loading:true——daily-bar / 拖拽热区是 wx:if="{{!loading...}}"，置 true
    // 会把它们销毁、重绘完再重建：配置区高度先塌再弹回，下面的背景浏览区会
    // 先上移到工具条下方、再被闪出的「每日换一张」顶回去（与 toggleFollowDaily
    // 同一根因）。换背景只是本地重画，无需「生成中」遮罩；导出失败由
    // exportImage 自行落 error，错误提示不受影响。
    this.setData({ bgId: id, bgAuto: false, followDaily: false, dailyLabel: '', dailyBg: null, error: false, tempFilePath: '' })
    this.saveBg(id)
    this.saveSnap()
    this.syncPrefs()
    this.draw()
  },
  // 跟随开关：开=每天自动换当日风格，关=沿用手挑的背景。
  //
  // 关键：切换后必须重算默认背景，否则开关开了画布却不变。重算用 prepare 缓存的
  // 原始响应——this.data.posters 已被 buildState 加工过（加了 thumbUrl/fileUrl、
  // 重排过顺序），拿它反推会丢字段。关掉时把 bgId 钉到手选那张；开启时清掉
  // 本地手选记忆（写 DEFAULT_BG），让 noChoice 重新成立。
  toggleFollowDaily() {
    const next = !this.data.followDaily
    if (next) this.saveBg(DEFAULT_BG)
    const postersResp = (this as any)._postersResp || {}
    const basePrefs = (this as any)._prefsResp
    // 造一份带新开关值的 prefs 交给 buildState：它据此决定 noChoice 与 preferId。
    // 保留原响应的 backgrounds/layout/staffId，只改 followDaily 与 bgId。
    const src = basePrefs && basePrefs.code === 0 && basePrefs.data ? basePrefs.data : {}
    const prefsResp = {
      code: 0,
      data: {
        ...src,
        followDaily: next,
        bgId: next ? DEFAULT_BG : this.readBg() || DEFAULT_BG,
      },
    }
    const state = this.buildState(postersResp, prefsResp, (this as any)._cardResp)
    // 不设 loading:true——开关节点本身是 wx:if="{{!loading...}}"，置 true 会把它
    // 销毁、重绘完再重建，页面重排把滚动位置冲回顶部（实测切一次就跳一次）。
    // 开关只是本地重算候选背景，素材/画布都现成，无需「生成中」遮罩。
    // draw() 内部导出失败仍会自行置 error，错误提示不受影响。
    this.setData({
      followDaily: next,
      tempFilePath: '',
      bgId: state.bgId,
      bgAuto: state.bgAuto,
      dailyLabel: state.dailyLabel,
      dailyBg: state.dailyBg,
      todayId: state.todayId,
      todayName: state.todayName,
      todayKind: state.todayKind,
    })
    this.syncPrefs()
    this.draw()
  },
  // 日期预设：点开关右侧的「简洁 / 居中 / 醒目」即改版式里的三档枚举。
  // 用 applyLayout 而不是自己 setData：归一、本地落盘、防抖同步后端、重画
  // 都已经有统一入口，再写一遍就会漏掉其中一环。
  setDailyDateStyle(e: any) {
    if (!this.data.canEdit) return
    const style = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.style) || ''
    if (DAILY_DATE_KEYS.indexOf(style) < 0) return
    if (style === this.data.layout.dailyDateStyle) return
    this.applyLayout({ dailyDateStyle: style })
  },
  // 预设条整体吞掉冒泡，否则点选项的间隙会落到父节点的开关上，
  // 表现为「我只想改日期样式，结果每日换一张被关了」这种静默误操作。
  stopDailyPresetTap() {},
  // 上传自定义背景：选图 → 传对象存储 → 加进「我的背景」并选中。
  // 复用 /api/employee/upload（员工鉴权，与员工改头像同一条链路、同一存储层）。
  //
  // chooseMedia 是微信隐私接口：调用前须取得用户对隐私政策的同意，
  // 未同意则不打开选图器（用户不同意就不能采集照片，直接放弃本次操作）。
  async uploadBg() {
    // 判据用 canEdit 而不是 canUpload：登录员工打开**别人**的海报页时也有令牌，
    // 但那张海报不归他改，更不该让他把自己的背景图传到别人的素材库里。
    if (!this.data.canEdit) {
      wx.showModal({
        title: '提示',
        content: '登录员工账号后可以上传自己的背景图',
        showCancel: false,
      })
      return
    }
    if (this.data.uploading) return
    if (!(await ensurePrivacy(this))) {
      wx.showToast({ title: '需同意隐私政策才能使用', icon: 'none' })
      return
    }
    const that = this
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      success(res: any) {
        const filePath = res && res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath
        if (!filePath) return
        that.setData({ uploading: true })
        wx.showLoading({ title: '上传中', mask: true })
        wx.uploadFile({
          url: apiBaseUrl() + '/api/employee/upload',
          filePath,
          name: 'file',
          header: { Authorization: 'Bearer ' + (wx.getStorageSync('empToken') || '') },
          success(r: any) {
            wx.hideLoading()
            that.setData({ uploading: false })
            let body: any = {}
            try {
              body = JSON.parse(r.data)
            } catch {
              // 网关 502 / 反代返回 HTML 时响应体不是 JSON：先兜住再提示，
              // 否则 JSON.parse 抛错冒泡出回调，用户只看到卡住的「上传中」。
              wx.showToast({ title: '上传失败', icon: 'none' })
              return
            }
            const urls = body && body.data && body.data.urls
            if (body.code === 0 && urls && urls.length) {
              that.addCustomBg(urls[0])
            } else {
              wx.showToast({ title: body.msg || '上传失败', icon: 'none' })
            }
          },
          fail() {
            wx.hideLoading()
            that.setData({ uploading: false })
            wx.showToast({ title: '上传失败', icon: 'none' })
          },
        })
      },
    })
  },
  // 把上传结果加进自定义背景并选中。
  // id 由客户端生成（后端只校验格式）：c- + 时间戳36进制 + 4位随机，
  // 够短、可读、碰撞概率可忽略（同一员工最多 9 张）。
  addCustomBg(file: string) {
    const id = 'c-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    const bg = {
      id,
      name: '我的背景',
      thumbUrl: assetUrl(file),
      fileUrl: assetUrl(file),
      raw: file, // 后端返回的原始路径，回存时原样提交
      custom: true,
    }
    const customs = this.data.customs.concat([bg])
    // 加完留在背景工具里：用户下一步多半是再挑一张或直接保存，
    // 跳走会让他以为自己点错了
    // 同样不置 loading（理由见 pickBg）：所有换背景的路径都不能销毁 daily-bar，
    // 否则配置区收起再展开，上面「每日换一张」长栏会消失一下又闪回。
    this.setData({ customs, bgId: id, bgAuto: false, tool: 'bg', error: false, tempFilePath: '' })
    this.saveBg(id)
    this.saveSnap()
    this.syncPrefs()
    this.draw()
    wx.showToast({ title: '已添加背景' })
  },
  // 长按删除自定义背景（内置素材不可删——它们是编译进二进制的，删不掉）
  removeBg(e: any) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (!id) return
    const that = this
    wx.showModal({
      title: '删除背景',
      content: '只从你的背景列表移除，已保存的海报不受影响',
      success(res: any) {
        if (!res.confirm) return
        const customs = that.data.customs.filter((p: any) => p.id !== id)
        // 删掉的正是当前选中项：回落到默认款，否则画布会去加载一张已不在列表里的图。
        // 传 null 而不是 ''：'' 的语义是「用户明确选了原样」，这里要的是「没得选 → 默认」。
        const patch: any = { customs }
        if (that.data.bgId === id) {
          patch.bgId = resolveBgId(null, that.data.posters, customs)
          patch.bgAuto = false
          patch.dailyBg = null
          // 不置 loading（理由见 pickBg）：删当前背景后重画同样不能销毁 daily-bar
          patch.error = false
          patch.tempFilePath = ''
          that.saveBg(patch.bgId)
        }
        that.setData(patch)
        that.syncPrefs()
        if (patch.bgId !== undefined) that.draw()
      },
    })
  },

  // ---- 版式 ----

  pickTemplate(e: any) {
    this.applyLayout({ template: e.currentTarget.dataset.key })
  },
  toggleOption(e: any) {
    const field = e.currentTarget.dataset.field
    if (!field) return
    if ((this.data.emptyFields || []).indexOf(field) >= 0) {
      const label = e.currentTarget.dataset.label || '该项'
      wx.showToast({ title: label + '未填写，补充员工资料后显示', icon: 'none' })
      return
    }
    this.applyLayout({ [field]: !(this.data.layout as any)[field] } as any)
  },
  pickTextColor(e: any) {
    this.applyLayout({ textColor: e.currentTarget.dataset.color })
  },
  pickAvatarSize(e: any) {
    const size = parseInt(e.currentTarget.dataset.size, 10)
    if (!size) return
    this.applyLayout({ avatarSize: size })
  },
  // 二维码尺寸：0 = 自动。传 0 是合法值（不是「没选」），所以不能像头像那样
  // 用 `if (!size) return` 挡掉。
  pickQrSize(e: any) {
    const size = parseInt(e.currentTarget.dataset.size, 10)
    this.applyLayout({ qrSize: isNaN(size) ? 0 : size })
  },

  // ---- 自定义文字 ----
  //
  // 输入过程与提交分开处理：
  // - 每敲一个字都只 render()（画布立刻跟着变，不导出）。导出要编码整张 PNG，
  //   一个字一次会明显卡顿，而用户此时根本不看图，只想看文字对不对。
  // - 失焦 / 回车才 applyLayout()：归一 + 落存储 + 同步后端 + 重新导出。
  //   点「保存到相册」会先触发 blur，所以不会出现「存下来的还是旧文案」。
  onCustomText(e: any) {
    const raw = (e && e.detail && e.detail.value) || ''
    // 直接改 data 不 setData：input 自己维护着输入值，回写反而会让光标跳位
    this.data.layout = { ...this.data.layout, customText: raw }
    this.render()
  },
  commitCustomText() {
    this.applyLayout({ customText: this.data.layout.customText })
  },
  clearCustomText() {
    this.applyLayout({ customText: '' })
  },
  // 标语字号 / 字重：与标语内容一样属员工个人项，不触发「退出跟随企业模板」。
  pickCustomTextSize(e: any) {
    const size = parseInt(e.currentTarget.dataset.size, 10)
    if (isNaN(size)) return
    this.applyLayout({ customTextSize: nearestCustomTextSize(size) })
  },
  pickCustomTextWeight(e: any) {
    const w = e.currentTarget.dataset.weight
    if (CUSTOM_TEXT_WEIGHT_KEYS.indexOf(w) < 0) return
    this.applyLayout({ customTextWeight: w })
  },
  // 文字页字体：企业模板给默认档，员工可单独覆盖；选回企业默认档即恢复跟随，
  // 不会因此退出「跟随企业」（touchesCompanyLayout 不含 posterFont）。
  pickPosterFont(e: any) {
    const font = e.currentTarget.dataset.font
    if (POSTER_FONT_KEYS.indexOf(font) < 0) return
    const co = this.data.companyLayout
    const override = !(co && co.posterFont === font)
    const next = normalizeLayout({ ...this.data.layout, posterFont: font })
    this.setData({ layout: next, posterFontOverride: override })
    this.syncElementStatus()
    this.saveLayout(next)
    this.syncPrefs()
    this.draw()
  },

  // 按钮微调：每次 10px，按「上一次渲染算出的可拖区间」夹紧。
  // 不在 normalizeLayout 里夹：那里的上限是个防脏数据的粗框（±480），
  // 用粗框夹等于没夹——连点几下数字还在涨，海报却早就不动了。
  nudge(dx: number, dy: number) {
    const g = this._geo
    const L = this.data.layout
    const xr = g ? [g.range.contentXMin, g.range.contentXMax] : [-OFFSET_LIMIT, OFFSET_LIMIT]
    const yr = g ? [g.range.contentYMin, g.range.contentYMax] : [-OFFSET_LIMIT, OFFSET_LIMIT]
    this.applyLayout({
      offsetX: clampNum((L.offsetX || 0) + dx, xr[0], xr[1]),
      offsetY: clampNum((L.offsetY || 0) + dy, yr[0], yr[1]),
    })
  },
  offsetUp() {
    this.nudge(0, -OFFSET_STEP)
  },
  offsetDown() {
    this.nudge(0, OFFSET_STEP)
  },
  // 码的按钮微调：和内容区同一套步长与夹紧思路，但走自己那对偏移和区间。
  // 拖动仍是最顺手的，按钮是给「差一点点」和「手边正好有码热区挡着」的场景。
  nudgeQr(dx: number, dy: number) {
    const g = this._geo
    const L = this.data.layout
    const xr = g ? [g.range.qrXMin, g.range.qrXMax] : [-OFFSET_LIMIT, OFFSET_LIMIT]
    const yr = g ? [g.range.qrYMin, g.range.qrYMax] : [-OFFSET_LIMIT, OFFSET_LIMIT]
    this.applyLayout({
      qrOffsetX: clampNum((L.qrOffsetX || 0) + dx, xr[0], xr[1]),
      qrOffsetY: clampNum((L.qrOffsetY || 0) + dy, yr[0], yr[1]),
    })
  },
  qrUp() {
    this.nudgeQr(0, -OFFSET_STEP)
  },
  qrDown() {
    this.nudgeQr(0, OFFSET_STEP)
  },
  // 自定义文字的按钮微调：与内容、码完全独立，夹紧区间同样来自几何。
  nudgeCustomText(dx: number, dy: number) {
    const g = this._geo
    const L = this.data.layout
    const xr = g ? [g.range.customTextXMin, g.range.customTextXMax] : [-OFFSET_LIMIT, OFFSET_LIMIT]
    const yr = g ? [g.range.customTextYMin, g.range.customTextYMax] : [-OFFSET_LIMIT, OFFSET_LIMIT]
    this.applyLayout({
      customTextOffsetX: clampNum((L.customTextOffsetX || 0) + dx, xr[0], xr[1]),
      customTextOffsetY: clampNum((L.customTextOffsetY || 0) + dy, yr[0], yr[1]),
    })
  },
  customTextUp() {
    this.nudgeCustomText(0, -OFFSET_STEP)
  },
  customTextDown() {
    this.nudgeCustomText(0, OFFSET_STEP)
  },
  // 复位按对象拆开：拖歪了想回原位，指的从来只是「我刚弄乱的那一块」。
  // 一起归零会顺手把另外两块也挪回去——用户会以为自己的调整没保存上。
  resetContent() {
    this.applyLayout({ offsetX: 0, offsetY: 0 })
  },
  resetQr() {
    this.applyLayout({ qrOffsetX: 0, qrOffsetY: 0 })
  },
  resetCustomText() {
    this.applyLayout({ customTextOffsetX: 0, customTextOffsetY: 0 })
  },

  // ---- 拖动调整位置 ----
  //
  // 为什么拖比点按钮好：位置是个「看着调」的活儿，用户看到海报偏上了，第一反应
  // 是按住往下拽，而不是去数「点了三次下移」。按钮保留下来做精调（每次 10px）。
  //
  // 拖谁由「按在哪儿」决定：按在二维码热区（.qr-hit）上是拖码，按在自定义文字热区
  // （.custom-text-hit）上是拖标语，按在其余任何地方是拖整块信息。三个对象各有各的
  // 偏移，互不牵连——以前二维码钉死在底部居中、标语只能跟着姓名一起动，
  // 用户想单独挪其中一个只能整张海报一起动，结果别的元素也跟着歪。
  //
  // 实现上有三个坑，都在下面处理了：
  // 1) 每帧都 setData + 导出图片会卡：setData 走视图层通信，canvasToTempFilePath
  //    要编码整张 PNG。所以拖动中直接改 this.data（不通知视图层）并只 render()，
  //    松手才 setData + 导出一次。
  // 2) 每帧重新加载图片会闪：背景/头像/二维码都走 loadCached，首次加载后常驻内存。
  // 3) 每帧重新量文字算包围盒会白费力气：可拖区间只跟文字宽度有关、与当前位移
  //    无关，所以按「上一次渲染算出的 range」夹紧即可。
  onDragStart(e: any) {
    if (this.data.loading || this.data.error) return
    const t = e.touches && e.touches[0]
    if (!t) return
    const ds = (e.currentTarget && e.currentTarget.dataset) || {}
    const target = ds.target === 'qr' ? 'qr' : ds.target === 'customText' ? 'customText' : 'content'
    const geo = this._geo
    this._drag = {
      target,
      x: t.clientX,
      y: t.clientY,
      lastX: t.clientX,
      lastY: t.clientY,
      moved: false,
      // 可拖区间：没有几何（还没画过）时退回画布尺寸级别的保守区间
      bx: geo
        ? target === 'qr'
          ? [geo.range.qrXMin, geo.range.qrXMax]
          : target === 'customText'
            ? [geo.range.customTextXMin, geo.range.customTextXMax]
            : [geo.range.contentXMin, geo.range.contentXMax]
        : [-OFFSET_LIMIT, OFFSET_LIMIT],
      by: geo
        ? target === 'qr'
          ? [geo.range.qrYMin, geo.range.qrYMax]
          : target === 'customText'
            ? [geo.range.customTextYMin, geo.range.customTextYMax]
            : [geo.range.contentYMin, geo.range.contentYMax]
        : [-OFFSET_LIMIT, OFFSET_LIMIT],
    }
  },
  onDragMove(e: any) {
    const d = this._drag
    const t = e.touches && e.touches[0]
    if (!d || !t) return
    // 2px 死区：手指按下时几乎必然会带 1px 抖动，不设死区会让「点一下海报」
    // 也触发重画，白掉一帧
    if (!d.moved && Math.abs(t.clientX - d.x) < 2 && Math.abs(t.clientY - d.y) < 2) return
    d.moved = true
    // 用「增量 + 每帧夹紧」而不是「起点 + 总位移」：后者拖到边界再往回拉时，
    // 前半个行程都在填补越界的差值，手指动了画面不动，像卡住一样。
    // 舞台等比缩小后，手指在屏幕上的 px 位移要除以缩放比才是画布坐标的位移，
    // 否则缩小到 0.7 时拖一下会走 1.4 倍、越界夹紧也跟着失真。
    const s = this.data.stageScale || 1
    const dx = (t.clientX - d.lastX) / s
    const dy = (t.clientY - d.lastY) / s
    d.lastX = t.clientX
    d.lastY = t.clientY
    const L = this.data.layout
    // 直接改 data 不 setData：视图层不需要知道中间过程，画布本身就是反馈
    this.data.layout =
      d.target === 'qr'
        ? {
            ...L,
            qrOffsetX: clampNum(L.qrOffsetX + dx, d.bx[0], d.bx[1]),
            qrOffsetY: clampNum(L.qrOffsetY + dy, d.by[0], d.by[1]),
          }
        : d.target === 'customText'
          ? {
              ...L,
              customTextOffsetX: clampNum(L.customTextOffsetX + dx, d.bx[0], d.bx[1]),
              customTextOffsetY: clampNum(L.customTextOffsetY + dy, d.by[0], d.by[1]),
            }
          : {
              ...L,
              offsetX: clampNum(L.offsetX + dx, d.bx[0], d.bx[1]),
              offsetY: clampNum(L.offsetY + dy, d.by[0], d.by[1]),
            }
    this.render()
  },
  onDragEnd() {
    const d = this._drag
    this._drag = null
    if (!d || !d.moved) return
    // 松手才落视图层 / 存储 / 后端，并导出最终图
    const layout = normalizeLayout(this.data.layout)
    this.setData({ layout })
    this.saveLayout(layout)
    this.syncPrefs()
    // render 里会把热区挪到码的新位置（拖动中故意没挪）
    this.render(() => this.exportImage())
  },
  // 版式改动统一入口：归一 → 落地 → 重画 → 同步后端。
  // 必须重画并清掉 tempFilePath：版式变了但图没变的话，用户点「分享」发出去的
  // 还是旧版式那张，而且没有任何报错。
  // 不置 loading：图片都已缓存，重画 + 导出现在只要几十毫秒，盖一层「生成中」
  // 遮罩反而会在每次点选项时白闪一下。
  applyLayout(patch: any) {
    const layout = normalizeLayout({ ...this.data.layout, ...patch })
    const next: any = { layout, error: false, tempFilePath: '' }
    // 改到企业模板管控的维度（版式 / 文字配色 / 元素显隐 / 尺寸）即转为自定义，
    // 不再跟随企业模板；只改个人项（标语 / 位移 / 日期样式）保持跟随状态。
    if (this.data.followCompany && touchesCompanyLayout(patch)) next.followCompany = false
    this.setData(next)
    this.syncElementStatus()
    this.saveLayout(layout)
    this.syncPrefs()
    this.draw()
  },
  // 恢复跟随企业（0097）：会覆盖版式 / 配色 / 元素 / 尺寸，先弹可关闭的确认框，
  // 避免误点把员工自定义的配置冲掉（个人标语 / 位移 / 日期样式原样保留）。
  restoreCompany() {
    if (!this.data.canEdit || !this.data.companyTemplate) return
    this.setData({ restoreConfirmVisible: true })
  },
  // 三种关闭方式（右上角 × / 点遮罩 / 取消）共用同一出口
  closeRestoreConfirm() {
    if (!this.data.restoreConfirmVisible) return
    this.setData({ restoreConfirmVisible: false })
  },
  // 弹窗内容点击不冒泡到遮罩，避免误关
  stopModalTap() {},
  // 遮罩吞掉触摸移动，防止穿透到抽屉跟手手势
  stopModalMove() {},
  // 朋友圈文案（0109）：海报页底部入口打开弹层，列出自定义/通用文案（已填好
  // 当前员工姓名、公司、电话），点「一键复制」写入剪贴板后引导去朋友圈粘贴。
  // 第二百零七轮：访客态也开放（按钮显示「转发文案」，列表是第三人称推荐话术），
  // 守卫从 canEdit 改为「列表为空」——数据还没回来时提示稍候。
  openCopywriting() {
    if (!(this.data.copywritingList || []).length) {
      wx.showToast({ title: '文案生成中，请稍候', icon: 'none' })
      return
    }
    this.setData({ copywritingOpen: true })
  },
  closeCopywriting() {
    if (!this.data.copywritingOpen) return
    this.setData({ copywritingOpen: false })
  },
  async copyPosterCopywriting(e: any) {
    const idx = parseInt(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.index, 10) || 0
    const text = (this.data.copywritingList || [])[idx] || ''
    if (!text) return
    // setClipboardData 属微信隐私接口：与「复制全部信息」同口径，先取得隐私授权。
    const ok = await ensurePrivacy(this)
    if (!ok) {
      wx.showToast({ title: '需同意隐私政策才能复制', icon: 'none' })
      return
    }
    wx.setClipboardData({
      data: text,
      success: () => {
        this.setData({ copywritingOpen: false })
        wx.showToast({ title: '已复制，去朋友圈粘贴发布', icon: 'none' })
      },
      fail: () => wx.showToast({ title: '复制失败，请稍后重试', icon: 'none' }),
    })
  },
  // 点「恢复」才执行覆盖：先关弹窗，再本地立即切换并同步后端。
  confirmRestoreCompany() {
    this.closeRestoreConfirm()
    this.applyCompanyTemplate()
  },
  // 确认后的实际恢复：本地立即切换并同步后端，不重拉整页。
  applyCompanyTemplate() {
    if (!this.data.canEdit || !this.data.companyTemplate) return
    const base = normalizeLayout(this.data.companyLayout || null)
    const cur = this.data.layout
    const layout = normalizeLayout({
      ...base,
      customText: cur.customText,
      customTextSize: cur.customTextSize,
      customTextWeight: cur.customTextWeight,
      offsetX: cur.offsetX,
      offsetY: cur.offsetY,
      customTextOffsetX: cur.customTextOffsetX,
      customTextOffsetY: cur.customTextOffsetY,
      qrOffsetX: cur.qrOffsetX,
      qrOffsetY: cur.qrOffsetY,
      dailyDateStyle: cur.dailyDateStyle,
    })
    this.setData({ layout, followCompany: true, posterFontOverride: false, error: false, tempFilePath: '' })
    this.saveLayout(layout)
    this.syncPrefs()
    this.draw()
  },
  // 防抖同步：连点「上移」5 次不该发 5 个 PUT。
  syncPrefs() {
    if (!this.data.canEdit) return // 只读态（含「登录但打开别人的海报」）：一次都不写
    const that = this
    if ((this as any)._saveTimer) clearTimeout((this as any)._saveTimer)
    ;(this as any)._saveTimer = setTimeout(() => that.savePrefsNow(), 600)
  },
  // 立即保存（测试与页面 onHide 直接调，不等防抖）
  savePrefsNow() {
    if (!this.data.canEdit) return Promise.resolve(null)
    const that = this
    // 字体未覆盖时发空串哨兵：后端存空串，合并时跟随企业默认字体，
    // 企业之后换字体员工立即跟上；本地缓存仍存具体档位，保证出图不变。
    const layoutToSave = { ...this.data.layout }
    layoutToSave.posterFont = this.data.posterFontOverride ? layoutToSave.posterFont : ''
    const body = {
      // 自动挑的节气图不落库：写默认款（= 「没有自己的选择」）。
      // 写节气 id 会把偏好固化成那一张，一个月后进页面还在发上个月的节气图。
      bgId: this.data.bgAuto ? DEFAULT_BG : this.data.bgId,
      backgrounds: this.data.customs.map((b: any) => ({ id: b.id, name: b.name, file: b.raw || b.fileUrl })),
      layout: layoutToSave,
      followDaily: this.data.followDaily,
      followCompany: this.data.followCompany,
    }
    return request('PUT', '/api/employee/poster-prefs', body)
      .then((r: any) => {
        // 后端会归一（超限截断 / 选中项被删）：以返回值为准纠正本地，
        // 否则会出现「本地显示有、后端其实没有」的错位，下次进来就少一张。
        if (r && r.code === 0 && r.data) {
          const customs = (r.data.backgrounds || []).map((b: any) => ({
            id: b.id,
            name: b.name || '我的背景',
            thumbUrl: assetUrl(b.file),
            fileUrl: assetUrl(b.file),
            raw: b.file,
            custom: true,
          }))
          that.setData({ customs })
        }
        return r
      })
      .catch(() => null) // 保存失败不影响出图，本地缓存已经生效
  },
  onHide() {
    // 离开页面时把防抖中的改动落库：用户调完版式立刻返回，600ms 的定时器
    // 可能还没触发，不 flush 就白调了。
    if ((this as any)._saveTimer) {
      clearTimeout((this as any)._saveTimer)
      ;(this as any)._saveTimer = null
      this.savePrefsNow()
    }
  },
  retry() {
    this.prepare()
  },

  // ---- 版式计算（纯函数，单测可直接断言坐标）----

  // 算出每个元素的位置。三件事必须一起决定，所以合在一个函数里：
  // 1) 内容从哪开始（内置素材顶部有烧好的标题，要下移 150）
  // 2) 文字用深色还是浅色（浅底配深字，深底配浅字）
  // 3) 二维码能有多大（内容越高，留给码的空间越小，否则会叠在一起）
  //
  // 位移是「自由」的：内容块和二维码各有自己的 offset，可以拖到画布内任意位置。
  // 边界不用固定值，而是按**内容实际包围盒**夹紧——只有量出文字真实宽度，
  // 才能既让用户拖到贴边，又不会把字拖出画布被裁掉。
  // measure 由调用方（render）传入 ctx 量宽；不传时按字号粗估（单测用）。
  computeGeometry(
    W: number,
    H: number,
    darkBg: boolean,
    measure?: (text: string, size: number, weight?: string, font?: string) => number
  ): Geo {
    const L = this.data.layout
    const bg = this.currentBg()
    // 只有内置素材顶部烧了标题；自定义背景是用户自己的图，不能假设有留白
    const top = bg && !bg.custom ? TITLE_ZONE : PLAIN_TOP
    const light = (() => {
      // 与背景明暗不匹配的档位按「自动」兜底：深色底上选深字、浅色底上选浅字都不会真的画出来
      const eff = effectiveTextColor(L.textColor, darkBg)
      return isLightTextColor(eff) || (eff === 'auto' && darkBg)
    })()
    const s = L.avatarSize
    const cx = W / 2

    const emp = (this.data.card && this.data.card.employee) || {}
    const comp = (this.data.card && this.data.card.company) || {}
    const pad = 20 // 左右安全边距
    const innerMaxW = W - pad * 2
    // 标语样式（字号三档 + 字重两档，个人项）：默认 13px 常规与改造前逐像素一致
    const ctSize = L.customTextSize
    const ctWeight = L.customTextWeight === 'bold' ? 'bold' : undefined

    const items: TextItem[] = []
    let avatar: Geo['avatar'] = null
    let card: Geo['card'] = null
    let rule: Geo['rule'] = null
    let band: Geo['band'] = null
    // 未位移的内容底：用来定二维码的默认大小。用未位移值是为了让「拖动内容」
    // 不会连带把二维码改大改小（那样手感很怪）
    let baseBottom = top

    if (L.template === 'center') {
      let y = top
      if (L.showAvatar) {
        avatar = { x: cx - s / 2, y, size: s }
        y += s + 24
      }
      if (L.showName) {
        items.push({ text: emp.name || '', x: cx, y: y + 20, size: 20, weight: 'bold', align: 'center', maxWidth: innerMaxW })
        y += 26
      }
      baseBottom = y
      if (L.showTitle) {
        // 姓名关掉时职位顶上来当标题：否则头像下面只剩一条 13px 的灰色小字，
        // 看着像「名字没加载出来」
        items.push({
          text: emp.title || '', x: cx, y: y + (L.showName ? 16 : 20),
          size: L.showName ? 13 : 17, align: 'center', maxWidth: innerMaxW,
          dim: L.showName,
        })
        y += L.showName ? 22 : 26
        baseBottom = y
      }
      if (L.showCompany) {
        items.push({ text: comp.fullName || '', x: cx, y: y + 18, size: 14, align: 'center', maxWidth: innerMaxW })
        y += 22
        baseBottom = y
      }
      if (L.showAddress) {
        items.push({ text: comp.address || '', x: cx, y: y + 16, size: 12, align: 'center', maxWidth: innerMaxW, dim: true })
        y += 20
        baseBottom = y
      }
      if (L.showPhone && emp.phone) {
        items.push({ text: '手机 ' + emp.phone, x: cx, y: y + 16, size: 13, align: 'center', maxWidth: innerMaxW })
        y += 20
        baseBottom = y
      }
      if (L.showLandline && emp.landline) {
        items.push({ text: '座机 ' + emp.landline, x: cx, y: y + 16, size: 13, align: 'center', maxWidth: innerMaxW })
        y += 20
        baseBottom = y
      }
      if (L.showEmail && emp.email) {
        items.push({ text: emp.email, x: cx, y: y + 15, size: 12, align: 'center', maxWidth: innerMaxW, dim: true })
        y += 19
        baseBottom = y
      }
      if (L.customText) {
        items.push({ text: L.customText, x: cx, y: y + 18, size: ctSize, weight: ctWeight, align: 'center', maxWidth: innerMaxW, accent: true, customText: true })
        y += 20
        baseBottom = y
      }
    } else if (L.template === 'minimal') {
      // 极简：只留姓名 + 职位，字号放大，其余全砍——适合「就想发张干净的名片」
      let y = top + 20
      if (L.showName) {
        items.push({ text: emp.name || '', x: cx, y, size: 24, weight: 'bold', align: 'center', maxWidth: innerMaxW })
        if (L.showTitle) {
          items.push({ text: emp.title || '', x: cx, y: y + 26, size: 13, align: 'center', maxWidth: innerMaxW, dim: true })
          y += 26
        }
      } else if (L.showTitle) {
        // 姓名关掉：职位自己当主角，字号跟着放大，不然整张海报只剩一片空
        items.push({ text: emp.title || '', x: cx, y, size: 18, align: 'center', maxWidth: innerMaxW })
      }
      baseBottom = y + 6
      if (L.customText) {
        items.push({ text: L.customText, x: cx, y: y + 34, size: ctSize, weight: ctWeight, align: 'center', maxWidth: innerMaxW, accent: true, customText: true })
        baseBottom = y + 34
      }
    } else if (L.template === 'card') {
      // 卡片：信息装进一块半透明圆角底，压住背景里花哨的部分
      const cp = 16 // 卡片内边距
      let y = top + cp
      if (L.showAvatar) {
        avatar = { x: cp * 2, y, size: s }
      }
      const tx = L.showAvatar ? cp * 2 + s + 12 : cp * 2
      if (L.showName) {
        items.push({ text: emp.name || '', x: tx, y: y + 24, size: 19, weight: 'bold', maxWidth: W - tx - cp })
      }
      if (L.showTitle) {
        items.push({
          text: emp.title || '', x: tx,
          y: L.showName ? y + 44 : y + 30,
          size: L.showName ? 12 : 15, maxWidth: W - tx - cp, dim: L.showName,
        })
      }
      y += (L.showAvatar ? s : 0) + (L.showAvatar ? 14 : 58)
      if (L.showCompany) {
        items.push({ text: comp.fullName || '', x: cp * 2, y: y + 12, size: 13, maxWidth: W - cp * 4 })
        y += 20
      }
      if (L.showAddress) {
        items.push({ text: comp.address || '', x: cp * 2, y: y + 12, size: 12, maxWidth: W - cp * 4, dim: true })
        y += 18
      }
      if (L.showPhone && emp.phone) {
        items.push({ text: '手机 ' + emp.phone, x: cp * 2, y: y + 12, size: 13, maxWidth: W - cp * 4 })
        y += 18
      }
      if (L.showLandline && emp.landline) {
        items.push({ text: '座机 ' + emp.landline, x: cp * 2, y: y + 12, size: 13, maxWidth: W - cp * 4 })
        y += 18
      }
      if (L.showEmail && emp.email) {
        items.push({ text: emp.email, x: cp * 2, y: y + 11, size: 12, maxWidth: W - cp * 4, dim: true })
        y += 17
      }
      if (L.customText) {
        items.push({ text: L.customText, x: cp * 2, y: y + 12, size: ctSize, weight: ctWeight, maxWidth: W - cp * 4, accent: true, customText: true })
        y += 18
      }
      baseBottom = y + cp
      card = { x: cp, y: top, w: W - cp * 2, h: baseBottom - top }
    } else if (L.template === 'split') {
      // 分栏：头像在左、所有文字右对齐——镜像的经典款。
      // 靠右的文字贴住右边距，与左边的头像形成对角平衡；同一份内容换个方向，
      // 观感就从「名片」变成「版式设计」。
      const right = W - pad
      if (L.showAvatar) avatar = { x: pad, y: top + 6, size: s }
      const maxW = W - pad * 2 - (L.showAvatar ? s + 16 : 0)
      let y = top + 30
      if (L.showName) {
        items.push({ text: emp.name || '', x: right, y, size: 21, weight: 'bold', align: 'right', maxWidth: maxW })
        y += 24
      }
      if (L.showTitle) {
        items.push({
          text: emp.title || '', x: right, y: L.showName ? y : top + 30,
          size: L.showName ? 13 : 17, align: 'right', maxWidth: maxW, dim: L.showName,
        })
        y += 22
      }
      baseBottom = Math.max(y, L.showAvatar ? top + 6 + s : 0)
      let infoY = L.showAvatar ? top + s + 34 : y + 10
      const row = (text: string, size: number, dim: boolean, accent?: boolean, custom?: boolean) => {
        items.push({ text, x: right, y: infoY + 14, size, weight: custom ? ctWeight : undefined, align: 'right', maxWidth: W - pad * 2, dim, accent, customText: custom })
        infoY += size >= 14 ? 22 : 20
        baseBottom = Math.max(baseBottom, infoY)
      }
      if (L.showCompany) row(comp.fullName || '', 14, false)
      if (L.showAddress) row(comp.address || '', 12, true)
      if (L.showPhone && emp.phone) row('手机 ' + emp.phone, 13, false)
      if (L.showLandline && emp.landline) row('座机 ' + emp.landline, 13, false)
      if (L.showEmail && emp.email) row(emp.email, 12, true)
      if (L.customText) row(L.customText, ctSize, false, true, true)
    } else if (L.template === 'left') {
      // 大字：姓名放大到 27px 独占一行，下面压一条主色短线，信息紧凑左对齐。
      // 像一张「个人抬头」而不是名片——姓名本身就是画面主角。
      if (L.showAvatar) avatar = { x: W - pad - s, y: top, size: s }
      const maxW = W - pad * 2 - (L.showAvatar ? s + 16 : 0)
      let y = top + 34
      if (L.showName) {
        items.push({ text: emp.name || '', x: pad, y, size: 27, weight: 'bold', maxWidth: maxW })
        y += 8
        // 短线跟着姓名走：姓名关掉时不画，免得线上方空出一块
        rule = { x: pad, y, w: 36 }
        y += 20
      }
      if (L.showTitle) {
        items.push({ text: emp.title || '', x: pad, y, size: L.showName ? 13 : 18, maxWidth: maxW, dim: L.showName })
        y += 22
      }
      baseBottom = Math.max(y, L.showAvatar ? top + s : 0)
      let infoY = y + 8
      const row = (text: string, size: number, dim: boolean, accent?: boolean, custom?: boolean) => {
        items.push({ text, x: pad, y: infoY + 14, size, weight: custom ? ctWeight : undefined, maxWidth: innerMaxW, dim, accent, customText: custom })
        infoY += 20
        baseBottom = Math.max(baseBottom, infoY)
      }
      if (L.showCompany) row(comp.fullName || '', 14, false)
      if (L.showAddress) row(comp.address || '', 12, true)
      if (L.showPhone && emp.phone) row('手机 ' + emp.phone, 13, false)
      if (L.showLandline && emp.landline) row('座机 ' + emp.landline, 13, false)
      if (L.showEmail && emp.email) row(emp.email, 12, true)
      if (L.customText) row(L.customText, ctSize, false, true, true)
    } else if (L.template === 'stack') {
      // 清单：每行「标签 + 值」两列对齐。信息密度最高的一套——
      // 九项全开时只有它还能看清「哪个是公司、哪个是座机」。
      let y = top + 10
      if (L.showAvatar) {
        avatar = { x: cx - s / 2, y, size: s }
        y += s + 22
      }
      if (L.showName) {
        items.push({ text: emp.name || '', x: cx, y: y + 20, size: 19, weight: 'bold', align: 'center', maxWidth: innerMaxW })
        y += 26
      }
      if (L.showTitle) {
        items.push({
          text: emp.title || '', x: cx, y: y + 14,
          size: L.showName ? 12 : 16, align: 'center', maxWidth: innerMaxW, dim: L.showName,
        })
        y += 20
      }
      baseBottom = y
      const labelW = 40
      const valX = pad + labelW
      const row = (label: string, val: string, size: number, dim: boolean, custom?: boolean) => {
        // 标签用小字：它回答「这一行是什么」，不是内容本身
        items.push({ text: label, x: pad, y: y + 14, size: 11, maxWidth: labelW, dim: true })
        items.push({ text: val, x: valX, y: y + 14, size, weight: custom ? ctWeight : undefined, maxWidth: W - pad - valX, dim, customText: custom })
        y += 20
        baseBottom = Math.max(baseBottom, y)
      }
      if (L.showCompany && comp.fullName) row('公司', comp.fullName, 13, false)
      if (L.showAddress && comp.address) row('地址', comp.address, 12, true)
      if (L.showPhone && emp.phone) row('手机', emp.phone, 13, false)
      if (L.showLandline && emp.landline) row('座机', emp.landline, 13, false)
      if (L.showEmail && emp.email) row('邮箱', emp.email, 12, true)
      // 标签与输入框、大小页、位置页统一叫「标语」：员工填什么，印出来就标什么
      if (L.customText) row('标语', L.customText, ctSize, false, true)
    } else if (L.template === 'poster') {
      // 画报：内容整体下沉到画布中下部，上方整块留给背景图主体——
      // 风景 / 人物类背景的上半部分往往最好看，压满文字就白瞎了。
      // 起点同时受二维码上沿约束，否则内容一多就把码顶没。
      let y = Math.min(Math.round(H * 0.42), QR_BOTTOM - 210)
      if (L.showAvatar) {
        avatar = { x: cx - s / 2, y, size: s }
        y += s + 20
      }
      if (L.showName) {
        items.push({ text: emp.name || '', x: cx, y: y + 22, size: 22, weight: 'bold', align: 'center', maxWidth: innerMaxW })
        y += 26
        rule = { x: cx - 18, y, w: 36 }
        y += 14
      }
      if (L.showTitle) {
        items.push({
          text: emp.title || '', x: cx, y: y + 12,
          size: L.showName ? 12 : 17, align: 'center', maxWidth: innerMaxW, dim: L.showName,
        })
        y += 20
      }
      baseBottom = y
      const row = (text: string, size: number, dim: boolean, accent?: boolean, custom?: boolean) => {
        items.push({ text, x: cx, y: y + 14, size, weight: custom ? ctWeight : undefined, align: 'center', maxWidth: innerMaxW, dim, accent, customText: custom })
        y += 20
        baseBottom = Math.max(baseBottom, y)
      }
      if (L.showCompany) row(comp.fullName || '', 14, false)
      if (L.showAddress) row(comp.address || '', 12, true)
      if (L.showPhone && emp.phone) row('手机 ' + emp.phone, 13, false)
      if (L.showLandline && emp.landline) row('座机 ' + emp.landline, 13, false)
      if (L.showEmail && emp.email) row(emp.email, 12, true)
      if (L.customText) row(L.customText, ctSize, false, true, true)
    } else if (L.template === 'grid') {
      // 双栏：上半同经典（头像 + 姓名职位），下半把联系方式拆成两列
      // 「小标签 / 值」的格子——信息密度全模板最高：五项联系方式全开也只占两行。
      // 只收「开关打开且填了值」的项，避免出现只有标签没有值的空格子。
      const left = pad
      const colGap = 14
      const colW = (W - pad * 2 - colGap) / 2
      if (L.showAvatar) avatar = { x: left, y: top, size: s }
      const tx = L.showAvatar ? left + s + 14 : left
      const nameY = L.showAvatar ? top + 28 : top + 22
      if (L.showName) {
        items.push({ text: emp.name || '', x: tx, y: nameY, size: 20, weight: 'bold', maxWidth: W - tx - pad })
      }
      let headerY = nameY + 22
      if (L.showTitle) {
        items.push({
          text: emp.title || '', x: tx,
          y: L.showName ? headerY : nameY,
          size: L.showName ? 13 : 17, maxWidth: W - tx - pad, dim: L.showName,
        })
        headerY += 22
      }
      let headerBottom = L.showAvatar ? top + s : top
      if (L.showName || L.showTitle) headerBottom = Math.max(headerBottom, headerY)
      let infoY = headerBottom + 8
      if (L.showCompany && comp.fullName) {
        items.push({ text: comp.fullName, x: left, y: infoY + 14, size: 14, maxWidth: innerMaxW })
        infoY += 21
      }
      const cells: Array<{ label: string; value: string }> = []
      if (L.showPhone && emp.phone) cells.push({ label: '手机', value: emp.phone })
      if (L.showLandline && emp.landline) cells.push({ label: '座机', value: emp.landline })
      if (L.showEmail && emp.email) cells.push({ label: '邮箱', value: emp.email })
      if (L.showAddress && comp.address) cells.push({ label: '地址', value: comp.address })
      if (cells.length) {
        // 与公司行多留一口气：两列小字比单列更容易显挤
        infoY += 6
        for (let i = 0; i < cells.length; i += 2) {
          const rowTop = infoY
          for (let j = 0; j < 2; j++) {
            const cell = cells[i + j]
            if (!cell) continue
            const x = left + j * (colW + colGap)
            items.push({ text: cell.label, x, y: rowTop + 10, size: 10, maxWidth: colW, dim: true })
            items.push({ text: cell.value, x, y: rowTop + 25, size: 12, maxWidth: colW })
          }
          infoY = rowTop + 36
        }
      }
      if (L.customText) {
        items.push({ text: L.customText, x: left, y: infoY + 16, size: ctSize, weight: ctWeight, maxWidth: innerMaxW, accent: true, customText: true })
        infoY += 20
      }
      baseBottom = Math.max(infoY, headerBottom)
    } else if (L.template === 'banner') {
      // 横幅：顶部一条主色圆角刊头，头像与姓名职位以白字压在刊头上——
      // 品牌色最先撞进眼里，其余信息仍左对齐排在下方、与刊头同宽。
      const bx = pad
      const bw = W - pad * 2
      const hasName = !!(L.showName && emp.name)
      const hasTitle = !!(L.showTitle && emp.title)
      const bandH = L.showAvatar
        ? Math.max(s + 24, hasName && hasTitle ? 72 : 52)
        : hasName && hasTitle ? 70 : (hasName || hasTitle ? 48 : 24)
      const mid = top + bandH / 2
      if (L.showAvatar) avatar = { x: bx + 12, y: top + (bandH - s) / 2, size: s }
      const tx = L.showAvatar ? bx + 12 + s + 14 : bx + 14
      const textMaxW = bx + bw - 12 - tx
      if (hasName) {
        items.push({
          text: emp.name, x: tx, y: hasTitle ? mid + 1 : mid + 7, size: 19,
          weight: 'bold', maxWidth: textMaxW, invert: true,
        })
      }
      if (hasTitle) {
        items.push({
          text: emp.title, x: tx, y: hasName ? mid + 19 : mid + 7, size: hasName ? 12 : 15,
          maxWidth: textMaxW, invert: true, dim: hasName,
        })
      }
      band = { x: bx, y: top, w: bw, h: bandH }
      let y = top + bandH + 8
      if (L.showCompany && comp.fullName) {
        items.push({ text: comp.fullName, x: pad, y: y + 16, size: 14, maxWidth: innerMaxW })
        y += 21
      }
      if (L.showAddress && comp.address) {
        items.push({ text: comp.address, x: pad, y: y + 14, size: 12, maxWidth: innerMaxW, dim: true })
        y += 19
      }
      if (L.showPhone && emp.phone) {
        items.push({ text: '手机 ' + emp.phone, x: pad, y: y + 15, size: 13, maxWidth: innerMaxW })
        y += 20
      }
      if (L.showLandline && emp.landline) {
        items.push({ text: '座机 ' + emp.landline, x: pad, y: y + 15, size: 13, maxWidth: innerMaxW })
        y += 20
      }
      if (L.showEmail && emp.email) {
        items.push({ text: emp.email, x: pad, y: y + 14, size: 12, maxWidth: innerMaxW, dim: true })
        y += 19
      }
      if (L.customText) {
        items.push({ text: L.customText, x: pad, y: y + 17, size: ctSize, weight: ctWeight, maxWidth: innerMaxW, accent: true, customText: true })
        y += 22
      }
      baseBottom = Math.max(y, top + bandH)
    } else if (L.template === 'badge') {
      // 环徽：头像套一圈主色环、姓名放大居中，信息收拢成紧凑的一束——
      // 像一枚徽章。电话合并成一行、邮箱地址再降一档小字，整体比「居中」更短。
      let y = top
      if (L.showAvatar) {
        avatar = { x: cx - s / 2, y, size: s }
        y += s + 14 // 给外圈留出余量
      }
      if (L.showName) {
        items.push({ text: emp.name || '', x: cx, y: y + 22, size: 21, weight: 'bold', align: 'center', maxWidth: innerMaxW })
        y += 28
      }
      if (L.showTitle) {
        items.push({
          text: emp.title || '', x: cx, y: y + (L.showName ? 13 : 22),
          size: L.showName ? 12 : 17, align: 'center', maxWidth: innerMaxW, dim: L.showName,
        })
        y += L.showName ? 18 : 28
      }
      rule = { x: cx - 12, y: y + 3, w: 24 }
      y += 10
      if (L.showCompany && comp.fullName) {
        items.push({ text: comp.fullName, x: cx, y: y + 12, size: 13, align: 'center', maxWidth: innerMaxW })
        y += 18
      }
      const phones: string[] = []
      if (L.showPhone && emp.phone) phones.push('手机 ' + emp.phone)
      if (L.showLandline && emp.landline) phones.push('座机 ' + emp.landline)
      if (phones.length) {
        items.push({ text: phones.join(' · '), x: cx, y: y + 13, size: 12, align: 'center', maxWidth: innerMaxW })
        y += 18
      }
      if (L.showEmail && emp.email) {
        items.push({ text: emp.email, x: cx, y: y + 11, size: 11, align: 'center', maxWidth: innerMaxW, dim: true })
        y += 16
      }
      if (L.showAddress && comp.address) {
        items.push({ text: comp.address, x: cx, y: y + 11, size: 11, align: 'center', maxWidth: innerMaxW, dim: true })
        y += 16
      }
      if (L.customText) {
        items.push({ text: L.customText, x: cx, y: y + 15, size: ctSize, weight: ctWeight, align: 'center', maxWidth: innerMaxW, accent: true, customText: true })
        y += 18
      }
      baseBottom = Math.max(y, L.showAvatar ? top + s : top)
    } else if (L.template === 'overlay') {
      // 压卡：头像骑跨在圆角信息卡上沿（圆头像压住卡边），卡内信息居中排——
      // 现代「个人资料卡」的层叠感，比卡片模板更轻、比居中模板更有结构。
      const cp = 16
      const cardW = W - pad * 2
      const textMaxW = cardW - cp * 2
      if (L.showAvatar) avatar = { x: cx - s / 2, y: top, size: s }
      const cardTop = L.showAvatar ? top + Math.round(s * 0.5) : top
      let y = L.showAvatar ? top + s + 4 : cardTop + cp + 6
      if (L.showName) {
        items.push({ text: emp.name || '', x: cx, y: y + 18, size: 19, weight: 'bold', align: 'center', maxWidth: textMaxW })
        y += 24
      }
      if (L.showTitle) {
        items.push({
          text: emp.title || '', x: cx, y: y + (L.showName ? 13 : 16),
          size: L.showName ? 12 : 16, align: 'center', maxWidth: textMaxW, dim: L.showName,
        })
        y += L.showName ? 18 : 22
      }
      if (L.showCompany && comp.fullName) {
        items.push({ text: comp.fullName, x: cx, y: y + 14, size: 13, align: 'center', maxWidth: textMaxW })
        y += 19
      }
      if (L.showAddress && comp.address) {
        items.push({ text: comp.address, x: cx, y: y + 11, size: 11, align: 'center', maxWidth: textMaxW, dim: true })
        y += 16
      }
      if (L.showPhone && emp.phone) {
        items.push({ text: '手机 ' + emp.phone, x: cx, y: y + 14, size: 13, align: 'center', maxWidth: textMaxW })
        y += 18
      }
      if (L.showLandline && emp.landline) {
        items.push({ text: '座机 ' + emp.landline, x: cx, y: y + 14, size: 13, align: 'center', maxWidth: textMaxW })
        y += 18
      }
      if (L.showEmail && emp.email) {
        items.push({ text: emp.email, x: cx, y: y + 11, size: 11, align: 'center', maxWidth: textMaxW, dim: true })
        y += 16
      }
      if (L.customText) {
        items.push({ text: L.customText, x: cx, y: y + 15, size: ctSize, weight: ctWeight, align: 'center', maxWidth: textMaxW, accent: true, customText: true })
        y += 18
      }
      const cardBottom = y + 10
      card = { x: pad, y: cardTop, w: cardW, h: cardBottom - cardTop }
      baseBottom = cardBottom
    } else {
      // 经典：头像左上，右侧姓名职位，公司/地址/电话竖排在下方
      const left = pad
      if (L.showAvatar) avatar = { x: left, y: top, size: s }
      const tx = L.showAvatar ? left + s + 14 : left
      const nameY = L.showAvatar ? top + 28 : top + 22
      if (L.showName) {
        items.push({ text: emp.name || '', x: tx, y: nameY, size: 20, weight: 'bold', maxWidth: W - tx - 16 })
      }
      let y = nameY + 22
      if (L.showTitle) {
        items.push({
          text: emp.title || '', x: tx,
          y: L.showName ? y : nameY,
          size: L.showName ? 13 : 17, maxWidth: W - tx - 16, dim: L.showName,
        })
        y += 22
      }
      let infoY = L.showAvatar ? top + s + 30 : y + 6
      baseBottom = Math.max(y, L.showAvatar ? top + s : 0)
      if (L.showCompany) {
        items.push({ text: comp.fullName || '', x: left, y: infoY + 14, size: 14, maxWidth: innerMaxW })
        infoY += 22
        baseBottom = Math.max(baseBottom, infoY)
      }
      if (L.showAddress) {
        items.push({ text: comp.address || '', x: left, y: infoY + 12, size: 12, maxWidth: innerMaxW, dim: true })
        infoY += 20
        baseBottom = Math.max(baseBottom, infoY)
      }
      if (L.showPhone && emp.phone) {
        items.push({ text: '手机 ' + emp.phone, x: left, y: infoY + 14, size: 13, maxWidth: innerMaxW })
        infoY += 20
        baseBottom = Math.max(baseBottom, infoY)
      }
      // 座机与手机同字号（都是「打这个号码」），邮箱降一档并弱化：
      // 邮箱往往很长，13px 在 320 宽上很容易折行或顶到边
      if (L.showLandline && emp.landline) {
        items.push({ text: '座机 ' + emp.landline, x: left, y: infoY + 14, size: 13, maxWidth: innerMaxW })
        infoY += 20
        baseBottom = Math.max(baseBottom, infoY)
      }
      if (L.showEmail && emp.email) {
        items.push({ text: emp.email, x: left, y: infoY + 13, size: 12, maxWidth: innerMaxW, dim: true })
        infoY += 19
        baseBottom = Math.max(baseBottom, infoY)
      }
      if (L.customText) {
        items.push({ text: L.customText, x: left, y: infoY + 16, size: ctSize, weight: ctWeight, maxWidth: innerMaxW, accent: true, customText: true })
        infoY += 22
        baseBottom = Math.max(baseBottom, infoY)
      }
    }

    // 这里**不做**「内容超高就整体上移」：试过，是个陷阱——
    // 上移把 baseBottom 压到 `QR_BOTTOM - QR_MIN - QR_GAP`（358），
    // fitSize 就恒等于 56，于是 clamp(qrSize, 56, min(140, 56)) 对
    // 「小 / 中 / 大」一律返回 56，用户看到的就是「大小调整失效」。
    // 内容多时的正确取舍是：码按用户选的档位画，重叠处靠白底衬保证扫得出来
    // （见 render 里那块圆角白底）。用户要 140 就给 140，代价他自己看得见。

    // 1) 量内容包围盒（位移前）。用真实字形宽度，不用固定值——
    //    「能拖多远」取决于这段文字实际有多宽。
    const box = measureBox(items, avatar, card, measure, band, L.posterFont)
    const cX = shiftRange(box.left, box.right, W, EDGE_MARGIN)
    const cY = shiftRange(box.top, box.bottom, H, EDGE_MARGIN)

    // 2) 夹紧位移：内容整体留在画布内，四周留 EDGE_MARGIN。
    const effX = clampNum(L.offsetX || 0, cX[0], cX[1])
    const effY = clampNum(L.offsetY || 0, cY[0], cY[1])
    if (effX || effY) {
      for (const it of items) {
        it.x += effX
        it.y += effY
      }
      if (avatar) {
        avatar.x += effX
        avatar.y += effY
      }
      if (card) {
        card.x += effX
        card.y += effY
      }
      if (band) {
        band.x += effX
        band.y += effY
      }
    }
    // 环徽外圈跟着头像走：头像动了圈必须跟着动，且要在位移之后取位置
    const ring: Geo['ring'] = L.template === 'badge' && avatar
      ? { x: avatar.x, y: avatar.y, size: avatar.size }
      : null

    // 2.5) 自定义文字独立位移：叠在信息区整体平移之上，区间按这行文字自己的包围盒算。
    //      标语常常要落在背景留白处（不能跟着姓名一起动），所以单独一层偏移；
    //      夹紧用「当前这行文字」的真实范围，保证独立拖动也不会把字拖出画布。
    const ct = items.find((it) => it.customText)
    let ctBox: Geo['customText'] = null
    let ctOffX = 0
    let ctOffY = 0
    let ctX: [number, number] = [0, 0]
    let ctY: [number, number] = [0, 0]
    if (ct) {
      const base = itemRect(ct, measure, L.posterFont)
      ctX = shiftRange(base.left, base.right, W, EDGE_MARGIN)
      ctY = shiftRange(base.top, base.bottom, H, EDGE_MARGIN)
      ctOffX = clampNum(L.customTextOffsetX || 0, ctX[0], ctX[1])
      ctOffY = clampNum(L.customTextOffsetY || 0, ctY[0], ctY[1])
      if (ctOffX || ctOffY) {
        ct.x += ctOffX
        ct.y += ctOffY
      }
      ctBox = itemRect(ct, measure, L.posterFont)
    }

    // 3) 二维码：尺寸默认按内容高度自适应（内容越高留给码的地方越少），
    //    也可以由用户指定档位——但指定值同样受「不与内容重叠」约束：
    //    大码压住电话号码比小码难扫得多，用户只会觉得海报坏了。
    //    位置默认底部居中，再叠加用户自己的位移，同样夹紧在画布内。
    //    纵向上下界对称：都只留 EDGE_MARGIN（提示文字另算，见 hint.show）。
    // 关掉小程序码：整块不画、不加载、不占位，码的位移区间一并归零。
    // 这是用户明确关的（做纯形象海报），所以也不该再弹「码没生成」的黄条。
    if (!L.showQr) {
      return {
        items, avatar, card, rule, band, ring, light, font: L.posterFont, hint: null, customText: ctBox,
        qr: { x: cx, y: QR_BOTTOM, size: 0 },
        offsetX: effX, offsetY: effY,
        customTextOffsetX: ctOffX, customTextOffsetY: ctOffY,
        qrOffsetX: 0, qrOffsetY: 0,
        range: {
          contentXMin: cX[0], contentXMax: cX[1],
          contentYMin: cY[0], contentYMax: cY[1],
          customTextXMin: ctX[0], customTextXMax: ctX[1],
          customTextYMin: ctY[0], customTextYMax: ctY[1],
          qrXMin: 0, qrXMax: 0, qrYMin: 0, qrYMax: 0,
        },
      }
    }

    const fitSize = QR_BOTTOM - QR_GAP - baseBottom
    const autoSize = Math.max(QR_MIN, Math.min(QR_MAX, fitSize))
    // 指定档位**严格生效**，不再被 fitSize 二次夹紧。
    // 之前夹了 `min(QR_MAX_EXPLICIT, fitSize)`，内容一多 fitSize 就掉到 56，
    // 「小 / 中 / 大」全被压成 56——用户点哪个都一样，看起来就是「调整失效」。
    // 内容放不下时码会盖住最后一两行，用白底衬保证码本身清晰可扫；
    // 想两全的用户会自己关掉几个元素、或把码选小一档。
    const qrSize = L.qrSize ? clampNum(L.qrSize, QR_MIN, QR_MAX_EXPLICIT) : autoSize
    const baseQx = (W - qrSize) / 2
    const baseQy = QR_BOTTOM - qrSize
    const qrXMin = EDGE_MARGIN - baseQx
    const qrXMax = W - EDGE_MARGIN - baseQx - qrSize
    const qrYMin = EDGE_MARGIN - baseQy
    // 下界**不**扣提示文字那 32px：默认位置（码底 = QR_BOTTOM）正好用满它，
    // 扣掉之后 qrYMax 恒为 0——「下移」按不动、码永远贴不到底边，而上方却能
    // 一路顶到画布顶（只受 EDGE_MARGIN 约束）。左右不对称得毫无道理，
    // 用户看到的就是「往上能溢出、往下卡死」。现在允许贴到画布底边，
    // 提示文字放不下时干脆不画（见 hint.show）。
    const qrYMax = H - EDGE_MARGIN - baseQy - qrSize
    const qx = baseQx + clampNum(L.qrOffsetX || 0, qrXMin, qrXMax)
    const qy = baseQy + clampNum(L.qrOffsetY || 0, qrYMin, qrYMax)
    const qr = { x: qx, y: qy, size: qrSize }

    // 提示跟着码走：码被拖到画布上半部分时，提示不能还钉在底部。
    // 但码拖到贴近底边时提示就没地方了——宁可不画，也不能夹到 H-6 压在码上
    // （压住一半的「长按识别名片」比没有更糟）。
    const hintY = qy + qrSize + HINT_GAP
    const hint = { x: qx + qrSize / 2, y: hintY, show: hintY <= H - 6 }

    return {
      items, avatar, qr, card, rule, band, ring, light, font: L.posterFont, hint, customText: ctBox,
      offsetX: effX, offsetY: effY,
      customTextOffsetX: ctOffX, customTextOffsetY: ctOffY,
      qrOffsetX: qx - baseQx, qrOffsetY: qy - baseQy,
      range: {
        contentXMin: cX[0], contentXMax: cX[1],
        contentYMin: cY[0], contentYMax: cY[1],
        customTextXMin: ctX[0], customTextXMax: ctX[1],
        customTextYMin: ctY[0], customTextYMax: ctY[1],
        qrXMin, qrXMax, qrYMin, qrYMax,
      },
    }
  },

  // ---- 绘制 ----

  // draw = 画一遍 + 导出图片。改背景 / 改版式走这条（用户要看到成品图）。
  // 楷体 / 仿宋需要先按当前海报实际文字切出 WOFF 子集并 loadFontFace 到原生
  // Canvas，否则导出的还是宋体兜底：这里等子集就绪再画+导出（失败也会正常画）。
  draw(done?: () => void) {
    const that = this
    const fontKey = this.data.layout.posterFont
    const text = collectPosterText(this.data.card, this.data.layout, this.data.dailyLabel)
    if (POSTER_FONT_SUBSET_FAMILIES[fontKey] && !isPosterFontReady(fontKey, text)) {
      ensurePosterFont(fontKey, text).then(() => that.drawNow(done))
      return
    }
    this.drawNow(done)
  },
  drawNow(done?: () => void) {
    this.render(() => this.exportImage(done))
  },

  // ensureCanvas 取一次 canvas 节点并缓存。
  // 拖动时每帧都要重画，每帧都 createSelectorQuery 太浪费；且 canvas.width 赋值
  // 会重置变换矩阵，重复 scale 会让画面越缩越小——缓存后只初始化一次。
  ensureCanvas(cb: (canvas: any, ctx: any) => void) {
    const that = this
    if (this._canvas && this._ctx) {
      cb(this._canvas, this._ctx)
      return
    }
    wx.createSelectorQuery()
      .select('#poster')
      .fields({ node: true, size: true })
      .exec((res: any) => {
        if (!res || !res[0] || !res[0].node) {
          // 取不到 canvas 节点：静默 return 会让页面永远停在「生成中」。
          that.setData({ loading: false, error: true, errorText: '海报生成失败' })
          return
        }
        const canvas: any = res[0].node
        const ctx = canvas.getContext('2d')
        const dpr = (wx.getSystemInfoSync() as any).pixelRatio || 2
        // 预览可被放大到 1:1 以上（见 MAX_STAGE_SCALE），backing store 按实际显示
        // 倍数同步加采样，避免 CSS 拉伸发虚；绘制坐标仍是 320×460 逻辑单位。
        const stageW = Number(that.data.stageW) || CANVAS_W
        const boost = Math.max(1, stageW / CANVAS_W)
        canvas.width = Math.round(CANVAS_W * dpr * boost)
        canvas.height = Math.round(CANVAS_H * dpr * boost)
        ctx.scale(canvas.width / CANVAS_W, canvas.height / CANVAS_H)
        that._canvas = canvas
        that._ctx = ctx
        cb(canvas, ctx)
      })
  },

  // render 只把画面画到 canvas 上，**不导出**。
  // 拖动 / 输入标语时走这条：先立刻画一帧（不阻塞手感），同时在楷体 / 仿宋
  // 的字符集变化时后台切子集并 loadFontFace，加载成功后自动补一帧。
  render(done?: () => void) {
    const that = this
    const fontKey = this.data.layout.posterFont
    const text = collectPosterText(this.data.card, this.data.layout, this.data.dailyLabel)
    if (POSTER_FONT_SUBSET_FAMILIES[fontKey] && !isPosterFontReady(fontKey, text)) {
      ensurePosterFont(fontKey, text).then(() => {
        if (that.data.layout.posterFont === fontKey) that.renderNow()
      })
    }
    this.renderNow(done)
  },

  // renderNow 是纯绘制，不含字体子集等待。
  renderNow(done?: () => void) {
    const that = this
    const W = CANVAS_W
    const H = CANVAS_H
    this.ensureCanvas((canvas: any, ctx: any) => {
      const bg = that.currentBg()
      // 先铺白底：背景图加载失败（网络/域名未配）时至少还是一张白底海报
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, W, H)

      // 三张图**并行**预载：背景 → 头像 → 小程序码。
      //
      // 原来是一条 onload 套着下一条，等于三个连续的 RTT：手机上每个来回
      // 100~300ms，首屏白白多等 1~2 个来回（「打开海报页很慢」有一半出在这）。
      // 并行之后总等待 ≈ 最慢的那张。拖动时三张都在 _imgs 里，loadCached 同步
      // 回缓存，不会引入任何调度延迟（每帧的时序与改造前一致）。
      //
      // 码被关掉时（layout.showQr=false）不取码：几何算出来 size 为 0，
      // 取了也画不上，白跑一次请求。
      const sources = [
        (bg && bg.fileUrl) || '',
        empAvatar(that.data.card),
        that.data.layout.showQr ? that.data.qrUrl || '' : '',
      ]
      that.preload(canvas, sources, (imgs: any[]) => {
        const bgImg = imgs[0]
        const avatarImg = imgs[1]
        const qrImg = imgs[2]
        // 自定义背景是任意比例，按 cover 裁剪铺满（否则会拉伸变形）
        if (bgImg) drawCover(ctx, bgImg, W, H)
        // 量宽函数交给几何计算：夹紧要按真实字形宽度算，粗估会让「贴边」
        // 变成「差两个字出画」。measureText 只对当前 ctx.font 有效，
        // 所以每次量之前都要重设 font。
        // 真机 Canvas 2D 只认单个系统字族：先按平台 + measureText 探针定档，
        // 再把解析出的具体字族写进 geo.font，量宽与绘制全程同一个字族。
        const resolvedFont = resolvePosterCanvasFont(that.data.layout.posterFont, ctx)
        // 背景明暗：有选背景且不是浅色素材才算深底。浅色素材上画布文字走深字系；
        // 自定义图或无图（简洁白）按浅底处理，自定义图仍靠遮罩保可读。
        // 看素材元数据而不是 bgImg 是否加载成功：图挂了也不会把分组切错。
        const bgDark = !!bg && !bg.light
        const geo = that.computeGeometry(W, H, bgDark, (text: string, size: number, weight?: string, font?: string) => {
          ctx.font = posterFontDecl(size, weight, font, ctx)
          return that.textWidth(ctx, text)
        })
        geo.font = resolvedFont
        // 当前实际生效的配色档位（不匹配当前背景明暗时退回「自动」），供文字页配色选中态高亮：
        // 深色底只列浅字系、浅色底只列深字系（见 wxml），两者都用 colorTone 对选中。
        // bgDark 同步给 WXML 切分组（选完背景立刻切，不等图加载完）。
        const effColor = effectiveTextColor(that.data.layout.textColor, bgDark)
        const patch: any = {}
        if (effColor !== that.data.colorTone) patch.colorTone = effColor
        if (bgDark !== that.data.bgDark) patch.bgDark = bgDark
        if (Object.keys(patch).length) that.setData(patch)
        that._geo = geo
        that.reconcileOffsets(geo)
        that.syncQrRect(geo)
        that.syncCustomTextRect(geo)
        // 自定义背景是用户随手拍的图，底部可能是白墙 / 天空——白字压上去直接糊掉。
        // 内置素材的暗部是生成时烧好的，不需要再叠。
        if (bg && bg.custom && geo.light) {
          const first = geo.avatar ? geo.avatar.y : geo.items.length ? geo.items[0].y - 20 : H * 0.4
          drawScrim(ctx, W, H, Math.max(0, first - 40))
        }
        that.drawContent(ctx, W, H, geo)
        // 当日风格：在顶部标题区现写日期（纯背景没有烧字，150px 留白正好）。
        // 节日/节气日不写——那些素材顶部已有标题，再叠会糊成一团。
        if (that.data.dailyLabel) {
          drawDailyLabel(ctx, that.data.dailyLabel, W, that.data.layout.dailyDateStyle, that.data.layout.posterFont, ctx)
        }
        if (avatarImg && geo.avatar) drawAvatar(ctx, avatarImg, geo.avatar)

        // 码被关掉时 size 为 0：不画、不占位、不提示
        if (geo.qr.size) {
          if (qrImg) {
            // 白底衬**无条件**垫：深色底上不垫会糊成一片；码放大后还可能压住
            // 最后一两行文字，不垫就变成「字从码缝里透出来」，扫码成功率直接掉。
            // 圆角 + 5px 内缩，在浅底上也不突兀（白衬融进白底，肉眼看不出来）。
            ctx.fillStyle = '#ffffff'
            roundRect(ctx, geo.qr.x - 5, geo.qr.y - 5, geo.qr.size + 10, geo.qr.size + 10, 6)
            ctx.fill()
            ctx.drawImage(qrImg, geo.qr.x, geo.qr.y, geo.qr.size, geo.qr.size)
          } else {
            // 没有码：画一个占位框，而不是留一片空白。
            // 留白 + 「长按识别名片」的组合会让用户以为图是好的，
            // 直接发出去才发现对方扫不出东西。
            drawQrPlaceholder(ctx, geo)
            // URL 拿到了但图加载失败（域名未配 downloadFile 白名单 / 对象被删）：
            // 和「接口没给码」一样要暴露出来，否则用户只会看到一张缺码的海报。
            if (that.data.qrUrl && !that.data.qrError && !that._drag) {
              that.setData({ qrError: true, qrMsg: '小程序码图片加载失败，请检查下载域名配置' })
            }
          }
          // 提示只在真的有码、且画得下时画：码都没有还提示「长按识别」是骗人
          if (qrImg && geo.hint && geo.hint.show) {
            ctx.textAlign = 'center'
            ctx.fillStyle = posterTextToneOf(effectiveTextColor(that.data.layout.textColor, geo.light), geo.light).dim
            ctx.font = posterFontDecl(12, undefined, that.data.layout.posterFont, ctx)
            ctx.fillText('长按识别名片', geo.hint.x, geo.hint.y)
            ctx.textAlign = 'left'
          }
        }
        if (done) done()
      })
    })
  },

  // reconcileOffsets 把几何夹紧后的位移写回 data / 存储。
  // 不做这一步，「下移」连点 30 次会让数字涨到 +300，而海报早就贴到画布底不动了——
  // 用户看到的是一串骗人的数字，而且往回拖时前半段完全没反应（死区）。
  // 拖动中直接改 this.data（视图层不需要中间值），松手由 onDragEnd 统一落库。
  reconcileOffsets(geo: Geo) {
    const L = this.data.layout
    if (
      L.offsetX === geo.offsetX && L.offsetY === geo.offsetY &&
      L.customTextOffsetX === geo.customTextOffsetX && L.customTextOffsetY === geo.customTextOffsetY &&
      L.qrOffsetX === geo.qrOffsetX && L.qrOffsetY === geo.qrOffsetY
    ) {
      return
    }
    const layout = {
      ...L,
      offsetX: geo.offsetX, offsetY: geo.offsetY,
      customTextOffsetX: geo.customTextOffsetX, customTextOffsetY: geo.customTextOffsetY,
      qrOffsetX: geo.qrOffsetX, qrOffsetY: geo.qrOffsetY,
    }
    this.data.layout = layout
    if (this._drag) return // 拖动中：不 setData，避免每帧走一次视图层通信
    this.setData({ layout })
    this.saveLayout(layout)
  },

  // syncQrRect 把二维码热区挪到画布上码的位置。
  // 拖动过程中不更新：手指已经被那个热区捕获，位置对不上也不影响后续 move 事件；
  // 每帧 setData 反而会拖慢画面。
  syncQrRect(geo: Geo) {
    if (this._drag) return
    const cur = this.data.qrRect
    const next = scaleQrRect(geo, this.data.stageLayoutScale || 1)
    if (cur && cur.left === next.left && cur.top === next.top && cur.size === next.size) return
    this.setData({ qrRect: next })
  },

  // 自定义文字热区同理：只按 stageLayoutScale 换算，不重复乘舞台视觉缩放 stageK。
  syncCustomTextRect(geo: Geo) {
    if (this._drag) return
    const cur = this.data.customTextRect
    const next = scaleCustomTextRect(geo, this.data.stageLayoutScale || 1)
    if (
      cur && cur.left === next.left && cur.top === next.top &&
      cur.width === next.width && cur.height === next.height
    ) {
      return
    }
    this.setData({ customTextRect: next })
  },

  // lastGeo 最近一次渲染的几何（拖动夹紧要用它的可拖区间）。
  // 还没画过时给一个兜底区间：宁可第一次拖动被夹得保守些，也不要让拖动抛异常。
  lastGeo(): Geo | null {
    return this._geo || null
  },

  // exportImage 把当前画布导成临时文件，供保存 / 分享使用。
  exportImage(done?: () => void) {
    const that = this
    const canvas = this._canvas
    if (!canvas) {
      this.setData({ loading: false, error: true, errorText: '海报导出失败' })
      if (done) done()
      return
    }
    wx.canvasToTempFilePath({
      canvas,
      success: (r: any) => {
        that.setData({ tempFilePath: r.tempFilePath, loading: false })
        if (done) done()
      },
      fail: () => {
        // 导出失败（画布为空 / 系统限制）：拿不到图片，后面保存与分享
        // 都无从下手，必须落到失败态让用户重试，不能只吞掉回调。
        that.setData({ loading: false, error: true, errorText: '海报导出失败' })
        if (done) done()
      },
    })
  },
  drawContent(ctx: any, W: number, _H: number, geo: Geo) {
    // 主色跟随两轴主题（4 风格 × 10 品牌色），默认色系下与原先手工选的蓝色一致。
    const pal = currentPosterPalette()
    // 横幅刊头：整块主色打底，白字压在上面。先画底、后画字，与卡片同一套顺序。
    if (geo.band) {
      ctx.fillStyle = pal.primary
      roundRect(ctx, geo.band.x, geo.band.y, geo.band.w, geo.band.h, 10)
      ctx.fill()
    }
    // 卡片底先画：它要压在背景之上、文字之下
    if (geo.card) {
      ctx.fillStyle = geo.light ? 'rgba(0,0,0,0.42)' : 'rgba(255,255,255,0.86)'
      roundRect(ctx, geo.card.x, geo.card.y, geo.card.w, geo.card.h, 10)
      ctx.fill()
    }

    // 主色分隔线（大字 / 画报 / 环徽模板）：画在文字之前，免得盖住下一行文字的笔画。
    // 不用 stroke 而用 fillRect：2px 的实心块在任何 dpr 下都不会糊。
    if (geo.rule) {
      ctx.fillStyle = geo.light ? 'rgba(255,255,255,0.78)' : pal.primary
      ctx.fillRect(geo.rule.x, geo.rule.y, geo.rule.w, 2)
    }

    // 环徽外圈：头像稍后才画，这里先描一圈；半径比头像大 4px，
    // 头像盖上来正好留出 3px 间隙，读起来是「镶了一圈细边」而不是描边糊在脸上。
    if (geo.ring) {
      ctx.save()
      ctx.beginPath()
      ctx.arc(geo.ring.x + geo.ring.size / 2, geo.ring.y + geo.ring.size / 2, geo.ring.size / 2 + 4, 0, Math.PI * 2)
      ctx.lineWidth = 2
      ctx.strokeStyle = geo.light ? 'rgba(255,255,255,0.85)' : pal.primary
      ctx.stroke()
      ctx.restore()
    }

    // 浅色字加投影兜底：素材下半部虽已压深，个别浅色海报（春分/小满）亮度
    // 仍偏高，没有投影会出现「白字糊在浅底上」。
    // 横幅刊头里的白字压在实色块上，不需要投影，也不跟 geo.light 变色——
    // 所以投影按每行单独开关，而不是整幅画布开一次。
    // 主文字 / 次要文字按色系档取色：暖白作用于浅字系，墨蓝 / 墨绿作用于深字系；
    // 与背景不匹配的档位按「自动」兜底（drawContent 同样走 effectiveTextColor）。
    const tone = posterTextToneOf(effectiveTextColor(this.data.layout.textColor, geo.light), geo.light)
    for (const it of geo.items) {
      if (!it.text) continue
      if (!it.invert && geo.light) {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.55)'
        ctx.shadowBlur = 6
        ctx.shadowOffsetY = 1
      } else {
        ctx.shadowColor = 'rgba(0, 0, 0, 0)'
        ctx.shadowBlur = 0
        ctx.shadowOffsetY = 0
      }
      ctx.fillStyle = it.invert
        ? it.dim
          ? 'rgba(255,255,255,0.86)'
          : '#ffffff'
        : it.accent
          ? (geo.light ? pal.accentOnDark : pal.primary)
          : it.dim
            ? tone.dim
            : tone.main
      ctx.font = posterFontDecl(it.size, it.weight, geo.font, ctx)
      ctx.textAlign = it.align || 'left'
      ctx.fillText(this.clip(ctx, it.text, it.maxWidth), it.x, it.y)
    }
    ctx.textAlign = 'left'

    ctx.shadowColor = 'rgba(0, 0, 0, 0)'
    ctx.shadowBlur = 0
    ctx.shadowOffsetY = 0
  },
  // 文字超宽时用省略号收尾：公司全称 / 地址在 320px 宽的画布上很容易溢出，
  // 溢出后会盖到二维码上，比截断难看得多。
  clip(ctx: any, text: string, maxWidth: number): string {
    if (!text) return ''
    if (this.textWidth(ctx, text) <= maxWidth) return text
    let s = text
    while (s.length > 1 && this.textWidth(ctx, s + '…') > maxWidth) {
      s = s.slice(0, -1)
    }
    return s + '…'
  },
  textWidth(ctx: any, text: string): number {
    try {
      const m = ctx.measureText(text)
      return (m && m.width) || 0
    } catch (e) {
      // 老基础库 / 测试桩没有 measureText：按字号粗估，够用即可
      return text.length * 12
    }
  },
  // preload 并行预载多张图，**全部落定**（成功或失败）后回调一次。
  //
  // 为什么不用 Promise.all：canvas.createImage() 是回调式的，包成 Promise 只是
  // 把同样的等待换个写法，还要多一层 polyfill 心智。这里只需要一个计数。
  // 空 src（没有背景 / 关掉了码）算「立刻落定」，不发起任何请求。
  //
  // 回调只触发一次：真机上偶尔出现 onload 与 onerror 都触发的情况，
  // 不设闸门就会把画布画两遍、导出两张图。
  preload(canvas: any, sources: string[], cb: (imgs: any[]) => void) {
    const imgs: any[] = new Array(sources.length)
    let pending = sources.length
    let fired = false
    if (!pending) {
      cb(imgs)
      return
    }
    sources.forEach((src, i) => {
      this.loadCached(canvas, src, (img: any) => {
        if (fired) return
        imgs[i] = img
        pending--
        if (pending === 0) {
          fired = true
          cb(imgs)
        }
      })
    })
  },
  // loadCached 带缓存的图片加载：同一 src 只真正加载一次，之后直接回缓存。
  // 拖动时每帧都要重画背景 + 头像 + 二维码，不走缓存的话每帧都在等网络/解码，
  // 画面会一顿一顿的。
  //
  // 失败也缓存，但只锁 3 秒：拖动时每帧都重画，不缓存失败就会每帧发一次网络请求
  // （断网 / 域名未配时尤其明显）；永久缓存又会让一次网络抖动把这张图在本页
  // 彻底判死。3 秒后允许重试，兼顾两头。
  loadCached(canvas: any, src: string, cb: (img: any) => void) {
    if (!src || !canvas || typeof canvas.createImage !== 'function') {
      cb(null)
      return
    }
    const cache = this._imgs || (this._imgs = {})
    if (cache[src]) {
      cb(cache[src])
      return
    }
    const fails = this._imgFails || (this._imgFails = {})
    const failedAt = fails[src]
    if (failedAt && Date.now() - failedAt < IMG_FAIL_TTL) {
      cb(null)
      return
    }
    const img = canvas.createImage()
    img.onload = () => {
      delete fails[src]
      cache[src] = img
      cb(img)
    }
    img.onerror = () => {
      fails[src] = Date.now()
      cb(null)
    }
    img.src = src
  },
  // 「发送给好友」：海报裂变闭环的主路径（生成 → 分享 → 好友看海报 →
  // 扫海报上的码进来记为 poster 来源）。此前这一页只有「保存到相册」，
  // 海报能不能发出去全靠用户自己想起来去相册里找——闭环断在最关键的一步。
  share() {
    if (!this.data.tempFilePath) {
      wx.showToast({ title: '海报生成中…', icon: 'none' })
      return
    }
    // showShareImageMenu 基础库 2.14.3 起才支持（官方文档），老版本直接调用
    // 会抛 unknown api；先探测，低版本退回「先存相册再手动发」，
    // 不至于点了按钮毫无反应（用户会以为是 bug）。
    if (typeof wx.canIUse !== 'function' || !wx.canIUse('showShareImageMenu')) {
      wx.showModal({
        title: '提示',
        content: '当前微信版本不支持直接分享图片，请先保存到相册，再从相册发给好友',
        showCancel: false,
      })
      return
    }
    const that = this
    wx.showShareImageMenu({
      path: this.data.tempFilePath,
      success: () => {
        // 口径与首页转发（onShareAppMessage）一致：微信只回「接口调用成功」
        // （文档原文如此），弹窗打开即 success，不告知用户是否真的发出去——
        // 故按「发起分享」计数，与首页转发同一把尺子，不追求确认送达。
        track('share', that.data.staffId)
      },
      fail: () => {},
    })
  },
  async save() {
    if (!this.data.tempFilePath) {
      wx.showToast({ title: '海报生成中…', icon: 'none' })
      return
    }
    // saveImageToPhotosAlbum 属微信隐私接口（相册写入），调用前须取得隐私政策同意。
    // 未同意则不写入相册——用户不同意就不能替他往设备里存东西。
    if (!(await ensurePrivacy(this))) {
      wx.showToast({ title: '需同意隐私政策才能使用', icon: 'none' })
      return
    }
    // 海报保存成功才计一次（poster_save）：用户愿意把海报存进相册，
    // 说明有线下发送的意图——比「打开过海报页」强得多的意向信号。
    // 保存失败（权限拒绝 / 写入失败）不计，那只是没做成，不是没意愿。
    saveImageToAlbum(this.data.tempFilePath, () => track('poster_save', this.data.staffId))
  },
  // 右上角「转发」：转发出去的是海报页本身——好友打开即看到同一张海报，
  // 可继续保存或直接转发，是裂变链路的下一段（此前这一页没有转发出口，
  // 从海报页点右上角转发拿不到任何分享配置）。
  onShareAppMessage() {
    const card: any = this.data.card || {}
    const emp = card.employee
    const comp = card.company
    const name = (emp && emp.name) || ''
    // 与分享图片同口径：发起转发即计一次 share（targetId=0，名片级转发）
    track('share', this.data.staffId)
    // 0116：与名片首页共用转发标题模板（默认「姓名 · 职位 | 企业简称」，企业可在后台配置）；
    // 卡片还没加载 / 字段全空时回落到企业简称/全称，再兜底「电子名片」。
    const rendered = renderShareTitle(card.shareTitleTemplate, {
      name,
      title: (emp && emp.title) || '',
      company: shareCompanyName(comp),
    })
    return {
      title: rendered || (comp && (comp.shortName || comp.fullName)) || '电子名片',
      path: '/pages/poster/poster?staffId=' + this.data.staffId,
    }
  },
})

// ---- 纯函数（不依赖页面实例，便于单测）----

// clampNum 数值夹紧。顺带挡掉 NaN / Infinity：存储里被手工写成 "abc" 时
// parseInt 得到 NaN，不兜住会一路算出 NaN 坐标，画布直接一片空白。
export function clampNum(v: number, lo: number, hi: number): number {
  if (!isFinite(v)) return lo
  return v < lo ? lo : v > hi ? hi : v
}

// shiftRange 由「内容未位移时占据的 [lo, hi] 区间」反推可拖区间。
// 想让左边缘停在 margin 处 → 位移最小是 margin - lo；
// 想让右边缘停在 canvas - margin 处 → 位移最大是 canvas - margin - hi。
// 区间反了（内容比画布还宽）时返回 [0, 0]：宁可钉死不动，
// 也不要把内容推到一个更糟的位置上。
export function shiftRange(lo: number, hi: number, canvas: number, margin: number): [number, number] {
  const min = margin - lo
  const max = canvas - margin - hi
  return min > max ? [0, 0] : [min, max]
}

// itemRect 量一行文字的包围盒。
// 左/右按文字实际宽度（超长文字会被 clip 截断，所以按 maxWidth 封顶）；
// 上/下按字号估字形上下沿——中文常用字大约在基线上方 0.82em、下方 0.2em，
// 夹紧够用了，不值得为每个字去查 ascent/descent。
// 内容包围盒与自定义文字热区共用这一套量尺，热区才不会和真字错位。
function itemRect(
  it: TextItem,
  measure?: (text: string, size: number, weight?: string, font?: string) => number,
  font?: string
) {
  // 没传 measure（单测 / 还没拿到 ctx）：按 1em/字粗估，宁可估宽一点
  const w = Math.min(
    measure ? measure(it.text, it.size, it.weight, font) : it.text.length * it.size,
    it.maxWidth
  )
  const left = it.align === 'center' ? it.x - w / 2 : it.align === 'right' ? it.x - w : it.x
  return { left, right: left + w, top: it.y - it.size * 0.82, bottom: it.y + it.size * 0.2 }
}

// measureBox 量内容包围盒（位移前）。
function measureBox(
  items: TextItem[],
  avatar: { x: number; y: number; size: number } | null,
  card: { x: number; y: number; w: number; h: number } | null,
  measure?: (text: string, size: number, weight?: string, font?: string) => number,
  band?: { x: number; y: number; w: number; h: number } | null,
  font?: string
) {
  let left = Infinity
  let right = -Infinity
  let top = Infinity
  let bottom = -Infinity
  const grow = (l: number, r: number, t: number, b: number) => {
    if (l < left) left = l
    if (r > right) right = r
    if (t < top) top = t
    if (b > bottom) bottom = b
  }
  for (const it of items) {
    if (!it.text) continue
    const r = itemRect(it, measure, font)
    grow(r.left, r.right, r.top, r.bottom)
  }
  if (avatar) grow(avatar.x, avatar.x + avatar.size, avatar.y, avatar.y + avatar.size)
  if (card) grow(card.x, card.x + card.w, card.y, card.y + card.h)
  // 横幅刊头也算内容：整块被拖出画布会露出半截色块，夹紧时一并算上
  if (band) grow(band.x, band.x + band.w, band.y, band.y + band.h)
  if (left === Infinity) return { left: 0, right: 0, top: 0, bottom: 0 }
  return { left, right, top, bottom }
}

// touchesCompanyLayout 这次版式改动是否碰到「企业模板管控」的维度（0097）。
// 版式 / 文字配色 / 元素显隐 / 头像与小程序码尺寸归企业模板；个人标语、字体、
// 位移与当日日期样式恒归员工自己，改它们不算退出跟随企业。
export function touchesCompanyLayout(patch: any): boolean {
  if (!patch || typeof patch !== 'object') return false
  const keys = [
    'template', 'textColor', 'showAvatar', 'showName', 'showTitle', 'showCompany',
    'showAddress', 'showPhone', 'showLandline', 'showEmail', 'showQr', 'avatarSize', 'qrSize',
  ]
  return keys.some((k) => Object.prototype.hasOwnProperty.call(patch, k))
}

// normalizeLayout 客户端侧的版式归一，与后端 handler/poster.go 的
// posterLayoutPatch.resolve 保持同一套规则。
// 为什么要两边都做：后端挡住脏数据入库，客户端挡住脏数据进画布——
// 少一边就会出现「接口正常但海报画错」这种最难查的问题。
export function normalizeLayout(input: any): Layout {
  const out: Layout = { ...DEFAULT_LAYOUT }
  if (!input || typeof input !== 'object') return out
  const tpl = TEMPLATES.map((t) => t.key)
  if (tpl.indexOf(input.template) >= 0) out.template = input.template
  if (POSTER_TEXT_COLORS.indexOf(input.textColor) >= 0) {
    out.textColor = input.textColor
  }
  for (const k of [
    'showAvatar', 'showName', 'showTitle', 'showCompany',
    'showAddress', 'showPhone', 'showLandline', 'showEmail', 'showQr',
  ] as const) {
    if (typeof input[k] === 'boolean') out[k] = input[k]
  }
  if (typeof input.customText === 'string') out.customText = normalizeCustomText(input.customText)
  const cts = parseInt(input.customTextSize, 10)
  if (!isNaN(cts)) out.customTextSize = nearestCustomTextSize(cts)
  if (CUSTOM_TEXT_WEIGHT_KEYS.indexOf(input.customTextWeight) >= 0) {
    out.customTextWeight = input.customTextWeight
  }
  const oy = parseInt(input.offsetY, 10)
  if (!isNaN(oy)) out.offsetY = clampNum(oy, -OFFSET_LIMIT, OFFSET_LIMIT)
  const ox = parseInt(input.offsetX, 10)
  if (!isNaN(ox)) out.offsetX = clampNum(ox, -OFFSET_LIMIT, OFFSET_LIMIT)
  const ctY = parseInt(input.customTextOffsetY, 10)
  if (!isNaN(ctY)) out.customTextOffsetY = clampNum(ctY, -OFFSET_LIMIT, OFFSET_LIMIT)
  const ctX = parseInt(input.customTextOffsetX, 10)
  if (!isNaN(ctX)) out.customTextOffsetX = clampNum(ctX, -OFFSET_LIMIT, OFFSET_LIMIT)
  const qy = parseInt(input.qrOffsetY, 10)
  if (!isNaN(qy)) out.qrOffsetY = clampNum(qy, -OFFSET_LIMIT, OFFSET_LIMIT)
  const qx = parseInt(input.qrOffsetX, 10)
  if (!isNaN(qx)) out.qrOffsetX = clampNum(qx, -OFFSET_LIMIT, OFFSET_LIMIT)
  const as = parseInt(input.avatarSize, 10)
  if (!isNaN(as)) out.avatarSize = nearestAvatarSize(as)
  // 二维码尺寸按档位吸附（与头像同一思路）：手工改库 / 老客户端传来的
  // 77 这类值没有对应档位可高亮，吸附到最近的档位，界面才不会「选中态消失」
  const qs = parseInt(input.qrSize, 10)
  if (!isNaN(qs)) out.qrSize = nearestQrSize(qs)
  // 日期预设同样走白名单：脏值落默认，不能把没有绘制规则的 key 带进画布
  if (DAILY_DATE_KEYS.indexOf(input.dailyDateStyle) >= 0) {
    out.dailyDateStyle = input.dailyDateStyle
  }
  // 企业级统一字体同样走白名单：脏值落默认，不把未知字族带进 canvas
  if (POSTER_FONT_KEYS.indexOf(input.posterFont) >= 0) {
    out.posterFont = input.posterFont
  }
  return out
}

// normalizeCustomText 自定义文字归一：去首尾空白、把换行/制表/连续空格压成
// 单个空格、剔除控制字符，最后按字符数截断。
// 为什么必须压平换行：canvas 的 fillText 不认 \n（会画成一个方块或直接吞掉），
// 而输入框里用户很自然会敲回车——不处理就会得到一条莫名其妙缺字的标语。
export function normalizeCustomText(v: string): string {
  if (!v) return ''
  const flat = v
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  // 按码点截断，别把 emoji 劈成两半
  return Array.from(flat).slice(0, CUSTOM_TEXT_MAX).join('')
}

// 当天该自动选的那张海报：**节日优先于节气**，但每一级都要「素材真在清单里」。
//
// 为什么要逐级回落而不是「节日命中就直接用节日」：素材库是会变的（老后端没有
// 新加的节日图、运营下架了某张）。2026-03-20 既是龙抬头又是春分，若后端清单里
// 只有 poster-chunfen，正确的表现是选春分那张，而不是因为缺一张龙抬头就一路
// 退到商务默认款——节气图的意义被一张缺失的素材连带抹掉，说不过去。
//
// 返回 null = 今天既没有可用的节日图也没有节气图（含表外年份），
// 由调用方走默认商务款。
function pickToday(
  festival: Festival | null,
  term: SolarTerm | null,
  posters: any[]
): { id: string; name: string; kind: 'festival' | 'term' } | null {
  if (festival && posters.some((p) => p.id === festival.posterId)) {
    return { id: festival.posterId, name: festival.name, kind: 'festival' }
  }
  if (term && posters.some((p) => p.id === term.posterId)) {
    return { id: term.posterId, name: term.name, kind: 'term' }
  }
  return null
}

// myStaffId 本机已知的「登录员工编号」（0 = 不知道）。
// 从 globalData 读而不是每次打接口——「我的」页登录成功后就写好了，
// 而海报页的主入口正是「我的 → 生成海报」。取值失败（小程序环境外、单测未桩）
// 一律返回 0，由调用方降级处理。
function myStaffId(): number {
  try {
    const app: any = typeof getApp === 'function' ? (getApp as any)() : null
    return app && app.globalData ? Number(app.globalData.myStaffId) || 0 : 0
  } catch {
    return 0
  }
}

// visitorTipOf 只读态的一行说明（纯函数，单测可断言）。
// 有名有姓时点出「这是谁的名片」——访客是从别人那儿转来的，先确认人再看内容；
// 取不到名字就只说能做什么，绝不蹦出「未知员工」这种内部味的话。
function visitorTipOf(card: any): string {
  const name = card && card.employee ? String(card.employee.name || '') : ''
  return name ? `${name}的名片海报 · 保存或转发帮 TA 传播` : '保存或转发这张名片海报'
}

// resolveBgId 选中项兜底。三种情况要分开：
//   null      从没选过 → 默认商务款（节气会过时，立春的图十月发很怪）
//   ''        明确选了「原样」→ 白底，不能又被默认款顶掉
//   具体 id   上次选的可能已被删除 / 素材库升级后下架 → 回落默认款
// 拿着一个画不出来的 id 会让画布去加载空图，用户看到的是「背景突然没了」。
// resolveBgId 定「进来时选中哪张」。
//   saved   = null/undefined 从没选过；'' 明确选了白底；其余是选过的 id
//   preferId = 当天该用的素材 id（节日优先，其次节气；都不是传 undefined）
// 从没选过时优先 preferId（节日/节气图），否则商务默认款，再否则白底。
//
// 注意「saved 正好等于 DEFAULT_BG」由调用方折算成 null 再进来（见 buildState）：
// 默认款是兜底值而不是用户的审美表态，把它当「没选过」才能让节气自动选
// 在每个节气日都生效，而不是只在用户一生中第一次进页面时生效一次。
export function resolveBgId(
  saved: string | null,
  posters: any[],
  customs: any[],
  preferId?: string
): string {
  if (saved === null || saved === undefined) {
    if (preferId && posters.some((p) => p.id === preferId)) return preferId
    return posters.some((p) => p.id === DEFAULT_BG) ? DEFAULT_BG : BG_NONE
  }
  if (!saved) return BG_NONE
  if (customs.some((p) => p.id === saved)) return saved
  if (posters.some((p) => p.id === saved)) return saved
  if (posters.some((p) => p.id === DEFAULT_BG)) return DEFAULT_BG
  return BG_NONE
}

// nearestAvatarSize 取最接近的合法档位（与后端同一规则：等距取较小档）
export function nearestAvatarSize(v: number): number {
  let best = AVATAR_SIZES[1]
  let bestDiff = -1
  for (const s of AVATAR_SIZES) {
    const d = Math.abs(v - s)
    if (bestDiff < 0 || d < bestDiff) {
      best = s
      bestDiff = d
    }
  }
  return best
}

// nearestQrSize 二维码尺寸吸附到最近档位。
// 0（自动）不参与「最近」比较：30 应该吸到 76 而不是「自动」——
// 用户给了一个具体数值，说明他要的是固定大小，不是自适应。
export function nearestQrSize(v: number): number {
  if (!v || v <= 0) return 0
  let best = QR_SIZES[1]
  let bestDiff = -1
  for (const s of QR_SIZES) {
    if (!s) continue
    const d = Math.abs(v - s)
    if (bestDiff < 0 || d < bestDiff) {
      best = s
      bestDiff = d
    }
  }
  return best
}

// 标语字号吸附到最近档位（等距取小，与头像/码同一规则）。
export function nearestCustomTextSize(v: number): number {
  let best = CUSTOM_TEXT_SIZES[1]
  let bestDiff = -1
  for (const s of CUSTOM_TEXT_SIZES) {
    const d = Math.abs(v - s)
    if (bestDiff < 0 || d < bestDiff) {
      best = s
      bestDiff = d
    }
  }
  return best
}

// coverRect 按 cover 等比缩放 + 居中裁剪算出实际绘制矩形，与小程序 image 的
// mode="aspectFill" 同口径：短边贴合目标框、长边两端在圆形 / 画布裁切外。
// 原图宽高缺失（异常图 / 单测桩）时退回整框，避免算出 NaN。
function coverRect(iw: number, ih: number, x: number, y: number, w: number, h: number) {
  if (!iw || !ih) return { x, y, w, h }
  const scale = Math.max(w / iw, h / ih)
  const dw = iw * scale
  const dh = ih * scale
  return { x: x + (w - dw) / 2, y: y + (h - dh) / 2, w: dw, h: dh }
}

// 头像画成圆形：方图压在渐变上边角生硬，圆形更像名片。
// 用 clip 而非需要圆角图片的方案，避免额外依赖。
// 绘制矩形必须走 cover 等比裁剪：直接 drawImage(img, x, y, size, size)
// 会把非 1:1 的证件照强行拉成正方形（竖图压扁 / 横图拉长），与首页
// employee-card 的 mode="aspectFill" 观感差一大截。
function drawAvatar(ctx: any, img: any, geo: { x: number; y: number; size: number }) {
  ctx.save()
  ctx.beginPath()
  ctx.arc(geo.x + geo.size / 2, geo.y + geo.size / 2, geo.size / 2, 0, Math.PI * 2)
  ctx.closePath()
  ctx.clip()
  const r = coverRect(img.width || 0, img.height || 0, geo.x, geo.y, geo.size, geo.size)
  ctx.drawImage(img, r.x, r.y, r.w, r.h)
  ctx.restore()
}

// drawCover 按 cover 裁剪铺满：自定义背景是用户随手拍的图，比例五花八门，
// 直接拉伸会把人脸压扁；与 drawAvatar 共用同一套 cover 几何。
function drawCover(ctx: any, img: any, W: number, H: number) {
  const r = coverRect(img.width || W, img.height || H, 0, 0, W, H)
  ctx.drawImage(img, r.x, r.y, r.w, r.h)
}

// drawScrim 从 fromY 到画布底铺一层「透明 → 黑」的渐变。
// 老基础库没有 createLinearGradient 时退成一层半透明黑：效果差一点，
// 但至少文字还能读——总比白字糊在白墙上强。
function drawScrim(ctx: any, W: number, H: number, fromY: number) {
  const h = H - fromY
  if (h <= 0) return
  if (typeof ctx.createLinearGradient === 'function') {
    const g = ctx.createLinearGradient(0, fromY, 0, H)
    g.addColorStop(0, 'rgba(0,0,0,0)')
    g.addColorStop(1, 'rgba(0,0,0,0.62)')
    ctx.fillStyle = g
  } else {
    ctx.fillStyle = 'rgba(0,0,0,0.45)'
  }
  ctx.fillRect(0, fromY, W, h)
}

// 当日风格的日期：写在顶部烧字区（纯背景留白 150px）。
//
// 旧实现是「15px 居中 + 白字黑投影」：字号和姓名(20px)太接近、占据顶部第一
// 视觉焦点，浅底上投影还会发脏。现在只开放四档预设，且统一加半透明胶囊底衬，
// 深浅底都能读，不必靠投影。坐标/颜色/字体都不给用户自由调——那是把产品
// 该做对的默认值甩给用户，也最容易把日期压到姓名上。
// 四档 = 左上小字（简洁）/ 顶部居中 / 左上大字（醒目）/ 右上小字（右上）：
// 前两档改位置、醒目改字号，补上右上后左右对称，方便避让素材右上角的装饰。
export function dailyDateSpec(style: string, W: number) {
  const s: DailyDateStyle = DAILY_DATE_KEYS.indexOf(style as DailyDateStyle) >= 0
    ? (style as DailyDateStyle)
    : 'quiet'
  if (s === 'center') return { size: 12, x: W / 2, y: 44, align: 'center' as const }
  if (s === 'bold') return { size: 14, x: 20, y: 46, align: 'left' as const }
  if (s === 'right') return { size: 12, x: W - 20, y: 44, align: 'right' as const }
  return { size: 12, x: 20, y: 44, align: 'left' as const }
}

function drawDailyLabel(ctx: any, label: string, W: number, style: string, font?: string, fontCtx?: any) {
  if (!label) return
  const s = dailyDateSpec(style, W)
  ctx.save()
  // 胶囊底衬靠半透明黑统一明暗，不再用文字投影——投影在浅底上是一圈脏边
  ctx.shadowColor = 'rgba(0, 0, 0, 0)'
  ctx.shadowBlur = 0
  ctx.shadowOffsetY = 0
  ctx.textAlign = s.align
  ctx.font = posterFontDecl(s.size, undefined, font, fontCtx)
  const tw = typeof ctx.measureText === 'function' ? ctx.measureText(label).width : label.length * s.size
  const padX = 10
  const boxH = s.size + 12
  const boxW = tw + padX * 2
  const boxX = s.align === 'center'
    ? s.x - boxW / 2
    : s.align === 'right'
      ? s.x - boxW + padX // 右对齐：x 是文字右端，胶囊右沿再外扩 padX
      : s.x - padX
  const boxY = s.y - s.size - 6
  roundRect(ctx, boxX, boxY, boxW, boxH, 10)
  ctx.fillStyle = 'rgba(0, 0, 0, 0.30)'
  ctx.fill()
  // 底衬画完再写白字：fill() 会改路径状态，文字另起一次 fillText 不受影响
  ctx.fillStyle = '#ffffff'
  ctx.fillText(label, s.x, s.y)
  ctx.restore()
}

// roundRect 手写圆角矩形：老基础库的 ctx.roundRect 不一定有，
// 而 card 模板没有圆角就是一块生硬的方块。
function roundRect(ctx: any, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.lineTo(x + w - rr, y)
  ctx.arc(x + w - rr, y + rr, rr, -Math.PI / 2, 0)
  ctx.lineTo(x + w, y + h - rr)
  ctx.arc(x + w - rr, y + h - rr, rr, 0, Math.PI / 2)
  ctx.lineTo(x + rr, y + h)
  ctx.arc(x + rr, y + h - rr, rr, Math.PI / 2, Math.PI)
  ctx.lineTo(x, y + rr)
  ctx.arc(x + rr, y + rr, rr, Math.PI, Math.PI * 1.5)
  ctx.closePath()
}

// drawQrPlaceholder 二维码缺失时的占位框。
// 为什么不留白：海报上唯一的入口就是这张码，留白 + 「长按识别名片」会让
// 用户以为图是好的，直接发出去对方却扫不出东西。画个虚线框写「未生成」，
// 至少他自己能一眼看出这张图还不能发。
function drawQrPlaceholder(ctx: any, geo: Geo) {
  const { x, y, size } = geo.qr
  ctx.fillStyle = geo.light ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.05)'
  roundRect(ctx, x, y, size, size, 8)
  ctx.fill()
  // setLineDash 在老基础库可能没有：没有就不画虚线，实线一样能表达「框」
  if (typeof ctx.setLineDash === 'function') ctx.setLineDash([6, 4])
  ctx.strokeStyle = geo.light ? 'rgba(255,255,255,0.55)' : 'rgba(0,0,0,0.3)'
  ctx.lineWidth = 1
  ctx.stroke()
  if (typeof ctx.setLineDash === 'function') ctx.setLineDash([])

  ctx.textAlign = 'center'
  ctx.fillStyle = geo.light ? 'rgba(255,255,255,0.8)' : '#666'
  ctx.font = '12px sans-serif'
  ctx.fillText('小程序码', x + size / 2, y + size / 2 - 2)
  ctx.font = '10px sans-serif'
  ctx.fillStyle = geo.light ? 'rgba(255,255,255,0.6)' : '#999'
  ctx.fillText('未生成', x + size / 2, y + size / 2 + 14)
  ctx.textAlign = 'left'
}

function empAvatar(card: any): string {
  return card && card.employee ? card.employee.avatar : ''
}
