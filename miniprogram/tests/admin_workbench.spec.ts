// 小程序「企业管理」工作台与 P1 四个模块页。
//
// 这些页面共用 adminToken 通道，测试钉的是三类会让管理员误判的分支：
// ① 未登录时先闪一下数据；② 旧响应盖掉新筛选；③ 写操作没真正发出去。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  installPageCapture,
  capturedPage,
  makeInstance,
  installWx,
  installApp,
  flush,
} from './helpers/harness'

const mocks = vi.hoisted(() => ({
  adminRequest: vi.fn(async (_m: string, _p: string, _d?: any, _s?: any): Promise<any> => ({})),
  hasAdminToken: vi.fn(() => true),
  markAdminWxBound: vi.fn(),
  hasAdminWxBound: vi.fn(() => false),
  endAdminSession: vi.fn(),
  loadAdminTodoTemplate: vi.fn(async (): Promise<string> => 'TPL-TODO'),
  hasAdminTodoTemplate: vi.fn(() => true),
  requestAdminTodoSubscribe: vi.fn((_emit: any) => {}),
  getAdminTodoSetting: vi.fn((): Promise<string> => Promise.resolve('absent')),
  openAdminTodoSetting: vi.fn((): Promise<string> => Promise.resolve('accept')),
  isSubscribeMainSwitchOff: vi.fn((): Promise<boolean> => Promise.resolve(false)),
  wxLoginCode: vi.fn(async (): Promise<string> => 'login-code-1'),
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  hasAdminToken: mocks.hasAdminToken,
  markAdminWxBound: mocks.markAdminWxBound,
  hasAdminWxBound: mocks.hasAdminWxBound,
}))
vi.mock('../utils/adminEntry', () => ({
  HOME_PAGE: '/pages/admin/home/home',
  LOGIN_PAGE: '/pages/admin/login/login',
  REVIEW_PAGE: '/pages/admin/apply/apply',
  endAdminSession: mocks.endAdminSession,
}))
// 这里刻意不写恒等函数：恒等 mock 会让「页面忘了调 assetUrl」也全绿。
// C1 真实实现由 public_origin_asset_url.spec.ts 用未 mock 的模块单独钉住，
// 这里只负责确认页面确实把列表里的资源 URL 过了一遍这一层。
vi.mock('../utils/subscribe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/subscribe')>()
  return {
    ...actual, // 文案 / 分流 / 复核用真实现：要验证管理员实际看到的话，而不是桩里的假话
    loadAdminTodoTemplate: mocks.loadAdminTodoTemplate,
    hasAdminTodoTemplate: mocks.hasAdminTodoTemplate,
    requestAdminTodoSubscribe: mocks.requestAdminTodoSubscribe,
    getAdminTodoSetting: mocks.getAdminTodoSetting,
    openAdminTodoSetting: mocks.openAdminTodoSetting,
    isSubscribeMainSwitchOff: mocks.isSubscribeMainSwitchOff,
  }
})
vi.mock('../utils/wechat', () => ({ wxLoginCode: mocks.wxLoginCode }))
vi.mock('../utils/request', () => ({
  assetUrl: (s: string) =>
    !s || /^https?:\/\//i.test(s)
      ? s
      : 'https://api.test' + (s.charAt(0) === '/' ? '' : '/') + s,
}))

const SIGNAL = expect.objectContaining({ aborted: expect.any(Boolean) })
const HERE = dirname(fileURLToPath(import.meta.url))
let wxStub: any

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  const installed = installWx()
  wxStub = installed.wx
  installApp({ myStaffId: 0 })
  wxStub.showModal = vi.fn((o: any) => o && o.success && o.success({ confirm: true }))
  mocks.adminRequest.mockReset()
  mocks.adminRequest.mockResolvedValue({ code: 0, data: [], total: 0 })
  mocks.hasAdminToken.mockReset()
  mocks.hasAdminToken.mockReturnValue(true)
  mocks.markAdminWxBound.mockClear()
  mocks.hasAdminWxBound.mockReset()
  mocks.hasAdminWxBound.mockReturnValue(false)
  mocks.endAdminSession.mockClear()
  mocks.loadAdminTodoTemplate.mockReset()
  mocks.loadAdminTodoTemplate.mockResolvedValue('TPL-TODO')
  mocks.hasAdminTodoTemplate.mockReset()
  mocks.hasAdminTodoTemplate.mockReturnValue(true)
  mocks.requestAdminTodoSubscribe.mockReset()
  mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) => emit('accept'))
  mocks.getAdminTodoSetting.mockReset()
  mocks.getAdminTodoSetting.mockResolvedValue('absent')
  mocks.openAdminTodoSetting.mockReset()
  mocks.openAdminTodoSetting.mockResolvedValue('accept')
  mocks.isSubscribeMainSwitchOff.mockReset()
  mocks.isSubscribeMainSwitchOff.mockResolvedValue(false)
  mocks.wxLoginCode.mockReset()
  mocks.wxLoginCode.mockResolvedValue('login-code-1')
})

async function load(path: string) {
  await import(path)
  return makeInstance(capturedPage())
}

