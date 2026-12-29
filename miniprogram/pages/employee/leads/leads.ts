// 员工端「我的 → 访客线索」：名片主人看自己收到的留资。
//
// 与管理端线索页刻意不同：员工只看自己名下、只推进状态。
// 负责人指派与备注留 PC——那是管理动作，员工端不提供入口，
// 也就不会出现「员工点一下把管理员写的备注覆盖掉」的问题
// （后端 /api/employee/leads/:id/status 也只写 status，不碰 note）。
import { request } from '../../../utils/request'
import { latestGuard, isSuperseded, type RequestSignal } from '../../../utils/latest'
import { sourceLabel } from '../../../utils/track'
import {
  loadLeadNotifyTemplate, hasLeadNotifyTemplate, requestLeadNotifySubscribe,
  getLeadNotifySetting, openSubscribeSetting, isSubscribeMainSwitchOff,
  subscribeGuideContent, restoredTitle, classifySubscribeFailure, subscribeFailureMessage,
  type SubscribeFailDetail, type SubscribeSnapshot,
} from '../../../utils/subscribe'
import {
  getEmployeeNotifyPreference, setEmployeeDirectedNotify,
  type NotifyPreference,
} from '../../../utils/notifyPreference'

const LOGIN_PAGE = '/pages/employee/login/login'

// 与前端 api/leads.ts 的 LEAD_STATUS_LABELS 同口径：后端只回英文键。
const STATUS_LABELS: { [k: string]: string } = {
  new: '待联系',
  following: '跟进中',
  won: '已成交',
  lost: '已放弃',
}

