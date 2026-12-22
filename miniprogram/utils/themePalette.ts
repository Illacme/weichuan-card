// Canvas 海报主色镜像表。
//
// WXSS 的 --wc-primary 按两轴定义在 app.wxss（4 风格 + 10 品牌色），但 Canvas 2D
// 读不到 CSS 变量，导出海报只能由 TS 直接给色值。这里维护一份与 app.wxss 对齐的
// 镜像，miniprogram/tests/poster_theme.spec.ts 会解析 app.wxss 逐款对账，
// 改了配色忘同步这里就会红灯；不是第二套"真值"。
//
// 优先顺序与 WXSS 级联一致：品牌色层（后定义）覆盖风格默认色层。
import { currentThemeClass, normalizeBrand, normalizeStyle } from './theme'

export const STYLE_PRIMARY: Record<string, string> = {
  default: '#1a8cff',
  ink: '#3d4b5c',
  warm: '#8f6320',
  teal: '#0f766e',
}

export const BRAND_PRIMARY: Record<string, string> = {
  'brand-crimson': '#a01f2e',
  'brand-coral': '#a33d16',
  'brand-amber': '#8a5a08',
  'brand-forest': '#12603a',
  'brand-ocean': '#0b5585',
  'brand-indigo': '#38429c',
  'brand-violet': '#612a96',
  'brand-magenta': '#8c2358',
  'brand-royal': '#0820d0',
  'brand-scarlet': '#d40c0a',
}

/** 主色向白色提亮：深色背景上的强调文字需要比主色更亮才看得清。 */
export function lightenHex(hex: string, ratio = 0.56): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!m) return hex
  return '#' + [1, 2, 3].map((i) => {
    const v = parseInt(m[i], 16)
    return Math.round(v + (255 - v) * ratio).toString(16).padStart(2, '0')
  }).join('')
}

export interface PosterPalette {
  /** 浅底上的主色（分隔线、强调文字）。 */
  primary: string
  /** 深色背景上的强调文字色（主色提亮）。 */
  accentOnDark: string
}

/** 从根节点两轴 class 解析海报配色；未知 id 各自回落，与 utils/theme.ts 同口径。 */
export function posterPalette(themeClass?: string | null): PosterPalette {
  const cls = String(themeClass || '')
  const style = normalizeStyle((/(?:^|\s)wc-style-([\w-]+)/.exec(cls) || [])[1])
  const brand = normalizeBrand('brand-' + ((/(?:^|\s)wc-brand-([\w-]+)/.exec(cls) || [])[1] || ''))
  const primary = (brand && BRAND_PRIMARY[brand]) || STYLE_PRIMARY[style] || STYLE_PRIMARY.default
  return { primary, accentOnDark: lightenHex(primary) }
}

/** 读取本租户当前缓存主题，供海报绘制即时取色（主题广播后无需重进页面）。 */
export function currentPosterPalette(): PosterPalette {
  return posterPalette(currentThemeClass())
}
