// 小程序端「企业管理 → 企业信息」关键字段快改（2026-12-22 用户「先做企业信息关键字段快改」）。
//
// 后端 PUT /api/admin/company-info 是**全字段覆盖**：
//   - logo 不在手机上露出，但必须原样回传，否则「改个电话」会把 LOGO 清空；
//   - companyNameScale 归样式页管，后端对 nil 才不写，端上绝不能补默认值冲掉客户选好的档位。
// 所以守门重点不是「露出哪些字段」，而是「隐藏字段有没有被完整带回去」。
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
  adminUploadFile: vi.fn(async (_fp: string, _name?: string): Promise<any> => ({ code: 1 })),
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  hasAdminToken: mocks.hasAdminToken,
  adminUploadFile: mocks.adminUploadFile,
}))
vi.mock('../utils/adminEntry', () => ({ LOGIN_PAGE: '/pages/admin/login/login' }))
vi.mock('../utils/request', () => ({
  assetUrl: (s: string) => (!s || /^https?:\/\//i.test(s) ? s : 'https://api.test' + (s.charAt(0) === '/' ? '' : '/') + s),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
let wxStub: any

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  wxStub = installWx().wx
  installApp({ myStaffId: 0 })
  mocks.adminRequest.mockReset()
  mocks.adminRequest.mockResolvedValue({ code: 0 })
  mocks.hasAdminToken.mockReset()
  mocks.hasAdminToken.mockReturnValue(true)
  mocks.adminUploadFile.mockReset()
  mocks.adminUploadFile.mockResolvedValue({ code: 1, msg: '未选择文件' })
})

async function load() {
  await import('../pages/admin/company/company')
  return makeInstance(capturedPage())
}

const FULL = {
  fullName: '朗汇机电', shortName: '朗汇', tel: '021-12345678',
  address: '上海市松江区', logo: 'uploads/t/1/logo.png', companyNameScale: 'small',
}

describe('企业信息关键字段快改', () => {
  it('改电话时隐藏字段原样回传，且不提交归样式页管的展示档位', async () => {
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: FULL })
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.form.logo).toBe(FULL.logo)

    p.onInput({ currentTarget: { dataset: { field: 'tel' } }, detail: { value: '021-99998888' } })
    await p.onSave()

    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')[0]
    expect(put, '没有发出 PUT').toBeTruthy()
    expect(put[1]).toBe('/api/admin/company-info')
    expect(put[2]).toEqual({
      fullName: FULL.fullName,
      shortName: FULL.shortName,
      tel: '021-99998888',
      address: FULL.address,
      logo: FULL.logo,
    })
    expect(put[2]).not.toHaveProperty('companyNameScale')
  })

  it('公司全称为空时只提示，不发 PUT', async () => {
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: { ...FULL, fullName: '' } })
    const p = await load()
    p.onShow()
    await flush()
    await p.onSave()
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '公司全称不能为空' }))
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[0] === 'PUT')).toBe(false)
  })

  it('保存成功后重新拉取最新数据', async () => {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/company-profile') return { code: 0, data: FULL_PROFILE }
      if (m === 'GET' && path === '/api/admin/company-info') {
        return { code: 0, data: { ...FULL, tel: '021-99998888' } }
      }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onInput({ currentTarget: { dataset: { field: 'tel' } }, detail: { value: '021-99998888' } })
    await p.onSave()
    await flush()
    expect(p.data.form.tel).toBe('021-99998888')
  })

  it('WXML 只露出四个关键字段，logo 与展示档位不出现在输入项里', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/company/company.wxml'), 'utf-8')
    for (const f of ['fullName', 'shortName', 'tel', 'address']) {
      expect(wxml, `缺少字段 ${f}`).toContain(`data-field="${f}"`)
    }
    expect(wxml).not.toContain('data-field="logo"')
    expect(wxml).not.toContain('data-field="companyNameScale"')
    expect(wxml).toContain('bindtap="onSave"')
  })

  it('首页工具区有入口，且新页面已注册', () => {
    const home = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    expect(home).toContain('/pages/admin/company/company')
    const app = JSON.parse(readFileSync(resolve(HERE, '../app.json'), 'utf-8'))
    expect(app.pages).toContain('pages/admin/company/company')
  })

  it('页面配置标题是「企业信息」，不能落到默认标题', () => {
    const json = JSON.parse(readFileSync(resolve(HERE, '../pages/admin/company/company.json'), 'utf-8'))
    expect(json.navigationBarTitleText).toBe('企业信息')
    expect(json.enablePullDownRefresh).toBe(true)
  })
})

