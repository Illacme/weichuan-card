// 审核结果订阅消息（一次性订阅）的端上部分。
//
// 这条链路的价值全在「时机」上，最容易做错的两处：
//  1. 把 wx.requestSubscribeMessage 放在 await 之后 —— 微信要求由用户手势
//     同步触发，异步再调会被拒，现象是「点了提交但从来没弹过授权窗」；
//  2. 用户拒绝订阅就拦住提交 —— 通知是可选增强，不能拿它要挟主流程。
// 所以下面的用例既测「发不发」，也测「先后顺序」。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { installPageCapture, capturedPage, makeInstance, installWx, flush } from './helpers/harness'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._a: any[]): Promise<any> => ({})),
  getOpenid: vi.fn(async (): Promise<string> => 'openid-x'),
  ensurePrivacy: vi.fn(async (..._a: any[]): Promise<boolean> => true),
  needConsent: vi.fn(async (..._a: any[]): Promise<boolean> => false),
}))

vi.mock('../utils/request', () => ({
  request: mocks.request,
  assetUrl: (u: string) =>
    u ? (/^https?:\/\//i.test(u) ? u : `https://cdn.test${u.startsWith('/') ? '' : '/'}${u}`) : '',
  apiBaseUrl: () => 'https://api.test',
}))
vi.mock('../utils/wechat', () => ({ getOpenid: mocks.getOpenid }))
// 这组用例按平台级源码语义验证（无锁定租户，模板缓存 key 落在 0）。
vi.mock('../utils/tenant', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/tenant')>()
  return { ...actual, getCompanyId: () => 0 }
})
vi.mock('../utils/privacy', () => ({
  ensurePrivacy: mocks.ensurePrivacy,
  needConsent: mocks.needConsent,
}))

let wxStub: any

beforeEach(() => {
  // 清掉 subscribe.ts 的模块级模板缓存，否则用例之间互相污染
  vi.resetModules()
  installPageCapture()
  wxStub = installWx().wx
  mocks.request.mockReset()
  mocks.request.mockResolvedValue({})
})

// ---- 模板预取与授权请求 ----

