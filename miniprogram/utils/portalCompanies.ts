// 平台版门户可见企业列表：门户首页与「我的」企业切换组件共用同一份分页缓存。
//
// 两处消费 /api/public/portal-companies?q=&page=&size=...（范围由后台
// portal_company_scope 决定，强制 status=enabled），页面不做任何二次范围过滤。
// 缓存按 (公开缓存版本 cv, q, industry, page, size) 作键：后台改白名单 / 企业启用状态 /
// 公司信息（含门户行业标签）/ 点「立即刷新缓存」时 cv 自动递增，缓存随之失效；同会话
// 从门户进名片墙、再进「我的」点切换，相同查询直接命中，不会重复请求。请求层已为这条
// GET 自动附加 ?cv=N，可安全开启 CDN 缓存。
import { request, assetUrl } from './request'
import { logoPlaceholderLines } from './logoLines'

// 门户无 LOGO 简称占位：88rpx 盒宽 / 26rpx 字号，一行最多 3 字
export const portalLogoLines = (name: string): string[] => logoPlaceholderLines(name, 3)
export { logoPlaceholderLines }

export interface PortalCompany {
  id: number
  name: string
  shortName: string
  logo: string
  /** 平台门户卡片·行业标签（0117）：企业后台自行配置，空串 = 不展示 */
  industry?: string
  /** 平台门户卡片·一句话简介（0117）：空串 = 不展示 */
  tagline?: string
  /** 平台门户卡片·区域/地址（0117）：空串 = 不展示 */
  address?: string
}

export interface PortalCompaniesPage {
  list: PortalCompany[]
  total: number
  page: number
  size: number
  hasMore: boolean
  /** 当前门户范围出现过的非空行业标签（0118）：服务端已去重并排序，空数组=无行业可筛 */
  industries: string[]
}

export const PORTAL_PAGE_SIZE = 50
const MAX_CACHE_ENTRIES = 24

let cacheCv = 0
let cache = new Map<string, PortalCompaniesPage>()

function cacheVersion(): number {
  const app = typeof getApp === 'function' ? (getApp() as any) : null
  const v = app && app.globalData && app.globalData.publicCacheVersion
  return typeof v === 'number' && v > 0 ? v : 1
}

// 0118：缓存键必须带 industry——否则切换行业胶囊会命中其它行业的缓存页；
// 大小写 / 首尾空白归一与服务端筛选口径一致（大小写不敏感、去空白）。
function cacheKey(q: string, industry: string, page: number, size: number): string {
  return `${q}|${industry.trim().toLowerCase()}|${page}|${size}`
}

// 命中返回分页结果，未命中返回 null，便于调用方区分「无缓存」与「空结果」
export function cachedPortalCompaniesPage(
  opts: { q?: string; industry?: string; page?: number; size?: number } = {},
): PortalCompaniesPage | null {
  if (cacheCv !== cacheVersion()) return null
  const key = cacheKey(
    (opts.q || '').trim().toLowerCase(),
    opts.industry || '',
    opts.page || 1,
    opts.size || PORTAL_PAGE_SIZE,
  )
  return cache.get(key) || null
}

export function clearPortalCompaniesCache(): void {
  cacheCv = 0
  cache.clear()
}

export async function fetchPortalCompaniesPage(
  opts: { q?: string; industry?: string; page?: number; size?: number; force?: boolean } = {},
): Promise<PortalCompaniesPage> {
  const cv = cacheVersion()
  const q = (opts.q || '').trim()
  const industry = (opts.industry || '').trim()
  const page = Math.max(1, Number(opts.page) || 1)
  const size = Math.max(1, Number(opts.size) || PORTAL_PAGE_SIZE)
  const key = cacheKey(q.toLowerCase(), industry, page, size)
  if (cacheCv !== cv) {
    cacheCv = cv
    cache.clear()
  }
  if (!opts.force) {
    const hit = cache.get(key)
    if (hit) return hit
  }
  let path = `/api/public/portal-companies?page=${page}&size=${size}`
  if (q) path += '&q=' + encodeURIComponent(q)
  if (industry) path += '&industry=' + encodeURIComponent(industry)
  const r: any = await request('GET', path)
  if (!r || r.code !== 0 || !Array.isArray(r.data)) {
    throw new Error('portal companies unavailable')
  }
  const result: PortalCompaniesPage = {
    // 0117 三项做一次兜底：老后端没有这三个字段，统一成空串让 WXML 的 wx:if 判断稳定
    list: r.data.map((c: PortalCompany) => ({
      ...c,
      logo: assetUrl(c.logo),
      industry: String(c.industry || ''),
      tagline: String(c.tagline || ''),
      address: String(c.address || ''),
    })),
    total: Number(r.total) || 0,
    page: Number(r.page) || page,
    size: Number(r.size) || size,
    hasMore: Boolean(r.hasMore),
    // 老后端没有 industries 字段时按空数组处理（不渲染行业胶囊）
    industries: Array.isArray(r.industries)
      ? r.industries.map((v: any) => String(v || '').trim()).filter(Boolean)
      : [],
  }
  // 有界缓存：用户连续输入不同关键词时只保留最近 24 页，避免无界增长
  cache.delete(key)
  cache.set(key, result)
  if (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  return result
}
