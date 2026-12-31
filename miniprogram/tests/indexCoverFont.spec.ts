// 首页封面名称楷体 / 仿宋动态 WOFF 子集：与海报共用同一套子集接口，
// 但加载结果通过内联 font-family 覆盖 WXSS 系统栈，且不抢占海报页激活字族。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installPageCapture, capturedPage, makeInstance, installWx, installApp, flush } from './helpers/harness'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
  companyId: 0,
  bindScene: vi.fn(),
  configChanged: vi.fn(async (): Promise<boolean> => false),
}))
vi.mock('../utils/request', () => ({
  request: mocks.request,
  assetUrl: (u: string) =>
    u ? (/^https?:\/\//i.test(u) ? u : `https://cdn.test${u.startsWith('/') ? '' : '/'}${u}`) : '',
  apiBaseUrl: () => 'https://api.test',
}))
vi.mock('../utils/tenant', () => ({
  getCompanyId: () => mocks.companyId,
  bindCompanyFromScene: (...args: any[]) => mocks.bindScene(...args),
}))
vi.mock('../utils/configVersion', () => ({ configVersionChanged: () => mocks.configChanged() }))

const CARD = {
  code: 0,
  employee: { staffId: 42, name: '张伟', avatar: '/uploads/a.png', title: '工程师' },
  company: { id: 7, companyId: 7, name: '朗汇机电有限公司', mpEntryMode: 'staff', mpEntryStaffId: 42 },
  profile: { cover: '/uploads/cover.png' },
}
const ACH = {
  code: 0,
  categories: [{ id: 1, name: '机电安装', icon: '/uploads/c1.png' }],
  featured: [{ id: 9, name: '厂房配电', cover: '/uploads/p9.jpg' }],
}
const SVC = { code: 0, data: [{ id: 3, title: '设备维保', icon: '/uploads/s3.png' }] }

let wxStub: any
beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  const installed = installWx()
  wxStub = installed.wx
  wxStub.loadFontFace = vi.fn((o: any) => o && o.success && o.success({ status: 'loaded' }))
  installApp({ myStaffId: 0 })
  mocks.request.mockReset()
  mocks.request.mockImplementation(async () => ({}))
  mocks.companyId = 0
})

function mockApis(layoutExtra: any = {}) {
  mocks.request.mockImplementation(async (_m: string, path: string): Promise<any> => {
    if (path.startsWith('/api/card')) return CARD
    if (path === '/api/achievements') return ACH
    if (path === '/api/services') return SVC
    if (path === '/api/home-layout') return { code: 0, order: ['achievement', 'service'], ...layoutExtra }
    if (path === '/api/public/poster-font-subset') {
      return { code: 0, data: { family: 'WcPosterKai', path: '/poster-fonts/abcd1234efgh.woff' } }
    }
    return {}
  })
}

async function loadPage(layoutExtra: any = {}) {
  await import('../pages/index/index')
  const p = makeInstance(capturedPage())
  p.onLoad({ staffId: '42' })
  await flush()
  return p
}

