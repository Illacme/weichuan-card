import { request } from './request'
import { SOURCE_COMPANY_ID } from './sourceConfig'

// 订阅消息（微信「一次性订阅」）：审核结果 + 管理员待办提醒 + 新线索提醒，三套模板。
//
// 约束：用户同意一次 → 只能下发一条。所以这里只服务「审核结果」「待办提醒」
// 「新线索」这类低频、用户强预期的事件；**不做**「名片被访问」这种高频提醒——
// 同意一次只收到第一条，之后再也不响，用户会以为功能坏了，那比没有更糟。
//
// 三套模板不能互换：微信按模板计配额，审核结果和新线索都发给员工但语义不同，
// 待办提醒发给管理员。新线索的配额靠员工进「访客线索」页点「续期」再攒一条。
//
// 两个必须记住的接线要点：
//  1. wx.requestSubscribeMessage **必须在用户点击事件的同步栈里调用**。
//     await 之后再调会被微信拒绝（它要靠手势判断「这是用户主动同意的」）。
//     所以本模块拆成两步：页面 onLoad 异步预取模板 ID，
//     点击时调 requestAuditSubscribe()（同步、fire-and-forget）。
//  2. 用户拒绝 / 关掉弹窗都不影响业务：不同意只是收不到通知。
//     绝不能因为没同意就拦住提交——那是拿「通知」去要挟主流程。
//
// 另一个容易踩的点：**模板 ID 必须来自后端**，不能写死在端上。企业独立版
// 各家小程序各有各的模板（与各自 AppID 绑定）；写死会让「平台能发、独立版发不出去」
// 这种问题只在某个客户的真机上暴露。所以预取时要把当前租户 companyId 带给后端，
// 后端据此返回该企业自己的模板（平台模式传 0 回落全局）。

// 模板缓存按租户分维度：模板与 AppID 绑定，企业独立版各家不同；平台模式
// 扫码切到另一家企业后，模板也不同。单值缓存会让第二次预取直接命中上一家的
// 模板 ID，弹窗用了错的模板——用户点了同意却收不到通知，且没有任何报错。
//
// 两套模板来自同一个公开接口，但绝不能混用：微信按模板计一次性订阅配额，
// 收件人和跳转页也不同。Map 的 value 为 undefined 表示没查过；空串表示查过但没有。
type TemplatePair = { audit: string; adminTodo: string; leadNotify: string }
const templateCache = new Map<number, TemplatePair>()

function cachedPair(companyId: number): TemplatePair | undefined {
	return templateCache.get(companyId)
}

// 订阅模板与 AppID 绑定，取值必须对齐「当前跑的是哪个小程序」：
//   · 企业包（SOURCE_COMPANY_ID > 0）锁自己的企业模板；
//   · 平台包（SOURCE_COMPANY_ID = 0）只有平台 AppID，即使扫码/门户粘滞了
//     某家企业（如 101），也必须用 0 取平台全局模板——拿企业自有 AppID 的
//     模板去调平台版 wx.requestSubscribeMessage 会直接 20001 失败，且因为
//     弹窗从未弹出，微信设置页里连「通知管理」都不会出现。
export function defaultSubscribeCompanyId(): number {
  return SOURCE_COMPANY_ID > 0 ? SOURCE_COMPANY_ID : 0
}

