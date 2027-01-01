// 用户真机反馈（2026-12-22）：
//  1. 平台版「我的」页比独立版多「注册我的企业名片」，但只是在员工登录流程里塞了第三个
//     等权大按钮，主次不分、平台版与独立版差异没有产品语义；
//  2. 企业管理员早就不是「快捷审核」了，工作台已覆盖待办、企业信息、内容、员工与样式，
//     入口与文案必须跟上，已登录时还应像员工侧线索角标一样透出待办数。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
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
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
  adminRequest: vi.fn(async (..._args: any[]): Promise<any> => ({ code: -1 })),
  goAdminArea: vi.fn(async () => {}),
}))

vi.mock('../utils/request', () => ({
  request: mocks.request,
  assetUrl: (u: string) =>
    u ? (/^https?:\/\//i.test(u) ? u : `https://cdn.test${u.startsWith('/') ? '' : '/'}${u}`) : '',
  apiBaseUrl: () => 'https://api.test',
}))
vi.mock('../utils/adminRequest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/adminRequest')>()),
  adminRequest: mocks.adminRequest,
}))
vi.mock('../utils/adminEntry', () => ({ goAdminArea: mocks.goAdminArea }))
vi.mock('../utils/sourceConfig', () => ({ SOURCE_COMPANY_ID: 0 }))

const HERE = dirname(fileURLToPath(import.meta.url))
const WXML = readFileSync(resolve(HERE, '../pages/employee/me/me.wxml'), 'utf-8')
const TS = readFileSync(resolve(HERE, '../pages/employee/me/me.ts'), 'utf-8')
const WXSS_PATH = resolve(HERE, '../pages/employee/me/me.wxss')

let wxStub: any
let storage: Map<string, any>

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  const installed = installWx()
  wxStub = installed.wx
  storage = installed.storage
  installApp({ myStaffId: 0 })
  mocks.request.mockReset()
  mocks.request.mockImplementation(async () => ({}))
  mocks.adminRequest.mockReset()
  mocks.adminRequest.mockImplementation(async () => ({ code: -1 }))
  mocks.goAdminArea.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

async function page() {
  await import('../pages/employee/me/me')
  return makeInstance(capturedPage())
}

function guestBlock(): string {
  const start = WXML.indexOf('class="guest"')
  const end = WXML.indexOf('<!-- 已登录 -->')
  return WXML.slice(start, end)
}