describe('工作台首页', () => {
  it('未登录当帧跳登录页，零请求', async () => {
    mocks.hasAdminToken.mockReturnValue(false)
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.ready).toBe(false)
    expect(mocks.adminRequest).not.toHaveBeenCalled()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })

  it('并行拉七个计数与授权/身份状态，401 之外的单项失败不拖垮整页', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/apply/open') return { code: 0, total: 3 }
      if (path === '/api/admin/apply/modify') return { code: 0, total: 2 }
      if (path === '/api/admin/media-checks/config') return { code: 0, data: { risky: 4 } }
      if (path === '/api/admin/employees') return { code: 0, total: 9 }
      if (path === '/api/admin/stats') return { code: 0, data: { summary: { visit: 17 } } }
      if (path === '/api/admin/leads') return { code: 0, data: [], total: 0, summary: { new: 6, following: 1, won: 0, lost: 0 } }
      if (path === '/api/admin/leads/unread') return { code: 0, data: { count: 2 } }
      if (path === '/api/admin/license') return {
        code: 0,
        data: { self: { level: 'warn', title: '授权 2026-12-20 到期，还剩 21 天', edition: '专业版', seatsUsed: 3, seats: 10, renewHint: '请联系服务商续费', consequence: '到期后后台只读' } },
      }
      if (path === '/api/admin/me') return {
        code: 0,
        data: { todoSubscribed: true, username: '周老板', wechatBound: true, wxOpenidMasked: 'oX***abcd' },
      }
      if (path === '/api/me/notify-preference') return {
        code: 0,
        data: {
          role: 'admin', wxSubscribed: true, wxLabel: '待办提醒', directedNotify: true,
          directedProvider: 'dingtalk', directedConfigured: true, directedBound: true,
        },
      }
      return { code: 1 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    // 待联系数只取 summary.new：跟进中 / 已成交不该被算成待办。
    expect(p.data.counts).toEqual({ pending: 3, modify: 2, sec: 4, employees: 9, leads: 6, visit: 17 })
    expect(p.data.reminderOn).toBe(true)
    expect(p.data.adminName).toBe('周老板')
    expect(p.data.wxBound).toBe(true)
    expect(p.data.wxMasked).toBe('oX***abcd')
    // 平台超管口径：/api/admin/me 不回 isPlatform 时按企业管理员处理
    expect(p.data.isPlatform).toBe(false)
    expect(p.data.registerPending).toBe(0)
    // 访客线索待办项带「未读」数（0098）：待联系 6 条里上次看过后新来的 2 条。
    expect(p.data.todos.find((t: any) => t.key === 'lead').unread).toBe(2)
    // 0106：企业配了钉钉定向应用且绑定本人 userid 时，工作台显示本人偏好开关。
    expect(p.data.directedVisible).toBe(true)
    expect(p.data.directedProviderLabel).toBe('钉钉')
    // 十一个 GET 全带 signal：onShow / 下拉并发时旧计数不能盖新计数，旧偏好也不能盖新偏好。
    expect(mocks.adminRequest).toHaveBeenCalledTimes(11)
    for (const c of mocks.adminRequest.mock.calls) {
      expect(c[3]).toEqual(SIGNAL)
    }
    // 平台维度计数与企业维度同批发出，但只有平台超管的结果落地
    expect(mocks.adminRequest).toHaveBeenCalledWith(
      'GET',
      '/api/admin/company-registers',
      { page: 1, size: 1, status: 'pending' },
      SIGNAL,
    )
  })

  // 订阅授权必须在手势里同步发起；拿到 code 与上报后端都放在微信回调里，
  // 否则微信会因「不在用户手势栈里」直接拒绝弹窗。
  it('开启待办提醒：先发授权请求，同意后用新 code 绑定并上报', async () => {
    const order: string[] = []
    mocks.adminRequest.mockImplementation(async (m: string, path: string, data?: any) => {
      if (path === '/api/admin/me') return { code: 0, data: { todoSubscribed: false } }
      if (path === '/api/admin/wechat/subscribe') {
        order.push('report')
        return { code: 0 }
      }
      return { code: 0, total: 0 }
    })
    mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) => {
      order.push('subscribe')
      emit('accept')
    })
    mocks.wxLoginCode.mockImplementation(async () => {
      order.push('login')
      return 'login-code-1'
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.reminderReady).toBe(true)
    expect(p.data.reminderOn).toBe(false)

    p.onToggleReminder()
    await flush()

    expect(order).toEqual(['subscribe', 'login', 'report'])
    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/wechat/subscribe', {
      code: 'login-code-1', accepted: true,
    })
    expect(p.data.reminderOn).toBe(true)
  })

  // 方案 A：微信那次拒绝只是没攒到额度，不能当成「用户不想收待办」。
  // 与新员工线索提醒同口径——开关按当前状态切换，拒绝也要真正开启并绑定 openid。
  it('拒绝授权：仍按当前状态开启并绑定微信，提示记得续期', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me' ? { code: 0, data: { todoSubscribed: false } } : { code: 0 }
    )
    mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) => emit('reject'))
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    p.onToggleReminder()
    await flush()

    expect(mocks.wxLoginCode).toHaveBeenCalledTimes(1)
    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/wechat/subscribe', {
      code: 'login-code-1', accepted: true,
    })
    expect(p.data.reminderOn).toBe(true)
    const toast = wxStub.showToast.mock.calls[wxStub.showToast.mock.calls.length - 1][0].title
    expect(toast).toContain('续期')
  })

  it('未配置模板：不弹授权窗、不写后端，只提示联系平台管理员', async () => {
    mocks.hasAdminTodoTemplate.mockReturnValue(false)
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    p.onToggleReminder()
    await flush()

    expect(p.data.reminderReady).toBe(false)
    expect(mocks.requestAdminTodoSubscribe).not.toHaveBeenCalled()
    expect(mocks.adminRequest).not.toHaveBeenCalledWith('POST', '/api/admin/wechat/subscribe', expect.anything())
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('尚未配置提醒模板') }))
  })

  it('授权未完成 + 微信总开关关闭：引导去「设置 → 通知管理」，不误写开关', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me' ? { code: 0, data: { todoSubscribed: false } } : { code: 0 }
    )
    mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) => emit('unavailable'))
    mocks.isSubscribeMainSwitchOff.mockResolvedValue(true)
    wxStub.showModal = vi.fn() // 这条只看前置说明，不模拟用户点「去设置」
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    p.onToggleReminder()
    await flush()

    expect(mocks.adminRequest).not.toHaveBeenCalledWith('POST', '/api/admin/wechat/subscribe', expect.anything())
    expect(p.data.reminderOn).toBe(false)
    expect(wxStub.showModal).toHaveBeenCalledTimes(1)
    const modal = wxStub.showModal.mock.calls[0][0]
    expect(modal.content).toContain('设置 → 通知管理')
    expect(modal.content).toContain('接收通知')
    expect(modal.content).toContain('开启提醒')
    expect(mocks.openAdminTodoSetting).not.toHaveBeenCalled()
  })

  it('开启提醒引导：确认后打开设置页，回来已恢复 → 提示再点一次开启提醒', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me' ? { code: 0, data: { todoSubscribed: false } } : { code: 0 }
    )
    mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) => emit('unavailable'))
    mocks.isSubscribeMainSwitchOff.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    mocks.getAdminTodoSetting.mockResolvedValue('absent')
    mocks.openAdminTodoSetting.mockResolvedValue('accept')
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    p.onToggleReminder()
    await flush()

    expect(mocks.openAdminTodoSetting).toHaveBeenCalledTimes(1)
    const toast = wxStub.showToast.mock.calls[wxStub.showToast.mock.calls.length - 1][0].title
    expect(toast).toContain('开启提醒')
    expect(mocks.adminRequest).not.toHaveBeenCalledWith('POST', '/api/admin/wechat/subscribe', expect.anything())
  })

  it('开启提醒引导：回来总开关仍关闭 → 如实提示，不谎称已恢复', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me' ? { code: 0, data: { todoSubscribed: false } } : { code: 0 }
    )
    mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) => emit('unavailable'))
    mocks.isSubscribeMainSwitchOff.mockResolvedValueOnce(true).mockResolvedValueOnce(true)
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    p.onToggleReminder()
    await flush()

    const toast = wxStub.showToast.mock.calls[wxStub.showToast.mock.calls.length - 1][0].title
    expect(toast).toContain('接收通知')
    expect(toast).not.toContain('已恢复')
    expect(p.data.reminderOn).toBe(false)
  })

  it('微信模板被封禁：不开启提醒、不写后端，提示联系管理员', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me' ? { code: 0, data: { todoSubscribed: false } } : { code: 0 }
    )
    mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) => emit('ban'))
    wxStub.showModal = vi.fn()
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    p.onToggleReminder()
    await flush()

    expect(p.data.reminderOn).toBe(false)
    expect(mocks.adminRequest).not.toHaveBeenCalledWith('POST', '/api/admin/wechat/subscribe', expect.anything())
    expect(wxStub.showModal.mock.calls[0][0].content).toContain('管理员')
  })

  it('续期：同意只攒一条额度，不改开关也不打后端', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me' ? { code: 0, data: { todoSubscribed: true } } : { code: 0 }
    )
    mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) => emit('accept'))
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    p.onRenewReminder()
    await flush()

    expect(mocks.adminRequest).not.toHaveBeenCalledWith('POST', '/api/admin/wechat/subscribe', expect.anything())
    expect(p.data.reminderOn).toBe(true)
    expect(p.data.reminderRenewing).toBe(false)
    const toast = wxStub.showToast.mock.calls[wxStub.showToast.mock.calls.length - 1][0].title
    expect(toast).toContain('续期')
  })

  it('0099 上次未送达：工作台提示，点补充授权上报后端清标记并恢复', async () => {
    mocks.adminRequest.mockImplementation(async (m: string, path: string, data?: any) => {
      if (path === '/api/admin/me') {
        return { code: 0, data: { todoSubscribed: true, todoNotifyFailed: true } }
      }
      if (m === 'POST' && path === '/api/admin/wechat/subscribe') return { code: 0 }
      return { code: 0, data: [], total: 0 }
    })
    mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) => emit('accept'))
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.reminderOn).toBe(true)
    expect(p.data.reminderFailed).toBe(true)

    p.onRenewReminder()
    await flush()

    // 补充授权必须带上新 code 上报后端，后端才会清掉「未送达」标记
    expect(mocks.adminRequest).toHaveBeenCalledWith(
      'POST', '/api/admin/wechat/subscribe', { code: 'login-code-1', accepted: true }
    )
    expect(p.data.reminderFailed).toBe(false)
    expect(p.data.reminderOn).toBe(true)
    expect(p.data.reminderRenewing).toBe(false)
    expect(p.data.reminderBusy).toBe(false)
    const toast = wxStub.showToast.mock.calls[wxStub.showToast.mock.calls.length - 1][0].title
    expect(toast).toContain('补充授权')
  })

  it('0099 续期 + 模板长期设成不接收：引导把「工作任务待办通知」改为接收', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me' ? { code: 0, data: { todoSubscribed: true } } : { code: 0 }
    )
    mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) => emit('reject'))
    mocks.getAdminTodoSetting.mockResolvedValue('reject')
    wxStub.showModal = vi.fn()
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    p.onRenewReminder()
    await flush()

    expect(wxStub.showModal).toHaveBeenCalledTimes(1)
    const modal = wxStub.showModal.mock.calls[0][0]
    expect(modal.content).toContain('工作任务待办通知')
    expect(modal.content).toContain('设置 → 通知管理')
    expect(modal.content).toContain('续期')
    expect(mocks.adminRequest).not.toHaveBeenCalledWith('POST', '/api/admin/wechat/subscribe', expect.anything())
  })

  it('微信报模板不匹配（20001）：明确提示联系平台管理员核对模板，不再弹「授权未完成」', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me' ? { code: 0, data: { todoSubscribed: false } } : { code: 0 }
    )
    mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) =>
      emit('unavailable', { reason: 'failed', errCode: 20001, errMsg: 'No template data return' })
    )
    wxStub.showModal = vi.fn()
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    p.onToggleReminder()
    await flush()

    expect(wxStub.showToast).not.toHaveBeenCalledWith(expect.objectContaining({ title: '授权未完成，请稍后重试' }))
    expect(wxStub.showModal).toHaveBeenCalledTimes(1)
    const modal = wxStub.showModal.mock.calls[0][0]
    expect(modal.content).toContain('20001')
    expect(modal.content).toContain('模板')
    expect(modal.showCancel).toBe(false)
  })

  it('绑定入口：未绑定时取新 code 绑定，成功后刷新身份并记住免密状态', async () => {
    let meCalls = 0
    mocks.adminRequest.mockImplementation(async (_m: string, path: string, data?: any) => {
      if (path === '/api/admin/me') {
        meCalls += 1
        return {
          code: 0,
          data: { todoSubscribed: false, username: '周老板', wechatBound: meCalls > 1, wxOpenidMasked: '' },
        }
      }
      if (path === '/api/admin/wechat/bind') return { code: 0 }
      return { code: 0, data: [], total: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    p.onBindWechat()
    await flush()

    expect(mocks.wxLoginCode).toHaveBeenCalledTimes(1)
    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/wechat/bind', { code: 'login-code-1' })
    expect(mocks.markAdminWxBound).toHaveBeenCalledTimes(1)
    expect(meCalls).toBeGreaterThanOrEqual(2)
    expect(p.data.wxBound).toBe(true)
    expect(wxStub.showToast.mock.calls[wxStub.showToast.mock.calls.length - 1][0].title).toContain('已绑定')
  })

  it('绑定入口：已绑定时先确认换绑，取消就不打微信也不打后端', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me'
        ? { code: 0, data: { todoSubscribed: false, username: '周老板', wechatBound: true, wxOpenidMasked: 'oX***abcd' } }
        : { code: 0 }
    )
    wxStub.showModal = vi.fn((o: any) => o && o.success && o.success({ confirm: false }))
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    p.onBindWechat()
    await flush()

    expect(wxStub.showModal.mock.calls[0][0].content).toContain('替换')
    expect(mocks.wxLoginCode).not.toHaveBeenCalled()
    expect(mocks.adminRequest).not.toHaveBeenCalledWith('POST', '/api/admin/wechat/bind', expect.anything())
  })

  // 本机微信已绑定（hasAdminWxBound 置位）时，页面必须说「本机微信已绑定」，
  // 绝不能再提示「用本机微信替换绑定」——绑的就是自己，替换是句废话。
  it('本机微信就是绑定微信：显示本机已绑定，不提示替换', async () => {
    mocks.hasAdminWxBound.mockReturnValue(true)
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me'
        ? { code: 0, data: { todoSubscribed: false, username: '周老板', wechatBound: true, wxOpenidMasked: 'oX***abcd' } }
        : { code: 0 }
    )
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    expect(p.data.wxBound).toBe(true)
    expect(p.data.wxSelfBound).toBe(true)
  })

  // 本机没绑过、但服务端账号绑着别处微信：这才是「替换绑定」唯一合理的场景。
  it('绑定的是别处微信：wxSelfBound=false，仍提示替换', async () => {
    mocks.hasAdminWxBound.mockReturnValue(false)
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me'
        ? { code: 0, data: { todoSubscribed: false, username: '周老板', wechatBound: true, wxOpenidMasked: 'oX***abcd' } }
        : { code: 0 }
    )
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    expect(p.data.wxBound).toBe(true)
    expect(p.data.wxSelfBound).toBe(false)
  })

  it('WXML 账号区按三态渲染：本机已绑定不显示替换按钮（源码级）', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    expect(wxml).toContain('wxSelfBound')
    // 替换按钮只在「绑了、但不是本机」时出现
    expect(wxml).toMatch(/wx:if="\{\{wxBound && !wxSelfBound\}\}"/)
    expect(wxml).toContain('用本机微信替换绑定')
    // 本机已绑定时展示独立文案，不再出现替换字样
    expect(wxml).toContain('本机微信已绑定')
    expect(wxml).toContain('wx:elif="{{wxSelfBound}}"')
  })

  it('WXML：账号区有显式绑定入口，退出登录是独立醒目按钮（源码级）', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    expect(wxml).toContain('onBindWechat')
    expect(wxml).toContain('adm-account')
    expect(wxml).toContain('wxBound')
    expect(wxml).toContain('adm-logout-btn')
    expect(wxml).not.toContain('class="adm-logout"')
  })

  it('WXML：开启后有续期入口，且不显示假额度（源码级）', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    expect(wxml).toContain('onRenewReminder')
    expect(wxml).toContain('reminderOn')
    expect(wxml).not.toContain('额度剩')
  })

  it('0099 WXML/WXSS：未送达时显示「上次未送达」并把续期改成「补充授权」（源码级）', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    expect(wxml).toContain('reminderFailed')
    expect(wxml).toContain('上次未送达')
    expect(wxml).toContain('补充授权')
    expect(wxml).toMatch(/reminderOn \? \(reminderFailed \? 'warn' : 'on'\)/)
    const wxss = readFileSync(resolve(HERE, '../pages/admin/home/home.wxss'), 'utf-8')
    expect(wxss).toContain('.adm-tool-state.warn')
    expect(wxss).toMatch(/\.adm-tool-state\.warn \{[^}]*var\(--wc-primary\)/)
  })

  it('待办清单按「谁在等」排序：开通/修改（客户在等）→ 线索（商机）→ 违规（合规），0 条也保留入口', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/apply/open') return { code: 0, total: 5 }
      if (path === '/api/admin/apply/modify') return { code: 0, total: 0 }
      if (path === '/api/admin/media-checks/config') return { code: 0, data: { risky: 2 } }
      if (path === '/api/admin/leads') return { code: 0, data: [], total: 0, summary: { new: 1 } }
      return { code: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.todos.map((t: any) => [t.key, t.count, t.url])).toEqual([
      ['open', 5, '/pages/admin/apply/apply?tab=open'],
      ['modify', 0, '/pages/admin/apply/apply?tab=modify'],
      ['lead', 1, '/pages/admin/leads/leads'],
      ['sec', 2, '/pages/admin/sec/sec'],
    ])
    // 副文案随 count 变化：有单才说「谁在等」驱动点击，0 条不说会造成误导的紧迫话术。
    // 这里 modify=0，应是中性文案；其余 >0 保留 urgency。
    expect(p.data.todos.map((t: any) => t.desc)).toEqual(['客户在等', '暂无待处理', '商机会流失', '需及时处理'])
    p.onCardTap({ currentTarget: { dataset: { url: '/pages/admin/apply/apply?tab=modify' } } })
    expect(wxStub.navigateTo).toHaveBeenCalledWith({ url: '/pages/admin/apply/apply?tab=modify' })
  })

  // 重构核心：四支待办队列只在清单里各出现一次，顶部总览只给一个合计，
  // 绝不能再有第二组卡片把它们重新画一遍（那正是「上面待办、下面待办清单」的困惑源头）。
  it('待办总数 = 四队列之和，且 WXML 不再重复渲染这四个计数', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/apply/open') return { code: 0, total: 5 }
      if (path === '/api/admin/apply/modify') return { code: 0, total: 3 }
      if (path === '/api/admin/media-checks/config') return { code: 0, data: { risky: 2 } }
      if (path === '/api/admin/leads') return { code: 0, data: [], total: 0, summary: { new: 4 } }
      return { code: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.todoTotal).toBe(14)

    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    // 四个待办计数只能经 todos 的 {{item.count}} 出现一次
    for (const key of ['leads', 'pending', 'modify', 'sec']) {
      expect(wxml, `待办计数 ${key} 不该在 WXML 里二次渲染`).not.toContain(`{{counts.${key}}}`)
    }
    expect(wxml).toContain('{{item.count}}')
  })

  it('WXML 只有一个待办区：没有第二组卡片网格重复列待办', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    expect(wxml).toContain('待办清单')
    expect(wxml).toContain('wx:for="{{todos}}"')
    // 旧的「待办」「常用」两组卡片已移除：不再有待办卡片标签与卡片计数
    expect(wxml).not.toContain('adm-card-num')
    expect(wxml).not.toContain('>审核管理<')
    expect(wxml).not.toContain('>修改审核<')
    expect(wxml).not.toContain('>内容安全<')
  })

  // 真机反馈①：导航栏已经有「企业管理」，内容区再画一个大标题是重复。
  it('WXML 内容区不再重复渲染「企业管理」大标题', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    expect(wxml).not.toContain('adm-title')
    expect(wxml).not.toContain('>企业管理<')
  })

  it('WXML 副标题动态：有单显示件数，0 单不说「0 件事等你处理」', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    expect(wxml).toContain('todoTotal > 0')
    expect(wxml).toContain('今天没有待处理事项')
    // 件数文案必须带 wx:if 条件，0 时走 else 的完成态，不能无条件显示「0 件事」
    const withCount = wxml.indexOf('今天有 {{todoTotal}} 件事等你处理')
    expect(withCount).toBeGreaterThan(-1)
    expect(wxml.slice(withCount - 120, withCount)).toContain('todoTotal > 0')
  })

  // 真机反馈②：全 0 时是「都处理完了」的正反馈，不是满屏五个 0。
  it('WXML 全 0 时显示完成态，不渲染四行清单的零值', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    expect(wxml).toContain('全部处理完了')
    // 待办卡自身必须以 todoTotal>0 为条件；只检查字符串存在是假守门，
    // 因为副标题也用了 todoTotal>0，改成 todos.length 会漏掉。
    expect(wxml).toContain('<view class="adm-todo-card" wx:elif="{{todoTotal > 0}}">')
    expect(wxml).toContain('adm-todo-card-done')
    // 完成态内不摆四行 0 值
    const doneAt = wxml.indexOf('全部处理完了')
    const listAt = wxml.indexOf('wx:for="{{todos}}"')
    expect(doneAt).toBeGreaterThan(-1)
    expect(listAt).toBeGreaterThan(-1)
  })

  // 真机反馈④：license=null（平台模式常见）时连「授权状态」标题一起隐藏。
  it('WXML 授权区标题随 license 条件渲染，无空标题', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    const titleAt = wxml.indexOf('授权状态')
    expect(titleAt).toBeGreaterThan(-1)
    // 标题必须被 wx:if="{{license}}" 包住，或紧邻的下一处就是 license 条件
    const around = wxml.slice(titleAt - 60, titleAt + 120)
    expect(around).toMatch(/wx:if="\{\{license\}\}"/)
  })

  // 真机反馈⑤：续期条并入「待办提醒」工具行，不再是一条无归属的孤儿。
  it('WXML 续期入口并入待办提醒工具行，移除独立续期条', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    expect(wxml).not.toContain('adm-reminder-strip')
    expect(wxml).toContain('onRenewReminder')
    const renewAt = wxml.indexOf('onRenewReminder')
    const toolAt = wxml.indexOf('adm-tool-reminder')
    expect(toolAt).toBeGreaterThan(-1)
    expect(renewAt).toBeGreaterThan(toolAt)
  })

  // 提醒开关是低频配置，不应占据首屏标题右侧的黄金位置；
  // 下沉到「工具与设置」区，但功能（开关 + 续期）完整保留。
  it('WXML 待办提醒开关下沉到工具区，不再占据首屏标题区', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    // 截到错误提示块之前才是完整标题区；截到第一个 </view> 只会拿到标题内层，
    // 那样即使把开关挪回标题也抓不到（假守门）。
    const headStart = wxml.indexOf('<view class="adm-head">')
    const headEnd = wxml.indexOf('<view class="adm-tip', headStart)
    expect(headStart).toBeGreaterThanOrEqual(0)
    expect(headEnd).toBeGreaterThan(headStart)
    const head = wxml.slice(headStart, headEnd)
    expect(head).not.toContain('onToggleReminder')
    expect(wxml).toContain('工具与设置')
    expect(wxml).toContain('onToggleReminder')
    expect(wxml).toContain('onRenewReminder')
  })

  it('授权卡只读：显示本企业档位，点开只说后果与续费路径', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/license') return {
        code: 0,
        data: { self: { level: 'expired', title: '授权已于 2026-11-01 到期', edition: '专业版', seatsUsed: 3, seats: 0, renewHint: '请联系服务商续费', consequence: '到期后后台只读' } },
      }
      return { code: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.license).toEqual(expect.objectContaining({
      level: 'expired', badge: '已到期', seatsText: '3/不限',
    }))
    p.onLicenseTap()
    expect(wxStub.showModal).toHaveBeenCalledWith(expect.objectContaining({
      title: '授权已于 2026-11-01 到期',
      content: expect.stringContaining('请联系服务商续费'),
      showCancel: false,
    }))
  })

  it('授权 level=none 时不显示空卡', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/license') return { code: 0, data: { self: { level: 'none', title: '授权不过期' } } }
      return { code: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.license).toBeNull()
    p.onLicenseTap()
    expect(wxStub.showModal).not.toHaveBeenCalled()
  })

  it('卡片按 data-url 跳转，退出走 endAdminSession', async () => {
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    p.onCardTap({ currentTarget: { dataset: { url: '/pages/admin/stat/stat' } } })
    expect(wxStub.navigateTo).toHaveBeenCalledWith({ url: '/pages/admin/stat/stat' })
    await p.onLogout()
    expect(mocks.endAdminSession).toHaveBeenCalled()
  })

  // 内容安全总闸关掉后，手机的「违规图片」待办入口也要一起消失——
  // 与 PC 后台侧栏同一口径：功能关了还留个空壳待办会误导「功能还在」。
  it('内容安全开关关闭时，违规图片待办入口消失且不计入待办总数', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/apply/open') return { code: 0, total: 5 }
      if (path === '/api/admin/apply/modify') return { code: 0, total: 3 }
      // 开关关掉，但 config 仍可能回历史 risky 数——必须是开关说了算，不是计数说了算
      if (path === '/api/admin/media-checks/config') return { code: 0, data: { enabled: false, risky: 2 } }
      if (path === '/api/admin/leads') return { code: 0, data: [], total: 0, summary: { new: 4 } }
      return { code: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.todos.map((t: any) => t.key)).toEqual(['open', 'modify', 'lead'])
    // 关掉的队列不能混进待办总数（否则标题还是提示「有 N 件事等你处理」）
    expect(p.data.todoTotal).toBe(12) // 5 + 3 + 4，不含 sec 的 2
    // counts.sec 归零，避免 WXML 里任何残留引用把它又画出来
    expect(p.data.counts.sec).toBe(0)
  })

  it('内容安全开关缺省（后端未升级不回 enabled）时待办照常显示，fail-open', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/media-checks/config') return { code: 0, data: { risky: 2 } }
      if (path === '/api/admin/leads') return { code: 0, data: [], total: 0, summary: { new: 1 } }
      return { code: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.todos.map((t: any) => t.key)).toContain('sec')
  })

  // 真机反馈：有需要处理的事项时，进管理员页顶部会先闪一下「全部处理完了」，
  // 再切成待办清单。根因是 ready=true 而 8 个 GET 还没回来时 todoTotal 恒为 0，
  // WXML 的 wx:else 立刻渲染完成态。首轮必须先出加载态，拿到结果才判完成。
  it('首屏待办未就绪时停在加载态，不闪「全部处理完了」', async () => {
    let release: ((v: any) => void) | null = null
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/apply/open') {
        return new Promise<any>((resolve) => { release = resolve })
      }
      return { code: 0, total: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    expect(p.data.todoReady).toBe(false)
    expect(p.data.todoTotal).toBe(0)
    release!({ code: 0, total: 3 })
    await flush()
    expect(p.data.todoReady).toBe(true)
    expect(p.data.todoTotal).toBe(3)
  })

  // 四支待办来源只要有一支没查成功，「0」就不可信，绝不能报完成态。
  it('任一待办队列加载失败时 todoReady=false，不把「没查到」说成「全部处理完了」', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/apply/open') return { code: 1, msg: '服务异常' }
      return { code: 0, total: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.todoReady).toBe(false)
    expect(p.data.error).toBe('')
    // 剥掉注释再判顺序：注释里解释「不要闪全部处理完了」也会命中字面量
    const code = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
      .replace(/<!--[\s\S]*?-->/g, '')
    expect(code).toMatch(
      /<view class="adm-todo-card adm-todo-card-loading" wx:if="\{\{!todoReady && !error\}\}">/
    )
    expect(code.indexOf('adm-todo-card-loading')).toBeLessThan(code.indexOf('全部处理完了'))
  })

  it('下拉刷新期间保留上次待办结果，不闪完成态', async () => {
    let release: ((v: any) => void) | null = null
    let first = true
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/apply/open') {
        if (first) {
          first = false
          return { code: 0, total: 4 }
        }
        return new Promise<any>((resolve) => { release = resolve })
      }
      return { code: 0, total: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.todoReady).toBe(true)
    expect(p.data.todoTotal).toBe(4)

    p.onPullDownRefresh()
    expect(p.data.todoReady).toBe(true)
    expect(p.data.todoTotal).toBe(4)
    release!({ code: 0, total: 2 })
    await flush()
    expect(p.data.todoTotal).toBe(2)
  })

  it('WXML 菜单顺序：企业信息在内容管理之前，并单列「页面样式」高级设置入口', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    const infoAt = wxml.indexOf('/pages/admin/company/company')
    const contentAt = wxml.indexOf('/pages/admin/content/content')
    const styleAt = wxml.indexOf('/pages/admin/style/style')
    expect(infoAt, '缺少企业信息入口').toBeGreaterThan(-1)
    expect(contentAt, '缺少内容管理入口').toBeGreaterThan(infoAt)
    expect(styleAt, '缺少页面样式入口').toBeGreaterThan(contentAt)
    expect(wxml).toContain('>企业信息<')
    expect(wxml).toContain('>内容管理<')
    expect(wxml).toContain('>页面样式<')
  })

  it('未读接口失败按 0 处理不拖垮整页；wxml 未读胶囊只在 unread > 0 时渲染', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/leads') return { code: 0, data: [], total: 0, summary: { new: 3 } }
      if (path === '/api/admin/leads/unread') throw new Error('net')
      if (path === '/api/admin/me') return { code: 0, data: {} }
      return { code: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.error).toBe('')
    expect(p.data.todos.find((t: any) => t.key === 'lead').count).toBe(3)
    expect(p.data.todos.find((t: any) => t.key === 'lead').unread).toBe(0)

    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf8')
    expect(wxml).toMatch(/class="adm-todo-unread"[^>]*wx:if="\{\{item\.unread > 0\}\}"/)
    expect(wxml).toContain('{{item.unread}} 条未读')
    const wxss = readFileSync(resolve(HERE, '../pages/admin/home/home.wxss'), 'utf8')
    expect(wxss).toContain('.adm-todo-unread {')
  })

  it('0106 本人定向提醒：未绑定不显示，关闭/恢复只提交 directedNotify 且不接 signal', async () => {
    let bound = false
    mocks.adminRequest.mockImplementation(async (m: string, path: string, data?: any) => {
      if (path === '/api/me/notify-preference') {
        if (m === 'PUT') return {
          code: 0,
          data: {
            role: 'admin', wxSubscribed: true, wxLabel: '待办提醒', directedNotify: !!data?.directedNotify,
            directedProvider: 'wecom', directedConfigured: true, directedBound: true,
          },
        }
        return {
          code: 0,
          data: {
            role: 'admin', wxSubscribed: true, wxLabel: '待办提醒', directedNotify: true,
            directedProvider: 'wecom', directedConfigured: true, directedBound: bound,
          },
        }
      }
      return { code: 0, data: [], total: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.directedVisible).toBe(false)
    p.onToggleDirectedNotify()
    await flush()
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[0] === 'PUT' && c[1] === '/api/me/notify-preference')).toBe(false)

    bound = true
    p.onShow()
    await flush()
    expect(p.data.directedVisible).toBe(true)
    expect(p.data.directedNotify).toBe(true)
    p.onToggleDirectedNotify()
    await flush()
    expect(mocks.adminRequest).toHaveBeenCalledWith('PUT', '/api/me/notify-preference', { directedNotify: false })
    expect(p.data.directedNotify).toBe(false)
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '已关闭定向提醒' }))
    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT' && c[1] === '/api/me/notify-preference')[0]
    expect(put[3]).toBeUndefined()
  })
})

