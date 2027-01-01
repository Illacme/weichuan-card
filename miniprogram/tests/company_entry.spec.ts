// 企业门户页（pages/company-card）承接「裸启动入口」的运行时契约（0114 语义收口）。
//
// 0114 起独立版小程序的 entryPagePath 是企业门户页，裸启动（微信不带任何参数）
// 落在这里，由后台「访客先看到谁」决定：指定员工名片页 → 改道并记住结果；
// 企业门户页 → 留在本页（门户底部员工宫格由「门户员工名片墙」开关控制）。
//
// 必须钉死的边界：
//  1. 只有裸启动才看 entry：企业码（scene 带 companyId&from=company）与门户点企业
//     （query.companyId）一律留在本页，否则企业码会被改道成员工名片；
//  2. 平台版（isPinned=false）本页只是门户的下级页，不参与裸启动决策；
//  3. 缓存（entryStaff:<cid>）快路径要早于量状态栏 / 绑主题，且键必须与写侧一致；
//  4. 改道时不能先把门户页画出来再跳（booting 保持 true，启动遮罩不淡出）。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  installPageCapture,
  capturedPage,
  makeInstance,
  installWx,
  installApp,
  installPageStack,
  flush,
} from './helpers/harness'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({ code: 0 })),
}))
const tenant = vi.hoisted(() => ({ pinned: true, cid: 7 }))

vi.mock('../utils/request', () => ({
  request: mocks.request,
  assetUrl: (u: string) =>
    u ? (/^https?:\/\//i.test(u) ? u : `https://cdn.test${u.startsWith('/') ? '' : '/'}${u}`) : '',
  apiBaseUrl: () => 'https://api.test',
}))
vi.mock('../utils/tenant', () => ({
  getCompanyId: () => tenant.cid,
  isPinned: () => tenant.pinned,
  setCompanyId: vi.fn(),
  bindCompanyFromScene: vi.fn(),
  parseCompanyId: () => 0,
}))

let wxStub: any
let storage: Map<string, any>

const teamResp = (extra: any = {}) => ({
  code: 0,
  company: {
    id: 7,
    fullName: '廊坊市朗汇机电设备有限公司',
    shortName: '朗汇机电',
    logo: '/uploads/logo.png',
    tel: '0316-0000000',
    address: '廊坊市',
    introText: '企业简介',
  },
  entry: { mode: 'portal', staffId: 0 },
  showTeamWall: true,
  viewerIsStaff: false,
  data: [{ staffId: 11, name: '高立新', title: '销售经理', avatar: '' }],
  total: 1,
  page: 1,
  size: 60,
  hasMore: false,
  ...extra,
})

function mockApi(team: any) {
  mocks.request.mockImplementation(async (_m: string, path: string) => {
    if (path === '/api/team') return team
    if (path === '/api/achievements') return { code: 0, featured: [] }
    if (path === '/api/services') return { code: 0, data: [] }
    return { code: 0 }
  })
}

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  const installed = installWx()
  wxStub = installed.wx
  storage = installed.storage
  installApp({ myStaffId: 0 })
  installPageStack(['pages/company-card/company-card'])
  mocks.request.mockReset()
  tenant.pinned = true
  tenant.cid = 7
})

async function page(query: any = {}) {
  await import('../pages/company-card/company-card')
  const p = makeInstance(capturedPage())
  p.onLoad(query)
  await flush()
  return p
}

const cacheKey = 'entryStaff:7'

