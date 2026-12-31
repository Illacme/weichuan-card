// 企业海报模板（0097）：员工端海报页「跟随企业模板 / 自定义 / 恢复跟随企业」。
//
// 守这几件事：
//  1. 没有设置行的员工（exists=false）也按服务端下发的 followCompany=true 用企业模板，
//     不能被本机缓存盖掉；
//  2. 自定义员工（followCompany=false）照旧用自己整份版式；
//  3. 改版式 / 配色 / 元素 / 尺寸 → 退出跟随；只改个人项（标语 / 位移 / 日期样式）保持跟随；
//  4. 恢复跟随企业：换回企业模板，个人标语 / 位移 / 日期样式原样保留，并回传 followCompany=true；
//  5. 保存载荷带 followCompany；
//  6. wxml 状态条只在 canEdit && companyTemplate 时出现，恢复入口只在自定义时出现。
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

const POSTER_LIST = {
  code: 0,
  data: {
    items: [
      { id: 'poster-brand', name: '匠心品质', file: '/api/assets/file/posters/poster-brand.jpg', thumb: '/api/assets/file/thumbs/posters/poster-brand.jpg' },
    ],
  },
}

function mockApis(prefs: any, publicPrefs: any = null) {
  mocks.request.mockImplementation(async (method: string, url: string) => {
    if (url.includes('/api/wechat/wxacode')) return { code: 0, data: { url: '/uploads/wxacode/42.jpg' } }
    if (url.includes('/api/card')) return { employee: { name: '张伟', avatar: '/uploads/a.png' } }
    if (url.includes('/api/assets/posters')) return POSTER_LIST
    if (url.includes('/api/employee/poster-prefs')) {
      if (method === 'PUT') return { code: 0, data: { staffId: MY_STAFF } }
      return prefs
    }
    if (url.includes('/api/poster-prefs')) {
      return publicPrefs || { code: 0, data: { exists: false, staffId: MY_STAFF } }
    }
    return {}
  })
}

const COMPANY_LAYOUT = {
  template: 'center', textColor: 'light', showAvatar: true, showName: true, showTitle: true,
  showCompany: true, showAddress: true, showPhone: false, showLandline: false, showEmail: false,
  showQr: true, posterFont: 'serif', avatarSize: 88, qrSize: 104, customText: '', offsetX: 0, offsetY: 0,
  qrOffsetX: 0, qrOffsetY: 0, dailyDateStyle: 'quiet',
}

async function bootEmployee(prefs: any) {
  const opts = await loadPage()
  stubStorage({ empToken: 'tk-1' })
  mockApis(prefs)
  stubCanvasNode()
  const page = instance(opts)
  await page.onLoad({ staffId: String(MY_STAFF) })
  await new Promise((r) => setTimeout(r, 0))
  return page
}

