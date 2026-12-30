/**
 * 模块变体实时预览（风格系统 v2 第 2 期 · 设计 §14.6）。
 *
 * 静态 PNG 只按「风格 × 色系」出图、作预设封面；模块变体不叉乘出图，改在
 * 浏览器里实时拼装同一份 HTML 骨架渲染。三样真值全部来自出图脚本的导出物，
 * 前端不另写第二套版式：
 *   - live-preview.json.template：与静态出图共用同一份 HTML 模板（骨架 / 基础 CSS /
 *     占位文案 / 素材都定死，运行时只留哨兵标记）；
 *   - manifest.comboTokens + layouts：token 与风格布局快照（读自 app.wxss）；
 *   - live-preview.json.variantCss：从 app.wxss 的 .mv-* 规则原文转 px 导出。
 *
 * 本文件只做「替换标记 + 拼 class」，不含任何视觉规则。改了 app.wxss 却没重导出，
 * theme.spec.ts 的快照对账会判红，不会让预览悄悄停在旧版式。
 */
import livePreview from '@/assets/theme-previews/live-preview.json'
import previewManifest from '@/assets/theme-previews/manifest.json'

const MARK_TOKENS = '__WC_TOKENS__'
const MARK_HEIGHT = '__WC_HEIGHT__'
const MARK_LAYOUT = '__WC_LAYOUT__'
const MARK_VARIANTS = '__WC_VARIANTS__'
const MARK_ROOT_CLASS = '__WC_ROOT_CLASS__'
const MARK_ASSET = '__WC_ASSET__'

const variantCss = livePreview.variantCss as Record<string, string>
const canvasByStyle = previewManifest.canvasByStyle as Record<string, number>
const comboTokens = previewManifest.comboTokens as Record<string, Record<string, string>>
const layouts = previewManifest.layouts as Record<string, string>

/** 与出图脚本 to_css_value 同规则：1rpx = 0.5px，色值 / rgb 三元组原样。 */
export function rpxToPx(value: string): string {
  return value.replace(/(\d+(?:\.\d+)?)rpx/g, (_m, n: string) => `${parseFloat(n) * 0.5}px`)
}

/** 组合键，与 MpTheme.comboId 一致（风格 × 色系，缺省色系落 default）。 */
export function comboId(styleId: string, brandColorId: string | null): string {
  return `${styleId}--${brandColorId || 'default'}`
}

// 与端上 theme.ts 的 VARIANT_MODULES 同序，class 串稳定、不随对象键顺序漂移。
const VARIANT_MODULES = ['hero', 'profile', 'achievements', 'services', 'lead'] as const

/**
 * 变体组合 → 根节点 class 串。只收录「非 default 且脚本导出了 .mv-* 规则」的项：
 * 没有规则的 class 挂上去也是摆设，还可能让人误以为该模块被单独设了版式。
 * 按模块固定顺序输出，与端上 variantClass 同口径。
 */
export function variantClassFor(variants: Record<string, string> | null | undefined): string {
  if (!variants || typeof variants !== 'object') return ''
  return VARIANT_MODULES
    .filter((m) => variants[m] && variants[m] !== 'default' && variantCss[`mv-${m}--${variants[m]}`])
    .map((m) => `mv-${m}--${variants[m]}`)
    .join(' ')
}

/** 把组合 token 转成可注入的 CSS 变量声明（含 rpx→px），顺序稳定。 */
export function tokenCss(combo: string): string {
  const tok = comboTokens[combo]
  if (!tok) return ''
  return Object.keys(tok)
    .map((k) => `    ${k}: ${rpxToPx(tok[k])};`)
    .join('\n')
}

/** 当前生效的变体规则（按 class 顺序拼接），插在 </style> 前覆盖风格布局。 */
export function variantCssFor(rootClass: string): string {
  return rootClass
    .split(' ')
    .filter(Boolean)
    .map((cls) => variantCss[cls] || '')
    .filter(Boolean)
    .join('\n  ')
}

export interface LivePreviewFields {
  /** 0095 展示信息：缺省/true = 显示，false = 隐藏（与真机 /api/home-layout 同一组字段） */
  showCompanyNameOnCard?: boolean
  showCaseButton?: boolean
  showContactPhone?: boolean
  showContactLandline?: boolean
  showContactEmail?: boolean
  showContactAddress?: boolean
}

