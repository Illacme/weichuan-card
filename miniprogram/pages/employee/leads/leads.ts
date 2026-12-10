// 员工端「我的 → 访客线索」：名片主人看自己收到的留资。
//
// 与管理端线索页刻意不同：员工只看自己名下、只推进状态。
// 负责人指派与备注留 PC——那是管理动作，员工端不提供入口，
// 也就不会出现「员工点一下把管理员写的备注覆盖掉」的问题
// （后端 /api/employee/leads/:id/status 也只写 status，不碰 note）。
import { request } from '../../../utils/request'
import { latestGuard, isSuperseded } from '../../../utils/latest'
import { sourceLabel } from '../../../utils/track'
import {
  loadLeadNotifyTemplate, hasLeadNotifyTemplate, requestLeadNotifySubscribe,
} from '../../../utils/subscribe'

const LOGIN_PAGE = '/pages/employee/login/login'

// 与前端 api/leads.ts 的 LEAD_STATUS_LABELS 同口径：后端只回英文键。
const STATUS_LABELS: { [k: string]: string } = {
  new: '待联系',
  following: '跟进中',
  won: '已成交',
  lost: '已放弃',
}

// 只列「往前推」的三档：已成交 / 已放弃 仍可改回，但要走完整 actionSheet，
// 不让误触把一条已成交线索一键打回待联系。
const FOLLOW_ACTIONS = ['following', 'won', 'lost']

function pad(n: number): string {
  return n < 10 ? '0' + n : '' + n
}