describe('utils/subscribe', () => {
  it('预取模板 ID 后缓存，不重复请求', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { auditTemplateId: 'TPL-1' } })
    const { loadAuditTemplate } = await import('../utils/subscribe')

    expect(await loadAuditTemplate()).toBe('TPL-1')
    expect(await loadAuditTemplate()).toBe('TPL-1')
    expect(mocks.request).toHaveBeenCalledTimes(1)
    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/subscribe/config')
  })

  // 企业独立版：预取时要带上 companyId，后端才能返回该企业自己账号下的模板
  // （模板与 AppID 绑定，问错账号会拿到平台的模板，发不出去）。
  // 平台模式（companyId=0/不传）则不带该参数，回落全局模板。
  it('带 companyId 预取：请求带上 companyId 参数', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { auditTemplateId: 'TPL-CO' } })
    const { loadAuditTemplate } = await import('../utils/subscribe')
    expect(await loadAuditTemplate(5)).toBe('TPL-CO')
    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/subscribe/config', { companyId: 5 })
  })

  it('平台模式（companyId=0）预取：不带 companyId 参数', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { auditTemplateId: 'TPL-G' } })
    const { loadAuditTemplate } = await import('../utils/subscribe')
    expect(await loadAuditTemplate(0)).toBe('TPL-G')
    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/subscribe/config')
  })

  // 未配置模板时不能拿空 tmplIds 去调微信：那会直接 fail，
  // 用户看到的是「点了提交但什么都没发生」。
  it('未配置模板：不弹授权窗', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { auditTemplateId: '' } })
    const { loadAuditTemplate, requestAuditSubscribe } = await import('../utils/subscribe')

    expect(await loadAuditTemplate()).toBe('')
    requestAuditSubscribe()
    expect(wxStub.requestSubscribeMessage).not.toHaveBeenCalled()
  })

  it('有模板：tmplIds 传数组', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { auditTemplateId: 'TPL-9' } })
    const { loadAuditTemplate, requestAuditSubscribe } = await import('../utils/subscribe')

    await loadAuditTemplate()
    requestAuditSubscribe()
    expect(wxStub.requestSubscribeMessage).toHaveBeenCalledWith(
      expect.objectContaining({ tmplIds: ['TPL-9'] })
    )
  })

  // 网络异常时**不能缓存空串**：缓存了会让整个会话都收不到通知，
  // 而用户完全无从察觉（审批通过了但手机不响）。
  it('预取失败不缓存，下次还能再试', async () => {
    mocks.request.mockRejectedValueOnce(new Error('boom'))
    const { loadAuditTemplate } = await import('../utils/subscribe')

    expect(await loadAuditTemplate()).toBe('')
    mocks.request.mockResolvedValueOnce({ code: 0, data: { auditTemplateId: 'TPL-2' } })
    expect(await loadAuditTemplate()).toBe('TPL-2')
  })

  // 页面要靠这个原因区分「管理员没配模板」和「微信调用失败」：
  // 前者让用户找管理员，后者才去查微信通知开关。两者都叫 unavailable 会误导游。
  it('新线索模板未配置：回调 unavailable 并带 no-template 原因，不弹窗', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { leadNotifyTemplateId: '' } })
    const { loadLeadNotifyTemplate, requestLeadNotifySubscribe } = await import('../utils/subscribe')
    await loadLeadNotifyTemplate()

    const calls: any[] = []
    requestLeadNotifySubscribe((r, detail) => calls.push([r, detail]))

    expect(wxStub.requestSubscribeMessage).not.toHaveBeenCalled()
    expect(calls).toEqual([['unavailable', { reason: 'no-template' }]])
  })

  it('新线索订阅调用失败：回调 unavailable 并带 failed 原因，由页面查微信设置', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { leadNotifyTemplateId: 'TPL-LEAD' } })
    const { loadLeadNotifyTemplate, requestLeadNotifySubscribe } = await import('../utils/subscribe')
    await loadLeadNotifyTemplate()

    const calls: any[] = []
    wxStub.requestSubscribeMessage.mockImplementationOnce((o: any) =>
      o.fail({ errMsg: 'requestSubscribeMessage:fail' })
    )
    requestLeadNotifySubscribe((r, detail) => calls.push([r, detail]))

    expect(calls).toEqual([['unavailable', { reason: 'failed', errMsg: 'requestSubscribeMessage:fail' }]])
  })

  it('用户拒绝订阅：不抛错、不重试', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { auditTemplateId: 'TPL-1' } })
    const { loadAuditTemplate, requestAuditSubscribe } = await import('../utils/subscribe')
    await loadAuditTemplate()
    wxStub.requestSubscribeMessage.mockImplementationOnce((o: any) =>
      o.fail({ errMsg: 'requestSubscribeMessage:fail auth deny' })
    )

    expect(() => requestAuditSubscribe()).not.toThrow()
    expect(wxStub.requestSubscribeMessage).toHaveBeenCalledTimes(1)
  })

  // 管理员待办模板与审核模板同接口下发，但必须分开缓存、分开授权：
  // 微信按模板计配额，混用会让员工收到管理员待办。
  it('管理员待办模板：同一次请求取回两套模板，不额外打接口', async () => {
    mocks.request.mockResolvedValueOnce({
      code: 0,
      data: { auditTemplateId: 'TPL-AUDIT', adminTodoTemplateId: 'TPL-TODO' },
    })
    const { loadAdminTodoTemplate, hasAdminTodoTemplate, requestAdminTodoSubscribe } = await import('../utils/subscribe')

    expect(await loadAdminTodoTemplate(5)).toBe('TPL-TODO')
    expect(hasAdminTodoTemplate(5)).toBe(true)
    expect(mocks.request).toHaveBeenCalledTimes(1)
    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/subscribe/config', { companyId: 5 })

    const results: string[] = []
    wxStub.requestSubscribeMessage.mockImplementationOnce((o: any) => o.success({ 'TPL-TODO': 'accept' }))
    requestAdminTodoSubscribe((r) => results.push(r), 5)
    expect(wxStub.requestSubscribeMessage).toHaveBeenCalledWith(
      expect.objectContaining({ tmplIds: ['TPL-TODO'] })
    )
    expect(results).toEqual(['accept'])
  })

  it('模板缓存按租户隔离：切企业不复用上一家的模板，切回来也不重复请求', async () => {
    mocks.request
      .mockResolvedValueOnce({ code: 0, data: { auditTemplateId: 'TPL-A', adminTodoTemplateId: 'TODO-A' } })
      .mockResolvedValueOnce({ code: 0, data: { auditTemplateId: 'TPL-B', adminTodoTemplateId: 'TODO-B' } })
    const {
      loadAuditTemplate, loadAdminTodoTemplate, requestAuditSubscribe, requestAdminTodoSubscribe,
    } = await import('../utils/subscribe')

    expect(await loadAuditTemplate(5)).toBe('TPL-A')
    expect(await loadAuditTemplate(9)).toBe('TPL-B')
    expect(mocks.request).toHaveBeenCalledTimes(2)

    // 切回 5：命中本租户缓存，不再打接口
    expect(await loadAuditTemplate(5)).toBe('TPL-A')
    expect(await loadAdminTodoTemplate(5)).toBe('TODO-A')
    expect(mocks.request).toHaveBeenCalledTimes(2)

    // 授权弹窗按传入的租户取模板：9 用 B，5 用 A，不串台
    requestAuditSubscribe(undefined, 9)
    expect(wxStub.requestSubscribeMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ tmplIds: ['TPL-B'] })
    )
    wxStub.requestSubscribeMessage.mockClear()
    const results: string[] = []
    wxStub.requestSubscribeMessage.mockImplementationOnce((o: any) => o.success({ 'TODO-A': 'accept' }))
    requestAdminTodoSubscribe((r) => results.push(r), 5)
    expect(wxStub.requestSubscribeMessage).toHaveBeenCalledWith(
      expect.objectContaining({ tmplIds: ['TODO-A'] })
    )
    expect(results).toEqual(['accept'])
  })

  it('管理员待办模板未配置：不弹窗，回调 unavailable', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { auditTemplateId: 'TPL-AUDIT', adminTodoTemplateId: '' } })
    const { loadAdminTodoTemplate, hasAdminTodoTemplate, requestAdminTodoSubscribe } = await import('../utils/subscribe')

    expect(await loadAdminTodoTemplate()).toBe('')
    expect(hasAdminTodoTemplate()).toBe(false)
    const results: string[] = []
    requestAdminTodoSubscribe((r) => results.push(r))
    expect(wxStub.requestSubscribeMessage).not.toHaveBeenCalled()
    expect(results).toEqual(['unavailable'])
  })

  it('管理员拒绝 / 微信封禁：原样区分，调用方据此决定是否关闭开关', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { adminTodoTemplateId: 'TPL-TODO' } })
    const { loadAdminTodoTemplate, requestAdminTodoSubscribe } = await import('../utils/subscribe')
    await loadAdminTodoTemplate()

    const results: string[] = []
    wxStub.requestSubscribeMessage.mockImplementationOnce((o: any) => o.success({ 'TPL-TODO': 'reject' }))
    requestAdminTodoSubscribe((r) => results.push(r))
    wxStub.requestSubscribeMessage.mockImplementationOnce((o: any) => o.success({ 'TPL-TODO': 'ban' }))
    requestAdminTodoSubscribe((r) => results.push(r))
    expect(results).toEqual(['reject', 'ban'])
  })
})

