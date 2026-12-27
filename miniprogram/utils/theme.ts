// 小程序主题两轴：把后端下发的 (styleId, brandColorId) 翻译成页面根节点上的两层 class。
//
// 真实色值不在这里——它们随小程序版本内置在 app.wxss 的 .wc-style-* / .wc-brand-* 里。
// 端上不能动态加载 WXSS（代码是编译上传审核的），后台也绝不下发自由 CSS：
// 这里只是一份**白名单 id → class 名**的映射。
//
// 两轴的含义（见 docs/theming-two-axis-design.md）：
//   - style（整体风格）决定各模块布局 + 该风格的默认色 + 版式 token → .wc-style-<id>
//   - brandColor（品牌配色）是叠加在风格之上的纯颜色层 → .wc-brand-<id>
// 根节点同时挂两层：布局来自 style 层，颜色来自 brand 层，换色系不会顺手改掉版式。
//
// P5 起两轴**全叉乘**：任意风格 × (nil + 10 款色系) = 4 × 11 = 44 个组合都合法，
// 色系不再隶属于某个风格。app.wxss 的颜色层写在布局层之后，同为单类选择器时
// 后定义者覆盖前者，所以「墨款布局 + 海蓝色」本来就能渲染；P4 的
// normalizeSelection 把它打回 default 是唯一的阻碍，P5 已放开。
//
// 缓存（themeStorageKey(companyId)）写带前缀的两轴串 `wc2:<styleId>|<brandColorId 或 ->`。
// 扁平 templateId 与后端 template_id 兼容列均已删除（线上无存量，不做旧值零迁移）。
//
// id 集合的唯一真值在 backend/internal/mptemplate/mptemplate.go；
// miniprogram/tests/theme.spec.ts 会读 Go 源码逐项对账，任一端加款忘了同步就变红。
import { getCompanyId } from './tenant'

export const THEME_DEFAULT = 'default'
export const BRAND_PREFIX = 'brand-'

export const STYLE_IDS = ['default', 'ink', 'warm', 'teal'] as const
export const BRAND_IDS = [
  'brand-crimson', 'brand-coral', 'brand-amber', 'brand-forest',
  'brand-ocean', 'brand-indigo', 'brand-violet', 'brand-magenta',
  'brand-royal', 'brand-scarlet',
] as const
/** 4 风格 + 10 色系的白名单取值集合；44 个组合由两轴表达，不在此集合内。 */
export const THEME_IDS = [...STYLE_IDS, ...BRAND_IDS] as const

export type StyleId = (typeof STYLE_IDS)[number]
export type BrandColorId = (typeof BRAND_IDS)[number]

/**
 * 主题缓存按租户分维度：同一台设备上看 A、B 两家的名片时，
 * 各自的风格/配色不能互相覆盖——否则冷启动首屏会先套上一家的品牌色，
 * 等接口回来才跳成本家，是可见的串品牌。companyId=0 表示后端缺省租户，
 * 同样有独立的 key，不与任何具体企业混用。
 */
export function themeStorageKey(companyId: number): string {
  return 'wc_theme_id:' + companyId
}
/** 两轴缓存前缀。线上无存量，不保留旧扁平 id 的零迁移读取。 */
const CACHE_PREFIX = 'wc2:'
const CACHE_NONE = '-'

/** /api/home-layout 信封里与主题相关的两个根级字段。 */
export interface ThemePayload {
  styleId?: string | null
  brandColorId?: string | null
}

export interface ThemeSelection {
  styleId: StyleId
  brandColorId: BrandColorId | null
}

/** 未知 id / 空值一律回缺省款：连旧后端（不下发主题字段）也能正常渲染。 */
export function normalizeStyle(id?: string | null): StyleId {
  const v = String(id || '').trim()
  return (STYLE_IDS as readonly string[]).includes(v) ? (v as StyleId) : THEME_DEFAULT
}

/** 品牌色系是「可选层」：nil / 未知值都表示「用风格默认色」。 */
export function normalizeBrand(id?: string | null): BrandColorId | null {
  const v = String(id || '').trim()
  return (BRAND_IDS as readonly string[]).includes(v) ? (v as BrandColorId) : null
}