describe('企业门户页 · 裸启动入口（0114）', () => {
  it('裸启动 + 指定员工名片页：改道并记住结果，不先渲染门户页', async () => {
    mockApi(teamResp({ entry: { mode: 'staff', staffId: 11 } }))

    const p = await page()

    expect(wxStub.reLaunch).toHaveBeenCalledWith({
      url: '/pages/index/index?staffId=11&companyId=7',
    })
    // 记住结果：下次裸启动直接改道，不必再等一次往返
    expect(JSON.parse(storage.get(cacheKey)).staffId).toBe(11)
    // 改道前不能把门户页画出来：booting 保持 true，首页内容仍是初值
    expect(p.data.booting).toBe(true)
    expect(p.data.bootFade).toBe(false)
    expect(p.data.company.id).toBe(0)
  })

  it('裸启动 + 企业门户页：停在门户页，并清掉残留的旧缓存', async () => {
    // 旧缓存已过期 → 会走网络；后端此刻说「门户页」→ 必须清掉它
    storage.set(cacheKey, JSON.stringify({ staffId: 99, at: 1 }))
    mockApi(teamResp({ entry: { mode: 'portal', staffId: 0 } }))

    const p = await page()

    expect(wxStub.reLaunch).not.toHaveBeenCalled()
    expect(storage.has(cacheKey)).toBe(false)
    expect(p.data.booting).toBe(false)
    expect(p.data.company.id).toBe(7)
  })

  it('裸启动 + 有效缓存：不做请求直接改道，并带 fromEntryCache 标记', async () => {
    storage.set(cacheKey, JSON.stringify({ staffId: 11, at: Date.now() }))
    mockApi(teamResp({ entry: { mode: 'staff', staffId: 11 } }))

    const p = await page()

    expect(mocks.request).not.toHaveBeenCalled()
    expect(wxStub.reLaunch).toHaveBeenCalledWith({
      url: '/pages/index/index?staffId=11&companyId=7&fromEntryCache=1',
    })
    expect(p.data.loading).toBe(false)
    expect(p.data.booting).toBe(true)
  })

  it('企业码（scene 带 companyId&from=company）：即使配了指定员工也不改道', async () => {
    mockApi(teamResp({ entry: { mode: 'staff', staffId: 11 } }))

    const p = await page({ scene: encodeURIComponent('companyId=7&from=company') })

    expect(wxStub.reLaunch).not.toHaveBeenCalled()
    expect(p.data.company.id).toBe(7)
    expect(p.data.list).toHaveLength(1)
    expect(storage.has(cacheKey)).toBe(false)
  })

  it('门户点企业（query.companyId）：不改道', async () => {
    mockApi(teamResp({ entry: { mode: 'staff', staffId: 11 } }))

    const p = await page({ companyId: '7' })

    expect(wxStub.reLaunch).not.toHaveBeenCalled()
    expect(p.data.company.id).toBe(7)
  })

  it('平台版（isPinned=false）无参数进入：不改道、不写缓存', async () => {
    tenant.pinned = false
    mockApi(teamResp({ entry: { mode: 'staff', staffId: 11 } }))

    const p = await page()

    expect(wxStub.reLaunch).not.toHaveBeenCalled()
    expect(storage.has(cacheKey)).toBe(false)
    expect(p.data.company.id).toBe(7)
  })

  it('门户员工名片墙关闭：收起员工宫格，企业门面照常展示', async () => {
    mockApi(teamResp({ showTeamWall: false, data: [], total: 0 }))

    const p = await page({ companyId: '7' })

    expect(p.data.showTeamWall).toBe(false)
    expect(p.data.list).toEqual([])
    expect(p.data.company.fullName).toContain('朗汇')
    expect(p.data.booting).toBe(false)
  })

  it('goBack 兜底回裸启动落点（不再回已降级的员工内部页）', async () => {
    mockApi(teamResp())
    const p = await page({ companyId: '7' })

    wxStub.navigateBack.mockImplementationOnce((o: any) => o && o.fail && o.fail())
    p.goBack()

    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/company-card/company-card' })
  })
})

// 0116：门户页转发标题模板（随 /api/team.company 下发）
describe('企业门户页 · 转发标题模板（0116）', () => {
  it('未配置模板：保持原默认「企业简称 || 全称 || 企业名片」', async () => {
    mockApi(teamResp())
    const p = await page({ companyId: '7' })

    const share = p.onShareAppMessage()

    expect(share.title).toBe('朗汇机电')
    expect(share.path).toBe('/pages/company-card/company-card?companyId=7&from=company')
  })

  it('配置了默认样式模板：门户页没有员工上下文，自动收敛成企业名', async () => {
    mockApi(teamResp({
      company: { ...teamResp().company, shareTitleTemplate: '{{name}} · {{title}} | {{company}}' },
    }))
    const p = await page({ companyId: '7' })

    expect(p.onShareAppMessage().title).toBe('朗汇机电')
  })

  it('配置了自定义模板：按模板渲染企业名', async () => {
    mockApi(teamResp({
      company: { ...teamResp().company, shareTitleTemplate: '{{company}} · 官方数字名片' },
    }))
    const p = await page({ companyId: '7' })

    expect(p.onShareAppMessage().title).toBe('朗汇机电 · 官方数字名片')
  })
})