// loadAuditTemplate 预取「审核结果通知」的模板 ID。页面 onLoad 调一次即可。
//
// companyId 默认取当前租户（企业独立版恒为锁定值，平台模式为扫码/分享粘滞值）；
// 传 0 或不传时后端回落全局模板。模板与 AppID 绑定，必须问对账号的模板。
//
// 未配置时得到空串，后续 requestAuditSubscribe 直接跳过——不能拿空 tmplIds
// 去调微信（会直接 fail），用户看到的是「点了没反应」。
export async function loadAuditTemplate(companyId: number = defaultSubscribeCompanyId()): Promise<string> {
  const hit = cachedPair(companyId)
  if (hit !== undefined) return hit.audit
  try {
    // companyId>0 才带上（平台模式无粘滞租户时传 0，避免 ?companyId=0 这种无意义参数）
    const r = companyId > 0
      ? await request('GET', '/api/subscribe/config', { companyId })
      : await request('GET', '/api/subscribe/config')
    if (r && r.code === 0 && r.data) {
      // 只有拿到确定结果才缓存：网络异常时不缓存，下次进页面还能再试
      // （缓存空串会让整个会话都收不到通知，而用户完全无从察觉）
      templateCache.set(companyId, {
        audit: (r.data as any).auditTemplateId || '',
        adminTodo: (r.data as any).adminTodoTemplateId || '',
        leadNotify: (r.data as any).leadNotifyTemplateId || '',
      })
    }
  } catch {
    // 静默：通知是可选增强，取不到不该在页面上报错
  }
  return cachedPair(companyId)?.audit || ''
}

// loadAdminTodoTemplate 预取「管理员待办提醒」模板 ID。
// 与审核模板共用一次请求：两次请求只会多打一次公开接口，还可能拿到不一致的租户上下文。
export async function loadAdminTodoTemplate(companyId: number = defaultSubscribeCompanyId()): Promise<string> {
  await loadAuditTemplate(companyId)
  return cachedPair(companyId)?.adminTodo || ''
}

// hasAdminTodoTemplate 供工作台在渲染开关前判断后端是否已配置模板。
// 没配还让用户点「开启提醒」，微信会直接失败，用户只看到「点了没反应」。
export function hasAdminTodoTemplate(companyId: number = defaultSubscribeCompanyId()): boolean {
  return !!cachedPair(companyId)?.adminTodo
}

// 订阅授权结果：accept / reject / ban 是微信回调原值；
// unavailable 表示模板未配置或微信接口调用失败——都不该被当成「用户主动关闭」。
export type AdminTodoSubscribeResult = 'accept' | 'reject' | 'ban' | 'unavailable'

// requestAdminTodoSubscribe 请求管理员待办提醒授权。
//
// **必须在用户点击的同步栈里调用**：前面不能有 await（微信靠手势判定这是用户主动同意）。
// 不返回 Promise：拿到结果后要不要上报后端由页面决定，这里只把结果回调出去。
export function requestAdminTodoSubscribe(
  emit: (result: AdminTodoSubscribeResult) => void,
  companyId: number = defaultSubscribeCompanyId()
): void {
  const id = cachedPair(companyId)?.adminTodo
  if (!id) {
    emit('unavailable')
    return
  }
  wx.requestSubscribeMessage({
    tmplIds: [id],
    success(res: any) {
      const v = res && res[id]
      emit(v === 'accept' ? 'accept' : v === 'ban' ? 'ban' : 'reject')
    },
    fail(err: any) {
      emit('unavailable', failDetail(err))
    },
  })
}

// loadLeadNotifyTemplate 预取「新线索提醒」模板 ID。
// 与另两套共用一次 /api/subscribe/config 请求，不额外打接口。
export async function loadLeadNotifyTemplate(companyId: number = defaultSubscribeCompanyId()): Promise<string> {
  await loadAuditTemplate(companyId)
  return cachedPair(companyId)?.leadNotify || ''
}

// hasLeadNotifyTemplate 供「我的」页开关与线索页续期按钮判断后端是否已配模板。
// 没配就不渲染开关——让用户点一个必然失败的授权窗比没有更糟。
export function hasLeadNotifyTemplate(companyId: number = defaultSubscribeCompanyId()): boolean {
  return !!cachedPair(companyId)?.leadNotify
}

