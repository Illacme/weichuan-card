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

export interface LivePreviewInput {
  styleId: string
  brandColorId: string | null
  /** 非 default 覆盖项；缺省 / 空 = 全部跟随整体风格 */
  variants?: Record<string, string> | null
  /** Vite 的 BASE_URL，用于把哨兵素材路径拼成可访问 URL */
  baseUrl?: string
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
  return livePreview.template
    .split(MARK_TOKENS).join(tokenCss(combo))
    .split(MARK_HEIGHT).join(String(height))
    .split(MARK_LAYOUT).join(layout)
    .split(MARK_VARIANTS).join(variantCssFor(rootClass))
    .split(MARK_ROOT_CLASS).join(rootClass)
    .split(MARK_ASSET).join(assetBase)
}

/** 该风格画布高度，供 iframe 设定固定高度配合 zoom 缩放。 */
export function liveCanvasHeight(styleId: string): number {
  return canvasByStyle[styleId] ?? canvasByStyle.default ?? 2341
}
