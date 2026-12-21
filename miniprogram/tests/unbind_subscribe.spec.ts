// 解绑提醒的「攒额度」端上守门。
//
// 微信一次性订阅的硬约束：额度必须在用户本人在场、手势同步栈里提前攒下，
// 服务端不能在解绑发生的瞬间临时请求授权。所以管理员/员工登录时（手势点击）
// 要请求一次订阅，攒下的那条额度留给将来「被解绑时收到提醒」用。
//
// 注意：订阅请求是 fire-and-forget，绝不能阻断登录——用户只是登个录，
// 不该因为拒了订阅就进不去。模板未配置时也要静默跳过（与审核订阅同口径）。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installPageCapture, capturedPage, makeInstance, installWx, installApp, flush } from './helpers/harness'

const mocks = vi.hoisted(() => ({
  adminRequest: vi.fn(async (_m: string, _p: string, _d?: any): Promise<any> => ({})),
  saveAdminAuth: vi.fn(() => true),
  hasAdminToken: vi.fn(() => false),
  markAdminWxBound: vi.fn(),
  wxLoginCode: vi.fn(async () => 'code-1'),
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
  getOpenid: vi.fn(async () => 'openid-emp'),
  loadUnbindTemplate: vi.fn(async () => 'tpl-audit'),
  requestUnbindSubscribe: vi.fn(),
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  saveAdminAuth: mocks.saveAdminAuth,
  hasAdminToken: mocks.hasAdminToken,
  markAdminWxBound: mocks.markAdminWxBound,
}))
vi.mock('../utils/wechat', () => ({
  wxLoginCode: mocks.wxLoginCode,
  getOpenid: mocks.getOpenid,
}))
vi.mock('../utils/tenant', () => ({ getCompanyId: () => 7 }))
vi.mock('../utils/adminEntry', () => ({
  HOME_PAGE: '/pages/admin/home/home',
  REVIEW_PAGE: '/pages/admin/apply/apply',
  canTrySilentLogin: () => false,
  trySilentAdminLogin: async () => false,
}))
vi.mock('../utils/request', () => ({
  request: mocks.request,
  assetUrl: (u: string) => u || '',
  apiBaseUrl: () => 'https://api.test',
}))
vi.mock('../utils/subscribe', () => ({
  loadUnbindTemplate: mocks.loadUnbindTemplate,
  requestUnbindSubscribe: mocks.requestUnbindSubscribe,
}))

const HERE = dirname(fileURLToPath(import.meta.url))
let wxStub: any

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  wxStub = installWx().wx
  installApp({ myStaffId: 0 })
  mocks.adminRequest.mockClear()
  mocks.adminRequest.mockResolvedValue({ code: 0, token: 'adm-tok' })
  mocks.saveAdminAuth.mockReturnValue(true)
  mocks.hasAdminToken.mockReturnValue(false)
  mocks.wxLoginCode.mockResolvedValue('code-1')
  mocks.request.mockClear()
  mocks.request.mockResolvedValue({ code: 0, token: 'emp-tok' })
  mocks.getOpenid.mockResolvedValue('openid-emp')
  mocks.loadUnbindTemplate.mockClear()
  mocks.loadUnbindTemplate.mockResolvedValue('tpl-audit')
  mocks.requestUnbindSubscribe.mockClear()
})

async function adminPage() {
  await import('../pages/admin/login/login')
  const p = makeInstance(capturedPage())
  p.onLoad && p.onLoad()
  await flush()
  return p
}

async function employeePage() {
  await import('../pages/employee/login/login')
  const p = makeInstance(capturedPage())
  p.onLoad && p.onLoad()
  await flush()
  return p
}

describe('解绑提醒：登录时攒一次性订阅额度', () => {
  it('管理员登录页 onLoad 预取解绑订阅模板', async () => {
    await adminPage()
    expect(mocks.loadUnbindTemplate).toHaveBeenCalled()
  })

  it('管理员账号密码登录：手势栈里请求解绑订阅，且不阻断登录', async () => {
    const p = await adminPage()
    p.onInput({ currentTarget: { dataset: { field: 'username' } }, detail: { value: 'boss' } })
    p.onInput({ currentTarget: { dataset: { field: 'password' } }, detail: { value: 'pass123' } })
    await p.onSubmit()
    await flush()

    expect(mocks.requestUnbindSubscribe).toHaveBeenCalledTimes(1)
    // 登录本身仍然成功（订阅失败不该把人挡在门外）
    expect(mocks.saveAdminAuth).toHaveBeenCalled()
  })

  it('管理员微信一键登录：同样攒额度', async () => {
    const p = await adminPage()
    await p.onWechatLogin()
    await flush()

    expect(mocks.requestUnbindSubscribe).toHaveBeenCalledTimes(1)
  })

  it('员工账号密码登录：手势栈里请求解绑订阅', async () => {
    const p = await employeePage()
    p.onInput({ currentTarget: { dataset: { field: 'phone' } }, detail: { value: '13800000000' } })
    p.onInput({ currentTarget: { dataset: { field: 'password' } }, detail: { value: 'secret' } })
    await p.onSubmit()
    await flush()

    expect(mocks.requestUnbindSubscribe).toHaveBeenCalledTimes(1)
  })

  it('员工微信一键登录：同样攒额度', async () => {
    const p = await employeePage()
    await p.onWechatLogin()
    await flush()

    expect(mocks.requestUnbindSubscribe).toHaveBeenCalledTimes(1)
  })
})

describe('管理员账号区换绑文案', () => {
  it('WXML：已绑定时不再写歧义的「换绑微信」，而是说明用本机微信替换', () => {
    const home = readFileSync(resolve(HERE, '..', 'pages/admin/home/home.wxml'), 'utf8')
    expect(home).toContain('用本机微信替换绑定')
  })

  it('管理员工作台确认弹窗文案讲清替换语义', () => {
    const homeTs = readFileSync(resolve(HERE, '..', 'pages/admin/home/home.ts'), 'utf8')
    expect(homeTs).toContain('用本机微信替换')
  })
})
