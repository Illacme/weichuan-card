// 小程序端「企业管理 → 名片统计」。
//
// 与员工端统计页的区别：这里走 adminToken 的 adminRequest，范围是整个企业；
// 员工端走 empToken，只统计本人。两页共用后端同一套聚合 SQL（/api/admin/stats），
// 因此次数与人数口径不会在两端漂移。
//
// 手机上只保留「读数」：次数汇总、访客洞察、TOP 内容。明细下钻与 CSV 留在 PC，
// 避免在 375px 屏上做一个永远横向滚动的表格。
import { adminRequest, hasAdminToken } from '../../../utils/adminRequest'
import { LOGIN_PAGE } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'

const RANGES = [
  { key: 'today', label: '今天', days: 0 },
  { key: 'week', label: '近 7 天', days: 6 },
  { key: 'month', label: '近 30 天', days: 29 },
]

// dayOffset(0)=今天，dayOffset(6)=六天前：与后台快捷项「近 7 天」同一口径。
export function dayOffset(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() - days)
  const pad = (n: number) => (n < 10 ? '0' + n : '' + n)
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
    this.setData({ range: key, rangeLabel: rangeOf(key).label })
    void this.load()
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
      })
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      this.setData({ error: '网络异常，请下拉刷新重试' })
    } finally {
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false })
    }
  },
})