const FULL_PROFILE = {
  introText: '旧简介',
  introFontScale: 'small',
  videoSource: 'channels',
  videoChannelId: 'sphABC',
  videoChannelPlayMode: 'redirect',
  videoFeedId: 'feed123',
  videoFeedToken: 'token456',
  videoVid: '',
  videoUrl: 'https://cdn.example.com/a.mp4',
  videoFallbackUrl: true,
  videoBackupUrl: 'https://cdn.example.com/b.mp4',
  videoAutoplay: false,
  cover: 'https://cdn.example.com/cover.jpg',
}

describe('企业简介快改', () => {
  it('改简介时 11 个视频/封面字段原样回传，且不提交归样式页管的展示档位', async () => {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/company-info') return { code: 0, data: FULL }
      if (m === 'GET' && path === '/api/admin/company-profile') return { code: 0, data: FULL_PROFILE }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.profile.introText).toBe('旧简介')

    p.onIntroInput({ detail: { value: '新简介：新增了一条业务线' } })
    await p.onIntroSave()

    const put = mocks.adminRequest.mock.calls.filter(
      (c: any[]) => c[0] === 'PUT' && c[1] === '/api/admin/company-profile'
    )[0]
    expect(put, '没有发出简介 PUT').toBeTruthy()
    expect(put[2].introText).toBe('新简介：新增了一条业务线')
    for (const k of Object.keys(FULL_PROFILE)) {
      if (k === 'introText' || k === 'introFontScale') continue
      expect(put[2][k], `隐藏字段 ${k} 被丢了`).toEqual((FULL_PROFILE as any)[k])
    }
    expect(put[2]).not.toHaveProperty('introFontScale')
  })

  it('简介留空也能保存（留空即不显示简介区）', async () => {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/company-profile') return { code: 0, data: FULL_PROFILE }
      return { code: 0, data: FULL }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onIntroInput({ detail: { value: '' } })
    await p.onIntroSave()
    const put = mocks.adminRequest.mock.calls.filter(
      (c: any[]) => c[0] === 'PUT' && c[1] === '/api/admin/company-profile'
    )[0]
    expect(put, '留空也应能保存').toBeTruthy()
    expect(put[2].introText).toBe('')
    expect(wxStub.showToast).not.toHaveBeenCalledWith(expect.objectContaining({ title: '简介不能为空' }))
  })

  it('WXML 露出简介输入与封面图，但不露出任何视频字段', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/company/company.wxml'), 'utf-8')
    expect(wxml).toContain('bindinput="onIntroInput"')
    expect(wxml).toContain('bindtap="onIntroSave"')
    expect(wxml).toContain('bindtap="onChooseCover"')
    for (const k of ['videoSource', 'videoUrl', 'videoAutoplay', 'introFontScale']) {
      expect(wxml, `不该露出 ${k}`).not.toContain(k)
    }
  })

  it('保存简介后重新拉取最新数据', async () => {
    let profileGetCount = 0
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/company-profile') {
        profileGetCount += 1
        return { code: 0, data: profileGetCount > 1 ? { ...FULL_PROFILE, introText: '新简介' } : FULL_PROFILE }
      }
      if (m === 'GET' && path === '/api/admin/company-info') return { code: 0, data: FULL }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onIntroInput({ detail: { value: '新简介' } })
    await p.onIntroSave()
    await flush()
    expect(profileGetCount).toBe(2)
    expect(p.data.profile.introText).toBe('新简介')
  })
})

