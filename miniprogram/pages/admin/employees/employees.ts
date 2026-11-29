// 小程序端「企业管理 → 员工管理」。
//
// 只放手机上能两下点完的动作：启停、重置密码、四项功能授权。
// 新建/编辑资料、批量导出、删除等高输入或破坏性操作留 PC——不是「还没做」，
// 是刻意不把风险操作塞进 375px 屏。
//
// 所有请求走 adminRequest（adminToken），租户边界由 JWT 保证；
// 列表 GET 接 latestGuard，写操作不接 signal（取消点击不等于撤销后端动作）。
import { adminRequest, hasAdminToken } from '../../../utils/adminRequest'
import { LOGIN_PAGE } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'

const ENTRY_KEYS = ['showPosterEntry', 'showTeamEntry', 'showStatEntry', 'showAdminEntry']

function blankEntries(): any {
  return {
    showPosterEntry: false,
    showTeamEntry: false,
    showStatEntry: false,
    showAdminEntry: false,
  }
}

const guard = latestGuard()

Page({
  data: {
    ready: false,
    status: 'all',
    statuses: [
      { key: 'all', label: '全部' },
      { key: 'enabled', label: '启用' },
      { key: 'disabled', label: '停用' },
    ],
    list: [] as any[],
    page: 1,
    size: 20,
    total: 0,
    hasMore: false,
    loading: true,
    loadingMore: false,
    error: '',
    moreError: '',
    acting: 0,
    entriesVisible: false,
    entriesId: 0,
    entries: blankEntries(),
  },

  onShow() {
    if (!hasAdminToken()) {
      wx.redirectTo({ url: LOGIN_PAGE })
      return
    }
    this.setData({ ready: true })
    void this.load(1, true)
  },

  onUnload() {
    guard.cancel()
  },

  onPullDownRefresh() {
    void this.load(1, true).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (!this.data.hasMore || this.data.loadingMore || this.data.loading) return
    void this.load(this.data.page + 1, false)
  },

  onStatusChange(e: any) {
    const status = e.currentTarget.dataset.status
    if (!status || status === this.data.status) return
    this.setData({ status, list: [], total: 0 })
    void this.load(1, true)
  },

  onRetry() {
    void this.load(1, true)
  },

  onRetryMore() {
    void this.load(this.data.page + 1, false)
  },

  async load(page: number, reset: boolean) {
    const sig = guard.next()
    this.setData(reset ? { loading: true, error: '', moreError: '' } : { loadingMore: true, moreError: '' })
    const query: any = { page, size: this.data.size }
    if (this.data.status !== 'all') query.status = this.data.status
    try {
      const r = await adminRequest('GET', '/api/admin/employees', query, sig)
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
      const rows = Array.isArray(r.data) ? (r.data as any[]) : []
      const merged = reset ? rows : this.data.list.concat(rows)
      const total = Number((r as any).total) || 0
      this.setData({
        list: merged,
        total,
        page,
        hasMore: merged.length < total,
      })
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      this.setData(reset ? { error: '网络异常，请下拉刷新重试' } : { moreError: '加载更多失败，点击重试' })
    } finally {
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false, loadingMore: false })
    }
  },

  onToggle(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    const row = this.data.list.filter((r: any) => r.staffId === id)[0]
    if (!id || !row || this.data.acting) return
    const enable = row.status !== 'enabled'
    wx.showModal({
      title: enable ? '启用员工' : '停用员工',
      content: enable ? '启用后该员工可以重新登录小程序。' : '停用后该员工所有会话立即失效。',
      success: (res: any) => {
        if (res.confirm) void this.mutate(id, enable ? 'enable' : 'disable')
      },
    })
  },

  onReset(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id || this.data.acting) return
    wx.showModal({
      title: '重置密码',
      content: '重置后该员工所有旧会话立即失效，新密码只会在这里显示一次。',
      success: (res: any) => {
        if (res.confirm) void this.resetPassword(id)
      },
    })
  },

  async mutate(id: number, action: string) {
    this.setData({ acting: id })
    try {
      const r = await adminRequest('POST', `/api/admin/employees/${id}/${action}`)
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '操作失败', icon: 'none' })
        return
      }
      wx.showToast({ title: action === 'enable' ? '已启用' : '已停用', icon: 'success' })
      void this.load(1, true)
    } catch {
      wx.showToast({ title: '操作失败，请重试', icon: 'none' })
    } finally {
      this.setData({ acting: 0 })
    }
  },

  async resetPassword(id: number) {
    this.setData({ acting: id })
    try {
      const r = await adminRequest('POST', `/api/admin/employees/${id}/reset-password`)
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '重置失败', icon: 'none' })
        return
      }
      wx.showModal({
        title: '新初始密码',
        content: `员工编号 ${id}，初始密码 ${(r as any).initialPassword || '（未生成）'}。请转告本人首次登录后修改密码。`,
        showCancel: false,
      })
    } catch {
      wx.showToast({ title: '重置失败，请重试', icon: 'none' })
    } finally {
      this.setData({ acting: 0 })
    }
  },

  onEntriesTap(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    const row = this.data.list.filter((r: any) => r.staffId === id)[0]
    if (!id || !row) return
    const entries = blankEntries()
    ENTRY_KEYS.forEach((k) => {
      entries[k] = row[k] === true
    })
    this.setData({ entriesVisible: true, entriesId: id, entries })
  },

  onEntrySwitch(e: any) {
    const key = e.currentTarget.dataset.key
    if (ENTRY_KEYS.indexOf(key) < 0) return
    // 整对象写回而不是 setData('entries.xxx')：四个开关同属一次授权保存，
    // 整对象替换也避免测试桩与真机对点路径支持的差异。
    this.setData({ entries: { ...this.data.entries, [key]: e.detail.value } })
  },

  onEntriesCancel() {
    this.setData({ entriesVisible: false, entriesId: 0, entries: blankEntries() })
  },

  async onEntriesSave() {
    const id = this.data.entriesId
    if (!id || this.data.acting) return
    this.setData({ acting: id })
    try {
      const r = await adminRequest('PUT', `/api/admin/employees/${id}/entries`, this.data.entries)
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '保存失败', icon: 'none' })
        return
      }
      this.setData({ entriesVisible: false, entriesId: 0 })
      wx.showToast({ title: '已保存', icon: 'success' })
      void this.load(1, true)
    } catch {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    } finally {
      this.setData({ acting: 0 })
    }
  },
})
