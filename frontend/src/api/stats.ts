import type { AxiosRequestConfig } from 'axios'
import { downloadCsv } from './csv'
import http from './request'

// 全局名片统计（超管）：汇总 + 按员工 + 按天趋势 + 内容浏览 TOP 榜。
// 与员工端 /api/employee/me/stat（仅本人）互补，见 backend/internal/handler/apply.go。
//
// from/to 为 YYYY-MM-DD（闭区间），均可缺省——缺省即「全部时间」口径。
export interface StatRange {
  from?: string
  to?: string
}

// 清掉空值再进 params：缺省日期不应变成 from=&to= 传给后端
// （后端虽也按空串处理，但请求 URL 干净些，日志与排查都少一层歧义）。
function cleanParams(range: StatRange): Record<string, string> {
  const out: Record<string, string> = {}
  if (range.from) out.from = range.from
  if (range.to) out.to = range.to
  return out
}

// 汇总口径与后端 backend/internal/handler/apply.go 的 /api/admin/stats 对齐：
// visit/call/save 是「转化」三指标；projectView/serviceView/videoPlay 是
// 「内容浏览」（migrations/0021 起带 target_id，回答「访客对什么内容感兴趣」，
// 也进 TOP 榜）；share/posterSave 是「裂变」（把名片传出去的动作，不带 target_id、
// 主体可能是员工本人，故不与内容浏览相加）。分组理由见后端 stat.go 文件头。
export interface StatSummary {
  visit: number
  call: number
  save: number
  projectView: number
  serviceView: number
  videoPlay: number
  share: number
  posterSave: number
  /** 0091：独立企业名片页（企业码，staffId=0 + companyId>0）的视频播放次数，已计入 videoPlay */
  companyVideoPlay?: number
}

// TOP 榜行：targetId 即对象 ID（案例/服务），name 为对象名（已删除对象显示
// 「已删除」——后端 COALESCE 保证计数不减，见 stat.go statTopTargets）。
export interface StatTopItem {
  targetId: number
  name: string
  count: number
}

// 来源分布行：来源类别 + 其 visit 事件数。source 取值与后端 statSourceTypes 一致：
// scan(扫码) / share_card(转发) / search(搜索) / poster(海报) / unknown(缺省) / other(脏值)。
export interface StatSourceItem {
  source: string
  count: number
}

// 裂变榜行：被转发的员工 + 其名片靠转发带来的新访客数（source=share_card 的 visit 聚合）。
export interface StatFissionItem {
  staffId: number
  name: string
  count: number
}

// 访客洞察（0068）：人数口径 + 会话漏斗，与上面的次数口径分开看。
// 匿名访客只有 HMAC 盲索引入库，接口只回计数，不回任何访客标识。
export interface StatInsightFunnel {
  visitSessions: number
  contentSessions: number
  actionSessions: number
}
export interface StatInsight {
  uniqueVisitors: number
  returnVisitors: number
  funnel: StatInsightFunnel
}

// source 中文标签映射（后端只回英文类别，前端做展示翻译）。
export const SOURCE_LABELS: Record<string, string> = {
  scan: '扫码',
  share_card: '转发',
  search: '搜索',
  poster: '海报',
  company: '企业码',
  unknown: '未知',
  other: '其他',
}

export function adminStats(range: StatRange = {}, config?: AxiosRequestConfig) {
  // 响应拦截器回传整包信封 {code,msg,data}，汇总/按员工/趋势/TOP 榜均在 data 下
  // config 只用来透传 signal（见 ./latest.ts 的竞态守门）：params 由本函数决定，
  // 放在展开之后，避免调用方误传 params 把日期口径改掉而不自知。
  return http.get('/admin/stats', { ...config, params: cleanParams(range) }).then((r: any) => {
    // 线上无存量、迁移 0021/0022 的字段一定存在：直接取后端值，
    // 缺字段就是真 bug，不静默补 0 / 空数组把它藏起来。
    const d = r.data
    return {
      summary: d.summary as StatSummary,
      byStaff: d.byStaff as any[],
      trend: d.trend as any[],
      topProjects: d.topProjects as StatTopItem[],
      topServices: d.topServices as StatTopItem[],
      sourceDist: d.sourceDist as StatSourceItem[],
      companyVideoBySource: (d.companyVideoBySource ?? []) as StatSourceItem[],
      fissionTop: d.fissionTop as StatFissionItem[],
      insight: d.insight as StatInsight,
    }
  })
}

// ===== 埋点明细（聚合的下钻）=====
// GET /api/admin/stats/detail：与 adminStats 同租户隔离、同日期口径，
// 分页信封 {code:0,data,total,page,size}（全站约定，见 backend pagination.go）。
// staffId/eventType/targetId 筛选一起下沉到服务端——明细表随运营时间单调增长，
// 拉全表前端切片只会把「网络传了 1 万条」的代价藏起来。
export interface StatDetailItem {
  id: number
  staffId: number
  name: string
  eventType: string // visit / call / save / project_view / service_view / video_play / share / poster_save
  statDate: string
  /** "YYYY-MM-DD HH:mm:ss"，已按服务端 TZ 格式化——前端不再按时区换算，
   *  否则跨时区浏览时明细时间会与趋势图的日期边界对不上 */
  createdAt: string
  /** 关联对象 ID（0 = 无对象）；配 eventType=project_view/service_view 下钻 TOP 榜 */
  targetId?: number
  /** 对象名（案例名/服务名）；已删除对象为「已删除」，无对象为「—」 */
  targetName?: string
}

export interface StatDetailQuery {
  from?: string
  to?: string
  staffId?: number
  eventType?: string
  /** 内容对象筛选：TOP 榜行点击下钻时带（配 eventType=project_view/service_view） */
  targetId?: number
  page?: number
  size?: number
}

export function adminStatsDetail(query: StatDetailQuery = {}, config?: AxiosRequestConfig) {
  const params: Record<string, string> = { ...cleanParams(query) }
  if (query.staffId) params.staffId = String(query.staffId)
  if (query.eventType) params.eventType = query.eventType
  if (query.targetId) params.targetId = String(query.targetId)
  params.page = String(query.page ?? 1)
  params.size = String(query.size ?? 20)
  // 响应拦截器回传整包信封：data 是当前页数组，分页元信息在顶层
  // config 只贡献 signal；params 放后面防止被覆盖（同 adminStats）
  return http.get('/admin/stats/detail', { ...config, params }).then((r: any) => ({
    list: (r.data ?? []) as StatDetailItem[],
    total: Number(r.total ?? 0),
    page: Number(r.page ?? 1),
    size: Number(r.size ?? 20),
  }))
}

// 导出的下载细节（blob 里可能装 JSON 信封、超管要补 companyId）统一在 ./csv：
// 统计与线索两个导出接口共用，各写一遍必然漏一处。
export { parseCsvFilename } from './csv'

/** 导出统计 CSV 并触发浏览器下载（文件名取自 Content-Disposition）。 */
export async function exportStatsCsv(range: StatRange = {}): Promise<void> {
  await downloadCsv('/admin/stats/export', cleanParams(range), '名片统计.csv')
}