export interface LivePreviewInput {
  styleId: string
  brandColorId: string | null
  /** 非 default 覆盖项；缺省 / 空 = 全部跟随整体风格 */
  variants?: Record<string, string> | null
  /** Vite 的 BASE_URL，用于把哨兵素材路径拼成可访问 URL */
  baseUrl?: string
  /** 0095 名片卡背景图（空/缺省 = 白底卡片，与存量默认一致） */
  cardBgImage?: string
  /** 0095 名片卡背景遮罩浓度 0~100，缺省 40 */
  cardBgMask?: number
  /** 0095 展示信息显隐；缺省全部显示（与旧后端 / 存量默认一致） */
  fields?: LivePreviewFields | null
  /**
   * 「内容与展示」页的版式项（LOGO 档位、公司简介字号/行数、板块显隐/标题/顺序、
   * 分类与精选数量、裁切比例）。全部缺省 = 与静态出图模板完全一致（零突变），
   * 只有「内容与展示」页传它；外观风格页的变体预览不传，行为不变。
   */
  layout?: LivePreviewLayout | null
}

export interface LivePreviewLayout {
  /** LOGO 位置：left / center / right / hidden（hidden = 不显示 LOGO） */
  logoAlign?: string
  /** LOGO 大小：small / medium / large（对应 slot 55×18 / 75×22 / 95×26 px） */
  logoSize?: string
  /** 公司名称字号档：large / medium / small / hidden */
  companyNameScale?: string
  /** 简介文字字号档：large / medium / small / hidden */
  introFontScale?: string
  /** 简介最多显示行数 0~8；0 = 不限制 */
  introClamp?: number
  /** 公司简介整块显隐（封面 + 视频 + 文字） */
  showProfileBlock?: boolean
  /** 业务服务整块显隐 */
  showServiceBlock?: boolean
  /** 0108 名片卡下方「生成名片海报」卡片显隐；缺省/true = 显示，false = 隐藏 */
  showPosterCard?: boolean
  /** 业绩板块标题右侧「更多案例」入口显隐 */
  showMoreCases?: boolean
  /** 三个板块标题：显示开关 + 自定义名（空串 = 默认名） */
  showIntroTitle?: boolean
  showAchievementTitle?: boolean
  showServiceTitle?: boolean
  introTitle?: string
  achievementTitle?: string
  serviceTitle?: string
  /** 板块顺序（只认首项 service = 业务服务在前；其余按默认业绩在前） */
  order?: string[]
  /** 业绩分类墙最多显示数量 0~20；0 = 隐藏分类墙 */
  categoryLimit?: number
  /** 精选案例每页并排张数 0~3；0 = 隐藏精选区 */
  featuredCount?: number
  /** 精选案例裁切比例：none / 16:9 / 4:3 / 2:1 / 1:1 */
  featuredRatio?: string
}

/**
 * 展示信息显隐注入 CSS：与真机 employee-card/index.wxml 的 v-if 同语义——
 * 隐藏的是节点本身（列塌陷后另一列自动占满），不是留一块空位。
 * 实时模板的联系表结构：左列 .ec-col（手机 + 副号）、右列 .ec-col-r（座机第一行 / 邮箱第二行）。
 */
function fieldsCss(f: LivePreviewFields | null | undefined): string {
  if (!f) return ''
  const hidePhone = f.showContactPhone === false
  const hideLandline = f.showContactLandline === false
  const hideEmail = f.showContactEmail === false
  const hideAddr = f.showContactAddress === false
  const hideCname = f.showCompanyNameOnCard === false
  const hideCase = f.showCaseButton === false
  const out: string[] = []
  if (hidePhone) out.push('.card.emp-card .ec-contact .ec-col:not(.ec-col-r){display:none;}')
  if (hideLandline) out.push('.card.emp-card .ec-contact .ec-col-r .ec-line:first-child{display:none;}')
  if (hideEmail) out.push('.card.emp-card .ec-contact .ec-col-r .ec-line:last-child{display:none;}')
  if (hidePhone && hideLandline && hideEmail) out.push('.card.emp-card .ec-rows{display:none;}')
  if (hideAddr) out.push('.card.emp-card .ec-addr{display:none;}')
  if (hideCname) out.push('.card.emp-card .ec-cname{display:none;}')
  if (hideCase) out.push('.card.emp-card .case-btn{display:none;}')
  if (hideCname && hideCase) out.push('.card.emp-card .ec-line3{display:none;}')
  // 只剩「查看案例」时贴右缘：真机靠 .ec-line3--no-cname 的 justify-content:flex-end
  if (hideCname && !hideCase) out.push('.card.emp-card .ec-line3{justify-content:flex-end;}')
  return out.join('\n  ')
}

/**
 * 名片卡背景注入 CSS：与 miniprogram/app.wxss 末尾 .emp-card.has-bg 规则同源
 * （rpx→px 手工换算，这里只有 4rpx/8rpx 两处衬底圆角内边距）。
 * 卡片内容在模板里是 .ec-head / .ec-rows，::before 做遮罩、内容层 z-index 抬到 1。
 */
