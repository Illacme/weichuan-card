// 0096：员工端有限自助（名片样式页 + 首页覆盖解析）+ 分享封面 + 首页海报入口。
//
// 守四件事：
//  1. 分享封面：后台配了就带 imageUrl（绝对地址），没配就不带这个键；
//  2. 员工覆盖：/api/card 根级 cardStyle 覆盖整体风格（品牌配色仍跟随企业）与
//     名片卡背景；cardBgImage 空串 = 明确无背景，不能按真值判断；
//  3. 名片样式页：企业没开的维度置灰且不提交（越权提交会被后端拒绝），
//     只提交企业开放了的维度；
//  4. 「我的」页入口：两个开关任一打开才出现；首页海报入口在内容流（不占固定底栏）。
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

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
const read = (p: string) => readFileSync(resolve(REPO, p), 'utf-8')

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
  companyId: 0,
  bindScene: vi.fn(),
  configChanged: vi.fn(async (): Promise<boolean> => false),
  goAdminArea: vi.fn(async () => {}),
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
vi.mock('../utils/adminEntry', () => ({ goAdminArea: mocks.goAdminArea }))

let wxStub: any
let storage: Map<string, any>

const card = (extra: any = {}) => ({
  code: 0,
  employee: { staffId: 42, name: '张伟', avatar: '/uploads/a.png', title: '工程师' },
  company: { id: 7, companyId: 7, fullName: '朗汇机电有限公司', shortName: '朗汇机电', logo: '/uploads/logo.png' },
  profile: { cover: '/uploads/cover.png', videoUrl: '/uploads/intro.mp4', introText: '' },
  ...extra,
})
const ach = { code: 0, categories: [], featured: [] }
const services = { code: 0, data: [] }

function mockIndexApis(opt: { card?: any; layout?: any } = {}) {
  mocks.request.mockImplementation(async (_m: string, path: string): Promise<any> => {
    if (path.startsWith('/api/card')) return opt.card ?? card()
    if (path === '/api/achievements') return opt.ach ?? ach
    if (path === '/api/services') return opt.svc ?? services
    if (path === '/api/home-layout') return opt.layout ?? { code: 0, order: ['achievement', 'service'] }
    if (path === '/api/stat/track') return { code: 0 }
    if (path === '/api/employee/me') return { code: 0, data: { staffId: 42 } }
    return {}
  })
}

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  const installed = installWx()
  wxStub = installed.wx
  storage = installed.storage
  installApp({ myStaffId: 0 })
  mocks.request.mockReset()
  mocks.request.mockImplementation(async () => ({}))
  mocks.configChanged.mockClear()
  mocks.configChanged.mockResolvedValue(false)
  mocks.companyId = 0
})

async function indexPage(query: any = { staffId: '42' }) {
  await import('../pages/index/index')
  const p = makeInstance(capturedPage())
  p.onLoad(query)
  await flush()
  return p
}

async function stylePage() {
  await import('../pages/employee/style/style')
  const p = makeInstance(capturedPage())
  p.onLoad()
  await flush()
  return p
}

const OPTIONS = {
  code: 0,
  data: {
    allowStyle: true,
    allowCardBg: true,
    entitled: false,
    company: { styleId: 'warm', brandColorId: 'brand-ocean' },
    override: { styleId: '', cardBgMode: '', cardBgImage: '', cardBgMask: 40 },
    styles: [
      { id: 'default', name: '标准均衡', description: '稳健通用', advanced: false },
      { id: 'ink', name: '水墨', description: '沉稳克制', advanced: false },
      { id: 'warm', name: '暖阳', description: '亲和温暖', advanced: false },
      { id: 'teal', name: '青蓝', description: '清爽商务', advanced: false },
    ],
    cardBgs: [
      { id: 'cbg-noir-gold', name: '黑金流纹', file: '/api/assets/file/cardbgs/cbg-noir-gold.jpg', thumb: '/api/assets/file/thumbs/cardbgs/cbg-noir-gold.jpg' },
      { id: 'cbg-marble-dark', name: '玄石纹理', file: '/api/assets/file/cardbgs/cbg-marble-dark.jpg', thumb: '/api/assets/file/thumbs/cardbgs/cbg-marble-dark.jpg' },
    ],
  },
}

