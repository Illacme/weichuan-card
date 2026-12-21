import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

// 企业列表接口：默认返回两家企业，个别用例改写返回值
const mocks = vi.hoisted(() => ({
  listCompanies: vi.fn(),
  listCompanyOptions: vi.fn(),
  getCompanyInfo: vi.fn(async (): Promise<any> => ({ id: 1, logo: '/uploads/t/9/logo.png' })),
}))

vi.mock('@/api/tenants', () => ({
  listCompanies: mocks.listCompanies,
  listCompanyOptions: mocks.listCompanyOptions,
}))
vi.mock('@/api/content', () => ({ getCompanyInfo: mocks.getCompanyInfo }))

import { useTenantStore } from '@/store/tenant'
import { getCompanyScope, setCompanyScope } from '@/store/companyScope'

// 「当前管理的企业」是平台超管跨租户视角的唯一来源，它的三个输出都要钉死：
//   ① needPick（决定页面是否显示「请先选择企业」）；
//   ② currentId 持久化（刷新后不丢）；
//   ③ companyScope（决定请求是否带 ?companyId=）。
// ③ 是最关键的：它错了不会报错，只会静默展示/写入别家企业的数据。
function companiesFixture() {
  return [
    { id: 1, name: '朗汇机电设备有限公司', shortName: '朗汇机电', status: 'enabled', employeeCount: 1, adminCount: 1, createdAt: '' },
    { id: 2, name: '某某科技有限公司', shortName: '', status: 'disabled', employeeCount: 0, adminCount: 0, createdAt: '' },
  ]
}

