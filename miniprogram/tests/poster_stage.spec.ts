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
  it('大屏收起档：预览等比放大铺满可用宽度（两侧仅 8px），抽屉只留把手 + 工具条，三段严丝合缝', async () => {
    const { stageMetrics } = await load()
    const m = stageMetrics(winInfo, false)
    expect(m.scale).toBeGreaterThan(1)
    expect(m.stageW).toBe(374) // 390 - 左右各 8px
    expect(m.stageH).toBe(538)
    expect(m.actionsH).toBe(90) // 4 + 44 + 8 + (844 - 810)
    expect(m.actionsPadBottom).toBe(42) // 8 + 34
    expect(m.drawerH).toBe(76) // 把手 32 + 工具条 44 + 底部 0（不再留空白条）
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
    expect(collapsed.scale).toBe(1.15)
    expect(collapsed.stageW).toBe(368) // 384 - 16
    expect(collapsed.stageH).toBe(529)
    expect(collapsed.stagePadTop).toBeGreaterThanOrEqual(0)
    // 收起档画布面积显著大于展开档，展开/收起有真实意义
    expect(expanded.stageH).toBeLessThan(collapsed.stageH - 60)
    expect(expanded.drawerH).toBeGreaterThan(collapsed.drawerH + 150)
    expect(expanded.stagePadTop).toBe(0)
    expect(expanded.stageAreaH + expanded.drawerH + expanded.actionsH).toBe(info.windowHeight)
  })

  it('小屏收起档：抽屉收起后画布放大铺满宽度且不超出可见区域', async () => {
    const { stageMetrics } = await load()
    const small = { windowWidth: 375, windowHeight: 667 }
    const m = stageMetrics(small, false)
    expect(m.scale).toBeGreaterThan(1)
    expect(m.stageW).toBe(359) // 375 - 16
    expect(m.stageH).toBe(516)
    expect(m.stagePadTop + m.stageH + 4).toBeLessThanOrEqual(m.stageAreaH)
  })

  it('展开档所有工具页配置区高度与背景页一致，切标签不跳高且都在一屏内', async () => {
    const { stageMetrics } = await load()
    const tools = ['bg', 'tpl', 'show', 'text', 'size', 'pos']
    for (const info of [winInfo, { windowWidth: 384, windowHeight: 705 }, { windowWidth: 375, windowHeight: 667 }]) {
      const a = stageMetrics(info, false)
      const bg = stageMetrics(info, true, true, 'bg')
      expect(bg.drawerH).toBeGreaterThan(a.drawerH)
      expect(bg.stageH).toBeLessThanOrEqual(a.stageH)
      expect(bg.stageAreaH + bg.drawerH + bg.actionsH).toBe(info.windowHeight)
      expect(bg.stagePadTop + bg.stageH + 4).toBeLessThanOrEqual(bg.stageAreaH)
      for (const t of tools) {
        const m = stageMetrics(info, true, true, t)
        expect(m.scrollH).toBe(bg.scrollH)
        expect(m.drawerH).toBe(bg.drawerH)
        expect(m.stageH).toBe(bg.stageH)
        expect(m.stageAreaH + m.drawerH + m.actionsH).toBe(info.windowHeight)
      }
    }
    // 常规真机高度下展开确实需要缩小画布容纳配置，收起/展开有可见区别
    expect(stageMetrics({ windowWidth: 384, windowHeight: 705 }, true, true, 'bg').stageH)
      .toBeLessThan(stageMetrics({ windowWidth: 384, windowHeight: 705 }, false).stageH)
    // 展开滚动区固定 220px，足够完整容纳背景页内容（每日条 + 筛选胶囊行 + 背景条约 215px）
    expect(stageMetrics({ windowWidth: 384, windowHeight: 705 }, true, true, 'bg').scrollH).toBe(220)
  })

  it('展开档抽屉底部不留空白：滚动区直接贴底栏，背景页内容不再被裁', async () => {
    const { stageMetrics } = await load()
    const expanded = stageMetrics(winInfo, true, true, 'bg')
    expect(expanded.drawerH).toBe(76 + 220)
    expect(expanded.scrollH).toBe(220)
    // 实测背景页展开内容高约 215px（含新增的背景筛选胶囊行约 29px）
    expect(expanded.scrollH).toBeGreaterThanOrEqual(215)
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
    expect(m.actionsH).toBe(56) // 4 上 + 44 + 8 下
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

  it('平板/超宽屏：放大倍率封顶 1.5，不把预览无限放大', async () => {
    const { stageMetrics } = await load()
    const m = stageMetrics({ windowWidth: 1024, windowHeight: 1366 }, false)
    expect(m.scale).toBe(1.5)
    expect(m.stageW).toBe(480)
    expect(m.stageH).toBe(690)
    expect(m.stageW).toBeLessThanOrEqual(1024 - 16)
  })

  it('预览放大后画布 backing store 同步提升分辨率，绘制仍用 320×460 逻辑坐标', async () => {
    const opts = await load()
    const page = inst(opts)
    let scaled: number[] | null = null
    const node = { getContext: () => ({ scale: (x: number, y: number) => { scaled = [x, y] } }) }
    ;(globalThis as any).wx.createSelectorQuery = () => ({
      select: () => ({ fields: () => ({ exec: (cb: any) => cb([{ node }]) }) }),
    })
    page.data.stageW = 374
    let got: any = null
    page.ensureCanvas((c: any, cx: any) => { got = { c, cx } })
    expect(got).not.toBeNull()
    expect(got.c.width).toBe(Math.round(320 * 3 * (374 / 320)))
    expect(got.c.height).toBe(Math.round(460 * 3 * (374 / 320)))
    // 变换矩阵 = 物理像素 / 逻辑宽度 = dpr × 放大倍数（3.5 左右），大于裸 dpr 3
    expect(scaled![0]).toBeCloseTo(got.c.width / 320, 4)
    expect(scaled![1]).toBeCloseTo(got.c.height / 460, 4)
    expect(scaled![0] / 3).toBeGreaterThan(1)
  })
})