describe('首页封面名称动态字体子集', () => {
  it('collectCoverText 只收真正会显示的分类名 / 精选项目名 / 服务名', async () => {
    const loader = await import('../utils/posterFontLoader')
    expect(loader.collectCoverText(ACH.categories, ACH.featured, SVC.data)).toContain('机电安装')
    expect(loader.collectCoverText(ACH.categories, ACH.featured, SVC.data)).toContain('厂房配电')
    expect(loader.collectCoverText(ACH.categories, ACH.featured, SVC.data)).toContain('设备维保')
    expect(loader.collectCoverText([], [], [])).toBe('')
  })

  it('首页加载子集注册 webview 作用域，但不抢占海报页当前激活字族', async () => {
    const loader = await import('../utils/posterFontLoader')
    const fontMod = await import('../utils/posterFont')
    loader.resetPosterFontLoader()
    mocks.request.mockResolvedValue({ code: 0, data: { family: 'WcPosterKai', path: '/poster-fonts/abcd1234efgh.woff' } })
    const text = '机电安装厂房配电'
    const family = await loader.ensurePosterFont('kai', text, false)
    expect(family).toBe('WcPosterKai_abcd1234')
    expect(wxStub.loadFontFace.mock.calls[0][0]).toEqual({
      family: 'WcPosterKai_abcd1234',
      source: 'url("https://cdn.test/poster-fonts/abcd1234efgh.woff")',
      scopes: ['native', 'webview'],
      global: true,
      success: expect.any(Function),
      fail: expect.any(Function),
    })
    expect(loader.getPosterFontSubsetFamily('kai', text)).toBe('WcPosterKai_abcd1234')
    expect(fontMod.getPosterCustomFont('kai')).toBeNull()
    expect(fontMod.resolvePosterCanvasFont('kai')).not.toContain('WcPosterKai')
    loader.resetPosterFontLoader()
  })

  it('封面名称设为楷体且三个名称开关打开时，按实际名称切子集并下发内联 font-family', async () => {
    const loader = await import('../utils/posterFontLoader')
    loader.resetPosterFontLoader()
    mockApis({
      coverNameFont: 'kai',
      showCategoryName: true,
      showFeaturedName: true,
      showServiceName: true,
    })
    const p = await loadPage()
    expect(p.data.coverNameFont).toBe('kai')
    expect(p.data.coverNameFontStyle).toBe('font-family:WcPosterKai_abcd1234;')
    const subset = mocks.request.mock.calls.find((c) => c[1] === '/api/public/poster-font-subset')
    expect(subset).toBeTruthy()
    expect(subset![2].family).toBe('kai')
    expect(subset![2].text).toContain('机电安装')
    expect(subset![2].text).toContain('厂房配电')
    expect(subset![2].text).toContain('设备维保')
    expect(wxStub.loadFontFace).toHaveBeenCalledTimes(1)
    loader.resetPosterFontLoader()
  })

  it('仿宋档同样生效；默认档不请求子集也不覆盖系统字体栈', async () => {
    const loader = await import('../utils/posterFontLoader')
    loader.resetPosterFontLoader()
    mocks.request.mockImplementation(async (_m: string, path: string): Promise<any> => {
      if (path.startsWith('/api/card')) return CARD
      if (path === '/api/achievements') return ACH
      if (path === '/api/services') return SVC
      if (path === '/api/home-layout') {
        return { code: 0, order: ['achievement', 'service'], coverNameFont: 'fangsong', showCategoryName: true }
      }
      if (path === '/api/public/poster-font-subset') {
        return { code: 0, data: { family: 'WcPosterFangSong', path: '/poster-fonts/f00d12345678.woff' } }
      }
      return {}
    })
    const p = await loadPage()
    expect(p.data.coverNameFontStyle).toBe('font-family:WcPosterFangSong_f00d1234;')
    expect(mocks.request.mock.calls.find((c) => c[1] === '/api/public/poster-font-subset')![2].text).not.toContain('厂房配电')

    loader.resetPosterFontLoader()
    mocks.request.mockReset()
    wxStub.loadFontFace.mockClear()
    mockApis({ coverNameFont: 'default', showCategoryName: true })
    const p2 = await loadPage()
    expect(p2.data.coverNameFontStyle).toBe('')
    expect(mocks.request.mock.calls.some((c) => c[1] === '/api/public/poster-font-subset')).toBe(false)
    expect(wxStub.loadFontFace).not.toHaveBeenCalled()
    loader.resetPosterFontLoader()
  })

  it('首页封面名称设为雅黑时同样加载开源替代子集并覆盖系统栈', async () => {
    const loader = await import('../utils/posterFontLoader')
    loader.resetPosterFontLoader()
    mocks.request.mockImplementation(async (_m: string, path: string): Promise<any> => {
      if (path.startsWith('/api/card')) return CARD
      if (path === '/api/achievements') return ACH
      if (path === '/api/services') return SVC
      if (path === '/api/home-layout') return { code: 0, order: ['achievement', 'service'], coverNameFont: 'yahei', showCategoryName: true }
      if (path === '/api/public/poster-font-subset') {
        return { code: 0, data: { family: 'WcPosterYaHei', path: '/poster-fonts/99aa1122.woff' } }
      }
      return {}
    })
    const p = await loadPage()
    expect(p.data.coverNameFontStyle).toBe('font-family:WcPosterYaHei_99aa1122;')
    const subset = mocks.request.mock.calls.find((c) => c[1] === '/api/public/poster-font-subset')
    expect(subset![2].family).toBe('yahei')
    expect(subset![2].text).toContain('机电安装')
    loader.resetPosterFontLoader()
  })

  it('得意黑 / 圆体 / 毛笔楷 / 行书档首页封面名称同样按实际名称切子集并覆盖系统栈', async () => {
    const loader = await import('../utils/posterFontLoader')
    for (const tc of [
      { key: 'smiley', family: 'WcPosterSmiley', path: '/poster-fonts/smiley1122.woff', alias: 'WcPosterSmiley_smiley11' },
      { key: 'round', family: 'WcPosterRound', path: '/poster-fonts/round3344.woff', alias: 'WcPosterRound_round334' },
      { key: 'mashan', family: 'WcPosterMaShan', path: '/poster-fonts/mashan5566.woff', alias: 'WcPosterMaShan_mashan55' },
      { key: 'zhimang', family: 'WcPosterZhiMang', path: '/poster-fonts/zhimang778.woff', alias: 'WcPosterZhiMang_zhimang7' },
    ]) {
      loader.resetPosterFontLoader()
      mocks.request.mockReset()
      wxStub.loadFontFace.mockClear()
      mocks.request.mockImplementation(async (_m: string, path: string): Promise<any> => {
        if (path.startsWith('/api/card')) return CARD
        if (path === '/api/achievements') return ACH
        if (path === '/api/services') return SVC
        if (path === '/api/home-layout') return { code: 0, order: ['achievement', 'service'], coverNameFont: tc.key, showCategoryName: true }
        if (path === '/api/public/poster-font-subset') return { code: 0, data: { family: tc.family, path: tc.path } }
        return {}
      })
      const p = await loadPage()
      expect(p.data.coverNameFontStyle).toBe('font-family:' + tc.alias + ';')
      const subset = mocks.request.mock.calls.find((c) => c[1] === '/api/public/poster-font-subset')
      expect(subset![2].family).toBe(tc.key)
      expect(subset![2].text).toContain('机电安装')
    }
    loader.resetPosterFontLoader()
  })

  it('三个名称开关都关闭时不请求子集，避免白切一份基线字体', async () => {
    const loader = await import('../utils/posterFontLoader')
    loader.resetPosterFontLoader()
    mockApis({ coverNameFont: 'kai' })
    const p = await loadPage()
    expect(p.data.coverNameFontStyle).toBe('')
    expect(mocks.request.mock.calls.some((c) => c[1] === '/api/public/poster-font-subset')).toBe(false)
    expect(wxStub.loadFontFace).not.toHaveBeenCalled()
    loader.resetPosterFontLoader()
  })

  it('子集接口失败时静默回落 WXSS 系统字体栈，不抛错', async () => {
    const loader = await import('../utils/posterFontLoader')
    loader.resetPosterFontLoader()
    mocks.request.mockImplementation(async (_m: string, path: string): Promise<any> => {
      if (path.startsWith('/api/card')) return CARD
      if (path === '/api/achievements') return ACH
      if (path === '/api/services') return SVC
      if (path === '/api/home-layout') return { code: 0, order: ['achievement', 'service'], coverNameFont: 'kai', showCategoryName: true }
      if (path === '/api/public/poster-font-subset') return { code: 1, msg: '字体子集生成失败' }
      return {}
    })
    const p = await loadPage()
    expect(p.data.coverNameFontStyle).toBe('')
    expect(wxStub.loadFontFace).not.toHaveBeenCalled()
    loader.resetPosterFontLoader()
  })

  it('源码守门：三个名称组件都接收并应用 coverNameFontStyle，WXSS 注明动态子集回退', () => {
    const base = resolve(dirname(fileURLToPath(import.meta.url)), '..')
    const indexTs = readFileSync(resolve(base, 'pages/index/index.ts'), 'utf8')
    expect(indexTs).toContain('ensurePosterFont(font, text, false)')
    const indexWxml = readFileSync(resolve(base, 'pages/index/index.wxml'), 'utf8')
    expect((indexWxml.match(/coverNameFontStyle="\{\{coverNameFontStyle\}\}"/g) || []).length).toBe(3)
    for (const c of ['achievement-grid', 'featured-projects', 'service-grid']) {
      const ts = readFileSync(resolve(base, `components/${c}/index.ts`), 'utf8')
      const wxml = readFileSync(resolve(base, `components/${c}/index.wxml`), 'utf8')
      expect(ts).toContain("coverNameFontStyle: { type: String, value: '' }")
      expect(wxml).toContain('style="{{coverNameFontStyle}}"')
    }
    const wxss = readFileSync(resolve(base, 'app.wxss'), 'utf8')
    expect(wxss).toContain('wx.loadFontFace')
  })
})
