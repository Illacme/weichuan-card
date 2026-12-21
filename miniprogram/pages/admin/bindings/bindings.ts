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
    const company = e.currentTarget.dataset.company || ''
    const masked = e.currentTarget.dataset.masked || ''
    if (!id || (kind !== 'admin' && kind !== 'employee') || this.data.acting) return
    // 后端只列已绑定账号，但前端仍按数据判断：未绑定的行没有可执行的解绑动作。
    const row = this.data.list.filter((r: any) => r.id === id && r.kind === kind)[0]
    if (!row || row.wechatBound === false) return
    // 多行列表里按钮容易被看成相邻行的动作：确认弹窗把类型 / 企业 / 掩码列全，
    // 让用户核对解的就是自己点的那条，而不是只给一个名字。
    const identity = [
      `姓名：${name}`,
      `类型：${kind === 'admin' ? '管理员' : '员工'}`,
      company ? `企业：${company}` : '',
      masked ? `微信标识：${masked}` : '',
    ].filter(Boolean)
    wx.showModal({
      title: '确认解绑',
      content: `即将解绑以下微信：\n${identity.join('\n')}\n\n解绑后需用账号密码重新登录并绑定微信。`,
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