describe('缩放坐标换算 · 热区与拖动', () => {
  it('二维码热区按布局缩放换算到 .poster-stage 内部 CSS 像素', async () => {
    const { scaleQrRect } = await load()
    const geo: any = { qr: { x: 108, y: 324, size: 104 } }
    expect(scaleQrRect(geo, 1)).toEqual({ left: 108, top: 324, size: 104 })
    expect(scaleQrRect(geo, 0.5)).toEqual({ left: 54, top: 162, size: 52 })
  })

  it('舞台缩小后，拖动增量除以视觉缩放比才等于画布偏移', async () => {
    const opts = await load()
    const page = inst(opts)
    page.data.loading = false
    page.data.error = false
    page.data.stageScale = 0.5
    page.data.layout = { ...page.data.layout, offsetX: 0, offsetY: 0, qrOffsetX: 0, qrOffsetY: 0 }
    page.render = () => {}
    page.onDragStart({ touches: [{ clientX: 100, clientY: 100 }], currentTarget: { dataset: { target: 'content' } } })
    page.onDragMove({ touches: [{ clientX: 120, clientY: 100 }] })
    expect(page.data.layout.offsetX).toBe(40)
    expect(page.data.layout.offsetY).toBe(0)
    page.onDragEnd()

    page.onDragStart({ touches: [{ clientX: 100, clientY: 100 }], currentTarget: { dataset: { target: 'qr' } } })
    page.onDragMove({ touches: [{ clientX: 100, clientY: 120 }] })
    expect(page.data.layout.qrOffsetY).toBe(40)
    expect(page.data.layout.offsetX).toBe(40)
    page.onDragEnd()
  })

  it('展开档热区不重复乘 stageK：与实际小程序码重合且可单独拖码', async () => {
    const opts = await load()
    const { stageMetrics } = opts
    const page = inst(opts)
    page.data.canEdit = true
    winInfo = { windowWidth: 384, windowHeight: 705, screenHeight: 792, safeArea: { bottom: 776 } }
    const mc = stageMetrics(winInfo, false)
    const me = stageMetrics(winInfo, true, true, 'bg')
    page.applyStageFit()
    page._geo = {
      qr: { x: 108, y: 324, size: 104 },
      range: { qrXMin: -60, qrXMax: 60, qrYMin: -60, qrYMax: 60, contentXMin: -60, contentXMax: 60, contentYMin: -60, contentYMax: 60 },
    }
    page.syncQrRect(page._geo)
    expect(page.data.qrRect).toEqual(scaleQrRectOf(page._geo, mc.scale))

    page.toggleDrawer()
    expect(page.data.drawerExpanded).toBe(true)
    expect(page.data.stageScale).toBeLessThan(mc.scale)
    expect(page.data.stageK).toBeLessThan(1)
    expect(page.data.stageK).toBeCloseTo(me.stageH / mc.stageH, 4)
    // .qr-hit 在 .poster-stage 内，已随 stageK 一起缩放；热区坐标只能乘布局缩放 stageLayoutScale
    expect(page.data.stageLayoutScale).toBe(mc.scale)
    expect(page.data.qrRect).toEqual(scaleQrRectOf(page._geo, mc.scale))
    expect(page.data.scrollH).toBe(page.data.drawerH - 76)
    expect(page.data.drawerOffset).toBe(0)
    expect(page.data.stageAreaH + 76 + page.data.actionsH).toBe(winInfo.windowHeight)

    // 在热区原点按下并按 target='qr' 拖动：只改二维码位移，不动信息区
    page.data.loading = false
    page.data.error = false
    page.data.layout = { ...page.data.layout, offsetX: 0, offsetY: 0, qrOffsetX: 0, qrOffsetY: 0 }
    page.render = () => {}
    page.onDragStart({ touches: [{ clientX: 200, clientY: 400 }], currentTarget: { dataset: { target: 'qr' } } })
    page.onDragMove({ touches: [{ clientX: 200 + Math.round(20 * page.data.stageScale), clientY: 400 }] })
    expect(page.data.layout.qrOffsetX).toBeGreaterThan(15)
    expect(page.data.layout.offsetX).toBe(0)
    page.onDragEnd()

    page.toggleDrawer()
    expect(page.data.drawerExpanded).toBe(false)
    expect(page.data.stageScale).toBe(mc.scale)
    expect(page.data.qrRect).toEqual(scaleQrRectOf(page._geo, mc.scale))
    expect(page.data.drawerOffset).toBe(page.data.scrollH)
    expect(page.data.stageK).toBe(1)
    expect(page.data.stageShiftY).toBe(0)
  })

  it('切工具时展开档抽屉高度与背景页一致，画布不跳高', async () => {
    const opts = await load()
    const page = inst(opts)
    page.data.canEdit = true
    winInfo = { windowWidth: 384, windowHeight: 705, screenHeight: 792, safeArea: { bottom: 776 } }
    page.data.drawerExpanded = true
    page.applyStageFit()
    const bgH = page.data.drawerMaxH
    const bgStageH = page.data.stageH
    page.switchTool({ currentTarget: { dataset: { tool: 'show' } } })
    expect(page.data.tool).toBe('show')
    expect(page.data.drawerMaxH).toBe(bgH)
    expect(page.data.stageH).toBe(bgStageH)
    expect(page.data.stageAreaH + 76 + page.data.actionsH).toBe(winInfo.windowHeight)
  })
})

