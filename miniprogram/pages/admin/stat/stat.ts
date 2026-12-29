// 小程序端「企业管理 → 名片统计」。
//
// 与员工端统计页的区别：这里走 adminToken 的 adminRequest，范围是整个企业；
// 员工端走 empToken，只统计本人。两页共用后端同一套聚合 SQL（/api/admin/stats），
// 因此次数与人数口径不会在两端漂移。
//
// 第一百八十轮：手机端补上「按天趋势」与「按员工」两块——
//   - 趋势：后端 trend 只回有事件的日期，这里按所选区间逐天补零后画柱状图
//     （纯 view 实现，不依赖 canvas），五个指标可切换，点柱子看当天转化三项；
//   - 按员工：按同一套五个指标排序，默认显示前 8 位并可展开全部，点行看八项拆分。
// 明细下钻与 CSV 仍在 PC，避免在 375px 屏上做横向滚动表格。
import { adminRequest, hasAdminToken } from '../../../utils/adminRequest'
import { LOGIN_PAGE } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'

const RANGES = [
  { key: 'today', label: '今天', days: 0 },
  { key: 'week', label: '近 7 天', days: 6 },
  { key: 'month', label: '近 30 天', days: 29 },
]

// 趋势与按员工共用的五个指标：转化三项 + 内容浏览 + 裂变。
// 「内容浏览」= 案例 + 服务 + 视频；「裂变」= 转发 + 海报保存——与 PC 同口径，
// 两者不相加：一个答「访客在看什么」，一个答「名片被传出去多少」。
const METRICS = [
  { key: 'visit', label: '访问' },
  { key: 'call', label: '电话' },
  { key: 'save', label: '存联系人' },
  { key: 'content', label: '内容浏览' },
  { key: 'fission', label: '裂变' },
]

// 按员工默认只显示前 8 位：手机一屏放得下，其余点「查看全部」再展开。
const STAFF_PREVIEW = 8

function pad(n: number): string {
  return n < 10 ? '0' + n : '' + n
}

// dayOffset(0)=今天，dayOffset(6)=六天前：与后台快捷项「近 7 天」同一口径。
export function dayOffset(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() - days)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function rangeOf(key: string): { from: string; to: string; label: string } {
  const hit = RANGES.filter((r) => r.key === key)[0] || RANGES[0]
  return { from: dayOffset(hit.days), to: dayOffset(0), label: hit.label }
}

function num(v: any): number {
  const n = Number(v)
  return isFinite(n) && n > 0 ? n : 0
}

function metricLabelOf(key: string): string {
  const hit = METRICS.filter((m) => m.key === key)[0]
  return hit ? hit.label : METRICS[0].label
}

function metricOf(d: any, key: string): number {
  if (key === 'call') return num(d.call)
  if (key === 'save') return num(d.save)
  if (key === 'content') return num(d.projectView) + num(d.serviceView) + num(d.videoPlay)
  if (key === 'fission') return num(d.share) + num(d.posterSave)
  return num(d.visit)
}

// 区间内逐天日期（本地日历，避免 UTC 偏移把日期错到前一天）。
function dayList(from: string, to: string): string[] {
  const out: string[] = []
  const f = from.split('-').map(Number)
  const t = to.split('-').map(Number)
  if (f.length !== 3 || t.length !== 3 || f.some(isNaN) || t.some(isNaN)) return out
  const cur = new Date(f[0], f[1] - 1, f[2])
  const end = new Date(t[0], t[1] - 1, t[2])
  while (cur.getTime() <= end.getTime() && out.length < 366) {
    out.push(`${cur.getFullYear()}-${pad(cur.getMonth() + 1)}-${pad(cur.getDate())}`)
    cur.setDate(cur.getDate() + 1)
  }
  return out
}