// getLeadNotifySetting 读微信「设置 → 通知管理」里新线索模板的订阅状态。
//
// 为什么需要它：用户在订阅弹窗里勾过「总是保持以上选择，不再询问」后，微信把
// 决定写进设置页，之后 requestSubscribeMessage 不再弹窗、直接按那次的选择回调
// （选了拒绝就永远 reject）。此时续期只提示「未同意」，用户完全不知道去哪改。
//
// wx.getSetting 的 withSubscriptions 只返回**勾过「总是保持」**的模板
// （微信官方口径），所以 itemSettings 里没有本模板 = 用户没做过持久选择，
// 这次就是普通拒绝，不该弹「去设置」误导。查询失败同样回 absent。
export type LeadNotifySetting = 'accept' | 'reject' | 'ban' | 'filter' | 'absent'

function settingStateOf(res: any, tmplId: string): LeadNotifySetting {
  const items = res && res.subscriptionsSetting && res.subscriptionsSetting.itemSettings
  const v = items && items[tmplId]
  return v === 'accept' || v === 'reject' || v === 'ban' || v === 'filter' ? v : 'absent'
}

export function getLeadNotifySetting(companyId: number = defaultSubscribeCompanyId()): Promise<LeadNotifySetting> {
  const id = cachedPair(companyId)?.leadNotify
  if (!id) return Promise.resolve('absent')
  return new Promise((resolve) => {
    wx.getSetting({
      withSubscriptions: true,
      success: (res: any) => resolve(settingStateOf(res, id)),
      fail: () => resolve('absent'),
    })
  })
}

// openSubscribeSetting 拉起微信「设置 → 通知管理」页，让用户自己把留言通知改成接收。
// 微信不允许 App 代改这个开关，也不允许跳到某一行，只能打开设置页并把结果带回。
// 返回用户关掉设置页后该模板的最新状态，供调用方决定提示「已恢复」还是「仍是关闭」。
// 必须在用户点击的同步栈里调用（wx.openSetting 的限制）——调用方在 showModal 的
// confirm 回调里调它，符合微信要求。
export function openSubscribeSetting(companyId: number = defaultSubscribeCompanyId()): Promise<LeadNotifySetting> {
  const id = cachedPair(companyId)?.leadNotify
  return new Promise((resolve) => {
    wx.openSetting({
      withSubscriptions: true,
      success: (res: any) => resolve(settingStateOf(res, id)),
      fail: () => resolve('absent'),
    })
  })
}

// isSubscribeMainSwitchOff 读微信「设置 → 通知管理 → 接收通知」的总开关。
//
// 为什么单独查它：微信错误码 20004「主开关关闭」会让 requestSubscribeMessage
// 直接走 fail 回调（我们归一成 unavailable），而不是 success 里的 reject。
// 用户关了总开关时，任何模板都发不到——只提示「稍后重试」等于让他重试一辈子。
// 用 getSetting 的 subscriptionsSetting.mainSwitch 读，比解析 errCode 稳。
// 查不到 / 查询失败一律回 false（不误导：没证据就说人家关了，用户会去设置里白找）。
export function isSubscribeMainSwitchOff(): Promise<boolean> {
  return new Promise((resolve) => {
    wx.getSetting({
      withSubscriptions: true,
      success: (res: any) => {
        const sub = res && res.subscriptionsSetting
        resolve(!!sub && sub.mainSwitch === false)
      },
      fail: () => resolve(false),
    })
  })
}

// unavailable 有两种，页面要给的说法完全不同：
//   · no-template：企业没配这条模板，用户找管理员才有解，弹「稍后重试」是死胡同；
//   · failed：微信调用失败，页面再去查 getSetting（主开关 / 模板持久拒绝）。
// 不在本文件直接判主开关：errCode 解析不如 getSetting 稳，且页面本来就要查模板级状态。
export type SubscribeFailReason = 'no-template' | 'failed'
export interface SubscribeFailDetail {
  reason: SubscribeFailReason
  // 微信 wx.requestSubscribeMessage fail 的原生错误码/信息：
  // 过去直接吞掉，导致所有失败都变成「授权未完成，请稍后重试」死胡同。
  errCode?: number
  errMsg?: string
}