describe('跟手滑动与松手吸附', () => {
  const info = { windowWidth: 384, windowHeight: 705, screenHeight: 792, safeArea: { bottom: 776 } }

  it('drawerGestureState 两端与 stageMetrics 落位一致，中间单调跟手', async () => {
    const { drawerGestureState, stageMetrics } = await load()
    const mc = stageMetrics(info, false, true, 'bg')
    const me = stageMetrics(info, true, true, 'bg')
    const a = drawerGestureState(info, 'bg', 0)
    const mid = drawerGestureState(info, 'bg', 0.5)
    const b = drawerGestureState(info, 'bg', 1)
    expect(a.drawerOffset).toBe(a.travel)
    expect(a.stageK).toBe(1)
    expect(a.stageShiftY).toBe(0)
    expect(a.stageScale).toBe(mc.scale)
    expect(b.drawerOffset).toBe(0)
    expect(b.drawerMaxH).toBe(me.drawerH)
    expect(b.stageK).toBeCloseTo(me.stageH / mc.stageH, 4)
    // scale 以中心为原点，补偿后的视觉顶边应等于展开档 stagePadTop
    const visualTop = b.stagePadTop + b.stageShiftY + (mc.stageH / 2) * (1 - b.stageK)
    expect(visualTop).toBeCloseTo(me.stagePadTop, 1)
    expect(mid.drawerOffset).toBeCloseTo(a.travel / 2, 1)
    expect(mid.stageK).toBeLessThan(a.stageK)
    expect(mid.stageK).toBeGreaterThan(b.stageK)
  })

  it('吸附判据：位移过半或快速甩动展开，慢速小幅回弹', async () => {
    const { shouldSnapExpand } = await load()
    expect(shouldSnapExpand(0.6, 0)).toBe(true)
    expect(shouldSnapExpand(0.2, 0)).toBe(false)
    expect(shouldSnapExpand(0.2, 0.8)).toBe(true)
    expect(shouldSnapExpand(0.8, -0.8)).toBe(false)
  })

  it('慢速小幅上滑回弹收起，快速小幅上滑吸附展开', async () => {
    const opts = await load()
    const now = vi.spyOn(Date, 'now')
    try {
      now.mockReturnValue(1000)
      const slow = inst(opts)
      slow.data.canEdit = true
      slow.applyStageFit()
      slow.onDrawerTouchStart({ touches: [{ clientY: 600 }] })
      now.mockReturnValue(1300) // 300ms 移 30px → 0.1px/ms，progress 0.15
      slow.onDrawerTouchMove({ touches: [{ clientY: 570 }] })
      expect(slow.data.dragActive).toBe(true)
      expect(slow.data.drawerOffset).toBeCloseTo(slow.data.scrollH - 30, 0)
      slow.onDrawerTouchEnd()
      expect(slow.data.drawerExpanded).toBe(false)
      expect(slow.data.drawerOffset).toBe(slow.data.scrollH)

      now.mockReturnValue(2000)
      const fast = inst(opts)
      fast.data.canEdit = true
      fast.applyStageFit()
      fast.onDrawerTouchStart({ touches: [{ clientY: 600 }] })
      now.mockReturnValue(2010) // 10ms 移 30px → 3px/ms
      fast.onDrawerTouchMove({ touches: [{ clientY: 570 }] })
      fast.onDrawerTouchEnd()
      expect(fast.data.drawerExpanded).toBe(true)
      expect(fast.data.drawerOffset).toBe(0)
    } finally {
      now.mockRestore()
    }
  })

  it('小于 8px 视为点击，不吞掉 toggleDrawer；拖动后吞掉误触 tap', async () => {
    const opts = await load()
    const now = vi.spyOn(Date, 'now')
    try {
      now.mockReturnValue(1000)
      const page = inst(opts)
      page.data.canEdit = true
      page.applyStageFit()
      page.onDrawerTouchStart({ touches: [{ clientY: 600 }] })
      now.mockReturnValue(1100)
      page.onDrawerTouchMove({ touches: [{ clientY: 596 }] })
      page.onDrawerTouchEnd()
      expect(page.data.dragActive).toBe(false)
      page.toggleDrawer()
      expect(page.data.drawerExpanded).toBe(true)

      now.mockReturnValue(2000)
      page.onDrawerTouchStart({ touches: [{ clientY: 600 }] })
      now.mockReturnValue(2100)
      page.onDrawerTouchMove({ touches: [{ clientY: 700 }] }) // 下滑 100px 收回
      page.onDrawerTouchEnd()
      expect(page.data.drawerExpanded).toBe(false)
      page.toggleDrawer() // 吸附后的误触 tap 被吞
      expect(page.data.drawerExpanded).toBe(false)
    } finally {
      now.mockRestore()
    }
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

  it('抽屉常驻最大高度靠 translateY 跟手，把手/工具条绑跟手事件，画布同步 transform', () => {
    const stageAt = wxml.indexOf('<view class="poster-stage-area"')
    const drawerAt = wxml.indexOf('class="poster-drawer ')
    const handleAt = wxml.indexOf('class="drawer-handle"')
    const toolsAt = wxml.indexOf('class="poster-tools"')
    const scrollAt = wxml.indexOf('<scroll-view class="drawer-scroll"')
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
    expect(wxml).toContain('style="bottom:{{actionsH}}px;height:{{drawerMaxH}}px;transform:translateY({{drawerOffset}}px)"')
    expect(wxml).toContain('style="width:{{stageW}}px;height:{{stageH}}px;transform:translateY({{stageShiftY}}px) scale({{stageK}})"')
    expect(wxml).toContain('style="height:{{scrollH}}px"')
    expect(wxml).toContain('style="height:{{actionsH}}px;padding-bottom:{{actionsPadBottom}}px"')
    expect(wxml).not.toContain('calc(')
    expect(wxml).toContain('bindtap="toggleDrawer"')
    expect((wxml.match(/bindtouchstart="onDrawerTouchStart"/g) || []).length).toBe(2)
    expect((wxml.match(/catchtouchmove="onDrawerTouchMove"/g) || []).length).toBe(2)
    expect((wxml.match(/bindtouchend="onDrawerTouchEnd"/g) || []).length).toBe(2)
    expect(wxml).toContain('wx:for="{{elementOptions}}"')
    expect(wxml).toContain('wx:if="{{emptyFields.length}}"')
    // 常驻拖动提示移除，各工具配置项起点统一
    expect(wxml).not.toContain('drag-tip')
    expect(wxml).not.toContain('按住海报拖动信息区')
  })

  it('整页固定一屏，跟手时关闭过渡、松手弹性吸附，按钮用 flex 严格垂直居中', () => {
    const page = css.slice(css.indexOf('.poster-page {'), css.indexOf('.poster-stage-area {'))
    expect(page).toContain('height: 100vh')
    expect(page).toContain('overflow: hidden')
    const area = css.slice(css.indexOf('.poster-stage-area {'), css.indexOf('.poster-canvas {'))
    expect(area).toContain('flex-shrink: 0')
    expect(area).not.toContain('flex: 1')
    expect(area).toContain('justify-content: flex-start')
    const stage = css.slice(css.indexOf('.poster-stage {'), css.indexOf('.poster-drawer {'))
    expect(stage).toContain('transform-origin: center center')
    expect(stage).toContain('transition: transform 260ms')
    const drawer = css.slice(css.indexOf('.poster-drawer {'), css.indexOf('.drawer-handle {'))
    expect(drawer).toContain('position: fixed')
    expect(drawer).toMatch(/z-index:\s*7/)
    // 底部层半透明：抽屉不再用 0.96 的近实心白，透出下方内容
    expect(drawer).toMatch(/background:\s*rgba\(255,\s*255,\s*255,\s*0\.\d+\)/)
    expect(drawer).not.toContain('rgba(255, 255, 255, 0.96)')
    // 抽屉底部不再留 8px 空白条，滚动区直接贴到底栏
    expect(drawer).toContain('padding: 0 24rpx;')
    expect(drawer).not.toContain('padding: 0 24rpx 8px')
    expect(drawer).toContain('transition: transform 260ms')
    expect(css).toContain('.poster-drawer.dragging, .poster-stage.dragging { transition: none; }')
    expect(css.slice(css.indexOf('.drawer-handle {'), css.indexOf('.drawer-handle-hover'))).toContain('height: 32px')
    const scroll = css.slice(css.indexOf('.drawer-scroll {'), css.indexOf('.poster-mask {'))
    expect(scroll).toContain('overflow: hidden')
    expect(scroll).not.toContain('.drawer-scroll.collapsed')
    const actions = css.slice(css.indexOf('.actions {'), css.indexOf('.actions button'))
    expect(actions).not.toContain('min-height')
    expect(actions).not.toContain('safe-area-inset-bottom')
    expect(actions).toContain('padding: 4px 12px 8px')
    // 底栏顶部只留 4px，不再和抽屉底部叠出空白条
    // 底栏背景透明化 + 毛玻璃：能透出被压住的配置项，不给实心白底 / 顶边框 / 投影
    expect(actions).toContain('linear-gradient(180deg, rgba(245, 245, 245, 0.28)')
    expect(actions).toContain('backdrop-filter: blur(16px)')
    expect(actions).not.toContain('border-top')
    expect(actions).not.toContain('box-shadow')
    const btn = css.slice(css.indexOf('.actions button'), css.indexOf('.save-btn'))
    expect(btn).toContain('height: 44px')
    expect(btn).toContain('display: flex')
    expect(btn).toContain('align-items: center')
    expect(btn).toContain('justify-content: center')
    expect(btn).toContain('padding: 0')
    expect(btn).toContain('line-height: 1')
    expect(btn).toContain('border-radius: 999rpx')
    expect(css).toContain('.actions button::after { border: none; }')
    // 三级层次：保存中性白、文案白底主色描边、发送主色实心 + 主色投影；
    // 胶囊接近不透明，保证压在透出的配置项上文字仍清晰
    const secondary = css.slice(css.indexOf('.save-btn {'), css.indexOf('.copy-btn {'))
    const tonal = css.slice(css.indexOf('.copy-btn {'), css.indexOf('.share-btn {'))
    const primary = css.slice(css.indexOf('.share-btn {'), css.indexOf('.bg-bar {'))
    expect(secondary).toContain('rgba(255, 255, 255, 0.94)')
    expect(tonal).toContain('rgba(255, 255, 255, 0.94)')
    expect(tonal).toContain('color: var(--wc-primary)')
    expect(tonal).toContain('rgba(var(--wc-primary-rgb), 0.22)')
    expect(primary).toContain('background: var(--wc-primary)')
    expect(primary).toContain('box-shadow: 0 8rpx 20rpx rgba(var(--wc-primary-rgb), 0.28)')
    const panel = css.slice(css.indexOf('.poster-panel {'), css.indexOf('.poster-panel {') + 320)
    expect(panel).toContain('justify-content: flex-start')
    expect(css).not.toContain('.drag-tip')
    expect(css).toContain('.chip.empty')
    expect(css).toContain('.chip-empty')
  })

  it('375px 窄屏：三档紧贴日期文案不推行尾，胶囊热区够大，企业模板占第一行最右', () => {
    const dailyBar = css.slice(css.indexOf('.daily-bar {'), css.indexOf('.daily-head, .daily-foot {'))
    const sw = css.slice(css.indexOf('.daily-switch {'), css.indexOf('.daily-switch.on'))
    const title = css.slice(css.indexOf('.daily-bar-title {'), css.indexOf('.daily-bar-sub {'))
    const sub = css.slice(css.indexOf('.daily-bar-sub {'), css.indexOf('.daily-presets {'))
    const presets = css.slice(css.indexOf('.daily-presets {'), css.indexOf('.daily-preset {'))
    const preset = css.slice(css.indexOf('.daily-preset {'), css.indexOf('.daily-preset.on'))
    const tpl = css.slice(css.indexOf('.daily-tpl {'), css.indexOf('.daily-tpl-state {'))
    const state = css.slice(css.indexOf('.daily-tpl-state {'), css.indexOf('.daily-tpl-btn-wrap {'))
    const hit = css.slice(css.indexOf('.daily-tpl-hit {'), css.indexOf('.daily-tpl-tag,'))
    const tplCapsule = css.slice(css.indexOf('.daily-tpl-tag, .daily-tpl-btn {'), css.indexOf('.daily-tpl-tag {'))

    const px = (s: string, re: RegExp, fallback = 0) => {
      const m = s.match(re)
      if (!m) return fallback
      const v = Number(m[1])
      return m[2] === 'rpx' ? v / 2 : v
    }
    // 375px 宽（750rpx）：抽屉左右 24rpx + bar 左右 18rpx
    const avail = 375 - 24 - px(dailyBar, /padding:\s*\d+rpx\s+(\d+)(rpx)/)
    // 第一行：开关 + 「每日换一张」+ 最右「已自定义 + 恢复跟随」
    const switchW = px(sw, /width:\s*(\d+)(rpx)/)
    const titleGap = px(title, /margin-left:\s*(\d+)(rpx)/)
    const titleW = px(title, /font-size:\s*(\d+)(rpx)/) * 5
    const stateW = px(state, /font-size:\s*(\d+)(rpx)/) * 4 + px(state, /margin-right:\s*(\d+)(rpx)/)
    const tplBtnW = px(tplCapsule, /font-size:\s*(\d+)(rpx)/) * 4 + 2 * px(tplCapsule, /padding:\s*\d+rpx\s+(\d+)(rpx)/) + 1
    expect(switchW + titleGap + titleW + stateW + tplBtnW).toBeLessThan(avail)
    // 第二行：日期文案 + 紧随其右（而非行尾）的三档日期形态
    const presetGap = px(presets, /margin-left:\s*(\d+)(rpx)/)
    const presetW = px(preset, /font-size:\s*(\d+)(rpx)/) * 2
      + 2 * px(preset, /padding:\s*\d+rpx\s+(\d+)(rpx)/)
      + px(preset, /margin-right:\s*(\d+)(rpx)/) + 1
    expect(3 * presetW + presetGap + 110).toBeLessThan(avail) // 日期文案「今日 12月30日 周三」约 110px
    // 胶囊点击热区 ≥20px，档间空白算在前一档上，不出现点偏无反应
    expect(px(preset, /font-size:\s*(\d+)(rpx)/) + 2 * px(preset, /padding:\s*(\d+)rpx/) + 1).toBeGreaterThanOrEqual(20)
    const capsuleH = px(tplCapsule, /font-size:\s*(\d+)(rpx)/) + 2 * px(tplCapsule, /padding:\s*(\d+)rpx/) + 1
    expect(capsuleH).toBeGreaterThanOrEqual(24) // 视觉仍为轻胶囊
    // 绝对定位透明命中层：命中区隐形扩到 ≥40px，不参与父布局高度计算
    const hitExtY = px(hit, /top:\s*-(\d+)(rpx)/) + px(hit, /bottom:\s*-(\d+)(rpx)/)
    expect(capsuleH + hitExtY).toBeGreaterThanOrEqual(40)
    expect(hit).toContain('position: absolute')
    expect(hit).toContain('left: -10rpx')
    expect(hit).toContain('right: -10rpx')
    expect(preset).toContain('margin-right: 8rpx')
    expect(sub).toContain('text-overflow: ellipsis')
    expect(tpl).toContain('margin-left: auto')
    expect(presets).not.toContain('margin-left: auto')
    expect(tplCapsule).toContain('white-space: nowrap')
  })
})
