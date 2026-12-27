// 平台版员工登录 / 自助申请企业切换（2026-12-22 用户反馈）。
// 平台包是「选企业门户」：如果员工登录页与申请开通页不能选所属企业，
// 用户必须先找到企业名片、点进员工名片粘滞租户，再折返「我的」登录/申请，
// 路径冗长，且门户选了 A 企业但只看了名片墙时粘滞仍为 0，会落回缺省租户。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installWx, flush } from './helpers/harness'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf-8')

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({ code: 0, data: [] })),
}))

vi.mock('../utils/request', () => ({
  request: mocks.request,
  assetUrl: (u: string) => u || '',
  apiBaseUrl: () => 'https://api.test',
}))

let wxStub: any
let storage: Map<string, any>

beforeEach(async () => {
  vi.resetModules()
  const { clearPortalCompaniesCache } = await import('../utils/portalCompanies')
  clearPortalCompaniesCache()
  const installed = installWx()
  wxStub = installed.wx
  storage = installed.storage
  mocks.request.mockReset()
  mocks.request.mockImplementation(async (_m: string, path: string) => {
    if (path.indexOf('/api/public/portal-companies') === 0) {
      const all = [
        { id: 101, name: '朗汇机电有限公司', shortName: '朗汇机电', logo: '' },
        { id: 102, name: '星辰智能科技有限公司', shortName: '星辰智能', logo: '' },
      ]
      const query = decodeURIComponent(path.split('?')[1] || '')
      const q = (query.match(/(?:^|&)q=([^&]*)/) || [])[1] || ''
      const page = Number((query.match(/(?:^|&)page=(\d+)/) || [])[1] || 1)
      const size = Number((query.match(/(?:^|&)size=(\d+)/) || [])[1] || 50)
      const matched = q ? all.filter((c) => c.shortName.includes(q) || c.name.includes(q)) : all
      const start = (page - 1) * size
      return {
        code: 0,
        data: matched.slice(start, start + size),
        total: matched.length,
        page,
        size,
        hasMore: start + size < matched.length,
      }
    }
    if (path === '/api/company') return { code: 0, data: { shortName: '朗汇机电', name: '朗汇机电有限公司', logo: '' } }
    return { code: 0 }
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.doUnmock('../utils/sourceConfig')
  vi.unstubAllGlobals()
})

async function loadTenant(sourceCompanyId: number) {
  vi.doMock('../utils/sourceConfig', () => ({ SOURCE_COMPANY_ID: sourceCompanyId }))
  return await import('../utils/tenant')
}

describe('租户粘滞写入接口', () => {
  it('平台模式 setCompanyId 写入粘滞并即时生效，清空后回到缺省租户', async () => {
    const t = await loadTenant(0)
    expect(t.getCompanyId()).toBe(0)
    t.setCompanyId(102)
    expect(t.getCompanyId()).toBe(102)
    expect(storage.get('bizCompanyId')).toBe('102')
    t.setCompanyId(0)
    expect(t.getCompanyId()).toBe(0)
  })

  it('独立模式 setCompanyId 忽略外部切换，租户恒为锁定值', async () => {
    const t = await loadTenant(101)
    t.setCompanyId(999)
    expect(t.getCompanyId()).toBe(101)
    expect(storage.has('bizCompanyId')).toBe(false)
  })

  it('非法企业 ID 不写粘滞', async () => {
    const t = await loadTenant(0)
    for (const bad of [-1, NaN, 1.5, 'abc' as any]) t.setCompanyId(bad)
    expect(t.getCompanyId()).toBe(0)
  })
})

describe('共享企业切换组件', () => {
  const compJson = read('components/company-switch/index.json')
  const compWxml = read('components/company-switch/index.wxml')
  const compWxss = read('components/company-switch/index.wxss')
  const compTs = read('components/company-switch/index.ts')

  it('注册为组件，平台版才显示切换条，列表与搜索弹层齐备', () => {
    expect(JSON.parse(compJson)).toEqual({ component: true })
    expect(compWxml).toContain('wx:if="{{platform}}"')
    expect(compWxml).toContain('bindtap="onOpen"')
    expect(compWxml).toContain('bindinput="onSearch"')
    expect(compWxml).toContain('bindtap="onPick"')
    expect(compWxml).toContain('请选择所属企业')
    expect(compWxss).toContain('.cs-bar')
    expect(compWxss).toContain('.cs-sheet')
  })

  it('列表只用门户白名单共享缓存，不自己造企业范围', () => {
    const shared = read('utils/portalCompanies.ts')
    expect(shared).toContain('/api/public/portal-companies')
    expect(compTs).toContain('fetchPortalCompaniesPage')
    expect(compTs).toContain('setCompanyId')
    expect(compTs).toContain("triggerEvent('change'")
    expect(compTs).not.toContain('/api/admin/companies')
  })

  it('平台模式：打开弹层 → 搜索简称 → 选中写粘滞并派发 change', async () => {
    storage.set('bizCompanyId', '101')
    vi.doMock('../utils/sourceConfig', () => ({ SOURCE_COMPANY_ID: 0 }))
    const captured: any[] = []
    vi.stubGlobal('Component', (opts: any) => captured.push(opts))
    await import('../components/company-switch/index')
    const opts = captured[0]
    expect(opts).toBeTruthy()
    const inst: any = {
      data: JSON.parse(JSON.stringify(opts.data)),
      setData(patch: any) { Object.assign(this.data, patch) },
      triggerEvent: vi.fn(),
    }
    for (const k of Object.keys(opts.methods || {})) inst[k] = opts.methods[k].bind(inst)
    for (const k of Object.keys(opts.lifetimes || {})) inst[k] = opts.lifetimes[k].bind(inst)

    await inst.attached?.()
    await flush()
    expect(inst.data.platform).toBe(true)
    expect(inst.data.currentName).toBe('朗汇机电')

    await inst.onOpen()
    await flush()
    expect(inst.data.visible).toBe(true)
    expect(inst.data.companies).toHaveLength(2)
    // 无 LOGO 简称占位按统一公式 C=2 派生分行（如「朗汇机电」→「朗汇 / 机电」）
    expect(inst.data.companies[0].logoLines).toEqual(['朗汇', '机电'])

    inst.onSearch({ detail: { value: '星辰' } })
    expect(inst.data.filtered.map((x: any) => x.id)).toEqual([102])

    inst.onPick({ currentTarget: { dataset: { id: '102' } } })
    await flush()
    expect(storage.get('bizCompanyId')).toBe('102')
    expect(inst.triggerEvent).toHaveBeenCalledWith('change', expect.objectContaining({ companyId: 102 }))
    expect(inst.data.visible).toBe(false)
    expect(inst.data.currentName).toBe('星辰智能')
  })

  it('独立模式：组件不渲染切换条、不发门户企业列表请求', async () => {
    vi.doMock('../utils/sourceConfig', () => ({ SOURCE_COMPANY_ID: 101 }))
    const captured: any[] = []
    vi.stubGlobal('Component', (opts: any) => captured.push(opts))
    await import('../components/company-switch/index')
    const opts = captured[0]
    const inst: any = {
      data: JSON.parse(JSON.stringify(opts.data)),
      setData(patch: any) { Object.assign(this.data, patch) },
      triggerEvent: vi.fn(),
    }
    for (const k of Object.keys(opts.methods || {})) inst[k] = opts.methods[k].bind(inst)
    for (const k of Object.keys(opts.lifetimes || {})) inst[k] = opts.lifetimes[k].bind(inst)
    await inst.attached?.()
    await flush()
    expect(inst.data.platform).toBe(false)
    expect(mocks.request).not.toHaveBeenCalled()
    inst.onOpen()
    expect(mocks.request).not.toHaveBeenCalled()
  })
})

describe('企业切换统一收敛到「我的」唯一入口', () => {
  it('员工登录页不再放切换栏，只读继承当前企业上下文', () => {
    const json = JSON.parse(read('pages/employee/login/login.json'))
    expect(json.usingComponents || {}).not.toHaveProperty('company-switch')
    const wxml = read('pages/employee/login/login.wxml')
    expect(wxml).not.toContain('<company-switch')
    expect(wxml).not.toContain('onCompanyChange')
    const ts = read('pages/employee/login/login.ts')
    expect(ts).not.toContain('onCompanyChange(')
    expect(ts).toContain('loadUnbindTemplate(getCompanyId())')
  })

  it('申请开通页恢复只读「申请加入」行，不再重复切换栏', () => {
    const json = JSON.parse(read('pages/apply/open/open.json'))
    expect(json.usingComponents || {}).not.toHaveProperty('company-switch')
    const wxml = read('pages/apply/open/open.wxml')
    expect(wxml).not.toContain('<company-switch')
    expect(wxml).toContain('class="company-value"')
    expect(wxml).toContain('wx:if="{{companyName}}"')
    const ts = read('pages/apply/open/open.ts')
    expect(ts).not.toContain('onCompanyChange(')
  })

  it('管理员登录页不加切换栏，多企业 code:3 明确引导回「我的」选企业', async () => {
    const json = JSON.parse(read('pages/admin/login/login.json'))
    expect(json.usingComponents || {}).not.toHaveProperty('company-switch')
    const wxml = read('pages/admin/login/login.wxml')
    expect(wxml).not.toContain('<company-switch')
    expect(wxml).toContain('管理企业名片与待办')
    expect(wxml).not.toContain('随时处理待审申请')

    vi.resetModules()
    vi.stubGlobal('Page', () => {})
    const { loginFailure } = await import('../pages/admin/login/login')
    const multi = loginFailure(3, '该微信绑定了多个企业管理员账号，请用账号密码登录')
    expect(multi.title).toBe('需要选择所属企业')
    expect(multi.content).toContain('我的')
    expect(multi.content).toContain('选择所属企业')
    const unbound = loginFailure(3, '该微信还没有绑定管理员账号，请先用账号密码登录')
    expect(unbound.title).toBe('免密登录不可用')
    expect(unbound.content).toContain('账号密码登录')
  })

  it('「我的」未登录态保留唯一切换入口', () => {
    const json = JSON.parse(read('pages/employee/me/me.json'))
    expect(json.usingComponents['company-switch']).toBe('/components/company-switch/index')
    const wxml = read('pages/employee/me/me.wxml')
    const guest = wxml.slice(wxml.indexOf('class="guest"'), wxml.indexOf('<!-- 已登录 -->'))
    expect(guest).toContain('<company-switch')
  })

  it('名片墙收到 query.companyId 时立即写粘滞，不再等点开员工名片', () => {
    const ts = read('pages/team/team.ts')
    expect(ts).toContain('setCompanyId')
    expect(ts).toContain('if (cid > 0) setCompanyId(cid)')
  })
})

describe('平台版「我的」布局与切换弹层体验', () => {
  it('品牌 slogan 置顶，企业切换栏紧贴员工登录卡组成同一张卡', () => {
    const wxml = read('pages/employee/me/me.wxml')
    const css = read('pages/employee/me/me.wxss')
    const guest = wxml.slice(wxml.indexOf('class="guest"'), wxml.indexOf('<!-- 已登录 -->'))
    const brandAt = guest.indexOf('class="me-brand"')
    const switchAt = guest.indexOf('<company-switch')
    const staffAt = guest.indexOf('bindtap="goLogin"', switchAt)
    expect(brandAt).toBeGreaterThanOrEqual(0)
    expect(switchAt).toBeGreaterThan(brandAt)
    expect(staffAt).toBeGreaterThan(switchAt)
    // 切换栏与员工卡同处一个组合容器，中间不夹品牌卡或入驻卡
    expect(guest.slice(switchAt, staffAt)).not.toContain('me-brand')
    expect(guest.slice(switchAt, staffAt)).not.toContain('me-card-register')
    expect(guest).toContain('class="me-entry"')
    expect(css).toContain('.me-entry')
  })

  it('弹层有拖动条、独立搜索区、清空按钮与可滚动列表，遮罩阻止页面穿透', () => {
    const wxml = read('components/company-switch/index.wxml')
    const wxss = read('components/company-switch/index.wxss')
    expect(wxml).toContain('class="cs-sheet-handle"')
    expect(wxml).toContain('class="cs-search-wrap"')
    expect(wxml).toContain('class="cs-search-input"')
    expect(wxml).toContain('bindtap="onClearSearch"')
    expect(wxml).toContain('<scroll-view class="cs-list" scroll-y enhanced')
    expect(wxml).toContain('show-scrollbar="{{false}}"')
    expect(wxml).toContain('catchtouchmove="noop"')
    // 弹层固定高度 + flex 子项不压缩 + scroll-view 显式 0 基高，否则微信里滚不动
    expect(wxss).toMatch(/\.cs-sheet\s*\{[^}]*height:\s*\d+vh/)
    expect(wxss).toMatch(/\.cs-sheet-hd\s*\{[^}]*flex:\s*none/)
    expect(wxss).toMatch(/\.cs-search-wrap\s*\{[^}]*flex:\s*none/)
    expect(wxss).toMatch(/\.cs-list\s*\{[^}]*height:\s*0/)
    expect(wxss).toMatch(/\.cs-list\s*\{[^}]*min-height:\s*0/)
    expect(wxss).toContain('cs-slide-up')
  })

  it('首次打开拉取企业列表后缓存，重复打开不再发请求；清空搜索即时复位', async () => {
    storage.set('bizCompanyId', '101')
    vi.doMock('../utils/sourceConfig', () => ({ SOURCE_COMPANY_ID: 0 }))
    const captured: any[] = []
    vi.stubGlobal('Component', (opts: any) => captured.push(opts))
    await import('../components/company-switch/index')
    const opts = captured[0]
    const inst: any = {
      data: JSON.parse(JSON.stringify(opts.data)),
      setData(patch: any) { Object.assign(this.data, patch) },
      triggerEvent: vi.fn(),
    }
    for (const k of Object.keys(opts.methods || {})) inst[k] = opts.methods[k].bind(inst)
    for (const k of Object.keys(opts.lifetimes || {})) inst[k] = opts.lifetimes[k].bind(inst)

    await inst.attached?.()
    await flush()
    await inst.onOpen()
    await flush()
    expect(mocks.request.mock.calls.filter((c: any[]) => String(c[1]).indexOf('/api/public/portal-companies') === 0)).toHaveLength(1)

    inst.onSearch({ detail: { value: '星辰' } })
    expect(inst.data.filtered.map((x: any) => x.id)).toEqual([102])
    inst.onClearSearch()
    await flush()
    expect(inst.data.keyword).toBe('')
    expect(inst.data.filtered).toHaveLength(2)

    inst.onClose()
    await inst.onOpen()
    await flush()
    expect(mocks.request.mock.calls.filter((c: any[]) => String(c[1]).indexOf('/api/public/portal-companies') === 0)).toHaveLength(1)
    expect(inst.data.visible).toBe(true)
  })

  it('弹层搜索防抖走服务端 q，触底按页加载更多', async () => {
    const wxml = read('components/company-switch/index.wxml')
    expect(wxml).toContain('bindscrolltolower="onLoadMore"')
    expect(wxml).toContain('上滑加载更多')

    vi.useFakeTimers()
    const all = Array.from({ length: 60 }, (_, i) => ({
      id: 200 + i, name: '企业 ' + (200 + i), shortName: '企' + (200 + i), logo: '',
    }))
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path.indexOf('/api/public/portal-companies') === 0) {
        const query = decodeURIComponent(path.split('?')[1] || '')
        const q = (query.match(/(?:^|&)q=([^&]*)/) || [])[1] || ''
        const page = Number((query.match(/(?:^|&)page=(\d+)/) || [])[1] || 1)
        const size = Number((query.match(/(?:^|&)size=(\d+)/) || [])[1] || 50)
        const matched = q ? all.filter((c) => c.shortName.includes(q) || c.name.includes(q)) : all
        const start = (page - 1) * size
        return {
          code: 0, data: matched.slice(start, start + size),
          total: matched.length, page, size, hasMore: start + size < matched.length,
        }
      }
      return { code: 0 }
    })

    vi.doMock('../utils/sourceConfig', () => ({ SOURCE_COMPANY_ID: 0 }))
    const captured: any[] = []
    vi.stubGlobal('Component', (opts: any) => captured.push(opts))
    await import('../components/company-switch/index')
    const opts = captured[0]
    const inst: any = {
      data: JSON.parse(JSON.stringify(opts.data)),
      setData(patch: any) { Object.assign(this.data, patch) },
      triggerEvent: vi.fn(),
    }
    for (const k of Object.keys(opts.methods || {})) inst[k] = opts.methods[k].bind(inst)
    for (const k of Object.keys(opts.lifetimes || {})) inst[k] = opts.lifetimes[k].bind(inst)

    await inst.onOpen()
    await vi.advanceTimersByTimeAsync(0)
    expect(inst.data.companies).toHaveLength(50)
    expect(inst.data.total).toBe(60)
    expect(inst.data.hasMore).toBe(true)
    const callsBefore = mocks.request.mock.calls.length

    inst.onLoadMore()
    await vi.advanceTimersByTimeAsync(0)
    expect(inst.data.companies).toHaveLength(60)
    expect(inst.data.hasMore).toBe(false)
    expect(mocks.request.mock.calls.length).toBe(callsBefore + 1)

    inst.onSearch({ detail: { value: '企205' } })
    expect(mocks.request.mock.calls.length).toBe(callsBefore + 1)
    await vi.advanceTimersByTimeAsync(200)
    expect(mocks.request.mock.calls.length).toBe(callsBefore + 2)
    expect(mocks.request.mock.calls[callsBefore + 1][1]).toContain('q=%E4%BC%81205')
    expect(inst.data.filtered.map((x: any) => x.id)).toEqual([205])
    inst.onClose()
  })
})
