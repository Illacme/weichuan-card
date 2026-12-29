// 小程序端「企业管理」工作台。
//
// 定位：管理员从「我的」点进来先落这里，而不是直接丢进审核列表。
// 工作台只做两件事：① 用五个轻量计数告诉管理员「现在有什么要处理」；
// ② 给高频模块一个入口。复杂表单仍留 PC，手机上只保留决策型动作。
//
// 身份链复用 adminRequest（adminToken），不碰员工 empToken。所有 GET 都带
// latestGuard 的 signal：页面 onShow / 下拉刷新可能并发，旧计数绝不能盖新计数。
import { adminRequest, hasAdminToken, markAdminWxBound, hasAdminWxBound } from '../../../utils/adminRequest'
import { LOGIN_PAGE, endAdminSession } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'
import {
  loadAdminTodoTemplate, hasAdminTodoTemplate, requestAdminTodoSubscribe,
  getAdminTodoSetting, openAdminTodoSetting, isSubscribeMainSwitchOff,
  subscribeGuideContent, restoredTitle, classifySubscribeFailure, subscribeFailureMessage,
  type SubscribeFailDetail, type SubscribeSnapshot,
} from '../../../utils/subscribe'
import { wxLoginCode } from '../../../utils/wechat'
import { onImgFail } from '../../../utils/thumb'
import { assetUrl } from '../../../utils/request'
import {
  getAdminNotifyPreference, setAdminDirectedNotify,
  type NotifyPreference,
} from '../../../utils/notifyPreference'
import { ensurePrivacy } from '../../../utils/privacy'
import { getCompanyId } from '../../../utils/tenant'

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
    // 待办聚合：四支待处理队列只在下方清单里各显示一次，顶部只给一个合计，
    // 杜绝旧版「上面卡片、下面清单」把同一份计数画两遍的困惑。
    todoTotal: 0,
    // 首轮待办结果是否可信。8 个 GET 回来前 todoTotal 恒为 0，不能据此渲染
    // 「全部处理完了」；下拉刷新时不重置，保留上次结果避免闪回完成态。
    todoReady: false,
    // 按「谁在等」排序：客户在等的审核 → 会流失的商机 → 合规兜底。
    // 不在这里聚合跨租户数据：只来自当前管理员自己企业的计数。
    todos: [] as any[],
    // 授权只读卡：只展示企业自己的授权状态，不提供任何修改入口。
    license: null as any,
    // 待办提醒开关：模板由后端下发，没配模板就整块隐藏，不弹一个必然失败的授权窗。
    reminderReady: false,
    reminderOn: false,
    reminderBusy: false,
    // 续期只攒微信一次性订阅额度，不改服务端开关；仅「上次未送达」时上报一次
    // 以清掉后端标记（0099），正常续期不打后端。
    reminderRenewing: false,
    // 0099：最近一次待办提醒因 43101（未授权/配额用尽）未送达，/api/admin/me 下发。
    // 为真时把状态改成「上次未送达」、续期按钮改成「补充授权」。
    reminderFailed: false,
    // 0106：本人「企微 / 钉钉定向提醒」偏好；未配置或未绑定本人 userid 时不显示。
    directedVisible: false,
    directedNotify: true,
    directedBusy: false,
    directedProviderLabel: '企业微信',
    // 当前管理员自己的微信绑定状态：/api/admin/me 下发，不靠猜。
    adminName: '',
    wxBound: false,
    // wxBound 只说账号绑过微信，没说绑的是不是这台设备的微信。
    // wxSelfBound 用本机「免密登录 / 密码登录后绑定成功」置位的标记补全这一维：
    // 只有「绑了、但不是本机」才该提示替换，绑的就是自己时不说废话。
    wxSelfBound: false,
    wxMasked: '',
    bindingBusy: false,
    // 平台超管（company_id=0）：工作台为企业管理员设计，平台超管另有平台管理区块
    // （企业注册审核队列 + 待办提醒开关）。身份由 /api/admin/me 下发，不靠猜。
    isPlatform: false,
    // 平台维度计数只在 isPlatform 时拉取；企业管理员恒 0 且不展示。
    registerPending: 0,
    // 0090：企业码弹层（线下物料用）
    codeVisible: false,
    codeUrl: '',
    codeLoading: false,
    codeFail: '',
    codeErr: '',
    companyName: '',
    privacyVisible: false,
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

  applyDirectedPreference(p: NotifyPreference | null | undefined) {
    if (!p || !p.directedConfigured || !p.directedBound) {
      this.setData({ directedVisible: false })
      return
    }
    this.setData({
      directedVisible: true,
      directedNotify: p.directedNotify,
      directedProviderLabel: p.directedProvider === 'feishu' ? '飞书' : p.directedProvider === 'dingtalk' ? '钉钉' : '企业微信',
    })
  },

  async onToggleDirectedNotify() {
    if (this.data.directedBusy || !this.data.directedVisible) return
    this.setData({ directedBusy: true })
    try {
      const r = await setAdminDirectedNotify(!this.data.directedNotify)
      if (r && r.code === 0) {
        this.applyDirectedPreference(r.data)
        wx.showToast({ title: r.data.directedNotify ? '已开启定向提醒' : '已关闭定向提醒', icon: 'none' })
      } else {
        wx.showToast({ title: r?.msg || '保存失败', icon: 'none' })
      }
    } catch {
      wx.showToast({ title: '网络异常，请稍后重试', icon: 'none' })
    } finally {
      this.setData({ directedBusy: false })
    }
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
      const [open, modify, sec, staff, stats, lic, me, leads, unread, registers, pref] = await Promise.all([
        one('/api/admin/apply/open', { page: 1, size: 1, status: 'pending' }),
        one('/api/admin/apply/modify', { page: 1, size: 1, status: 'pending' }),
        one('/api/admin/media-checks/config'),
        one('/api/admin/employees', { page: 1, size: 1 }),
        one('/api/admin/stats', { from: today(), to: today() }),
        one('/api/admin/license'),
        one('/api/admin/me'),
        // size=1 只为拿根级 summary：待联系数在 summary.new，不受分页影响。
        one('/api/admin/leads', { page: 1, size: 1 }),
        // 0098 未读红点：自上次打开线索页以来新来的待联系线索数（按管理员各记各的）。
        one('/api/admin/leads/unread'),
        // 平台维度：仅平台超管可读（/api/admin/company-registers 挂平台超管中间件）；
        // 企业管理员调用会失败，单靠 catch 兜底不影响主流程，但白烧一次 403 请求。
        one('/api/admin/company-registers', { page: 1, size: 1, status: 'pending' }),
        getAdminNotifyPreference(sig).catch(() => ({ code: -1 } as any)),
      ])
      if (!guard.isCurrent(sig)) return
      this.applyDirectedPreference(pref.code === 0 ? pref.data : null)
      const mine = me.code === 0 && (me as any).data ? (me as any).data : {}
      const isPlatform = mine.isPlatform === true
      // 平台超管没有企业维度的待办（开通申请 / 名片修改 / 线索 / 违规图片都按企业归属），
      // 企业管理员口子对他是空集合——本页自动提示「全部处理完了」会误报。
      // 平台超管单独口径：只统计企业注册待审核，其余计数一律视为「不适用」。
      const registerPending = isPlatform && registers.code === 0 ? num((registers as any).total) : 0
      let ok = 0
      if (open.code === 0) ok++
      if (modify.code === 0) ok++
      if (sec.code === 0) ok++
      if (staff.code === 0) ok++
      if (stats.code === 0) ok++
      if (lic.code === 0) ok++
      if (me.code === 0) ok++
      if (leads.code === 0) ok++
      if (registers.code === 0) ok++
      // 内容安全总闸：config 接口已回 enabled，关掉后手机端「违规图片」待办入口一起藏掉，
      // 与 PC 后台侧栏同一口径（功能关了不留空壳待办）。严格 === false 判断：
      // 老版本后端不回这个字段时 undefined 视为开（fail-open），不影响既有部署。
      const secOff = sec.code === 0 && (sec as any).data && (sec as any).data.enabled === false
      const counts = {
        pending: open.code === 0 ? num((open as any).total) : 0,
        modify: modify.code === 0 ? num((modify as any).total) : 0,
        sec: !secOff && sec.code === 0 && (sec as any).data ? num((sec as any).data.risky) : 0,
        employees: staff.code === 0 ? num((staff as any).total) : 0,
        leads: leads.code === 0 && (leads as any).summary
          ? num((leads as any).summary.new) : 0,
        visit: stats.code === 0 && (stats as any).data && (stats as any).data.summary
          ? num((stats as any).data.summary.visit)
          : 0,
      }
      // 未读红点取不到时按 0 处理（不显示红点），不拖垮整页；数字仍以待联系数为准。
      const leadUnread = unread.code === 0 && (unread as any).data
        ? num((unread as any).data.count) : 0
      // 顺序 = 响应时效优先级：客户在等的开通/修改 → 会流失的商机 → 合规兜底。
      // 副文案随 count 变化：有单才说「客户在等 / 商机会流失」驱动点击；
      // 0 条还说「客户在等」是谎言（真机截图里四个 0 配紧迫话术很荒谬），改中性文案。
      const todo = (key: string, label: string, count: number, active: string, url: string, unreadCount = 0) => ({
        key, label, count, desc: count > 0 ? active : '暂无待处理', url, unread: unreadCount,
      })
      const todos = [
        todo('open', '开通申请', counts.pending, '客户在等', '/pages/admin/apply/apply?tab=open'),
        todo('modify', '名片修改', counts.modify, '客户在等', '/pages/admin/apply/apply?tab=modify'),
        todo('lead', '访客线索', counts.leads, '商机会流失', '/pages/admin/leads/leads', leadUnread),
        // 总闸关掉后不列入口；counts.sec 也已归零，todoTotal 自然不含它。
        ...(secOff ? [] : [todo('sec', '违规图片', counts.sec, '合规兜底', '/pages/admin/sec/sec')]),
      ]
      const todoTotal = counts.pending + counts.modify + counts.leads + counts.sec
      const error = ok === 0 ? '工作台数据加载失败，请下拉重试' : ''
      // 四支待办来源必须全部查成功，才敢据此判定「全部处理完了」；
      // 任一队列失败时宁可留在加载态，也不能把「没查到」说成「没有待办」。
      const todoReady = !error &&
        open.code === 0 && modify.code === 0 && leads.code === 0 &&
        (secOff || sec.code === 0)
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
        todoTotal,
        todoReady,
        license,
        isPlatform,
        registerPending,
        // /api/admin/me 是身份自身的状态，不需要等模板预取完就能显示。
        // 模板没配时 reminderReady=false，WXML 整块不渲染。
        reminderOn: !!mine.todoSubscribed,
        reminderFailed: mine.todoNotifyFailed === true,
        adminName: mine.username || '',
        // 企业码弹层副标题填企业简称，与员工名片页弹层同口径
        companyName: mine.companyShortName || mine.companyName || '',
        wxBound: mine.wechatBound === true,
        // 服务端说绑了 + 本机确实绑过（免密登录或密码登录后绑定成功置位）
        // 才算「本机微信已绑定」；本机没绑过就说明绑的是别处微信。
        wxSelfBound: mine.wechatBound === true && hasAdminWxBound(),
        wxMasked: mine.wxOpenidMasked || '',
        error,
      })
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      this.setData({ error: '工作台数据加载失败，请下拉重试', todoReady: false })
    } finally {
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false })
    }
  },

  onCardTap(e: any) {
    const url = e.currentTarget.dataset.url
    if (url) wx.navigateTo({ url })
  },

  // 0090：管理员端企业码。与名片首页「点 Logo 弹企业码」共用同一个公开端点，
  // 便于保存后用于易拉宝 / 台卡 / 宣传册等线下物料。
  onShowCompanyCode() {
    if (this.data.isPlatform) return
    const seq = ((this as any)._codeSeq || 0) + 1
    ;(this as any)._codeSeq = seq
    this.setData({ codeVisible: true, codeUrl: '', codeFail: '', codeErr: '', codeLoading: true })
    adminRequest<any>('GET', '/api/wechat/wxacode?companyId=' + getCompanyId())
      .then((res: any) => {
        if ((this as any)._codeSeq !== seq) return
        const got = assetUrl(res && res.code === 0 && res.data ? res.data.url : '')
        const err = got ? '' : (res && res.msg) || '企业码获取失败'
        this.setData({ codeUrl: got, codeErr: err, codeLoading: false })
        if (err) wx.showToast({ title: err.slice(0, 30), icon: 'none' })
      })
      .catch(() => {
        if ((this as any)._codeSeq !== seq) return
        this.setData({ codeLoading: false, codeErr: '企业码获取失败' })
        wx.showToast({ title: '企业码获取失败', icon: 'none' })
      })
  },
  onImgFail,
  closeCode() {
    ;(this as any)._codeSeq = ((this as any)._codeSeq || 0) + 1
    this.setData({ codeVisible: false, codeLoading: false })
  },
  goCompanyPortal() {
    const cid = getCompanyId()
    if (!(cid > 0)) return
    this.closeCode()
    wx.navigateTo({ url: '/pages/company-card/company-card?companyId=' + cid })
  },
  noop() {},
  async saveCode() {
    const url = this.data.codeUrl
    if (!url || this.data.codeFail === url) {
      wx.showToast({ title: '请先等码生成完成', icon: 'none' })
      return
    }
    if (!(await ensurePrivacy(this))) {
      wx.showToast({ title: '需同意隐私政策才能使用', icon: 'none' })
      return
    }
    wx.getImageInfo({
      src: url,
      success: (info: any) => {
        wx.saveImageToPhotosAlbum({
          filePath: info.path,
          success: () => wx.showToast({ title: '已保存到相册' }),
          fail: (e: any) => {
            if (e.errMsg && e.errMsg.indexOf('auth') >= 0) {
              wx.showModal({ title: '提示', content: '需要相册权限，请在设置中开启', showCancel: false })
            } else {
              wx.showToast({ title: '保存失败', icon: 'none' })
            }
          },
        })
      },
      fail: () => wx.showToast({ title: '图片加载失败，请重试', icon: 'none' }),
    })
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

  // 待办提醒开关：与新线索提醒同一套方案 A。
  // 开关表达「愿不愿意收」，微信授权只负责攒一条下发额度：
  // accept / reject 都按当前状态开启并绑定 openid；拒绝不等于关闭。
  // requestAdminTodoSubscribe 必须在手势同步栈里调用，前面不能有 await。
  onToggleReminder() {
    if (this.data.reminderBusy) return
    if (!hasAdminTodoTemplate()) {
      wx.showToast({ title: '尚未配置提醒模板，请联系平台管理员', icon: 'none' })
      return
    }
    this.setData({ reminderBusy: true })
    if (this.data.reminderOn) {
      void this.submitReminder(false, '已关闭提醒')
      return
    }
    requestAdminTodoSubscribe((result, detail) => {
      if (result === 'unavailable') {
        this.diagnoseReminderFailure('开启提醒', detail)
        return
      }
      if (result === 'ban') {
        this.setData({ reminderBusy: false })
        wx.showModal({
          title: '通知暂不可用',
          content: '微信已停用「工作任务待办通知」模板，暂时收不到提醒。请联系平台管理员处理后再开启。',
          showCancel: false,
          confirmText: '知道了',
        })
        return
      }
      void this.submitReminder(true, result === 'accept' ? '提醒已开启' : '已开启，记得续期')
    })
  },

  // 上报开关到服务端。开启时需要新 code 绑定 openid（code 一次性且 5 分钟过期）；
  // 拒绝这次订阅也要绑定，否则后端不知道把待办发到哪个微信。
  async submitReminder(accepted: boolean, successTip: string) {
    try {
      let code = ''
      if (accepted) {
        code = await wxLoginCode()
        if (!code) {
          wx.showToast({ title: '获取微信身份失败，请重试', icon: 'none' })
          return
        }
      }
      const r = await adminRequest('POST', '/api/admin/wechat/subscribe', { code, accepted })
      if (r && r.code === 0) {
        // 后端在开启 / 续期 / 关闭时都会清掉「未送达」标记（0099），本地同步复位。
        this.setData({ reminderOn: accepted, reminderFailed: false })
        wx.showToast({ title: successTip, icon: 'none' })
      } else {
        wx.showToast({ title: (r && r.msg) || '保存失败', icon: 'none' })
      }
    } catch {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    } finally {
      this.setData({ reminderBusy: false, reminderRenewing: false })
    }
  },

  // 与新员工线索共用 classify / 文案 / 复核口径；这里换成管理员待办模板。
  diagnoseReminderFailure(action: string, detail?: SubscribeFailDetail) {
    this.setData(action === '续期' ? { reminderRenewing: false } : { reminderBusy: false })
    if (detail && detail.reason === 'no-template') {
      const content = this.data.isPlatform
        ? '平台还没配置注册提醒模板，暂时收不到新注册提醒。请联系运营在后台配置后再试。'
        : '管理员还没给企业配置待办通知，暂时收不到提醒。请联系平台管理员开启后再试。'
      wx.showModal({
        title: '通知暂不可用',
        content,
        showCancel: false,
        confirmText: '知道了',
      })
      return
    }
    void Promise.all([isSubscribeMainSwitchOff(), getAdminTodoSetting()]).then(([off, setting]) => {
      const snapshot: SubscribeSnapshot = { mainSwitchOff: off, setting }
      const failure = classifySubscribeFailure(detail, snapshot)
      if (failure === 'main-off') {
        this.guideReminderSetting(action, 'main')
        return
      }
      if (failure === 'template-off') {
        this.guideReminderSetting(action, 'template')
        return
      }
      const content = subscribeFailureMessage(detail)
      if (failure === 'template-invalid') {
        wx.showModal({ title: '订阅模板不可用', content, showCancel: false, confirmText: '知道了' })
        return
      }
      wx.showToast({ title: content, icon: 'none' })
    })
  },

  guideReminderSetting(action: string, cause: 'main' | 'template') {
    wx.showModal({
      title: '通知没打开',
      content: subscribeGuideContent('adminTodo', action, cause),
      confirmText: '去设置',
      cancelText: '取消',
      success: (r) => {
        if (!r.confirm) return
        void openAdminTodoSetting().then(() => {
          void Promise.all([isSubscribeMainSwitchOff(), getAdminTodoSetting()]).then(([off, setting]) => {
            const snapshot: SubscribeSnapshot = { mainSwitchOff: off, setting }
            wx.showToast({ title: restoredTitle('adminTodo', action, snapshot), icon: 'none' })
          })
        })
      },
    })
  },

  // 续期：一次性订阅发一条就消耗一条额度，没有查询余额的接口。
  // 已开启时点一下再攒一条；只弹微信授权，不改服务端开关、不打上报接口。
  // 但若上次提醒因配额用尽未送达（0099），这次「补充授权」必须上报后端清标记，
  // 否则工作台的「上次未送达」提示会一直挂着。
  onRenewReminder() {
    if (this.data.reminderRenewing) return
    this.setData({ reminderRenewing: true })
    requestAdminTodoSubscribe((result, detail) => {
      if (result === 'accept') {
        if (this.data.reminderFailed) {
          void this.submitReminder(true, '已补充授权，提醒恢复')
          return
        }
        this.setData({ reminderRenewing: false })
        wx.showToast({ title: '已续期，下一条待办会通知你', icon: 'none' })
        return
      }
      if (result === 'unavailable') {
        this.diagnoseReminderFailure('续期', detail)
        return
      }
      if (result !== 'reject') {
        this.setData({ reminderRenewing: false })
        return
      }
      void getAdminTodoSetting().then((setting) => {
        this.setData({ reminderRenewing: false })
        if (setting !== 'reject') {
          wx.showToast({ title: '未同意，通知不会送达', icon: 'none' })
          return
        }
        this.guideReminderSetting('续期', 'template')
      })
    })
  },

  // 显式绑定 / 换绑入口：密码登录时会自动绑一次，但那次可能因未配 AppID、
  // openid 已被同企业其他管理员占用而静默失败。没有这个入口就只能退出重登碰运气。
  onBindWechat() {
    if (this.data.bindingBusy) return
    const bind = async () => {
      this.setData({ bindingBusy: true })
      try {
        const code = await wxLoginCode()
        if (!code) {
          wx.showToast({ title: '获取微信身份失败，请重试', icon: 'none' })
          return
        }
        const r = await adminRequest('POST', '/api/admin/wechat/bind', { code })
        if (r && r.code === 0) {
          markAdminWxBound()
          // 刚绑定成功就是本机微信，立刻更新三态，别等下一轮 load。
          this.setData({ wxSelfBound: true })
          wx.showToast({ title: '已绑定微信，可免密登录', icon: 'none' })
          void this.load()
        } else {
          wx.showToast({ title: (r && r.msg) || '绑定失败，请重试', icon: 'none' })
        }
      } catch {
        wx.showToast({ title: '绑定失败，请重试', icon: 'none' })
      } finally {
        this.setData({ bindingBusy: false })
      }
    }
    if (this.data.wxBound) {
      wx.showModal({
        title: '用本机微信替换绑定',
        content: '当前账号已绑定其它微信。替换后原微信不再能免密进入，确认改用本机微信吗？',
        confirmText: '替换',
        cancelText: '取消',
        success: (res: any) => {
          if (res.confirm) void bind()
        },
      })
      return
    }
    void bind()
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