describe('平台超管工作台', () => {
  it('isPlatform=true 时落 registerPending，WXML 平台管理区块只在平台超管渲染', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/me') {
        return { code: 0, data: { isPlatform: true, username: '平台运营', todoSubscribed: true } }
      }
      if (path === '/api/admin/company-registers') return { code: 0, data: [], total: 3 }
      return { code: 0, total: 0, data: {} }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.isPlatform).toBe(true)
    expect(p.data.registerPending).toBe(3)
    // 企业维度队列对平台超管为空，不能把「没查到」说成「全部处理完了」
    expect(p.data.todoTotal).toBe(0)

    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    const start = wxml.indexOf('<!-- 平台超管专属区块')
    const end = wxml.indexOf('<!--', start + 1)
    expect(start, '缺少平台管理区块').toBeGreaterThan(-1)
    const blockEnd = wxml.indexOf('</block>', start)
    expect(blockEnd).toBeGreaterThan(start)
    const block = wxml.slice(start, blockEnd)
    expect(block).toContain('wx:if="{{isPlatform}}"')
    expect(block).toContain('企业注册审核')
    expect(block).toContain('/pages/admin/company-register/company-register')
    expect(block).toContain('registerPending')
    // 待办提醒开关沿用工作台原有行，平台超管同样可用
    expect(wxml).toContain('bindtap="onToggleReminder"')
  })

  it('企业管理员（isPlatform=false）即使接口意外回总数也不展示平台计数', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/me') return { code: 0, data: { isPlatform: false } }
      if (path === '/api/admin/company-registers') return { code: 0, data: [], total: 9 }
      return { code: 0, total: 0, data: {} }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.isPlatform).toBe(false)
    expect(p.data.registerPending).toBe(0)
  })

  it('平台超管提醒模板缺失：文案指向平台管理员配置，不说「联系平台管理员开启」', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me' ? { code: 0, data: { isPlatform: true, todoSubscribed: false } } : { code: 0 }
    )
    mocks.hasAdminTodoTemplate.mockReturnValue(false)
    mocks.loadAdminTodoTemplate.mockResolvedValue('')
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.reminderReady).toBe(false)
    p.diagnoseReminderFailure('开启', { reason: 'no-template' } as any)
    expect(wxStub.showModal).toHaveBeenCalledWith(expect.objectContaining({
      title: '通知暂不可用',
      content: expect.stringContaining('平台还没配置注册提醒模板'),
    }))
  })

  it('企业管理员提醒模板缺失仍沿用企业口径文案', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me' ? { code: 0, data: { isPlatform: false, todoSubscribed: false } } : { code: 0 }
    )
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    p.diagnoseReminderFailure('开启', { reason: 'no-template' } as any)
    expect(wxStub.showModal).toHaveBeenCalledWith(expect.objectContaining({
      content: expect.stringContaining('联系平台管理员开启'),
    }))
  })
})

