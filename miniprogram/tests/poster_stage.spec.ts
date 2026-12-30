// 海报页「固定舞台 + 可滑出配置抽屉」守门。
//
// 两档必须真的有区别且有意义：
//   - 收起档只留把手 + 工具条，把舞台让给 1:1 高清预览；
//   - 展开档按当前工具内容高度滑出，配置项完整露出、底部不留大片空白。
// 重点防四类静默回归：
//  1) 只改 CSS 缩小画布、却不同步换算二维码热区 / 拖动增量 → 拖哪儿都不准；
//  2) 抽屉展开后舞台仍按旧高度 → 画布被抽屉盖住；
//  3) 抽屉/底栏高度与页面实际不一致 → 选项被压在操作栏下点不到；
//  4) 员工没填座机/邮箱时开关看着「无效」却没有状态说明。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async () => ({})),
  assetUrl: vi.fn((u: string) => u || ''),
  apiBaseUrl: vi.fn(() => 'https://api.test'),
}))
vi.mock('../utils/request', () => mocks)

let captured: any = null
let winInfo: any = {}

beforeEach(() => {
  captured = null
  winInfo = { windowWidth: 390, windowHeight: 844, pixelRatio: 3, screenHeight: 844, safeArea: { bottom: 810 } }
  vi.resetModules()
  vi.stubGlobal('getApp', () => ({ globalData: { myStaffId: 42 } }))
  vi.stubGlobal('Page', (opts: any) => { captured = opts })
  vi.stubGlobal('wx', {
    getWindowInfo: () => winInfo,
    getSystemInfoSync: () => winInfo,
    getStorageSync: vi.fn(() => ''),
    setStorageSync: vi.fn(),
    createSelectorQuery: () => ({ select: () => ({ fields: () => ({ exec: (cb: any) => cb([]) }) }) }),
    showToast: vi.fn(),
  })
})

async function load() {
  const mod = await import('../pages/poster/poster')
  if (!captured) throw new Error('页面未调用 Page() 注册')
  return { ...captured, ...mod }
}

function inst(opts: any) {
  const page: any = {
    data: JSON.parse(JSON.stringify(opts.data || {})),
    setData(patch: any) { Object.assign(this.data, patch) },
  }
  for (const k of Object.keys(opts)) {
    if (typeof opts[k] === 'function') page[k] = opts[k].bind(page)
  }
  return page
}