// 与前端 api/leads.ts 的 LEAD_CHANNEL_LABELS 同口径。
const CHANNEL_LABELS: { [k: string]: string } = {
  phone: '电话',
  wechat: '微信',
  visit: '到店',
  other: '其他',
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

// 日期 + 时间（本地）→ RFC3339 UTC：后端 parseLeadNextFollow 按 RFC3339 解析，
// 若只发 YYYY-MM-DD 会静默回落 09:00，约定几点就丢几点。
function nextFollowISO(date: string, time: string): string {
  const ymd = date.split('-').map(Number)
  const hm = (time || '09:00').split(':').map(Number)
  if (ymd.length !== 3 || hm.length < 2 || ymd.some(isNaN) || hm.some(isNaN)) return date
  const d = new Date(ymd[0], ymd[1] - 1, ymd[2], hm[0], hm[1])
  if (isNaN(d.getTime())) return date
  return d.toISOString()
}

const guard = latestGuard()

Page({
  data: {
    loading: true,
    error: '',
    moreError: '',
    status: 'all',
    // 第一百六十八轮：已到点待跟进（与 PC due=1 同口径，状态筛选正交）
    due: 0,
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
    // 新线索提醒开关（从「我的」页搬来这里，随 showLeadEntry 菜单开关联动：
    // 后台关掉访客线索菜单 → 员工进不来本页 → 也就开不了提醒）。
    // 关/开语义见 onToggleLeadNotify：按当前状态切换，微信授权只负责攒配额。
    leadNotify: false,
    leadNotifyReady: false,
    leadNotifyBusy: false,
    // 0099：最近一次新线索提醒因 43101（未授权/配额用尽）未送达，/api/employee/me 下发。
    // 为真时卡片副标题改「上次提醒没送达」，续期按钮改「重新授权」。
    leadNotifyFailed: false,
    // 0106：本人「企微 / 钉钉定向提醒」偏好。仅当企业已配置定向应用且
    // 本人已绑定对应 userid 时才显示卡片，避免给没绑定的人一个无效开关。
    directedVisible: false,
    directedNotify: true,
    directedBusy: false,
    directedProviderLabel: '企业微信',
    // 未绑微信不发开启请求：后端也会拦，但前端先拦省一次白授权（弹窗后才知道没绑）。
    wechatBound: false,
    // 续期：微信一次性订阅同意一次只发一条，已开启提醒时进本页点一下再攒一条。
    renewing: false,
    // 0101 跟进记录面板：拨号后（或点「记跟进」）打开，记一次真实联系。
    followOpen: false,
    followLeadId: 0,
    followLeadName: '',
    followContent: '',
    followChannel: 'phone',
    followChannels: [
      { key: 'phone', label: '电话' },
      { key: 'wechat', label: '微信' },
      { key: 'visit', label: '到店' },
      { key: 'other', label: '其他' },
    ],
    followStatus: '',
    followStatusOptions: [
      { key: '', label: '不改状态' },
      { key: 'following', label: '跟进中' },
      { key: 'won', label: '已成交' },
      { key: 'lost', label: '已放弃' },
    ],
    followNextDate: '',
    followNextTime: '09:00',
    followToday: '',
    followSaving: false,
    // 第一百六十六轮：跟进记录只读弹层（复用 GET /api/employee/leads/:id/follows）。
    // 员工拨号前能看到自己与管理员写过的跟进上下文，但入口只有「看」，没有编辑/删除。
    historyOpen: false,
    historyLeadId: 0,
    historyLeadName: '',
    historyList: [] as any[],
    historyLoading: false,
    historyError: '',
  },

  onShow() {
    // 下次跟进日期选择器的最早可选日期（今天，本地时区）。
    const now = new Date()
    this.setData({ followToday: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` })
    void this.load(1, true)
    // 模板 ID 与开关态都静默预取：失败只是不显示续期按钮，不影响线索列表。
    void loadLeadNotifyTemplate().then(() => {
      this.setData({ leadNotifyReady: hasLeadNotifyTemplate() })
    })
    void this.loadNotifyState()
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

  async loadDirectedPreference(signal: RequestSignal) {
    try {
      const r = await getEmployeeNotifyPreference(signal)
      if (!guard.isCurrent(signal)) return
      if (r && r.code === 0) this.applyDirectedPreference(r.data)
      else this.setData({ directedVisible: false })
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(signal)) return
      this.setData({ directedVisible: false })
    }
  },

  async onToggleDirectedNotify() {
    if (this.data.directedBusy || !this.data.directedVisible) return
    this.setData({ directedBusy: true })
    try {
      const r = await setEmployeeDirectedNotify(!this.data.directedNotify)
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

  async loadNotifyState() {
    try {
      const r = await request<any>('GET', '/api/employee/me')
      if (r && r.code === 0) {
        this.setData({
          leadNotify: r.leadNotify === true,
          leadNotifyFailed: r.leadNotifyFailed === true,
          wechatBound: r.wechatBound === true,
        })
      }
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

  // 「已到点待跟进」与状态筛选正交：按到期时间升序看所有未终结线索，再点取消。
  onDueToggle() {
    const due = this.data.due === 1 ? 0 : 1
    this.setData({ due, list: [], total: 0, moreError: '' })
    void this.load(1, true)
  },

  onRetry() {
    void this.load(1, true)
  },

  onRetryMore() {
    void this.load(this.data.page + 1, false)
  },

  // 新线索提醒开关：按「当前状态」切换，不再拿微信授权结果当开关命令。
  // 微信一次性订阅的 accept/reject 只决定「有没有攒到一条通知额度」，
  // 与用户想不想开启提醒是两件事。旧实现把 reject 直接当成「关闭」，
  // 于是关态点「开启提醒」→ 拒了这次订阅 → 开关没开、还弹「已关闭提醒」，
  // 用户完全开不起来（真机反馈）。现在：
  //   · 关态 → 开启：同步栈里请求订阅授权（攒额度），accept/reject 都上报开启；
  //     reject 只是额度没攒到，提示「可能收不到」，但开关确实开了，下次续期即可。
  //   · 开态 → 关闭：直接上报关闭，不弹订阅授权（关闭不需要任何额度）。
  //   · unavailable / ban：由 diagnoseSubscribeFailure 统一诊断，不再只说「稍后重试」；
  //     能靠设置页解决就给路径，用户改不了就直说找管理员。
  //   · reject + 微信里长期设成不接收：开关照开，但补一条设置引导，别等用户点续期才发现。
  // requestLeadNotifySubscribe 必须在手势同步栈里调用，所以前面不能有 await。
  onToggleLeadNotify() {
    if (this.data.leadNotifyBusy) return
    if (!this.data.wechatBound) {
      wx.showToast({ title: '请先在「我的」页绑定微信', icon: 'none' })
      return
    }
    this.setData({ leadNotifyBusy: true })
    const turningOn = !this.data.leadNotify
    // 关闭：不请求授权，直接上报，回调里也不在手势栈内（只是普通网络请求）
    if (!turningOn) {
      void this.submitLeadNotify(false, '已关闭提醒')
      return
    }
    // 开启：授权结果只影响提示文案，不影响「要不要开启」
    requestLeadNotifySubscribe((result, detail) => {
      if (result === 'unavailable') {
        this.diagnoseSubscribeFailure('开启提醒', detail)
        return
      }
      if (result === 'ban') {
        this.setData({ leadNotifyBusy: false })
        wx.showModal({
          title: '通知暂不可用',
          content: '微信已停用这条通知模板，暂时收不到提醒。请联系管理员处理后再开启。',
          showCancel: false,
          confirmText: '知道了',
        })
        return
      }
      if (result === 'reject') {
        // 拒绝这次订阅不等于关闭：开关照开。但若用户此前把模板长期设成
        // 「不接收」，这次不会弹窗，开启后仍收不到——补一条可操作的引导。
        void this.submitLeadNotify(true, '已开启，记得续期').then(() => {
          void getLeadNotifySetting().then((setting) => {
            if (setting === 'reject') this.guideToNotifySetting('续期', 'template')
          })
        })
        return
      }
      void this.submitLeadNotify(true, '已开启提醒')
    })
  },

  // 上报开关到服务端；成功才改本地态并提示。finally 里解 busy，
  // 无论成功失败都不让开关卡在「处理中」。
  async submitLeadNotify(accepted: boolean, successTip: string) {
    try {
      const r = await request<any>('POST', '/api/employee/lead-notify', { accepted })
      if (r && r.code === 0) {
        // 后端在开启 / 续期 / 关闭时都会清掉「未送达」标记（0099），本地同步复位。
        this.setData({ leadNotify: accepted, leadNotifyFailed: false })
        wx.showToast({ title: successTip, icon: 'none' })
      } else {
        wx.showToast({ title: (r && r.msg) || '保存失败', icon: 'none' })
      }
    } catch {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    } finally {
      this.setData({ leadNotifyBusy: false, renewing: false })
    }
  },

  // 失败分流：开关开启与续期共用，杜绝「一处修好了、另一处还在说稍后重试」。
  // 先分清用户能不能自己解决：没配模板 / 模板被封禁只能找管理员；
  // 微信设置问题则给确定路径，并把「回来点哪个按钮」写进说明里。
  diagnoseSubscribeFailure(action: string, detail?: SubscribeFailDetail) {
    this.setData(action === '开启提醒' ? { leadNotifyBusy: false } : { renewing: false })
    if (detail && detail.reason === 'no-template') {
      wx.showModal({
        title: '通知暂不可用',
        content: '管理员还没给企业配置新线索通知，暂时收不到提醒。请联系管理员开启后再试。',
        showCancel: false,
        confirmText: '知道了',
      })
      return
    }
    // failed / 旧调用方没带 detail：同时查总开关和模板级持久设置，两边都可能出问题。
    void Promise.all([isSubscribeMainSwitchOff(), getLeadNotifySetting()]).then(([off, setting]) => {
      const snapshot: SubscribeSnapshot = { mainSwitchOff: off, setting }
      const failure = classifySubscribeFailure(detail, snapshot)
      if (failure === 'main-off') {
        this.guideToNotifySetting(action, 'main')
        return
      }
      if (failure === 'template-off') {
        this.guideToNotifySetting(action, 'template')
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

  // 引导去微信设置页开通知：先说清进去改哪一项，确认后才拉起设置页。
  // openSetting 必须在用户点击栈里调用——showModal 的 confirm 正是点击，符合微信要求。
  // 回来后重新查两份状态：用户可能只开了总开关，模板仍是「不接收」。
  guideToNotifySetting(action: string, cause: 'main' | 'template') {
    const content = subscribeGuideContent('leadNotify', action, cause)
    wx.showModal({
      title: '通知没打开',
      content,
      confirmText: '去设置',
      cancelText: '取消',
      success: (r) => {
        if (!r.confirm) return
        void openSubscribeSetting().then(() => {
          void Promise.all([isSubscribeMainSwitchOff(), getLeadNotifySetting()]).then(([off, setting]) => {
            const snapshot: SubscribeSnapshot = { mainSwitchOff: off, setting }
            wx.showToast({ title: restoredTitle('leadNotify', action, snapshot), icon: 'none' })
          })
        })
      },
    })
  },

  // 续期：仅「已开启提醒」时可见（wxml 用 leadNotify 控制）。
  // 微信一次性订阅同意一次只发一条，进本页点一下再攒一条配额。
  // 只是「攒配额」，不改服务端开关；仅「上次未送达」时上报一次清后端标记（0099）。
  //
  // 失败路径与开关开启共用 diagnoseSubscribeFailure / guideToNotifySetting：
  // 微信有两种「没弹窗」——模板长期设成不接收（success.reject）、
  // 总开关关闭（fail.unavailable），两条都要查设置后给路径，不能只说稍后重试。
  onRenewNotify() {
    if (this.data.renewing) return
    this.setData({ renewing: true })
    requestLeadNotifySubscribe((result, detail) => {
      if (result === 'accept') {
        if (this.data.leadNotifyFailed) {
          // 补充授权：上报一次让后端清「未送达」标记，否则提示一直挂着。
          void this.submitLeadNotify(true, '已补充授权，提醒恢复')
          return
        }
        this.setData({ renewing: false })
        wx.showToast({ title: '已续期，下一条线索会通知你', icon: 'none' })
        return
      }
      if (result === 'unavailable') {
        this.diagnoseSubscribeFailure('续期', detail)
        return
      }
      if (result !== 'reject') {
        // ban：微信已禁用的模板，静默不提示——提示了用户也改不了。
        this.setData({ renewing: false })
        return
      }
      void getLeadNotifySetting().then((setting) => {
        this.setData({ renewing: false })
        if (setting !== 'reject') {
          // 本次拒绝（没勾「总是保持」）：维持短提示，不打扰。
          wx.showToast({ title: '未同意，通知不会送达', icon: 'none' })
          return
        }
        this.guideToNotifySetting('续期', 'template')
      })
    })
  },

  // 拨号：号码来自列表行，不让员工手抄一遍再拨错。
  // 拨号后顺手弹出跟进面板（0101）：刚打完电话是记忆最新鲜的时候，
  // 不让员工自己再找入口；不想记直接点 × 关掉即可，不影响通话。
  onCall(e: any) {
    const phone = String(e.currentTarget.dataset.phone || '')
    if (!phone) return
    wx.makePhoneCall({ phoneNumber: phone, fail: () => {} })
    const id = Number(e.currentTarget.dataset.id)
    if (id) {
      const row = this.data.list.filter((r: any) => r.id === id)[0]
      if (row) this.openFollowPanel(row)
    }
  },

  // 记跟进：不打电话也能直接记（微信联系 / 到店面谈 / 补记）。
  onFollowOpen(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    const row = this.data.list.filter((r: any) => r.id === id)[0]
    if (row) this.openFollowPanel(row)
  },

  openFollowPanel(row: any) {
    this.setData({
      followOpen: true,
      historyOpen: false,
      followLeadId: row.id,
      followLeadName: row.name || '',
      followContent: '',
      followChannel: 'phone',
      followStatus: '',
      followNextDate: '',
      followNextTime: '09:00',
    })
  },

  onFollowClose() {
    if (this.data.followSaving) return
    this.setData({ followOpen: false, historyOpen: false })
  },

  // ---- 跟进记录只读弹层 ----

  // 点卡片「最近跟进 / 下次跟进」摘要直接看历史。
  onFollowHistoryOpen(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    const name = String((e.currentTarget.dataset.name) || '')
    if (!id) return
    this.openFollowHistory(id, name)
  },

  // 记跟进面板里点「历史」：保留已填草稿，历史弹层关掉后继续写。
  onFollowHistoryFromSheet() {
    if (!this.data.followLeadId) return
    this.openFollowHistory(this.data.followLeadId, this.data.followLeadName)
  },

  openFollowHistory(leadId: number, leadName: string) {
    this.setData({
      historyOpen: true,
      historyLeadId: leadId,
      historyLeadName: leadName,
      historyList: [],
      historyLoading: true,
      historyError: '',
    })
    void this.loadFollowHistory(leadId)
  },

  async loadFollowHistory(leadId: number) {
    try {
      const r = await request<any>('GET', `/api/employee/leads/${leadId}/follows`)
      // 快速切换线索时丢弃过期响应。
      if (this.data.historyLeadId !== leadId || !this.data.historyOpen) return
      if (r.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        this.setData({ historyLoading: false, historyError: r.msg || '加载失败，请重试' })
        return
      }
      const list = (r.data || []).map((it: any) => ({
        id: it.id,
        actorName: it.actorName || (it.actorType === 'employee' ? '员工' : '管理员'),
        actorLabel: it.actorType === 'employee' ? '员工' : '管理员',
        channelLabel: CHANNEL_LABELS[it.channel] || '电话',
        statusLabel: it.statusAfter ? (STATUS_LABELS[it.statusAfter] || '') : '',
        content: it.content || '',
        nextText: it.nextFollowAt ? timeText(it.nextFollowAt) : '',
        timeText: timeText(it.createdAt),
      }))
      this.setData({ historyList: list, historyLoading: false, historyError: '' })
    } catch {
      if (this.data.historyLeadId !== leadId || !this.data.historyOpen) return
      this.setData({ historyLoading: false, historyError: '加载失败，请重试' })
    }
  },

  onFollowHistoryRetry() {
    this.openFollowHistory(this.data.historyLeadId, this.data.historyLeadName)
  },

  onFollowHistoryClose() {
    this.setData({ historyOpen: false })
  },

  onFollowContent(e: any) {
    this.setData({ followContent: String((e && e.detail && e.detail.value) || '') })
  },

  onFollowChannel(e: any) {
    const channel = e.currentTarget.dataset.channel
    if (channel) this.setData({ followChannel: channel })
  },

  onFollowStatusPick(e: any) {
    const status = e.currentTarget.dataset.status
    this.setData({ followStatus: typeof status === 'string' ? status : '' })
  },

  onFollowNextDate(e: any) {
    this.setData({ followNextDate: String((e && e.detail && e.detail.value) || '') })
  },

  onFollowNextTime(e: any) {
    const value = String((e && e.detail && e.detail.value) || '')
    if (value) this.setData({ followNextTime: value })
  },

  onFollowNextDateClear() {
    this.setData({ followNextDate: '', followNextTime: '09:00' })
  },

  // 提交跟进：POST /api/employee/leads/:id/follows。
  // 后端只认 content / channel / status / nextFollowAt，不碰管理员备注与负责人；
  // 成功后用返回的 statusAfter / nextFollowAt 就地更新卡片，再回源刷新计数。
  async onFollowSubmit() {
    if (this.data.followSaving) return
    const content = String(this.data.followContent || '').trim()
    if (!content) {
      wx.showToast({ title: '请填写跟进内容', icon: 'none' })
      return
    }
    const id = this.data.followLeadId
    if (!id) return
    const payload: any = { content, channel: this.data.followChannel || 'phone' }
    if (this.data.followStatus) payload.status = this.data.followStatus
    if (this.data.followNextDate) {
      payload.nextFollowAt = nextFollowISO(this.data.followNextDate, this.data.followNextTime)
    }
    this.setData({ followSaving: true })
    try {
      const r = await request<any>('POST', `/api/employee/leads/${id}/follows`, payload)
      if (r.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '保存失败', icon: 'none' })
        return
      }
      const d = r.data || {}
      const list = this.data.list.map((it: any) => {
        if (it.id !== id) return it
        const status = d.statusAfter || it.status
        const lastFollowAt = d.createdAt || it.lastFollowAt || ''
        const nextFollowAt = d.nextFollowAt || null
        return {
          ...it,
          status,
          statusLabel: STATUS_LABELS[status] || it.statusLabel || status,
          lastFollowAt,
          lastFollowText: timeText(lastFollowAt),
          nextFollowAt,
          nextFollowText: nextFollowAt ? timeText(nextFollowAt) : '',
          nextNotified: false,
        }
      })
      this.setData({ list, followOpen: false, followSaving: false })
      wx.showToast({ title: '已记录跟进', icon: 'success' })
      void this.load(1, true)
    } catch {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    } finally {
      this.setData({ followSaving: false })
    }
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
    if (reset) void this.loadDirectedPreference(sig)
    this.setData(reset ? { loading: true, error: '', moreError: '' } : { moreError: '' })
    const query: any = { page, size: this.data.size }
    if (this.data.status !== 'all') query.status = this.data.status
    if (this.data.due === 1) query.due = 1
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
        lastFollowText: timeText(it.lastFollowAt),
        nextFollowText: it.nextFollowAt ? timeText(it.nextFollowAt) : '',
        nextNotified: !!it.nextFollowNotifiedAt,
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
