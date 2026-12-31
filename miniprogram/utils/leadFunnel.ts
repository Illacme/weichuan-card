// 线索转化看板（小程序管理员端）的纯逻辑：区间、比率、漏斗、趋势、来源、员工行的组装。
//
// 数据来自后端的同一份聚合接口 GET /api/admin/leads/funnel（与 PC 后台「线索转化」
// 页共用），口径不在这里重算——这里只负责把后端字段变成适合手机展示的文本与宽度。
// 放在 utils 里是为了让「分母为 0 显示 —」「平均首跟空值显示 —」这类规则可单测，
// 不依赖 Page 实例。
import { sourceLabel } from './track'

export const FUNNEL_RANGES = [
  { key: 'today', label: '今天', days: 0 },
  { key: 'week', label: '近 7 天', days: 6 },
  { key: 'month', label: '近 30 天', days: 29 },
]

// 看板默认看近 7 天：今天往往还没有线索，一屏全 0 会让管理员以为功能没数据。
export const DEFAULT_FUNNEL_RANGE = 'week'

// 按员工默认只显示前 8 位（与名片统计页同一屏感），其余点「查看全部」展开。
export const FUNNEL_STAFF_PREVIEW = 8

function pad(n: number): string {
  return n < 10 ? '0' + n : '' + n
}

// dayOffset(0)=今天，dayOffset(6)=六天前（本地日历，避免 UTC 偏移错一天）。
export function dayOffset(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() - days)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function funnelRangeOf(key: string): { from: string; to: string; label: string } {
  const hit = FUNNEL_RANGES.filter((r) => r.key === key)[0] || FUNNEL_RANGES[1]
  return { from: dayOffset(hit.days), to: dayOffset(0), label: hit.label }
}

export function num(v: any): number {
  const n = Number(v)
  return isFinite(n) && n > 0 ? n : 0
}

export function pctText(v: any): string {
  const n = Number(v)
  if (!isFinite(n)) return '0.0%'
  return (n * 100).toFixed(1) + '%'
}

// 分母为 0 的比率没有意义：显示「—」而不是 0.0%，避免被读成「真的一点都没转化」。
export function rateText(rate: any, denom: number): string {
  return num(denom) > 0 ? pctText(rate) : '—'
}

export function summaryOf(raw: any) {
  const s = raw || {}
  const avg = s.avgFirstFollowHours
  const hasAvg = avg !== null && avg !== undefined && avg !== '' && isFinite(Number(avg))
  return {
    visitors: num(s.visitors),
    convertedVisitors: num(s.convertedVisitors),
    leads: num(s.leads),
    contacted: num(s.contacted),
    won: num(s.won),
    lost: num(s.lost),
    conversionRate: Number(s.conversionRate) || 0,
    followRate: Number(s.followRate) || 0,
    wonRate: Number(s.wonRate) || 0,
    conversionRateText: pctText(s.conversionRate),
    followRateText: pctText(s.followRate),
    wonRateText: pctText(s.wonRate),
    avgFollowText: hasAvg ? Number(avg).toFixed(1) + ' 小时' : '—',
  }
}

export function funnelRowsOf(funnel: any, summary: any) {
  const steps = Array.isArray(funnel) ? funnel : []
  const counts = steps.map((s: any) => num(s && s.count))
  const max = Math.max.apply(null, [1].concat(counts))
  const rateMap: { [k: string]: string } = {
    visit: '基数',
    lead: '留资率 ' + pctText(summary && summary.conversionRate),
    contacted: '跟进率 ' + pctText(summary && summary.followRate),
    won: '成交率 ' + pctText(summary && summary.wonRate),
  }
  return steps.map((s: any, i: number) => {
    const key = String((s && s.key) || '')
    const count = counts[i]
    return {
      key,
      label: String((s && s.label) || ''),
      count,
      pct: count > 0 ? Math.max(2, Math.round((count * 100) / max)) : 0,
      rateText: rateMap[key] || '',
    }
  })
}

export function trendBarsOf(trend: any) {
  const list = Array.isArray(trend) ? trend : []
  if (!list.length) return []
  const values = list.map((r: any) => num(r && r.leads))
  const max = Math.max.apply(null, [1].concat(values))
  const step = list.length > 12 ? Math.ceil(list.length / 8) : 1
  return list.map((r: any, i: number) => {
    const leads = values[i]
    const won = num(r && r.won)
    const date = String((r && r.date) || '')
    return {
      date,
      label: i % step === 0 || i === list.length - 1 ? date.slice(5) : '',
      showLabel: i % step === 0 || i === list.length - 1,
      leads,
      contacted: num(r && r.contacted),
      won,
      leadsPct: leads > 0 ? Math.max(4, Math.round((leads * 100) / max)) + '%' : '0%',
      wonPct: won > 0 ? Math.max(4, Math.round((won * 100) / max)) + '%' : '0%',
    }
  })
}

export function trendPickedTextOf(trend: any, date: string): string {
  if (!date) return ''
  const list = Array.isArray(trend) ? trend : []
  const hit = list.filter((r: any) => String((r && r.date) || '') === date)[0]
  if (!hit) return ''
  return `${date.slice(5)} · 线索 ${num(hit.leads)} · 已跟进 ${num(hit.contacted)} · 成交 ${num(hit.won)}`
}

// 来源只列有数据的（访客 > 0 或线索 > 0）：手机屏上 7 行全 0 太吵。
export function sourceRowsOf(bySource: any) {
  const list = Array.isArray(bySource) ? bySource : []
  const out: any[] = []
  for (const r of list) {
    const visitors = num(r && r.visitors)
    const leads = num(r && r.leads)
    if (visitors <= 0 && leads <= 0) continue
    const source = String((r && r.source) || '')
    out.push({
      source,
      label: sourceLabel(source) || '未知',
      visitors,
      leads,
      contacted: num(r && r.contacted),
      won: num(r && r.won),
      conversionRateText: rateText(r && r.conversionRate, visitors),
      wonRateText: rateText(r && r.wonRate, leads),
    })
  }
  return out
}

export function staffRowsOf(byStaff: any) {
  const list = Array.isArray(byStaff) ? byStaff : []
  return list.map((s: any) => {
    const id = Number(s && s.staffId) || 0
    const name = String((s && s.staffName) || '')
    const leads = num(s && s.leads)
    return {
      staffId: id,
      name: name ? `${name}（${id}）` : `未命名（${id}）`,
      leads,
      contacted: num(s && s.contacted),
      won: num(s && s.won),
      lost: num(s && s.lost),
      followRateText: rateText(s && s.followRate, leads),
      wonRateText: rateText(s && s.wonRate, leads),
    }
  })
}