describe('stageMetrics · 舞台与抽屉尺寸', () => {
  it('大屏收起档：画布 1:1 完整可见，抽屉只留把手 + 工具条，三段严丝合缝', async () => {
    const { stageMetrics } = await load()
    const m = stageMetrics(winInfo, false)
    expect(m.scale).toBe(1)
    expect(m.stageW).toBe(320)
    expect(m.stageH).toBe(460)
    expect(m.actionsH).toBe(94) // 60 + (844 - 810)
    expect(m.actionsPadBottom).toBe(42) // 8 + 34
    expect(m.drawerH).toBe(84) // 把手 32 + 工具条 44 + 底部 8
    expect(m.scrollH).toBe(0)
    expect(m.stageAreaH + m.drawerH + m.actionsH).toBe(winInfo.windowHeight)
    expect(m.stagePadTop).toBe(Math.round((m.stageAreaH - m.stageH - 4) / 2))
    expect(m.stagePadTop + m.stageH + 4).toBeLessThanOrEqual(m.stageAreaH)
  })

  it('真机尺寸（1152×2376，DPR3）：收起档比旧版明显放大且画布上下留白对称', async () => {
    const { stageMetrics } = await load()
    const info = { windowWidth: 384, windowHeight: 705, screenHeight: 792, safeArea: { bottom: 776 } }
    const collapsed = stageMetrics(info, false)
    const expanded = stageMetrics(info, true, true, 'bg')
    expect(collapsed.scale).toBe(1)
    expect(collapsed.stageW).toBe(320)
    expect(collapsed.stageH).toBe(460)
    expect(collapsed.stagePadTop).toBeGreaterThan(0)
    // 收起档画布面积显著大于展开档，展开/收起有真实意义
    expect(expanded.stageH).toBeLessThan(collapsed.stageH - 60)
    expect(expanded.drawerH).toBeGreaterThan(collapsed.drawerH + 150)
    expect(expanded.stagePadTop).toBe(0)
    expect(expanded.stageAreaH + expanded.drawerH + expanded.actionsH).toBe(info.windowHeight)
  })

  it('小屏收起档：抽屉收起后也能保持画布 1:1 完整高清，不超出可见区域', async () => {
    const { stageMetrics } = await load()
    const small = { windowWidth: 375, windowHeight: 667 }
    const m = stageMetrics(small, false)
    expect(m.scale).toBe(1)
    expect(m.stageW).toBe(320)
    expect(m.stageH).toBe(460)
    expect(m.stagePadTop + m.stageH + 4).toBeLessThanOrEqual(m.stageAreaH)
  })

  it('展开档按工具内容高度给抽屉，切工具时高度随之变化且都在一屏内', async () => {
    const { stageMetrics } = await load()
    for (const info of [winInfo, { windowWidth: 384, windowHeight: 705 }, { windowWidth: 375, windowHeight: 667 }]) {
      const a = stageMetrics(info, false)
      const bg = stageMetrics(info, true, true, 'bg')
      const show = stageMetrics(info, true, true, 'show')
      expect(bg.drawerH).toBeGreaterThan(a.drawerH)
      expect(bg.scrollH).toBeGreaterThan(show.scrollH)
      expect(bg.stageH).toBeLessThanOrEqual(a.stageH)
      expect(bg.stageAreaH + bg.drawerH + bg.actionsH).toBe(info.windowHeight)
      expect(show.stageAreaH + show.drawerH + show.actionsH).toBe(info.windowHeight)
      expect(bg.stagePadTop + bg.stageH + 4).toBeLessThanOrEqual(bg.stageAreaH)
    }
    // 常规真机高度下展开确实需要缩小画布容纳配置，收起/展开有可见区别
    expect(stageMetrics({ windowWidth: 384, windowHeight: 705 }, true, true, 'bg').stageH)
      .toBeLessThan(stageMetrics({ windowWidth: 384, windowHeight: 705 }, false).stageH)
  })

  it('窗口信息缺失（老基础库 / 测试桩）：不臆测缩放，保持 1:1', async () => {
    const { stageMetrics } = await load()
    const m = stageMetrics({ pixelRatio: 2 }, false)
    expect(m.scale).toBe(1)
    expect(m.stageW).toBe(320)
    expect(m.stageH).toBe(460)
  })

  it('安全区缺失时按 0 处理，底栏占位与 CSS 基准一致', async () => {
    const { safeBottomOf, stageMetrics } = await load()
    expect(safeBottomOf({ windowWidth: 375, windowHeight: 667 })).toBe(0)
    expect(safeBottomOf({ screenHeight: 844, safeArea: { bottom: 810 } })).toBe(34)
    const m = stageMetrics({ windowWidth: 375, windowHeight: 667 }, false)
    expect(m.actionsH).toBe(60)
    expect(m.actionsPadBottom).toBe(8)
    expect(m.stageAreaH + m.drawerH + m.actionsH).toBe(667)
  })

  it('只读态没有抽屉：舞台区占满底栏之上的全部高度，并为访客说明行留预算', async () => {
    const { stageMetrics } = await load()
    const m = stageMetrics(winInfo, false, false)
    expect(m.drawerH).toBe(0)
    expect(m.scrollH).toBe(0)
    expect(m.stageAreaH + m.actionsH).toBe(winInfo.windowHeight)
    expect(m.stagePadTop + m.stageH + 24 + 4).toBeLessThanOrEqual(m.stageAreaH)
  })
})