// ---- 续期被拒后的「设置里关了」识别与设置页引导 ----
// 微信对勾了「总是保持以上选择+拒绝」的模板不再弹窗，直接回 reject。
// 这类用户点续期只看到「未同意」，无从下手；必须读设置状态识别、再引导去设置页。
describe('新线索订阅设置查询与设置页引导', () => {
  async function withLeadTmpl() {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { leadNotifyTemplateId: 'TPL-LEAD' } })
    const sub = await import('../utils/subscribe')
    await sub.loadLeadNotifyTemplate()
    return sub
  }

  it('getLeadNotifySetting：带 withSubscriptions 查设置，返回该模板的状态', async () => {
    const sub = await withLeadTmpl()
    wxStub.getSetting.mockImplementationOnce((o: any) =>
      o.success({ subscriptionsSetting: { itemSettings: { 'TPL-LEAD': 'reject' } } })
    )
    expect(await sub.getLeadNotifySetting()).toBe('reject')
    expect(wxStub.getSetting).toHaveBeenCalledWith(expect.objectContaining({ withSubscriptions: true }))
  })

  it('getLeadNotifySetting：没勾过「总是保持」的模板不在 itemSettings → absent', async () => {
    const sub = await withLeadTmpl()
    wxStub.getSetting.mockImplementationOnce((o: any) =>
      o.success({ subscriptionsSetting: { itemSettings: {} } })
    )
    expect(await sub.getLeadNotifySetting()).toBe('absent')
  })

  it('getLeadNotifySetting：没配模板 / 查询失败都回 absent，不当成「设置里关了」', async () => {
    const sub = await withLeadTmpl()
    wxStub.getSetting.mockImplementationOnce((o: any) => o.fail && o.fail({}))
    expect(await sub.getLeadNotifySetting()).toBe('absent')
  })

  it('openSubscribeSetting：withSubscriptions 打开设置页，返回该模板改后的状态', async () => {
    const sub = await withLeadTmpl()
    wxStub.openSetting.mockImplementationOnce((o: any) =>
      o.success({ subscriptionsSetting: { itemSettings: { 'TPL-LEAD': 'accept' } } })
    )
    expect(await sub.openSubscribeSetting()).toBe('accept')
    expect(wxStub.openSetting).toHaveBeenCalledWith(expect.objectContaining({ withSubscriptions: true }))
  })

  // 微信 20004：用户关了「接收通知」总开关，requestSubscribeMessage 直接 fail。
  // 这个状态用 getSetting 的 mainSwitch 读，不能靠 errCode 字符串解析（不稳）。
  it('isSubscribeMainSwitchOff：mainSwitch=false → true（主开关关了）', async () => {
    const sub = await import('../utils/subscribe')
    wxStub.getSetting.mockImplementationOnce((o: any) =>
      o.success({ subscriptionsSetting: { mainSwitch: false } })
    )
    expect(await sub.isSubscribeMainSwitchOff()).toBe(true)
    expect(wxStub.getSetting).toHaveBeenCalledWith(expect.objectContaining({ withSubscriptions: true }))
  })

  it('isSubscribeMainSwitchOff：mainSwitch=true / 查不到 → false（不误导游）', async () => {
    const sub = await import('../utils/subscribe')
    wxStub.getSetting.mockImplementationOnce((o: any) =>
      o.success({ subscriptionsSetting: { mainSwitch: true } })
    )
    expect(await sub.isSubscribeMainSwitchOff()).toBe(false)
    wxStub.getSetting.mockImplementationOnce((o: any) => o.fail && o.fail({}))
    expect(await sub.isSubscribeMainSwitchOff()).toBe(false)
  })
})

