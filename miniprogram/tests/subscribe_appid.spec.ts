// 平台版小程序粘滞企业租户后，订阅模板必须仍按「当前小程序 AppID」取。
//
// 真机现象：平台版小程序里从门户选了朗汇（101）后登录管理员，点「开启提醒」
// 只弹「授权未完成」，微信设置页也没有「通知管理」。根因是平台包粘滞了
// companyId=101，而 101 配了朗汇自有 AppID 下的模板 ID；拿别家 AppID 的模板
// 去调平台版 wx.requestSubscribeMessage 必然 20001 失败，弹窗从未弹出过，
// 微信设置页自然不会出现通知管理入口。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { installWx } from './helpers/harness'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._a: any[]): Promise<any> => ({})),
}))

vi.mock('../utils/request', () => ({
  request: mocks.request,
  assetUrl: (u: string) => u,
  apiBaseUrl: () => 'https://api.test',
}))
// 模拟平台包粘滞了企业 101；真源码 SOURCE_COMPANY_ID 仍为 0（平台包）
vi.mock('../utils/tenant', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/tenant')>()
  return { ...actual, getCompanyId: () => 101, isPinned: () => false }
})

let wxStub: any

beforeEach(() => {
  vi.resetModules()
  wxStub = installWx().wx
  // 模拟平台版小程序从门户选了朗汇（101）后粘滞的租户
  wxStub.setStorageSync('bizCompanyId', '101')
  mocks.request.mockReset()
  mocks.request.mockResolvedValue({})
})

describe('订阅模板与当前小程序 AppID 对齐', () => {
  it('粘滞企业租户不影响平台包默认取平台全局模板', async () => {
    expect(wxStub.getStorageSync('bizCompanyId')).toBe('101')
    mocks.request.mockResolvedValueOnce({
      code: 0,
      data: {
        auditTemplateId: 'TMPL-PLATFORM-AUDIT',
        adminTodoTemplateId: 'TMPL-PLATFORM-TODO',
        leadNotifyTemplateId: 'TMPL-PLATFORM-LEAD',
      },
    })
    const sub = await import('../utils/subscribe')
    expect(sub.defaultSubscribeCompanyId()).toBe(0)
    expect(await sub.loadAdminTodoTemplate()).toBe('TMPL-PLATFORM-TODO')
    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/subscribe/config')
    expect(mocks.request).not.toHaveBeenCalledWith('GET', '/api/subscribe/config', { companyId: 101 })

    const wxAny = (globalThis as any).wx
    wxAny.requestSubscribeMessage.mockImplementationOnce((o: any) =>
      o.success({ 'TMPL-PLATFORM-TODO': 'accept' })
    )
    const got: any[] = []
    sub.requestAdminTodoSubscribe((r, d) => got.push([r, d]))
    expect(wxAny.requestSubscribeMessage.mock.calls[0][0].tmplIds).toEqual(['TMPL-PLATFORM-TODO'])
    expect(got[0][0]).toBe('accept')
  })
})