/**
 * 两轴归一：风格与色系**互相独立**，各自归一后原样保留。
 * P4 曾在这里把带色系的组合强制打回 default（树形归属），P5 后端已放开全叉乘；
 * 若还留那个分支，访客会看到「后台保存成功、真机却是标准均衡布局」这种静默失败。
 */
function normalizeSelection(styleId?: string | null, brandColorId?: string | null): ThemeSelection {
  return {
    styleId: normalizeStyle(styleId),
    brandColorId: normalizeBrand(brandColorId),
  }
}

/** 两轴 → P5 缓存串。绝不压扁成 12 个扁平 id（那会丢掉风格，44 → 12 塌缩）。 */
export function encodeCachedTheme(styleId?: string | null, brandColorId?: string | null): string {
  const sel = normalizeSelection(styleId, brandColorId)
  return `${CACHE_PREFIX}${sel.styleId}|${sel.brandColorId || CACHE_NONE}`
}

/**
 * 缓存串 → 两轴：带前缀的两轴格式按分隔符解；无前缀 / 空值 / 脏值归 default。
 * 未知风格、未知色系会各自回落，不会拼出白名单外的 class。
 */
export function decodeCachedTheme(raw?: string | null): ThemeSelection {
  const v = String(raw || '').trim()
  if (!v.startsWith(CACHE_PREFIX)) return normalizeSelection(null, null)
  const parts = v.slice(CACHE_PREFIX.length).split('|')
  const brand = parts[1] === CACHE_NONE ? null : parts[1]
  return normalizeSelection(parts[0], brand)
}

/**
 * 从 /api/home-layout 信封解析主题：只读两轴字段。
 * 两个调用点（首页 loadAll、冷启动 prefetchTheme）必须都走这里，别各自猜字段，
 * 否则「后台显示与访客所见不一致」又是一次没人报错的静默失败。
 */
export function resolveTheme(payload?: ThemePayload | null): ThemeSelection {
  return normalizeSelection(payload?.styleId, payload?.brandColorId)
}

/**
 * 生成根节点的两层 class。default 也挂 .wc-style-default（布局层每个风格都有
 * 自己的模块规则，不能靠「不挂」表示基线）；没有品牌色系时只挂 style 一层。
 */
export function themeClass(styleId?: string | null, brandColorId?: string | null): string {
  const sel = normalizeSelection(styleId, brandColorId)
  const classes = ['wc-style-' + sel.styleId]
  if (sel.brandColorId) classes.push('wc-brand-' + sel.brandColorId.slice(BRAND_PREFIX.length))
  return classes.join(' ')
}

/** 页面 onLoad 时从本租户缓存恢复上次主题（首次冷启动 / 旧后端都是 default）。 */
export function currentThemeClass(companyId?: number): string {
  let raw = ''
  try {
    // 租户值也从 Storage 读，隐私模式下会抛错——必须在 try 内取，
    // 放到默认参数里求值会让异常逃出整个函数，页面直接打不开。
    const cid = companyId === undefined ? getCompanyId() : companyId
    raw = String(wx.getStorageSync(themeStorageKey(cid)) || '')
  } catch {
    // 存储不可用（隐私模式 / 测试环境）时按缺省款渲染，不该让整页打不开
  }
  const sel = decodeCachedTheme(raw)
  return themeClass(sel.styleId, sel.brandColorId)
}

/**
 * 首页拿到 /api/home-layout 后调用：缓存本租户主题，并广播给已渲染的页面。
 *
 * 只靠 onLoad 读缓存不够——访客常从名片墙点进名片，名片墙那一页早已渲染完，
 * 若不广播就会停在默认蓝色，直到下次冷启动才统一。
 * 参数是两轴；调用方先用 resolveTheme(信封) 归一化，旧后端兼容在那里做。
 * companyId 必须显式传：写入的 key 按租户分维度，不能靠调用时的粘滞值猜——
 * 冷启动预热与首页 loadAll 都拿得到 companyId，两处要传同一个值。
 */
