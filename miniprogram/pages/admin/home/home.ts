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
import {
  loadAdminTodoTemplate, hasAdminTodoTemplate, requestAdminTodoSubscribe,
} from '../../../utils/subscribe'
import { wxLoginCode } from '../../../utils/wechat'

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
    counts: { pending: 0, modify: 0, sec: 0, employees: 0, visit: 0, leads: 0 },
    // 统一待办：把三支待处理队列聚成一张可点清单，点一条直达对应页签。
    // 不在这里聚合跨租户数据：只来自当前管理员自己企业的五项计数。
    todos: [] as any[],
    // 授权只读卡：只展示企业自己的授权状态，不提供任何修改入口。
    license: null as any,
    // 待办提醒开关：模板由后端下发，没配模板就整块隐藏，不弹一个必然失败的授权窗。
    reminderReady: false,
    reminderOn: false,
    reminderBusy: false,
  },

  onShow() {
    if (!hasAdminToken()) {
      wx.redirectTo({ url: LOGIN_PAGE })
      return
    }
    this.setData({ ready: true })
    void this.load()
    // 模板 ID 不是密钥，公开接口可取；取到后才显示「开启提醒」入口。
    void loadAdminTodoTemplate().then(() => {
      this.setData({ reminderReady: hasAdminTodoTemplate() })
    })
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
    // 只有八项全失败才提示重试——否则管理员会以为「没有待办」，把工作漏掉。
    const one = (path: string, query?: any) =>
      adminRequest('GET', path, query, sig).catch(() => ({ code: -1 }))
    try {
      const [open, modify, sec, staff, stats, lic, me, leads] = await Promise.all([
        one('/api/admin/apply/open', { page: 1, size: 1, status: 'pending' }),
        one('/api/admin/apply/modify', { page: 1, size: 1, status: 'pending' }),
        one('/api/admin/media-checks/config'),
        one('/api/admin/employees', { page: 1, size: 1 }),
        one('/api/admin/stats', { from: today(), to: today() }),
        one('/api/admin/license'),
        one('/api/admin/me'),
        // size=1 只为拿根级 summary：待联系数在 summary.new，不受分页影响。
        one('/api/admin/leads', { page: 1, size: 1 }),
      ])
      if (!guard.isCurrent(sig)) return
      let ok = 0
      if (open.code === 0) ok++
      if (modify.code === 0) ok++
      if (sec.code === 0) ok++
      if (staff.code === 0) ok++
      if (stats.code === 0) ok++
      if (lic.code === 0) ok++
      if (me.code === 0) ok++
      if (leads.code === 0) ok++
      const counts = {
        pending: open.code === 0 ? num((open as any).total) : 0,
        modify: modify.code === 0 ? num((modify as any).total) : 0,
        sec: sec.code === 0 && (sec as any).data ? num((sec as any).data.risky) : 0,
        employees: staff.code === 0 ? num((staff as any).total) : 0,
        leads: leads.code === 0 && (leads as any).summary
          ? num((leads as any).summary.new) : 0,
        visit: stats.code === 0 && (stats as any).data && (stats as any).data.summary
          ? num((stats as any).data.summary.visit)
          : 0,
      }
      const todos = [
        {
          // 线索排第一：留资是商机，越晚联系越可能被别家接走。
          key: 'lead', label: '访客线索', count: counts.leads,
          desc: '待联系', url: '/pages/admin/leads/leads',
        },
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
        // /api/admin/me 是身份自身的状态，不需要等模板预取完就能显示。
        // 模板没配时 reminderReady=false，WXML 整块不渲染。
        reminderOn: me.code === 0 && !!(me as any).data && !!(me as any).data.todoSubscribed,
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

  // 待办提醒开关：wx.requestSubscribeMessage 必须在手势同步栈里调用，
  // 所以先发授权请求，拿到 code / 上报后端都放在微信回调里做（那时已不在手势栈，
  // 但那些只是普通网络请求，不受微信限制）。同意 / 拒绝都不阻断任何业务。
  async onToggleReminder() {
    if (this.data.reminderBusy) return
    if (!hasAdminTodoTemplate()) {
      wx.showToast({ title: '尚未配置提醒模板，请联系平台管理员', icon: 'none' })
      return
    }
    this.setData({ reminderBusy: true })
    requestAdminTodoSubscribe(async (result) => {
      try {
        if (result === 'unavailable') {
          wx.showToast({ title: '授权未完成，请稍后重试', icon: 'none' })
          return
        }
        const accepted = result === 'accept'
        let code = ''
        if (accepted) {
          // 每次开启都要新 code：code 一次性且 5 分钟过期，不能用缓存 openid 代替。
          code = await wxLoginCode()
          if (!code) {
            wx.showToast({ title: '获取微信身份失败，请重试', icon: 'none' })
            return
          }
        }
        const r = await adminRequest('POST', '/api/admin/wechat/subscribe', { code, accepted })
        if (r && r.code === 0) {
          this.setData({ reminderOn: accepted })
          wx.showToast({ title: accepted ? '提醒已开启' : '已关闭提醒', icon: 'none' })
        } else {
          wx.showToast({ title: (r && r.msg) || '保存失败', icon: 'none' })
        }
      } catch {
        wx.showToast({ title: '保存失败，请重试', icon: 'none' })
      } finally {
        this.setData({ reminderBusy: false })
      }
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