// ---- 页面接线：时机与顺序 ----

// routeRequest 按路径分发桩响应，并把「提交」记进 order（用来断言先后顺序）。
function routeRequest(order: string[], tmplId = 'TPL-1') {
  mocks.request.mockImplementation(async (method: string, path: string) => {
    if (path === '/api/company') return { code: 0, data: { name: '甲公司', shortName: '甲' } }
    if (path === '/api/subscribe/config') return { code: 0, data: { auditTemplateId: tmplId } }
    if (path === '/api/apply/open') {
      order.push('submit')
      return { code: 0 }
    }
    if (path === '/api/employee/me') {
      // GET 是 onLoad 回填资料，PUT 才是提交——只有提交记进 order
      if (method === 'PUT') order.push('submit')
      return { code: 0 }
    }
    return {}
  })
}

function fillApply(p: any) {
  p.onInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '张伟' } })
  p.onInput({ currentTarget: { dataset: { field: 'phone' } }, detail: { value: '13800000000' } })
  p.toggleAgree()
}

describe('申请页提交时订阅审核结果', () => {
  async function applyPage(order: string[], tmplId = 'TPL-1') {
    routeRequest(order, tmplId)
    await import('../pages/apply/open/open')
    const p = makeInstance(capturedPage())
    p.onLoad()
    await flush()
    return p
  }

  // 顺序错了微信会直接拒绝授权（它靠手势判断「用户主动同意」），
  // 而现象只是「从来没弹过窗」，代码看起来完全正常。
  it('先请求订阅，再发提交请求', async () => {
    const order: string[] = []
    const p = await applyPage(order)
    fillApply(p)
    // 改一个字段再提交：无变更会被本地 diff 拦下（第二百零六轮），订阅也不会发生
    p.data.form.title = '高级工程师'
    wxStub.requestSubscribeMessage.mockImplementationOnce((o: any) => {
      order.push('subscribe')
      if (o.success) o.success({})
    })

    await p.onSubmit()

    expect(order).toEqual(['subscribe', 'submit'])
    expect(p.data.submitted).toBe(true)
  })

  it('用户拒绝订阅：提交照样发出去', async () => {
    const order: string[] = []
    const p = await applyPage(order)
    fillApply(p)
    wxStub.requestSubscribeMessage.mockImplementationOnce((o: any) =>
      o.fail({ errMsg: 'requestSubscribeMessage:fail auth deny' })
    )

    await p.onSubmit()

    expect(order).toEqual(['submit'])
    expect(p.data.submitted).toBe(true)
  })

  // 未配置模板时不该弹窗，也不该拦住提交
  it('后端没配模板：不弹窗，提交照常', async () => {
    const order: string[] = []
    const p = await applyPage(order, '')
    fillApply(p)

    await p.onSubmit()

    expect(wxStub.requestSubscribeMessage).not.toHaveBeenCalled()
    expect(p.data.submitted).toBe(true)
  })
})