describe('首页：分享封面（0096）', () => {
  it('后台配了 shareCover：绝对地址下发，转发带 imageUrl', async () => {
    mockIndexApis({ layout: { code: 0, order: ['achievement'], shareCover: '/uploads/t/1/share.png' } })
    const p = await indexPage()
    expect(p.data.shareCover).toBe('https://cdn.test/uploads/t/1/share.png')
    const share = p.onShareAppMessage()
    expect(share.imageUrl).toBe('https://cdn.test/uploads/t/1/share.png')
    expect(share.path).toContain('staffId=42')
  })

  it('没配 / 旧后端不下发：不传 imageUrl（沿用微信默认截图）', async () => {
    mockIndexApis({ layout: { code: 0, order: ['achievement'] } })
    const p = await indexPage()
    expect(p.data.shareCover).toBe('')
    const share = p.onShareAppMessage()
    expect('imageUrl' in share).toBe(false)
  })
})

describe('首页：员工样式覆盖（0096）', () => {
  it('cardStyle.styleId 覆盖整体风格，品牌配色仍跟随企业', async () => {
    mockIndexApis({
      card: card({ cardStyle: { styleId: 'ink' } }),
      layout: { code: 0, order: ['achievement'], styleId: 'default', brandColorId: 'brand-ocean' },
    })
    const p = await indexPage()
    expect(p.data.cardBg).toBe('')
    // 主题缓存：风格被员工覆盖成 ink，色系仍是企业的 brand-ocean
    expect(storage.get('wc_theme_id:0')).toBe('wc2:ink|brand-ocean')
  })

  it('没有 cardStyle 时沿用企业配置（零突变）', async () => {
    mockIndexApis({
      card: card(),
      layout: { code: 0, order: ['achievement'], styleId: 'warm', brandColorId: 'brand-forest' },
    })
    await indexPage()
    expect(storage.get('wc_theme_id:0')).toBe('wc2:warm|brand-forest')
  })

  it('cardStyle 背景覆盖企业背景；空串 = 明确无背景（不能按真值判断）', async () => {
    mockIndexApis({
      card: card({ cardStyle: { cardBgImage: '/api/assets/file/cardbgs/cbg-noir-gold.jpg', cardBgMask: 65 } }),
      layout: { code: 0, order: ['achievement'], cardBgImage: '/api/assets/file/cardbgs/cbg-amber-silk.jpg', cardBgMask: 30 },
    })
    const p = await indexPage()
    expect(p.data.cardBg).toBe('https://cdn.test/api/assets/file/cardbgs/cbg-noir-gold.jpg')
    expect(p.data.cardBgMask).toBe(65)

    vi.resetModules()
    installPageCapture()
    mockIndexApis({
      card: card({ cardStyle: { cardBgImage: '', cardBgMask: 40 } }),
      layout: { code: 0, order: ['achievement'], cardBgImage: '/api/assets/file/cardbgs/cbg-amber-silk.jpg', cardBgMask: 30 },
    })
    const p2 = await indexPage()
    expect(p2.data.cardBg, '空串必须清掉企业背景').toBe('')
    expect(p2.data.cardBgMask).toBe(40)
  })
})