describe('企业信息标签切换', () => {
  it('默认停在基础信息，切标签只改视图不触发接口', async () => {
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.section).toBe('info')
    mocks.adminRequest.mockClear()
    p.onSectionChange({ currentTarget: { dataset: { section: 'intro' } } })
    expect(p.data.section).toBe('intro')
    expect(mocks.adminRequest).not.toHaveBeenCalled()
  })

  it('两个标签互斥呈现：同一屏只出现一个保存按钮', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/company/company.wxml'), 'utf-8')
    expect(wxml).toContain('bindtap="onSectionChange"')
    // 必须锚定两个 block 分支本身：section === 'info' 在标签样式里也出现，
    // 只按字符串定位会截到标签栏，断言就在错误的样本上做判断。
    const infoAt = wxml.indexOf('<block wx:elif="{{section === \'info\'}}">')
    const introAt = wxml.indexOf('<block wx:else>', infoAt)
    expect(infoAt, '缺少基础信息分支').toBeGreaterThan(-1)
    expect(introAt, '缺少简介分支').toBeGreaterThan(infoAt)
    const infoBlock = wxml.slice(infoAt, introAt)
    const introBlock = wxml.slice(introAt)
    expect(infoBlock).toContain('bindtap="onSave"')
    expect(infoBlock).not.toContain('bindtap="onIntroSave"')
    expect(introBlock).toContain('bindtap="onIntroSave"')
    expect(introBlock).not.toContain('bindtap="onSave"')
    expect((wxml.match(/data-section="/g) || []).length, '标签只能是两个').toBe(2)
  })

  it('内容区不再重复画「企业信息」标题，导航栏中央已有', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/company/company.wxml'), 'utf-8')
    expect(wxml).not.toContain('class="aci-title"')
    expect(wxml, '页面内不该再出现一遍企业信息标题').not.toContain('>企业信息<')
    // 标题去掉后标签栏必须保留，不能连入口一起删了
    expect(wxml).toContain('class="aci-tabs"')
  })
})

describe('企业 LOGO 手机端选择上传', () => {
  it('选图 → 管理员鉴权上传到 /api/admin/upload → 预览回填，保存时把新 logo 随其余字段一起 PUT', async () => {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/company-info') return { code: 0, data: FULL }
      if (m === 'GET' && path === '/api/admin/company-profile') return { code: 0, data: FULL_PROFILE }
      return { code: 0 }
    })
    mocks.adminUploadFile.mockResolvedValue({ code: 0, data: { urls: ['/uploads/t/1/newlogo.png'] } })
    wxStub.chooseMedia = vi.fn((o: any) => o.success({ tempFiles: [{ tempFilePath: '/tmp/picked.png' }] }))
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.logoUrl).toBe('https://api.test/uploads/t/1/logo.png')

    p.onChooseLogo()
    await flush()

    expect(wxStub.chooseMedia).toHaveBeenCalledWith(expect.objectContaining({ count: 1, mediaType: ['image'] }))
    expect(mocks.adminUploadFile).toHaveBeenCalledWith('/tmp/picked.png', 'file')
    expect(p.data.form.logo).toBe('/uploads/t/1/newlogo.png')
    expect(p.data.logoUrl).toBe('https://api.test/uploads/t/1/newlogo.png')

    await p.onSave()
    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT' && c[1] === '/api/admin/company-info')[0]
    expect(put[2].logo).toBe('/uploads/t/1/newlogo.png')
    expect(put[2]).not.toHaveProperty('companyNameScale')
  })

  it('上传失败时不改 form.logo，避免旧 LOGO 被静默清空', async () => {
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: FULL })
    mocks.adminUploadFile.mockResolvedValue({ code: 1, msg: '上传失败' })
    wxStub.chooseMedia = vi.fn((o: any) => o.success({ tempFiles: [{ tempFilePath: '/tmp/bad.png' }] }))
    const p = await load()
    p.onShow()
    await flush()
    p.onChooseLogo()
    await flush()
    expect(p.data.form.logo).toBe(FULL.logo)
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '上传失败' }))
  })

  it('移除 LOGO 后保存会提交空 logo，而不是保留旧值', async () => {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/company-info') return { code: 0, data: FULL }
      return { code: 0, data: FULL_PROFILE }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onClearLogo()
    await p.onSave()
    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT' && c[1] === '/api/admin/company-info')[0]
    expect(put[2].logo).toBe('')
  })

  it('WXML 露出 LOGO 预览、选图与移除入口，且预览图挂了 binderror', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/company/company.wxml'), 'utf-8')
    expect(wxml).toContain('bindtap="onChooseLogo"')
    expect(wxml).toContain('bindtap="onClearLogo"')
    expect(wxml).toContain('data-fail="logoFail"')
    expect(wxml).toContain('binderror="onImgFail"')
    expect(wxml).not.toContain('只改上面四项，LOGO 与展示样式请到电脑后台')
  })
})

