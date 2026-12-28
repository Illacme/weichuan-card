// 小程序端「企业管理 → 访客线索」。
//
// 手机端闭环：一键拨号、快捷改状态，以及完整跟进弹层（状态 + 负责人指派 + 备注）。
// 不再要求管理员回电脑后台写备注或派单——线索跟进慢一拍就会丢单。
//
// 改状态与跟进保存都必须「先取详情再整表提交」：PUT /api/admin/leads/:id/follow
// 是全字段覆盖，任何一次提交都要带齐 status / ownerAdminId / note，
// 缺字段会把别人在电脑端写的备注静默清空。
import { adminRequest, hasAdminToken } from '../../../utils/adminRequest'
import { LOGIN_PAGE } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'
import { sourceLabel } from '../../../utils/track'
import { clearUnsavedAlert, syncUnsavedAlert } from '../../../utils/unsavedGuard'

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
const STATUS_KEYS = ['new', 'following', 'won', 'lost']
const NOTE_MAX = 500

function followSnapshot(f: any): string {
  if (!f) return ''
  return JSON.stringify({
    status: f.status,
    ownerAdminId: Number(f.ownerAdminId) || 0,
    note: String(f.note || ''),
  })
}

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
let followInitial = ''
// 0098：本次进入页面是否已上报「已读」。首次成功加载后推一次水位就够，
// 之后切筛选 / 翻页 / 下拉刷新不再重复 POST；重新 onShow 时复位。
let seenMarked = false

