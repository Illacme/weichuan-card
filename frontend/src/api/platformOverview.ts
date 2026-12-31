import type { AxiosRequestConfig } from 'axios'
import http from './request'

// 平台超管跨企业运营看板（只读，仅平台超管）。
// 一次返回全部企业在同一区间内的运营指标与静态档案；口径见 docs/openapi.yaml
// 的 /api/admin/platform/overview 与后端 handler/platform_overview.go。

/** 一家企业的运营指标 + 静态档案（员工 / 管理员 / 存储 / 授权）。 */
export interface PlatformOverviewCompany {
  companyId: number
  name: string
  shortName: string
  /** enabled | disabled */
  status: string
  /** platform | independent（空值已由后端归一为 platform） */
  mpMode: string
  employees: number
  admins: number
  /** 区间内访问过该企业员工的独立匿名访客数（跨员工去重）。 */
  visitors: number
  /** 区间内提交的线索条数（含各状态）。 */
  leads: number
  /** 区间线索中当前状态为 won / lost 的条数。 */
  won: number
  lost: number
  /** 线索 / 访客（分母为 0 回 0）。 */
  leadRate: number
  /** 成交 / 线索（分母为 0 回 0）。 */
  wonRate: number
  /** 累计上传字节数（与「企业管理」同口径，不是磁盘真实占用）。 */
  storageBytes: number
  /** 独立版小程序凭据是否成对配齐。 */
  wxConfigured: boolean
  licenseExists: boolean
  licenseEdition: string
  licenseSeats: number
  /** YYYY-MM-DD；未配置或不过期为空串。 */
  licenseExpiresAt: string
  /** 剩余自然日；已过期为负；未配置或不过期为 null。 */
  licenseDaysLeft: number | null
  licenseExpired: boolean
}

export interface PlatformOverviewSummary {
  /** 企业总数（含停用）。 */
  companies: number
  enabled: number
  disabled: number
  /** 区间内 visitors > 0 或 leads > 0 的企业数。 */
  activeCompanies: number
  visitors: number
  leads: number
  won: number
  licenseExpired: number
  /** 未过期且剩余天数 ≤ 30 的企业数。 */
  licenseExpiring30: number
  storageBytes: number
}

export interface PlatformOverview {
  from: string
  to: string
  summary: PlatformOverviewSummary
  /** 默认按 leads 降序 → visitors 降序 → companyId 升序；无企业时为空数组。 */
  companies: PlatformOverviewCompany[]
}

/** 跨企业运营看板。from / to 缺省 = 不限；非法日期后端回 code=1 日期参数错误。 */
export function getPlatformOverview(
  params: { from?: string; to?: string } = {},
  config?: AxiosRequestConfig
) {
  const q: Record<string, string> = {}
  if (params.from) q.from = params.from
  if (params.to) q.to = params.to
  return http.get<{ code: number; msg?: string; data?: PlatformOverview }>(
    '/admin/platform/overview',
    { ...config, params: q }
  )
}
