// 小程序端「企业管理 → 消息通知」。
//
// 手机端定位：看通道状态 + 管成员映射 + 发测试消息；凭据（Webhook / Secret）与启停
// 仍回电脑后台——手机粘贴长地址、填 Secret 体验差且容易输错，产品上不做。
//
// 六个既有接口（不新增后端契约）：
//   GET  /api/admin/notify/health  三通道投递状态（群机器人 / 定向提醒 / 微信订阅）
//   GET  /api/admin/wecom-bot      群机器人配置（只回掩码 webhook）
//   GET  /api/admin/wecom-app      定向提醒配置 + 三平台成员映射（secret 只回掩码）
//   PUT  /api/admin/wecom-app      只提交当前厂商的成员映射（不传任何凭据字段）
//   POST /api/admin/wecom-app/test 往已绑定管理员发测试消息
//   POST /api/admin/wecom-bot/test 往群发测试消息
//
// 映射保存边界：只提交发生变更的成员，key 是成员 id，value 是当前厂商对应的 userid；
// 传空串表示解绑该成员。绝不传 provider 之外的凭据字段，避免手机端误覆盖电脑端配置。
// 三块数据各自降级：投递状态失败不阻断配置查看，反之亦然（与 PC 消息通知页同口径）。
import { adminRequest, hasAdminToken } from '../../../utils/adminRequest'
import { LOGIN_PAGE } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'
import { clearUnsavedAlert, syncUnsavedAlert } from '../../../utils/unsavedGuard'

// 与后端 directedProviderLabel / directedFieldLabels / directedMemberIDLabel 同口径。
const PROVIDER_LABELS: { [k: string]: string } = {
  wecom: '企业微信自建应用',
  dingtalk: '钉钉企业内部应用',
  feishu: '飞书自建应用',
}
const PROVIDER_SHORT: { [k: string]: string } = {
  wecom: '企业微信',
  dingtalk: '钉钉',
  feishu: '飞书',
}
const CORP_LABELS: { [k: string]: string } = {
  wecom: 'CorpID',
  dingtalk: 'AppKey',
  feishu: 'App ID',
}
const AGENT_LABELS: { [k: string]: string } = {
  wecom: 'AgentID',
  dingtalk: 'AgentId',
  feishu: '',
}
const SECRET_LABELS: { [k: string]: string } = {
  wecom: 'Secret',
  dingtalk: 'AppSecret',
  feishu: 'App Secret',
}
const MEMBER_LABELS: { [k: string]: string } = {
  wecom: 'userid',
  dingtalk: 'userid',
  feishu: 'user_id',
}
const CREDENTIAL_HINTS: { [k: string]: string } = {
  wecom: 'CorpID、AgentID 与 Secret',
  dingtalk: 'AppKey、AgentId 与 AppSecret',
  feishu: 'App ID 与 App Secret',
}
const BOT_PROVIDER_LABELS: { [k: string]: string } = {
  wecom: '企业微信群机器人',
  dingtalk: '钉钉群机器人',
  feishu: '飞书群机器人',
}

// 与后端 wecomAppUserIDRe 一致：字母、数字、下划线、点或连字符，1~64 位。
const USERID_RE = /^[A-Za-z0-9_.-]{1,64}$/

function pad(n: number): string {
  return n < 10 ? '0' + n : '' + n
}

// 时间只到分钟：手机屏上秒没有信息量，反而把一行挤成两行。
function timeText(iso: any): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function providerOf(p: any): string {
  const s = String(p || '')
  return PROVIDER_LABELS[s] ? s : 'wecom'
}

// 通道状态口径与 PC NotifySettings.statusText 逐字一致：
// 未配置 → 已停用 → 上次失败 → 正常 → 待发送。
function channelView(c: any) {
  const configured = !!c.configured
  const enabled = !!c.enabled
  const lastError = String(c.lastError || '')
  let statusText = '未配置'
  let statusClass = 'muted'
  if (configured) {
    if (!enabled) {
      statusText = '已停用'
    } else if (lastError) {
      statusText = '上次失败'
      statusClass = 'fail'
    } else if (c.lastOkAt) {
      statusText = '正常'
      statusClass = 'ok'
    } else {
      statusText = '待发送'
    }
  }
  const channel = String(c.channel || '')
  return {
    channel,
    label: String(c.label || ''),
    statusText,
    statusClass,
    lastError,
    lastSubject: String(c.lastSubject || ''),
    failCount: Number(c.failCount) || 0,
    lastErrorText: timeText(c.lastErrorAt),
    lastOkText: timeText(c.lastOkAt),
    // 订阅消息没有服务端测试入口，失败时只能引导在小程序补充授权。
    needSubscribe: channel === 'wx_subscribe' && !!lastError,
  }
}

