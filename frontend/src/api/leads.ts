import type { AxiosRequestConfig } from 'axios'
import { downloadCsv } from './csv'
import http, { toPaged, type Paged, type ApiResp } from './request'

// 访客线索（后台工作台）。后端契约见 backend/internal/handler/lead.go：
//   GET    /api/admin/leads          列表（服务端分页 + 不受筛选影响的 summary）
//   GET    /api/admin/leads/:id      详情
//   PUT    /api/admin/leads/:id/follow  跟进（状态 / 负责人 / 备注）
//   GET    /api/admin/leads/:id/follows 跟进记录时间线（0101）
//   POST   /api/admin/leads/:id/follows 记一条跟进
//   GET    /api/admin/lead-owners    负责人下拉（企业管理员也能调）
// 公开留资与撤回走 /api/lead（POST/DELETE），与本模块的后台接口互不复用 DTO。

export type LeadStatus = 'new' | 'following' | 'won' | 'lost'

/** 状态中文名：后端只回英文键，界面统一在这里翻译。 */
export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  new: '待联系',
  following: '跟进中',
  won: '已成交',
  lost: '已放弃',
}

/** 卡片与下拉都按这个顺序排：待办在前、终态在后。 */
export const LEAD_STATUSES: LeadStatus[] = ['new', 'following', 'won', 'lost']

export interface Lead {
  id: number
  companyId: number
  staffId: number
  staffName: string
  source: string
  status: LeadStatus
  ownerAdminId: number
  ownerName: string
  name: string
  phone: string
  need: string
  company: string
  note: string
  createdAt: string
  updatedAt: string
  /** SLA 超时通知已发过；前端据此显示「已提醒」标记。 */
  slaNotified: boolean
  /** 最近一次跟进时间（0101）；无则 null。 */
  lastFollowAt?: string | null
  /** 约定的下次跟进时间（0101）；无则 null。 */
  nextFollowAt?: string | null
  /** 到点跟进提醒已发出的时间（0102 落库，只读）；无则 null。 */
  nextFollowNotifiedAt?: string | null
}

export interface LeadSummary {
  new: number
  following: number
  won: number
  lost: number
}

export interface LeadListResult extends Paged<Lead> {
  /** 全企业四档计数，不受本次筛选条件影响（后端单独聚合）。 */
  summary: LeadSummary
}

export interface LeadListQuery {
  page?: number
  size?: number
  status?: LeadStatus | ''
  source?: string
  staffId?: number | ''
  /** 姓名 / 手机号精确匹配，不做模糊搜索。 */
  keyword?: string
  /** YYYY-MM-DD 闭区间，按 created_at。 */
  from?: string
  to?: string
  /** 传 1 只看已到点待跟进（next_follow_at <= now 且 new/following），按到期时间升序。 */
  due?: 1
}

export interface LeadFollowPayload {
  status: LeadStatus
  /** 0 = 未分配。 */
  ownerAdminId: number
  /** 最多 500 字；审计里只记「已修改」，不记备注原文。 */
  note: string
}

export interface LeadOwner {
  id: number
  username: string
}

/** 跟进渠道：与后端 model.NormalizeLeadChannel 同口径（phone 缺省）。 */
export type LeadFollowChannel = 'phone' | 'wechat' | 'visit' | 'other'

export const LEAD_CHANNEL_LABELS: Record<LeadFollowChannel, string> = {
  phone: '电话',
  wechat: '微信',
  visit: '到店',
  other: '其他',
}

/** 一条跟进记录（只增不改的时间线，0101）。 */
export interface LeadFollow {
  id: number
  leadId: number
  actorType: 'admin' | 'employee' | string
  actorId: number
  actorName: string
  channel: LeadFollowChannel | string
  /** 本次跟进后线索所处状态。 */
  statusAfter: string
  content: string
  nextFollowAt: string | null
  createdAt: string
}

export interface LeadFollowCreatePayload {
  /** 必填，1~500 字；内容按 PII 加密落库，审计不记原文。 */
  content: string
  channel?: LeadFollowChannel
  /** 不传 = 不改状态（待联系会自动推进到跟进中）。 */
  status?: LeadStatus
  /** YYYY-MM-DD 或 RFC3339；不传 = 清空下次跟进计划。 */
  nextFollowAt?: string
}

