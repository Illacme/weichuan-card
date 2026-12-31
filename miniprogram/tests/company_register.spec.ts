// 访客自助注册企业页（POST /api/company-register/apply）。
//
// 这是创建全新企业的公开端点，校验漏一条 = 脏申请进审核队列甚至直接开出企业：
//   1. 必填（企业名/联系人/手机/管理员账号/密码）缺一不可；
//   2. 管理员账号格式与后端一致（否则建出的账号登不进去）；
//   3. 隐私明示同意必须勾选（PIPL 告知—同意，后端看不到用户是否真读过）；
//   4. 提交不带 companyId——创建全新企业不属于任何现有租户。
//   5. 自动开通 vs 人工审核的成功页文案不同，自动开通给「去登录后台」入口。

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installPageCapture, capturedPage, makeInstance, installWx, flush } from './helpers/harness'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
  // 回调式订阅：用例自行 mockImplementationOnce 指定 result/detail，
  // 钉死「订阅失败要给成功页反馈」而不是 fire-and-forget 后无人管。
  requestAuditSubscribe: vi.fn(),
  classifySubscribeFailure: vi.fn(() => 'other'),
  // 按 cause 给出不同文案，贴近真实 subscribeGuideContent——
  // 否则「主开关引导」用例根本分不清页面传的是 main 还是 template。
  subscribeGuideContent: vi.fn((_kind: string, _action: string, cause: string) =>
    cause === 'main'
      ? '你关闭了「接收通知」总开关，请在设置 → 通知管理里打开'
      : '你把「审核结果通知」设成了不接收，请在设置 → 通知管理里改为接收'
  ),
}))

vi.mock('../utils/request', () => ({
  request: mocks.request,
}))
vi.mock('../utils/wechat', () => ({
  getOpenid: vi.fn(async () => 'openid-reg'),
}))
vi.mock('../utils/subscribe', () => ({
  loadAuditTemplate: vi.fn(async () => 'tpl-audit'),
  requestAuditSubscribe: mocks.requestAuditSubscribe,
  getSubscribeSnapshot: vi.fn(async () => ({ mainSwitchOff: false, setting: 'absent' })),
  classifySubscribeFailure: mocks.classifySubscribeFailure,
  subscribeGuideContent: mocks.subscribeGuideContent,
  // 贴近真实：打开设置页时才调 wx.openSetting，withSubscriptions 必须带上
  openAuditTemplateSetting: vi.fn(async () => {
    wx.openSetting({ withSubscriptions: true, success: () => {} })
    return 'absent'
  }),
  restoredTitle: vi.fn(() => '已恢复，再点一次重新接收'),
}))

let wxStub: any

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  wxStub = installWx().wx
  mocks.request.mockClear()
  // 路由式默认响应：onLoad 的公开配置读取不抢走用例为提交接口准备的一次性响应
  mocks.request.mockImplementation(async (_method: string, path: string) => {
    if (path === '/api/company-register/config') return { code: 0, enabled: true, autoApprove: false }
    return { code: 0, msg: 'ok' }
  })
})

async function page() {
  await import('../pages/apply/company/company')
  const p = makeInstance(capturedPage())
  p.onLoad()
  await flush()
  return p
}

function fullForm() {
  return {
    companyName: '新星机电',
    shortName: '新星',
    contactName: '王五',
    phone: '13811110001',
    adminUsername: 'newstar',
    adminPassword: 'RegPass123',
  }
}

function lastToast(): string {
  const calls = wxStub.showToast.mock.calls
  return calls.length ? calls[calls.length - 1][0].title : ''
}

function applyCall(): any[] {
  const hit = mocks.request.mock.calls.find((c: any[]) => c[1] === '/api/company-register/apply')
  return hit || []
}