function failDetail(err: any): SubscribeFailDetail {
  const detail: SubscribeFailDetail = { reason: 'failed' }
  if (err && err.errCode != null) detail.errCode = Number(err.errCode)
  if (err && err.errMsg) detail.errMsg = String(err.errMsg)
  return detail
}

// 三类订阅里「持续型」有两套：新线索提醒、管理员待办提醒。
// 两套的失败原因、引导路径、回来后的状态复核完全同构，收在一处实现，
// 避免改了一套忘了另一套（新版已发生过一次）。
export type SubscribeKind = 'leadNotify' | 'adminTodo' | 'audit'
export type TemplateSetting = LeadNotifySetting
export type SubscribeEmit = (result: AdminTodoSubscribeResult, detail?: SubscribeFailDetail) => void
export interface SubscribeSnapshot {
  mainSwitchOff: boolean
  setting: TemplateSetting
}

function templateIdOf(kind: SubscribeKind, companyId: number): string {
  const pair = cachedPair(companyId)
  if (kind === 'audit') return pair?.audit || ''
  return kind === 'adminTodo' ? (pair?.adminTodo || '') : (pair?.leadNotify || '')
}

function templateLabel(kind: SubscribeKind): string {
  if (kind === 'audit') return '审核结果通知'
  return kind === 'adminTodo' ? '工作任务待办通知' : '留言通知'
}

// 管理员待办模板的设置状态 / 设置页引导，与新员工线索那套同口径。
export function getAdminTodoSetting(companyId: number = defaultSubscribeCompanyId()): Promise<TemplateSetting> {
  const id = templateIdOf('adminTodo', companyId)
  if (!id) return Promise.resolve('absent')
  return new Promise((resolve) => {
    wx.getSetting({
      withSubscriptions: true,
      success: (res: any) => resolve(settingStateOf(res, id)),
      fail: () => resolve('absent'),
    })
  })
}

export function openAdminTodoSetting(companyId: number = defaultSubscribeCompanyId()): Promise<TemplateSetting> {
  const id = templateIdOf('adminTodo', companyId)
  return new Promise((resolve) => {
    wx.openSetting({
      withSubscriptions: true,
      success: (res: any) => resolve(settingStateOf(res, id)),
      fail: () => resolve('absent'),
    })
  })
}

// 审核结果模板也要同样的「设置里关了」识别：申请人在提交时点了拒绝，
// 或勾了「不再询问 + 不接收」，审批结果就永远发不到，而他不会再回来点提交。
export function getAuditTemplateSetting(companyId: number = defaultSubscribeCompanyId()): Promise<TemplateSetting> {
  const id = templateIdOf('audit', companyId)
  if (!id) return Promise.resolve('absent')
  return new Promise((resolve) => {
    wx.getSetting({
      withSubscriptions: true,
      success: (res: any) => resolve(settingStateOf(res, id)),
      fail: () => resolve('absent'),
    })
  })
}

export function openAuditTemplateSetting(companyId: number = defaultSubscribeCompanyId()): Promise<TemplateSetting> {
  const id = templateIdOf('audit', companyId)
  return new Promise((resolve) => {
    wx.openSetting({
      withSubscriptions: true,
      success: (res: any) => resolve(settingStateOf(res, id)),
      fail: () => resolve('absent'),
    })
  })
}

// 一次 getSetting 同时拿「接收通知」总开关与该模板的持久选择：
// 分两次查会在真机上拿到两个不同时刻的状态，弹窗文案就可能自相矛盾。
export function getSubscribeSnapshot(
  kind: SubscribeKind,
  companyId: number = defaultSubscribeCompanyId()
): Promise<SubscribeSnapshot> {
  const id = templateIdOf(kind, companyId)
  return new Promise((resolve) => {
    wx.getSetting({
      withSubscriptions: true,
      success: (res: any) => {
        const sub = res && res.subscriptionsSetting
        resolve({
          mainSwitchOff: !!sub && sub.mainSwitch === false,
          setting: id ? settingStateOf(res, id) : 'absent',
        })
      },
      fail: () => resolve({ mainSwitchOff: false, setting: 'absent' }),
    })
  })
}