describe('管理员统计页', () => {
  it('切范围重查并把 insight 三个漏斗字段落到 view', async () => {
    mocks.adminRequest.mockResolvedValue({
      code: 0,
      data: {
        summary: { visit: 8, call: 2, save: 1 },
        insight: {
          uniqueVisitors: 5, returnVisitors: 1,
          funnel: { visitSessions: 6, contentSessions: 4, actionSessions: 2 },
        },
        topProjects: [{ targetId: 3, name: '案例 A', count: 3 }],
        topServices: [],
      },
    })
    const p = await load('../pages/admin/stat/stat')
    p.onShow()
    await flush()
    expect(p.data.summary.visit).toBe(8)
    expect(p.data.insight.funnel.contentSessions).toBe(4)
    expect(p.data.topProjects).toHaveLength(1)

    p.onRangeChange({ currentTarget: { dataset: { key: 'month' } } })
    await flush()
    const last = mocks.adminRequest.mock.calls[mocks.adminRequest.mock.calls.length - 1]
    expect(last[0]).toBe('GET')
    expect(last[1]).toBe('/api/admin/stats')
    expect(last[2].from).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(last[2].to).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(last[2].to >= last[2].from).toBe(true)
  })
})

describe('员工快捷管理', () => {
  it('停用走二次确认 + POST，不接 signal', async () => {
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: [{ staffId: 12, name: '张三', status: 'enabled' }], total: 1 })
    mocks.adminRequest.mockResolvedValueOnce({ code: 0 })
    const p = await load('../pages/admin/employees/employees')
    p.onShow()
    await flush()
    p.onToggle({ currentTarget: { dataset: { id: 12 } } })
    await flush()
    expect(wxStub.showModal).toHaveBeenCalledWith(expect.objectContaining({ title: '停用员工' }))
    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/employees/12/disable')
  })

  it('改资料打开时带出整行字段，保存时隐藏字段原样回传不被清空', async () => {
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0,
      data: [{
        staffId: 12, name: '张三', phone: '13900000001', title: '工程师',
        landline: '021-8888', phone2: '13900000002', email: 'z@example.com',
        avatar: '/uploads/t/1/a.png',
      }],
      total: 1,
    })
    mocks.adminRequest.mockResolvedValueOnce({ code: 0 })
    const p = await load('../pages/admin/employees/employees')
    p.onShow()
    await flush()
    p.onEditTap({ currentTarget: { dataset: { id: 12 } } })
    expect(p.data.editForm).toEqual({
      name: '张三', phone: '13900000001', title: '工程师', landline: '021-8888',
      phone2: '13900000002', email: 'z@example.com', avatar: '/uploads/t/1/a.png',
    })
    p.onEditInput({ currentTarget: { dataset: { field: 'title' } }, detail: { value: '主管' } })
    await p.onEditSave()
    expect(mocks.adminRequest).toHaveBeenCalledWith('PUT', '/api/admin/employees/12',
      expect.objectContaining({
        title: '主管', phone2: '13900000002', email: 'z@example.com', avatar: '/uploads/t/1/a.png',
      }))
    // 写操作不接 signal
    const put = mocks.adminRequest.mock.calls.filter((c) => c[0] === 'PUT')[0]
    expect(put[3]).toBeUndefined()
  })

  it('改资料缺姓名或手机时只提示、不发 PUT', async () => {
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0, data: [{ staffId: 12, name: '张三', phone: '13900000001' }], total: 1,
    })
    const p = await load('../pages/admin/employees/employees')
    p.onShow()
    await flush()
    p.onEditTap({ currentTarget: { dataset: { id: 12 } } })
    p.onEditInput({ currentTarget: { dataset: { field: 'phone' } }, detail: { value: '' } })
    await p.onEditSave()
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '姓名与手机不能为空' }))
    expect(mocks.adminRequest.mock.calls.some((c) => c[0] === 'PUT')).toBe(false)
  })

  it('功能授权保存五个布尔值，缺一不可', async () => {
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0,
      data: [{ staffId: 12, name: '张三', status: 'enabled', showPosterEntry: true }],
      total: 1,
    })
    mocks.adminRequest.mockResolvedValueOnce({ code: 0 })
    const p = await load('../pages/admin/employees/employees')
    p.onShow()
    await flush()
    p.onEntriesTap({ currentTarget: { dataset: { id: 12 } } })
    expect(p.data.entries).toEqual({
      showPosterEntry: true, showTeamEntry: false, showStatEntry: false, showAdminEntry: false,
      showLeadEntry: false,
    })
    p.onEntrySwitch({ currentTarget: { dataset: { key: 'showAdminEntry' } }, detail: { value: true } })
    await p.onEntriesSave()
    expect(mocks.adminRequest).toHaveBeenCalledWith('PUT', '/api/admin/employees/12/entries',
      expect.objectContaining({ showPosterEntry: true, showAdminEntry: true, showLeadEntry: false }))
  })

  // 0077：管理端弹窗也要有「访客线索」开关，且排在「数据统计」上方——
  // 与 PC 后台弹窗顺序一致，管理员在两端看到的选项不能错位。
  it('管理端功能授权弹窗五项开关齐全，访客线索在数据统计上方', () => {
    const base = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/admin/employees/employees')
    const wxml = readFileSync(base + '.wxml', 'utf-8')
    const ts = readFileSync(base + '.ts', 'utf-8')
    const keys = ['showPosterEntry', 'showTeamEntry', 'showLeadEntry', 'showStatEntry', 'showAdminEntry']
    let pos = 0
    for (const key of keys) {
      const at = wxml.indexOf(`data-key="${key}"`, pos)
      expect(at, `弹窗缺少或顺序错乱：${key}`).toBeGreaterThan(-1)
      pos = at
    }
    expect(ts).toContain("'showLeadEntry'")
    expect(ts).toMatch(/showLeadEntry:\s*false/)
  })
})