describe('apply/company 注册页', () => {
  it('未勾选隐私同意：不提交', async () => {
    const p = await page()
    p.setData({ form: fullForm(), agreed: false })
    await p.onSubmit()
    await flush()
    expect(applyCall()).toEqual([])
    expect(lastToast()).toContain('隐私政策')
  })

  it('必填缺失：不提交，并指明第一个缺失字段', async () => {
    const p = await page()
    p.setData({ form: { ...fullForm(), phone: '' }, agreed: true })
    await p.onSubmit()
    await flush()
    expect(applyCall()).toEqual([])
    expect(lastToast()).toContain('必填')
    expect(lastToast()).toContain('手机号')
  })

  it('企业名为空时优先提示「企业名称」，不笼统说填完整', async () => {
    const p = await page()
    p.setData({ form: { ...fullForm(), companyName: '' }, agreed: true })
    await p.onSubmit()
    await flush()
    expect(applyCall()).toEqual([])
    expect(lastToast()).toBe('请填写必填项：企业名称')
  })

  it('网络异常：提示且 saving 落下，已填字段不丢', async () => {
    const p = await page()
    const form = fullForm()
    p.setData({ form, agreed: true })
    mocks.request.mockRejectedValueOnce(new Error('timeout'))
    await p.onSubmit()
    await flush()
    expect(lastToast()).toContain('网络异常')
    expect(p.data.saving).toBe(false)
    expect(p.data.submitted).toBe(false)
    expect(p.data.form.companyName).toBe(form.companyName)
  })

  it('管理员账号格式不合法：不提交', async () => {
    const p = await page()
    p.setData({ form: { ...fullForm(), adminUsername: 'bad name!' }, agreed: true })
    await p.onSubmit()
    await flush()
    expect(applyCall()).toEqual([])
    expect(lastToast()).toContain('管理员账号')
  })

  it('管理员密码超 72 字节（中文按 3 字节算）：端上拦住，不发请求', async () => {
    const p = await page()
    p.setData({ form: { ...fullForm(), adminPassword: '密'.repeat(25) }, agreed: true })
    await p.onSubmit()
    await flush()
    expect(applyCall()).toEqual([])
    expect(lastToast()).toBe('管理员密码过长（最多 72 字节），请缩短')
  })

  it('管理员密码 24 个中文 = 72 字节：放行提交', async () => {
    const p = await page()
    p.setData({ form: { ...fullForm(), adminPassword: '密'.repeat(24) }, agreed: true })
    await p.onSubmit()
    await flush()
    expect(applyCall()[1]).toBe('/api/company-register/apply')
    expect(p.data.submitted).toBe(true)
  })

  it('正常提交：带全部字段与 openid，不带 companyId', async () => {
    const p = await page()
    p.setData({ form: fullForm(), agreed: true })
    await p.onSubmit()
    await flush()
    const call = applyCall()
    expect(call[0]).toBe('POST')
    expect(call[1]).toBe('/api/company-register/apply')
    const body = call[2]
    expect(body.companyName).toBe('新星机电')
    expect(body.adminUsername).toBe('newstar')
    expect(body.adminPassword).toBe('RegPass123')
    expect(body.openid).toBe('openid-reg')
    expect(body.agreed).toBe(true)
    expect(body).not.toHaveProperty('companyId', '创建全新企业不该带现有租户 id')
    expect(p.data.submitted).toBe(true)
  })

  it('人工审核结果：成功页显示申请已提交、无「去登录后台」标志', async () => {
    const p = await page()
    mocks.request.mockResolvedValueOnce({ code: 0, msg: '已提交，等待审核', autoApproved: false })
    p.setData({ form: fullForm(), agreed: true })
    await p.onSubmit()
    await flush()
    expect(p.data.submitted).toBe(true)
    expect(p.data.autoApproved).toBe(false)
  })

  it('自动开通结果：成功页标记 autoApproved 并带企业编号', async () => {
    const p = await page()
    mocks.request.mockResolvedValueOnce({ code: 0, msg: '已开通', autoApproved: true, companyId: 101 })
    p.setData({ form: fullForm(), agreed: true })
    await p.onSubmit()
    await flush()
    expect(p.data.submitted).toBe(true)
    expect(p.data.autoApproved).toBe(true)
    expect(p.data.companyId).toBe(101)
  })

  it('入口显示条件：app.json 注册了页面，且「我的」页 WXML 引用了入口', () => {
    const appJson = JSON.parse(
      readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'app.json'), 'utf-8')
    )
    expect(appJson.pages).toContain('pages/apply/company/company')
    const meWxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/me/me.wxml'), 'utf-8'
    )
    expect(meWxml).toContain('showCompanyRegister')
    expect(meWxml).toContain('goCompanyRegister')
  })
})