// 分流判定：没配模板只能找管理员；主开关关了改总开关；模板长期拒绝改模板行；
// 微信 fail 的 errCode 能补上 getSetting 没证据时的缺口（尤其 20004 / 20001）。
export type SubscribeFailure =
  | 'no-template' | 'main-off' | 'template-off' | 'template-invalid' | 'network' | 'other'

const TEMPLATE_ERR_CODES = [10001, 10004, 20001, 20002, 20003, 20005, 20013]
const NETWORK_ERR_CODES = [10002, 10003]

export function classifySubscribeFailure(
  detail: SubscribeFailDetail | undefined,
  snapshot: SubscribeSnapshot
): SubscribeFailure {
  if (detail && detail.reason === 'no-template') return 'no-template'
  if (detail && detail.errCode === 20004) return 'main-off'
  if (snapshot.mainSwitchOff) return 'main-off'
  if (snapshot.setting === 'reject') return 'template-off'
  if (detail && detail.errCode != null) {
    if (TEMPLATE_ERR_CODES.indexOf(detail.errCode) >= 0) return 'template-invalid'
    if (NETWORK_ERR_CODES.indexOf(detail.errCode) >= 0) return 'network'
  }
  return 'other'
}

// 兜底诊断文案：过去统一弹「授权未完成，请稍后重试」，既不说原因也不给路径。
// 现在把微信 errCode 带出来，让管理员/客服一眼能分清是模板、总开关还是网络。
export function subscribeFailureMessage(detail?: SubscribeFailDetail): string {
  const code = detail && detail.errCode != null ? `（微信错误码 ${detail.errCode}）` : ''
  if (detail && detail.errCode === 20004) {
    return `微信的「接收通知」总开关已关闭，无法弹出订阅授权${code}。请打开微信「我 → 设置 → 新消息通知」中的「接收新消息通知」，再回来点一次。`
  }
  if (detail && detail.errCode != null && NETWORK_ERR_CODES.indexOf(detail.errCode) >= 0) {
    return `微信请求订阅失败，请检查手机网络后再试${code}。`
  }
  if (detail && detail.errCode != null && detail.errCode === 10005) {
    return `微信暂时无法弹出订阅窗口，请重新进入小程序后再点一次${code}。`
  }
  if (detail && detail.errCode != null && TEMPLATE_ERR_CODES.indexOf(detail.errCode) >= 0) {
    return `当前小程序没有可用的订阅模板，请联系平台管理员核对模板配置${code}。`
  }
  return `微信没有完成订阅授权${code}。请确认微信「我 → 设置 → 新消息通知」已开启，再重新点一次。`
}

export function subscribeGuideContent(kind: SubscribeKind, action: string, cause: 'main' | 'template'): string {
  const label = templateLabel(kind)
  const missingNote = '若设置页没有「通知管理」，说明订阅窗口还没成功弹出过，请先到微信「我 → 设置 → 新消息通知」打开「接收新消息通知」。'
  return cause === 'main'
    ? `你在微信里关闭了「接收通知」总开关，任何提醒都发不到。请在下一步的「设置 → 通知管理」里打开「接收通知」，回来再点一次「${action}」。${missingNote}`
    : `你在微信里把「${label}」设成了不接收，所以不会弹订阅窗。请在下一步的「设置 → 通知管理」里，把「${label}」改为「接收」，回来再点一次「${action}」。${missingNote}`
}