describe('公司首页封面图（背景图已迁至独立的「页面样式」页）', () => {
  function mockAll() {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/company-info') return { code: 0, data: FULL }
      if (m === 'GET' && path === '/api/admin/company-profile') return { code: 0, data: FULL_PROFILE }
      return { code: 0 }
    })
  }

  it('加载时把封面图过 assetUrl 预览，不读取 home-layout', async () => {
    mockAll()
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.coverUrl).toBe(FULL_PROFILE.cover)
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[1] === '/api/admin/home-layout')).toBe(false)
  })

  it('换封面图随简介一起保存，11 个视频/封面字段仍原样回传', async () => {
    mockAll()
    mocks.adminUploadFile.mockResolvedValue({ code: 0, data: { urls: ['/uploads/t/1/newcover.png'] } })
    wxStub.chooseMedia = vi.fn((o: any) => o.success({ tempFiles: [{ tempFilePath: '/tmp/cover.png' }] }))
    const p = await load()
    p.onShow()
    await flush()

    p.onChooseCover()
    await flush()
    expect(p.data.profile.cover).toBe('/uploads/t/1/newcover.png')
    expect(p.data.coverUrl).toBe('https://api.test/uploads/t/1/newcover.png')
    await p.onIntroSave()

    const put = mocks.adminRequest.mock.calls.filter(
      (c: any[]) => c[0] === 'PUT' && c[1] === '/api/admin/company-profile'
    )[0]
    expect(put[2].cover).toBe('/uploads/t/1/newcover.png')
    for (const k of Object.keys(FULL_PROFILE)) {
      if (k === 'introText' || k === 'introFontScale' || k === 'cover') continue
      expect(put[2][k], `隐藏字段 ${k} 被丢了`).toEqual((FULL_PROFILE as any)[k])
    }
    expect(put[2]).not.toHaveProperty('introFontScale')
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[0] === 'PUT' && c[1] === '/api/admin/home-layout')).toBe(false)
  })

  it('保存企业信息时不碰 home-layout，背景图归「页面样式」页管', async () => {
    mockAll()
    const p = await load()
    p.onShow()
    await flush()
    await p.onSave()
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[1] === '/api/admin/home-layout')).toBe(false)
  })

  it('WXML 两个 tab 只露出 LOGO 与封面图，不再出现首页背景图与压暗', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/company/company.wxml'), 'utf-8')
    expect(wxml).toContain('bindtap="onChooseCover"')
    expect(wxml).not.toContain('首页背景图')
    expect(wxml).not.toContain('背景压暗')
    expect(wxml).not.toContain('onChooseBg')
    expect(wxml).not.toContain('onBgMaskChange')
    const infoAt = wxml.indexOf('<block wx:elif="{{section === \'info\'}}">')
    const introAt = wxml.indexOf('<block wx:else>', infoAt)
    const infoBlock = wxml.slice(infoAt, introAt)
    const introBlock = wxml.slice(introAt)
    expect(infoBlock).toContain('onChooseLogo')
    expect(infoBlock).not.toContain('onChooseCover')
    expect(introBlock).toContain('onChooseCover')
    expect(introBlock).not.toContain('onChooseBg')
    const images = wxml.match(/<image\b[^>]*>/g) || []
    expect(images.length).toBe(2)
    for (const tag of images) expect(tag, `预览图缺 binderror：${tag}`).toContain('binderror=')
  })
})

