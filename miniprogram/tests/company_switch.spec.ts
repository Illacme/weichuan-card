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

beforeEach(() => {
  vi.resetModules()
  const installed = installWx()
  wxStub = installed.wx
  storage = installed.storage
  mocks.request.mockReset()
  mocks.request.mockImplementation(async (_m: string, path: string) => {
    if (path === '/api/public/portal-companies') {
      return {
        code: 0,
        data: [
          { id: 101, name: '朗汇机电有限公司', shortName: '朗汇机电', logo: '' },
          { id: 102, name: '星辰智能科技有限公司', shortName: '星辰智能', logo: '' },
        ],
      }
    }
    if (path === '/api/company') return { code: 0, data: { shortName: '朗汇机电', name: '朗汇机电有限公司', logo: '' } }
    return { code: 0 }
  })
})

afterEach(() => {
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

  it('列表只用门户白名单接口，不自己造企业范围', () => {
    expect(compTs).toContain('/api/public/portal-companies')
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

describe('三页接入与门户选企业即粘滞', () => {
  it('登录页注册并使用切换组件，切换后刷新品牌与解绑订阅模板', () => {
    const json = JSON.parse(read('pages/employee/login/login.json'))
    expect(json.usingComponents['company-switch']).toBe('/components/company-switch/index')
    const wxml = read('pages/employee/login/login.wxml')
    expect(wxml).toContain('<company-switch')
    expect(wxml).toContain('bind:change="onCompanyChange"')
    const ts = read('pages/employee/login/login.ts')
    expect(ts).toContain('async onCompanyChange(')
    expect(ts).toContain('this.loadBrand()')
    expect(ts).toContain('loadUnbindTemplate(getCompanyId())')
  })

  it('申请开通页用切换组件替换静态「申请加入」行，切换后刷新目标企业', () => {
    const json = JSON.parse(read('pages/apply/open/open.json'))
    expect(json.usingComponents['company-switch']).toBe('/components/company-switch/index')
    const wxml = read('pages/apply/open/open.wxml')
    expect(wxml).toContain('<company-switch')
    expect(wxml).toContain('bind:change="onCompanyChange"')
    expect(wxml).toContain('wx:elif="{{companyName}}"')
    const ts = read('pages/apply/open/open.ts')
    expect(ts).toContain('onCompanyChange(')
    expect(ts).toContain('this.loadCompany()')
  })

  it('「我的」未登录态接入切换组件，让员工不必先找企业名片', () => {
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