describe('缩放坐标换算 · 热区与拖动', () => {
  it('二维码热区按 stageScale 换算到舞台 CSS 像素', async () => {
    const { scaleQrRect } = await load()
    const geo: any = { qr: { x: 108, y: 324, size: 104 } }
    expect(scaleQrRect(geo, 1)).toEqual({ left: 108, top: 324, size: 104 })
    expect(scaleQrRect(geo, 0.5)).toEqual({ left: 54, top: 162, size: 52 })
  })

  it('舞台缩小后，拖动增量除以缩放比才等于画布偏移', async () => {
    const opts = await load()
    const page = inst(opts)
    page.data.loading = false
    page.data.error = false
    page.data.stageScale = 0.5
    page.data.layout = { ...page.data.layout, offsetX: 0, offsetY: 0 }
    page.render = () => {}
    page.onDragStart({ touches: [{ clientX: 100, clientY: 100 }], currentTarget: { dataset: { target: 'content' } } })
    page.onDragMove({ touches: [{ clientX: 120, clientY: 100 }] })
    expect(page.data.layout.offsetX).toBe(40)
    expect(page.data.layout.offsetY).toBe(0)
    page.onDragEnd()
  })

  it('切换抽屉档位后重算舞台并按新缩放比重算二维码热区', async () => {
    const opts = await load()
    const page = inst(opts)
    page.data.canEdit = true
    winInfo = { windowWidth: 384, windowHeight: 705, screenHeight: 792, safeArea: { bottom: 776 } }
    page.applyStageFit()
    expect(page.data.stageScale).toBe(1)
    page._geo = { qr: { x: 108, y: 324, size: 104 } }
    page.syncQrRect(page._geo)
    expect(page.data.qrRect).toEqual({ left: 108, top: 324, size: 104 })

    page.toggleDrawer()
    expect(page.data.drawerExpanded).toBe(true)
    expect(page.data.stageScale).toBeLessThan(1)
    expect(page.data.qrRect).toEqual(scaleQrRectOf(page._geo, page.data.stageScale))
    expect(page.data.qrRect.size).toBeLessThan(104)
    expect(page.data.scrollH).toBe(page.data.drawerH - 84)
    expect(page.data.stageAreaH + page.data.drawerH + page.data.actionsH).toBe(winInfo.windowHeight)

    page.toggleDrawer()
    expect(page.data.drawerExpanded).toBe(false)
    expect(page.data.stageScale).toBe(1)
    expect(page.data.qrRect).toEqual({ left: 108, top: 324, size: 104 })
    expect(page.data.scrollH).toBe(0)
  })

  it('切工具时展开档抽屉按工具内容高度 re-fit', async () => {
    const opts = await load()
    const page = inst(opts)
    page.data.canEdit = true
    winInfo = { windowWidth: 384, windowHeight: 705, screenHeight: 792, safeArea: { bottom: 776 } }
    page.data.drawerExpanded = true
    page.applyStageFit()
    const bgH = page.data.drawerH
    page.switchTool({ currentTarget: { dataset: { tool: 'show' } } })
    expect(page.data.tool).toBe('show')
    expect(page.data.drawerH).toBeLessThan(bgH)
    expect(page.data.stageAreaH + page.data.drawerH + page.data.actionsH).toBe(winInfo.windowHeight)
  })
})

describe('元素项未填写状态', () => {
  it('emptyElementFields 与海报绘制条件同源：缺员工/企业字段或二维码时给出未填项', async () => {
    const { emptyElementFields } = await load()
    const card = {
      employee: { name: '笑忘书', phone: '12345678901', avatar: '', title: '', landline: '', email: '' },
      company: { fullName: '朗汇机电', address: '廊坊' },
    }
    expect(emptyElementFields(card, 'https://qr.test/x.png')).toEqual(['showAvatar', 'showTitle', 'showLandline', 'showEmail'])
    expect(emptyElementFields(card, '')).toContain('showQr')
  })

  it('点未填写的座机/邮箱给明确提示，不改变 layout；有数据的开关正常切换', async () => {
    const opts = await load()
    const page = inst(opts)
    page.data.canEdit = true
    page.data.card = {
      employee: { name: '笑忘书', phone: '12345678901', landline: '', email: '' },
      company: { fullName: '朗汇机电', address: '廊坊' },
    }
    page.data.qrUrl = 'https://qr.test/x.png'
    page.data.layout = { ...page.data.layout, showLandline: false, showEmail: false }
    page.syncElementStatus()
    expect(page.data.emptyFields).toContain('showLandline')
    expect(page.data.emptyFields).toContain('showEmail')
    expect(page.data.elementOptions.find((o: any) => o.field === 'showLandline').empty).toBe(true)

    page.draw = vi.fn()
    page.saveLayout = vi.fn()
    page.syncPrefs = vi.fn()
    page.toggleOption({ currentTarget: { dataset: { field: 'showLandline', label: '座机' } } })
    expect(page.data.layout.showLandline).toBe(false)
    expect(vi.mocked(wx.showToast).mock.calls.at(-1)?.[0].title).toContain('座机未填写')
    expect(page.draw).not.toHaveBeenCalled()

    page.data.card.employee.landline = '0316-88886666'
    page.syncElementStatus()
    expect(page.data.emptyFields).not.toContain('showLandline')
    page.toggleOption({ currentTarget: { dataset: { field: 'showLandline', label: '座机' } } })
    expect(page.data.layout.showLandline).toBe(true)
    expect(page.draw).toHaveBeenCalledTimes(1)
  })
})

function scaleQrRectOf(geo: any, s: number) {
  return { left: Math.round(geo.qr.x * s), top: Math.round(geo.qr.y * s), size: Math.round(geo.qr.size * s) }
}