Page({
  data: {
    ready: false,
    loading: true,
    error: '',
    moreError: '',
    status: 'all',
    // 计数由后端 summary 填：切筛选时数字不变，否则「待联系 0」会让人误以为处理完了。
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
    owners: [] as any[],
    follow: null as any,
    followOwnerName: '',
    followSaving: false,
  },

  onShow() {
    if (!hasAdminToken()) {
      wx.redirectTo({ url: LOGIN_PAGE })
      return
    }
    seenMarked = false
    this.setData({ ready: true })
    void this.load(1, true)
    void this.loadOwners()
  },

  onUnload() {
    clearUnsavedAlert()
    followInitial = ''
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

  // 拨号：号码来自列表行，不再让管理员手抄一遍。
  onCall(e: any) {
    const phone = String(e.currentTarget.dataset.phone || '')
    if (!phone) return
    wx.makePhoneCall({ phoneNumber: phone, fail: () => {} })
  },

  // 改状态：actionSheet 选档 → 取详情补齐 note / ownerAdminId → 整表提交。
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
        void this.submitFollow(id, status)
      },
      fail: () => {},
    })
  },

  async submitFollow(id: number, status: string) {
    this.setData({ acting: id })
    try {
      // 详情里才有备注原文与负责人；列表行提交会清空备注。
      const d = await adminRequest('GET', `/api/admin/leads/${id}`)
      if (d.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (d.code !== 0 || !(d as any).data) {
        wx.showToast({ title: (d as any).msg || '读取线索失败', icon: 'none' })
        return
      }
      const detail = (d as any).data
      const r = await adminRequest('PUT', `/api/admin/leads/${id}/follow`, {
        status,
        ownerAdminId: Number(detail.ownerAdminId) || 0,
        note: String(detail.note || ''),
      })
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

  async loadOwners() {
    try {
      const r = await adminRequest('GET', '/api/admin/lead-owners')
      if (r.code === 401) {
        clearUnsavedAlert()
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code === 0) {
        this.setData({ owners: Array.isArray((r as any).data) ? (r as any).data : [] })
      }
    } catch {
      // 负责人列表拉取失败不挡列表查看，打开跟进弹层时再提示
    }
  },

  syncFollowAlert() {
    syncUnsavedAlert(followSnapshot(this.data.follow) !== followInitial)
  },

  onFollowEdit(e: any) {
    const id = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id)
    if (!id || this.data.followSaving) return
    void this.openFollow(id)
  },

  async openFollow(id: number) {
    const row = this.data.list.find((x: any) => Number(x.id) === id)
    if (!row) return
    try {
      // 先取详情：别的管理员可能刚改过备注，拿旧列表覆盖会静默丢内容。
      const d = await adminRequest('GET', `/api/admin/leads/${id}`)
      if (d.code === 401) {
        clearUnsavedAlert()
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      const detail = d.code === 0 && (d as any).data && !Array.isArray((d as any).data)
        ? (d as any).data
        : row
      const ownerAdminId = Number(detail.ownerAdminId) || 0
      const owner = this.data.owners.find((o: any) => Number(o.id) === ownerAdminId)
      const follow = {
        id,
        name: String(detail.name || row.name || ''),
        status: STATUS_KEYS.indexOf(detail.status) >= 0 ? detail.status : 'new',
        ownerAdminId,
        note: String(detail.note || ''),
      }
      followInitial = followSnapshot(follow)
      clearUnsavedAlert()
      this.setData({
        follow,
        followOwnerName: owner ? String(owner.username || '') : String(detail.ownerName || ''),
      })
    } catch {
      wx.showToast({ title: '读取线索失败，请重试', icon: 'none' })
    }
  },

  onFollowStatus(e: any) {
    const status = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.status
    const f = this.data.follow
    if (!f || STATUS_KEYS.indexOf(status) < 0) return
    this.setData({ follow: { ...f, status } })
    this.syncFollowAlert()
  },

  onFollowOwner() {
    const f = this.data.follow
    if (!f) return
    const owners = this.data.owners
    wx.showActionSheet({
      itemList: ['未分配'].concat(owners.map((o: any) => String(o.username || `管理员${o.id}`))),
      success: (res: any) => {
        const idx = Number(res && res.tapIndex)
        const owner = idx > 0 ? owners[idx - 1] : null
        const ownerAdminId = owner ? Number(owner.id) || 0 : 0
        this.setData({
          follow: { ...this.data.follow, ownerAdminId },
          followOwnerName: owner ? String(owner.username || '') : '',
        })
        this.syncFollowAlert()
      },
      fail: () => {},
    })
  },

  onFollowNote(e: any) {
    const f = this.data.follow
    if (!f) return
    const note = String(e && e.detail && e.detail.value || '').slice(0, NOTE_MAX)
    this.setData({ follow: { ...f, note } })
    this.syncFollowAlert()
  },

  onFollowCancel() {
    followInitial = ''
    clearUnsavedAlert()
    this.setData({ follow: null })
  },

  async onFollowSave() {
    const f = this.data.follow
    if (!f || this.data.followSaving) return
    const payload = {
      status: STATUS_KEYS.indexOf(f.status) >= 0 ? f.status : 'new',
      ownerAdminId: Number(f.ownerAdminId) || 0,
      note: String(f.note || '').slice(0, NOTE_MAX),
    }
    this.setData({ followSaving: true })
    try {
      const r = await adminRequest('PUT', `/api/admin/leads/${f.id}/follow`, payload)
      if (r.code === 401) {
        clearUnsavedAlert()
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '保存失败', icon: 'none' })
        return
      }
      followInitial = ''
      clearUnsavedAlert()
      this.setData({ follow: null })
      wx.showToast({ title: '已保存', icon: 'success' })
      void this.load(1, true)
    } catch {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    } finally {
      this.setData({ followSaving: false })
    }
  },

  async load(page: number, reset: boolean) {
    const sig = guard.next()
    this.setData(reset ? { loading: true, error: '', moreError: '' } : { moreError: '' })
    const query: any = { page, size: this.data.size }
    if (this.data.status !== 'all') query.status = this.data.status
    try {
      const r = await adminRequest('GET', '/api/admin/leads', query, sig)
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
      const rows = (Array.isArray((r as any).data) ? (r as any).data : []).map((it: any) => ({
        ...it,
        statusLabel: STATUS_LABELS[it.status] || it.status,
        sourceLabel: sourceLabel(it.source),
        timeText: timeText(it.createdAt),
      }))
      const merged = reset ? rows : this.data.list.concat(rows)
      const total = Number((r as any).total) || 0
      const s = (r as any).summary || {}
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
      // 0098：打开线索页即视为已读——首次成功加载后推进当前管理员的已读水位，
      // 工作台「N 条未读」红点随之消失。失败静默（不阻断列表），下次进入再试。
      if (!seenMarked && page === 1) {
        seenMarked = true
        void adminRequest('POST', '/api/admin/leads/seen', {}).catch(() => {})
      }
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      this.setData(reset ? { error: '网络异常，请下拉刷新重试' } : { moreError: '加载更多失败，点击重试' })
    } finally {
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false })
    }
  },
})
