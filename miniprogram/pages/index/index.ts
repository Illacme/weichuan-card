import { request, assetUrl } from '../../utils/request'
import { thumbnailURL, onImgFail } from '../../utils/thumb'
import { bindCompanyFromScene, getCompanyId } from '../../utils/tenant'
import { clearEntryStaff, entryLandingUrl } from '../../utils/entry'
import { track, deriveSource } from '../../utils/track'
import { FALLBACK_BRAND, startupBrandName } from '../../utils/brand'
// 0116：转发标题模板（企业可配，占位符 {{name}} / {{title}} / {{company}}）
import { renderShareTitle, shareCompanyName } from '../../utils/share'
// 0067：后台保存展示配置后，端上靠版本探针检测变化并自动刷新（见 utils/configVersion.ts）。
import { configVersionChanged } from '../../utils/configVersion'
import { latestGuard, isSuperseded } from '../../utils/latest'
import { apiDiagLines } from '../../utils/diag'
// P2 自定义字段：公开名片只拿到有值的字段，端上再兜一次旧后端 / 脏数据。
import { normalizeCardFields } from '../../utils/cardFields'
// 四个接口的响应信封类型（utils/types.ts）。传进来只是让 IDE / review 能看见字段，
// 运行期不产生任何代码；不传泛型时 request 默认就是 ApiResult<any>，与旧行为等价。
import type { AchievementsResp, CardResp, HomeLayoutResp, ServicesResp } from '../../utils/types'
import { applyTheme, bindTheme, normalizeStyle, resolveTheme, variantClass } from '../../utils/theme'
import { ensurePrivacy } from '../../utils/privacy'
import { saveImageToAlbum } from '../../utils/albumSave'
import {
  POSTER_FONT_SUBSET_FAMILIES,
  collectCoverText,
  ensurePosterFont,
  getPosterFontSubsetFamily,
} from '../../utils/posterFontLoader'

// 精选案例循环效果的端上白名单，与后端 model.FeaturedEffect* 一一对应。
// 旧后端 / 脏数据下发未知值时必须回落 static，否则组件既不是静态也不进轮播，
// 整块精选案例会消失且没有任何报错。
const FEATURED_EFFECTS = ['static', 'fade', 'scroll', 'flip']

function normalizeFeaturedEffect(v: unknown): string {
  return typeof v === 'string' && FEATURED_EFFECTS.indexOf(v) >= 0 ? v : 'static'
}

// 精选案例封面裁切比例白名单，与后端 model.FeaturedRatio* 一一对应。
// 未知值必须回落 none：非 none 档位对应 CSS class，落空会让图片既不是原图比例
// 也没有固定容器，版式会散掉。
const FEATURED_RATIOS = ['none', '16:9', '4:3', '2:1', '1:1']

function normalizeFeaturedRatio(v: unknown): string {
  return typeof v === 'string' && FEATURED_RATIOS.indexOf(v) >= 0 ? v : 'none'
}

// 名片卡右上角 LOGO 的两组档位（0053），与后端 model.LogoSize* / LogoAlign* 一一对应。
// 端上再归一一次：旧后端不下发 → 落缺省（与改造前一致）；脏数据下发未知值 →
// 若不归一，CSS 类名匹配不上会静默退回 flex-start（靠左），比不生效更误导。
const LOGO_SIZES = ['small', 'medium', 'large']
const LOGO_ALIGNS = ['left', 'center', 'right', 'hidden']

function normalizeLogo(v: unknown, allowed: string[], fallback: string): string {
  return typeof v === 'string' && allowed.indexOf(v) >= 0 ? v : fallback
}

// 模块自定义标题（0076）：与后端 normalizeModuleTitle 同口径——去首尾空白 + 截断 32 字。
// 端上再兜一次：旧后端 / 脏数据下发的超长串若原样渲染会撑破标题栏。空串合法（回落默认名）。
function normalizeTitle(v: unknown): string {
  if (typeof v !== 'string') return ''
  const t = v.trim()
  return Array.from(t).length > 32 ? Array.from(t).slice(0, 32).join('') : t
}

// 简介每行最少能放几个汉字。375 视口下正文区约 718rpx，正文最大档是 30rpx
// （.intro-size-large），一个汉字占一格 → 实际每行 ≥ 23 字。这里取 18 作为**下限**。
//
// 为什么必须是「偏小的下限」而不是平均值：判错的两种后果不对等。
//   · 估大（比如按 24 判）：字数在 18N~24N 之间的简介会被真的截掉几行，
//     却因为「字数没超阈值」不给「展开」入口——那一页的简介从此读不全，且无人报错。
//   · 估小（按 18 判）：文字其实刚好放得下时多显示一个「展开全文」。
//     点开没有任何变化，只是多余，客户看得见也能投诉。
// 宁可多一个按钮，也不能让内容静默消失，所以取下限。
const INTRO_MIN_CHARS_PER_LINE = 18

// introNeedsClamp 判断简介是否真的需要截断（行数上限 > 0 且字数可能溢出）。
// 抽成纯函数是为了能被用例直接盯住：这段判断错了不会报错，只会让简介
// 「被截断但没有展开入口」或「没被截断却多一个按钮」，两种都只有真机能看出来。
export function introNeedsClamp(intro: string, clamp: number): boolean {
  const n = Math.floor(Number(clamp) || 0)
  if (n <= 0) return false
  // 按 code point 计数：Array.from 不会把 emoji / 生僻字劈成两半多算一格。
  return Array.from(intro || '').length > n * INTRO_MIN_CHARS_PER_LINE
}

// 封面图名称的对齐 / 字体档（0073），与后端 model.CoverNameAlign* / CoverNameFont* 一一对应。
// default 必须留在白名单里且是缺省：它表示「不加任何规则、跟随当前风格」，
// 存量租户升级后逐像素不变；未知值归一到 default 而不是某个具体档，避免静默改版。
const COVER_NAME_ALIGNS = ['default', 'left', 'center', 'right']
const COVER_NAME_FONTS = ['default', 'serif', 'sans', 'yahei', 'kai', 'fangsong', 'smiley', 'round', 'mashan', 'zhimang']
const COVER_NAME_WEIGHTS = ['default', 'bold', 'normal']
const COVER_NAME_STYLES = ['default', 'italic', 'normal']
const COVER_NAME_SIZES = ['large', 'medium', 'small']
// 精选案例分页指示条四档（0075），与后端 model.FeatDot* 一一对应。
// 缺省逐字等于加配置前端上写死的观感，未知值归一到缺省而不是某个具体档。
const FEAT_DOT_STYLES = ['bar', 'dot', 'number']
const FEAT_DOT_COLORS = ['theme', 'amber', 'darkGray', 'lightGray', 'capsule']
const FEAT_DOT_SIZES = ['small', 'medium', 'large']
const FEAT_DOT_ALIGNS = ['left', 'center', 'right']