describe('未登录态按身份分卡（平台版 / 独立版）', () => {
  it('去掉「我是员工 / 已有账号」卡头行，左侧登录主按钮 + 右侧「申请加入企业」次级按钮', () => {
    const guest = guestBlock()
    expect(guest).toContain('class="me-card"')
    expect(guest).not.toContain('我是员工')
    expect(guest).not.toContain('已有账号')
    expect(guest).not.toContain('暂无账号？去申请')
    expect(guest).not.toContain('申请开通员工账号')
    expect(guest).toContain('class="me-actions"')
    expect(guest).toContain('bindtap="goLogin"')
    expect(guest).toContain('class="me-apply-btn" bindtap="goApply"')
    expect(guest).toContain('申请加入企业')
    expect(guest.indexOf('bindtap="goLogin"')).toBeLessThan(guest.indexOf('bindtap="goApply"'))
    expect((guest.match(/class="primary-btn/g) || []).length, '访客态只保留一个实心主按钮').toBe(1)
    expect(guest).not.toContain('style="height: 1rpx')
  })

  it('品牌模块保留原 slogan + 副标题且上移，企业入驻独立分区与带图标横条不撞员工卡样式', () => {
    const guest = guestBlock()
    expect(guest).toContain('class="me-brand" wx:if="{{showCompanyRegister}}"')
    expect(guest).toContain('{{portalIntro || \'汇聚好企业，连接新机遇\'}}')
    expect(guest).toContain('让每一次企业连接，从一张名片开始')
    // 文案去重：副标题不再与下方「注册我的企业名片」说同一个动作
    expect(guest).not.toContain('或创建你的企业名片')
    expect(guest, '企业入驻独立分区，不与员工卡上下紧挨').toContain('<view class="group-label">企业入驻</view>')
    expect(guest).toContain('class="me-card me-card-register"')
    expect(guest).toContain('me-register-icon')
    expect(guest).toContain('bindtap="goCompanyRegister"')
    expect(guest).toContain('注册我的企业名片')
    expect(guest).not.toContain('我还没有企业')
    expect(guest).not.toContain('免费创建')
    expect(guest).not.toContain('开通后即可定制')
    expect(guest.indexOf('bindtap="goApply"')).toBeLessThan(guest.indexOf('>企业入驻<'))
  })

  it('隐私政策沉到页面底部合规区，不与业务按钮混在同一张卡', () => {
    const guest = guestBlock()
    expect(guest).not.toContain('goPrivacy')
    expect(WXML).toContain('class="me-privacy"')
    expect(WXML.indexOf('class="me-privacy"')).toBeGreaterThan(WXML.indexOf('bindtap="goAdminApply"'))
  })

  it('平台版读 portal_intro_desc 并回填，不读独立版企业身份接口', async () => {
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/public/settings') return { code: 0, portal_intro_desc: '汇聚好企业，连接新机遇' }
      if (path === '/api/company-register/config') return { code: 0, enabled: true }
      if (path === '/api/company') return { code: 0, data: { shortName: '不该被读到', name: '不该被读到' } }
      return {}
    })
    const p = await page()
    p.onShow()
    await flush()
    expect(p.data.isStandalone).toBe(false)
    expect(p.data.showCompanyRegister).toBe(true)
    expect(p.data.portalIntro).toBe('汇聚好企业，连接新机遇')
    expect(p.data.orgName).toBe('')
    expect(mocks.request.mock.calls.some((c: any[]) => c[1] === '/api/public/settings')).toBe(true)
    expect(mocks.request.mock.calls.some((c: any[]) => c[1] === '/api/company')).toBe(false)
  })

  it('独立版未登录首屏补企业身份行：读 /api/company 回填简称/LOGO/首字并缓存，不碰平台版配置接口', async () => {
    vi.doMock('../utils/sourceConfig', () => ({ SOURCE_COMPANY_ID: 101 }))
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/company') {
        return { code: 0, data: { shortName: '朗汇机电', name: '朗汇机电有限公司', logo: '/p/logo.png' } }
      }
      return {}
    })
    const p = await page()
    p.onShow()
    await flush()
    expect(p.data.isStandalone).toBe(true)
    expect(p.data.showCompanyRegister).toBe(false)
    expect(p.data.orgName).toBe('朗汇机电')
    expect(p.data.orgSubtitle).toBe('企业专属数字名片 · 连接每一次商务相遇')
    expect(p.data.orgLogo).toBe('https://cdn.test/p/logo.png')
    expect(p.data.orgInitial).toBe('朗')
    expect(mocks.request.mock.calls.filter((c: any[]) => c[1] === '/api/company').length).toBe(1)
    expect(mocks.request.mock.calls.some((c: any[]) => c[1] === '/api/public/settings')).toBe(false)
    expect(mocks.request.mock.calls.some((c: any[]) => c[1] === '/api/company-register/config')).toBe(false)

    // 成功一次即缓存到页面实例：再次 onShow 不再重复请求
    p.onShow()
    await flush()
    expect(mocks.request.mock.calls.filter((c: any[]) => c[1] === '/api/company').length).toBe(1)
  })

  it('独立版门面副标题优先取后台配置的 orgTagline，空/缺失回落默认一行文案', async () => {
    vi.doMock('../utils/sourceConfig', () => ({ SOURCE_COMPANY_ID: 101 }))
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/company') {
        return { code: 0, data: { shortName: '朗汇机电', orgTagline: '朗汇官方商务名片门户' } }
      }
      return {}
    })
    let p = await page()
    p.onShow()
    await flush()
    expect(p.data.orgSubtitle).toBe('朗汇官方商务名片门户')

    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/company') {
        return { code: 0, data: { shortName: '朗汇机电', orgTagline: '   ' } }
      }
      return {}
    })
    p = await page()
    p.onShow()
    await flush()
    expect(p.data.orgSubtitle).toBe('企业专属数字名片 · 连接每一次商务相遇')
  })

  it('独立版企业身份读取失败时静默隐藏身份行，不阻塞登录/申请入口', async () => {
    vi.doMock('../utils/sourceConfig', () => ({ SOURCE_COMPANY_ID: 101 }))
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/company') throw new Error('offline')
      return {}
    })
    const p = await page()
    p.onShow()
    await flush()
    expect(p.data.orgName).toBe('')
    expect(p.data.orgLogo).toBe('')
    expect(p.data.showCompanyRegister).toBe(false)
  })

  it('独立版身份行位于唯一卡片卡头（切换条同位、登录卡上方），LOGO 失败退到首字占位', () => {
    const guest = guestBlock()
    expect(guest).toContain('class="me-org" wx:if="{{isStandalone && orgName}}"')
    expect(guest).toContain('class="me-org-logo"')
    expect(guest).toContain('binderror="onImgFail" data-fail="orgLogoFail"')
    expect(guest).toContain('{{orgName}}')
    expect(guest).toContain('{{orgInitial}}')
    // 定位说明而非「欢迎回来」：未登录首屏可能是首次访问，不对访客预设复访，
    // 副标题可后台配置（orgSubtitle），默认「企业专属数字名片 · 连接每一次商务相遇」
    expect(guest).toContain('class="me-org-sub">{{orgSubtitle}}</view>')
    expect(guest).not.toContain('以官方身份，连接每一次商务相遇')
    expect(guest).not.toContain('欢迎回来')
    const orgAt = guest.indexOf('class="me-org"')
    expect(orgAt).toBeGreaterThan(guest.indexOf('<company-switch'))
    expect(orgAt).toBeLessThan(guest.indexOf('class="me-card"'))
  })

  it('页面级样式落地：统一 20rpx 栅格与圆角卡，品牌卡去描边、入驻卡退回白卡、小字提亮', () => {
    const css = readFileSync(WXSS_PATH, 'utf-8')
    for (const sel of ['.me-brand', '.me-brand-sub', '.me-card', '.me-card-register',
      '.me-register-icon', '.me-actions', '.me-apply-btn', '.me-privacy',
      '.me-org', '.me-org-logo', '.me-org-logo-ph', '.me-org-name', '.me-org-sub']) {
      expect(css, `缺少 ${sel}`).toContain(sel)
    }
    // 1. 栅格统一：页面左右 20rpx，嵌入的 .guest 不再叠一层横向 padding；已登录 .section 改圆角卡
    expect(css).toMatch(/\.me\s*\{[^}]*padding:\s*0 20rpx/)
    expect(css).toMatch(/\.guest\s*\{[^}]*padding:\s*16rpx 0 0/)
    expect(css).toMatch(/\.me \.section\s*\{[^}]*border-radius:\s*var\(--wc-r-card\)/)
    expect(css).toMatch(/\.me \.section\s*\{[^}]*box-shadow:\s*var\(--wc-card-shadow-soft\)/)
    // 2. 视觉分层：品牌卡去主色描边改柔阴影；入驻卡白底；主按钮仍是唯一饱和色
    expect(css).toMatch(/\.me-brand\s*\{[^}]*padding:\s*48rpx 28rpx 36rpx/)
    expect(css).toMatch(/\.me-brand\s*\{[^}]*box-shadow:\s*var\(--wc-card-shadow-soft\)/)
    expect(css, '品牌卡不再用主色描边').not.toMatch(/\.me-brand\s*\{[^}]*border:\s*1rpx solid/)
    expect(css).toMatch(/\.me-card-register\s*\{[^}]*display:\s*flex/)
    expect(css).toMatch(/\.me-card-register\s*\{[^}]*background:\s*#fff/)
    expect(css).not.toMatch(/\.me-card-register\s*\{[^}]*linear-gradient/)
    // 次级行动按钮更克制：28rpx / 500，与主按钮等高
    expect(css).toMatch(/\.me-apply-btn\s*\{[^}]*background:\s*var\(--wc-primary-tint\)/)
    expect(css).toMatch(/\.me-apply-btn\s*\{[^}]*font-size:\s*28rpx/)
    expect(css).toMatch(/\.me-privacy\s*\{[^}]*color:\s*#8a94a0/)
    expect(css).not.toMatch(/\.me-privacy\s*\{[^}]*color:\s*#b2b2b2/)
    // 登录主按钮保持白底改前的主按钮语义
    expect(css).toMatch(/\.me-primary\s*\{[^}]*flex:\s*1/)
    expect(css).toMatch(/\.me-primary\s*\{[^}]*margin-top:\s*0/)
  })
})

describe('企业管理员入口升级为企业管理工作台', () => {
  it('分组与文案不再停留在「快捷审核」，未登录与已登录两档语义清晰', () => {
    expect(WXML).toContain('>企业管理')
    expect(WXML).not.toContain('>企业管理员<')
    expect(WXML).not.toContain('<text class="cell-value">快捷审核')
    expect(WXML).not.toContain('<text class="cell-value">待审申请')
    expect(WXML).toContain("{{adminLoggedIn ? '企业管理工作台' : '管理员登录'}}")
    expect(WXML).toContain('{{adminTodoTotal}} 项待办')
    expect(WXML).toContain('adminTodoReady')
  })

  it('未登录管理员不发待办请求，管理入口仍可见', async () => {
    const p = await page()
    p.onShow()
    await flush()
    expect(p.data.adminLoggedIn).toBe(false)
    expect(p.data.adminTodoReady).toBe(false)
    expect(mocks.adminRequest).not.toHaveBeenCalled()
  })

  it('已登录管理员按工作台四支待办口径求和，全部成功才显示角标', async () => {
    storage.set('adminToken', 'at-1')
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/apply/open') return { code: 0, total: 2 }
      if (path === '/api/admin/apply/modify') return { code: 0, total: 1 }
      if (path === '/api/admin/leads') return { code: 0, summary: { new: 3 } }
      if (path === '/api/admin/media-checks/config') return { code: 0, data: { enabled: true, risky: 1 } }
      return { code: -1 }
    })
    const p = await page()
    p.onShow()
    await flush()
    expect(p.data.adminLoggedIn).toBe(true)
    expect(p.data.adminTodoReady).toBe(true)
    expect(p.data.adminTodoTotal).toBe(7)
    expect(mocks.adminRequest.mock.calls.map((c: any[]) => c[1]).sort()).toEqual([
      '/api/admin/apply/modify', '/api/admin/apply/open',
      '/api/admin/leads', '/api/admin/media-checks/config',
    ])
  })

  it('内容安全总闸关闭时不把违规图片计入待办，任一来源失败不误报「0 项」', async () => {
    storage.set('adminToken', 'at-1')
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/apply/open') return { code: 0, total: 2 }
      if (path === '/api/admin/apply/modify') return { code: 0, total: 1 }
      if (path === '/api/admin/leads') return { code: 0, summary: { new: 3 } }
      if (path === '/api/admin/media-checks/config') return { code: 0, data: { enabled: false, risky: 9 } }
      return { code: -1 }
    })
    const p = await page()
    p.onShow()
    await flush()
    expect(p.data.adminTodoTotal).toBe(6)
    expect(p.data.adminTodoReady).toBe(true)

    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/apply/open') return { code: -1 }
      return { code: 0, total: 0, summary: { new: 0 }, data: { enabled: false, risky: 0 } }
    })
    p.onShow()
    await flush()
    expect(p.data.adminTodoReady).toBe(false)
    expect(p.data.adminTodoTotal).toBe(0)
  })

  it('管理员退出后再次 onShow：待办角标清零，文案回退到登录态', async () => {
    storage.set('adminToken', 'at-1')
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/leads') return { code: 0, summary: { new: 1 } }
      if (path === '/api/admin/media-checks/config') return { code: 0, data: { enabled: false, risky: 0 } }
      return { code: 0, total: 1 }
    })
    const p = await page()
    p.onShow()
    await flush()
    expect(p.data.adminTodoTotal).toBe(3)

    storage.delete('adminToken')
    p.onShow()
    await flush()
    expect(p.data.adminLoggedIn).toBe(false)
    expect(p.data.adminTodoReady).toBe(false)
    expect(p.data.adminTodoTotal).toBe(0)
  })

  it('入口导航仍交给 adminEntry，不直接跳审核页', async () => {
    const p = await page()
    await p.goAdminApply()
    expect(mocks.goAdminArea).toHaveBeenCalledTimes(1)
    expect(wxStub.navigateTo).not.toHaveBeenCalled()
  })
})