export function applyTheme(
  styleId?: string | null,
  brandColorId?: string | null,
  companyId?: number
): void {
  const sel = normalizeSelection(styleId, brandColorId)
  try {
    const cid = companyId === undefined ? getCompanyId() : companyId
    wx.setStorageSync(themeStorageKey(cid), encodeCachedTheme(sel.styleId, sel.brandColorId))
  } catch {
    // 缓存写失败不影响本次渲染：下面仍会广播到当前页面栈
  }
  const cls = themeClass(sel.styleId, sel.brandColorId)
  try {
    const pages = getCurrentPages()
    for (const p of pages) (p as any).setData({ themeClass: cls })
  } catch {
    // getCurrentPages 在 app 启动早期 / 单测环境可能不可用，忽略即可
  }
}

/** 每个访客页 onLoad 第一行调用：把本租户缓存里的主题 class 同步到本页面 data。 */
export function bindTheme(
  page: { setData: (d: Record<string, unknown>) => void },
  companyId?: number
): void {
  page.setData({ themeClass: currentThemeClass(companyId) })
}

// ===== 风格系统 v2 · 模块变体（第 1 期：只生成 class，不落视觉规则）=====
//
// 与两轴主题严格分离：两轴是「整页风格 + 品牌色」，变体是「单个模块的版式」。
// 公开接口下发的是**已解析的变体 map**（后端 stylepreset.ParseVariantMap 已按
// 白名单过滤一次），端上再按同一份白名单归一一次——双闸门，挡住绕过后台改库的
// 脏值拼出未知 class。白名单真值在后端 stylepreset.go，theme.spec.ts 逐项对账。
//
// 第 1 期 app.wxss 里没有 .mv-* 规则，所以即便 class 挂到根节点也不会有任何视觉
// 变化（零突变）。这是刻意的「端上先行、视觉后补」：第 2 期补上 .mv-* 规则与写入
// 口即可生效，不用再改端上解析、不用再发一次版。

export const VARIANT_MODULES = ['hero', 'profile', 'achievements', 'services', 'lead'] as const
export type VariantModule = (typeof VARIANT_MODULES)[number]

/**
 * 每个模块允许的变体白名单；键顺序即生成 class 时的稳定顺序。
 * 第 2 期收敛：只保留有现成视觉的变体（每个非 default 变体复用现有 4 套风格之一的
 * 模块版式），无差异化视觉的变体已移除。与 Go stylepreset.go 的 variants 逐项对账。
 */
export const VARIANTS: Record<VariantModule, readonly string[]> = {
  hero: ['default', 'badge', 'portrait', 'sidebar', 'magazine', 'directory', 'gallery'],
  profile: ['default', 'split', 'cover', 'compact', 'magazine', 'directory', 'gallery'],
  achievements: ['default', 'grid', 'horizontal', 'featured', 'magazine', 'directory', 'gallery'],
  services: ['default', 'icon-grid', 'list', 'cards', 'magazine', 'directory', 'gallery'],
  lead: ['default'],
}

/** 公开接口下发的变体组合形状。 */
export type VariantMap = Partial<Record<VariantModule, string>>

/**
 * 变体组合归一：只保留已知模块 + 该模块白名单内的取值，其余整项丢弃。
 * 空 map（缺省 / 后端未下发 / 脏值）→ 空对象，调用方据此不挂任何 class，零突变。
 * 返回新对象，不改动入参。
 */
export function normalizeVariants(raw?: VariantMap | Record<string, string> | null): VariantMap {
  const out: VariantMap = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const module of VARIANT_MODULES) {
    const v = (raw as Record<string, unknown>)[module]
    if (typeof v === 'string' && (VARIANTS[module] as readonly string[]).includes(v)) {
      out[module] = v
    }
  }
  return out
}

/**
 * 变体组合 → 根节点 class 串，按 VARIANT_MODULES 顺序稳定输出，形如
 * `mv-hero--sidebar mv-services--icon-grid`。空组合返回空串（不挂任何 class）。
 *
 * default 变体**不生成 class**：它的语义是「该模块沿用全局 styleId 版式」，挂一个
 * 没有 .mv-* 规则的 class 只是摆设，还可能让人误以为该模块被单独设了版式。与 Go
 * 的 ReuseStyle(default) 返回空串同一口径。
 */
export function variantClass(raw?: VariantMap | Record<string, string> | null): string {
  const m = normalizeVariants(raw)
  return VARIANT_MODULES
    .filter((module) => m[module] !== undefined && m[module] !== 'default')
    .map((module) => 'mv-' + module + '--' + m[module])
    .join(' ')
}
