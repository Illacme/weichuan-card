// 平台超管「企业注册审核」页（小程序端）与自助注册进度/通知文案。
//
// 钉的是会让平台超管漏审或误判的分支：
// ① 无令牌/401 时的跳转与清令牌；② 筛选切换走错 status；③ 通过/驳回没真正发 POST；
// ④ 401 之外的业务失败被说成成功；⑤ 页面注册与工作台入口。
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
  adminRequest: vi.fn(async (_m: string, _p: string, _d?: any, _s?: any): Promise<any> => ({ code: 0, data: [], total: 0 })),
  hasAdminToken: vi.fn(() => true),
  clearAdminAuth: vi.fn(),
  endAdminSession: vi.fn(),
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  hasAdminToken: mocks.hasAdminToken,
  clearAdminAuth: mocks.clearAdminAuth,
}))
vi.mock('../utils/adminEntry', () => ({
  HOME_PAGE: '/pages/admin/home/home',
  LOGIN_PAGE: '/pages/admin/login/login',
  REVIEW_PAGE: '/pages/admin/apply/apply',
  endAdminSession: mocks.endAdminSession,
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const PAGE = '../pages/admin/company-register/company-register'
const SIGNAL = expect.objectContaining({ aborted: expect.any(Boolean) })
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
  mocks.clearAdminAuth.mockReset()
  mocks.endAdminSession.mockReset()
})

async function load() {
  await import(PAGE)
  return makeInstance(capturedPage())
}

function row(over: any = {}) {
  return {
    id: 7,
    companyName: '平台提醒企业',
    contactName: '张三',
    phone: '13800000000',
    adminUsername: 'boss',
    status: 'pending',
    createdAt: '2026-12-01T09:30:00+08:00',
    ...over,
  }
}

describe('企业注册审核页：鉴权与加载', () => {
  it('无令牌当帧跳登录页，零请求', async () => {
    mocks.hasAdminToken.mockReturnValue(false)
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.ready).toBe(false)
    expect(mocks.adminRequest).not.toHaveBeenCalled()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })

  it('默认拉待审核，带 status/page/size 与 signal，并压成卡片模型', async () => {
    mocks.adminRequest.mockResolvedValue({
      code: 0,
      data: [row()],
      total: 1,
    })
    const p = await load()
    p.onShow()
    await flush()
    expect(mocks.adminRequest).toHaveBeenCalledWith(
      'GET',
      '/api/admin/company-registers',
      { page: 1, size: 20, status: 'pending' },
      SIGNAL,
    )
    expect(p.data.ready).toBe(true)
    expect(p.data.total).toBe(1)
    expect(p.data.hasMore).toBe(false)
    const item = p.data.list[0]
    expect(item.name).toBe('平台提醒企业')
    expect(item.statusText).toBe('待审核')
    expect(item.pending).toBe(true)
    expect(item.lines).toEqual(['联系人：张三', '手机：13800000000', '管理员账号：boss'])
    expect(item.time).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  })

  it('status=all 时省略 status 参数', async () => {
    const p = await load()
    p.onLoad({ status: 'all' })
    p.onShow()
    await flush()
    const call = mocks.adminRequest.mock.calls.find((c: any[]) => c[1] === '/api/admin/company-registers')
    expect(call?.[2]).toEqual({ page: 1, size: 20 })
  })

  it('401 清管理员令牌并跳登录页', async () => {
    mocks.adminRequest.mockResolvedValue({ code: 401, msg: '未登录' })
    const p = await load()
    p.onShow()
    await flush()
    expect(mocks.clearAdminAuth).toHaveBeenCalled()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
    expect(p.data.list).toEqual([])
  })

  it('业务失败展示错误态，不当作空列表', async () => {
    mocks.adminRequest.mockResolvedValue({ code: 1, msg: '无权限' })
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.error).toBe('无权限')
    expect(p.data.list).toEqual([])
  })

  it('切筛选重查对应 status，并清空旧列表', async () => {
    mocks.adminRequest.mockResolvedValue({ code: 0, data: [row()], total: 1 })
    const p = await load()
    p.onShow()
    await flush()
    p.onStatusChange({ currentTarget: { dataset: { status: 'rejected' } } })
    await flush()
    expect(p.data.status).toBe('rejected')
    const calls = mocks.adminRequest.mock.calls.filter((c: any[]) => c[1] === '/api/admin/company-registers')
    expect(calls.length).toBe(2)
    expect(calls[1][2]).toEqual({ page: 1, size: 20, status: 'rejected' })
  })
})

