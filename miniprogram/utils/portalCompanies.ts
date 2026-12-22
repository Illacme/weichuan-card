// 平台版门户可见企业列表：门户首页与「我的」企业切换组件共用同一份数据缓存。
//
// 两处消费的是同一个公开接口 /api/public/portal-companies（范围由后台
// portal_company_scope 决定，强制 status=enabled），页面不做任何二次范围过滤。
// 缓存按公开缓存版本号 cv 作键：后台改白名单 / 企业启用状态 / 点「立即刷新缓存」
// 时 cv 自动递增，缓存随之失效；同一会话从门户进名片墙、再进「我的」点切换，
// 不会重复请求。请求层已为这条 GET 自动附加 ?cv=N，可安全开启 CDN 缓存。
import { request, assetUrl } from './request'

export interface PortalCompany {
  id: number
  name: string
  shortName: string
  logo: string
}

let cacheCv = 0
let cacheList: PortalCompany[] | null = null

function cacheVersion(): number {
  const app = typeof getApp === 'function' ? (getApp() as any) : null
  const v = app && app.globalData && app.globalData.publicCacheVersion
  return typeof v === 'number' && v > 0 ? v : 1
}

// 命中返回数组（含合法空数组），未命中返回 null，便于调用方区分「没缓存」与「空白名单」
export function cachedPortalCompanies(): PortalCompany[] | null {
  return cacheCv === cacheVersion() ? cacheList : null
}

export function clearPortalCompaniesCache(): void {
  cacheCv = 0
  cacheList = null
}

export async function fetchPortalCompanies(force = false): Promise<PortalCompany[]> {
  const cv = cacheVersion()
  if (!force && cacheCv === cv && cacheList !== null) return cacheList
  const r: any = await request('GET', '/api/public/portal-companies')
  const list = r && r.code === 0 && Array.isArray(r.data) ? r.data : null
  if (!list) throw new Error('portal companies unavailable')
  const companies: PortalCompany[] = list.map((c: PortalCompany) => ({
    ...c,
    logo: assetUrl(c.logo),
  }))
  cacheCv = cv
  cacheList = companies
  return companies
}