describe('useTenantStore 当前企业', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    setCompanyScope(0, false)
    mocks.listCompanies.mockReset()
    mocks.listCompanyOptions.mockReset()
    mocks.listCompanyOptions.mockResolvedValue(companiesFixture().map((c) => ({ ...c })))
    mocks.getCompanyInfo.mockReset()
    mocks.getCompanyInfo.mockResolvedValue({ id: 1, logo: '/uploads/t/9/logo.png' })
  })

  it('企业管理员：固定本企业，且不注入 companyId', () => {
    const s = useTenantStore()
    s.syncIdentity(false, 9)

    expect(s.currentId).toBe(9)
    expect(s.needPick).toBe(false)
    // 后端本来就只认他这家，多传参数只会让「谁在收窄」变含糊
    expect(getCompanyScope()).toEqual({ companyId: 0, active: false })
  })

  it('平台超管未选企业：needPick 为真，且不注入 companyId', () => {
    const s = useTenantStore()
    s.syncIdentity(true, 0)

    expect(s.currentId).toBe(0)
    expect(s.needPick).toBe(true)
    expect(getCompanyScope()).toEqual({ companyId: 0, active: false })
  })

  it('选中企业：写入 localStorage 并激活请求作用域', () => {
    const s = useTenantStore()
    s.syncIdentity(true, 0)
    s.setCurrent(2)

    expect(s.currentId).toBe(2)
    expect(s.needPick).toBe(false)
    expect(localStorage.getItem('admin_scope_company_id')).toBe('2')
    expect(getCompanyScope()).toEqual({ companyId: 2, active: true })
  })

  it('取消选择：清掉持久化并关闭作用域', () => {
    const s = useTenantStore()
    s.syncIdentity(true, 0)
    s.setCurrent(2)
    s.setCurrent(0)

    expect(s.currentId).toBe(0)
    expect(localStorage.getItem('admin_scope_company_id')).toBeNull()
    expect(getCompanyScope().active).toBe(false)
  })

  it('刷新页面：从 localStorage 恢复当前企业', () => {
    localStorage.setItem('admin_scope_company_id', '2')
    setActivePinia(createPinia()) // 模拟新会话

    const s = useTenantStore()
    expect(s.currentId).toBe(2)
  })

  it('ensureLoaded 只对平台超管发请求，且只发一次', async () => {
    const s = useTenantStore()
    s.syncIdentity(false, 3)
    await s.ensureLoaded()
    expect(mocks.listCompanyOptions).not.toHaveBeenCalled()

    s.syncIdentity(true, 0)
    await s.ensureLoaded()
    await s.ensureLoaded()
    expect(mocks.listCompanyOptions).toHaveBeenCalledTimes(1)
    expect(s.companies.map((c) => c.id)).toEqual([1, 2])
  })

  // AdminLayout 的 onMounted 里有两处 ensureLoaded（/api/admin/me 回来后一处、
  // 紧随其后的兜底一处），两次落在同一帧。此时 loaded 还是 false，
  // 只看 loaded 就会发出两个完全相同的请求——刷新一次后台白跑一次往返。
  it('并发调用 ensureLoaded 只发一次请求（刷新后台不重复拉）', async () => {
    const s = useTenantStore()
    s.syncIdentity(true, 0)

    await Promise.all([s.ensureLoaded(), s.ensureLoaded()])

    expect(mocks.listCompanyOptions).toHaveBeenCalledTimes(1)
    expect(s.companies).toHaveLength(2)
  })

  it('拉取失败后记下 error，供选择器判断「是没拉到」而不是「真的没有」', async () => {
    mocks.listCompanyOptions.mockRejectedValueOnce(new Error('network'))
    const s = useTenantStore()
    s.syncIdentity(true, 0)
    await s.ensureLoaded()

    expect(s.error).toBe(true)
    // 失败后允许重试：force=true 必须能绕过 inflight/loaded 的判断
    await s.ensureLoaded(true)
    expect(s.error).toBe(false)
    expect(s.companies).toHaveLength(2)
  })

  it('接口失败：保留已有候选，不把列表清空', async () => {
    const s = useTenantStore()
    s.syncIdentity(true, 0)
    await s.ensureLoaded()
    expect(s.companies).toHaveLength(2)

    mocks.listCompanyOptions.mockRejectedValueOnce(new Error('network'))
    await s.ensureLoaded(true)
    // 顶栏选择器宁可显示旧列表，也不要突然变空让人以为企业都没了
    expect(s.companies).toHaveLength(2)
    expect(s.loading).toBe(false)
  })

  // 企业被删 / 换了数据库：存下来的 id 已不存在，必须自动清掉，
  // 否则页面会带着一个不存在的 companyId 去请求，拿到空数据却没有任何提示
  it('存下来的企业已不存在：拉取后自动清空选择', async () => {
    localStorage.setItem('admin_scope_company_id', '99')
    setActivePinia(createPinia())
    const s = useTenantStore()
    s.syncIdentity(true, 0)

    await s.ensureLoaded()
    expect(s.currentId).toBe(0)
    expect(getCompanyScope().active).toBe(false)
  })

  it('关键字搜索：不因结果里没有当前企业就清空选择', async () => {
    const s = useTenantStore()
    s.syncIdentity(true, 0)
    await s.ensureLoaded()
    s.setCurrent(2)

    mocks.listCompanyOptions.mockResolvedValueOnce([companiesFixture()[0]])
    await s.search('朗汇')
    expect(s.keyword).toBe('朗汇')
    // 搜索只是换候选列表，不该把「我已经选好的企业」弄丢
    expect(s.currentId).toBe(2)
  })

  it('clear：登出后不继承上一个人的视角', () => {
    const s = useTenantStore()
    s.syncIdentity(true, 0)
    s.setCurrent(2)

    s.clear()
    expect(s.currentId).toBe(0)
    expect(s.isPlatform).toBe(false)
    expect(s.companies).toEqual([])
    expect(localStorage.getItem('admin_scope_company_id')).toBeNull()
    expect(getCompanyScope().active).toBe(false)
  })

  // 竞态回归：全量预取与关键字搜索同时在飞时，先发的全量请求后回来，
  // 会把搜索结果整个盖掉；用户随后点中的企业并不在当前候选里，
  // 而 currentId 已经写进 localStorage 和请求作用域——静默改错企业。
  it('并发乱序：先发的全量请求后回来，不能盖掉关键字搜索结果', async () => {
    let resolveAll!: (v: any) => void
    let resolveSearch!: (v: any) => void
    const all = new Promise<any>((r) => { resolveAll = r })
    const search = new Promise<any>((r) => { resolveSearch = r })
    mocks.listCompanyOptions
      .mockImplementationOnce(() => all)
      .mockImplementationOnce(() => search)

    const s = useTenantStore()
    s.syncIdentity(true, 0)
    const p1 = s.ensureLoaded()
    const p2 = s.search('某科技')

    resolveSearch([companiesFixture()[1]])
    await p2
    resolveAll(companiesFixture())
    await p1

    expect(s.companies.map((c) => c.id)).toEqual([2])
    expect(s.total).toBe(1)
    expect(s.loading).toBe(false)
  })

  it('并发乱序：旧请求失败不能把新搜索标成失败', async () => {
    let rejectAll!: (e: any) => void
    const all = new Promise<any>((_, rej) => { rejectAll = rej })
    mocks.listCompanyOptions
      .mockImplementationOnce(() => all)
      .mockResolvedValueOnce([companiesFixture()[1]])

    const s = useTenantStore()
    s.syncIdentity(true, 0)
    const p1 = s.ensureLoaded()
    const p2 = s.search('某科技')
    rejectAll(new Error('network'))
    await p1
    await p2

    expect(s.error).toBe(false)
    expect(s.loading).toBe(false)
    expect(s.companies.map((c) => c.id)).toEqual([2])
  })

  // 顶栏企业下拉必须列出全部企业，不受企业列表分页 maxPageSize=100 的限制。
  // 旧实现用 /admin/companies（size=100）当数据源，第 101 家（正式站朗汇）被截掉，
  // 且每条都带员工数/授权/存储等下拉根本用不到的统计——改走轻量全量接口。
  describe('企业下拉：轻量全量数据源', () => {
    it('平台超管加载下拉：走轻量接口，不碰分页重接口', async () => {
      const s = useTenantStore()
      s.syncIdentity(true, 0)
      await s.ensureLoaded()

      expect(mocks.listCompanyOptions).toHaveBeenCalledTimes(1)
      expect(mocks.listCompanies).not.toHaveBeenCalled()
    })

    it('超过 100 家时全部列出（第 101 家不能丢）', async () => {
      // 造 101 家：1..100 占位 + 101 朗汇，正是正式站现状
      const many = Array.from({ length: 101 }, (_, i) => ({
        id: i + 1, name: i === 100 ? '廊坊市朗汇机电设备有限公司' : `演示企业 ${i + 1}`,
        shortName: i === 100 ? '朗汇机电' : '', status: 'enabled',
      }))
      mocks.listCompanyOptions.mockResolvedValueOnce(many)

      const s = useTenantStore()
      s.syncIdentity(true, 0)
      await s.ensureLoaded()

      expect(s.companies).toHaveLength(101)
      expect(s.companies[100].shortName).toBe('朗汇机电')
      expect(s.total).toBe(101)
    })

    it('关键字搜索：走轻量接口并按关键字过滤，不因搜索清空已选企业', async () => {
      const s = useTenantStore()
      s.syncIdentity(true, 0)
      await s.ensureLoaded()
      s.setCurrent(2)

      mocks.listCompanyOptions.mockResolvedValueOnce([{ id: 1, name: '朗汇', shortName: '朗汇', status: 'enabled' }])
      await s.search('朗汇')

      expect(s.keyword).toBe('朗汇')
      expect(mocks.listCompanyOptions).toHaveBeenLastCalledWith('朗汇')
      expect(s.currentId).toBe(2)
    })
  })

  // 顶栏 LOGO 的归属必须与请求作用域同源，否则会挂上别家企业的图。
  describe('loadCompanyLogo 顶栏企业标识', () => {
    it('企业管理员：取本企业 LOGO（不带 companyId，由令牌收窄）', async () => {
      const s = useTenantStore()
      s.syncIdentity(false, 9)
      await s.loadCompanyLogo()

      expect(mocks.getCompanyInfo).toHaveBeenCalledTimes(1)
      expect(s.companyLogo).toBe('/uploads/t/9/logo.png')
    })

    it('平台超管未选企业：不请求、不显示（后端会兜到 1 号企业）', async () => {
      const s = useTenantStore()
      s.syncIdentity(true, 0)
      await s.loadCompanyLogo()

      expect(mocks.getCompanyInfo).not.toHaveBeenCalled()
      expect(s.companyLogo).toBe('')
    })

    it('平台超管选中企业后，按所选企业取 LOGO', async () => {
      const s = useTenantStore()
      s.syncIdentity(true, 0)
      s.setCurrent(2)
      await s.loadCompanyLogo()

      expect(mocks.getCompanyInfo).toHaveBeenCalledTimes(1)
      expect(s.companyLogo).toBe('/uploads/t/9/logo.png')
    })

    it('没配 LOGO / 接口失败：收掉不显示，不弹错', async () => {
      const s = useTenantStore()
      s.syncIdentity(false, 9)
      mocks.getCompanyInfo.mockResolvedValueOnce({ id: 1, logo: '  ' })
      await s.loadCompanyLogo()
      expect(s.companyLogo).toBe('')

      mocks.getCompanyInfo.mockRejectedValueOnce(new Error('network'))
      await expect(s.loadCompanyLogo()).resolves.toBeUndefined()
      expect(s.companyLogo).toBe('')
    })

    it('并发乱序：切企业后旧 LOGO 响应回来，不能盖掉新企业的', async () => {
      let resolveOld!: (v: any) => void
      const slow = new Promise<any>((r) => { resolveOld = r })
      mocks.getCompanyInfo
        .mockImplementationOnce(() => slow)
        .mockResolvedValueOnce({ id: 2, logo: '/uploads/t/2/new.png' })

      const s = useTenantStore()
      s.syncIdentity(true, 0)
      s.setCurrent(1)
      const old = s.loadCompanyLogo()
      s.setCurrent(2)
      await s.loadCompanyLogo()

      resolveOld({ id: 1, logo: '/uploads/t/1/old.png' })
      await old

      expect(s.companyLogo).toBe('/uploads/t/2/new.png')
    })

    it('登出：连 LOGO 一起清，换人不继承上一家的图', async () => {
      const s = useTenantStore()
      s.syncIdentity(false, 9)
      await s.loadCompanyLogo()
      expect(s.companyLogo).toBeTruthy()

      s.clear()
      expect(s.companyLogo).toBe('')
    })
  })
})