// 后端 trend 只含有事件的日期：按区间逐天补零，避免柱状图在「空一天」处塌陷。
function buildDays(rows: any[], from: string, to: string) {
  const map: { [k: string]: any } = {}
  for (const r of rows) {
    const date = String((r && r.date) || '')
    if (date) map[date] = r
  }
  return dayList(from, to).map((date) => {
    const r = map[date] || {}
    return {
      date,
      visit: num(r.visit), call: num(r.call), save: num(r.save),
      projectView: num(r.projectView), serviceView: num(r.serviceView), videoPlay: num(r.videoPlay),
      share: num(r.share), posterSave: num(r.posterSave),
    }
  })
}

function shortDay(date: string): string {
  return date.length >= 10 ? date.slice(5, 10) : date
}

function staffRowOf(x: any) {
  const projectView = num(x.projectView)
  const serviceView = num(x.serviceView)
  const videoPlay = num(x.videoPlay)
  const share = num(x.share)
  const posterSave = num(x.posterSave)
  return {
    staffId: Number(x.staffId) || 0,
    name: String(x.name || '') || '未命名',
    title: String(x.title || ''),
    visit: num(x.visit), call: num(x.call), save: num(x.save),
    projectView, serviceView, videoPlay, share, posterSave,
    content: projectView + serviceView + videoPlay,
    fission: share + posterSave,
  }
}

function sortStaff(list: any[], sortKey: string): any[] {
  // 同值保持 staffId 升序（稳定），避免切指标时同分员工来回跳。
  return list.slice().sort((a: any, b: any) => {
    const d = num(b[sortKey]) - num(a[sortKey])
    return d !== 0 ? d : a.staffId - b.staffId
  })
}

const guard = latestGuard()