describe('内容安全与绑定管理', () => {
  // 总闸关掉后即使直接输页面路径/从历史记录进入，也不能看到空壳页：
  // 提示已关闭并返回上页，且不发列表请求（发了也只会拿到历史违规图，误导功能还在）。
  it('内容安全总闸关闭时待处置页直接返回，不拉违规列表', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/media-checks/config') return { code: 0, data: { enabled: false, risky: 0 } }
      return { code: 0, data: [], total: 0 }
    })
    const p = await load('../pages/admin/sec/sec')
    p.onShow()
    await flush()
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('已关闭') }))
    expect(wxStub.navigateBack).toHaveBeenCalled()
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[1] === '/api/admin/media-checks')).toBe(false)
  })

  it('待处置页只拉未下架的违规图片，下架要二次确认', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/media-checks/config') return { code: 0, data: { enabled: true } }
      if (path === '/api/admin/media-checks') return {
        code: 0,
        data: [
          { id: 7, url: 'https://img.cust.com/uploads/t/7/a.png', status: 'risky' },
          { id: 8, url: 'uploads/t/8/b.png', status: 'risky' },
        ],
        total: 2,
      }
      return { code: 0 }
    })
    const p = await load('../pages/admin/sec/sec')
    p.onShow()
    await flush()
    // onShow 先拉了一次 config 判总闸，列表请求不再是第一次调用：按 path 找列表那条
    const listCall = mocks.adminRequest.mock.calls.find(
      (c: any[]) => c[1] === '/api/admin/media-checks'
    )
    expect(listCall?.[2]).toEqual(
      expect.objectContaining({ status: 'risky', onlyTakedownable: 1 })
    )
    // 客户绝对域名不被二次拼接；裸相对对象键才拼平台入口。
    expect(p.data.list.map((row: any) => row.url)).toEqual([
      'https://img.cust.com/uploads/t/7/a.png',
      'https://api.test/uploads/t/8/b.png',
    ])
    p.onTakedown({ currentTarget: { dataset: { id: 7 } } })
    await flush()
    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/media-checks/7/takedown')
  })

  it('解绑按 kind + id 提交，不做 openid 反查', async () => {
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0, data: [{ kind: 'employee', id: 5, name: '李四', companyName: 'A', wxOpenidMasked: 'o***' }], total: 1,
    })
    mocks.adminRequest.mockResolvedValueOnce({ code: 0 })
    const p = await load('../pages/admin/bindings/bindings')
    p.onShow()
    await flush()
    p.onUnbind({ currentTarget: { dataset: { kind: 'employee', id: 5, name: '李四' } } })
    await flush()
    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/wechat/unbind', { kind: 'employee', id: 5 })
  })
})