describe('poster.wxml / app.wxss · 视口分层结构', () => {
  const dir = dirname(fileURLToPath(import.meta.url))
  const wxml = readFileSync(resolve(dir, '../pages/poster/poster.wxml'), 'utf8').replace(/<!--[\s\S]*?-->/g, '')
  const css = readFileSync(resolve(dir, '../app.wxss'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

  it('工具条常驻抽屉头部，抽屉配置在 scroll-view 内且展开/收起带滑出类', () => {
    const stageAt = wxml.indexOf('<view class="poster-stage-area"')
    const drawerAt = wxml.indexOf('<view class="poster-drawer"')
    const handleAt = wxml.indexOf('<view class="drawer-handle"')
    const toolsAt = wxml.indexOf('<view class="poster-tools"')
    const scrollAt = wxml.indexOf('<scroll-view class="drawer-scroll')
    const barAt = wxml.indexOf('<view class="daily-bar"')
    const panelAt = wxml.indexOf('<view class="poster-panel"')
    const actionsAt = wxml.indexOf('<view class="actions"')
    expect(stageAt).toBeGreaterThan(-1)
    expect(drawerAt).toBeGreaterThan(stageAt)
    expect(handleAt).toBeGreaterThan(drawerAt)
    expect(toolsAt).toBeGreaterThan(handleAt)
    expect(scrollAt).toBeGreaterThan(toolsAt)
    expect(barAt).toBeGreaterThan(scrollAt)
    expect(panelAt).toBeGreaterThan(barAt)
    expect(actionsAt).toBeGreaterThan(panelAt)
    expect(wxml).toContain('style="height:{{stageAreaH}}px;padding-top:{{stagePadTop}}px"')
    expect(wxml).toContain('style="bottom:{{actionsH}}px;height:{{drawerH}}px"')
    expect(wxml).toContain('class="drawer-scroll {{drawerExpanded ? \'open\' : \'collapsed\'}}"')
    expect(wxml).toContain('style="height:{{scrollH}}px"')
    expect(wxml).toContain('style="height:{{actionsH}}px;padding-bottom:{{actionsPadBottom}}px"')
    expect(wxml).toContain('style="width:{{stageW}}px;height:{{stageH}}px"')
    expect(wxml).not.toContain('calc(')
    expect(wxml).toContain('bindtap="toggleDrawer"')
    expect(wxml).toContain('wx:for="{{elementOptions}}"')
    expect(wxml).toContain('wx:if="{{emptyFields.length}}"')
  })

  it('整页固定一屏，抽屉/舞台带过渡动画，按钮用 flex 严格垂直居中', () => {
    const page = css.slice(css.indexOf('.poster-page {'), css.indexOf('.poster-stage-area {'))
    expect(page).toContain('height: 100vh')
    expect(page).toContain('overflow: hidden')
    const area = css.slice(css.indexOf('.poster-stage-area {'), css.indexOf('.poster-canvas {'))
    expect(area).toContain('flex-shrink: 0')
    expect(area).not.toContain('flex: 1')
    expect(area).toContain('justify-content: flex-start')
    expect(area).toContain('transition: height')
    const drawer = css.slice(css.indexOf('.poster-drawer {'), css.indexOf('.drawer-handle {'))
    expect(drawer).toContain('position: fixed')
    expect(drawer).toMatch(/z-index:\s*7/)
    expect(drawer).toContain('transition: height')
    expect(css.slice(css.indexOf('.drawer-handle {'), css.indexOf('.drawer-handle-hover'))).toContain('height: 32px')
    const scroll = css.slice(css.indexOf('.drawer-scroll {'), css.indexOf('.poster-mask {'))
    expect(scroll).toContain('transition: height')
    expect(scroll).toContain('transform 260ms')
    expect(scroll).toContain('.drawer-scroll.collapsed { transform: translateY(18px); opacity: 0; }')
    const actions = css.slice(css.indexOf('.actions {'), css.indexOf('.actions button'))
    expect(actions).not.toContain('min-height')
    expect(actions).not.toContain('safe-area-inset-bottom')
    expect(actions).toContain('padding: 8px 12px')
    const btn = css.slice(css.indexOf('.actions button'), css.indexOf('.save-btn'))
    expect(btn).toContain('height: 44px')
    expect(btn).toContain('display: flex')
    expect(btn).toContain('align-items: center')
    expect(btn).toContain('justify-content: center')
    expect(btn).toContain('padding: 0')
    expect(btn).toContain('line-height: 1')
    expect(css).toContain('.chip.empty')
    expect(css).toContain('.chip-empty')
  })
})
