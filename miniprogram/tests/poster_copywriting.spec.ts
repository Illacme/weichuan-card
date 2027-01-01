// 朋友圈文案入口（0109）：海报页底部「朋友圈文案」弹层 + 一键复制。
//
// 守这几件事：
//  1. 占位符按当前员工姓名 / 公司 / 电话 / 职位替换；多条时去重、过滤非字符串；
//  2. 员工端从 /api/employee/poster-prefs 拿到企业文案；没下发时回落通用模板；
//  3. 点「一键复制」把替换好的文案写进剪贴板、关闭弹层并提示去朋友圈；
//  4. 访客只读态（第二百零七轮改）也有入口与文案——但换**第三人称转发话术**，
//     不再是第一人称「我是…」（访客复制发朋友圈帮 TA 推荐，不冒充员工）；
//  5. wxml / wxss 守门：入口在底栏且按「有文案」渲染，两态各自标题，弹层层级高于底栏。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (_method: string, _url: string) => ({})),
  assetUrl: vi.fn((u: string) => (u ? `https://cdn.example.com${u.startsWith('/') ? '' : '/'}${u}` : '')),
  apiBaseUrl: vi.fn(() => 'https://api.test'),
}))
vi.mock('../utils/request', () => mocks)

const MY_STAFF = 42
let captured: any = null

function stubStorage(map: Record<string, string>) {
  ;(globalThis as any).wx.getStorageSync = vi.fn((k: string) => (k in map ? map[k] : ''))
}

function stubCanvasNode() {
  const ctx: any = {
    scale: () => {}, fillRect: () => {}, drawImage: () => {}, fillText: () => {},
    save: () => {}, restore: () => {}, beginPath: () => {}, closePath: () => {},
    arc: () => {}, clip: () => {}, moveTo: () => {}, lineTo: () => {}, fill: () => {}, stroke: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    measureText: (t: string) => ({ width: (t || '').length * 12 }),
  }
  const canvas: any = {
    width: 0,
    height: 0,
    getContext: () => ctx,
    createImage() {
      const img: any = {}
      Object.defineProperty(img, 'src', {
        set() { if (img.onload) img.onload() },
        get() { return 'https://cdn.example.com/fake.png' },
      })
      return img
    },
  }
  ;(globalThis as any).wx.createSelectorQuery = vi.fn(() => ({
    select: () => ({ fields: () => ({ exec: (cb: any) => cb([{ node: canvas, width: 320, height: 460 }]) }) }),
  }))
}

beforeEach(() => {
  captured = null
  vi.resetModules()
  vi.stubGlobal('getApp', () => ({ globalData: { myStaffId: MY_STAFF } }))
  vi.stubGlobal('Page', (opts: any) => { captured = opts })
  vi.stubGlobal('wx', {
    createSelectorQuery: () => ({ select: () => ({ fields: () => ({ exec: (cb: any) => cb([]) }) }) }),
    getSystemInfoSync: () => ({ pixelRatio: 2 }),
    showToast: vi.fn(),
    showModal: vi.fn((o: any) => o && o.success && o.success({ confirm: true })),
    saveImageToPhotosAlbum: vi.fn((o: any) => o.success({})),
    canIUse: vi.fn(() => true),
    showShareImageMenu: vi.fn((o: any) => o.success({})),
    canvasToTempFilePath: vi.fn((o: any) => o.success({ tempFilePath: 'wxfile://tmp.png' })),
    getStorageSync: vi.fn(() => ''),
    setStorageSync: vi.fn(),
    removeStorageSync: vi.fn(),
    chooseMedia: vi.fn(),
    uploadFile: vi.fn(),
    showLoading: vi.fn(),
    hideLoading: vi.fn(),
    setClipboardData: vi.fn((o: any) => o && o.success && o.success({})),
  })
  mocks.request.mockClear()
  mocks.assetUrl.mockClear()
})

async function loadPage() {
  await import('../pages/poster/poster')
  if (!captured) throw new Error('页面未调用 Page() 注册')
  return captured
}

function instance(opts: any) {
  const inst: any = {
    data: JSON.parse(JSON.stringify(opts.data || {})),
    setData(patch: any) { Object.assign(this.data, patch) },
  }
  for (const k of Object.keys(opts)) {
    if (typeof opts[k] === 'function') inst[k] = opts[k].bind(inst)
  }
  return inst
}