// 列表时间只到分钟：手机屏上秒没有信息量，反而把一行挤成两行。
function timeText(iso: string): string {
  const d = new Date(iso)
  if (!iso || isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const guard = latestGuard()

Page({
  data: {
    loading: true,
    error: '',
    moreError: '',
    status: 'all',
    statuses: [
      { key: 'all', label: '全部', count: 0 },
      { key: 'new', label: '待联系', count: 0 },
      { key: 'following', label: '跟进中', count: 0 },
      { key: 'won', label: '已成交', count: 0 },
      { key: 'lost', label: '已放弃', count: 0 },
    ],
    list: [] as any[],
    page: 1,
    size: 20,
    total: 0,
    hasMore: false,
    acting: 0,
    // 新线索提醒续期：微信一次性订阅同意一次只发一条，员工每次进本页点一下
    // 「续期」可再攒一条。没开提醒（服务端 leadNotify=false）或没配模板都不渲染。
    leadNotify: false,
    leadNotifyReady: false,
    renewing: false,
  },

  onShow() {
    void this.load(1, true)
    // 模板 ID 与开关态都静默预取：失败只是不显示续期按钮，不影响线索列表。
    void loadLeadNotifyTemplate().then(() => {
      this.setData({ leadNotifyReady: hasLeadNotifyTemplate() })
    })
    void this.loadNotifyState()
  },

  async loadNotifyState() {
    try {
      const r = await request<any>('GET', '/api/employee/me')
      this.setData({ leadNotify: !!(r && r.code === 0 && r.leadNotify === true) })
    } catch {
      // 静默：拉不到开关态就不显示续期按钮，线索列表照常用。
    }
  },

  onUnload() {
    guard.cancel()
  },

  onPullDownRefresh() {
    void this.load(1, true).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (!this.data.hasMore || this.data.loading || this.data.moreError) return
    void this.load(this.data.page + 1, false)
  },

  onStatusChange(e: any) {
    const status = e.currentTarget.dataset.status
    if (!status || status === this.data.status) return
    this.setData({ status, list: [], total: 0, moreError: '' })
    void this.load(1, true)
  },

  onRetry() {
    void this.load(1, true)
  },

  onRetryMore() {
    void this.load(this.data.page + 1, false)
  },

  // 续期：微信一次性订阅同意一次只发一条。员工每次进本页点一下，
  // 在手势同步栈里请求一次订阅授权，攒下一条新线索通知的配额。
  // 只是「攒配额」，不改服务端开关（开关在「我的」页管），也不上报后端。
  onRenewNotify() {
    if (this.data.renewing) return
    this.setData({ renewing: true })
    requestLeadNotifySubscribe((result) => {
      this.setData({ renewing: false })
      if (result === 'accept') {
        wx.showToast({ title: '已续期，下一条线索会通知你', icon: 'none' })
      } else if (result === 'reject') {
        wx.showToast({ title: '未同意，通知不会送达', icon: 'none' })
      } else if (result === 'unavailable') {
        wx.showToast({ title: '授权未完成，请稍后重试', icon: 'none' })
      }
      // ban：微信已禁用的模板，静默不提示——提示了用户也改不了。
    })
  },

  // 拨号：号码来自列表行，不让员工手抄一遍再拨错。
  onCall(e: any) {
    const phone = String(e.currentTarget.dataset.phone || '')
    if (!phone) return
    wx.makePhoneCall({ phoneNumber: phone, fail: () => {} })
  },

  onFollow(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id || this.data.acting) return
    const row = this.data.list.filter((r: any) => r.id === id)[0]
    if (!row) return
    wx.showActionSheet({
      itemList: FOLLOW_ACTIONS.map((s) => STATUS_LABELS[s]),
      success: (res: any) => {
        const status = FOLLOW_ACTIONS[res.tapIndex]
        if (!status || status === row.status) return
        void this.submitStatus(id, status)
      },
      fail: () => {},
    })
  },

  async submitStatus(id: number, status: string) {
    this.setData({ acting: id })
    try {
      const r = await request<any>('PUT', `/api/employee/leads/${id}/status`, { status })
      if (r.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '操作失败', icon: 'none' })
        return
      }
      wx.showToast({ title: `已标记${STATUS_LABELS[status]}`, icon: 'success' })
      // 本地先改状态再回源刷新：列表滚动位置不跳，计数仍以服务端为准。
      const list = this.data.list.map((it: any) =>
        it.id === id ? { ...it, status, statusLabel: STATUS_LABELS[status] } : it
      )
      this.setData({ list })
      void this.load(1, true)
    } catch {
      wx.showToast({ title: '操作失败，请重试', icon: 'none' })
    } finally {
      this.setData({ acting: 0 })
    }
  },

  async load(page: number, reset: boolean) {
    const sig = guard.next()
    this.setData(reset ? { loading: true, error: '', moreError: '' } : { moreError: '' })
    const query: any = { page, size: this.data.size }
    if (this.data.status !== 'all') query.status = this.data.status
    try {
      const r = await request<any>('GET', '/api/employee/leads', query, sig)
      if (!guard.isCurrent(sig)) return
      if (r.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        const msg = r.msg || '加载失败'
        this.setData(reset ? { error: msg, list: [], total: 0 } : { moreError: msg })
        return
      }
      const rows = (Array.isArray(r.data) ? r.data : []).map((it: any) => ({
        ...it,
        statusLabel: STATUS_LABELS[it.status] || it.status,
        sourceLabel: sourceLabel(it.source),
        timeText: timeText(it.createdAt),
      }))
      const merged = reset ? rows : this.data.list.concat(rows)
      const total = Number(r.total) || 0
      const s = r.summary || {}
      const n = (v: any) => Number(v) || 0
      this.setData({
        list: merged,
        total,
        page,
        hasMore: merged.length < total,
        statuses: [
          { key: 'all', label: '全部', count: n(s.new) + n(s.following) + n(s.won) + n(s.lost) },
          { key: 'new', label: '待联系', count: n(s.new) },
          { key: 'following', label: '跟进中', count: n(s.following) },
          { key: 'won', label: '已成交', count: n(s.won) },
          { key: 'lost', label: '已放弃', count: n(s.lost) },
        ],
      })
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      this.setData(reset ? { error: '网络异常，请下拉刷新重试' } : { moreError: '加载更多失败，点击重试' })
    } finally {
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false })
    }
  },
})