// 用户反馈：企业信息页顶部标签栏与内容管理页顶部切换栏风格不统一。
// 统一为内容管理页的「悬浮置顶 + 双层毛玻璃」样式，固定栏与等高占位块成对出现，
// 上滑列表时也能随时切换「基础信息 / 公司简介」。
describe('顶部标签栏与内容管理页统一样式', () => {
  const wxml = readFileSync(resolve(HERE, '../pages/admin/company/company.wxml'), 'utf-8')
  const css = readFileSync(resolve(HERE, '../pages/admin/company/company.wxss'), 'utf-8')
  const contentCss = readFileSync(resolve(HERE, '../pages/admin/content/content.wxss'), 'utf-8')

  function rule(src: string, selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const m = src.match(new RegExp(escaped + '\\s*\\{([^}]*)\\}'))
    return m ? m[1].replace(/\s+/g, ' ').trim() : ''
  }

  it('WXML 采用悬浮栏 + 内层胶囊组 + 等高占位块，不再是静态 head 包裹', () => {
    expect(wxml).toContain('<view class="aci-tabs">')
    expect(wxml).toContain('<view class="aci-tabs-inner">')
    expect(wxml).toContain('<view class="aci-tabs-holder"></view>')
    expect(wxml).not.toContain('class="aci-head"')
    const tabs = wxml.match(/<view class="aci-tabs">([\s\S]*?)<\/view>\s*<view class="aci-tabs-holder"><\/view>/)
    expect(tabs).toBeTruthy()
    for (const s of ['info', 'intro']) expect(tabs![1]).toContain(`data-section="${s}"`)
    expect(wxml.indexOf('class="aci-tabs"')).toBeLessThan(wxml.indexOf('class="aci-tabs-holder"'))
  })

  it('标签栏固定顶部、玻璃态半透明，且五组关键规则逐项对齐内容管理页', () => {
    const tabs = rule(css, '.aci-tabs')
    expect(tabs).toMatch(/position:\s*fixed/)
    expect(tabs).toMatch(/top:\s*0/)
    expect(tabs).toMatch(/z-index:\s*20/)
    expect(tabs).toMatch(/background:\s*rgba\(/)
    expect(tabs).toContain('backdrop-filter')

    const pairs: [string, string][] = [
      ['.ac-tabs', '.aci-tabs'],
      ['.ac-tabs-inner', '.aci-tabs-inner'],
      ['.ac-tabs-holder', '.aci-tabs-holder'],
      ['.ac-tab', '.aci-tab'],
      ['.ac-tab.on', '.aci-tab.on'],
    ]
    for (const [ac, aci] of pairs) {
      expect(rule(css, aci), `${aci} 应与 ${ac} 声明一致`).toBe(rule(contentCss, ac))
    }
  })

  it('不再保留旧实心灰底胶囊样式，去掉无用的 .aci-head 规则', () => {
    expect(css).not.toContain('e9edf3')
    expect(css).not.toMatch(/\.aci-head\s*\{/)
  })
})