// 空值不进 params：筛选框清空时不该把 from=&keyword= 发给后端（URL 不干净，
// 也让日志里多一层「这到底是筛选还是没筛」的歧义）。
function cleanQuery(q: LeadListQuery): Record<string, string | number> {
  const out: Record<string, string | number> = {}
  if (q.page != null) out.page = q.page
  if (q.size != null) out.size = q.size
  if (q.status) out.status = q.status
  if (q.source) out.source = q.source
  if (q.staffId !== '' && q.staffId != null && q.staffId > 0) out.staffId = q.staffId
  if (q.keyword) out.keyword = q.keyword
  if (q.from) out.from = q.from
  if (q.to) out.to = q.to
  if (q.due === 1) out.due = 1
  return out
}

/** 线索列表（服务端分页；summary 单独取，筛选不改变四档计数）。 */
export function adminLeads(
  params: LeadListQuery = {},
  config?: AxiosRequestConfig
): Promise<LeadListResult> {
  // config 只透传 signal（页面用 latestOnly 取消在途请求）；params 由本函数决定，
  // 放展开之后，避免调用方误传 params 覆盖筛选口径。
  return http.get('/admin/leads', { ...config, params: cleanQuery(params) }).then((r: ApiResp) => {
    const s = (r?.summary ?? {}) as Partial<LeadSummary>
    return {
      ...toPaged<Lead>(r),
      summary: {
        new: Number(s.new ?? 0),
        following: Number(s.following ?? 0),
        won: Number(s.won ?? 0),
        lost: Number(s.lost ?? 0),
      },
    }
  })
}

/** 当前管理员未读新线索数（0098 站内红点）。轻量计数，供侧栏 / 工作台轮询。 */
export function adminLeadsUnread(config?: AxiosRequestConfig): Promise<number> {
  return http.get('/admin/leads/unread', config).then((r: ApiResp) => {
    const n = Number(r?.data?.count ?? 0)
    return Number.isFinite(n) && n > 0 ? n : 0
  })
}

/** 标记线索已读：推进当前管理员的已读水位，红点清零（打开线索页时调用）。 */
export function markLeadsSeen(): Promise<void> {
  return http.post('/admin/leads/seen', {}).then(() => undefined)
}

/** 线索详情：抽屉打开时取全量字段（列表页不传备注原文，避免无谓暴露）。 */
export function adminLead(id: number, config?: AxiosRequestConfig): Promise<Lead> {
  return http.get(`/admin/leads/${id}`, config).then((r: ApiResp) => r.data as Lead)
}

/** 保存跟进：整表提交（状态必填、负责人 0=未分配、备注可清空）。 */
export function adminLeadFollow(
  id: number,
  payload: LeadFollowPayload,
  config?: AxiosRequestConfig
): Promise<ApiResp> {
  return http.put(`/admin/leads/${id}/follow`, payload, config)
}

/** 某条线索的跟进记录时间线（0101）：按时间倒序，内容由后端按权限解密。 */
export function adminLeadFollows(id: number, config?: AxiosRequestConfig): Promise<LeadFollow[]> {
  return http.get(`/admin/leads/${id}/follows`, config).then((r: ApiResp) => (r?.data ?? []) as LeadFollow[])
}

/** 管理员记一条跟进（0101）：新增时间线记录并同步线索状态 / 最近 / 下次跟进。 */
export function adminLeadFollowCreate(
  id: number,
  payload: LeadFollowCreatePayload,
  config?: AxiosRequestConfig
): Promise<LeadFollow> {
  return http.post(`/admin/leads/${id}/follows`, payload, config).then((r: ApiResp) => r.data as LeadFollow)
}

/** 负责人下拉：用 /admin/lead-owners，企业管理员也能调。 */
export function adminLeadOwners(config?: AxiosRequestConfig): Promise<LeadOwner[]> {
  return http.get('/admin/lead-owners', config).then((r: ApiResp) => (r?.data ?? []) as LeadOwner[])
}

export interface LeadConversionBySource {
  source: string
  visitors: number
  leads: number
  /** leads / visitors，visitors=0 时为 0。 */
  rate: number
}

