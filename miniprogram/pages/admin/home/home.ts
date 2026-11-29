// 小程序端「企业管理」工作台。
//
// 定位：管理员从「我的」点进来先落这里，而不是直接丢进审核列表。
// 工作台只做两件事：① 用五个轻量计数告诉管理员「现在有什么要处理」；
// ② 给高频模块一个入口。复杂表单仍留 PC，手机上只保留决策型动作。
//
// 身份链复用 adminRequest（adminToken），不碰员工 empToken。所有 GET 都带
// latestGuard 的 signal：页面 onShow / 下拉刷新可能并发，旧计数绝不能盖新计数。
import { adminRequest, hasAdminToken } from '../../../utils/adminRequest'
import { LOGIN_PAGE, endAdminSession } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'

function today(): string {
  const d = new Date()
  const pad = (n: number) => (n < 10 ? '0' + n : '' + n)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function num(v: any): number {
  const n = Number(v)
  return isFinite(n) && n > 0 ? n : 0
}

const guard = latestGuard()

Page({
  data: {
    ready: false,
    loading: true,
    error: '',
    counts: { pending: 0, modify: 0, sec: 0, employees: 0, visit: 0 },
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

  async load() {
    const sig = guard.next()
    this.setData({ loading: true, error: '' })
    // 每一项独立兜底：某个模块没配好不该让整张工作台变成一句「加载失败」。
    // 只有五项全失败才提示重试——否则管理员会以为「没有待办」，把工作漏掉。
    const one = (path: string, query?: any) =>
      adminRequest('GET', path, query, sig).catch(() => ({ code: -1 }))
    try {
      const [open, modify, sec, staff, stats] = await Promise.all([
        one('/api/admin/apply/open', { page: 1, size: 1, status: 'pending' }),
        one('/api/admin/apply/modify', { page: 1, size: 1, status: 'pending' }),
        one('/api/admin/media-checks/config'),
        one('/api/admin/employees', { page: 1, size: 1 }),
        one('/api/admin/stats', { from: today(), to: today() }),
      ])
      if (!guard.isCurrent(sig)) return
      let ok = 0
      if (open.code === 0) ok++
      if (modify.code === 0) ok++
      if (sec.code === 0) ok++
      if (staff.code === 0) ok++
      if (stats.code === 0) ok++
      this.setData({
        counts: {
          pending: open.code === 0 ? num((open as any).total) : 0,
          modify: modify.code === 0 ? num((modify as any).total) : 0,
          sec: sec.code === 0 && (sec as any).data ? num((sec as any).data.risky) : 0,
          employees: staff.code === 0 ? num((staff as any).total) : 0,
          visit: stats.code === 0 && (stats as any).data && (stats as any).data.summary
            ? num((stats as any).data.summary.visit)
            : 0,
        },
        error: ok === 0 ? '工作台数据加载失败，请下拉重试' : '',
      })
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      this.setData({ error: '工作台数据加载失败，请下拉重试' })
    } finally {
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false })
    }
  },

  onCardTap(e: any) {
    const url = e.currentTarget.dataset.url
    if (url) wx.navigateTo({ url })
  },

  onLogout() {
    wx.showModal({
      title: '退出管理员登录',
      content: '退出后需要重新输入后台账号密码',
      success: (res: any) => {
        if (!res.confirm) return
        endAdminSession()
        wx.redirectTo({ url: LOGIN_PAGE })
      },
    })
  },
})