function cardBgCss(mask: number): string {
  const m = Math.max(0, Math.min(100, mask)) / 100
  return [
    '.card.emp-card.has-bg{position:relative;overflow:hidden;background-size:cover;background-position:center;}',
    `.card.emp-card.has-bg::before{content:"";position:absolute;left:0;top:0;right:0;bottom:0;background:rgba(0,0,0,${m});}`,
    '.card.emp-card.has-bg > *{position:relative;z-index:1;}',
    '.card.emp-card.has-bg .ec-name,.card.emp-card.has-bg .ec-cname,.card.emp-card.has-bg .ec-val{color:#fff;}',
    '.card.emp-card.has-bg .ec-title,.card.emp-card.has-bg .ec-addr{color:rgba(255,255,255,.82);}',
    '.card.emp-card.has-bg .ec-label{color:rgba(255,255,255,.72);}',
    '.card.emp-card.has-bg .ec-rows-line{background:linear-gradient(90deg,rgba(255,255,255,.92) 0,rgba(255,255,255,.92) 34%,rgba(255,255,255,.3) 34%,rgba(255,255,255,.3) 100%);}',
    '.card.emp-card.has-bg .case-btn{color:#fff;background:rgba(255,255,255,.18);border-color:rgba(255,255,255,.5);}',
    '.card.emp-card.has-bg .case-arrow{color:#fff;}',
    '.card.emp-card.has-bg .logo-ph{background:rgba(255,255,255,.92);color:#333;border-radius:4px;padding:2px;}',
  ].join('\n  ')
}

// ===== 「内容与展示」页版式注入（实时预览） =====
// 与真机 app.wxss 的尺寸/文案同源（rpx→px 按 1:2），模板本身不动，全部靠：
//   ① 精确字符串替换（标题改名、板块换序、封面左上角「公司简介」标题）
//   ② 末尾追加 CSS（显隐 / 字号 / LOGO 档位 / 行数 / 裁切比例）
// 之所以不改 live-preview.json：那份模板是 gen_theme_previews.py 的导出物，
// 改它会让静态出图与实时预览脱节（theme.spec 快照对账也会红）。

/** 标题文本进 HTML 前转义，避免自定义标题里的 < > & 破坏预览结构 */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

// LOGO 区块尺寸（与 HomeLayout.vue 的 .lp-slot-* 及真机 110/150/190 rpx 同源）
const LOGO_SLOT: Record<string, [number, number]> = {
  small: [55, 18],
  medium: [75, 22],
  large: [95, 26],
}

// 公司名称字号（px）：default / warm 基线 36rpx，ink / teal 基线 30rpx；
// 中/小档见 app.wxss 的 .company-name-size-* 与 ink/teal 覆盖（30/24 与 26/22 rpx）。
const COMPANY_NAME_SIZES: Record<string, Record<string, number>> = {
  default: { large: 18, medium: 15, small: 12 },
  warm: { large: 18, medium: 15, small: 12 },
  ink: { large: 15, medium: 13, small: 11 },
  teal: { large: 15, medium: 13, small: 11 },
}

// 简介文字三档字号（px）：30 / 26 / 22 rpx
const INTRO_SIZES: Record<string, number> = { large: 15, medium: 13, small: 11 }

// 精选案例裁切比例 → CSS aspect-ratio
const FEATURED_RATIOS: Record<string, string> = {
  '16:9': '16 / 9',
  '4:3': '4 / 3',
  '2:1': '2 / 1',
  '1:1': '1 / 1',
}

/**
 * 版式项对应的注入 CSS。选择器统一带 `.phone` 前缀（0,3,0 起）并追加在 </style> 前，
 * 确保压过风格布局层（如 `.mp-profile .company-name{font-size:15px}`）。
 */