Page({
  data: {
    ready: false,
    ranges: RANGES.map((r) => ({ key: r.key, label: r.label })),
    range: RANGES[0].key,
    rangeLabel: RANGES[0].label,
    loading: true,
    error: '',
    summary: {
      visit: 0, call: 0, save: 0,
      projectView: 0, serviceView: 0, videoPlay: 0, share: 0, posterSave: 0,
    },
    insight: {
      uniqueVisitors: 0,
      returnVisitors: 0,
      funnel: { visitSessions: 0, contentSessions: 0, actionSessions: 0 },
    },
    // 按天趋势
    metrics: METRICS,
    metric: 'visit',
    metricLabel: '访问',
    trendDays: [] as any[],
    trendBars: [] as any[],
    trendEmpty: true,
    trendPicked: '',
    trendPickedText: '',
    // 按员工
    staffSort: 'visit',
    staffSortLabel: '访问',
    staffAll: [] as any[],
    staffList: [] as any[],
    staffTotal: 0,
    staffHasMore: false,
    staffExpanded: false,
    expandedStaffId: 0,
    topProjects: [] as any[],
    topServices: [] as any[],
  },

  onShow() {
    if (!hasAdminToken()) {
      wx.redirectTo({ url: LOGIN_PAGE })
      return
    }
    this.setData({ ready: true })
    void this.load()
  },

  onUnload() {
    guard.cancel()
  },

  onPullDownRefresh() {
    void this.load().finally(() => wx.stopPullDownRefresh())
  },

  onRangeChange(e: any) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.range) return
    // 切区间后旧选中日期不在新柱子里，先清掉避免残留一条对不上的当日说明。
    this.setData({ range: key, rangeLabel: rangeOf(key).label, trendPicked: '', trendPickedText: '' })
    void this.load()
  },

  onMetricChange(e: any) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.metric) return
    this.setData({ metric: key, metricLabel: metricLabelOf(key) })
    this.refreshTrend()
  },

  onTrendPick(e: any) {
    const date = String(e.currentTarget.dataset.date || '')
    if (!date) return
    this.setData({ trendPicked: this.data.trendPicked === date ? '' : date })
    this.refreshTrend()
  },

  onStaffSortChange(e: any) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.staffSort) return
    const all = this.data.staffAll || []
    this.setData({
      staffSort: key,
      staffSortLabel: metricLabelOf(key),
      staffAll: sortStaff(all, key),
    })
    this.refreshStaff()
  },

  onStaffToggle(e: any) {
    const id = Number(e.currentTarget.dataset.id) || 0
    if (!id) return
    this.setData({ expandedStaffId: this.data.expandedStaffId === id ? 0 : id })
  },

  onStaffExpand() {
    this.setData({ staffExpanded: !this.data.staffExpanded })
    this.refreshStaff()
  },

  // refreshTrend 用已落地的 trendDays 重算柱子：切指标 / 点柱子只重算不重查。
  refreshTrend() {
    const days = this.data.trendDays || []
    const metric = this.data.metric
    const values = days.map((d: any) => metricOf(d, metric))
    const max = values.reduce((m: number, v: number) => (v > m ? v : m), 0)
    const picked = this.data.trendPicked
    let pickedText = ''
    const mid = Math.floor((days.length - 1) / 2)
    const bars = days.map((d: any, i: number) => {
      const v = values[i]
      // 非零值给 4% 最小高度：30 天区间里 1/100 的柱子不能看不见。
      const pct = max > 0 && v > 0 ? Math.max(4, Math.round((v * 100) / max)) : 0
      return {
        date: d.date,
        label: shortDay(d.date),
        value: v,
        heightPct: pct + '%',
        peak: max > 0 && v === max,
        showLabel: days.length <= 3 || i === 0 || i === mid || i === days.length - 1,
      }
    })
    if (picked) {
      const hit = days.filter((d: any) => d.date === picked)[0]
      if (hit) pickedText = `${shortDay(hit.date)} · 访问 ${hit.visit} · 电话 ${hit.call} · 存联系人 ${hit.save}`
    }
    this.setData({
      trendBars: bars,
      trendEmpty: !days.length || max === 0,
      trendPickedText: pickedText,
    })
  },

  // refreshStaff 用已排序的 staffAll 截取当前展示条数，并带上当前排序指标值。
  refreshStaff() {
    const all = this.data.staffAll || []
    const sortKey = this.data.staffSort
    const list = all.map((s: any) => ({ ...s, sortValue: num(s[sortKey]) }))
    const total = list.length
    this.setData({
      staffTotal: total,
      staffHasMore: total > STAFF_PREVIEW,
      staffList: this.data.staffExpanded ? list : list.slice(0, STAFF_PREVIEW),
    })
  },

  async load() {
    const sig = guard.next()
    const r = rangeOf(this.data.range)
    this.setData({ loading: true, error: '' })
    try {
      const res = await adminRequest('GET', '/api/admin/stats', { from: r.from, to: r.to }, sig)
      if (!guard.isCurrent(sig)) return
      if (res.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (res.code !== 0) {
        this.setData({ error: res.msg || '统计加载失败' })
        return
      }
      const d = (res as any).data || {}
      const s = d.summary || {}
      const ins = d.insight || {}
      const f = ins.funnel || {}
      const days = buildDays(Array.isArray(d.trend) ? d.trend : [], r.from, r.to)
      const staffAll = sortStaff(
        (Array.isArray(d.byStaff) ? d.byStaff : []).map(staffRowOf),
        this.data.staffSort
      )
      // 旧选中日期不在新区间里就清掉，避免残留一条对不上的当日说明。
      const picked = days.some((x: any) => x.date === this.data.trendPicked) ? this.data.trendPicked : ''
      this.setData({
        summary: {
          visit: num(s.visit), call: num(s.call), save: num(s.save),
          projectView: num(s.projectView), serviceView: num(s.serviceView),
          videoPlay: num(s.videoPlay), share: num(s.share), posterSave: num(s.posterSave),
        },
        insight: {
          uniqueVisitors: num(ins.uniqueVisitors),
          returnVisitors: num(ins.returnVisitors),
          funnel: {
            visitSessions: num(f.visitSessions),
            contentSessions: num(f.contentSessions),
            actionSessions: num(f.actionSessions),
          },
        },
        topProjects: Array.isArray(d.topProjects) ? d.topProjects.slice(0, 5) : [],
        topServices: Array.isArray(d.topServices) ? d.topServices.slice(0, 5) : [],
        trendDays: days,
        trendPicked: picked,
        staffAll,
      })
      this.refreshTrend()
      this.refreshStaff()
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      this.setData({ error: '网络异常，请下拉刷新重试' })
    } finally {
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false })
    }
  },
})
