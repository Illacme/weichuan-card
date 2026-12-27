// 平台版门户可见企业列表：门户首页与「我的」企业切换组件共用同一份分页缓存。
//
// 两处消费 /api/public/portal-companies?q=&page=&size=...（范围由后台
// portal_company_scope 决定，强制 status=enabled），页面不做任何二次范围过滤。
// 缓存按 (公开缓存版本 cv, q, page, size) 作键：后台改白名单 / 企业启用状态 /
// 点「立即刷新缓存」时 cv 自动递增，缓存随之失效；同会话从门户进名片墙、再进
// 「我的」点切换，相同查询直接命中，不会重复请求。请求层已为这条 GET 自动附加
// ?cv=N，可安全开启 CDN 缓存。
import { request, assetUrl } from './request'

export interface PortalCompany {
  id: number
  name: string
  shortName: string
  logo: string
}

export interface PortalCompaniesPage {
  list: PortalCompany[]
  total: number
  page: number
  size: number
  hasMore: boolean
}

export const PORTAL_PAGE_SIZE = 50
const MAX_CACHE_ENTRIES = 24

// 无 LOGO 简称占位的统一分行规则（88rpx 盒宽 / 26rpx 字号，一行最多 3 字，盒内最多两行）：
//   ≤3 字：一行（3 字 78rpx 恰好放下）；
//   ≥4 字：两行尽量均分、每行最多 3 字 —— 4→2+2、5→3+2、6→3+3；
//   >6 字：首行 3 字 + 次行 2 字加省略号（放不下的字明确截断，不静默溢出）。
// 依赖浏览器按字宽自动折行会让 4 字填成 3+1、5 字填成 3+2 却各行不齐，
// 且各机型字宽略有差异；这里用一条公式显式分行，任何字数、任何设备同一规则居中。
export function portalLogoLines(name: string): string[] {
  const chars = Array.from((name || '').trim())
  const n = chars.length
  if (n <= 3) return n ? [chars.join('')] : []
  const first = Math.min(3, Math.ceil(n / 2))
  const head = chars.slice(0, first).join('')
  const rest = chars.slice(first)
  if (rest.length <= 3) return [head, rest.join('')]
  return [head, rest.slice(0, 2).join('') + '…']
}

let cacheCv = 0
let cache = new Map<string, PortalCompaniesPage>()

function cacheVersion(): number {
  const app = typeof getApp === 'function' ? (getApp() as any) : null
  const v = app && app.globalData && app.globalData.publicCacheVersion
  return typeof v === 'number' && v > 0 ? v : 1
}

function cacheKey(q: string, page: number, size: number): string {
  return `${q}|${page}|${size}`
}

// 命中返回分页结果，未命中返回 null，便于调用方区分「无缓存」与「空结果」
export function cachedPortalCompaniesPage(
  opts: { q?: string; page?: number; size?: number } = {},
): PortalCompaniesPage | null {
  if (cacheCv !== cacheVersion()) return null
  const key = cacheKey((opts.q || '').trim().toLowerCase(), opts.page || 1, opts.size || PORTAL_PAGE_SIZE)
  return cache.get(key) || null
}

export function clearPortalCompaniesCache(): void {
  cacheCv = 0
  cache.clear()
}

export async function fetchPortalCompaniesPage(
  opts: { q?: string; page?: number; size?: number; force?: boolean } = {},
): Promise<PortalCompaniesPage> {
  const cv = cacheVersion()
  const q = (opts.q || '').trim()
  const page = Math.max(1, Number(opts.page) || 1)
  const size = Math.max(1, Number(opts.size) || PORTAL_PAGE_SIZE)
  const key = cacheKey(q.toLowerCase(), page, size)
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
  const r: any = await request('GET', path)
  if (!r || r.code !== 0 || !Array.isArray(r.data)) {
    throw new Error('portal companies unavailable')
  }
  const result: PortalCompaniesPage = {
    list: r.data.map((c: PortalCompany) => ({ ...c, logo: assetUrl(c.logo) })),
    total: Number(r.total) || 0,
    page: Number(r.page) || page,
    size: Number(r.size) || size,
    hasMore: Boolean(r.hasMore),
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