describe('编辑名片页提交时订阅审核结果', () => {
  it('提交前请求订阅（审核在后台做，员工不在小程序里）', async () => {
    const order: string[] = []
    routeRequest(order)
    await import('../pages/employee/edit/edit')
    const p = makeInstance(capturedPage())
    p.onLoad()
    await flush()
    // 改一个字段再提交：无变更会被本地 diff 拦下（第二百零六轮），订阅也不会发生
    p.data.form.title = '高级工程师'
    wxStub.requestSubscribeMessage.mockImplementationOnce((o: any) => {
      order.push('subscribe')
      if (o.success) o.success({})
    })

    await p.onSubmit()

    expect(order).toEqual(['subscribe', 'submit'])
  })
})

// 审核结果订阅的失败诊断：提交页拿到 reject/unavailable 后要能区别
// 「没配模板 / 总开关关了 / 模板长期不接收」，否则申请人只能干等。
describe('审核结果订阅失败诊断', () => {
  it('请求审核订阅：accept/reject/fail 通过回调原样上报', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { auditTemplateId: 'TPL-AUDIT' } })
    const sub = await import('../utils/subscribe')
    await sub.loadAuditTemplate()

    const got: any[] = []
    wxStub.requestSubscribeMessage.mockImplementationOnce((o: any) => o.success({ 'TPL-AUDIT': 'accept' }))
    sub.requestAuditSubscribe((r, d) => got.push([r, d]))
    wxStub.requestSubscribeMessage.mockImplementationOnce((o: any) => o.success({ 'TPL-AUDIT': 'reject' }))
    sub.requestAuditSubscribe((r, d) => got.push([r, d]))
    wxStub.requestSubscribeMessage.mockImplementationOnce((o: any) => o.fail({}))
    sub.requestAuditSubscribe((r, d) => got.push([r, d]))

    expect(got).toEqual([
      ['accept', undefined],
      ['reject', undefined],
      ['unavailable', { reason: 'failed' }],
    ])
  })

  it('审核模板没配：回调带 no-template，不弹空窗', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { auditTemplateId: '' } })
    const sub = await import('../utils/subscribe')
    await sub.loadAuditTemplate()

    const got: any[] = []
    sub.requestAuditSubscribe((r, d) => got.push([r, d]))
    expect(wxStub.requestSubscribeMessage).not.toHaveBeenCalled()
    expect(got).toEqual([['unavailable', { reason: 'no-template' }]])
  })

  it('一次 getSetting 同时拿到总开关与审核模板状态', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { auditTemplateId: 'TPL-AUDIT' } })
    const sub = await import('../utils/subscribe')
    await sub.loadAuditTemplate()
    wxStub.getSetting.mockImplementationOnce((o: any) =>
      o.success({
        subscriptionsSetting: { mainSwitch: false, itemSettings: { 'TPL-AUDIT': 'reject' } },
      })
    )

    const snap = await sub.getSubscribeSnapshot('audit')
    expect(snap).toEqual({ mainSwitchOff: true, setting: 'reject' })
  })

  it('审核模板的引导文案与设置页返回提示都用「审核结果通知」', async () => {
    const { subscribeGuideContent, restoredTitle } = await import('../utils/subscribe')
    expect(subscribeGuideContent('audit', '重新接收', 'template')).toContain('审核结果通知')
    expect(restoredTitle('audit', '重新接收', { mainSwitchOff: false, setting: 'reject' })).toContain('审核结果通知')
  })
})

