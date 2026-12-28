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
  // 展示信息显隐与背景反白都插在 </style> 前，压过风格层注入的布局/颜色规则。
  const extras = [bgUrl ? cardBgCss(input.cardBgMask ?? 40) : '', fieldsCss(input.fields)]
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