// 设置页返回后的提示必须来自复查结果，而不是 openSetting 的返回值。
export function restoredTitle(kind: SubscribeKind, action: string, snapshot: SubscribeSnapshot): string {
  if (snapshot.mainSwitchOff) return '接收通知还没打开'
  if (snapshot.setting === 'reject' || snapshot.setting === 'ban' || snapshot.setting === 'filter') {
    const label = kind === 'audit' ? '审核结果通知' : kind === 'adminTodo' ? '待办通知' : '留言通知'
    return `${label}仍是不接收`
  }
  return `已恢复，再点一次${action}`
}

// requestLeadNotifySubscribe 请求新线索提醒的订阅授权。
// **必须在用户点击的同步栈里调用**：前面不能有 await（微信靠手势判定主动同意）。
// 不返回 Promise：拿到结果后要不要上报后端由页面决定。
export function requestLeadNotifySubscribe(
  emit: (result: AdminTodoSubscribeResult, detail?: SubscribeFailDetail) => void,
  companyId: number = defaultSubscribeCompanyId()
): void {
  const id = cachedPair(companyId)?.leadNotify
  if (!id) {
    emit('unavailable', { reason: 'no-template' })
    return
  }
  wx.requestSubscribeMessage({
    tmplIds: [id],
    success(res: any) {
      const v = res && res[id]
      emit(v === 'accept' ? 'accept' : v === 'ban' ? 'ban' : 'reject')
    },
    fail(err: any) {
      emit('unavailable', failDetail(err))
    },
  })
}

// requestAuditSubscribe 请求订阅授权。
//
// **必须同步调用**（点击事件里直接调，前面不能有 await）。
// 不返回 Promise：微信的回调有 accept / reject / ban 三种，三种都不影响业务，
// 调用方不需要等它，也不该等——等它等于把提交流程卡在一个可选动作上。
//
// 第一个参数兼容旧的数字 companyId（老页面在用）；新页面传回调，
// 好把「没攒到额度」和「设置里长期不接收」区别开，提交后给出路。
// 解绑提醒的端上封装。
//
// 微信一次性订阅的额度必须在用户本人手势栈里攒，服务端无法在解绑瞬间请求授权。
// 所以管理员/员工登录时调这两个函数各攒一条，留给将来「被解绑时收到提醒」用。
//
// 目前复用审核模板通道：额度按「用户 + 模板 + AppID」隔离，而审核结果通知只发给
// 申请人（另一个 openid），不会与被解绑者挤占。语义上单独命名，是为了日后要换
// 独立模板时只改这一处（后端 notifyUnbound 对应改 template 解析），不动各登录页。
export function loadUnbindTemplate(companyId: number = defaultSubscribeCompanyId()): Promise<string> {
  return loadAuditTemplate(companyId)
}

export function requestUnbindSubscribe(companyId: number = defaultSubscribeCompanyId()): void {
  // fire-and-forget：订阅结果不影响登录，也无需引导——用户只是在登录，
  // 攒到额度最好，没攒到（拒了/没配模板）也不该打断登录流程。
  requestAuditSubscribe(undefined, companyId)
}

export function requestAuditSubscribe(
  emitOrCompanyId?: SubscribeEmit | number,
  companyId: number = defaultSubscribeCompanyId()
): void {
  const emit: SubscribeEmit | undefined =
    typeof emitOrCompanyId === 'function' ? emitOrCompanyId : undefined
  const cid = typeof emitOrCompanyId === 'number' ? emitOrCompanyId : companyId
  const id = cachedPair(cid)?.audit
  if (!id) {
    // 未配置 / 预取失败：不弹空窗；但告诉调用方，好在成功页给「查询进度」兜底
    emit?.('unavailable', { reason: 'no-template' })
    return
  }
  wx.requestSubscribeMessage({
    tmplIds: [id],
    success(res: any) {
      const v = res && res[id]
      emit?.(v === 'accept' ? 'accept' : v === 'ban' ? 'ban' : 'reject')
    },
    fail(err: any) {
      emit?.('unavailable', failDetail(err))
    },
  })
}
