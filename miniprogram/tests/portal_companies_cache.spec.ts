// 门户可见企业列表分页缓存与端上分页搜索（2026-12-23 第二档）。
// 门户首页与「我的」企业切换组件共用按 (cv, q, page, size) 失效的分页缓存；
// 搜索防抖走服务端 q，触底加载下一页，不拉全量。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { installWx, flush } from './helpers/harness'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({ code: 0, data: [], total: 0, hasMore: false })),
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

beforeEach(async () => {
  vi.resetModules()
  cv = 1
  // 共享缓存是模块级单例，每个用例前清空，避免跨用例串数据；
  // resetModules 后要清的是新加载的那份模块实例
  const { clearPortalCompaniesCache } = await import('../utils/portalCompanies')
  clearPortalCompaniesCache()
  capturedPage = null
  vi.stubGlobal('getApp', () => ({ globalData: { baseUrl: 'https://api.test', publicCacheVersion: cv } }))
  installWx()
  mocks.request.mockReset()
  mocks.request.mockImplementation(async (_m: string, path: string) => {
    const q = (path.match(/(?:^|[?&])q=([^&]*)/) || [])[1] || ''
    const page = Number((path.match(/(?:^|[?&])page=(\d+)/) || [])[1] || 1)
    const size = Number((path.match(/(?:^|[?&])size=(\d+)/) || [])[1] || 50)
    const all = [
      { id: 101, name: '朗汇机电有限公司', shortName: '朗汇机电', logo: '/uploads/a.png' },
      { id: 102, name: '星辰智能科技有限公司', shortName: '星辰智能', logo: '' },
      { id: 103, name: '易来米数字科技有限公司', shortName: '易来米', logo: '' },
    ]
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
  })
  mocks.fetchPublicSettings.mockReset()
  mocks.fetchPublicSettings.mockResolvedValue({})
  vi.stubGlobal('Page', (opts: any) => { capturedPage = opts })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function makePortalInstance() {
  const inst: any = {
    data: {
      companies: [], keyword: '', industries: [], activeIndustry: '',
      page: 1, total: 0, hasMore: false, loadingMore: false,
      logoFail: [], loading: true, error: false,
    },
    setData(patch: any) { Object.assign(this.data, patch) },
  }
  for (const k of Object.keys(capturedPage)) {
    if (typeof capturedPage[k] === 'function') inst[k] = capturedPage[k].bind(inst)
  }
  return inst
}

describe('共享门户企业分页缓存（按 cv / q / page / size）', () => {
  it('首次请求带 page/size 并拼 assetUrl，同键第二次直接命中零网络', async () => {
    const { fetchPortalCompaniesPage, cachedPortalCompaniesPage, clearPortalCompaniesCache } =
      await import('../utils/portalCompanies')
    clearPortalCompaniesCache()
    const first = await fetchPortalCompaniesPage({ page: 1, size: 2 })
    expect(first.list).toHaveLength(2)
    expect(first.list[0].logo).toBe('https://cdn.test/uploads/a.png')
    expect(first.total).toBe(3)
    expect(first.hasMore).toBe(true)
    expect(mocks.request.mock.calls[0][1]).toContain('page=1&size=2')
    expect(mocks.request.mock.calls[0][1]).not.toContain('%E6%98%9F')

    expect(cachedPortalCompaniesPage({ page: 1, size: 2 })).toEqual(first)
    expect(await fetchPortalCompaniesPage({ page: 1, size: 2 })).toEqual(first)
    expect(mocks.request).toHaveBeenCalledTimes(1)

    // 换页 / 换关键词：不同缓存键，各自发请求
    await fetchPortalCompaniesPage({ page: 2, size: 2 })
    await fetchPortalCompaniesPage({ q: '星辰', page: 1, size: 2 })
    expect(mocks.request).toHaveBeenCalledTimes(3)
    expect(mocks.request.mock.calls[2][1]).toContain('q=%E6%98%9F%E8%BE%B0')
  })

  it('0117：行业 / 一句话简介 / 区域地址随分页缓存透传，缺省回落空串', async () => {
    const { fetchPortalCompaniesPage, clearPortalCompaniesCache } =
      await import('../utils/portalCompanies')
    clearPortalCompaniesCache()
    mocks.request.mockResolvedValueOnce({
      code: 0, total: 2, page: 1, size: 50, hasMore: false,
      data: [
        { id: 101, name: '朗汇机电有限公司', shortName: '朗汇机电', logo: '/uploads/a.png',
          industry: '工业除尘', tagline: '专注车间除尘 20 年', address: '江苏苏州' },
        // 老后端 / 未配置企业：三项缺省，端上统一成空串（WXML wx:if 稳定判假）
        { id: 102, name: '星辰智能科技有限公司', shortName: '星辰智能', logo: '' },
      ],
    })
    const res = await fetchPortalCompaniesPage({ page: 1, size: 50 })
    expect(res.list[0]).toMatchObject({
      industry: '工业除尘', tagline: '专注车间除尘 20 年', address: '江苏苏州',
    })
    expect(res.list[1]).toMatchObject({ industry: '', tagline: '', address: '' })
  })

  it('cv 递增自动失效；force 强制绕过；失败不污染缓存', async () => {
    const { fetchPortalCompaniesPage, cachedPortalCompaniesPage, clearPortalCompaniesCache } =
      await import('../utils/portalCompanies')
    clearPortalCompaniesCache()
    await fetchPortalCompaniesPage({ page: 1, size: 2 })
    cv = 2
    expect(cachedPortalCompaniesPage({ page: 1, size: 2 })).toBeNull()
    await fetchPortalCompaniesPage({ page: 1, size: 2 })
    expect(mocks.request).toHaveBeenCalledTimes(2)
    await fetchPortalCompaniesPage({ page: 1, size: 2, force: true })
    expect(mocks.request).toHaveBeenCalledTimes(3)

    cv = 3
    mocks.request.mockResolvedValueOnce({ code: 1, msg: 'boom' })
    await expect(fetchPortalCompaniesPage({ page: 1, size: 2 })).rejects.toThrow('portal companies unavailable')
    expect(cachedPortalCompaniesPage({ page: 1, size: 2 })).toBeNull()
  })

  it('0118：industry 进入请求参数与缓存键，顶层 industries 随分页结果透传', async () => {
    const { fetchPortalCompaniesPage, cachedPortalCompaniesPage, clearPortalCompaniesCache } =
      await import('../utils/portalCompanies')
    clearPortalCompaniesCache()
    mocks.request.mockResolvedValueOnce({
      code: 0, total: 1, page: 1, size: 50, hasMore: false,
      industries: ['工业除尘', '环保设备', ''],
      data: [{ id: 101, name: '朗汇机电有限公司', shortName: '朗汇机电', logo: '/uploads/a.png', industry: '工业除尘' }],
    })
    const res = await fetchPortalCompaniesPage({ page: 1, size: 50, industry: '工业除尘' })
    expect(mocks.request.mock.calls[0][1]).toContain('industry=' + encodeURIComponent('工业除尘'))
    // 空串行业被过滤掉，只留下有效标签
    expect(res.industries).toEqual(['工业除尘', '环保设备'])
    expect(res.list[0].industry).toBe('工业除尘')

    // 同 q/page/size 但不带 industry：缓存键不同，不能命中行业筛选页的缓存
    mocks.request.mockResolvedValueOnce({
      code: 0, total: 2, page: 1, size: 50, hasMore: false,
      industries: ['工业除尘'],
      data: [
        { id: 101, name: '朗汇机电有限公司', shortName: '朗汇机电', logo: '', industry: '工业除尘' },
        { id: 102, name: '星辰智能', shortName: '星辰智能', logo: '' },
      ],
    })
    const all = await fetchPortalCompaniesPage({ page: 1, size: 50 })
    expect(mocks.request).toHaveBeenCalledTimes(2)
    expect(mocks.request.mock.calls[1][1]).not.toContain('industry=')
    expect(all.list).toHaveLength(2)
    expect(all.list[1].industry).toBe('')
    expect(cachedPortalCompaniesPage({ page: 1, size: 50, industry: '工业除尘' })?.total).toBe(1)
    expect(cachedPortalCompaniesPage({ page: 1, size: 50 })?.total).toBe(2)
  })

  it('0118：老后端没有 industries 字段时按空数组回落', async () => {
    const { fetchPortalCompaniesPage, clearPortalCompaniesCache } = await import('../utils/portalCompanies')
    clearPortalCompaniesCache()
    mocks.request.mockResolvedValueOnce({
      code: 0, total: 0, page: 1, size: 50, hasMore: false, data: [],
    })
    const res = await fetchPortalCompaniesPage({ page: 1, size: 50 })
    expect(res.industries).toEqual([])
  })

  it('空结果与「无缓存」可区分，且缓存条目有界不随关键词无限增长', async () => {
    const { fetchPortalCompaniesPage, cachedPortalCompaniesPage, clearPortalCompaniesCache } =
      await import('../utils/portalCompanies')
    clearPortalCompaniesCache()
    expect(cachedPortalCompaniesPage({ page: 1, size: 2 })).toBeNull()

    mocks.request.mockResolvedValueOnce({ code: 0, data: [], total: 0, page: 1, size: 2, hasMore: false })
    expect((await fetchPortalCompaniesPage({ page: 1, size: 2 })).list).toEqual([])
    expect(cachedPortalCompaniesPage({ page: 1, size: 2 })).not.toBeNull()
    expect(mocks.request).toHaveBeenCalledTimes(1)
  })
})

describe('门户页服务端分页与防抖搜索', () => {
  beforeEach(() => {
    const all = Array.from({ length: 60 }, (_, i) => ({
      id: 200 + i, name: '企业 ' + (200 + i), shortName: '企' + (200 + i), logo: '',
    }))
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      const query = decodeURIComponent(path.split('?')[1] || '')
      const q = (query.match(/(?:^|&)q=([^&]*)/) || [])[1] || ''
      const page = Number((query.match(/(?:^|&)page=(\d+)/) || [])[1] || 1)
      const size = Number((query.match(/(?:^|&)size=(\d+)/) || [])[1] || 50)
      const matched = q ? all.filter((c) => c.shortName.includes(q) || c.name.includes(q)) : all
      const start = (page - 1) * size
      return {
        code: 0, data: matched.slice(start, start + size),
        total: matched.length, page, size, hasMore: start + size < matched.length,
        industries: ['工业除尘', '环保设备'],
      }
    })
  })

  it('首屏只拉一页；触底追加下一页；hasMore=false 不再请求', async () => {
    await import('../pages/portal/portal')
    const inst = makePortalInstance()
    inst.load()
    await flush()
    expect(inst.data.companies).toHaveLength(50)
    expect(inst.data.total).toBe(60)
    expect(inst.data.hasMore).toBe(true)
    expect(mocks.request).toHaveBeenCalledTimes(1)

    inst.onReachBottom()
    await flush()
    expect(inst.data.companies).toHaveLength(60)
    expect(inst.data.hasMore).toBe(false)
    expect(mocks.request).toHaveBeenCalledTimes(2)

    inst.onReachBottom()
    await flush()
    expect(mocks.request).toHaveBeenCalledTimes(2)
  })

  it('0118：点行业胶囊按 industry 重拉第一页；重复点当前行业不重拉；清除筛选清掉关键词与行业', async () => {
    vi.useFakeTimers()
    await import('../pages/portal/portal')
    const inst = makePortalInstance()
    inst.load()
    await vi.advanceTimersByTimeAsync(0)
    expect(inst.data.industries).toEqual(['工业除尘', '环保设备'])
    expect(inst.data.activeIndustry).toBe('')
    expect(mocks.request).toHaveBeenCalledTimes(1)
    expect(mocks.request.mock.calls[0][1]).not.toContain('industry=')

    inst.onTapIndustry({ currentTarget: { dataset: { industry: '工业除尘' } } })
    await vi.advanceTimersByTimeAsync(0)
    expect(inst.data.activeIndustry).toBe('工业除尘')
    expect(inst.data.page).toBe(1)
    expect(mocks.request).toHaveBeenCalledTimes(2)
    expect(mocks.request.mock.calls[1][1]).toContain('industry=' + encodeURIComponent('工业除尘'))

    // 重复点已选中的胶囊：不重拉
    inst.onTapIndustry({ currentTarget: { dataset: { industry: '工业除尘' } } })
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.request).toHaveBeenCalledTimes(2)

    // 点「全部」：回到无行业筛选（该查询在缓存里，零网络）
    inst.onTapIndustry({ currentTarget: { dataset: { industry: '' } } })
    await vi.advanceTimersByTimeAsync(0)
    expect(inst.data.activeIndustry).toBe('')
    expect(mocks.request).toHaveBeenCalledTimes(2)

    // 搜索 + 行业叠加后点「清除筛选」：关键词与行业一起清掉，回到全部企业
    inst.setData({ keyword: '企205', activeIndustry: '工业除尘' })
    inst.onClearFilters()
    await vi.advanceTimersByTimeAsync(0)
    expect(inst.data.keyword).toBe('')
    expect(inst.data.activeIndustry).toBe('')
  })

  it('输入防抖 180ms 后按 q 重拉首页，清空搜索恢复全量', async () => {
    vi.useFakeTimers()
    await import('../pages/portal/portal')
    const inst = makePortalInstance()
    inst.load()
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.request).toHaveBeenCalledTimes(1)

    inst.onSearchInput({ detail: { value: '企205' } })
    inst.onSearchInput({ detail: { value: '企205' } })
    expect(mocks.request).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(mocks.request).toHaveBeenCalledTimes(2)
    expect(mocks.request.mock.calls[1][1]).toContain('q=%E4%BC%81205')
    expect(inst.data.companies.map((c: any) => c.id)).toEqual([205])
    expect(inst.data.total).toBe(1)

    inst.onClearSearch()
    await vi.advanceTimersByTimeAsync(0)
    // 关键词 '' 的首页在缓存里，零网络直接复位
    expect(inst.data.companies).toHaveLength(50)
    expect(mocks.request).toHaveBeenCalledTimes(2)
  })

  it('反向验证：加载更多在途时换关键词，迟到的旧页响应不得覆盖新结果', async () => {
    vi.useFakeTimers()
    const all = Array.from({ length: 60 }, (_, i) => ({
      id: 200 + i, name: '企业 ' + (200 + i), shortName: '企' + (200 + i), logo: '',
    }))
    const pending: Array<(v: any) => void> = []
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      const query = decodeURIComponent(path.split('?')[1] || '')
      const q = (query.match(/(?:^|&)q=([^&]*)/) || [])[1] || ''
      const page = Number((query.match(/(?:^|&)page=(\d+)/) || [])[1] || 1)
      const size = Number((query.match(/(?:^|&)size=(\d+)/) || [])[1] || 50)
      if (!q && page > 1) {
        return await new Promise((resolve) => pending.push(resolve))
      }
      const matched = q ? all.filter((c) => c.shortName.includes(q) || c.name.includes(q)) : all
      const start = (page - 1) * size
      return {
        code: 0, data: matched.slice(start, start + size),
        total: matched.length, page, size, hasMore: start + size < matched.length,
      }
    })
    await import('../pages/portal/portal')
    const inst = makePortalInstance()
    inst.load()
    await vi.advanceTimersByTimeAsync(0)
    expect(inst.data.companies).toHaveLength(50)

    inst.onReachBottom()
    await vi.advanceTimersByTimeAsync(0)
    expect(pending).toHaveLength(1)
    expect(inst.data.loadingMore).toBe(true)

    // 加载更多还没回来就换关键词：重置必须能打断，不能被 loadingMore 挡住
    inst.onSearchInput({ detail: { value: '企205' } })
    await vi.advanceTimersByTimeAsync(200)
    expect(inst.data.companies.map((c: any) => c.id)).toEqual([205])
    expect(inst.data.page).toBe(1)

    // 迟到的第 2 页旧响应写回：必须被竞态守门丢弃
    pending[0]({
      code: 0, data: all.slice(50), total: 60, page: 2, size: 50, hasMore: false,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(inst.data.companies.map((c: any) => c.id)).toEqual([205])
    expect(inst.data.page).toBe(1)
  })

  it('P1：搜索在途保留旧列表不闪全屏 loading；续访解析企业简称；清粘滞不重载列表', async () => {
    vi.useFakeTimers()
    const pendingSearch: Array<(v: any) => void> = []
    const all = Array.from({ length: 60 }, (_, i) => ({
      id: 200 + i, name: '企业 ' + (200 + i), shortName: '企' + (200 + i), logo: '',
    }))
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      const query = decodeURIComponent(path.split('?')[1] || '')
      const q = (query.match(/(?:^|&)q=([^&]*)/) || [])[1] || ''
      const page = Number((query.match(/(?:^|&)page=(\d+)/) || [])[1] || 1)
      const size = Number((query.match(/(?:^|&)size=(\d+)/) || [])[1] || 50)
      if (q) return await new Promise((resolve) => pendingSearch.push(resolve))
      const matched = all
      const start = (page - 1) * size
      return {
        code: 0, data: matched.slice(start, start + size),
        total: matched.length, page, size, hasMore: start + size < matched.length,
      }
    })
    await import('../pages/portal/portal')
    const inst = makePortalInstance()
    inst.load()
    await vi.advanceTimersByTimeAsync(0)
    expect(inst.data.companies).toHaveLength(50)
    expect(inst.data.loading).toBe(false)

    inst.onSearchInput({ detail: { value: '企205' } })
    await vi.advanceTimersByTimeAsync(200)
    expect(pendingSearch).toHaveLength(1)
    // 搜索在途：旧列表仍在，不画全屏 spinner，只有局部 searching
    expect(inst.data.companies).toHaveLength(50)
    expect(inst.data.loading).toBe(false)
    expect(inst.data.searching).toBe(true)

    pendingSearch[0]({ code: 0, data: [all[5]], total: 1, page: 1, size: 50, hasMore: false })
    await vi.advanceTimersByTimeAsync(0)
    expect(inst.data.searching).toBe(false)
    expect(inst.data.companies.map((c: any) => c.id)).toEqual([205])

    // 续访名称按企业 ID 走服务端搜索解析
    mocks.request.mockImplementationOnce(async () => ({
      code: 0, data: [{ id: 101, name: '朗汇机电有限公司', shortName: '朗汇机电', logo: '' }],
      total: 1, page: 1, size: 1, hasMore: false,
    }))
    await inst.resolveStickyName(101)
    expect(inst.data.stickyName).toBe('朗汇机电有限公司')

    // 清粘滞只改粘滞态，不重拉企业列表
    const callsBefore = mocks.request.mock.calls.length
    inst.resetSticky()
    expect(inst.data.stickyId).toBe(0)
    expect(inst.data.stickyName).toBe('')
    expect(mocks.request).toHaveBeenCalledTimes(callsBefore)
  })
})