function layoutCss(layout: LivePreviewLayout, styleId: string): string {
  const out: string[] = []
  // LOGO：hidden 整块隐藏（与真机 wx:if 同步）；否则按大小给 slot 尺寸，按位置在 slot 内对齐
  if (layout.logoAlign) {
    if (layout.logoAlign === 'hidden') {
      out.push('.card.emp-card .logo-ph{display:none;}')
    } else {
      const sizeKey = layout.logoSize && LOGO_SLOT[layout.logoSize] ? layout.logoSize : 'medium'
      const [w, h] = LOGO_SLOT[sizeKey]
      const justify =
        layout.logoAlign === 'left' ? 'flex-start' : layout.logoAlign === 'right' ? 'flex-end' : 'center'
      out.push(
        `.card.emp-card .logo-ph{width:${w}px;height:${h}px;padding:0 4px;justify-content:${justify};}`
      )
    }
  }
  // 公司简介标题（叠在封面图左上角，与 app.wxss 的 .company-video .cv-title 同值）
  if (layout.showIntroTitle !== false) {
    out.push(
      '.phone .mp-profile .cv-title{position:absolute;top:12px;left:12px;z-index:2;color:#fff;font-size:16px;font-weight:600;text-shadow:0 1px 5px rgba(0,0,0,.35);}'
    )
  }
  // 公司名称：hidden 连分隔线一起收起（与真机 block wx:if 同步）；否则按档位改字号
  if (layout.companyNameScale === 'hidden') {
    out.push('.phone .mp-profile .pf-text .company-name,.phone .mp-profile .pf-text .company-name-line{display:none;}')
  } else if (layout.companyNameScale) {
    const sizes = COMPANY_NAME_SIZES[styleId] || COMPANY_NAME_SIZES.default
    const px = sizes[layout.companyNameScale] ?? sizes.large
    out.push(`.phone .mp-profile .pf-text .company-name{font-size:${px}px;}`)
  }
  // 简介文字：hidden 移除节点；否则改字号；行数上限用 -webkit-line-clamp 折叠
  if (layout.introFontScale === 'hidden') {
    out.push('.phone .mp-profile .pf-text .intro{display:none;}')
  } else if (layout.introFontScale) {
    const px = INTRO_SIZES[layout.introFontScale] ?? INTRO_SIZES.large
    out.push(`.phone .mp-profile .pf-text .intro{font-size:${px}px;}`)
  }
  const clamp = Math.max(0, Math.min(8, Math.floor(layout.introClamp ?? 0)))
  if (clamp > 0 && layout.introFontScale !== 'hidden') {
    out.push(
      `.phone .mp-profile .pf-text .intro{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${clamp};overflow:hidden;}`
    )
  }
  // 板块整块显隐
  if (layout.showProfileBlock === false) out.push('.phone .mp-profile{display:none;}')
  if (layout.showServiceBlock === false) out.push('.phone .mp-services{display:none;}')
  if (layout.showPosterCard === false) out.push('.phone .mp-poster-entry{display:none;}')
  if (layout.showMoreCases === false) out.push('.phone .mp-achievements .sec-more{display:none;}')
  // 板块标题隐藏（只收标题与装饰线，内容照常显示；「更多案例」单独由 showMoreCases 管）
  if (layout.showAchievementTitle === false) {
    out.push('.phone .mp-achievements .sec-title,.phone .mp-achievements .sec-line{display:none;}')
  }
  if (layout.showServiceTitle === false) {
    out.push('.phone .mp-services .sec-title,.phone .mp-services .sec-line{display:none;}')
  }
  // 业绩分类墙数量（模板 8 个占位分类；0 = 隐藏整块）
  const catLimit = Math.max(0, Math.min(20, Math.floor(layout.categoryLimit ?? 8)))
  if (catLimit === 0) {
    out.push('.phone .mp-achievements .cat-grid{display:none;}')
  } else if (catLimit < 8) {
    out.push(`.phone .mp-achievements .cat-grid .cat-item:nth-child(n+${catLimit + 1}){display:none;}`)
  }
  // 精选案例数量（模板 2 个占位；0 = 隐藏整块，1 = 只留第一张，2/3 模板本身就放得下）
  const featCount = Math.max(0, Math.min(3, Math.floor(layout.featuredCount ?? 2)))
  if (featCount === 0) {
    out.push('.phone .mp-achievements .featured{display:none;}')
  } else if (featCount === 1) {
    out.push('.phone .mp-achievements .featured .feat-item:nth-child(n+2){display:none;}')
  }
  // 精选案例裁切比例：覆盖布局层的固定高度，改用 aspect-ratio + object-fit:cover
  const ratio = layout.featuredRatio && FEATURED_RATIOS[layout.featuredRatio]
  if (ratio) {
    out.push(
      `.phone .mp-achievements .feat-cover{height:auto;aspect-ratio:${ratio};object-fit:cover;}`
    )
  }
  return out.join('\n  ')
}

/** 板块换序：业务服务在前时把 .mp-services 整块挪到 .mp-achievements 之前 */
function reorderBlocks(html: string, order: string[] | undefined): string {
  if (!order || order[0] !== 'service') return html
  const achStart = html.indexOf('<div class="section mp-achievements"')
  const svcStart = html.indexOf('<div class="section mp-services"')
  const musicStart = html.indexOf('<span class="music">')
  if (achStart < 0 || svcStart < 0 || musicStart < 0 || svcStart <= achStart) return html
  return (
    html.slice(0, achStart) +
    html.slice(svcStart, musicStart) +
    html.slice(achStart, svcStart) +
    html.slice(musicStart)
  )
}

