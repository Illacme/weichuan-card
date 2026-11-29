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
    // 统一待办：把三支待处理队列聚成一张可点清单，点一条直达对应页签。
    // 不在这里聚合跨租户数据：只来自当前管理员自己企业的五项计数。
    todos: [] as any[],
    // 授权只读卡：只展示企业自己的授权状态，不提供任何修改入口。
    license: null as any,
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
      const [open, modify, sec, staff, stats, lic] = await Promise.all([
        one('/api/admin/apply/open', { page: 1, size: 1, status: 'pending' }),
        one('/api/admin/apply/modify', { page: 1, size: 1, status: 'pending' }),
        one('/api/admin/media-checks/config'),
        one('/api/admin/employees', { page: 1, size: 1 }),
        one('/api/admin/stats', { from: today(), to: today() }),
        one('/api/admin/license'),
      ])
      if (!guard.isCurrent(sig)) return
      let ok = 0
      if (open.code === 0) ok++
      if (modify.code === 0) ok++
      if (sec.code === 0) ok++
      if (staff.code === 0) ok++
      if (stats.code === 0) ok++
      if (lic.code === 0) ok++
      const counts = {
        pending: open.code === 0 ? num((open as any).total) : 0,
        modify: modify.code === 0 ? num((modify as any).total) : 0,
        sec: sec.code === 0 && (sec as any).data ? num((sec as any).data.risky) : 0,
        employees: staff.code === 0 ? num((staff as any).total) : 0,
        visit: stats.code === 0 && (stats as any).data && (stats as any).data.summary
          ? num((stats as any).data.summary.visit)
          : 0,
      }
      const todos = [
        {
          key: 'open', label: '开通申请', count: counts.pending,
          desc: '新开通待审', url: '/pages/admin/apply/apply?tab=open',
        },
        {
          key: 'modify', label: '名片修改', count: counts.modify,
          desc: '资料变更待审', url: '/pages/admin/apply/apply?tab=modify',
        },
        {
          key: 'sec', label: '违规图片', count: counts.sec,
          desc: '待处置', url: '/pages/admin/sec/sec',
        },
      ]
      // level=none 表示没有需要展示的授权信息（平台模式下常见），
      // 不为一张空卡浪费移动端首屏。续费文案只在临期档由后端下发。
      const self = lic.code === 0 && (lic as any).data ? (lic as any).data.self : null
      const license = self && self.level && self.level !== 'none' ? {
        title: self.title || '',
        level: self.level,
        edition: self.edition || '',
        seatsUsed: num(self.seatsUsed),
        seats: num(self.seats),
        renewHint: self.renewHint || '',
        consequence: self.consequence || '',
        badge: self.level === 'expired' ? '已到期'
          : self.level === 'urgent' ? '紧急'
            : self.level === 'warn' ? '临期' : '有效',
        seatsText: self.seats > 0 ? `${num(self.seatsUsed)}/${num(self.seats)}` : `${num(self.seatsUsed)}/不限`,
      } : null
      this.setData({
        counts,
        todos,
        license,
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

  // 授权卡是只读的：手机上不提供任何修改入口，只把后端给出的后果与续费路径说清。
  onLicenseTap() {
    const lic = this.data.license
    if (!lic) return
    wx.showModal({
      title: lic.title,
      content: [lic.consequence, lic.renewHint].filter(Boolean).join('\n\n'),
      showCancel: false,
    })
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