Page({
  data: {
    themeClass: '',
    // 风格系统 v2 模块变体 class：第 1 期恒为空（app.wxss 无 .mv-* 规则），零突变；
    // 解析能力已就位，第 2 期补规则 + 写入口即生效。
    variantClass: '',
    staffId: 0,
    // 微信隐私授权弹窗是否显示（由 ensurePrivacy 控制）：
    // 「存入通讯录」调的是隐私接口 addPhoneContact，未同意时微信会直接 fail
    privacyVisible: false,
    employee: null,
    company: null,
    profile: null,
    // P2 自定义字段：后端只下发有值的项；端上归一成可直接渲染的 {label, value}。
    fields: [],
    // 名片卡右上角 LOGO 档位（0053）：先落缺省，拿到 home-layout 后覆盖。
    logoSize: 'medium',
    logoAlign: 'center',
    categories: [],
    featured: [],
    services: [],
    homeOrder: ['achievement', 'service'],
    // 「查看案例」按钮方向箭头（黑色实心小三角）：业绩区在首页 → 滚动过去（▾），被隐藏 → 跳案例页（▸）。
    // 用 U+25BE/U+25B8 而非 U+25BC/U+25B6：后者的右向三角在部分客户端有 emoji 变体会被渲染成彩色
    caseArrow: '▾',
    // 首页背景（商业化美化包装，可选）：bgImage 为空即保持灰底布局。
    // bgMask 为遮罩浓度 0~100，转成 0~1 的黑色蒙层透明度，压暗背景突出白卡片。
    bgImage: '',
    bgMask: 0,
    bgMaskAlpha: 0,
    // 0095：名片卡背景图与遮罩浓度（与上面整页 bgImage 是两回事：这只铺在名片卡里）。
    // 空串 = 无背景（白底卡片，存量默认）；cardBgMask 0~100，组件内除 100 当蒙层透明度。
    cardBg: '',
    cardBgMask: 40,
    // 0096：转发分享封面（后台「名片页面样式 → 分享封面」配置）。空串 = 未配置，
    // onShareAppMessage 不传 imageUrl，沿用微信默认截图。
    shareCover: '',
    // 0116：转发标题模板（空串 = 用内置默认模板「姓名 · 职位 | 企业简称」）
    shareTitleTemplate: '',
    // 顶部品牌主色浓度 0~100（默认 100=原色）。两个 alpha 供 wxml 内联进渐变：
    // bgGradientAlpha=浓度/100，bgGradientFadeAlpha=前者×0.9（保证 12% 处比顶部淡）。
    // 缺省 1 / 0.9 与 wxss fallback 一致，兼容旧后端未下发字段的情况。
    bgGradientStrength: 100,
    bgGradientAlpha: 1,
    bgGradientFadeAlpha: 0.9,
    // 0049 首页展示配置：分类数量 0~20（0=隐藏分类网格）、精选 0~3 张（0=不显示精选）、循环效果。
    // 缺省取上限与 static，兼容旧后端未下发这三字段的情况（精选超过 3 张会收敛到前 3 张）。
    categoryLimit: 20,
    featuredCount: 3,
    featuredEffect: 'static',
    featuredRatio: 'none',
    featuredSwipeEnabled: true,
    // 0050 封面图下方是否再显示名称：缺省 false —— 设计稿把名称画进了封面图，
    // 再渲染一行就是重复。客户换成不带字的素图后在后台打开即可补回。
    showCategoryName: false,
    showFeaturedName: false,
    showServiceName: false,
    // 封面图名称的位置 / 字体 / 字重 / 倾斜（0073）：缺省 default = 跟随风格 / 系统字体 / 原字重
    coverNameAlign: 'default',
    coverNameFont: 'default',
    // 楷体 / 仿宋子集加载成功后写入 'font-family:WcPosterKai_xxxx;' 覆盖 WXSS 系统栈；
    // 空串时三个组件走原有静态 class，首屏零阻塞。
    coverNameFontStyle: '',
    coverNameWeight: 'default',
    coverNameStyle: 'default',
    coverNameSize: 'medium',
    // 精选案例分页指示条（0075）：缺省 bar/theme/medium/center = 改造前写死的观感
    featDotStyle: 'bar',
    featDotColor: 'theme',
    featDotSize: 'medium',
    featDotAlign: 'center',
    // 0076：三个模块标题缺省显示、名称缺省空串（回落写死默认名），存量零突变
    showIntroTitle: true,
    showAchievementTitle: true,
    showServiceTitle: true,
    introTitle: '',
    achievementTitle: '',
    serviceTitle: '',
    // 0079 模块级开关与名片卡字段显隐。缺省全部 true = 加配置前的实际行为
    // （模块都在、联系方式有值就显示）。端上一律用 `!== false` 判定：
    // 旧后端 / 旧缓存不下发这些字段时读到的是 undefined，写成 truthy 判断会让
    // 整块内容凭空消失，而且一个错都不报——只有对着真机截图才看得出来。
    showCompanyNameOnCard: true,
    showCaseButton: true,
    showProfileBlock: true,
    showServiceBlock: true,
    showMoreCases: true,
    showContactPhone: true,
    showContactLandline: true,
    showContactEmail: true,
    showContactAddress: true,
    // 0090：头像 / Logo（无 Logo 用简称）点击弹码入口，缺省开启
    showCardCodeEntry: true,
    // 0108：名片首页「生成名片海报」卡片，缺省显示（旧后端不下发不许凭空藏掉）
    showPosterCard: true,
    // 0092：入口标识与弹层背景，缺省 corner / classic = 0090 原观感
    cardCodeBadgeStyle: 'corner',
    codeModalStyle: 'classic',
    // 一套弹层承接员工码与企业码：kind 决定请求参数与弹层标题
    codeVisible: false,
    codeKind: 'staff',
    codeUrl: '',
    codeLoading: false,
    codeFail: '',
    // 0092：首屏后台静默预热两张码，点击弹层时直接出图（隐藏 image 先暖图缓存）
    codePrefetchStaff: '',
    codePrefetchCompany: '',
    codeErr: '',
    // 简介最多显示行数 0~8，0 = 不截断（缺省，等于加配置前的全文显示）
    introClamp: 0,
    // 是否真的需要截断：按字数保守估算，短文既不截也不显示「展开」（见 introNeedsClamp）
    introClamped: false,
    introExpanded: false,
    // 留资入口标题：空串 = 回落「留下联系方式」
    leadEntryTitle: '',
    // 0072 访客留资入口：缺省显示 —— 这是既有的商机入口，加开关只为给不想在
    // 名片上收线索的企业一个选择，不能因为多了一个字段就默认把入口藏起来。
    showLeadEntry: true,
    // 留资入口副标题：把「多久联系」写进访客做决定的那一刻（后台可配，0 = 只说尽快）。
    // 放 data 里而不是在 wxml 拼字符串：留资页也要用同一句话，两处各拼一遍必然漂移。
    leadEntrySub: '想进一步了解？留个电话，我会尽快联系您',
    // 承诺天数透传给留资页（它拿不到 home-layout，只有 staffId）。
    leadPromiseDays: 0,
    // 加载失败的图片地址（背景图 / 顶栏头像）：WXML 用 `src && xxxFail !== src` 判断，
    // 记 URL 而不是布尔标记——换图或下拉刷新换了地址会自动重试（见 utils/thumb.ts）
    bgFail: '',
    meAvatarFail: '',
    disabled: false,
    notFound: false,
    loading: true,
    // 启动决策态：数据回来前保持遮罩不淡出；reLaunch 改道时也保持到目标页接手。
    booting: true,
    // 启动遮罩：样式在 app.wxss 的 .wc-boot，两页首帧逐字同源。
    // 标题在模块求值阶段同步解析，不等 onLoad 再 setData；
    // 最高优先级是 app.json 的小程序名称，后台 brand_name 不能盖过它。
    bootTitle: startupBrandName(),
    bootVisible: true,
    bootFade: false,
    error: false,
    // 失败诊断行：错误态页面直接渲染，审核驳回截图即可判读是哪一类失败。
    errorDiag: [] as string[],
    // 自定义顶栏（navigationStyle=custom）：状态栏高度与整体高度，用于避让刘海/状态栏
    statusBarHeight: 20,
    navHeight: 64,
    // 左上角「我的」入口：已登录显示头像，未登录显示默认用户图标；文字固定「我的」
    meAvatar: '',
    // 「每日换一张」提醒（第二百一十轮）：首页海报入口「今日新」角标。
    // 仅当登录员工正在看自己名片且当天未保存海报时为 true，访客态恒 false。
    posterRemind: false,
    // 顶部滚动遮罩透明度：随 scrollTop 连续渐显，滚过顶栏下沿（navHeight）时恰好为 1；
    // 初始 0 让顶栏透明融入背景，滚动后平滑浮现（见 onPageScroll）
    navMask: 0,
    // 上一帧遮罩值（带 0.01 死区，避免 onPageScroll 每帧无谓 setData）
    _lastMask: 0,
    // 访问埋点去重标记：同一 staffId 在本页面实例内只上报一次。
    // onShow 语义（首页文档 §4）是「每次显示 +1」，但从「我的」switchTab 回名片页
    // 会再次触发 onShow——不去重的话切两个 tab 来回几下访问量就虚高。
    // 页面被销毁重建（重新进小程序）时 data 重置，会正常再计一次。
    lastVisitStaffId: 0,
    // 本次进入的流量来源（由微信 scene / 海报标记推导）：仅 visit 埋点携带，
    // 后端按它归「来源分布」与「裂变榜」。空串=端上未识别（后端归一为 unknown）。
    source: '',
  },
  // onLoad / onShow 的版本探针刷新 / 下拉刷新可能交叉：四次请求各自返回，
  // 没有 latest-guard 时旧响应会盖掉刚拉到的新配置（后台改完配置偶发滞后一拍）。
  guard: null as any,

  onLoad(query: any) {
    bindTheme(this)
    // 名片墙凭「本地缓存的默认入口」直接跳过来时会带这个标记。
    // 它只服务一件事：万一那位员工已经不可用（停用 / 删除），
    // 本页负责清缓存并把访客送回名片墙，而不是让人停在一句「员工不存在」上。
    ;(this as any)._fromEntryCache = String((query && query.fromEntryCache) || '') === '1'

    // 自定义顶栏：先按设备状态栏高度算出避让高度，避免内容被刘海/状态栏遮挡
    let sb = 20
    try {
      const info = wx.getSystemInfoSync()
      if (info && info.statusBarHeight) sb = info.statusBarHeight
    } catch {}
    const bootTitle = startupBrandName()
    const navPatch: Record<string, unknown> = { statusBarHeight: sb, navHeight: sb + 44 }
    // 首帧已经在 data 里；只在本次会话里缓存被后台刷新过时才补一次 setData。
    if (bootTitle !== this.data.bootTitle) navPatch.bootTitle = bootTitle
    this.setData(navPatch)

    // 租户绑定（平台模式）：扫企业小程序码 / 分享链接带 companyId 时粘滞本机，
    // 企业内容（业绩/服务/布局）随之落该企业。独立版在此调用内被忽略（锁定）。
    // app.ts onLaunch 已做过一次（冷启动），这里覆盖热启动直接进页面的路径，幂等。
    bindCompanyFromScene(query.scene, query.companyId)

    let staffId = parseInt(query.staffId || '0', 10)
    // 从小程序码 scene 解析（形如 "staffId=12"）
    if (!staffId && query.scene) {
      const params = decodeURIComponent(query.scene)
      const m = /staffId=(\d+)/.exec(params)
      if (m) staffId = parseInt(m[1], 10)
    }
    // 仍无参数（直接打开 / 从「我的」页返回）：已登录员工用自己的编号，
    // 免去每次手输；未登录才弹窗输入（联调取数 / 演示用）
    if (!staffId) {
      const app = getApp() as any
      staffId = (app && app.globalData && app.globalData.myStaffId) || 0
    }
    // 推导流量来源：优先海报标记（from=poster），否则按微信启动场景值归类。
    // wx.getEnterOptionsSync 在基础库 2.12+ 可用，老版本回退 getLaunchOptionsSync；
    // 均不可用（如测试桩未实现）时 scene=0 → unknown，不影响后续流程。
    let sceneNum = 0
    try {
      const enter = (wx.getEnterOptionsSync ? wx.getEnterOptionsSync() : wx.getLaunchOptionsSync ? wx.getLaunchOptionsSync() : {}) as any
      sceneNum = Number(enter && enter.scene) || 0
    } catch {
      sceneNum = 0
    }
    if (staffId) {
      this.setData({ staffId, source: deriveSource(sceneNum, query) })
      this.loadAll()
    } else {
      // 既没有 staffId 参数、也没有登录态：**不弹输入框**，直接回裸启动落点。
      //
      // 这里原先是一个 wx.showModal 让访客「输入员工编号」——它是开发期联调用的
      // 兜底，但裸启动恰好就是这条路径，于是真实访客打开这家公司的小程序，
      // 看到的第一个界面是一个要他输入数字的弹窗。
      // 0114 收口后落点是：独立版 → 企业门户页（pages/company-card，按后台
      // 「访客先看到谁」决定是否改道指定员工名片）；平台版 → 门户企业列表。
      // （以前统一去名片墙 pages/team/team，那页已降级为员工内部页，匿名进去会被送回。）
      //
      // 为什么是 reLaunch 而不是 redirectTo：index 有可能是页面栈里唯一一页
      // （直接打开），也可能是从别的页 navigateTo 过来的（那种一定带 staffId，
      // 走不到这里）；reLaunch 一律清栈重建，不会留下一个「返回还是空名片页」的栈。
      // 不淡出：目标页会显示同一帧遮罩，reLaunch 期间保持视觉连续。
      this.setData({ loading: false })
      wx.reLaunch({ url: entryLandingUrl() })
    }
  },
  // 淡出结束才撤节点；transitionend 不触发时它只是透明空壳，不挡交互。
  onBootFadeEnd() {
    // 只有决策已落定且正在淡出才撤；跳转态不淡出，遮罩保持到目标页接手。
    if (!this.data.booting && this.data.bootFade) {
      this.setData({ bootVisible: false, bootFade: false })
    }
  },
  // catchtouchmove 必须有对应处理函数，否则控制台报 noop is not a function。
  noop() {},
  // 凭「默认入口缓存」跳进来时，用**后台此刻的配置**核对一遍。
  //
  // 缓存只负责「省掉名片墙那一次往返」，谁的名片该被打开始终由后台说了算。
  // /api/card 的 company 里本来就有 mpEntryMode / mpEntryStaffId（后台
  // 「企业管理」里配的那两个字段），所以核对**不需要额外请求，也不用改后端**。
  //
  // 三种不一致，全部当场纠正（都先清缓存，否则下次冷启动又是同样错法）：
  //   1. 那位员工已不存在 / 已停用（card 拿不到 employee）→ 回企业门户页
  //   2. 后台把默认员工换成了别人 → 直接去后台现在指定的那位
  //   3. 后台取消了默认入口 → 回企业门户页
  //
  // 返回是否已接手跳转：调用方据此决定「还要不要弹员工不存在 / 要不要继续渲染」。
  // 只在 fromEntryCache 为真时生效——扫码进来看某个人（staffId 明显不是默认入口）
  // 时绝不能把人纠正走。
  reconcileEntry(company: any): boolean {
    if (!(this as any)._fromEntryCache) return false
    // 一次性：后面 onShow 之类的路径不要再判
    ;(this as any)._fromEntryCache = false

    const cur = Number(this.data.staffId) || 0
    const mode = String((company && company.mpEntryMode) || '')
    const want = Number(company && company.mpEntryStaffId) || 0
    // 后台仍然认当前这一位：什么都不用做，正常渲染
    if (mode === 'staff' && want > 0 && want === cur) return false

    // 以下都是「缓存与后台不一致」：缓存作废
    clearEntryStaff(getCompanyId())

    const cid =
      Number(company && company.companyId) ||
      Number(company && company.id) ||
      this.data.companyId ||
      getCompanyId()

    if (mode === 'staff' && want > 0) {
      // 换了人：直接去后台现在指定的那位，别让访客在旧名片上停留
      wx.reLaunch({
        url: '/pages/index/index?staffId=' + want + (cid > 0 ? '&companyId=' + cid : ''),
      })
      return true
    }
    // 取消了默认入口，或那位员工已经不可用：回企业门户页（独立版）/ 门户企业列表
    // （平台版）。缓存已在上方清掉，门户页不会再按旧缓存改道；若是企业门户页且
    // 后台此刻仍配了指定员工，它会按最新配置重新决定（见 pages/company-card）。
    wx.reLaunch({ url: entryLandingUrl(cid) })
    return true
  },
  onUnload() {
    this.guard?.cancel()
  },
  onShow() {
    // 埋点挂 onShow（首页文档 §4 明确要求）：名片每次显示记一次访问
    this.trackVisit()
    // 左上角「我的」入口跟随登录态刷新（登录 / 退出后回名片页时即时反映）
    this.loadMeInfo()
    // 0067：后台改了展示配置后自动刷新。onShow 每次进入都比对一次版本号，
    // 变了才静默重拉（silent 不闪加载态）；没变 / 探针失败都不动，零额外开销。
    // 不 await：这是旁路探测，不能挡住页面显示。
    void configVersionChanged().then((changed) => {
      if (changed) this.loadAll({ silent: true })
    })
  },
  // 页面滚动：把 scrollTop 映射到顶部遮罩透明度，滚过顶栏下沿（navHeight）时恰好浮现。
  // 带 0.01 死区，仅在视觉有变化时 setData，避免高频无效渲染。
  onPageScroll(e: { scrollTop: number }) {
    const navH = this.data.navHeight || 64
    let o = e.scrollTop / navH
    if (o < 0) o = 0
    if (o > 1) o = 1
    if (Math.abs(o - this.data._lastMask) >= 0.01) {
      this.setData({ navMask: o })
      this.data._lastMask = o
    }
  },
  // 读取当前登录员工，用于在自定义顶栏的「我的」入口展示头像；
  // 文字固定「我的」不显示姓名（与名片卡信息重复，用户 2026-10-20 反馈）。
  // 无头像时显示默认用户图标（见 nav-me-user-icon），无 token 时仅图标。
  // 失败（令牌失效）静默回退，不弹错。
  loadMeInfo() {
    const token = wx.getStorageSync('empToken')
    if (!token) {
      this.setData({ meAvatar: '', posterRemind: false })
      return
    }
    request('GET', '/api/employee/me')
      .then((r: any) => {
        if (r && r.code === 0 && r.data) {
          // 「今日新」只对「员工本人看自己名片」显示：首页是公开名片页，
          // 访客看别人名片不该看到属于名片主人的提醒。本人身份用接口下发的
          // staffId 与当前名片 staffId 比对，绝不靠本地缓存猜。
          const ownCard = Number(r.data.staffId) === Number(this.data.staffId)
          this.setData({
            meAvatar: assetUrl(r.data.avatar) || '',
            posterRemind: ownCard && r.posterRemind === true,
          })
        } else {
          this.setData({ meAvatar: '', posterRemind: false })
        }
      })
      .catch(() => this.setData({ meAvatar: '', posterRemind: false }))
  },
  // 访问埋点：带 lastVisitStaffId 去重（见 data 注释）。
  // loadAll 成功后也会调一次——onLoad 走弹窗输编号时，onShow 早于 staffId 就绪，
  // 只挂 onShow 会漏掉这条路径。
  trackVisit() {
    const sid = this.data.staffId
    if (!sid || sid === this.data.lastVisitStaffId) return
    this.setData({ lastVisitStaffId: sid })
    // 入口事件携带推导出的来源（后端按 source 归「来源分布」与「裂变榜」）
    track('visit', sid, 0, this.data.source)
  },
  // 输入员工编号进入名片（生产环境入口一般为分享链接 / 扫码，此处作为缺省兜底）
  // 已移除：它是开发期联调用的兜底，但裸启动（扫体验版二维码 / 直接打开）走的正是
  // 这条路径，真实访客会被一个要数字的弹窗挡在门外。现在无 staffId 时跳名片墙
  // （见 onLoad），名片墙为空也能告诉访客「这家公司还没人开通名片」。
  // 下拉刷新走 silent：不把整页切成「加载中」，否则内容会闪一下再回来。
  async loadAll(opts?: { silent?: boolean }) {
    if (!this.guard) this.guard = latestGuard()
    const guard = this.guard
    const sig = guard.next()
    const sid = this.data.staffId
    const patch: Record<string, unknown> = { error: false }
    if (!opts || !opts.silent) patch.loading = true
    this.setData(patch)
    try {
      const [card, ach, svc, layout] = await Promise.all([
        request<CardResp>('GET', '/api/card?staffId=' + sid, undefined, sig),
        request<AchievementsResp>('GET', '/api/achievements', undefined, sig),
        request<ServicesResp>('GET', '/api/services', undefined, sig),
        request<HomeLayoutResp>('GET', '/api/home-layout', undefined, sig),
      ])
      if (!guard.isCurrent(sig)) return
      // 停用：后端返回 code=2（无 employee）
      if (card.code === 2) {
        this.setData({ booting: false, bootFade: true, disabled: true, loading: false })
        this.reconcileEntry(card.company)
        return
      }
      // 不存在：后端返回 code=1（无 employee）。
      // 注意：/api/card 的 employee/company/profile 在响应根级（非 data 包裹），
      // /api/achievements 的 categories/featured、/api/home-layout 的 order 同样在根级，
      // 切勿误读成 card.data.* / ach.data.* / layout.data.*（此前 bug：卡片页恒走 notFound）。
      if (card.code === 1 || !card.employee) {
        this.setData({ booting: false, bootFade: true, notFound: true, loading: false })
        // 凭「默认入口缓存」跳进来的：静默纠正回名片墙，不弹「员工不存在」——
        // 访客根本没输过任何编号，跟他说编号有问题只会更困惑。
        if (this.reconcileEntry(card.company)) return
        wx.showToast({ title: '员工不存在', icon: 'none' })
        return
      }
      // 后端资源返回相对路径（/uploads/... 等），小程序 <image src> 不认相对，
      // 必须在端上拼绝对——统一经 assetUrl 修正后再下发（employee-card /
      // featured-projects / achievement-grid / service-grid / company-video 组件直接消费）。
      const cardData = card
      // 凭「默认入口缓存」跳进来的：后台此刻的配置说了算（见 reconcileEntry）。
      // 必须放在 setData 之前——否则访客会先看到一张「后台已经不认」的旧名片再被跳走。
      if (this.reconcileEntry(cardData.company)) return
      if (cardData.employee) cardData.employee.avatar = assetUrl(cardData.employee.avatar)
      if (cardData.company) cardData.company.logo = assetUrl(cardData.company.logo)
      if (cardData.profile) {
        cardData.profile.cover = assetUrl(cardData.profile.cover)
        // 视频地址也要绝对化。后端对「上传到云存储」可能返回 /uploads/xxx.mp4
        // 这样的相对路径（直传失败、回退成 multipart 时尤其常见），
        // 小程序 <video src> 不认相对路径——表现就是一块黑屏 + 00:00，
        // 没有弹窗、没有提示，访客和后台都看不出是地址错了。
        // 主源与「channels / tencent 档的兜底 MP4」共用这一列，一处处理即可。
        cardData.profile.videoUrl = assetUrl(cardData.profile.videoUrl)
        // 自托管 MP4 档的备用地址同样要绝对化。它只在主源失败那一刻才会被请求，
        // 等到那时才发现是相对路径，表现就是「兜底也黑屏」，比没有兜底更迷惑。
        // 外链保持原样（assetUrl 只处理相对路径），空值返回空串不会凭空造出地址。
        cardData.profile.videoBackupUrl = assetUrl(cardData.profile.videoBackupUrl)
      }
      // 0049：分类按 categoryLimit 截断（0=隐藏分类网格）；featuredCount 决定精选
      // 「每页并排几张」，不在这里截断列表——组件按它分页，多页时按效果轮播，
      // 不足一页时按实际数量均分整行宽度。0 是合法值，故用 ?? 而不是 || 兜底；
      // 端上再钳一次防旧后端 / 脏数据下发越界值。
      const categoryLimit = Math.max(0, Math.min(20, layout.categoryLimit ?? 20))
      const featuredCount = Math.max(0, Math.min(3, layout.featuredCount ?? 3))
      const featuredEffect = normalizeFeaturedEffect(layout.featuredEffect)
      const featuredRatio = normalizeFeaturedRatio(layout.featuredRatio)
      // 0093：缺省 true（纯增量交互），仅旧后端/后台显式下发 false 才关闭手势滑动
      const featuredSwipeEnabled = layout.featuredSwipeEnabled !== false
      // 0050：封面图下方是否再显示名称。用 === true 而不是 ||，避免后端下发字符串
      // "false"（某些序列化会这样）被当真值，把重复的名称又渲染出来。
      const showCategoryName = layout.showCategoryName === true
      const showFeaturedName = layout.showFeaturedName === true
      const showServiceName = layout.showServiceName === true
      // 0072：留资入口是否展示。这里刻意用 !== false 而不是 === true —— 缺省是
      // 「显示」，只有后端明确说 false 才算关掉。写成 === true 会让旧后端
      // （响应里还没有这个字段）把入口整体藏起来，等于悄悄砍掉客户的获客通道。
      const showLeadEntry = layout.showLeadEntry !== false
      // 0072：对外承诺天数。0 = 不承诺（只说「尽快」）。端上钳 0~30，与后端
      // ClampLeadPromiseDays 同口径——防旧后端 / 脏数据把「999 天」写进访客脸上。
      const leadPromiseDays = Math.max(0, Math.min(30, Math.floor(Number(layout.leadPromiseDays) || 0)))
      const leadEntrySub =
        leadPromiseDays > 0
          ? `想进一步了解？留个电话，我会在 ${leadPromiseDays} 天内联系您`
          : '想进一步了解？留个电话，我会尽快联系您'
      // 列表/宫格用缩略图降低带宽与首屏耗时；缩略图缺失时由 image binderror 回退原图。
      const categories = (ach.categories || []).slice(0, categoryLimit).map((c: any) => {
        const icon = assetUrl(c.icon)
        return { ...c, icon, iconThumb: thumbnailURL(icon) }
      })
      const featured = (ach.featured || []).map((p: any) => {
        const cover = assetUrl(p.cover)
        return { ...p, cover, coverThumb: thumbnailURL(cover) }
      })
      const services = (svc.data || []).map((s: any) => {
        const icon = assetUrl(s.icon)
        return { ...s, icon, iconThumb: thumbnailURL(icon) }
      })
      // 主题两轴同样在响应根级：resolveTheme 按 styleId/brandColorId 归一；
      // 缓存到 Storage 并广播给已渲染的页面栈，否则从名片墙点进名片时那一页
      // 还停在默认蓝（下次冷启动才统一）。
      const sel = resolveTheme(layout)
      // 0096：员工端有限自助的整体风格覆盖（/api/card 根级 cardStyle）。
      // 品牌配色仍跟随企业 VI，只覆盖风格轴；缺省/空串 = 跟随企业当前风格。
      // 后端已按白名单归一过，端上再走一次 normalizeStyle 兜底，未知值回落 default。
      const cs = card.cardStyle
      if (cs && cs.styleId) sel.styleId = normalizeStyle(cs.styleId)
      applyTheme(sel.styleId, sel.brandColorId, getCompanyId())
      // 风格系统 v2：把后端已解析的变体组合归一成 .mv-* class。第 1 期 app.wxss
      // 无对应规则，挂到根节点也不改变视觉；空组合返回空串，零突变。
      const vfClass = variantClass(layout.layoutVariants)
      const order = layout.order && layout.order.length ? layout.order : ['achievement', 'service']
      // 顶部主色浓度：缺省 100（原色，存量零突变）；0 是合法值，故用 ?? 不用 ||。
      // 端上再钳一次 0~100，防旧后端/脏数据下发越界值让 alpha > 1 或 < 0（CSS 会忽略）。
      const rawStrength = layout.bgGradientStrength ?? 100
      const strength = Math.max(0, Math.min(100, rawStrength))
      // 0053：名片卡右上角 LOGO 的尺寸 / 位置。旧后端不下发时落缺省
      // （medium / center = 改造前的 150×44 + aspectFit 居中），零视觉突变。
      const logoSize = normalizeLogo(layout.logoSize, LOGO_SIZES, 'medium')
      const logoAlign = normalizeLogo(layout.logoAlign, LOGO_ALIGNS, 'center')
      // 0073：封面图名称四档，端上再归一一次。旧后端不下发 → default（零突变）；
      // 脏值下发未知档 → default 而不是具体档，否则 class 落空、观感随风格漂移。
      const coverNameAlign = normalizeLogo(layout.coverNameAlign, COVER_NAME_ALIGNS, 'default')
      const coverNameFont = normalizeLogo(layout.coverNameFont, COVER_NAME_FONTS, 'default')
      const coverNameWeight = normalizeLogo(layout.coverNameWeight, COVER_NAME_WEIGHTS, 'default')
      const coverNameStyle = normalizeLogo(layout.coverNameStyle, COVER_NAME_STYLES, 'default')
      const coverNameSize = normalizeLogo(layout.coverNameSize, COVER_NAME_SIZES, 'medium')
      // 0075：指示条四档端上再归一一次。旧后端不下发 → 改造前观感；
      // 脏值归一到缺省而不是丢给组件，否则四套 class 全部落空、样式随风格漂移。
      const featDotStyle = normalizeLogo(layout.featDotStyle, FEAT_DOT_STYLES, 'bar')
      const featDotColor = normalizeLogo(layout.featDotColor, FEAT_DOT_COLORS, 'theme')
      const featDotSize = normalizeLogo(layout.featDotSize, FEAT_DOT_SIZES, 'medium')
      const featDotAlign = normalizeLogo(layout.featDotAlign, FEAT_DOT_ALIGNS, 'center')
      // 0076：三个模块标题。缺省 true / 空串逐字等于写死默认名，端上再兜一层脏值。
      // 布尔用 === true 而非 truthy：后端下发 true 就是开、false 就是关，
      // 缺省（旧后端无字段）由 layout 里读不到时补 true（见下）。
      const showIntroTitle = layout.showIntroTitle !== false
      const showAchievementTitle = layout.showAchievementTitle !== false
      const showServiceTitle = layout.showServiceTitle !== false
      const introTitle = normalizeTitle(layout.introTitle)
      const achievementTitle = normalizeTitle(layout.achievementTitle)
      const serviceTitle = normalizeTitle(layout.serviceTitle)
      // 0079：九个开关统一用 `!== false` 归一，理由与上面的 showLeadEntry 完全相同——
      // 缺省是「显示」，只有后端明确说 false 才算关掉。用 === true 会让旧后端
      // （响应里还没有这些字段）把模块整块藏起来，等于升级当天删掉了客户的内容。
      const showCompanyNameOnCard = layout.showCompanyNameOnCard !== false
      const showCaseButton = layout.showCaseButton !== false
      const showProfileBlock = layout.showProfileBlock !== false
      const showServiceBlock = layout.showServiceBlock !== false
      const showMoreCases = layout.showMoreCases !== false
      const showContactPhone = layout.showContactPhone !== false
      const showContactLandline = layout.showContactLandline !== false
      const showContactEmail = layout.showContactEmail !== false
      const showContactAddress = layout.showContactAddress !== false
      // 0108：海报入口卡片缺省显示；与员工级 showPosterEntry（「我的」页入口）各管一处
      const showPosterCard = layout.showPosterCard !== false
      // 0079：简介行数上限。0 是合法值（= 不截断），故用 Number(...)||0 之前先兜 NaN，
      // 再钳 0~8——与后端 MaxIntroClamp 同口径，脏值不能让简介折成一行。
      const introClamp = Math.max(0, Math.min(8, Math.floor(Number(layout.introClamp) || 0)))
      // 只有真的可能溢出才截断并给「展开」入口；短文一处都不加，与加配置前逐像素一致。
      // 只有真的可能溢出才截断并给「展开」入口；短文一处都不加，与加配置前逐像素一致。
      // 字号档设成 hidden 时正文整段不渲染（见 wxml 的 profile.introFontScale !== 'hidden'）：
      // 此时必须连「展开全文」一起收掉，否则会渲染出一个下面没有正文的按钮，
      // 客户点开也没反应——比不显示更糟，而且不报错。
      const introHidden = !!(cardData.profile && cardData.profile.introFontScale === 'hidden')
      const introClamped =
        !introHidden && introNeedsClamp((cardData.profile && cardData.profile.introText) || '', introClamp)
      const leadEntryTitle = normalizeTitle(layout.leadEntryTitle)
      // 0095：名片卡背景图与遮罩。旧后端不下发 → 空串 / 40（无背景白底卡片，零突变）；
      // 遮罩端上再钳一次 0~100，防脏值让 opacity 越界。
      let cardBg = assetUrl(layout.cardBgImage || '')
      const rawCardMask = layout.cardBgMask ?? 40
      let cardBgMask = Math.max(0, Math.min(100, Number(rawCardMask) || 0))
      // 0096：员工覆盖优先。cardBgImage 用「字段存在」判断——空串表示员工明确选了
      // 「无背景」，按真值判断会把企业背景又铺回来。
      if (cs) {
        if (typeof cs.cardBgImage === 'string') cardBg = assetUrl(cs.cardBgImage)
        if (typeof cs.cardBgMask === 'number' && !isNaN(cs.cardBgMask)) {
          cardBgMask = Math.max(0, Math.min(100, cs.cardBgMask))
        }
      }
      // 0096：分享封面（后台配置，空串 = 未配置）
      const shareCover = assetUrl(layout.shareCover || '')
      // 0116：转发标题模板（后台配置，空串 = 未配置，分享时用内置默认模板）
      const shareTitleTemplate = String(layout.shareTitleTemplate || '')
      this.setData({
        employee: cardData.employee,
        company: cardData.company,
        profile: cardData.profile,
        fields: normalizeCardFields(cardData.fields),
        logoSize,
        logoAlign,
        categories,
        featured,
        services,
        homeOrder: order,
        caseArrow: order.indexOf('achievement') >= 0 ? '▾' : '▸',
        // 首页背景：后端在响应根级下发（与 order 同级），缺省即不设背景
        bgImage: assetUrl(layout.bgImage || ''),
        bgMask: layout.bgMask || 0,
        bgMaskAlpha: (layout.bgMask || 0) / 100,
        // 0095：名片卡背景（空串 = 不渲染背景层，走原有白底卡片）
        cardBg,
        cardBgMask,
        // 0096：转发分享封面（空串 = 沿用微信默认截图）
        shareCover,
        // 0116：转发标题模板（空串 = 分享时用内置默认模板）
        shareTitleTemplate,
        // 顶部主色浓度：?? 而非 ||，让 0（几乎不显主色）成为合法值而非被当缺省弹回 100。
        // 服务端的 clampMask 已钳制 0~100，端上再兜一次防旧后端下发脏值。
        bgGradientStrength: strength,
        bgGradientAlpha: strength / 100,
        bgGradientFadeAlpha: (strength / 100) * 0.9,
        // 0049 三项展示配置：分类已按 categoryLimit 截断；精选把完整列表 +
        // 每页张数 + 效果 id 一起透传，由组件分页、均分整行并按效果轮播。
        categoryLimit,
        featuredCount,
        featuredEffect,
        featuredRatio,
        featuredSwipeEnabled,
        // 0050：名称是否显示在封面图下方（默认 false = 名称已在图内，不重复渲染）
        showCategoryName,
        showFeaturedName,
        showServiceName,
        coverNameAlign,
        coverNameFont,
        coverNameWeight,
        coverNameStyle,
        coverNameSize,
        coverNameFontStyle: '',
        featDotStyle,
        featDotColor,
        featDotSize,
        featDotAlign,
        showIntroTitle,
        showAchievementTitle,
        showServiceTitle,
        introTitle,
        achievementTitle,
        serviceTitle,
        showLeadEntry,
        leadEntrySub,
        leadPromiseDays,
        // 0079：模块级开关 / 名片卡字段显隐 / 简介截断 / 留资入口标题
        showCompanyNameOnCard,
        showCaseButton,
        showProfileBlock,
        showServiceBlock,
        showMoreCases,
        showContactPhone,
        showContactLandline,
        showContactEmail,
        showContactAddress,
        showCardCodeEntry: layout.showCardCodeEntry !== false,
        showPosterCard,
        cardCodeBadgeStyle: layout.cardCodeBadgeStyle || 'corner',
        codeModalStyle: layout.codeModalStyle || 'classic',
        introClamp,
        introClamped,
        variantClass: vfClass,
        // 每次重新拉配置都回到「收起」：访客刚看到的是截断态，
        // 保留上一次的展开态会让同一个页码在两次刷新后高度不同。
        introExpanded: false,
        leadEntryTitle,
        disabled: false,
        notFound: false,
        // 数据同一帧齐了才开始淡出：内容已在遮罩下面，不会出现「先空一帧」。
        booting: false,
        bootFade: true,
        loading: false,
      })
      this.trackVisit()
      // 0092：小程序码预热——首屏数据齐了就在后台静默取员工码与企业码，
      // 后端 720h 内存缓存命中后仅一次轻量请求，用户点头像/Logo 时弹层秒开。
      // 不 await，绝不拖慢首屏；失败静默，下次点击仍按原链路重试。
      void this.warmCodes()
      // 楷体 / 仿宋：按当前真正会渲染的名称文字切 WOFF 子集并注册到视图层，
      // 加载成功后仅补一次 font-family 覆盖，不拖慢首屏也不抢占海报页激活字族。
      void this.ensureCoverFont(
        coverNameFont,
        showCategoryName ? categories : [],
        showFeaturedName ? featured : [],
        showServiceName ? services : []
      )
    } catch (e) {
      // 被后一轮请求取消：静默退出，不能把旧错误态写到新页面上。
      if (isSuperseded(e)) return
      // 断网 / 接口异常：loading 必须落下来。此前 reject 直接冒泡出 async 函数，
      // 页面永远停在「加载中…」——这是真实缺陷，不是体验问题。
      this.setData({
        booting: false,
        bootFade: true,
        loading: false,
        error: true,
        errorDiag: apiDiagLines(e, '首页（名片）'),
      })
    }
  },
  // 封面名称楷体 / 仿宋：复用海报同一套动态 WOFF 子集接口，按当前实际会渲染的
  // 分类名 / 精选项目名 / 服务名切字，用 wx.loadFontFace(webview+native) 注册后
  // 通过内联 font-family 覆盖 app.wxss 的系统字体栈。失败静默回落系统栈。
  ensureCoverFont(font: string, categories: any[], featured: any[], services: any[]) {
    const that = this
    if (!POSTER_FONT_SUBSET_FAMILIES[font]) return
    const text = collectCoverText(categories, featured, services)
    // 三个名称开关都关着、或压根没有名称：不渲染任何封面名称，不必白切一份子集
    if (!text) return
    const cached = getPosterFontSubsetFamily(font, text)
    if (cached) {
      this.setData({ coverNameFontStyle: 'font-family:' + cached + ';' })
      return
    }
    ensurePosterFont(font, text, false).then((family) => {
      if (family && that.data.coverNameFont === font) {
        that.setData({ coverNameFontStyle: 'font-family:' + family + ';' })
      }
    })
  },
  // 下拉刷新：静默重拉，无论成败都收掉顶部指示器（不收会一直挂着转）。
  // 访问埋点不必额外处理——trackVisit 按 staffId 去重，同一张名片只记一次。
  async onPullDownRefresh() {
    try {
      await this.loadAll({ silent: true })
    } catch {
      // 错误态由 loadAll 自己落（error 标记）；这里只兜网络异常，
      // 避免 onPullDownRefresh 抛出未捕获的 Promise rejection
    } finally {
      wx.stopPullDownRefresh()
    }
  },
  reload() {
    this.loadAll()
  },
  // 背景图 / 顶栏头像加载失败：记下失败的地址，WXML 据此不再画它（见 utils/thumb.ts）
  onImgFail,
  // 「查看案例」（首页文档 §2 名片区右上按钮）：业绩区在首页布局里 → 滚动过去（不离开名片页）；
  // 被布局隐藏 → 跳第一个分类的项目列表；一个分类都没有 → 提示
  // 「更多案例」：进入全部项目案例列表（categoryId=0 不过滤），列表页内有业绩分类切换
  goAllCases() {
    const url =
      '/pages/project/list/list?categoryId=0' +
      (this.data.staffId ? '&staffId=' + this.data.staffId : '')
    wx.navigateTo({ url })
  },
  // 留资入口：内容流末尾的区块（底栏只保留拨号 / 存通讯录两键）。
  // staffId 决定线索归属哪家企业的哪位员工，缺省时按 0 传、由留资页拦下提示。
  goLead() {
    // 姓名 / 职位走 URL 带过去：留资页只有 staffId 时，「我会尽快联系您」的「我」
    // 在页面上是悬空的——访客刚看完名片，但点进来只看到一张空表单。
    // 只带展示字段，提交仍以 staffId 为准；参数被改也只影响访客自己看到的文案。
    const emp: any = this.data.employee || {}
    const q = ['staffId=' + (this.data.staffId || 0)]
    if (emp.name) q.push('owner=' + encodeURIComponent(emp.name))
    if (emp.title) q.push('title=' + encodeURIComponent(emp.title))
    // 承诺天数也带上：留资页只有 staffId，自己拿不到 home-layout 配置；
    // 为一句文案多发一次请求不值当。0 不传，留资页按「尽快」渲染。
    const days = Number(this.data.leadPromiseDays) || 0
    if (days > 0) q.push('promise=' + days)
    wx.navigateTo({ url: '/pages/lead/lead?' + q.join('&') })
  },
  // 「展开全文 / 收起」：只切换显示态，不重新拉数据、也不改后台配置。
  // 下拉刷新会把 introExpanded 重置成 false（见 loadAll 的 setData），
  // 否则同一张名片两次进来高度不一样，访客会以为自己点错了。
  toggleIntro() {
    this.setData({ introExpanded: !this.data.introExpanded })
  },
  onEnterCase() {
    const cats = this.data.categories || []
    if (!cats.length) {
      wx.showToast({ title: '暂无案例', icon: 'none' })
      return
    }
    const hasAchievement = (this.data.homeOrder || []).indexOf('achievement') >= 0
    if (hasAchievement) {
      wx.pageScrollTo({ selector: '#sec-achievement', duration: 300 })
      return
    }
    // 业绩区被隐藏时才跳转：进「全部」而非第一个分类（列表页已有分类切换，
    // 让用户自己挑比替他选第一个更合理）
    this.goAllCases()
  },
  onShareAppMessage() {
    const c = this.data.company
    // 分享链接带上 companyId（平台模式）：对方设备首次打开即落到同一企业，
    // 不依赖本机粘滞。独立版恒带锁定值，无害。
    const cid = getCompanyId()
    // 转发名片埋点（targetId=0，区别于案例/服务详情的转发）。
    // 转发量是「员工愿不愿意把这张名片推出去」的直接信号——销售动力指标。
    track('share', this.data.staffId)
    // 0116：转发标题默认「姓名 · 职位 | 企业简称」（企业可在后台配置模板），
    // 字段缺失时自动收敛多余分隔符；名片还没加载出来 / 全部字段为空时用产品名兜底——
    // 一套代码多租户，**不能**写死任何具体企业名（对第二个客户就是错的）。
    const emp: any = this.data.employee || {}
    const titleText = renderShareTitle(this.data.shareTitleTemplate, {
      name: emp.name,
      title: emp.title,
      company: shareCompanyName(c),
    })
    const payload: { title: string; path: string; imageUrl?: string } = {
      title: titleText || FALLBACK_BRAND,
      path:
        '/pages/index/index?staffId=' +
        this.data.staffId +
        (cid > 0 ? '&companyId=' + cid : ''),
    }
    // 0096：后台配了分享封面就带上（必须绝对地址，微信按 5:4 裁切）；
    // 没配时不传 imageUrl，沿用微信默认的页面截图。
    if (this.data.shareCover) payload.imageUrl = this.data.shareCover
    return payload
  },
  // 左上角「我的」入口：底部 tabBar 已移除，改由 navigateTo 进入「我的」页
  goMe() {
    wx.navigateTo({ url: '/pages/employee/me/me' })
  },
  goPoster() {
    wx.navigateTo({ url: '/pages/poster/poster?staffId=' + this.data.staffId })
  },
  // 0090：头像 / 企业 Logo（无 Logo 是企业简称）点击 → 弹对应小程序码。
  // 线下出示给对方扫，路径只有一次点击；一套弹层承接两种码，不往内容流插卡片。
  onShowCode(e: any) {
    if (this.data.showCardCodeEntry === false) return
    // employee-card 用 triggerEvent('showcode', { kind }) 上报：自定义组件事件的类型
    // 在 e.detail.kind，而 e.currentTarget 是 <employee-card> 本身（没有 data-kind）。
    // 误读 dataset 会让点头像 / 点 Logo 一律落成 staff，弹的永远是「员工名片码」。
    const kind = (e && e.detail && e.detail.kind) === 'company' ? 'company' : 'staff'
    const seq = ((this as any)._codeSeq || 0) + 1
    ;(this as any)._codeSeq = seq
    const company = this.data.company as any
    const companyId = (company && (company.companyId || company.id)) || getCompanyId()
    const id = kind === 'company' ? companyId : this.data.staffId
    const cacheKey = kind + ':' + id
    // 预热已拿到链接：零请求直接出图，隐藏 <image> 也已在后台暖过图缓存
    const cached = ((this as any)._codeCache || {})[cacheKey]
    if (cached) {
      this.setData({ codeVisible: true, codeKind: kind, codeUrl: cached, codeFail: '', codeErr: '', codeLoading: false })
      return
    }
    this.setData({ codeVisible: true, codeKind: kind, codeUrl: '', codeFail: '', codeErr: '', codeLoading: true })
    const url = kind === 'company'
      ? '/api/wechat/wxacode?companyId=' + companyId
      : '/api/wechat/wxacode?staffId=' + this.data.staffId
    request<any>('GET', url).then((res: any) => {
      // 快速切换码类型 / 关闭弹层后，旧响应不得覆盖新弹层
      if ((this as any)._codeSeq !== seq) return
      // 本地存储驱动返回 /uploads/p/wxacode/*.jpg 相对路径，<image> / 保存相册
      // 必须绝对 URL（与海报页一致走 assetUrl），否则弹层恒显示「暂未能生成码」。
      const got = assetUrl(res && res.code === 0 && res.data ? res.data.url : '')
      const err = got ? '' : (res && res.msg) || '小程序码获取失败'
      if (got) {
        if (!(this as any)._codeCache) (this as any)._codeCache = {}
        ;(this as any)._codeCache[cacheKey] = got
      }
      this.setData({ codeUrl: got, codeErr: err, codeLoading: false })
      if (err) wx.showToast({ title: err.slice(0, 30), icon: 'none' })
    }).catch(() => {
      if ((this as any)._codeSeq !== seq) return
      this.setData({ codeLoading: false, codeErr: '小程序码获取失败' })
      wx.showToast({ title: '小程序码获取失败', icon: 'none' })
    })
  },
  // 0092：首屏后台预热员工码 / 企业码。微信出码一次 cache miss 要 1s+（调微信 +
  // 写对象存储 + 刷 CDN），首屏闲时提前触发后，点击弹层基本都落在后端 720h 缓存上；
  // 端上再缓存绝对 URL 并用隐藏 <image> 暖图缓存，把「等码」从秒级压到近乎即时。
  // 只缓存成功结果；失败静默，点击时仍按原链路重试并提示可读原因。
  async warmCodes() {
    if (this.data.showCardCodeEntry === false) return
    const staffId = this.data.staffId
    const company = this.data.company as any
    const companyId = (company && (company.companyId || company.id)) || getCompanyId()
    const jobs: Array<Promise<void>> = []
    if (staffId > 0) jobs.push(this.warmOneCode('staff', staffId, '/api/wechat/wxacode?staffId=' + staffId))
    if (companyId > 0) jobs.push(this.warmOneCode('company', companyId, '/api/wechat/wxacode?companyId=' + companyId))
    await Promise.all(jobs)
  },
  async warmOneCode(kind: string, id: number, url: string) {
    const key = kind + ':' + id
    if (((this as any)._codeCache || {})[key]) return
    try {
      const res: any = await request<any>('GET', url)
      const got = assetUrl(res && res.code === 0 && res.data ? res.data.url : '')
      if (!got) return
      if (!(this as any)._codeCache) (this as any)._codeCache = {}
      ;(this as any)._codeCache[key] = got
      this.setData(kind === 'company' ? { codePrefetchCompany: got } : { codePrefetchStaff: got })
    } catch {
      // 预热是纯旁路优化：失败不提示、不污染缓存，用户点击时再正式取码
    }
  },
  // 预热图加载失败：清掉这条端上缓存与隐藏载体，用户点击时走正式链路重试，
  // 不污染弹层的 codeFail（弹层未打开，不该先显示错误信息）
  onPrefetchFail(e: any) {
    const d = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const field = d.fail === 'codePrefetchCompany' ? 'codePrefetchCompany' : 'codePrefetchStaff'
    const url = d.src || ''
    const cache = (this as any)._codeCache || {}
    for (const k of Object.keys(cache)) if (cache[k] === url) delete cache[k]
    this.setData({ [field]: '' })
  },
  closeCode() {
    ;(this as any)._codeSeq = ((this as any)._codeSeq || 0) + 1
    this.setData({ codeVisible: false, codeLoading: false })
  },
  // 企业码弹窗里的企业简称可点进企业门户页（独立企业名片页）：
  // 先收起弹层，再按当前租户跳企业名片页，访客可继续看简介 / 项目 / 员工。
  goCompanyPortal() {
    const company = this.data.company as any
    const cid = (company && (company.companyId || company.id)) || getCompanyId()
    if (!(cid > 0)) return
    this.closeCode()
    wx.navigateTo({ url: '/pages/company-card/company-card?companyId=' + cid })
  },
  // 保存码图片到相册：与海报页同一套隐私授权 + 权限失败引导链路
  async saveCode() {
    const url = this.data.codeUrl
    if (!url || this.data.codeFail === url) {
      wx.showToast({ title: '请先等码生成完成', icon: 'none' })
      return
    }
    if (!(await ensurePrivacy(this))) {
      wx.showToast({ title: '需同意隐私政策才能使用', icon: 'none' })
      return
    }
    wx.getImageInfo({
      src: url,
      success: (info: any) => {
        saveImageToAlbum(info.path)
      },
      fail: () => wx.showToast({ title: '图片加载失败，请重试', icon: 'none' }),
    })
  },
})
