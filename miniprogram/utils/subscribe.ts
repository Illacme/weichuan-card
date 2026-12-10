import { request } from './request'
import { getCompanyId } from './tenant'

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

// loadAuditTemplate 预取「审核结果通知」的模板 ID。页面 onLoad 调一次即可。
//
// companyId 默认取当前租户（企业独立版恒为锁定值，平台模式为扫码/分享粘滞值）；
// 传 0 或不传时后端回落全局模板。模板与 AppID 绑定，必须问对账号的模板。
//
// 未配置时得到空串，后续 requestAuditSubscribe 直接跳过——不能拿空 tmplIds
// 去调微信（会直接 fail），用户看到的是「点了没反应」。
export async function loadAuditTemplate(companyId: number = getCompanyId()): Promise<string> {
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
export async function loadAdminTodoTemplate(companyId: number = getCompanyId()): Promise<string> {
  await loadAuditTemplate(companyId)
  return cachedPair(companyId)?.adminTodo || ''
}

// hasAdminTodoTemplate 供工作台在渲染开关前判断后端是否已配置模板。
// 没配还让用户点「开启提醒」，微信会直接失败，用户只看到「点了没反应」。
export function hasAdminTodoTemplate(companyId: number = getCompanyId()): boolean {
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
  companyId: number = getCompanyId()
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
    fail() {
      emit('unavailable')
    },
  })
}

// loadLeadNotifyTemplate 预取「新线索提醒」模板 ID。
// 与另两套共用一次 /api/subscribe/config 请求，不额外打接口。
export async function loadLeadNotifyTemplate(companyId: number = getCompanyId()): Promise<string> {
  await loadAuditTemplate(companyId)
  return cachedPair(companyId)?.leadNotify || ''
}

// hasLeadNotifyTemplate 供「我的」页开关与线索页续期按钮判断后端是否已配模板。
// 没配就不渲染开关——让用户点一个必然失败的授权窗比没有更糟。
export function hasLeadNotifyTemplate(companyId: number = getCompanyId()): boolean {
  return !!cachedPair(companyId)?.leadNotify
}

// requestLeadNotifySubscribe 请求新线索提醒的订阅授权。
// **必须在用户点击的同步栈里调用**：前面不能有 await（微信靠手势判定主动同意）。
// 不返回 Promise：拿到结果后要不要上报后端由页面决定。
export function requestLeadNotifySubscribe(
  emit: (result: AdminTodoSubscribeResult) => void,
  companyId: number = getCompanyId()
): void {
  const id = cachedPair(companyId)?.leadNotify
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
    fail() {
      emit('unavailable')
    },
  })
}

// requestAuditSubscribe 请求订阅授权。
//
// **必须同步调用**（点击事件里直接调，前面不能有 await）。
// 不返回 Promise：微信的回调有 accept / reject / ban 三种，三种都不影响业务，
// 调用方不需要等它，也不该等——等它等于把提交流程卡在一个可选动作上。
export function requestAuditSubscribe(companyId: number = getCompanyId()): void {
  const id = cachedPair(companyId)?.audit
  if (!id) return // 未配置 / 预取失败：静默跳过，不弹空窗
  wx.requestSubscribeMessage({
    tmplIds: [id],
    success() {},
    fail() {},
  })
}