const CARD = {
  employee: { name: '张伟', title: '销售经理', phone: '13800000000', avatar: '/uploads/a.png' },
  company: { fullName: '微传科技有限公司', shortName: '微传科技' },
}

function mockApis(prefs: any, card: any = CARD) {
  mocks.request.mockImplementation(async (method: string, url: string) => {
    if (url.includes('/api/wechat/wxacode')) return { code: 0, data: { url: '/uploads/wxacode/42.jpg' } }
    if (url.includes('/api/card')) return card
    if (url.includes('/api/assets/posters')) return { code: 0, data: { items: [] } }
    if (url.includes('/api/employee/poster-prefs')) {
      if (method === 'PUT') return { code: 0, data: { staffId: MY_STAFF } }
      return prefs
    }
    if (url.includes('/api/poster-prefs')) {
      return { code: 0, data: { exists: false, staffId: MY_STAFF } }
    }
    return {}
  })
}

const LAYOUT = {
  template: 'classic', textColor: 'auto', showAvatar: true, showName: true, showTitle: true,
  showCompany: true, showAddress: true, showPhone: true, showLandline: false, showEmail: false,
  showQr: true, posterFont: 'default', avatarSize: 72, qrSize: 0, customText: '',
  offsetX: 0, offsetY: 0, qrOffsetX: 0, qrOffsetY: 0, dailyDateStyle: 'quiet',
}

async function boot(prefs: any, opts: { card?: any; token?: boolean } = {}) {
  const pageOpts = await loadPage()
  stubStorage(opts.token === false ? {} : { empToken: 'tk-1' })
  mockApis(prefs, opts.card)
  stubCanvasNode()
  const page = instance(pageOpts)
  await page.onLoad({ staffId: String(MY_STAFF) })
  await new Promise((r) => setTimeout(r, 0))
  return page
}

describe('poster 页 · 朋友圈文案（0109）纯函数', () => {
  it('占位符替换：姓名 / 公司全称 / 手机 / 职位；容忍花括号内空白', async () => {
    const mod: any = await import('../pages/poster/poster')
    expect(mod.fillPosterCopywriting('我是{{company}}的{{name}}，{{ title }}，电话：{{phone}}', CARD))
      .toBe('我是微传科技有限公司的张伟，销售经理，电话：13800000000')
    expect(mod.fillPosterCopywriting('{{company}}｜{{name}}', { employee: { name: '李四' }, company: {} }))
      .toBe('｜李四')
  })

  it('文案列表：逐条替换、过滤空值与重复、保持企业顺序', async () => {
    const mod: any = await import('../pages/poster/poster')
    const list = mod.buildCopywritingList(
      ['我是{{company}}的{{name}}', '我是微传科技有限公司的张伟', '', '第二条 {{phone}}', 123],
      CARD
    )
    expect(list).toEqual(['我是微传科技有限公司的张伟', '第二条 13800000000'])
    expect(mod.buildCopywritingList(null, CARD)).toEqual([])
  })
})