// 注册申请和「申请加入企业」是两条独立链路，提交后同为一次性订阅通知。
// 订阅没攒到额度 / 用户长期拒收时，必须给第二条路（主动查进度）+ 设置引导，
// 否则申请人提交后除了干等没有任何确认手段。
describe('apply/company 注册结果可查 + 订阅失败引导', () => {
  async function submittedPage(result: string = 'accept', detail?: any) {
    const p = await page()
    p.setData({ form: fullForm(), agreed: true })
    mocks.requestAuditSubscribe.mockImplementationOnce((emit: any) => emit(result, detail))
    mocks.request.mockResolvedValueOnce({ code: 0, msg: 'ok', autoApproved: false, queryToken: 'reg-tok-123' })
    await p.onSubmit()
    await flush()
    return p
  }

  it('提交成功保存查询凭证：用独立 Storage key，不与申请加入企业互相覆盖', async () => {
    const p = await submittedPage()

    // 独立 key 是关键：同一台设备可能既申请加入企业又自助注册企业，
    // 共用一个 key 会让后提交的凭证把前一条覆盖，用户查到别人的状态。
    expect(wxStub.getStorageSync('companyRegisterProgressToken')).toBe('reg-tok-123')
    expect(wxStub.getStorageSync('applyProgressToken')).toBe('')
    expect(p.data.progressToken).toBe('reg-tok-123')
  })

  it('返回页面再进来：从 Storage 恢复凭证，成功页仍能查进度', async () => {
    await submittedPage()
    // 重新加载页面模块（vi.resetModules 已在 beforeEach 做过，这里手动再走一次
    // onLoad 的行为），确认凭证来自独立 key 而不是页面内存
    wxStub.setStorageSync('applyProgressToken', 'other-flow-token')
    vi.resetModules()
    installPageCapture()
    await import('../pages/apply/company/company')
    const fresh = makeInstance(capturedPage())
    fresh.onLoad()
    await flush()

    expect(fresh.data.progressToken).toBe('reg-tok-123')
  })

  it('查进度请求走独立接口，只回状态与驳回理由', async () => {
    const p = await submittedPage()
    mocks.request.mockResolvedValueOnce({
      code: 0,
      data: { status: 'rejected', statusText: '未通过', rejectReason: '企业名不合规' },
    })

    await p.onQueryProgress()
    await flush()

    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/company-register/progress', { token: 'reg-tok-123' })
    expect(p.data.progressText).toBe('未通过')
    expect(p.data.progressReason).toBe('企业名不合规')
    expect(p.data.progressError).toBe('')
  })

  it('通过后提示用自设管理员账号密码登录，不假装有微信一键登录', async () => {
    const p = await submittedPage()
    mocks.request.mockResolvedValueOnce({
      code: 0,
      data: { status: 'approved', statusText: '已开通，请用注册时设置的管理员账号密码登录后台', rejectReason: '' },
    })

    await p.onQueryProgress()
    await flush()

    expect(p.data.progressText).toContain('账号密码')
    expect(p.data.progressReason).toBe('')
  })

  it('凭证失效：给出可见提示，不把旧状态留着骗人', async () => {
    const p = await submittedPage()
    p.setData({ progressText: '旧的' })
    mocks.request.mockResolvedValueOnce({ code: 1, msg: '查询凭证已失效' })

    await p.onQueryProgress()
    await flush()

    expect(p.data.progressError).toContain('失效')
    expect(p.data.progressText).toBe('')
  })

  it('没配模板：提示用进度查询兜底，不弹误导性的「稍后重试」', async () => {
    await submittedPage('unavailable', { reason: 'no-template' })
    await flush()

    expect(lastToast()).toContain('查询进度')
    expect(wxStub.showModal).not.toHaveBeenCalled()
  })

  it('模板被长期设为不接收：弹设置引导，确认后打开设置页', async () => {
    mocks.classifySubscribeFailure.mockReturnValueOnce('template-off')
    wxStub.showModal.mockImplementationOnce((o: any) => o.success && o.success({ confirm: true }))

    await submittedPage('reject')
    await flush()

    expect(wxStub.showModal).toHaveBeenCalledTimes(1)
    const modal = wxStub.showModal.mock.calls[0][0]
    expect(modal.content).toContain('审核结果通知')
    expect(modal.content).toContain('设置 → 通知管理')
    expect(wxStub.openSetting).toHaveBeenCalledWith(expect.objectContaining({ withSubscriptions: true }))
  })

  it('微信接收通知总开关关闭：引导先打开总开关', async () => {
    mocks.classifySubscribeFailure.mockReturnValueOnce('main-off')
    wxStub.showModal.mockImplementationOnce((o: any) => o.success && o.success({ confirm: true }))

    await submittedPage('unavailable', { reason: 'failed' })
    await flush()

    expect(wxStub.showModal.mock.calls[0][0].content).toContain('接收通知')
    expect(wxStub.openSetting).toHaveBeenCalled()
  })

  it('订阅成功：不弹任何引导', async () => {
    await submittedPage('accept')
    await flush()

    expect(wxStub.showModal).not.toHaveBeenCalled()
    expect(wxStub.showToast).not.toHaveBeenCalled()
  })

  it('WXML：人工审核成功页有进度查询入口，自动开通页不展示，且无初始密码字样', async () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/apply/company/company.wxml'), 'utf-8'
    )
    expect(wxml).toContain('查询注册进度')
    expect(wxml).toMatch(/wx:if="\{\{!autoApproved && progressToken\}\}"/)
    expect(wxml).not.toContain('初始密码')
  })
})