export interface LeadConversion {
  /** 区间内有过 visit 事件的不同匿名访客数。 */
  totalVisitors: number
  /** 区间内提交的线索数。 */
  totalLeads: number
  /** 留资访客中也在 visit 访客集合中的人数（去重）。 */
  convertedVisitors: number
  /** convertedVisitors / totalVisitors。 */
  conversionRate: number
  bySource: LeadConversionBySource[]
}

export interface LeadConversionQuery {
  from?: string
  to?: string
}

/** 访客 → 留资转化分析：把匿名访客洞察与显式留资按 visitor_bid 串起来。 */
export function adminLeadConversion(
  params: LeadConversionQuery = {},
  config?: AxiosRequestConfig
): Promise<LeadConversion> {
  const q: Record<string, string> = {}
  if (params.from) q.from = params.from
  if (params.to) q.to = params.to
  return http.get('/admin/leads/conversion', { ...config, params: q }).then(
    (r: ApiResp) => (r?.data ?? {}) as LeadConversion
  )
}

/** 线索转化看板（GET /admin/leads/funnel）：summary / funnel / bySource / byStaff / trend。 */
export interface LeadFunnelSummary {
  /** 区间内有过 visit 事件的不同匿名访客数。 */
  visitors: number
  /** 区间线索中访客标识落在区间访客集合里的人数（去重）。 */
  convertedVisitors: number
  /** 区间内提交的线索条数。 */
  leads: number
  /** 已跟进：状态已不是 new，或已有跟进记录 / 最近跟进时间。 */
  contacted: number
  won: number
  lost: number
  /** 留资访客 / 独立访客。 */
  conversionRate: number
  /** 已跟进 / 线索。 */
  followRate: number
  /** 已成交 / 线索。 */
  wonRate: number
  /** 平均首次跟进耗时（小时）；无样本为 null。 */
  avgFirstFollowHours: number | null
}

export interface LeadFunnelStep {
  key: 'visit' | 'lead' | 'contacted' | 'won' | string
  label: string
  count: number
}

export interface LeadFunnelSourceRow {
  source: string
  visitors: number
  leads: number
  convertedVisitors: number
  conversionRate: number
  contacted: number
  won: number
  lost: number
  followRate: number
  wonRate: number
}

export interface LeadFunnelStaffRow {
  staffId: number
  staffName: string
  leads: number
  contacted: number
  won: number
  lost: number
  followRate: number
  wonRate: number
}

export interface LeadFunnelTrendPoint {
  date: string
  leads: number
  contacted: number
  won: number
  lost: number
}

export interface LeadFunnel {
  from: string
  to: string
  summary: LeadFunnelSummary
  funnel: LeadFunnelStep[]
  bySource: LeadFunnelSourceRow[]
  byStaff: LeadFunnelStaffRow[]
  trend: LeadFunnelTrendPoint[]
}

/** 线索转化看板：同一区间内把访客、留资线索、跟进与成交串起来。 */
export function adminLeadFunnel(
  params: LeadConversionQuery = {},
  config?: AxiosRequestConfig
): Promise<LeadFunnel> {
  const q: Record<string, string> = {}
  if (params.from) q.from = params.from
  if (params.to) q.to = params.to
  return http.get('/admin/leads/funnel', { ...config, params: q }).then(
    (r: ApiResp) => (r?.data ?? {}) as LeadFunnel
  )
}

/**
 * 导出线索 CSV（与当前筛选同口径，单次上限 5000 条）。
 *
 * 后端在无数据 / 超上限时回 code=1 而不是空文件，downloadCsv 会把 msg 抛出来——
 * 调用方据此提示，不会出现「导出成功了但打开是空表」。
 */
export async function adminLeadExport(params: LeadListQuery = {}): Promise<void> {
  // downloadCsv 只收字符串参数：URL 查询串最终都要变成字符串，
  // 在这里统一转，免得 number 被不同实现格式化成别的样子。
  const q: Record<string, string> = {}
  for (const [k, v] of Object.entries(cleanQuery(params))) q[k] = String(v)
  await downloadCsv('/admin/leads/export', q, '访客线索.csv')
}