// 真机反馈：平台版小程序里粘滞了企业租户后，点「开启提醒」只弹「授权未完成，请稍后重试」，
// 且微信设置页里根本没有「通知管理」。根因是模板与 AppID 绑定，而 fail 的 errCode 被吞掉。
describe('订阅模板 AppID 对齐与微信错误码诊断', () => {
  it('平台包默认订阅租户恒为 0，不受粘滞企业影响（模板与当前 AppID 绑定）', async () => {
    const { defaultSubscribeCompanyId } = await import('../utils/subscribe')
    expect(defaultSubscribeCompanyId()).toBe(0)
  })

  it('fail 带出微信 errCode/errMsg，20004/20001/10003 分别精准分流', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: { adminTodoTemplateId: 'TPL-TODO' } })
    const sub = await import('../utils/subscribe')
    await sub.loadAdminTodoTemplate()

    const got: any[] = []
    wxStub.requestSubscribeMessage.mockImplementationOnce((o: any) =>
      o.fail({ errCode: 20004, errMsg: 'requestSubscribeMessage:fail the main switch is switched off' })
    )
    sub.requestAdminTodoSubscribe((r, d) => got.push([r, d]))
    expect(got[0][0]).toBe('unavailable')
    expect(got[0][1]).toEqual({
      reason: 'failed',
      errCode: 20004,
      errMsg: 'requestSubscribeMessage:fail the main switch is switched off',
    })
    const snap = { mainSwitchOff: false, setting: 'absent' as const }
    expect(sub.classifySubscribeFailure(got[0][1], snap)).toBe('main-off')
    expect(sub.classifySubscribeFailure({ reason: 'failed', errCode: 20001 }, snap)).toBe('template-invalid')
    expect(sub.classifySubscribeFailure({ reason: 'failed', errCode: 10003 }, snap)).toBe('network')
  })

  it('兜底提示带微信错误码，不再只说「授权未完成，请稍后重试」', async () => {
    const { subscribeFailureMessage } = await import('../utils/subscribe')
    const msg = subscribeFailureMessage({ reason: 'failed', errCode: 20001, errMsg: 'No template data return' })
    expect(msg).toContain('20001')
    expect(msg).toContain('模板')
    expect(msg).not.toContain('请稍后重试')
  })

  it('引导文案解释设置页为何没有「通知管理」，并给出总开关路径', async () => {
    const { subscribeGuideContent } = await import('../utils/subscribe')
    const content = subscribeGuideContent('adminTodo', '开启提醒', 'main')
    expect(content).toContain('设置 → 通知管理')
    expect(content).toContain('没有「通知管理」')
    expect(content).toContain('新消息通知')
  })
})