describe('poster 页 · 朋友圈文案入口与一键复制', () => {
  it('员工端：读取企业文案并填好当前员工信息；一键复制写剪贴板并关闭弹层', async () => {
    const page = await boot({
      code: 0,
      data: {
        exists: false, followCompany: true, companyTemplate: true,
        layout: LAYOUT, companyLayout: LAYOUT, bgId: '', backgrounds: [],
        copywriting: ['我是{{company}}的{{name}}，电话 {{phone}}', '{{company}} 招聘，联系 {{name}}'],
      },
    })
    expect(page.data.canEdit).toBe(true)
    expect(page.data.copywritingList).toEqual([
      '我是微传科技有限公司的张伟，电话 13800000000',
      '微传科技有限公司 招聘，联系 张伟',
    ])
    expect(page.data.copywritingOpen).toBe(false)

    page.openCopywriting()
    expect(page.data.copywritingOpen).toBe(true)

    await page.copyPosterCopywriting({ currentTarget: { dataset: { index: 1 } } })
    const wx: any = globalThis.wx
    expect(wx.setClipboardData).toHaveBeenCalledTimes(1)
    expect(wx.setClipboardData.mock.calls[0][0].data).toBe('微传科技有限公司 招聘，联系 张伟')
    expect(page.data.copywritingOpen).toBe(false)
    expect(wx.showToast).toHaveBeenCalledWith({ title: '已复制，去朋友圈粘贴发布', icon: 'none' })

    // × 与遮罩关闭共用出口
    page.openCopywriting()
    expect(page.data.copywritingOpen).toBe(true)
    page.closeCopywriting()
    expect(page.data.copywritingOpen).toBe(false)
  })

  it('复制接口失败：提示重试且不关闭弹层', async () => {
    const page = await boot({
      code: 0,
      data: {
        exists: false, followCompany: true, companyTemplate: true,
        layout: LAYOUT, companyLayout: LAYOUT, bgId: '', backgrounds: [],
        copywriting: ['文案 {{name}}'],
      },
    })
    const wx: any = globalThis.wx
    wx.setClipboardData = vi.fn((o: any) => o && o.fail && o.fail({}))
    page.openCopywriting()
    await page.copyPosterCopywriting({ currentTarget: { dataset: { index: 0 } } })
    expect(wx.setClipboardData).toHaveBeenCalledTimes(1)
    expect(wx.showToast).toHaveBeenCalledWith({ title: '复制失败，请稍后重试', icon: 'none' })
    expect(page.data.copywritingOpen).toBe(true)
  })

  it('企业没配文案 / 老后端不下发 copywriting：回落通用模板，入口仍可用', async () => {
    const page = await boot({
      code: 0,
      data: {
        exists: false, followCompany: true, companyTemplate: false,
        layout: LAYOUT, companyLayout: LAYOUT, bgId: '', backgrounds: [],
      },
    })
    expect(page.data.copywritingList.length).toBe(3)
    expect(page.data.copywritingList[0]).toBe('我是微传科技有限公司的张伟，有需要随时联系我：13800000000')
    expect(page.data.copywritingList[1]).toContain('微传科技有限公司')
  })

  it('访客只读态（未登录 / 打开别人的海报）：有入口与文案，但换成第三人称转发话术', async () => {
    const page = await boot({
      code: 0,
      data: { exists: false, staffId: 99, layout: LAYOUT, companyLayout: LAYOUT, bgId: '', backgrounds: [] },
    }, { token: false })
    expect(page.data.canEdit).toBe(false)
    expect(page.data.copywritingList.length).toBeGreaterThan(0)
    // 第三人称推荐话术：绝不出现第一人称「我是…」（那是员工自己的朋友圈话术）
    for (const t of page.data.copywritingList) {
      expect(t.startsWith('我是')).toBe(false)
      expect(t.length).toBeGreaterThan(0)
    }
    page.openCopywriting()
    expect(page.data.copywritingOpen).toBe(true)
    page.closeCopywriting()
    expect(page.data.copywritingOpen).toBe(false)
  })
})

describe('poster 朋友圈文案 · wxml / wxss 守门', () => {
  const dir = dirname(fileURLToPath(import.meta.url))
  const wxml = readFileSync(resolve(dir, '../pages/poster/poster.wxml'), 'utf8').replace(/<!--[\s\S]*?-->/g, '')
  const css = readFileSync(resolve(dir, '../app.wxss'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

  it('底栏有文案入口：按「有文案」渲染，本人「朋友圈文案」/ 访客「转发文案」两态标题', () => {
    const actions = wxml.slice(wxml.indexOf('<view class="actions"'))
    expect(actions).toContain('bindtap="openCopywriting"')
    expect(actions).toContain('wx:if="{{copywritingList.length}}"')
    expect(actions).toContain("{{canEdit ? '朋友圈文案' : '转发文案'}}")
    expect(wxml).toContain('class="copy-modal-mask" wx:if="{{copywritingOpen}}" catchtap="closeCopywriting"')
    expect(wxml).toContain('catchtap="copyPosterCopywriting"')
    expect(wxml).toContain('wx:for="{{copywritingList}}"')
    // 弹层标题/说明也按态区分
    expect(wxml).toContain("{{canEdit ? '选一条一键复制，打开朋友圈粘贴发布即可' : '选一条一键复制，发朋友圈帮 TA 推荐即可'}}")
  })

  it('弹层层级高于底栏（z-index 20）且按钮样式与主色一致', () => {
    expect(css).toMatch(/\.copy-modal-mask \{[^}]*z-index:\s*20/)
    expect(css).toMatch(/\.copy-btn \{[^}]*var\(--wc-primary\)/)
    expect(css).toMatch(/\.copy-card-btn \{[^}]*background:\s*var\(--wc-primary\)/)
  })
})
