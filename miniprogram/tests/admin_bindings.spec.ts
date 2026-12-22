// 小程序端「企业管理 → 绑定管理」：列表只应列已绑定账号，
// 但界面必须把「绑没绑」显式说出来，未绑定的行绝不能出现解绑按钮。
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
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  hasAdminToken: mocks.hasAdminToken,
}))
vi.mock('../utils/adminEntry', () => ({ LOGIN_PAGE: '/pages/admin/login/login' }))

const HERE = dirname(fileURLToPath(import.meta.url))
let wxStub: any

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  wxStub = installWx().wx
  installApp({ myStaffId: 0 })
  mocks.adminRequest.mockReset()
  mocks.adminRequest.mockResolvedValue({ code: 0, data: [], total: 0 })
  mocks.hasAdminToken.mockReset()
  mocks.hasAdminToken.mockReturnValue(true)
})

async function load() {
  await import('../pages/admin/bindings/bindings')
  return makeInstance(capturedPage())
}

describe('企业管理 · 绑定管理', () => {
  it('列表按后端返回的已绑定状态渲染，未绑定的行不给解绑按钮', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/wechat/bindings') {
        return {
          code: 0,
          total: 2,
          data: [
            { kind: 'admin', id: 1, name: '周老板', companyName: '朗汇', wxOpenidMasked: 'oX***abcd', wechatBound: true },
            { kind: 'employee', id: 2, name: '李四', companyName: '朗汇', wxOpenidMasked: '', wechatBound: false },
          ],
        }
      }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()

    expect(p.data.list).toHaveLength(2)
    expect(p.data.list[0].wechatBound).toBe(true)
    expect(p.data.list[1].wechatBound).toBe(false)

    wxStub.showModal = vi.fn((o: any) => o && o.success && o.success({ confirm: true }))
    p.onUnbind({ currentTarget: { dataset: { kind: 'employee', id: 2, name: '李四' } } })
    await flush()

    const unbind = mocks.adminRequest.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/admin/wechat/unbind'
    )
    expect(unbind).toHaveLength(0)
    expect(wxStub.showModal).not.toHaveBeenCalled()
  })

  it('WXML：明确展示已绑定状态，解绑按钮只在 wechatBound 为真时出现', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/bindings/bindings.wxml'), 'utf-8')
    expect(wxml).toContain('wechatBound')
    expect(wxml).toContain('已绑定')
    expect(wxml).toContain('wx:if="{{item.wechatBound}}"')
    expect(wxml).toContain('bindtap="onUnbind"')
  })

  it('页面标题改为「已绑定微信」，不再让人误以为是全体用户管理', () => {
    const json = readFileSync(resolve(HERE, '../pages/admin/bindings/bindings.json'), 'utf-8')
    expect(JSON.parse(json).navigationBarTitleText).toBe('已绑定微信')
  })

  it('顶部筛选工具栏悬浮置顶且带等高占位，上滑时仍可随时切换', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/bindings/bindings.wxml'), 'utf-8')
    const wxss = readFileSync(resolve(HERE, '../pages/admin/bindings/bindings.wxss'), 'utf-8')
    const tabs = wxss.match(/\.abd-tabs\s*\{([^}]*)\}/)
    expect(tabs, '缺少 .abd-tabs 样式').toBeTruthy()
    expect(tabs![1]).toMatch(/position:\s*fixed/)
    expect(tabs![1]).toMatch(/top:\s*0/)
    expect(tabs![1]).toMatch(/z-index:\s*\d+/)
    expect(tabs![1]).toMatch(/backdrop-filter:\s*blur/)
    expect(wxss).toMatch(/\.abd-tabs-holder\s*\{[^}]*height:\s*\d+rpx/)
    expect(wxml).toMatch(/class="abd-tabs"[\s\S]*?bindtap="onKindChange"[\s\S]*?class="abd-tabs-holder"/)
  })
})