describe('poster 页 · 企业海报模板（0097）', () => {
  it('没有设置行的员工：followCompany=true 时用企业模板，而不是本机缓存', async () => {
    const opts = await loadPage()
    // 本机缓存里是旧的自定义版式：企业模板优先
    stubStorage({ empToken: 'tk-1', 'posterLayout:42': '{"template":"minimal"}' })
    mockApis({
      code: 0,
      data: {
        exists: false, followCompany: true, companyTemplate: true,
        layout: COMPANY_LAYOUT, companyLayout: COMPANY_LAYOUT,
        bgId: '', backgrounds: [],
      },
    })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: String(MY_STAFF) })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.canEdit).toBe(true)
    expect(page.data.followCompany).toBe(true)
    expect(page.data.companyTemplate).toBe(true)
    expect(page.data.layout.template).toBe('center')
    expect(page.data.layout.showPhone).toBe(false)
    expect(page.data.layout.avatarSize).toBe(88)
  })

  it('自定义员工：followCompany=false 时用自己整份版式', async () => {
    const page = await bootEmployee({
      code: 0,
      data: {
        exists: true, followCompany: false, companyTemplate: true,
        layout: { template: 'stack', showPhone: true, customText: '我的标语' },
        companyLayout: COMPANY_LAYOUT,
        bgId: '', backgrounds: [],
      },
    })
    expect(page.data.followCompany).toBe(false)
    expect(page.data.layout.template).toBe('stack')
    expect(page.data.layout.showPhone).toBe(true)
    expect(page.data.layout.customText).toBe('我的标语')
  })

  it('改版式 / 元素 / 尺寸 → 退出跟随；只改标语 / 位移 / 日期样式保持跟随', async () => {
    const page = await bootEmployee({
      code: 0,
      data: {
        exists: true, followCompany: true, companyTemplate: true,
        layout: COMPANY_LAYOUT, companyLayout: COMPANY_LAYOUT,
        bgId: '', backgrounds: [],
      },
    })
    expect(page.data.followCompany).toBe(true)

    // 个人项：保持跟随
    page.applyLayout({ customText: '我的标语' })
    expect(page.data.followCompany).toBe(true)
    page.applyLayout({ offsetX: 12, offsetY: -6 })
    expect(page.data.followCompany).toBe(true)
    page.applyLayout({ dailyDateStyle: 'bold' })
    expect(page.data.followCompany).toBe(true)
    page.applyLayout({ customTextSize: 16, customTextWeight: 'bold' })
    expect(page.data.followCompany).toBe(true)

    // 企业维度：任一改动都转自定义
    page.applyLayout({ showPhone: true })
    expect(page.data.followCompany).toBe(false)

    // 再改版式也仍是自定义
    page.applyLayout({ template: 'card' })
    expect(page.data.followCompany).toBe(false)
    expect(page.data.layout.template).toBe('card')
  })

  it('恢复跟随企业：换回企业模板，个人标语 / 位移 / 日期样式保留，保存回传 followCompany=true', async () => {
    const page = await bootEmployee({
      code: 0,
      data: {
        exists: true, followCompany: false, companyTemplate: true,
        layout: {
          template: 'stack', showPhone: true, customText: '我的标语', offsetX: 12,
          customTextSize: 16, customTextWeight: 'bold',
          customTextOffsetX: 26, customTextOffsetY: -18, dailyDateStyle: 'bold',
        },
        companyLayout: COMPANY_LAYOUT,
        bgId: '', backgrounds: [],
      },
    })
    expect(page.data.followCompany).toBe(false)

    page.restoreCompany()
    expect(page.data.restoreConfirmVisible).toBe(true)
    // 未确认前不能覆盖员工自定义版式
    expect(page.data.followCompany).toBe(false)
    expect(page.data.layout.template).toBe('stack')
    page.confirmRestoreCompany()
    expect(page.data.restoreConfirmVisible).toBe(false)
    expect(page.data.followCompany).toBe(true)
    expect(page.data.layout.template).toBe('center')
    expect(page.data.layout.showPhone).toBe(false)
    expect(page.data.layout.avatarSize).toBe(88)
    expect(page.data.layout.customText).toBe('我的标语')
    expect(page.data.layout.customTextSize).toBe(16)
    expect(page.data.layout.customTextWeight).toBe('bold')
    expect(page.data.layout.offsetX).toBe(12)
    expect(page.data.layout.customTextOffsetX).toBe(26)
    expect(page.data.layout.customTextOffsetY).toBe(-18)
    expect(page.data.layout.dailyDateStyle).toBe('bold')

    await page.savePrefsNow()
    const put = mocks.request.mock.calls.find((c: any) => c[0] === 'PUT' && String(c[1]).includes('/api/employee/poster-prefs'))
    expect(put).toBeDefined()
    expect(put![2].followCompany).toBe(true)
    expect(put![2].layout.template).toBe('center')
    expect(put![2].layout.customText).toBe('我的标语')
    expect(put![2].layout.customTextSize).toBe(16)
    expect(put![2].layout.customTextWeight).toBe('bold')
    expect(put![2].layout.customTextOffsetX).toBe(26)
    expect(put![2].layout.customTextOffsetY).toBe(-18)
  })

  it('恢复确认弹窗可关闭（× / 遮罩 / 取消）：关闭后不覆盖员工自定义版式', async () => {
    const page = await bootEmployee({
      code: 0,
      data: {
        exists: true, followCompany: false, companyTemplate: true,
        layout: { template: 'stack', customText: '我的标语' },
        companyLayout: COMPANY_LAYOUT,
        bgId: '', backgrounds: [],
      },
    })
    const before = JSON.stringify(page.data.layout)
    page.restoreCompany()
    expect(page.data.restoreConfirmVisible).toBe(true)
    page.closeRestoreConfirm()
    expect(page.data.restoreConfirmVisible).toBe(false)
    expect(page.data.followCompany).toBe(false)
    expect(JSON.stringify(page.data.layout)).toBe(before)
  })

  it('自定义状态保存：PUT 载荷带 followCompany=false', async () => {
    const page = await bootEmployee({
      code: 0,
      data: {
        exists: true, followCompany: false, companyTemplate: true,
        layout: { template: 'stack' }, companyLayout: COMPANY_LAYOUT,
        bgId: '', backgrounds: [],
      },
    })
    await page.savePrefsNow()
    const put = mocks.request.mock.calls.find((c: any) => c[0] === 'PUT' && String(c[1]).includes('/api/employee/poster-prefs'))
    expect(put).toBeDefined()
    expect(put![2].followCompany).toBe(false)
  })

  it('没有企业模板时：不显示恢复入口，followCompany 保持后端下发的值', async () => {
    const page = await bootEmployee({
      code: 0,
      data: {
        exists: true, followCompany: false, companyTemplate: false,
        layout: { template: 'minimal' }, companyLayout: COMPANY_LAYOUT,
        bgId: '', backgrounds: [],
      },
    })
    expect(page.data.companyTemplate).toBe(false)
    expect(page.data.followCompany).toBe(false)
    // 企业没配模板时 restoreCompany 直接忽略（按钮也不渲染，双保险）
    page.restoreCompany()
    expect(page.data.restoreConfirmVisible).toBe(false)
    expect(page.data.layout.template).toBe('minimal')
  })

  it('wxml / wxss 守门：企业模板状态在标题行最右侧，日期三档在日期行右侧，恢复入口只在自定义时出现', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../pages/poster/poster.wxml'),
      'utf8'
    ).replace(/<!--[\s\S]*?-->/g, '')
    // 独立状态条必须删掉，才能省出抽屉高度
    expect(wxml).not.toContain('class="tpl-bar"')
    const bar = wxml.slice(wxml.indexOf('<view class="daily-bar"'), wxml.indexOf('<view class="qr-warn"'))
    const head = bar.slice(bar.indexOf('class="daily-head"'), bar.indexOf('class="daily-foot"'))
    const foot = bar.slice(bar.indexOf('class="daily-foot"'))
    expect(head).toMatch(/class="daily-tpl"[^>]*wx:if="\{\{companyTemplate\}\}"[^>]*catchtap="stopDailyPresetTap"/)
    expect(head).toMatch(/class="daily-tpl-tag"[^>]*wx:if="\{\{followCompany\}\}"/)
    expect(head).toContain('<block wx:else>')
    expect(head).toContain('class="daily-tpl-state"')
    expect(head).toMatch(/class="daily-tpl-btn"[^>]*catchtap="restoreCompany"/)
    expect(head).toMatch(/class="daily-tpl-hit"[^>]*catchtap="restoreCompany"/)
    expect(head).toContain('企业模板')
    expect(head).toContain('已自定义')
    expect(head).toContain('恢复跟随')
    expect(head).not.toContain('daily-presets')
    // 日期形态三档在第二行、紧随日期文案右侧，与标题行的模板状态分开
    expect(foot).toContain('class="daily-bar-sub"')
    expect(foot).toContain('class="daily-presets"')
    expect(foot.indexOf('class="daily-bar-sub"')).toBeLessThan(foot.indexOf('class="daily-presets"'))
    expect(foot).not.toContain('daily-tpl')
    const wxss = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../app.wxss'), 'utf8')
    expect(wxss).not.toContain('.tpl-bar {')
    expect(wxss).toContain('.daily-tpl {')
    expect(wxss).toContain('.daily-tpl-state {')
    expect(wxss).toContain('.daily-tpl-btn {')
    expect(wxss.slice(wxss.indexOf('.daily-bar {'), wxss.indexOf('.daily-head, .daily-foot'))).toContain('flex-direction: column')
    // 绝对定位透明命中层：视觉轻胶囊不变高、不撑行，命中区隐形放大
    const tplBox = wxss.slice(wxss.indexOf('.daily-tpl {'), wxss.indexOf('.daily-tpl-state {'))
    const hitBox = wxss.slice(wxss.indexOf('.daily-tpl-hit {'), wxss.indexOf('.daily-tpl-tag,'))
    expect(tplBox).toContain('margin-left: auto')
    expect(hitBox).toContain('position: absolute')
    expect(hitBox).toContain('top: -16rpx')
    expect(hitBox).toContain('bottom: -16rpx')
    expect(hitBox).toContain('left: -10rpx')
    expect(hitBox).toContain('right: -10rpx')
    expect(wxss).toContain('white-space: nowrap')
  })

  it('wxml / wxss 守门：恢复确认弹窗 × / 遮罩 / 取消三种关闭，层级压在抽屉与底栏之上', () => {
    const dir = dirname(fileURLToPath(import.meta.url))
    const wxml = readFileSync(resolve(dir, '../pages/poster/poster.wxml'), 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    const mask = wxml.slice(wxml.indexOf('<view class="restore-modal-mask"'))
    expect(mask).toMatch(/<view class="restore-modal-mask"[^>]*wx:if="\{\{restoreConfirmVisible\}\}"[^>]*catchtap="closeRestoreConfirm"[^>]*catchtouchmove="stopModalMove"/)
    expect(mask).toMatch(/class="restore-modal"[^>]*catchtap="stopModalTap"/)
    expect(mask).toMatch(/class="restore-modal-x"[^>]*bindtap="closeRestoreConfirm"/)
    expect(mask).toMatch(/class="restore-modal-cancel"[^>]*catchtap="closeRestoreConfirm"/)
    expect(mask).toMatch(/class="restore-modal-ok"[^>]*catchtap="confirmRestoreCompany"/)
    const ts = readFileSync(resolve(dir, '../pages/poster/poster.ts'), 'utf8')
    const restoreFn = ts.slice(ts.indexOf('  restoreCompany() {'), ts.indexOf('  // 确认后的实际恢复'))
    expect(restoreFn).not.toContain('wx.showModal')
    const wxss = readFileSync(resolve(dir, '../app.wxss'), 'utf8')
    expect(wxss).toMatch(/\.restore-modal-mask \{[^}]*z-index:\s*20/)
    expect(wxss).toContain('.restore-modal-x {')
    expect(wxss).toContain('.restore-modal-ok {')
  })
})