describe('页面注册守门', () => {
  it('员工快改只露出四个字段，隐藏字段仍随整对象回传', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/employees/employees.wxml'), 'utf8')
    const ts = readFileSync(resolve(HERE, '../pages/admin/employees/employees.ts'), 'utf8')
    expect(wxml).toContain('bindtap="onEditTap"')
    for (const f of ['name', 'phone', 'title', 'landline']) {
      expect(wxml).toContain(`data-field="${f}"`)
    }
    // 「快改只露四项」限制的是修改弹层；新增员工弹层另有 phone2 / email，
    // 所以只在这个块里判隐藏字段，不能扫整个 WXML。
    const editAt = wxml.indexOf('<!-- 少数字段快改')
    const createAt = wxml.indexOf('<!-- 新增员工')
    expect(editAt).toBeGreaterThan(-1)
    expect(createAt).toBeGreaterThan(editAt)
    const editBlock = wxml.slice(editAt, createAt)
    for (const f of ['phone2', 'email', 'avatar']) {
      expect(editBlock).not.toContain(`data-field="${f}"`)
      expect(ts).toContain(f)
    }
    expect(ts).toContain("`/api/admin/employees/${id}`")
  })

  it('工作台有统一待办与授权只读入口，且授权卡没有改写接口', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf8')
    const ts = readFileSync(resolve(HERE, '../pages/admin/home/home.ts'), 'utf8')
    expect(wxml).toContain('待办清单')
    expect(wxml).toContain('wx:for="{{todos}}"')
    expect(wxml).toContain('授权状态')
    expect(wxml).toContain('bindtap="onLicenseTap"')
    expect(ts).toContain("one('/api/admin/license')")
    expect(ts).not.toMatch(/POST.*license|PUT.*license/)
  })

  it('审核清单的开通/修改入口由 todos 数据带不同 tab，不能指向同一个首屏', () => {
    const ts = readFileSync(resolve(HERE, '../pages/admin/home/home.ts'), 'utf8')
    expect(ts).toContain("'/pages/admin/apply/apply?tab=open'")
    expect(ts).toContain("'/pages/admin/apply/apply?tab=modify'")
    // 两个 tab 各自一条队列，label 独立、不是「开通/修改」合并口径
    expect(ts).toContain("'开通申请'")
    expect(ts).toContain("'名片修改'")
    expect(ts).not.toMatch(/label:\s*['"]开通\/修改['"]/)
    const applyTS = readFileSync(resolve(HERE, '../pages/admin/apply/apply.ts'), 'utf8')
    expect(applyTS).toContain('onLoad(options: any)')
    expect(applyTS).toContain("options.tab")
  })

  it('app.json 注册了全部企业管理员页面，且四件套齐全', () => {
    const app = JSON.parse(readFileSync(resolve(HERE, '../app.json'), 'utf8'))
    const pages = [
      'pages/admin/home/home', 'pages/admin/stat/stat', 'pages/admin/employees/employees',
      // 第二百零一轮：小程序管理员端线索转化看板（与 PC 后台同一份聚合接口）
      'pages/admin/lead-funnel/lead-funnel',
      'pages/admin/sec/sec', 'pages/admin/bindings/bindings',
      'pages/admin/company/company', 'pages/admin/content/content', 'pages/admin/style/style',
      // 平台超管注册审核页：工作台「平台管理」区块与待办通知都跳这里
      'pages/admin/company-register/company-register',
      // 第一百七十九轮：消息通知页（通道状态只读 + 定向提醒成员映射 + 测试发送）
      'pages/admin/notify/notify',
    ]
    for (const p of pages) {
      expect(app.pages, p).toContain(p)
      for (const ext of ['ts', 'wxml', 'wxss', 'json']) {
        expect(readFileSync(resolve(HERE, '..', p + '.' + ext), 'utf8').length, p + '.' + ext).toBeGreaterThan(20)
      }
    }
  })

  it('工作台企业码弹层拼绝对码图地址，并透出后端失败原因', async () => {
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: { url: '/uploads/p/wxacode/company_7.jpg' } })
    const p = await load('../pages/admin/home/home')
    p.onShowCompanyCode()
    await flush()
    expect(p.data.codeUrl).toBe('https://api.test/uploads/p/wxacode/company_7.jpg')
    expect(p.data.codeErr).toBe('')

    mocks.adminRequest.mockResolvedValueOnce({ code: 1, msg: 'invalid page: 小程序尚未发布正式版' })
    p.onShowCompanyCode()
    await flush()
    expect(p.data.codeUrl).toBe('')
    expect(p.data.codeErr).toContain('小程序尚未发布正式版')
  })
})
