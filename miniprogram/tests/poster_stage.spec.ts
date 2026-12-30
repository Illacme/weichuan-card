// 海报页「固定舞台 + 可展开配置抽屉」守门。
//
// 解决用户实测的两个症状：预览占满屏导致配置项被底栏遮住；上滑后配置项完整
// 却把预览顶部顶出视口。做法是分层：舞台固定在上、抽屉固定在底栏之上，
// 画布按剩余空间等比 re-fit，画布坐标与舞台 CSS 坐标通过 stageScale 换算。
//
// 重点防三类静默回归：
//  1) 只改 CSS 缩小画布、却不同步换算二维码热区 / 拖动增量 → 拖哪儿都不准；
//  2) 抽屉展开后舞台仍按旧高度 → 画布被抽屉盖住；
//  3) 抽屉/底栏高度与页面实际不一致 → 选项被压在操作栏下点不到。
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
  it('大屏收起档：画布 1:1 完整可见，抽屉底边与固定底栏（含安全区）对齐', async () => {
    const { stageMetrics } = await load()
    const m = stageMetrics(winInfo, false)
    expect(m.scale).toBe(1)
    expect(m.stageW).toBe(320)
    expect(m.stageH).toBe(460)
    expect(m.actionsH).toBe(110) // 76 + (844 - 810)
    expect(m.drawerH).toBe(172)
    expect(m.drawerH + m.actionsH + m.stageH).toBeLessThanOrEqual(winInfo.windowHeight)
  })

  it('小屏收起档：按剩余高度等比缩小，舞台不超出可见区域', async () => {
    const { stageMetrics } = await load()
    const small = { windowWidth: 375, windowHeight: 667 }
    const m = stageMetrics(small, false)
    expect(m.scale).toBeLessThan(1)
    expect(m.scale).toBeGreaterThan(0.35)
    expect(m.stageW / m.stageH).toBeCloseTo(320 / 460, 2)
    expect(m.stageH + m.drawerH + m.actionsH + 16).toBeLessThanOrEqual(small.windowHeight)
  })

  it('展开档抬高抽屉，画布同步 re-fit，两档都在一屏内', async () => {
    const { stageMetrics } = await load()
    for (const info of [winInfo, { windowWidth: 375, windowHeight: 667 }]) {
      const a = stageMetrics(info, false)
      const b = stageMetrics(info, true)
      expect(b.drawerH).toBeGreaterThan(a.drawerH)
      expect(b.stageH).toBeLessThan(a.stageH)
      expect(b.stageH + b.drawerH + b.actionsH + 16).toBeLessThanOrEqual(info.windowHeight)
    }
  })

  it('窗口信息缺失（老基础库 / 测试桩）：不臆测缩放，保持 1:1', async () => {
    const { stageMetrics } = await load()
    const m = stageMetrics({ pixelRatio: 2 }, false)
    expect(m.scale).toBe(1)
    expect(m.stageW).toBe(320)
    expect(m.stageH).toBe(460)
  })

  it('安全区缺失时按 0 处理，底栏占位与 CSS 基准一致', async () => {
    const { safeBottomOf } = await load()
    expect(safeBottomOf({ windowWidth: 375, windowHeight: 667 })).toBe(0)
    expect(safeBottomOf({ screenHeight: 844, safeArea: { bottom: 810 } })).toBe(34)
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
    // 手指移动 20px CSS，在 0.5 倍舞台上对应画布 40px
    page.onDragMove({ touches: [{ clientX: 120, clientY: 100 }] })
    expect(page.data.layout.offsetX).toBe(40)
    expect(page.data.layout.offsetY).toBe(0)
    page.onDragEnd()
  })

  it('切换抽屉档位后重算舞台并按新缩放比重算二维码热区', async () => {
    const opts = await load()
    const page = inst(opts)
    winInfo = { windowWidth: 390, windowHeight: 844, screenHeight: 844, safeArea: { bottom: 810 } }
    page.applyStageFit()
    expect(page.data.stageScale).toBe(1)
    page._geo = { qr: { x: 108, y: 324, size: 104 } }
    page.syncQrRect(page._geo)
    expect(page.data.qrRect).toEqual({ left: 108, top: 324, size: 104 })

    page.toggleDrawer()
    expect(page.data.drawerExpanded).toBe(true)
    expect(page.data.stageScale).toBeLessThan(1)
    expect(page.data.qrRect).toEqual(
      scaleQrRectOf(page._geo, page.data.stageScale)
    )
    expect(page.data.qrRect.size).toBeLessThan(104)

    page.toggleDrawer()
    expect(page.data.drawerExpanded).toBe(false)
    expect(page.data.stageScale).toBe(1)
    expect(page.data.qrRect).toEqual({ left: 108, top: 324, size: 104 })
  })
})

function scaleQrRectOf(geo: any, s: number) {
  return { left: Math.round(geo.qr.x * s), top: Math.round(geo.qr.y * s), size: Math.round(geo.qr.size * s) }
}

describe('poster.wxml / app.wxss · 视口分层结构', () => {
  const dir = dirname(fileURLToPath(import.meta.url))
  const wxml = readFileSync(resolve(dir, '../pages/poster/poster.wxml'), 'utf8').replace(/<!--[\s\S]*?-->/g, '')
  const css = readFileSync(resolve(dir, '../app.wxss'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

  it('舞台与抽屉分离：抽屉固定在底栏之上，配置项在其 scroll-view 内', () => {
    const stageAt = wxml.indexOf('<view class="poster-stage-area"')
    const drawerAt = wxml.indexOf('<view class="poster-drawer"')
    const scrollAt = wxml.indexOf('<scroll-view class="drawer-scroll"')
    const barAt = wxml.indexOf('<view class="daily-bar"')
    const toolsAt = wxml.indexOf('<view class="poster-tools"')
    const panelAt = wxml.indexOf('<view class="poster-panel"')
    const actionsAt = wxml.indexOf('<view class="actions">')
    expect(stageAt).toBeGreaterThan(-1)
    expect(drawerAt).toBeGreaterThan(stageAt)
    expect(scrollAt).toBeGreaterThan(drawerAt)
    expect(barAt).toBeGreaterThan(scrollAt)
    expect(toolsAt).toBeGreaterThan(barAt)
    expect(panelAt).toBeGreaterThan(toolsAt)
    expect(actionsAt).toBeGreaterThan(panelAt)
    expect(wxml).toContain('style="bottom:{{actionsH}}px;height:{{drawerH}}px"')
    expect(wxml).toContain('style="height:calc({{drawerH}}px - 48rpx)"')
    expect(wxml).toContain('style="width:{{stageW}}px;height:{{stageH}}px"')
    expect(wxml).toContain('bindtap="toggleDrawer"')
  })

  it('整页固定一屏不滚动，抽屉与底栏都脱离文档流', () => {
    const page = css.slice(css.indexOf('.poster-page {'), css.indexOf('.poster-stage-area {'))
    expect(page).toContain('height: 100vh')
    expect(page).toContain('overflow: hidden')
    expect(css).toContain('.poster-stage-area {')
    expect(css).toContain('flex: 1')
    const drawer = css.slice(css.indexOf('.poster-drawer {'), css.indexOf('.drawer-handle {'))
    expect(drawer).toContain('position: fixed')
    expect(drawer).toMatch(/z-index:\s*7/)
  })
})