describe('名片样式页（employee/style）', () => {
  it('加载可选项：回显企业当前风格与本人覆盖', async () => {
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/employee/style-options') return OPTIONS
      return {}
    })
    const p = await stylePage()
    expect(p.data.loading).toBe(false)
    expect(p.data.allowStyle).toBe(true)
    expect(p.data.allowCardBg).toBe(true)
    expect(p.data.styles).toHaveLength(4)
    expect(p.data.cardBgs).toHaveLength(2)
    expect(p.data.cardBgs[0].ref).toBe('/api/assets/file/cardbgs/cbg-noir-gold.jpg')
    expect(p.data.cardBgs[0].thumb).toContain('https://cdn.test/api/assets/file/thumbs/cardbgs/cbg-noir-gold.jpg')
    expect(p.data.companyStyleName).toBe('暖阳')
    expect(p.data.styleId).toBe('')
    expect(p.data.dirty).toBe(false)
  })

  it('选风格 / 选背景 / 调遮罩：更新本地态并标脏；非法选择忽略', async () => {
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/employee/style-options') return OPTIONS
      return {}
    })
    const p = await stylePage()
    p.pickStyle({ currentTarget: { dataset: { id: 'ink' } } })
    expect(p.data.styleId).toBe('ink')
    expect(p.data.dirty).toBe(true)

    p.pickStyle({ currentTarget: { dataset: { id: 'nope' } } })
    expect(p.data.styleId, '白名单外的风格忽略').toBe('ink')

    p.pickBg({ currentTarget: { dataset: { mode: 'image', ref: '/api/assets/file/cardbgs/cbg-noir-gold.jpg' } } })
    expect(p.data.cardBgMode).toBe('image')
    expect(p.data.cardBgImage).toBe('/api/assets/file/cardbgs/cbg-noir-gold.jpg')

    p.pickBg({ currentTarget: { dataset: { mode: 'image', ref: 'https://evil.example/a.png' } } })
    expect(p.data.cardBgImage, '白名单外的背景忽略').toBe('/api/assets/file/cardbgs/cbg-noir-gold.jpg')

    p.onMaskChange({ detail: { value: 250 } })
    expect(p.data.cardBgMask).toBe(100)
    p.onMaskChange({ detail: { value: 60 } })
    expect(p.data.cardBgMask).toBe(60)

    p.pickBg({ currentTarget: { dataset: { mode: 'none', ref: '' } } })
    expect(p.data.cardBgMode).toBe('none')
    expect(p.data.cardBgImage).toBe('')
  })

  it('保存：两个维度都开放时全量提交（遮罩仅 image 时带）', async () => {
    mocks.request.mockImplementation(async (m: string, path: string, body?: any) => {
      if (path === '/api/employee/style-options') return OPTIONS
      if (m === 'PUT' && path === '/api/employee/style') return { code: 0, msg: '已保存' }
      return {}
    })
    const p = await stylePage()
    p.pickStyle({ currentTarget: { dataset: { id: 'teal' } } })
    p.pickBg({ currentTarget: { dataset: { mode: 'image', ref: '/api/assets/file/cardbgs/cbg-marble-dark.jpg' } } })
    p.onMaskChange({ detail: { value: 70 } })
    await p.onSave()
    const put = mocks.request.mock.calls.find((a: any[]) => a[0] === 'PUT' && a[1] === '/api/employee/style')
    expect(put, '必须发 PUT /api/employee/style').toBeTruthy()
    expect(put![2]).toEqual({
      styleId: 'teal',
      cardBgMode: 'image',
      cardBgImage: '/api/assets/file/cardbgs/cbg-marble-dark.jpg',
      cardBgMask: 70,
    })
    expect(p.data.dirty).toBe(false)
    expect(wxStub.showToast).toHaveBeenCalled()

    // 未改动时再点保存不发请求
    mocks.request.mockClear()
    await p.onSave()
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('企业只开了整体风格：背景维度置灰，保存不提交背景字段', async () => {
    const opt = {
      code: 0,
      data: { ...OPTIONS.data, allowCardBg: false },
    }
    mocks.request.mockImplementation(async (m: string, path: string) => {
      if (path === '/api/employee/style-options') return opt
      if (m === 'PUT') return { code: 0 }
      return {}
    })
    const p = await stylePage()
    p.pickBg({ currentTarget: { dataset: { mode: 'none', ref: '' } } })
    expect(p.data.cardBgMode, '未开放维度点击忽略').toBe('')
    p.pickStyle({ currentTarget: { dataset: { id: 'ink' } } })
    await p.onSave()
    const put = mocks.request.mock.calls.find((a: any[]) => a[0] === 'PUT')
    expect(put![2]).toEqual({ styleId: 'ink' })
  })

  it('企业只开了名片卡背景：风格维度置灰，保存不提交风格字段', async () => {
    const opt = {
      code: 0,
      data: { ...OPTIONS.data, allowStyle: false },
    }
    mocks.request.mockImplementation(async (m: string, path: string) => {
      if (path === '/api/employee/style-options') return opt
      if (m === 'PUT') return { code: 0 }
      return {}
    })
    const p = await stylePage()
    p.pickStyle({ currentTarget: { dataset: { id: 'ink' } } })
    expect(p.data.styleId, '未开放维度点击忽略').toBe('')
    p.pickBg({ currentTarget: { dataset: { mode: 'none', ref: '' } } })
    await p.onSave()
    const put = mocks.request.mock.calls.find((a: any[]) => a[0] === 'PUT')
    expect(put![2]).toEqual({ cardBgMode: 'none' })
  })

  it('两个开关都关：不提供保存', async () => {
    const opt = {
      code: 0,
      data: { ...OPTIONS.data, allowStyle: false, allowCardBg: false },
    }
    mocks.request.mockImplementation(async (m: string, path: string) => {
      if (path === '/api/employee/style-options') return opt
      return {}
    })
    const p = await stylePage()
    await p.onSave()
    expect(mocks.request.mock.calls.filter((a: any[]) => a[0] === 'PUT')).toHaveLength(0)
  })

  it('恢复跟随企业：一键清回空串并标脏，保存时两个维度都提交空串', async () => {
    const opt = {
      code: 0,
      data: {
        ...OPTIONS.data,
        override: {
          styleId: 'ink',
          cardBgMode: 'image',
          cardBgImage: '/api/assets/file/cardbgs/cbg-noir-gold.jpg',
          cardBgMask: 55,
        },
      },
    }
    mocks.request.mockImplementation(async (m: string, path: string) => {
      if (path === '/api/employee/style-options') return opt
      if (m === 'PUT') return { code: 0 }
      return {}
    })
    const p = await stylePage()
    expect(p.data.styleId).toBe('ink')
    expect(p.data.cardBgMode).toBe('image')
    p.resetToCompany()
    expect(p.data.styleId).toBe('')
    expect(p.data.cardBgMode).toBe('')
    expect(p.data.cardBgImage).toBe('')
    expect(p.data.dirty).toBe(true)
    await p.onSave()
    const put = mocks.request.mock.calls.find((a: any[]) => a[0] === 'PUT' && a[1] === '/api/employee/style')
    expect(put![2]).toEqual({ styleId: '', cardBgMode: '' })

    // 已是跟随企业时再点不把页面标脏
    p.setData({ dirty: false })
    p.resetToCompany()
    expect(p.data.dirty).toBe(false)
  })

  it('恢复跟随企业入口只在有自定义时渲染（wxml 守门）', () => {
    const wxml = read('miniprogram/pages/employee/style/style.wxml')
    expect(wxml).toMatch(/class="esty-reset"[^>]*wx:if="\{\{styleId !== '' \|\| cardBgMode !== ''\}\}"[^>]*bindtap="resetToCompany"/)
  })
})

