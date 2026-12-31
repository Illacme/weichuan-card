// 小程序端「企业管理 → 线索转化」（第二百零一轮）。
//
// 与 PC 后台「线索转化」页共用同一份聚合接口 GET /api/admin/leads/funnel：
//   - 管理员走 adminToken 的 adminRequest，范围是整个企业（平台超管按所选企业）；
//   - 只展示聚合计数，接口本身不读取、不解密访客姓名与手机号；
//   - 手机端用卡片列表代替表格（来源 / 员工），默认近 7 天，与名片统计页的
//     今天 / 近 7 天 / 近 30 天切换一致；实现在 utils/leadFunnel.ts 里可单测。
import { adminRequest, hasAdminToken } from '../../../utils/adminRequest'
import { LOGIN_PAGE } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'
import {
  FUNNEL_RANGES,
  DEFAULT_FUNNEL_RANGE,
  FUNNEL_STAFF_PREVIEW,
  funnelRangeOf,
  summaryOf,
  funnelRowsOf,
  trendBarsOf,
  trendPickedTextOf,
  sourceRowsOf,
  staffRowsOf,
} from '../../../utils/leadFunnel'

const guard = latestGuard()

Page({
  data: {
    ready: false,
    ranges: FUNNEL_RANGES.map((r) => ({ key: r.key, label: r.label })),
    range: DEFAULT_FUNNEL_RANGE,
    rangeLabel: funnelRangeOf(DEFAULT_FUNNEL_RANGE).label,
    loading: true,
    error: '',
    summary: summaryOf({}),
    funnelRows: [] as any[],
    // 原始趋势行只用来算点柱子后的当日说明；柱子高度在 trendBars 里。
    trendRows: [] as any[],
    trendBars: [] as any[],
    trendEmpty: true,
    trendPicked: '',
    trendPickedText: '',
    sourceRows: [] as any[],
    staffAll: [] as any[],
    staffList: [] as any[],
    staffTotal: 0,
    staffHasMore: false,
    staffExpanded: false,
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
    // 换区间后旧选中日期不在新趋势里，先清掉避免残留一条对不上的当日说明；
    // 按员工展开态也收起，回到默认前 8 人。
    this.setData({
      range: key,
      rangeLabel: funnelRangeOf(key).label,
      trendPicked: '',
      trendPickedText: '',
      staffExpanded: false,
    })
    void this.load()
  },

  onTrendPick(e: any) {
    const date = String(e.currentTarget.dataset.date || '')
    if (!date) return
    const picked = this.data.trendPicked === date ? '' : date
    this.setData({
      trendPicked: picked,
      trendPickedText: trendPickedTextOf(this.data.trendRows, picked),
    })
  },

  onStaffExpand() {
    this.setData({ staffExpanded: !this.data.staffExpanded })
    this.refreshStaff()
  },

  // 下钻到管理员线索页：带上当前区间，来源 / 员工 / 单日再叠加。
  // 看板只回答「哪一环流失」，跟进动作在线索页；线索页会把条件压成一行可清除的筛选。
  goLeads(extra: { [k: string]: string }) {
    const r = funnelRangeOf(this.data.range)
    const merged: { [k: string]: string } = { from: r.from, to: r.to }
    Object.keys(extra || {}).forEach((k) => {
      if (extra[k]) merged[k] = extra[k]
    })
    const q: string[] = []
    Object.keys(merged).forEach((k) => {
      if (merged[k]) q.push(k + '=' + encodeURIComponent(merged[k]))
    })
    wx.navigateTo({ url: '/pages/admin/leads/leads?' + q.join('&') })
  },

  onSourceTap(e: any) {
    const source = String(e.currentTarget.dataset.source || '')
    if (!source) return
    this.goLeads({ source })
  },

  onStaffTap(e: any) {
    const staffId = Number(e.currentTarget.dataset.id) || 0
    if (!staffId) return
    this.goLeads({ staffId: String(staffId) })
  },

  onPickedLeads() {
    const date = this.data.trendPicked
    if (!date) return
    this.goLeads({ from: date, to: date })
  },

  refreshStaff() {
    const all = this.data.staffAll || []
    this.setData({
      staffTotal: all.length,
      staffHasMore: all.length > FUNNEL_STAFF_PREVIEW,
      staffList: this.data.staffExpanded ? all : all.slice(0, FUNNEL_STAFF_PREVIEW),
    })
  },

  async load() {
    const sig = guard.next()
    const r = funnelRangeOf(this.data.range)
    this.setData({ loading: true, error: '' })
    try {
      const res = await adminRequest('GET', '/api/admin/leads/funnel', { from: r.from, to: r.to }, sig)
      if (!guard.isCurrent(sig)) return
      if (res.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (res.code !== 0) {
        this.setData({ error: res.msg || '转化看板加载失败' })
        return
      }
      const d: any = res.data || {}
      const summary = summaryOf(d.summary)
      const trendRows = Array.isArray(d.trend) ? d.trend : []
      const bars = trendBarsOf(trendRows)
      const hasLeads = bars.some((b: any) => b.leads > 0 || b.won > 0)
      // 旧选中日期不在新区间里就清掉（与名片统计页同款处理）。
      const picked = trendRows.some((x: any) => String((x && x.date) || '') === this.data.trendPicked)
        ? this.data.trendPicked
        : ''
      this.setData({
        summary,
        funnelRows: funnelRowsOf(d.funnel, summary),
        trendRows,
        trendBars: bars,
        trendEmpty: !bars.length || !hasLeads,
        trendPicked: picked,
        trendPickedText: trendPickedTextOf(trendRows, picked),
        sourceRows: sourceRowsOf(d.bySource),
        staffAll: staffRowsOf(d.byStaff),
      })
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