describe('poster 页 · 企业默认字体与标语，员工可覆盖', () => {
  it('跟随企业时布局与几何都带企业默认；员工选字体不退出跟随，恢复跟随后回到企业档且保留个人标语', async () => {
    const company = { ...COMPANY_LAYOUT, customText: '企业默认标语' }
    const page = await bootEmployee({
      code: 0,
      data: {
        exists: true, followCompany: true, companyTemplate: true,
        layout: { ...company, customText: '企业默认标语' },
        companyLayout: company,
        bgId: '', backgrounds: [],
      },
    })
    expect(page.data.layout.posterFont).toBe('serif')
    expect(page.data.companySlogan).toBe('企业默认标语')
    expect(page.computeGeometry(320, 460, true).font).toBe('serif')

    // 员工单独选字体：不退出跟随企业，几何字体跟着改
    page.pickPosterFont({ currentTarget: { dataset: { font: 'kai' } } })
    expect(page.data.posterFontOverride).toBe(true)
    expect(page.data.followCompany).toBe(true)
    expect(page.computeGeometry(320, 460, true).font).toBe('kai')

    // 恢复跟随企业：字体回到企业档，个人标语不丢
    page.pickPosterFont({ currentTarget: { dataset: { font: 'serif' } } })
    page.setData({ layout: { ...page.data.layout, customText: '我的标语' } })
    page.applyCompanyTemplate()
    expect(page.data.layout.posterFont).toBe('serif')
    expect(page.data.posterFontOverride).toBe(false)
    expect(page.data.layout.template).toBe('center')
    expect(page.data.layout.customText).toBe('我的标语')
  })
})