// 面向新访客的文案守门：
//  - 只讲「填完能得到什么 / 下一步做什么」，不暴露开通规则来自后台配置或平台后台处理；
//  - 自动开通状态（config.autoApprove=true）才展示「免审资格 + 三个月门户推荐权益」；
//  - 读取失败静默降级为普通注册页，不打断填写。
describe('apply/company 新访客文案与自动开通权益卡', () => {
  const HERE = dirname(fileURLToPath(import.meta.url))
  const WXML = readFileSync(resolve(HERE, '..', 'pages/apply/company/company.wxml'), 'utf-8')

  it('自动开通状态：读到 autoApprove 后展示免审资格与三个月门户推荐权益', async () => {
    mocks.request.mockImplementation(async (_method: string, path: string) =>
      path === '/api/company-register/config'
        ? { code: 0, enabled: true, autoApprove: true }
        : { code: 0, msg: 'ok' }
    )
    const p = await page()

    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/company-register/config')
    expect(p.data.autoApprove).toBe(true)

    // 权益卡仅由 autoApprove 控制显隐，文案是访客视角的两项权益
    expect(WXML).toContain('benefit-box" wx:if="{{autoApprove}}"')
    expect(WXML).toContain('免审资格')
    expect(WXML).toContain('三个月门户推荐权益')
    expect(WXML).toContain('提交成功立即开通')
  })

  it('非自动开通：autoApprove 保持 false，不展示也不报错', async () => {
    const p = await page()
    expect(p.data.autoApprove).toBe(false)
    expect(wxStub.showToast).not.toHaveBeenCalled()
  })

  it('配置读取失败：静默保持不展示，不打断访客填写', async () => {
    mocks.request.mockImplementation(async (_method: string, path: string) => {
      if (path === '/api/company-register/config') throw new Error('connect timeout')
      return { code: 0, msg: 'ok' }
    })
    const p = await page()
    expect(p.data.autoApprove).toBe(false)
    expect(wxStub.showToast).not.toHaveBeenCalled()
  })

  it('访客文案不暴露规则来源：无「后台配置」「平台在后台」「审核队列」等表述', () => {
    expect(WXML).not.toContain('后台配置')
    expect(WXML).not.toContain('后台处理')
    expect(WXML).not.toContain('平台在后台')
    expect(WXML).not.toContain('按后台')
    expect(WXML).not.toContain('审核队列')
    expect(WXML).not.toContain('人工审核')
  })

  it('面向新访客：先讲能得到什么，表单与凭证说明写清用途', () => {
    expect(WXML).toContain('免费开通你的企业电子名片')
    expect(WXML).toContain('统一定制品牌名片、添加员工')
    expect(WXML).toContain('企业信息')
    expect(WXML).toContain('这两项是你以后进入企业后台的账号和密码')
    // 自动开通时按钮与底部提示才承诺「立即开通」，非自动开通只说结果会通知
    expect(WXML).toContain("{{autoApprove ? '立即注册开通' : '提交注册'}}")
    expect(WXML).toContain('提交后企业名片立即开通')
    expect(WXML).toContain('结果会通过微信消息送达')
  })

  it('成功页文案：两种结果都只说结果与下一步，不暴露内部流程', () => {
    expect(WXML).toContain("{{autoApproved ? '企业已开通' : '注册信息已提交'}}")
    expect(WXML).toContain('用刚刚设置的管理员账号和密码进入企业后台')
    expect(WXML).toContain('开通后会通过微信消息通知你')
    expect(WXML).not.toContain('进入审核队列')
    expect(WXML).not.toContain('由平台在后台')
  })
})