describe('「我的」页名片样式入口（0096）', () => {
  async function mePage() {
    await import('../pages/employee/me/me')
    return makeInstance(capturedPage())
  }

  it('企业开了任一开关：根级字段落到 data，点入口进名片样式页', async () => {
    storage.set('empToken', 'tk-1')
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/employee/me') {
        return {
          code: 0,
          pendingModify: false,
          data: { staffId: 42, name: '张伟', avatar: '', phone: '138' },
          staffStyleEnabled: true,
          staffCardBgEnabled: false,
        }
      }
      return {}
    })
    const p = await mePage()
    p.onShow()
    await flush()
    expect(p.data.staffStyleEnabled).toBe(true)
    expect(p.data.staffCardBgEnabled).toBe(false)
    p.goStyle()
    expect(wxStub.navigateTo).toHaveBeenCalledWith({ url: '/pages/employee/style/style' })
  })

  it('旧后端不下发：两个开关默认 false，入口隐藏', async () => {
    storage.set('empToken', 'tk-1')
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/employee/me') {
        return { code: 0, pendingModify: false, data: { staffId: 42, name: '张伟', avatar: '', phone: '138' } }
      }
      return {}
    })
    const p = await mePage()
    p.onShow()
    await flush()
    expect(p.data.staffStyleEnabled).toBe(false)
    expect(p.data.staffCardBgEnabled).toBe(false)
  })

  it('我的页 wxml 入口受两个开关任一控制；样式页已注册进 app.json', () => {
    const wxml = read('miniprogram/pages/employee/me/me.wxml')
    expect(wxml).toMatch(/bindtap="goStyle"[^>]*wx:if="\{\{staffStyleEnabled \|\| staffCardBgEnabled\}\}"/)
    const appJson = JSON.parse(read('miniprogram/app.json'))
    expect(appJson.pages).toContain('pages/employee/style/style')
  })
})

describe('首页海报入口前置（0096）', () => {
  it('入口在内容流（名片卡之后、底栏之前），不占固定底栏', () => {
    const wxml = read('miniprogram/pages/index/index.wxml')
    const posterAt = wxml.indexOf('class="section mp-poster-entry"')
    expect(posterAt).toBeGreaterThan(wxml.indexOf('<employee-card'))
    expect(posterAt).toBeLessThan(wxml.indexOf('<action-bar'))
    expect(wxml).toMatch(/class="section mp-poster-entry"[^>]*bindtap="goPoster"/)
    // 0108：这张卡片可按企业关闭，用 !== false 门控（旧后端不下发时照常显示）
    expect(wxml).toMatch(/wx:if="\{\{showPosterCard !== false\}\}"[^>]*class="section mp-poster-entry"/)
    // 底栏组件本身没被塞进第三个元素
    const bar = read('miniprogram/components/action-bar/index.wxml')
    expect(bar).not.toContain('goPoster')
  })
})