/**
 * 拼出可塞进 iframe srcdoc 的完整 HTML。标记只替换一次，未替换即视为数据缺失
 * （返回串里残留哨兵会被测试抓到），不静默显示半截预览。
 */
export function buildLivePreviewHtml(input: LivePreviewInput): string {
  const combo = comboId(input.styleId, input.brandColorId)
  const rootClass = variantClassFor(input.variants)
  const height = canvasByStyle[input.styleId] ?? canvasByStyle.default ?? 2341
  const layout = layouts[input.styleId] ?? layouts.default ?? ''
  // baseUrl 以 / 结尾（Vite BASE_URL 形如 "/" 或 "/sub/"）；去掉重复斜杠但
  // 不破坏 "https://" 协议——只规整拼接处这一个斜杠即可。
  const base = (input.baseUrl ?? '/').replace(/\/+$/, '')
  const assetBase = `${base}/theme-previews/assets`
  // 模板原样替换标记即可：它是一张 375px 定宽、固定高、overflow:hidden 的
  // 完整手机画布（底栏 position:absolute 贴底）。iframe 外层用 CSS zoom 等比
  // 缩放到预览窗口宽度，所有比例与定位关系保持不变，不在这里改结构。
  let html = livePreview.template
    .split(MARK_TOKENS).join(tokenCss(combo))
    .split(MARK_HEIGHT).join(String(height))
    .split(MARK_LAYOUT).join(layout)
    .split(MARK_VARIANTS).join(variantCssFor(rootClass))
    .split(MARK_ROOT_CLASS).join(rootClass)
    .split(MARK_ASSET).join(assetBase)
  // 0095：名片卡背景（空串 = 不注入，保持白底卡片）。相对路径按部署基址补全，
  // 绝对 URL 原样使用。has-bg 同时驱动反白 CSS（见 cardBgCss）。
  const rawBg = (input.cardBgImage || '').trim()
  const bgUrl = rawBg && !/^https?:\/\//i.test(rawBg)
    ? `${base}${rawBg.charAt(0) === '/' ? '' : '/'}${rawBg}`
    : rawBg
  if (bgUrl) {
    html = html.replace(
      'class="card emp-card"',
      `class="card emp-card has-bg" style="background-image:url('${bgUrl}')"`
    )
  }
  // 「内容与展示」页版式项：先改结构（标题改名 / 封面标题 / 板块换序），再补 CSS。
  const lay = input.layout || null
  if (lay) {
    html = reorderBlocks(html, lay.order)
    // 业绩 / 服务标题改名（空串保留模板默认名）
    const achTitle = (lay.achievementTitle || '').trim()
    if (achTitle) {
      html = html.replace(
        '<span class="sec-title">经典业绩</span>',
        `<span class="sec-title">${escapeHtml(achTitle)}</span>`
      )
    }
    const svcTitle = (lay.serviceTitle || '').trim()
    if (svcTitle) {
      html = html.replace(
        '<span class="sec-title">业务服务</span>',
        `<span class="sec-title">${escapeHtml(svcTitle)}</span>`
      )
    }
    // 公司简介标题叠在封面图左上角（真机 company-video 的 .cv-title）：显示时才注入节点，
    // 隐藏时连节点都没有（与真机 wx:if 同语义，不留空位）
    if (lay.showIntroTitle !== false) {
      const introTitle = (lay.introTitle || '').trim() || '公司简介'
      html = html.replace(
        '<div class="cover-shade"></div>',
        `<div class="cover-shade"></div>\n        <div class="cv-title">${escapeHtml(introTitle)}</div>`
      )
    }
  }
  // 展示信息显隐与背景反白都插在 </style> 前，压过风格层注入的布局/颜色规则。
  const extras = [
    bgUrl ? cardBgCss(input.cardBgMask ?? 40) : '',
    fieldsCss(input.fields),
    lay ? layoutCss(lay, input.styleId) : '',
  ]
    .filter(Boolean)
    .join('\n  ')
  if (extras) {
    html = html.replace('</style>', `\n  ${extras}\n</style>`)
  }
  return html
}

/** 该风格画布高度，供 iframe 设定固定高度配合 zoom 缩放。 */
export function liveCanvasHeight(styleId: string): number {
  return canvasByStyle[styleId] ?? canvasByStyle.default ?? 2341
}