// 成员行：按当前厂商取对应列，orig 留作脏检查基准（切厂商后重新映射，不跨厂商复用）。
function mapRow(b: any, provider: string) {
  const raw =
    provider === 'feishu' ? b.feishuUserid : provider === 'dingtalk' ? b.dingtalkUserid : b.wecomUserid
  const uid = String(raw || '')
  return { id: Number(b.id) || 0, name: String(b.name || ''), userid: uid, orig: uid }
}

const guard = latestGuard()

Page({
  data: {
    ready: false,
    loading: true,
    channels: [] as any[],
    healthError: '',
    botReady: false,
    botError: '',
    botTesting: false,
    bot: {
      configured: false,
      enabled: false,
      providerLabel: '',
      webhookMasked: '',
      lastError: '',
      lastErrorText: '',
      lastOkText: '',
    },
    appReady: false,
    appError: '',
    appTesting: false,
    mappingSaving: false,
    mappingDirty: false,
    app: {
      provider: 'wecom',
      providerLabel: '企业微信自建应用',
      providerShort: '企业微信',
      configured: false,
      enabled: false,
      corpLabel: 'CorpID',
      agentLabel: 'AgentID',
      secretLabel: 'Secret',
      memberIdLabel: 'userid',
      credentialHint: 'CorpID、AgentID 与 Secret',
      corpId: '',
      agentId: '',
      secretMasked: '',
      lastError: '',
      lastErrorText: '',
      lastOkText: '',
    },
    admins: [] as any[],
    employees: [] as any[],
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
    clearUnsavedAlert()
    guard.cancel()
  },

  onPullDownRefresh() {
    void this.load().finally(() => wx.stopPullDownRefresh())
  },

  onRetry() {
    void this.load()
  },

  async load() {
    const sig = guard.next()
    this.setData({ loading: true, healthError: '', botError: '', appError: '' })
    // 三块并发、各自降级：一个接口失败不让整页变成错误态。
    const [healthRes, botRes, appRes] = await Promise.allSettled([
      adminRequest('GET', '/api/admin/notify/health', undefined, sig),
      adminRequest('GET', '/api/admin/wecom-bot', undefined, sig),
      adminRequest('GET', '/api/admin/wecom-app', undefined, sig),
    ])
    if (!guard.isCurrent(sig)) return

    const val = (res: PromiseSettledResult<any>) => (res.status === 'fulfilled' ? res.value : null)
    const health = val(healthRes)
    const bot = val(botRes)
    const app = val(appRes)
    if (health?.code === 401 || bot?.code === 401 || app?.code === 401) {
      wx.redirectTo({ url: LOGIN_PAGE })
      return
    }
    const errOf = (v: any, fallback: string) => {
      if (!v) return '网络异常，请下拉刷新重试'
      return String(v.msg || fallback)
    }

    if (health && health.code === 0 && health.data) {
      const list = Array.isArray(health.data.channels) ? health.data.channels : []
      this.setData({ channels: list.map(channelView), healthError: '' })
    } else {
      this.setData({ healthError: errOf(health, '读取投递状态失败') })
    }

    if (bot && bot.code === 0 && bot.data) {
      this.applyBot(bot.data)
      this.setData({ botReady: true, botError: '' })
    } else {
      this.setData({ botError: errOf(bot, '读取群机器人配置失败') })
    }

    if (app && app.code === 0 && app.data) {
      this.applyApp(app.data)
      this.setData({ appReady: true, appError: '' })
    } else {
      this.setData({ appError: errOf(app, '读取定向提醒配置失败') })
    }

    this.setData({ loading: false })
  },

  // applyApp 把定向提醒配置与成员映射写回页面。
  // keepMapping=true 用于「发送测试」只刷新配置状态：不重置成员列表，
  // 避免管理员正在改的映射被一次测试点击悄悄清掉。
  applyApp(d: any, keepMapping = false) {
    const provider = providerOf(d?.provider)
    const next: any = {
      provider,
      providerLabel: PROVIDER_LABELS[provider],
      providerShort: PROVIDER_SHORT[provider],
      configured: !!d?.configured,
      enabled: !!d?.enabled,
      corpLabel: CORP_LABELS[provider],
      agentLabel: AGENT_LABELS[provider],
      secretLabel: SECRET_LABELS[provider],
      memberIdLabel: MEMBER_LABELS[provider],
      credentialHint: CREDENTIAL_HINTS[provider],
      corpId: String(d?.corpId || ''),
      agentId: String(d?.agentId || ''),
      secretMasked: String(d?.secretMasked || ''),
      lastError: String(d?.lastError || ''),
      lastErrorText: timeText(d?.lastErrorAt),
      lastOkText: timeText(d?.lastOkAt),
    }
    if (keepMapping) {
      this.setData({ app: { ...this.data.app, ...next } })
      return
    }
    const admins = (Array.isArray(d?.admins) ? d.admins : []).map((b: any) => mapRow(b, provider))
    const employees = (Array.isArray(d?.employees) ? d.employees : []).map((b: any) => mapRow(b, provider))
    this.setData({ app: next, admins, employees, mappingDirty: false })
    syncUnsavedAlert(false)
  },

  applyBot(d: any) {
    const provider = String(d?.provider || '')
    this.setData({
      bot: {
        configured: !!d?.configured,
        enabled: !!d?.enabled,
        providerLabel: BOT_PROVIDER_LABELS[provider] || '',
        webhookMasked: String(d?.webhookMasked || ''),
        lastError: String(d?.lastError || ''),
        lastErrorText: timeText(d?.lastErrorAt),
        lastOkText: timeText(d?.lastOkAt),
      },
    })
  },

  // ---- 成员映射：只改本地输入，保存时只提交变更项 ----

  onMappingInput(e: any) {
    const kind = e.currentTarget.dataset.kind === 'admin' ? 'admin' : 'staff'
    const id = Number(e.currentTarget.dataset.id)
    const value = String((e.detail && e.detail.value) || '')
    const key = kind === 'admin' ? 'admins' : 'employees'
    const rows = (this.data[key] || []).map((r: any) => (r.id === id ? { ...r, userid: value } : r))
    this.setData({ [key]: rows })
    this.refreshMappingDirty()
  },

  refreshMappingDirty() {
    const all = [...this.data.admins, ...this.data.employees]
    const dirty = all.some((r: any) => String(r.userid || '').trim() !== r.orig)
    if (dirty !== this.data.mappingDirty) {
      this.setData({ mappingDirty: dirty })
      syncUnsavedAlert(dirty)
    }
  },

  async onSaveMapping() {
    if (this.data.mappingSaving) return
    const app = this.data.app
    if (!app.configured) {
      wx.showToast({ title: '请先在电脑端配置' + app.providerShort + '应用凭据', icon: 'none' })
      return
    }
    const staffUserids: { [k: string]: string } = {}
    const adminUserids: { [k: string]: string } = {}
    let bad = false
    const collect = (rows: any[], out: { [k: string]: string }) => {
      for (const r of rows) {
        const uid = String(r.userid || '').trim()
        if (uid === r.orig) continue
        if (uid && !USERID_RE.test(uid)) {
          bad = true
          return
        }
        out[String(r.id)] = uid
      }
    }
    collect(this.data.admins, adminUserids)
    collect(this.data.employees, staffUserids)
    if (bad) {
      wx.showToast({
        title: `${app.providerShort} ${app.memberIdLabel} 只能包含字母、数字、下划线、点或连字符（1~64 位）`,
        icon: 'none',
      })
      return
    }
    if (!Object.keys(adminUserids).length && !Object.keys(staffUserids).length) {
      wx.showToast({ title: '没有改动', icon: 'none' })
      return
    }
    this.setData({ mappingSaving: true })
    try {
      // 只传 provider 与变更的映射；凭据字段一律不传，不会覆盖电脑端配置。
      const r = await adminRequest('PUT', '/api/admin/wecom-app', {
        provider: app.provider,
        staffUserids,
        adminUserids,
      })
      if (r.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        // 后端拒绝（成员不属于本企业 / userid 格式等）时保留输入，便于就地改。
        wx.showToast({ title: r.msg || '保存失败，请重试', icon: 'none' })
        return
      }
      if (r.data) this.applyApp(r.data)
      wx.showToast({ title: '映射已保存', icon: 'success' })
    } catch {
      wx.showToast({ title: '网络异常，请稍后重试', icon: 'none' })
    } finally {
      this.setData({ mappingSaving: false })
    }
  },

  // ---- 发送测试：只刷新配置状态，不动正在编辑的映射 ----

  async onTestApp() {
    if (this.data.appTesting) return
    const app = this.data.app
    if (!app.configured || !app.enabled) {
      wx.showToast({ title: '请先在电脑端配置并启用' + app.providerShort + '定向提醒', icon: 'none' })
      return
    }
    this.setData({ appTesting: true })
    try {
      const r = await adminRequest('POST', '/api/admin/wecom-app/test', { userid: '' })
      if (r.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '发送失败，请重试', icon: 'none' })
        return
      }
      if (r.data) this.applyApp(r.data, true)
      wx.showToast({ title: `测试消息已发送，请查看${app.providerShort}消息`, icon: 'none' })
    } catch {
      wx.showToast({ title: '网络异常，请稍后重试', icon: 'none' })
    } finally {
      this.setData({ appTesting: false })
    }
  },

  async onTestBot() {
    if (this.data.botTesting) return
    if (!this.data.bot.configured) {
      wx.showToast({ title: '请先在电脑端配置群机器人', icon: 'none' })
      return
    }
    this.setData({ botTesting: true })
    try {
      const r = await adminRequest('POST', '/api/admin/wecom-bot/test', {})
      if (r.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '发送失败，请重试', icon: 'none' })
        return
      }
      if (r.data) this.applyBot(r.data)
      wx.showToast({ title: '测试消息已发送，请查看群消息', icon: 'none' })
    } catch {
      wx.showToast({ title: '网络异常，请稍后重试', icon: 'none' })
    } finally {
      this.setData({ botTesting: false })
    }
  },
})
