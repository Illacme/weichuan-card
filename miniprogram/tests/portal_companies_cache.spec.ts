// 门户可见企业列表共享缓存与分批渲染（2026-12-22 第一档性能落地）。
// 门户首页与「我的」企业切换组件共用同一份按 cv 失效的列表，
// 避免同会话重复请求；企业很多时分批推进 setData + 懒加载 LOGO。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { installWx, flush } from './helpers/harness'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({ code: 0, data: [] })),
  fetchPublicSettings: vi.fn(async () => ({})),
}))

vi.mock('../utils/request', () => ({
  request: mocks.request,
  assetUrl: (u: string) => (u ? (/^https?:\/\//i.test(u) ? u : 'https://cdn.test' + u) : ''),
  apiBaseUrl: () => 'https://api.test',
}))
vi.mock('../utils/config', () => ({
  fetchPublicSettings: mocks.fetchPublicSettings,
  wxEnvVersion: () => 'release',
}))
let cv = 1
let capturedPage: any = null

beforeEach(() => {
  vi.resetModules()
  cv = 1
  capturedPage = null
  vi.stubGlobal('getApp', () => ({ globalData: { baseUrl: 'https://api.test', publicCacheVersion: cv } }))
  installWx()
  mocks.request.mockReset()
  mocks.request.mockImplementation(async () => ({
    code: 0,
    data: [
      { id: 101, name: '朗汇机电有限公司', shortName: '朗汇机电', logo: '/uploads/a.png' },
      { id: 102, name: '星辰智能科技有限公司', shortName: '星辰智能', logo: '' },
    ],
  }))
  mocks.fetchPublicSettings.mockReset()
  mocks.fetchPublicSettings.mockResolvedValue({})
  vi.stubGlobal('Page', (opts: any) => { capturedPage = opts })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('共享门户企业列表缓存（按 cv 失效）', () => {
  it('首次请求拉全量并拼 assetUrl，同 cv 第二次直接命中零网络', async () => {
    const { fetchPortalCompanies, cachedPortalCompanies, clearPortalCompaniesCache } =
      await import('../utils/portalCompanies')
    clearPortalCompaniesCache()
    const first = await fetchPortalCompanies()
    expect(first).toHaveLength(2)
    expect(first[0].logo).toBe('https://cdn.test/uploads/a.png')
    expect(mocks.request).toHaveBeenCalledTimes(1)

    expect(cachedPortalCompanies()).toEqual(first)
    const second = await fetchPortalCompanies()
    expect(second).toEqual(first)
    expect(mocks.request).toHaveBeenCalledTimes(1)
  })

  it('cv 递增自动失效并重新请求；force 强制绕过缓存', async () => {
    const { fetchPortalCompanies, clearPortalCompaniesCache } = await import('../utils/portalCompanies')
    clearPortalCompaniesCache()
    await fetchPortalCompanies()
    cv = 2
    await fetchPortalCompanies()
    expect(mocks.request).toHaveBeenCalledTimes(2)
    await fetchPortalCompanies()
    expect(mocks.request).toHaveBeenCalledTimes(2)
    await fetchPortalCompanies(true)
    expect(mocks.request).toHaveBeenCalledTimes(3)
  })

  it('空白名单与「无缓存」可区分，空列表也会被缓存；失败不污染缓存', async () => {
    const { fetchPortalCompanies, cachedPortalCompanies, clearPortalCompaniesCache } =
      await import('../utils/portalCompanies')
    clearPortalCompaniesCache()
    expect(cachedPortalCompanies()).toBeNull()

    mocks.request.mockResolvedValueOnce({ code: 0, data: [] })
    expect(await fetchPortalCompanies()).toEqual([])
    expect(cachedPortalCompanies()).toEqual([])

    cv = 3
    mocks.request.mockResolvedValueOnce({ code: 1, msg: 'boom' })
    await expect(fetchPortalCompanies()).rejects.toThrow('portal companies unavailable')
    expect(cachedPortalCompanies()).toBeNull()
  })
})

describe('门户页分批渲染', () => {
  it('250 家企业按 100 → 200 → 250 分批推进，首屏不等全量', async () => {
    await import('../pages/portal/portal')
    const inst: any = {
      data: { companies: [], loading: true, error: false },
      setData(patch: any) { Object.assign(this.data, patch) },
    }
    for (const k of Object.keys(capturedPage)) {
      if (typeof capturedPage[k] === 'function') inst[k] = capturedPage[k].bind(inst)
    }
    const sizes: number[] = []
    const orig = inst.setData.bind(inst)
    inst.setData = (patch: any) => { orig(patch); sizes.push(inst.data.companies.length) }

    const list = Array.from({ length: 250 }, (_, i) => ({ id: i + 1, name: '企业', shortName: '企', logo: '' }))
    inst.renderCompanies(list)
    await flush()
    await flush()
    expect(sizes).toEqual([100, 200, 250])
    expect(inst.data.companies).toHaveLength(250)
    expect(inst.data.loading).toBe(false)
  })
})