describe('企业注册审核页：审批动作', () => {
  it('通过：确认弹窗后 POST approve，再刷新列表', async () => {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'POST') return { code: 0 }
      return { code: 0, data: [row()], total: 1 }
    })
    const p = await load()
    p.onShow()
    await flush()
    mocks.adminRequest.mockClear()
    await p.onApprove({ currentTarget: { dataset: { id: 7 } } })
    await flush()
    expect(wxStub.showModal).toHaveBeenCalledWith(expect.objectContaining({ title: '确认通过' }))
    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/company-registers/7/approve')
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '已通过并开通' }))
    // 成功后再拉一次列表（POST + GET）
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[0] === 'GET')).toBe(true)
  })

  it('确认弹窗取消：不发 POST', async () => {
    wxStub.showModal = vi.fn((o: any) => o && o.success && o.success({ confirm: false }))
    const p = await load()
    p.onShow()
    await flush()
    mocks.adminRequest.mockClear()
    await p.onApprove({ currentTarget: { dataset: { id: 7 } } })
    await flush()
    expect(mocks.adminRequest).not.toHaveBeenCalled()
  })

  it('审批接口失败：如实提示，不谎称成功', async () => {
    mocks.adminRequest.mockImplementation(async (m: string) =>
      m === 'POST' ? { code: 1, msg: '企业名重复' } : { code: 0, data: [], total: 0 }
    )
    const p = await load()
    p.onShow()
    await flush()
    await p.onApprove({ currentTarget: { dataset: { id: 7 } } })
    await flush()
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '企业名重复', icon: 'none' }))
    expect(wxStub.showToast).not.toHaveBeenCalledWith(expect.objectContaining({ icon: 'success' }))
  })

  it('驳回：页内填理由后 POST reject { reason }，成功后收起弹层', async () => {
    mocks.adminRequest.mockImplementation(async (m: string) =>
      m === 'POST' ? { code: 0 } : { code: 0, data: [row()], total: 1 }
    )
    const p = await load()
    p.onShow()
    await flush()
    mocks.adminRequest.mockClear()
    p.onRejectTap({ currentTarget: { dataset: { id: 7 } } })
    expect(p.data.rejectVisible).toBe(true)
    expect(p.data.rejectId).toBe(7)
    p.onRejectTemplateTap({ currentTarget: { dataset: { index: 0 } } })
    expect(p.data.rejectReason).toBe('您提交的资料不完整，请补充后重新提交。')
    p.onRejectInput({ detail: { value: '  请补充营业执照  ' } })
    await p.onRejectConfirm()
    await flush()
    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/company-registers/7/reject', {
      reason: '请补充营业执照',
    })
    expect(p.data.rejectVisible).toBe(false)
    expect(p.data.rejectId).toBe(0)
    expect(p.data.rejectReason).toBe('')
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '已驳回' }))
  })

  it('驳回接口失败：保留弹层与已填理由，不误提示成功', async () => {
    mocks.adminRequest.mockImplementation(async (m: string) =>
      m === 'POST' ? { code: 1, msg: '已处理过' } : { code: 0, data: [], total: 0 }
    )
    const p = await load()
    p.onShow()
    await flush()
    p.onRejectTap({ currentTarget: { dataset: { id: 7 } } })
    p.onRejectInput({ detail: { value: '资料不全' } })
    await p.onRejectConfirm()
    await flush()
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '已处理过', icon: 'none' }))
    expect(p.data.rejectVisible).toBe(true)
    expect(p.data.rejectReason).toBe('资料不全')
  })

  it('退出管理员登录：确认后走 endAdminSession 并回登录页', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onLogout()
    expect(mocks.endAdminSession).toHaveBeenCalled()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })
})

describe('企业注册审核页：分页与源码守门', () => {
  it('加载更多按 page+1 拼接，hasMore 按 total 收敛', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, _p: string, query: any) => {
      if (query.page === 1) return { code: 0, data: [row({ id: 1 }), row({ id: 2 })], total: 3 }
      return { code: 0, data: [row({ id: 3 })], total: 3 }
    })
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.hasMore).toBe(true)
    p.onReachBottom()
    await flush()
    expect(p.data.list.map((x: any) => x.id)).toEqual([1, 2, 3])
    expect(p.data.hasMore).toBe(false)
  })

  it('页面四件套齐全且已在 app.json 注册', () => {
    const app = JSON.parse(readFileSync(resolve(HERE, '../app.json'), 'utf8'))
    expect(app.pages).toContain('pages/admin/company-register/company-register')
    for (const ext of ['ts', 'wxml', 'wxss', 'json']) {
      expect(readFileSync(resolve(HERE, PAGE + '.' + ext), 'utf8').length).toBeGreaterThan(20)
    }
    const wxml = readFileSync(resolve(HERE, PAGE + '.wxml'), 'utf8')
    expect(wxml).toContain('bindtap="onApprove"')
    expect(wxml).toContain('bindtap="onRejectTap"')
    expect(wxml).toContain('bindtap="onRejectConfirm"')
    expect(wxml).not.toMatch(/wx:if="[^"]*"\s+wx:for=/)
  })
})
