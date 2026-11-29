// 小程序端「企业管理 → 绑定管理」。
//
// 企业管理员只能看本企业已绑定的微信（管理员 / 员工），并按需解绑。
// 按 openid 反查是平台超管专属，这里不提供入口——后端本来也会用 plat 中间件拒绝。
import { adminRequest, hasAdminToken } from '../../../utils/adminRequest'
import { LOGIN_PAGE } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'

const guard = latestGuard()

Page({
  data: {
    ready: false,
    kind: 'all',
    kinds: [
      { key: 'all', label: '全部' },
      { key: 'admin', label: '管理员' },
      { key: 'employee', label: '员工' },
    ],
    list: [] as any[],
    total: 0,
    loading: true,
    error: '',
    acting: 0,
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

  onKindChange(e: any) {
    const kind = e.currentTarget.dataset.kind
    if (!kind || kind === this.data.kind) return
    this.setData({ kind })
    void this.load()
  },

  onRetry() {
    void this.load()
  },

  async load() {
    const sig = guard.next()
    this.setData({ loading: true, error: '' })
    const query: any = {}
    if (this.data.kind !== 'all') query.kind = this.data.kind
    try {
      const r = await adminRequest('GET', '/api/admin/wechat/bindings', query, sig)
      if (!guard.isCurrent(sig)) return
      if (r.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        this.setData({ error: r.msg || '加载失败', list: [], total: 0 })
        return
      }
      this.setData({
        list: Array.isArray(r.data) ? r.data : [],
        total: Number((r as any).total) || 0,
      })
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      this.setData({ error: '网络异常，请下拉刷新重试' })
    } finally {
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false })
    }
  },

  onUnbind(e: any) {
    const kind = e.currentTarget.dataset.kind
    const id = Number(e.currentTarget.dataset.id)
    const name = e.currentTarget.dataset.name || '该账号'
    if (!id || (kind !== 'admin' && kind !== 'employee') || this.data.acting) return
    wx.showModal({
      title: '确认解绑',
      content: `解绑后「${name}」需要用账号密码重新登录微信绑定。`,
      success: (res: any) => {
        if (res.confirm) void this.unbind(kind, id)
      },
    })
  },

  async unbind(kind: string, id: number) {
    this.setData({ acting: id })
    try {
      const r = await adminRequest('POST', '/api/admin/wechat/unbind', { kind, id })
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '解绑失败', icon: 'none' })
        return
      }
      wx.showToast({ title: '已解绑', icon: 'success' })
      void this.load()
    } catch {
      wx.showToast({ title: '解绑失败，请重试', icon: 'none' })
    } finally {
      this.setData({ acting: 0 })
    }
  },
})
