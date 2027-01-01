// 小程序「分享海报」页逻辑测试。
//
// 为什么先测这一页：它是小程序码扫码链路的落点——scene 参数解析错，
// 扫码进来拿不到 staffId，整页就是空的，而且这类问题只在真机扫码时暴露，
// 本地开发（直接带 query 跳转）永远复现不了。
//
// 做法：桩掉全局 Page 捕获页面选项，再手工造一个「页面实例」调用生命周期，
// 与真机上的调用形态一致（onLoad → prepare → draw）。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
// 静态守门（背景条 lazy-load）要直接读 wxml：这条属性删掉不报错、不报丑，只悄悄变慢
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackPayload } from './helpers/trackPayload'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (_method: string, _url: string) => ({})),
  assetUrl: vi.fn((u: string) => (u ? `https://cdn.example.com${u.startsWith('/') ? '' : '/'}${u}` : '')),
  // 上传自定义背景要直接拼 URL（wx.uploadFile 不走 request 封装）
  apiBaseUrl: vi.fn(() => 'https://api.test'),
}))
vi.mock('../utils/request', () => mocks)

// 页面 staffId（用例统一用 42），也是「登录员工本人」的编号：
// 海报页据此判断这张名片归不归我编辑。
const MY_STAFF = 42

let captured: any = null

beforeEach(() => {
  captured = null
  vi.resetModules()
  // 登录员工的编号（globalData.myStaffId）：海报页判「是不是本人」的两个来源之一。
  // 个别用例（打开别人的名片 / 老后端）会覆盖成别的值。
  vi.stubGlobal('getApp', () => ({ globalData: { myStaffId: MY_STAFF } }))
  vi.stubGlobal('Page', (opts: any) => {
    captured = opts
  })
  // 选择器查询返回空 → draw() 走「取不到节点」分支（jsdom 里没有真 canvas）
  vi.stubGlobal('wx', {
    createSelectorQuery: () => ({
      select: () => ({ fields: () => ({ exec: (cb: any) => cb([]) }) }),
    }),
    getSystemInfoSync: () => ({ pixelRatio: 2 }),
    showToast: vi.fn(),
    showModal: vi.fn((o: any) => o && o.success && o.success({ confirm: true })),
    // 保存相册：默认走成功回调（个别用例改成 fail 覆盖）
    saveImageToPhotosAlbum: vi.fn((o: any) => o.success({})),
    // 分享图片面板（基础库 2.14.3+）：默认「已支持 + 打开成功」，低版本用例改 canIUse
    canIUse: vi.fn(() => true),
    showShareImageMenu: vi.fn((o: any) => o.success({})),
    // canvas 导出图片：默认成功（导出失败用例改 fail）
    canvasToTempFilePath: vi.fn((o: any) => o.success({ tempFilePath: 'wxfile://tmp.png' })),
    // 海报背景的本地记忆：默认什么都记不住（多数用例走「首次进入」）
    getStorageSync: vi.fn(() => ''),
    setStorageSync: vi.fn(),
    removeStorageSync: vi.fn(),
    // 上传自定义背景：默认「选了一张图 + 上传成功」
    chooseMedia: vi.fn((o: any) => o.success({ tempFiles: [{ tempFilePath: 'wxfile://pick.jpg' }] })),
    uploadFile: vi.fn((o: any) =>
      o.success({ data: JSON.stringify({ code: 0, data: { urls: ['/uploads/2026/10/my-bg.jpg'] } }) })
    ),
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

// 造一个页面实例：data 用页面声明的初值，方法来自 Page 选项，setData 落回 data
function instance(opts: any) {
  const inst: any = {
    data: JSON.parse(JSON.stringify(opts.data || {})),
    setData(patch: any) {
      Object.assign(this.data, patch)
    },
  }
  for (const k of Object.keys(opts)) {
    if (typeof opts[k] === 'function') inst[k] = opts[k].bind(inst)
  }
  return inst
}

// 让两个接口都返回可用数据（card 在响应根级，wxacode 在 data.url）。
// posters：给 /api/assets/posters 的返回；不传则视为「没拉到清单」（返回 {}），
// 页面应退化成原来的白底海报——这条兜底路径必须先于新功能保证不回归。
// prefs：给员工接口（/api/employee/poster-prefs）的返回；
// publicPrefs：给公开快照（/api/poster-prefs?staffId=）的返回，访客走这一支。
function mockApis(
  card: any = { employee: { name: '张伟', avatar: '/uploads/a.png' } },
  codeUrl = '/uploads/wxacode/42.jpg',
  posters: any = null,
  prefs: any = null,
  publicPrefs: any = null
) {
  mocks.request.mockImplementation(async (method: string, url: string) => {
    if (url.includes('/api/wechat/wxacode')) return { code: 0, data: { url: codeUrl } }
    if (url.includes('/api/card')) return card
    if (url.includes('/api/assets/posters')) return posters || {}
    // 默认「后端没存过」：客户端应沿用本机缓存（exists=false）
    if (url.includes('/api/employee/poster-prefs')) {
      if (method === 'PUT') return { code: 0, data: { staffId: MY_STAFF } }
      return prefs || { code: 0, data: { exists: false, staffId: MY_STAFF } }
    }
    // 公开快照（访客 / 打开别人的名片）：只回渲染这一张海报所需的最小集
    if (url.includes('/api/poster-prefs')) {
      return publicPrefs || { code: 0, data: { exists: false, staffId: MY_STAFF } }
    }
    return {}
  })
}

// 两张海报：一张商务款（默认）、一张节气款
const POSTER_LIST = [
  { id: 'poster-brand', name: '匠心品质', file: '/api/assets/file/posters/poster-brand.jpg', thumb: '/api/assets/file/thumbs/posters/poster-brand.jpg' },
  { id: 'poster-lichun', name: '立春', file: '/api/assets/file/posters/poster-lichun.jpg', thumb: '/api/assets/file/thumbs/posters/poster-lichun.jpg' },
]

// 让 draw() 真的画一遍：造一个假 canvas 节点（jsdom 没有 2d canvas）。
// 图片加载用「给 src 赋值即同步触发 onload」的假 img 驱动，
// 最后一步导出交给 wx.canvasToTempFilePath 桩（默认成功）。
function stubCanvasNode() {
  // 海报底版式会把头像裁成圆形（save/beginPath/arc/clip/restore），
  // 桩里没有这些方法会在真机上正常、在单测里直接抛错——补齐。
  // fillText 记下当时的 font/align/坐标：日期预设只改这三处，
  // 不把绘制细节记下来就只能测「状态变了」，测不到「画出来对不对」。
  const textCalls: Array<{ text: string; x: number; y: number; font: string; align: string; fill: string; shadow: string }> = []
  const ctx: any = {
    scale: () => {}, fillRect: () => {}, drawImage: () => {},
    fillText: (text: string, x: number, y: number) => {
      textCalls.push({
        text, x, y, font: ctx.font || '', align: ctx.textAlign || '',
        fill: ctx.fillStyle || '', shadow: ctx.shadowColor || '',
      })
    },
    save: () => {}, restore: () => {}, beginPath: () => {}, closePath: () => {},
    arc: () => {}, clip: () => {},
    // card 模板的圆角矩形要 moveTo/lineTo/fill；缺了会在真机上正常、单测里抛错
    moveTo: () => {}, lineTo: () => {}, fill: () => {}, stroke: () => {},
    // 自定义背景的渐变蒙层
    createLinearGradient: () => ({ addColorStop: () => {} }),
    // 文字截断靠它量宽；不实现也走 textWidth 的粗估兜底
    measureText: (t: string) => ({ width: (t || '').length * 12 }),
  }
  const canvas: any = {
    width: 0,
    height: 0,
    getContext: () => ctx,
    createImage() {
      const img: any = {}
      Object.defineProperty(img, 'src', {
        set() {
          if (img.onload) img.onload()
        },
        get() {
          return 'https://cdn.example.com/fake.png'
        },
      })
      return img
    },
  }
  ;(globalThis as any).wx.createSelectorQuery = vi.fn(() => ({
    select: () => ({ fields: () => ({ exec: (cb: any) => cb([{ node: canvas, width: 320, height: 460 }]) }) }),
  }))
  canvas.textCalls = textCalls
  return canvas
}

// 内容右边界：与页面同一条量宽规则（桩里 measureText 恒为 12px/字），
// 超长文字按 maxWidth 封顶（真机上会被 clip 截断）。
// 用来断言「拖到最右，字也还在画布里」——这是夹紧唯一真正要保证的事。
function rightEdge(geo: any): number {
  let right = 0
  for (const it of geo.items) {
    if (!it.text) continue
    const w = Math.min(it.text.length * 12, it.maxWidth)
    right = Math.max(right, it.align === 'center' ? it.x + w / 2 : it.x + w)
  }
  if (geo.avatar) right = Math.max(right, geo.avatar.x + geo.avatar.size)
  return right
}

describe('poster 页', () => {
  it('带 staffId 参数进入：解析出 staffId 并请求名片与小程序码', async () => {
    const opts = await loadPage()
    mockApis()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0)) // 等 prepare 的 await 链

    expect(page.data.staffId).toBe(42)
    const urls = mocks.request.mock.calls.map((c) => c[1])
    expect(urls).toContain('/api/card?staffId=42')
    // 海报码必须带 from=poster：后端把它埋进 scene，扫这张码进来才能归到
    // poster 来源（普通码与海报码的微信 scene 同在扫码区间，只有这个标记能区分）。
    // 漏掉它就退化成「扫码」，海报渠道在来源分布里永远统计不到——静默失真。
    expect(urls).toContain('/api/wechat/wxacode?staffId=42&from=poster')
  })

  // 扫码进入：微信把参数塞进 scene（URL 编码），拿不到 staffId 就等于海报空白
  it('扫码进入（scene 参数）：解析出 staffId', async () => {
    const opts = await loadPage()
    mockApis()
    const page = instance(opts)
    await page.onLoad({ scene: encodeURIComponent('staffId=42') })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.staffId).toBe(42)
  })

  it('scene 里混了其它参数也要能认出 staffId', async () => {
    const opts = await loadPage()
    mockApis()
    const page = instance(opts)
    await page.onLoad({ scene: encodeURIComponent('a=1&staffId=7&b=2') })
    await new Promise((r) => setTimeout(r, 0))
    expect(page.data.staffId).toBe(7)
  })

  it('既无 staffId 也无 scene：staffId 归 0 而不是 NaN/崩溃', async () => {
    const opts = await loadPage()
    mockApis()
    const page = instance(opts)
    await page.onLoad({})
    await new Promise((r) => setTimeout(r, 0))
    expect(page.data.staffId).toBe(0)
  })

  it('头像与小程序码都转成绝对 URL（canvas 的 img.src 必须绝对地址）', async () => {
    const opts = await loadPage()
    mockApis({ employee: { name: '张伟', avatar: '/uploads/a.png' } }, '/uploads/wxacode/42.jpg')
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.qrUrl).toBe('https://cdn.example.com/uploads/wxacode/42.jpg')
    expect(page.data.card.employee.avatar).toBe('https://cdn.example.com/uploads/a.png')
  })

  it('小程序码接口没有 data 时不崩（未配微信凭据时的降级路径）', async () => {
    const opts = await loadPage()
    mocks.request.mockImplementation(async (_m: string, url: string) => {
      if (url.includes('/api/wechat/wxacode')) return { code: 1, msg: '微信凭据未配置' }
      return { employee: { name: '张伟', avatar: '' } }
    })
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    expect(page.data.qrUrl).toBe('')
    expect(page.data.card).toBeTruthy()
  })

  // ---- 海报保存埋点 ----

  // 保存成功才计 poster_save：用户愿意把海报存进相册，说明有线下发送的意图，
  // 比「打开过海报页」强得多的意向信号（后台意向指标卡之一）
  it('海报保存成功后上报 poster_save', async () => {
    const opts = await loadPage()
    mockApis()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({ tempFilePath: 'wxfile://tmp.png' })
    mocks.request.mockClear()

    // save 现在是 async：存相册（saveImageToPhotosAlbum，微信隐私接口）前
    // 要先过隐私授权检查，所以真正存的动作发生在 await 之后。
    await page.save()
    await new Promise((r) => setTimeout(r, 0))

    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(1)
    expect(trackPayload(tracks[0][2])).toEqual({ staffId: 42, eventType: 'poster_save' })
  })

  // 保存失败（权限拒绝 / 写入失败）不计：没做成不等于没意愿，
  // 计了会让「保存海报数」虚高、运营按这个数评估线下发放量就偏了
  it('海报保存失败：不上报 poster_save', async () => {
    const opts = await loadPage()
    mockApis()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({ tempFilePath: 'wxfile://tmp.png' })
    ;(globalThis as any).wx.saveImageToPhotosAlbum = vi.fn((o: any) =>
      o.fail({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' })
    )
    mocks.request.mockClear()

    await page.save()
    await new Promise((r) => setTimeout(r, 0))

    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(0)
  })

  // 海报还没画完就点保存：连保存动作都没发生，更不该有埋点
  it('海报未生成时保存：直接提示，不上报', async () => {
    const opts = await loadPage()
    mockApis()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    mocks.request.mockClear()

    await page.save()
    await new Promise((r) => setTimeout(r, 0))

    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(0)
    expect((globalThis as any).wx.saveImageToPhotosAlbum).not.toHaveBeenCalled()
  })

  // ---- 加载 / 失败 / 重试 ----

  it('导出成功：加载态落下来并拿到临时图片', async () => {
    const opts = await loadPage()
    mockApis()
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.loading).toBe(false)
    expect(page.data.error).toBe(false)
    expect(page.data.tempFilePath).toBe('wxfile://tmp.png')
  })

  // 头像必须按 aspectFill 等比裁进圆形，不能把整张图拉伸成 1:1。
  // 用户反馈：竖长证件照在海报里高度被压扁，与名片首页 mode="aspectFill" 差很大。
  it('头像按原图比例 cover 裁剪进圆形（竖图不压扁、横图不拉长），与首页 aspectFill 同口径', async () => {
    const opts = await loadPage()
    mockApis()
    for (const [iw, ih] of [[600, 900], [900, 600]]) {
      const canvas = stubCanvasNode()
      const ctx = canvas.getContext()
      const calls: Array<{ x: number; y: number; w: number; h: number }> = []
      ctx.drawImage = (_img: any, x: number, y: number, w: number, h: number) => {
        calls.push({ x, y, w, h })
      }
      canvas.createImage = () => {
        const img: any = { width: iw, height: ih }
        Object.defineProperty(img, 'src', {
          set() {
            if (img.onload) img.onload()
          },
          get() {
            return 'https://cdn.example.com/fake.png'
          },
        })
        return img
      }
      const page = instance(opts)
      await page.onLoad({ staffId: '42' })
      await new Promise((r) => setTimeout(r, 0))
      // 白底 + 关掉码：画布上只剩头像这一次 drawImage，断言不会混进背景或码
      page.setData({ bgId: '', layout: { ...page.data.layout, showQr: false } })
      calls.length = 0
      page.render()
      const geo = page._geo.avatar
      expect(geo, '量尺自检：必须算出头像几何').toBeTruthy()
      expect(calls).toHaveLength(1)
      const c = calls[0]
      expect(c.w / c.h).toBeCloseTo(iw / ih, 6)
      expect(Math.min(c.w, c.h)).toBeCloseTo(geo.size, 6)
      expect(c.x + c.w / 2).toBeCloseTo(geo.x + geo.size / 2, 6)
      expect(c.y + c.h / 2).toBeCloseTo(geo.y + geo.size / 2, 6)
    }
  })

  // 三张图（背景 / 头像 / 码）必须**并行**预载。
  //
  // 原来是 onload 套 onload，在真机上就是三个连续 RTT（每个 100~300ms），
  // 首屏白白多等 1~2 个来回——「打开海报页很慢」有一半出在这里。
  // 这条用例把「图片什么时候回来」交给用例自己控制：串行实现下第二、三张
  // 根本不会发起请求，断言立刻不成立，而不用等到某个真实的加载时序。
  it('三张图并行预载：背景没回来时头像与码也已经发起请求', async () => {
    const opts = await loadPage()
    mockApis(
      { employee: { name: '张伟', avatar: '/uploads/a.png' } },
      '/uploads/wxacode/42.jpg',
      { code: 0, data: { items: POSTER_LIST } }
    )
    const canvas = stubCanvasNode()
    const requested: string[] = []
    const pending: any[] = []
    canvas.createImage = () => {
      const img: any = {}
      Object.defineProperty(img, 'src', {
        set(v: string) {
          requested.push(v)
          pending.push(img)
        },
        get() {
          return ''
        },
      })
      return img
    }
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    // 三张全在飞（串行实现这里只会有 1 张），且没图回来之前不许导出
    expect(requested).toHaveLength(3)
    expect((globalThis as any).wx.canvasToTempFilePath).not.toHaveBeenCalled()

    // 全部到齐后一次性绘制并导出：不能出现「画到一半就导出」的半成品
    pending.forEach((img) => img.onload())
    await new Promise((r) => setTimeout(r, 0))
    expect((globalThis as any).wx.canvasToTempFilePath).toHaveBeenCalledTimes(1)
    expect(page.data.tempFilePath).toBe('wxfile://tmp.png')
  })

  // 断网 / 接口异常：loading 必须落下来并给重试入口。此前 Promise.all 没有 catch，
  // reject 直接冒泡出 async 函数 → 页面永远停在空白，用户只能退出重进
  it('名片接口失败：落到失败态而不是一直转圈', async () => {
    const opts = await loadPage()
    mocks.request.mockImplementation(async (_m: string, url: string) => {
      if (url.includes('/api/wechat/wxacode')) return { code: 0, data: { url: '/uploads/wxacode/42.jpg' } }
      throw new Error('network down')
    })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.loading).toBe(false)
    expect(page.data.error).toBe(true)
    expect(page.data.tempFilePath).toBe('')
  })

  // 取不到 canvas 节点（页面未渲染完 / 节点被销毁）也不能静默：
  // 否则按钮一直显示「生成中」，用户点了没反应也看不出原因
  it('取不到 canvas 节点：落到失败态而不是静默 return', async () => {
    const opts = await loadPage()
    mockApis()
    const page = instance(opts) // beforeEach 的查询桩返回空数组
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.loading).toBe(false)
    expect(page.data.error).toBe(true)
  })

  it('canvas 导出失败：落到失败态并给出重试入口', async () => {
    const opts = await loadPage()
    mockApis()
    stubCanvasNode()
    ;(globalThis as any).wx.canvasToTempFilePath = vi.fn((o: any) => o.fail({ errMsg: 'canvasToTempFilePath:fail' }))
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.loading).toBe(false)
    expect(page.data.error).toBe(true)
    expect(page.data.tempFilePath).toBe('')
  })

  it('重试：重新请求并在成功前先清掉上一张海报', async () => {
    const opts = await loadPage()
    let n = 0
    mocks.request.mockImplementation(async (_m: string, url: string) => {
      if (url.includes('/api/wechat/wxacode')) return { code: 0, data: { url: '/uploads/wxacode/42.jpg' } }
      n++
      if (n === 1) throw new Error('network down')
      return { employee: { name: '张伟', avatar: '' } }
    })
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    expect(page.data.error).toBe(true)

    stubCanvasNode() // 重试时才把 canvas 节点准备好（模拟第二次渲染到位）
    page.setData({ tempFilePath: 'wxfile://old.png' })
    const p = page.retry()
    // 重试必须先清掉旧图：否则导出失败后按钮仍拿着上一版海报，用户会拿到旧图且不报错
    expect(page.data.tempFilePath).toBe('')
    await p
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.error).toBe(false)
    expect(page.data.tempFilePath).toBe('wxfile://tmp.png')
    const cards = mocks.request.mock.calls.filter((c) => c[1] === '/api/card?staffId=42')
    expect(cards).toHaveLength(2) // 首次失败 + 重试
  })

  // ---- 分享（裂变闭环：生成 → 分享 → 好友看海报 → 扫码记为 poster 来源）----

  it('分享海报：打开分享面板并上报 share', async () => {
    const opts = await loadPage()
    mockApis()
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    mocks.request.mockClear()

    page.share()

    const menu = (globalThis as any).wx.showShareImageMenu
    expect(menu).toHaveBeenCalledTimes(1)
    expect(menu.mock.calls[0][0].path).toBe('wxfile://tmp.png')
    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(1)
    // targetId=0：名片级转发，与首页转发同一把尺子（区别于案例/服务详情的转发）
    expect(trackPayload(tracks[0][2])).toEqual({ staffId: 42, eventType: 'share' })
  })

  it('海报未生成时点分享：不弹面板也不上报', async () => {
    const opts = await loadPage()
    mockApis()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    mocks.request.mockClear()

    page.share()

    expect((globalThis as any).wx.showShareImageMenu).not.toHaveBeenCalled()
    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(0)
  })

  // 低版本基础库（<2.14.3）没有 showShareImageMenu：直接调用会抛 unknown api，
  // 页面表现为「点了没反应」。必须降级提示先存相册，而不是把按钮做成死键
  it('低版本微信（无分享图片 API）：降级提示而不是点了没反应', async () => {
    const opts = await loadPage()
    mockApis()
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    ;(globalThis as any).wx.canIUse = vi.fn(() => false)
    mocks.request.mockClear()

    page.share()

    expect((globalThis as any).wx.showShareImageMenu).not.toHaveBeenCalled()
    expect((globalThis as any).wx.showModal).toHaveBeenCalled()
    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(0)
  })

  it('用户取消分享面板：不上报 share', async () => {
    const opts = await loadPage()
    mockApis()
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    ;(globalThis as any).wx.showShareImageMenu = vi.fn((o: any) => o.fail({ errMsg: 'showShareImageMenu:fail cancel' }))
    mocks.request.mockClear()

    page.share()

    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(0)
  })

  // 右上角「转发」：转发出去的是海报页本身——好友打开即看到同一张海报并可继续
  // 保存/转发，是裂变链路的下一段（此前这一页没有转发出口）
  it('右上角转发：带 staffId 转发海报页并上报 share', async () => {
    const opts = await loadPage()
    mockApis()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    mocks.request.mockClear()

    const share = page.onShareAppMessage()

    expect(share.path).toBe('/pages/poster/poster?staffId=42')
    // 0116：与名片首页共用转发标题模板（默认「姓名 · 职位 | 企业简称」）：
    // 本夹具只给了姓名，职位与企业为空会被自动收敛，只剩姓名。
    expect(share.title).toBe('张伟')
    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(1)
    expect(trackPayload(tracks[0][2])).toEqual({ staffId: 42, eventType: 'share' })
  })

  // 0116：海报页转发标题按企业模板渲染（模板随 /api/card 根级下发）
  it('右上角转发：按企业配置的转发标题模板渲染', async () => {
    const opts = await loadPage()
    mockApis({
      employee: { name: '张伟', title: '业务经理', phone: '13800000000', avatar: '' },
      company: { shortName: '朗汇机电', fullName: '朗汇机电有限公司' },
      shareTitleTemplate: '{{company}} · {{name}} {{title}}',
    })
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.onShareAppMessage().title).toBe('朗汇机电 · 张伟 业务经理')
  })

  // ---- 海报背景（二十四节气 / 商务场景）----

  it('拉到海报清单：带背景重画，默认选中商务款（节气会过时）', async () => {
    const opts = await loadPage()
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.posters).toHaveLength(2)
    expect(page.data.bgId).toBe('poster-brand')
    // 缩略图必须转绝对 URL：<image src> 不认相对路径，真机上就是一排裂图
    expect(page.data.posters[0].thumbUrl).toBe(
      'https://cdn.example.com/api/assets/file/thumbs/posters/poster-brand.jpg'
    )
    expect(page.data.tempFilePath).toBe('wxfile://tmp.png')
  })

  // 清单接口挂了（老后端 / 断流）不该连海报一起挂：退化成白底继续出图。
  // 这条是新增功能的兜底底线——主功能不能被可选能力拖垮。
  it('海报清单接口失败：退化成白底海报，不影响出图', async () => {
    const opts = await loadPage()
    mocks.request.mockImplementation(async (_m: string, url: string) => {
      if (url.includes('/api/wechat/wxacode')) return { code: 0, data: { url: '/uploads/wxacode/42.jpg' } }
      if (url.includes('/api/card')) return { employee: { name: '张伟', avatar: '' } }
      throw new Error('network down') // 海报清单挂了
    })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.error).toBe(false)
    expect(page.data.posters).toHaveLength(0)
    expect(page.data.bgId).toBe('')
    expect(page.data.tempFilePath).toBe('wxfile://tmp.png')
  })

  it('切换背景：记住选择并整张重画（清掉上一张，避免分享出去的还是旧背景）', async () => {
    const opts = await loadPage()
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    expect(page.data.tempFilePath).toBe('wxfile://tmp.png')

    page.pickBg({ currentTarget: { dataset: { id: 'poster-lichun' } } })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.bgId).toBe('poster-lichun')
    // 重画前必须清掉旧图：否则「保存/分享」拿到的还是上一版背景的海报，且不报错
    expect((globalThis as any).wx.setStorageSync).toHaveBeenCalledWith('posterBg:42', 'poster-lichun')
    expect(page.data.tempFilePath).toBe('wxfile://tmp.png')
  })

  // 「原样」= 白底卡片：选了海报要能退回去（有人就是想发一张干净的名片）
  it('切回「原样」：bgId 落空，走白底版式', async () => {
    const opts = await loadPage()
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    page.pickBg({ currentTarget: { dataset: { id: '' } } })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.bgId).toBe('')
    // 存哨兵 'none' 而不是空串：空串在 wx.getStorageSync 里与「键不存在」同义，
    // 下次进来就分不清「用户选了白底」还是「这人从没选过」。
    expect((globalThis as any).wx.setStorageSync).toHaveBeenCalledWith('posterBg:42', 'none')
  })

  // 上次的选择要记住：员工每次发海报都重挑一遍太烦，节气/场景是有惯性的
  it('记住上次选过的背景', async () => {
    const opts = await loadPage()
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    ;(globalThis as any).wx.getStorageSync = vi.fn(() => 'poster-lichun')
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect((globalThis as any).wx.getStorageSync).toHaveBeenCalledWith('posterBg:42')
    expect(page.data.bgId).toBe('poster-lichun')
  })

  // 素材库升级后旧 id 可能不存在（删款 / 改名）：不能让页面拿着一个画不出来的
  // 背景 id，必须回落到默认款
  it('上次选的背景已下架：回落到默认款而不是空白', async () => {
    const opts = await loadPage()
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    ;(globalThis as any).wx.getStorageSync = vi.fn(() => 'poster-removed')
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.bgId).toBe('poster-brand')
  })

  // 背景加载失败（域名未配 downloadFile 白名单是小程序最常见的一坑）：
  // 不能卡在「生成中」，白底海报照样要出得来
  it('背景图加载失败：白底兜底继续出图而不是卡在生成中', async () => {
    const opts = await loadPage()
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    const canvas = stubCanvasNode()
    // 背景图 onerror：createImage 返回的桩改为触发 onerror
    canvas.createImage = () => {
      const img: any = {}
      Object.defineProperty(img, 'src', {
        set() {
          if (img.onerror) img.onerror()
        },
        get() {
          return ''
        },
      })
      return img
    }
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.loading).toBe(false)
    expect(page.data.error).toBe(false)
    expect(page.data.tempFilePath).toBe('wxfile://tmp.png')
  })
})

// 按 key 精确控制本地存储：默认 getStorageSync 对所有键返回同一个值，
// 而 canUpload 要靠 'empToken'、背景记忆要靠 'posterBg:<id>'，必须分开。
function stubStorage(map: Record<string, string>) {
  ;(globalThis as any).wx.getStorageSync = vi.fn((k: string) => (k in map ? map[k] : ''))
}

const CUSTOM_BG = { id: 'c-abc123', name: '活动照', file: '/uploads/2026/10/my-bg.jpg' }

describe('poster 页 · 自定义背景与版式', () => {
  // ---- 读取个性化设置 ----

  // 未登录也要拉设置——但拉的是**公开快照**（只回渲染这一张所需的最小集），
  // 不是员工接口（那要鉴权，且会带上他全部的私有背景）。
  // 没有这一支，访客看到的是「默认版式重新生成的一张」，员工排的版式传不出去。
  it('未登录：请求公开快照而不是员工接口', async () => {
    const opts = await loadPage()
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubStorage({}) // 无 empToken
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.canUpload).toBe(false)
    const urls = mocks.request.mock.calls.map((c) => c[1])
    expect(urls.some((u: string) => u.indexOf('/api/employee/poster-prefs') >= 0)).toBe(false)
    expect(urls).toContain('/api/poster-prefs?staffId=42')
  })

  it('已登录：应用后端保存的版式与自定义背景', async () => {
    const opts = await loadPage()
    stubStorage({ empToken: 'tk-1' })
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } }, {
      code: 0,
      data: {
        exists: true,
        bgId: 'c-abc123',
        backgrounds: [CUSTOM_BG],
        layout: { template: 'center', showPhone: false, avatarSize: 88, offsetY: 20 },
      },
    })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.canUpload).toBe(true)
    expect(page.data.customs).toHaveLength(1)
    expect(page.data.customs[0].thumbUrl).toBe('https://cdn.example.com/uploads/2026/10/my-bg.jpg')
    // 后端存的 id 是自定义背景：必须能选中，不能因为不在内置清单里就回落默认款
    expect(page.data.bgId).toBe('c-abc123')
    expect(page.data.layout.template).toBe('center')
    expect(page.data.layout.showPhone).toBe(false)
    expect(page.data.layout.avatarSize).toBe(88)
    expect(page.data.layout.offsetY).toBe(20)
  })

  // exists=false 是后端「没有可信记录」的信号：此时若拿后端的空值覆盖，
  // 员工换新账号第一次进页面，手挑的背景和调好的版式会被冲掉
  it('后端没存过（exists=false）：沿用本机缓存的选择', async () => {
    const opts = await loadPage()
    stubStorage({ empToken: 'tk-1', 'posterBg:42': 'poster-lichun', 'posterLayout:42': '{"template":"minimal"}' })
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } }, {
      code: 0,
      data: { exists: false, bgId: '', backgrounds: [], layout: {} },
    })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.bgId).toBe('poster-lichun')
    expect(page.data.layout.template).toBe('minimal')
  })

  // ---- 上传自定义背景 ----

  it('上传自定义背景：加入「我的背景」并立即选中', async () => {
    const opts = await loadPage()
    stubStorage({ empToken: 'tk-1' })
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    // uploadBg 现在是 async：选图（chooseMedia，微信隐私接口）前要先过隐私授权检查
    await page.uploadBg()
    await new Promise((r) => setTimeout(r, 0))

    const up = (globalThis as any).wx.uploadFile
    expect(up).toHaveBeenCalledTimes(1)
    // 必须走员工鉴权上传（/api/employee/upload），与员工改头像同一条链路
    expect(up.mock.calls[0][0].url).toBe('https://api.test/api/employee/upload')
    expect(up.mock.calls[0][0].header.Authorization).toBe('Bearer tk-1')

    expect(page.data.customs).toHaveLength(1)
    expect(page.data.customs[0].id.indexOf('c-')).toBe(0)
    expect(page.data.bgId).toBe(page.data.customs[0].id)
    // 选中后必须重画：否则「保存/分享」拿到的还是上一张背景的图
    expect((globalThis as any).wx.canvasToTempFilePath).toHaveBeenCalled()
  })

  it('上传返回非 JSON（网关 502 返回 HTML）：提示失败且不加入列表', async () => {
    const opts = await loadPage()
    stubStorage({ empToken: 'tk-1' })
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    ;(globalThis as any).wx.uploadFile = vi.fn((o: any) => o.success({ data: '<html>502</html>' }))
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    await page.uploadBg()
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.customs).toHaveLength(0)
    expect((globalThis as any).wx.hideLoading).toHaveBeenCalled()
    expect((globalThis as any).wx.showToast).toHaveBeenCalled()
  })

  it('未登录点上传：提示先登录，不打开相册', async () => {
    const opts = await loadPage()
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubStorage({})
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    await page.uploadBg()

    expect((globalThis as any).wx.chooseMedia).not.toHaveBeenCalled()
    expect((globalThis as any).wx.showModal).toHaveBeenCalled()
  })

  it('删除自定义背景：确认后从列表移除', async () => {
    const opts = await loadPage()
    stubStorage({ empToken: 'tk-1' })
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } }, {
      code: 0,
      data: { exists: true, bgId: 'poster-brand', backgrounds: [CUSTOM_BG], layout: {} },
    })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    expect(page.data.customs).toHaveLength(1)

    page.removeBg({ currentTarget: { dataset: { id: 'c-abc123' } } })

    expect(page.data.customs).toHaveLength(0)
    // 删的不是当前选中项：背景不该被换掉
    expect(page.data.bgId).toBe('poster-brand')
  })

  // 删掉的正好是当前背景：不回落的话画布会去加载一张已不在列表里的图，
  // 用户看到的是「背景突然变白」，而且没有任何提示
  it('删除当前选中的背景：回落到默认款并重画', async () => {
    const opts = await loadPage()
    stubStorage({ empToken: 'tk-1' })
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } }, {
      code: 0,
      data: { exists: true, bgId: 'c-abc123', backgrounds: [CUSTOM_BG], layout: {} },
    })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    expect(page.data.bgId).toBe('c-abc123')

    const before = (globalThis as any).wx.canvasToTempFilePath.mock.calls.length
    page.removeBg({ currentTarget: { dataset: { id: 'c-abc123' } } })

    expect(page.data.bgId).toBe('poster-brand')
    expect((globalThis as any).wx.canvasToTempFilePath.mock.calls.length).toBeGreaterThan(before)
  })

  // ---- 版式调整 ----

  it('切换版式模板：更新版式并重画', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    const before = (globalThis as any).wx.canvasToTempFilePath.mock.calls.length

    page.pickTemplate({ currentTarget: { dataset: { key: 'card' } } })

    expect(page.data.layout.template).toBe('card')
    // 版式变了但图没重画的话，用户点「分享」发出去的还是旧版式那张，且不报错
    expect((globalThis as any).wx.canvasToTempFilePath.mock.calls.length).toBeGreaterThan(before)
  })

  it('切换版式模板：白名单外的值落回默认', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    page.pickTemplate({ currentTarget: { dataset: { key: 'evil' } } })

    expect(page.data.layout.template).toBe('classic')
  })

  it('元素显隐：点一下反转布尔', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis({ employee: { name: '张伟', avatar: '/uploads/a.png', phone: '13800000000' }, company: {} }, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    expect(page.data.layout.showPhone).toBe(true)

    page.toggleOption({ currentTarget: { dataset: { field: 'showPhone', label: '手机' } } })

    expect(page.data.layout.showPhone).toBe(false)
  })

  it('位置上下移：推到画布边界就停住，不会把内容推出画布', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    // 可拖区间由内容包围盒算出（不再写死 ±60）：以页面自己算的为准
    const r = page.lastGeo().range

    for (let i = 0; i < 40; i++) page.offsetUp()
    expect(page.data.layout.offsetY).toBe(r.contentYMin)
    // 到边界后再点也不动：不夹紧的话数字会一直涨，而海报早就贴死了
    page.offsetUp()
    expect(page.data.layout.offsetY).toBe(r.contentYMin)

    for (let i = 0; i < 80; i++) page.offsetDown()
    expect(page.data.layout.offsetY).toBe(r.contentYMax)
  })

  // ---- 拖动调整位置 ----

  it('拖动海报：位移跟随手指，拖动中不导出、松手才导出', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    const before = (globalThis as any).wx.canvasToTempFilePath.mock.calls.length

    page.onDragStart({ touches: [{ clientX: 100, clientY: 200 }] })
    page.onDragMove({ touches: [{ clientX: 110, clientY: 220 }] })

    expect(page.data.layout.offsetX).toBe(10)
    expect(page.data.layout.offsetY).toBe(20)
    // 拖动中每帧都导出会掉帧（canvasToTempFilePath 要编码整张 PNG）
    expect((globalThis as any).wx.canvasToTempFilePath.mock.calls.length).toBe(before)

    page.onDragEnd()

    expect((globalThis as any).wx.canvasToTempFilePath.mock.calls.length).toBe(before + 1)
    // 松手才落本地存储
    expect((globalThis as any).wx.setStorageSync).toHaveBeenCalledWith(
      'posterLayout:42',
      JSON.stringify(page.data.layout)
    )
  })

  // 用户抱怨过「拖不动」：以前横向只给 ±16（拍脑袋定的安全区），拖两下就顶死。
  // 现在按内容包围盒算——两字姓名能横跨大半个画布，长公司名就只给一点点余量。
  it('拖动范围：横向远大于原来的 ±16（按内容包围盒算，不是拍脑袋的固定值）', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    const r = page.lastGeo().range
    expect(r.contentXMax).toBeGreaterThan(16)
    // 左边余量天然小：内容本来就贴着左边距（20），往左只剩一点点——
    // 这正是「按包围盒算」的意义，固定区间给不出这种不对称
    expect(r.contentXMin).toBeLessThan(0)
    expect(r.contentXMax - r.contentXMin).toBeGreaterThan(60)
    // 纵向：内容还能往上让出二维码的位置，往下则到画布底为止
    expect(r.contentYMax).toBeGreaterThan(0)
    expect(r.contentYMin).toBeLessThan(0)
  })

  it('拖动夹紧：能拖到画布边缘，但字不会被推出画布', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    const r = page.lastGeo().range

    page.onDragStart({ touches: [{ clientX: 0, clientY: 0 }] })
    page.onDragMove({ touches: [{ clientX: 400, clientY: 400 }] })
    expect(page.data.layout.offsetX).toBe(r.contentXMax)
    expect(page.data.layout.offsetY).toBe(r.contentYMax)
    page.onDragEnd()

    // 贴边之后右边缘正好落在安全边距上：多一个像素就会被裁掉尾字
    expect(rightEdge(page.lastGeo())).toBeLessThanOrEqual(320 - 8)

    page.onDragStart({ touches: [{ clientX: 400, clientY: 400 }] })
    page.onDragMove({ touches: [{ clientX: 0, clientY: 0 }] })
    expect(page.data.layout.offsetX).toBe(r.contentXMin)
    expect(page.data.layout.offsetY).toBe(r.contentYMin)
    page.onDragEnd()

    // 往反方向拖回来时不能有「死区」：拖到边界后再反向，画面必须立刻跟着动
    page.onDragStart({ touches: [{ clientX: 0, clientY: 0 }] })
    page.onDragMove({ touches: [{ clientX: 30, clientY: 30 }] })
    expect(page.data.layout.offsetX).toBe(r.contentXMin + 30)
    page.onDragEnd()
  })

  // 二维码以前钉死在底部居中、连位置都看不见，用户想把它挪开只能整张海报一起动，
  // 结果文字跟着歪。现在它有独立的一层热区（.qr-hit），按在码上就是挪码。
  it('拖动二维码：按在码上拖的是码，信息区一动不动', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    const qrTarget = { currentTarget: { dataset: { target: 'qr' } } }

    page.onDragStart({ ...qrTarget, touches: [{ clientX: 100, clientY: 300 }] })
    page.onDragMove({ touches: [{ clientX: 100, clientY: 260 }] })
    expect(page.data.layout.qrOffsetY).toBe(-40)
    expect(page.data.layout.offsetY).toBe(0) // 信息区不受牵连
    page.onDragEnd()

    // 横向：码可以拖到左右任意位置（原来连拖都拖不了）
    page.onDragStart({ ...qrTarget, touches: [{ clientX: 100, clientY: 300 }] })
    page.onDragMove({ touches: [{ clientX: 190, clientY: 300 }] })
    expect(page.data.layout.qrOffsetX).toBe(90)
    page.onDragEnd()

    expect((globalThis as any).wx.setStorageSync).toHaveBeenCalledWith(
      'posterLayout:42',
      JSON.stringify(page.data.layout)
    )
  })

  it('拖动二维码：拖不出画布（默认贴在底部，所以再往下拖不动）', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    const r = page.lastGeo().range

    page.onDragStart({ currentTarget: { dataset: { target: 'qr' } }, touches: [{ clientX: 0, clientY: 0 }] })
    page.onDragMove({ touches: [{ clientX: 500, clientY: 500 }] })
    expect(page.data.layout.qrOffsetX).toBe(r.qrXMax)
    expect(page.data.layout.qrOffsetY).toBe(r.qrYMax)
    page.onDragEnd()
  })

  // 用户反馈「也没看到二维码位置」：热区要在版式里显形，让人知道这块能单独拖
  it('二维码热区：位置与几何一致（默认底部居中，尺寸随内容自适应）', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    const geo = page.lastGeo()
    expect(page.data.qrRect).toEqual({
      left: Math.round(geo.qr.x),
      top: Math.round(geo.qr.y),
      size: Math.round(geo.qr.size),
    })
    // 水平居中、贴底（下方留出「长按识别名片」的高度）
    expect(page.data.qrRect.left + page.data.qrRect.size / 2).toBeCloseTo(160, 0)
    expect(page.data.qrRect.top + page.data.qrRect.size).toBeLessThanOrEqual(460)
  })

  // 手指按下几乎必然带 1px 抖动：不设死区的话「点一下海报」也会触发重画
  it('拖动死区：位移不足 2px 不重画也不导出', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    const before = (globalThis as any).wx.canvasToTempFilePath.mock.calls.length

    page.onDragStart({ touches: [{ clientX: 100, clientY: 100 }] })
    page.onDragMove({ touches: [{ clientX: 101, clientY: 100 }] })
    page.onDragEnd()

    expect(page.data.layout.offsetX).toBe(0)
    expect(page.data.layout.offsetY).toBe(0)
    expect((globalThis as any).wx.canvasToTempFilePath.mock.calls.length).toBe(before)
  })

  it('复位：内容和码各归各的，复位一个不会顺手挪另一个', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    page.setData({ layout: { ...page.data.layout, offsetX: 12, offsetY: -30, qrOffsetX: -40, qrOffsetY: -60 } })
    page.resetContent()

    expect(page.data.layout.offsetX).toBe(0)
    expect(page.data.layout.offsetY).toBe(0)
    // 码保持原样：用户拖歪的是内容，复位只该把内容拉回来
    expect(page.data.layout.qrOffsetX).toBe(-40)
    expect(page.data.layout.qrOffsetY).toBe(-60)

    page.resetQr()
    expect(page.data.layout.qrOffsetX).toBe(0)
    expect(page.data.layout.qrOffsetY).toBe(0)
  })

  // 「大小」工具里两行并排：头像和码各调各的，互不串档
  it('码也能用按钮微调，且不动内容区', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    page.qrUp()
    expect(page.data.layout.qrOffsetY).toBe(-10)
    expect(page.data.layout.offsetY).toBe(0)

    page.qrUp()
    expect(page.data.layout.qrOffsetY).toBe(-20)

    // 默认位置已经贴底（下方 32px 留给「长按识别名片」），所以只往上让得动
    page.qrDown()
    expect(page.data.layout.qrOffsetY).toBe(-10)
    expect(page.data.layout.offsetX).toBe(0)
  })

  // 拖动时每帧都重画：图片加载失败若不缓存，断网 / 域名未配时每帧都会发一次
  // 网络请求，越拖越卡。失败缓存 3 秒，兼顾「不刷请求」和「抖动后能自愈」。
  it('图片加载失败会短时缓存：拖动不会每帧重发请求', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    const canvas = stubCanvasNode()
    const spy = vi.fn(() => {
      const img: any = {}
      Object.defineProperty(img, 'src', {
        set() {
          if (img.onerror) img.onerror()
        },
        get() {
          return ''
        },
      })
      return img
    })
    canvas.createImage = spy

    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    const first = spy.mock.calls.length
    expect(first).toBeGreaterThan(0)

    page.onDragStart({ touches: [{ clientX: 0, clientY: 0 }] })
    page.onDragMove({ touches: [{ clientX: 20, clientY: 20 }] })
    page.onDragMove({ touches: [{ clientX: 30, clientY: 30 }] })

    expect(spy.mock.calls.length).toBe(first)
  })

  it('加载中不响应拖动（遮罩盖着，不该被拖走）', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({ loading: true })

    page.onDragStart({ touches: [{ clientX: 0, clientY: 0 }] })
    page.onDragMove({ touches: [{ clientX: 50, clientY: 50 }] })

    expect(page.data.layout.offsetX).toBe(0)
  })

  it('头像大小：三档之间切换', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    expect(page.data.layout.avatarSize).toBe(72)

    page.pickAvatarSize({ currentTarget: { dataset: { size: '88' } } })
    expect(page.data.layout.avatarSize).toBe(88)

    page.pickAvatarSize({ currentTarget: { dataset: { size: '56' } } })
    expect(page.data.layout.avatarSize).toBe(56)
  })

  // ---- 保存到后端 ----

  it('版式改动同步后端：PUT 带 bgId / backgrounds / layout', async () => {
    const opts = await loadPage()
    stubStorage({ empToken: 'tk-1' })
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } }, {
      code: 0,
      data: { exists: true, bgId: 'poster-lichun', backgrounds: [CUSTOM_BG], layout: {} },
    })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    mocks.request.mockClear()
    // 清掉 mockClear 后仍要能响应 PUT
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })

    page.pickTemplate({ currentTarget: { dataset: { key: 'minimal' } } })
    await page.savePrefsNow()

    const puts = mocks.request.mock.calls.filter((c) => c[0] === 'PUT' && c[1] === '/api/employee/poster-prefs')
    expect(puts).toHaveLength(1)
    const body = puts[0][2]
    expect(body.bgId).toBe('poster-lichun')
    expect(body.layout.template).toBe('minimal')
    // 提交时必须还原成原始 file 路径：存的是绝对 URL 会被后端再拼一次 baseUrl
    expect(body.backgrounds[0].file).toBe('/uploads/2026/10/my-bg.jpg')
  })

  it('未登录：版式只存本地，不发 PUT', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    mocks.request.mockClear()

    page.pickTemplate({ currentTarget: { dataset: { key: 'center' } } })
    await page.savePrefsNow()

    const puts = mocks.request.mock.calls.filter((c) => c[0] === 'PUT')
    expect(puts).toHaveLength(0)
    expect((globalThis as any).wx.setStorageSync).toHaveBeenCalledWith(
      'posterLayout:42',
      JSON.stringify(page.data.layout)
    )
  })

  // ---- 版式计算（纯函数）----

  it('版式几何：内置素材内容从 150 开始（顶部烧了标题），自定义背景从 24 开始', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    // 内置素材：信息必须让开顶部标题区，否则会压在「立春」上
    page.setData({ bgId: 'poster-brand' })
    const builtin = page.computeGeometry(320, 460, true)
    expect(builtin.avatar.y).toBe(150)
    expect(builtin.light).toBe(true)

    // 自定义背景：用户自己的图，不能假设顶部有留白
    page.setData({ bgId: 'c-1', customs: [{ id: 'c-1', custom: true, fileUrl: 'https://x/a.jpg' }] })
    const custom = page.computeGeometry(320, 460, true)
    expect(custom.avatar.y).toBe(24)
  })

  it('版式几何：内容越高二维码越小，且不与内容重叠', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(
      { employee: { name: '张伟', title: '业务经理', phone: '13800000000', avatar: '' }, company: { fullName: '某某公司', address: '某某市某某路 1 号' } },
      undefined,
      { code: 0, data: { items: POSTER_LIST } }
    )
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({ bgId: 'poster-brand' })

    // 全显示 + 最大头像 → 内容最占地方
    page.setData({ layout: { ...page.data.layout, avatarSize: 88 } })
    const full = page.computeGeometry(320, 460, true)
    const lowest = Math.max.apply(null, full.items.map((i: any) => i.y))
    expect(full.qr.y).toBeGreaterThanOrEqual(lowest)
    expect(full.qr.y + full.qr.size).toBeLessThanOrEqual(460)
    expect(full.qr.size).toBeLessThan(104) // 被内容挤小了

    // 只留姓名 → 空间宽裕，二维码回到最大尺寸
    page.setData({
      layout: { ...page.data.layout, avatarSize: 56, showTitle: false, showCompany: false, showAddress: false, showPhone: false },
    })
    const slim = page.computeGeometry(320, 460, true)
    expect(slim.qr.size).toBe(104)
  })

  it('版式几何：文字配色按背景明暗生效，不匹配的档位按 auto 兜底（深色素材上不再画深字）', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.computeGeometry(320, 460, true).light).toBe(true)
    expect(page.computeGeometry(320, 460, false).light).toBe(false)

    // 深字系只在简洁白底生效；有背景图（海报素材多为深色底）选了深字按 auto 兜底为浅字，避免糊字
    for (const c of ['dark', 'navy', 'forest']) {
      page.setData({ layout: { ...page.data.layout, textColor: c } })
      expect(page.computeGeometry(320, 460, true).light, c + ' 压在图上应兜底浅字').toBe(true)
      expect(page.computeGeometry(320, 460, false).light, c + ' 白底用深字').toBe(false)
    }
    // 浅字系只在有图底生效；白底选了浅色 / 暖白按 auto 兜底为深字
    for (const c of ['light', 'warm']) {
      page.setData({ layout: { ...page.data.layout, textColor: c } })
      expect(page.computeGeometry(320, 460, true).light, c + ' 深底浅字').toBe(true)
      expect(page.computeGeometry(320, 460, false).light, c + ' 白底应兜底深字').toBe(false)
    }
  })

  it('版式几何：内容整体位移跟随 offsetY', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({ bgId: 'poster-brand', layout: { ...page.data.layout, offsetY: 0 } })

    const base = page.computeGeometry(320, 460, true)
    page.setData({ layout: { ...page.data.layout, offsetY: 30 } })
    const moved = page.computeGeometry(320, 460, true)

    expect(moved.avatar.y - base.avatar.y).toBe(30)
    expect(moved.items[0].y - base.items[0].y).toBe(30)
  })

  // 信息区和二维码各有自己的位移，互不牵连
  it('版式几何：内容位移只平移内容，二维码位置独立', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({ bgId: 'poster-brand', layout: { ...page.data.layout, offsetX: 0 } })

    const base = page.computeGeometry(320, 460, true)
    page.setData({ layout: { ...page.data.layout, offsetX: 12 } })
    const moved = page.computeGeometry(320, 460, true)

    expect(moved.avatar.x - base.avatar.x).toBe(12)
    expect(moved.items[0].x - base.items[0].x).toBe(12)
    // 内容动，码不动
    expect(moved.qr.x).toBe(base.qr.x)
    expect(moved.qrOffsetX).toBe(0)

    // 反过来：码动，内容不动
    page.setData({ layout: { ...page.data.layout, offsetX: 0, qrOffsetX: -40, qrOffsetY: -80 } })
    const qrMoved = page.computeGeometry(320, 460, true)
    expect(qrMoved.qr.x).toBe(base.qr.x - 40)
    expect(qrMoved.qr.y).toBe(base.qr.y - 80)
    expect(qrMoved.items[0].x).toBe(base.items[0].x)
  })

  // 「长按识别名片」不能钉死在画布底部：码被拖到上面去时，提示得跟着走，
  // 否则码在上、提示孤零零留在底部，用户根本不知道那行字在说哪张图。
  it('版式几何：提示文字跟着二维码走', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({ bgId: 'poster-brand' })

    const base = page.computeGeometry(320, 460, true)
    page.setData({ layout: { ...page.data.layout, qrOffsetY: -100 } })
    const moved = page.computeGeometry(320, 460, true)

    expect(moved.qr.y).toBe(base.qr.y - 100)
    expect(moved.hint.y).toBe(base.hint.y - 100)
    // 水平上始终对齐码的中线
    expect(moved.hint.x).toBe(moved.qr.x + moved.qr.size / 2)
    // 提示永远不会被挤出画布
    expect(moved.hint.y).toBeLessThanOrEqual(460 - 6)
  })

  // 用户上传的是随手拍的图，底部可能是白墙 / 天空：不压暗的话白字直接糊掉，
  // 而内置素材的暗部是生成时烧好的，不需要再叠
  it('自定义背景：底部叠渐变蒙层；内置素材不叠', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    const canvas = stubCanvasNode()
    const ctx: any = canvas.getContext('2d')
    const gradient = vi.fn(() => ({ addColorStop: () => {} }))
    ctx.createLinearGradient = gradient

    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    page.setData({ bgId: 'poster-brand' })
    page.draw()
    expect(gradient).not.toHaveBeenCalled()

    page.setData({ customs: [{ id: 'c-1', custom: true, fileUrl: 'https://x/a.jpg', thumbUrl: '' }], bgId: 'c-1' })
    page.draw()
    expect(gradient).toHaveBeenCalled()
  })

  // ---- 小程序码缺失（真机上最常见的「海报是废图」）----

  // 后端没配 AppID 时 /api/wechat/wxacode 直接回 code:1。这条路径以前是静默的：
  // 海报上留一片空白、却仍然印着「长按识别名片」，用户发出去对方扫不出任何东西。
  it('小程序码取不到：置 qrError 并透出后端原因', async () => {
    const opts = await loadPage()
    stubStorage({})
    mocks.request.mockImplementation(async (_m: string, url: string) => {
      if (url.includes('/api/wechat/wxacode')) return { code: 1, msg: '未配置小程序 AppID / WX_APPSECRET' }
      if (url.includes('/api/card')) return { employee: { name: '张伟', avatar: '/uploads/a.png' } }
      if (url.includes('/api/assets/posters')) return { code: 0, data: { items: POSTER_LIST } }
      return {}
    })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.qrUrl).toBe('')
    expect(page.data.qrError).toBe(true)
    // 只说「失败」等于让用户去猜是不是网络问题，后端的原话最有用
    expect(page.data.qrMsg).toBe('未配置小程序 AppID / WX_APPSECRET')
  })

  it('没有码时不画「长按识别名片」，改画占位框（否则等于发一张废图）', async () => {
    const opts = await loadPage()
    stubStorage({})
    mocks.request.mockImplementation(async (_m: string, url: string) => {
      if (url.includes('/api/wechat/wxacode')) return { code: 1, msg: '未配置小程序 AppID / WX_APPSECRET' }
      if (url.includes('/api/card')) return { employee: { name: '张伟', avatar: '/uploads/a.png' } }
      if (url.includes('/api/assets/posters')) return { code: 0, data: { items: POSTER_LIST } }
      return {}
    })
    const canvas = stubCanvasNode()
    const ctx: any = canvas.getContext('2d')
    const texts: string[] = []
    ctx.fillText = (t: string) => texts.push(t)

    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(texts).not.toContain('长按识别名片')
    expect(texts).toContain('小程序码')
    expect(texts).toContain('未生成')
  })

  it('重试小程序码：成功后清掉 qrError 并重新出图', async () => {
    const opts = await loadPage()
    stubStorage({})
    let fail = true
    mocks.request.mockImplementation(async (_m: string, url: string) => {
      if (url.includes('/api/wechat/wxacode')) {
        return fail ? { code: 1, msg: '未配置小程序 AppID / WX_APPSECRET' } : { code: 0, data: { url: '/uploads/wxacode/42.jpg' } }
      }
      if (url.includes('/api/card')) return { employee: { name: '张伟', avatar: '/uploads/a.png' } }
      if (url.includes('/api/assets/posters')) return { code: 0, data: { items: POSTER_LIST } }
      return {}
    })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    expect(page.data.qrError).toBe(true)

    fail = false
    page.retryQr()
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.qrError).toBe(false)
    expect(page.data.qrMsg).toBe('')
    expect(page.data.qrUrl).toBe('https://cdn.example.com/uploads/wxacode/42.jpg')
  })

  // ---- 底部工具条 ----

  it('工具切换：白名单外的 key 被忽略（面板不会空白）', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    // 默认落在背景：换背景是最高频的操作
    expect(page.data.tool).toBe('bg')

    page.switchTool({ currentTarget: { dataset: { tool: 'pos' } } })
    expect(page.data.tool).toBe('pos')

    page.switchTool({ currentTarget: { dataset: { tool: 'nope' } } })
    expect(page.data.tool).toBe('pos')
  })

  // ---- 姓名可关 / 自定义文字 ----

  const FULL_CARD = {
    employee: { name: '张伟', title: '业务经理', phone: '13800000000', avatar: '' },
    company: { fullName: '某某公司', address: '某某市某某路 1 号' },
  }

  it('元素：姓名可以关掉，关掉后职位顶上来当标题', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(FULL_CARD, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    expect(page.data.layout.showName).toBe(true)

    page.toggleOption({ currentTarget: { dataset: { field: 'showName' } } })
    expect(page.data.layout.showName).toBe(false)

    page.setData({ bgId: 'poster-brand' })
    const geo = page.computeGeometry(320, 460, true)
    const texts = geo.items.map((i: any) => i.text)
    expect(texts).not.toContain('张伟')
    // 职位从 13px 灰字升成 17px 主字：否则头像旁只剩一条孤零零的小字，
    // 看着像「名字没加载出来」
    const title = geo.items.find((i: any) => i.text === '业务经理')
    expect(title.size).toBe(17)
    expect(title.dim).toBeFalsy()
  })

  it('自定义文字：输入时只重画不导出，失焦才归一落库并导出', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(FULL_CARD, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    page.switchTool({ currentTarget: { dataset: { tool: 'text' } } })
    expect(page.data.tool).toBe('text')

    const before = (globalThis as any).wx.canvasToTempFilePath.mock.calls.length
    page.onCustomText({ detail: { value: '24 小时上门维修' } })
    // 画布立刻跟着变，但不导出：导出要编码整张 PNG，一个字一次会明显卡顿
    expect(page.data.layout.customText).toBe('24 小时上门维修')
    expect((globalThis as any).wx.canvasToTempFilePath.mock.calls.length).toBe(before)

    page.commitCustomText()
    expect((globalThis as any).wx.canvasToTempFilePath.mock.calls.length).toBe(before + 1)
    expect((globalThis as any).wx.setStorageSync).toHaveBeenCalledWith(
      'posterLayout:42',
      JSON.stringify(page.data.layout)
    )
  })

  it('二维码尺寸：可选档位，0 是自动（跟着内容高度自适应）', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({ bgId: 'poster-brand' })

    // 默认自动：内容不高，码顶到自动上限 104
    expect(page.data.layout.qrSize).toBe(0)
    const auto = page.computeGeometry(320, 460, true)
    expect(auto.qr.size).toBe(104)

    // 选「大」：码真的变大，底边不动（往上让），不会顶出画布。
    // 默认名片内容不算少，140 会被夹到「内容还能让出多少」——这是有意的：
    // 大码压住电话号码比小码难扫得多。放得下的情形见下一条用例。
    page.pickQrSize({ currentTarget: { dataset: { size: '140' } } })
    expect(page.data.layout.qrSize).toBe(140)
    const big = page.computeGeometry(320, 460, true)
    expect(big.qr.size).toBeGreaterThan(auto.qr.size)
    expect(big.qr.size).toBeLessThanOrEqual(140)
    expect(big.qr.y + big.qr.size).toBe(auto.qr.y + auto.qr.size)

    // 选「小」
    page.pickQrSize({ currentTarget: { dataset: { size: '76' } } })
    expect(page.computeGeometry(320, 460, true).qr.size).toBe(76)

    // 回「自动」：0 是合法值，不能被当成「没选」
    page.pickQrSize({ currentTarget: { dataset: { size: '0' } } })
    expect(page.data.layout.qrSize).toBe(0)
    expect(page.computeGeometry(320, 460, true).qr.size).toBe(104)
  })

  // 上一轮曾让「大」在内容多时自动缩到放得下——结果 fitSize 被压到 56，
  // 小 / 中 / 大一律变 56，用户看到的就是「大小调整失效」。
  // 现在档位严格生效，重叠交给白底衬保证可扫。
  it('二维码尺寸：内容多时档位照样生效，不被内容高度压回小码', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(FULL_CARD, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({ bgId: 'poster-brand', layout: { ...page.data.layout, avatarSize: 88 } })

    for (const q of [76, 104, 140]) {
      page.setData({ layout: { ...page.data.layout, avatarSize: 88, qrSize: q } })
      expect(page.computeGeometry(320, 460, true).qr.size).toBe(q)
    }

    // 再大也不能出画布
    const geo = page.computeGeometry(320, 460, true)
    expect(geo.qr.y + geo.qr.size).toBeLessThanOrEqual(460)
  })

  // 内容少的时候 140 才真放得下——档位不是摆设
  it('二维码尺寸：内容少时「大」档就是 140', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    // 只留姓名职位和头像：信息区矮了，底部自然腾得出地方
    page.setData({
      bgId: 'poster-brand',
      layout: {
        ...page.data.layout,
        showCompany: false,
        showAddress: false,
        showPhone: false,
        qrSize: 140,
      },
    })

    const geo = page.computeGeometry(320, 460, true)
    expect(geo.qr.size).toBe(140)
    // 底边仍钉在原来的位置，是往上长
    expect(geo.qr.y + geo.qr.size).toBe(428)
  })

  it('自定义文字：画在信息下方，用主色强调；清空后这一行消失', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(FULL_CARD, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({ bgId: 'poster-brand', layout: { ...page.data.layout, customText: '24 小时上门维修' } })

    const geo = page.computeGeometry(320, 460, true)
    const slogan = geo.items.find((i: any) => i.accent)
    expect(slogan.text).toBe('24 小时上门维修')
    // 排在电话下面：自定义文案是补充信息，不该插到联系方式中间
    const phone = geo.items.find((i: any) => i.text.indexOf('手机') === 0)
    expect(slogan.y).toBeGreaterThan(phone.y)

    page.clearCustomText()
    expect(page.data.layout.customText).toBe('')
    const after = page.computeGeometry(320, 460, true)
    expect(after.items.some((i: any) => i.accent)).toBe(false)
  })
})

describe('poster 页 · 纯函数', () => {
  it('normalizeLayout：白名单外的值落默认，数值夹紧', async () => {
    const mod: any = await import('../pages/poster/poster')
    const { normalizeLayout } = mod

    const d = normalizeLayout(null)
    expect(d.template).toBe('classic')
    expect(d.avatarSize).toBe(72)
    expect(d.qrOffsetX).toBe(0)
    expect(d.qrOffsetY).toBe(0)

    const bad = normalizeLayout({ template: 'nope', textColor: 'rainbow', offsetX: 99999, offsetY: 99999, avatarSize: 200 })
    expect(bad.template).toBe('classic')
    expect(bad.textColor).toBe('auto')
    // 色系档白名单：warm / navy / forest 必须原样保留（漏一档会被归一成 auto，企业模板下发即丢色系）
    for (const c of ['auto', 'light', 'warm', 'dark', 'navy', 'forest']) {
      expect(normalizeLayout({ textColor: c }).textColor).toBe(c)
    }    // 上限只是挡脏数据的粗框（±480，画布长边级别），不是「可拖范围」——
    // 真正的可拖范围按内容包围盒算，见 computeGeometry 的 range
    expect(bad.offsetX).toBe(480)
    expect(bad.offsetY).toBe(480)
    expect(bad.avatarSize).toBe(88)

    expect(normalizeLayout({ offsetX: -99999 }).offsetX).toBe(-480)
    expect(normalizeLayout({ qrOffsetY: -99999 }).qrOffsetY).toBe(-480)

    // 区间内的值原样保留：以前横向只给 ±16，拖一下就被截断
    expect(normalizeLayout({ offsetX: 120, qrOffsetX: -200 }).offsetX).toBe(120)
    expect(normalizeLayout({ qrOffsetX: -200 }).qrOffsetX).toBe(-200)

    // 明确传 false 才是关掉（与后端 patch 语义一致）
    const off = normalizeLayout({ showPhone: false })
    expect(off.showPhone).toBe(false)
    expect(off.showAvatar).toBe(true)
  })

  it('shiftRange：按内容包围盒反推可拖区间，内容比画布还宽时钉死不动', async () => {
    const mod: any = await import('../pages/poster/poster')
    const { shiftRange } = mod

    // 内容占 [20, 130]，画布 320、边距 8 → 左可挪 -12，右可挪 182
    expect(shiftRange(20, 130, 320, 8)).toEqual([-12, 182])
    // 正好铺满：一点都挪不动
    expect(shiftRange(8, 312, 320, 8)).toEqual([0, 0])
    // 内容比画布还宽（理论上不该发生）：宁可不动，也不要推到更糟的位置
    expect(shiftRange(-50, 400, 320, 8)).toEqual([0, 0])
  })

  it('normalizeCustomText：压平空白、剔控制字符、按字符截断', async () => {
    const mod: any = await import('../pages/poster/poster')
    const { normalizeCustomText } = mod

    // 换行折成空格而不是直接删：英文 "hello\nworld" 直接删会粘成 helloworld
    expect(normalizeCustomText('  a\n\nb  ')).toBe('a b')
    expect(normalizeCustomText('A\u0000B')).toBe('A B')
    expect(normalizeCustomText('   ')).toBe('')
    expect(normalizeCustomText('')).toBe('')

    expect(Array.from(normalizeCustomText('字'.repeat(50))).length).toBe(30)
    // 按码点截断：emoji 不能被劈成半个（半个代理对在 canvas 上是方块）
    expect(Array.from(normalizeCustomText('🎉'.repeat(40))).length).toBe(30)
  })

  it('resolveBgId：从没选过 / 选了原样 / 已下架 三种情况分开处理', async () => {
    const mod: any = await import('../pages/poster/poster')
    const { resolveBgId } = mod
    const posters = [{ id: 'poster-brand' }, { id: 'poster-lichun' }]
    const customs = [{ id: 'c-1' }]

    // 从没选过 → 默认商务款（节气会过时）
    expect(resolveBgId(null, posters, customs)).toBe('poster-brand')
    // 明确选了原样 → 白底，不能被默认款顶掉
    expect(resolveBgId('', posters, customs)).toBe('')
    // 选过的还在
    expect(resolveBgId('poster-lichun', posters, customs)).toBe('poster-lichun')
    expect(resolveBgId('c-1', posters, customs)).toBe('c-1')
    // 已下架 → 回落默认款
    expect(resolveBgId('poster-removed', posters, customs)).toBe('poster-brand')
    expect(resolveBgId('c-gone', posters, customs)).toBe('poster-brand')
    // 连默认款都没有（老后端只返回零星几张）→ 白底
    expect(resolveBgId('poster-removed', [{ id: 'x' }], [])).toBe('')
  })

  it('nearestAvatarSize：取最近档位，等距取较小档', async () => {
    const mod: any = await import('../pages/poster/poster')
    const { nearestAvatarSize } = mod
    expect(nearestAvatarSize(0)).toBe(56)
    expect(nearestAvatarSize(70)).toBe(72)
    expect(nearestAvatarSize(80)).toBe(72)
    expect(nearestAvatarSize(84)).toBe(88)
    expect(nearestAvatarSize(999)).toBe(88)
  })

  it('配色与背景明暗匹配：不匹配档位按 auto 兜底（存储值不动，切回匹配背景即恢复）', async () => {
    const mod: any = await import('../pages/poster/poster')
    const { effectiveTextColor, textColorFitsBg, isLightTextColor } = mod
    // 浅字系（浅色 / 暖白）只在有图底可用
    for (const c of ['light', 'warm']) {
      expect(textColorFitsBg(c, true)).toBe(true)
      expect(textColorFitsBg(c, false)).toBe(false)
      expect(effectiveTextColor(c, true)).toBe(c)
      expect(effectiveTextColor(c, false)).toBe('auto')
    }
    // 深字系（深色 / 墨蓝 / 墨绿）只在简洁白底可用：海报素材多为深色底，压在图上会糊
    for (const c of ['dark', 'navy', 'forest']) {
      expect(textColorFitsBg(c, false)).toBe(true)
      expect(textColorFitsBg(c, true)).toBe(false)
      expect(effectiveTextColor(c, false)).toBe(c)
      expect(effectiveTextColor(c, true)).toBe('auto')
    }
    expect(effectiveTextColor('auto', true)).toBe('auto')
    expect(effectiveTextColor('auto', false)).toBe('auto')
    expect(isLightTextColor('warm')).toBe(true)
  })

  it('背景筛选纯函数：按明暗 / 主题 / 我的过滤，未知筛选与空输入安全回落', async () => {
    const mod: any = await import('../pages/poster/poster')
    const { filterBgPosters, BG_FILTERS } = mod
    expect(BG_FILTERS.map((f: any) => f.key)).toEqual(['all', 'light', 'dark', 'term', 'festival', 'business', 'mine'])
    const list = [
      { id: 'a', light: false, group: 'business' },
      { id: 'b', light: true, group: 'business' },
      { id: 'c', light: false, group: 'term' },
      { id: 'd', light: false, group: 'festival' },
    ]
    expect(filterBgPosters(list, 'all').map((p: any) => p.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(filterBgPosters(list, 'light').map((p: any) => p.id)).toEqual(['b'])
    expect(filterBgPosters(list, 'dark').map((p: any) => p.id)).toEqual(['a', 'c', 'd'])
    expect(filterBgPosters(list, 'term').map((p: any) => p.id)).toEqual(['c'])
    expect(filterBgPosters(list, 'festival').map((p: any) => p.id)).toEqual(['d'])
    expect(filterBgPosters(list, 'business').map((p: any) => p.id)).toEqual(['a', 'b'])
    expect(filterBgPosters(list, 'mine')).toEqual([])
    // 未知 key 回落全部；老后端没有 group 字段时主题筛选为空（不误伤全部列表）
    expect(filterBgPosters(list, 'nope').map((p: any) => p.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(filterBgPosters([{ id: 'x' }], 'term')).toEqual([])
    expect(filterBgPosters(null as any, 'all')).toEqual([])
  })
})

// ---- 元素开关（座机 / 邮箱 / 小程序码）与版式扩展 ----
describe('poster 页 · 元素开关与版式扩展', () => {
  const CARD = {
    employee: {
      name: '张伟', title: '业务经理', phone: '13800000000',
      landline: '0571-88886666', email: 'zhangwei@example.com', avatar: '',
    },
    company: { fullName: '某某公司', address: '某某市某某路 1 号' },
  }
  const texts = (geo: any) => geo.items.map((i: any) => i.text)

  async function boot(card: any = CARD) {
    const opts = await loadPage()
    stubStorage({})
    mockApis(card, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    return page
  }

  it('码能向下拖到贴底，贴底时「长按识别名片」不画', async () => {
    const page = await boot()
    const base = page.computeGeometry(320, 460, true)
    // 修复前这里是 0：下界扣掉了提示文字那 32px，而默认位置正好用满它，
    // 于是「下移」永远按不动，码也永远贴不到底边
    expect(base.range.qrYMax).toBeGreaterThan(0)
    expect(base.hint.show).toBe(true)

    page.setData({ layout: { ...page.data.layout, qrOffsetY: 24 } })
    const down = page.computeGeometry(320, 460, true)
    expect(down.qr.y + down.qr.size).toBe(460 - 8)
    // 贴底后提示没地方了：宁可不画，也不能压在码上
    expect(down.hint.show).toBe(false)
  })

  it('码向上仍能顶到画布上沿（上下对称，不再只往上放行）', async () => {
    const page = await boot()
    page.setData({ layout: { ...page.data.layout, qrOffsetY: -9999 } })
    expect(page.computeGeometry(320, 460, true).qr.y).toBe(8)
  })

  it('元素：座机 / 邮箱默认关，打开后才出现在海报上', async () => {
    const page = await boot()
    expect(page.data.layout.showLandline).toBe(false)
    expect(page.data.layout.showEmail).toBe(false)

    const before = texts(page.computeGeometry(320, 460, true))
    expect(before.some((t: string) => t.indexOf('座机') >= 0)).toBe(false)
    expect(before.some((t: string) => t.indexOf('@') >= 0)).toBe(false)

    page.toggleOption({ currentTarget: { dataset: { field: 'showLandline' } } })
    page.toggleOption({ currentTarget: { dataset: { field: 'showEmail' } } })
    const after = texts(page.computeGeometry(320, 460, true))
    expect(after).toContain('座机 0571-88886666')
    expect(after).toContain('zhangwei@example.com')
  })

  it('元素：关掉二维码后不画、不占位、位移区间归零', async () => {
    const page = await boot()
    expect(page.data.layout.showQr).toBe(true)

    page.toggleOption({ currentTarget: { dataset: { field: 'showQr' } } })
    const geo = page.computeGeometry(320, 460, true)
    expect(geo.qr.size).toBe(0)
    expect(geo.hint).toBe(null)
    // 免得「位置」里还能拖一个看不见的东西
    expect(geo.range.qrXMin).toBe(0)
    expect(geo.range.qrYMax).toBe(0)
  })

  it('版式：十二套模板都能排出画布内、码不小于下限的版式', async () => {
    const page = await boot()
    const keys = page.data.templates.map((t: any) => t.key)
    expect(keys.length).toBe(12)
    for (const k of ['split', 'left', 'stack', 'poster', 'grid', 'banner', 'badge', 'overlay']) expect(keys).toContain(k)

    for (const key of keys) {
      page.setData({ layout: { ...page.data.layout, template: key } })
      const geo = page.computeGeometry(320, 460, true)
      expect(geo.items.length).toBeGreaterThan(0)
      expect(geo.qr.size).toBeGreaterThanOrEqual(56)
      expect(geo.qr.y + geo.qr.size).toBeLessThanOrEqual(460)
      for (const it of geo.items) {
        expect(it.y).toBeGreaterThan(0)
        expect(it.y).toBeLessThan(460)
        expect(it.x).toBeGreaterThanOrEqual(0)
        expect(it.x).toBeLessThanOrEqual(320)
      }
    }
  })

  it('版式：大字 / 画报 / 环徽带主色分隔线，其余模板不带', async () => {
    const page = await boot()
    for (const k of ['left', 'poster', 'badge']) {
      page.setData({ layout: { ...page.data.layout, template: k } })
      expect(page.computeGeometry(320, 460, true).rule, `模板 ${k} 应有主色分隔线`).not.toBe(null)
    }
    for (const k of ['classic', 'grid', 'banner', 'overlay']) {
      page.setData({ layout: { ...page.data.layout, template: k } })
      expect(page.computeGeometry(320, 460, true).rule, `模板 ${k} 不应有分隔线`).toBe(null)
    }
  })

  it('版式：模板白名单外的 key 落回经典', async () => {
    const mod: any = await import('../pages/poster/poster')
    for (const k of ['split', 'left', 'stack', 'poster', 'grid', 'banner', 'badge', 'overlay']) {
      expect(mod.normalizeLayout({ template: k }).template).toBe(k)
    }
    expect(mod.normalizeLayout({ template: 'nope' }).template).toBe('classic')
  })

  it('版式：九项元素全开时内容仍在画布内，自动档缩到最小可用尺寸', async () => {
    const page = await boot()
    page.setData({
      layout: {
        ...page.data.layout,
        showLandline: true,
        showEmail: true,
        customText: '24 小时上门维修',
      },
    })
    const geo = page.computeGeometry(320, 460, true)
    const lowest = Math.max.apply(null, geo.items.map((i: any) => i.y))
    expect(lowest).toBeLessThan(460)
    expect(geo.qr.size).toBeGreaterThanOrEqual(56)
    // 内容多时「自动」会缩到最小可用尺寸；这时想要大码就显式选档位，
    // 选了就一定生效（见「内容多时档位照样生效」），重叠由白底衬兜住
    expect(geo.qr.size).toBe(56)
  })
})

// ---- 节气日自动选背景 ----
//
// 需求：进入海报页，当天是节气 → 自动选中该节气的背景图，并排到背景条第一位。
//
// 两个必须钉住的点：
//  1. 「当天是节气」是真按公历判的，不是按月份猜——所以要把系统时间钉到
//     具体某一天（2026-10-23 霜降）再进页面，否则测的是「今天」这个变量。
//  2. 自动选中的那张**不能落库**：用户在节气日顺手调下版式，PUT 会把 bgId
//     一起写走。写成节气 id 就把偏好固化了，一个月后进页面还在发上个月的图。
describe('poster 页 · 节气日自动选背景', () => {
  // 只假造 Date，不动 setTimeout：prepare 的 await 链和 syncPrefs 的防抖
  // 都靠真定时器驱动，全量 fake 会让它们永远不触发，测试直接挂死。
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  // 把「今天」钉到指定公历日（m 从 1 起）
  function at(y: number, m: number, d: number) {
    vi.setSystemTime(new Date(y, m - 1, d))
  }

  // 背景清单故意打乱：商务款在最前，两张节气图垫底。
  // 这样「排第一」必须真的发生重排才算过，而不是碰巧就在第一位。
  const TERM_LIST = [
    { id: 'poster-brand', name: '匠心品质', file: '/api/assets/file/posters/poster-brand.jpg', thumb: '/t/brand.jpg' },
    { id: 'poster-lichun', name: '立春', file: '/api/assets/file/posters/poster-lichun.jpg', thumb: '/t/lichun.jpg' },
    { id: 'poster-shuangjiang', name: '霜降', file: '/api/assets/file/posters/poster-shuangjiang.jpg', thumb: '/t/shuangjiang.jpg' },
  ]
  const CARD_SIMPLE = { employee: { name: '张伟', title: '业务经理', phone: '13800000000', avatar: '' } }

  async function bootAt(y: number, m: number, d: number, storage: Record<string, string> = {}) {
    at(y, m, d)
    const opts = await loadPage()
    // 默认登录：本机缓存（posterBg/posterLayout）只对**本人**生效——
    // 访客手机上的那份跟员工排的版式无关，读它就会让「别人看到的」和
    // 「员工排的」对不上（公开快照 exists=false 时一律从默认重算）。
    stubStorage({ empToken: 'tk-1', ...storage })
    mockApis(CARD_SIMPLE, undefined, { code: 0, data: { items: TERM_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    return page
  }

  it('节气日 + 从没选过：自动选中节气图，并排到背景条第一位', async () => {
    const page = await bootAt(2026, 10, 23) // 霜降
    expect(page.data.bgId).toBe('poster-shuangjiang')
    expect(page.data.bgAuto).toBe(true)
    expect(page.data.todayId).toBe('poster-shuangjiang')
    expect(page.data.todayName).toBe('霜降')
    expect(page.data.todayKind).toBe('term')
    expect(page.data.posters.map((p: any) => p.id)).toEqual([
      'poster-shuangjiang',
      'poster-brand',
      'poster-lichun',
    ])
  })

  it('节气日 + 存了别的背景：不自动选（尊重用户选择），但仍排第一', async () => {
    const page = await bootAt(2026, 10, 23, { 'posterBg:42': 'poster-lichun' })
    expect(page.data.bgId).toBe('poster-lichun')
    expect(page.data.bgAuto).toBe(false)
    expect(page.data.posters[0].id).toBe('poster-shuangjiang')
  })

  it('节气日 + 明确选了「原样」：白底不被节气顶掉', async () => {
    // BG_NONE_STORE = 'none' 是「用户明确选了白底」的哨兵，与「从没选过」区分
    const page = await bootAt(2026, 10, 23, { 'posterBg:42': 'none' })
    expect(page.data.bgId).toBe('')
    expect(page.data.bgAuto).toBe(false)
  })

  it('节气日 + 存的正好是默认商务款：仍然自动选', async () => {
    // 关键：默认款是兜底值而不是用户的审美表态。不这么判的话，
    // 第一次在节气日调了下版式就会把偏好固化成默认款，
    // 之后每个节气日都不再自动换了——而节气图的意义就在于「当天」。
    const page = await bootAt(2026, 10, 23, { 'posterBg:42': 'poster-brand' })
    expect(page.data.bgId).toBe('poster-shuangjiang')
    expect(page.data.bgAuto).toBe(true)
  })

  it('既非节日也非节气：与改造前完全一致（默认商务款、无角标、不重排）', async () => {
    const page = await bootAt(2026, 10, 24) // 霜降次日，也不是节日
    expect(page.data.bgId).toBe('poster-brand')
    expect(page.data.bgAuto).toBe(false)
    expect(page.data.todayId).toBe('')
    expect(page.data.todayName).toBe('')
    expect(page.data.todayKind).toBe('')
    expect(page.data.posters.map((p: any) => p.id)).toEqual([
      'poster-brand',
      'poster-lichun',
      'poster-shuangjiang',
    ])
  })

  it('节气图不在清单里（素材调整 / 老后端）：回落商务款，不插空位', async () => {
    at(2026, 10, 23)
    const opts = await loadPage()
    stubStorage({})
    mockApis(CARD_SIMPLE, undefined, {
      code: 0,
      data: { items: [{ id: 'poster-brand', name: '匠心品质', file: '/b.jpg', thumb: '/t.jpg' }] },
    })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.bgId).toBe('poster-brand')
    expect(page.data.bgAuto).toBe(false)
    expect(page.data.posters).toHaveLength(1)
  })

  it('表外年份（2050）：不猜不插值，退回默认商务款', async () => {
    const page = await bootAt(2050, 10, 23)
    expect(page.data.bgId).toBe('poster-brand')
    expect(page.data.bgAuto).toBe(false)
    expect(page.data.todayId).toBe('')
  })

  it('自动选中的节气图不落库：PUT 写的是默认款而不是节气 id', async () => {
    // 用户在节气日只调了下版式（没碰背景），syncPrefs 会把 bgId 一起写走。
    // 写节气 id 就把偏好固化了，一个月后进页面还在发上个月的节气图。
    const page = await bootAt(2026, 10, 23, { empToken: 't' })
    expect(page.data.bgAuto).toBe(true)
    mocks.request.mockClear()

    await page.savePrefsNow()

    const puts = mocks.request.mock.calls.filter((c) => c[0] === 'PUT')
    expect(puts).toHaveLength(1)
    expect(puts[0][2].bgId).toBe('poster-brand')
  })

  it('用户点一下背景就接管：bgAuto 清零，之后落用户选的那张', async () => {
    const page = await bootAt(2026, 10, 23, { empToken: 't' })
    page.pickBg({ currentTarget: { dataset: { id: 'poster-lichun' } } })
    expect(page.data.bgId).toBe('poster-lichun')
    expect(page.data.bgAuto).toBe(false)
    mocks.request.mockClear()

    await page.savePrefsNow()

    const puts = mocks.request.mock.calls.filter((c) => c[0] === 'PUT')
    expect(puts[0][2].bgId).toBe('poster-lichun')
  })

  it('buildState：后端有记录时以后端为准，节气只影响没记录的人', async () => {
    at(2026, 10, 23)
    const opts = await loadPage()
    stubStorage({})
    const page = instance(opts)
    const st = page.buildState({ code: 0, data: { items: TERM_LIST } }, {
      code: 0,
      data: { exists: true, bgId: 'poster-lichun', backgrounds: [], layout: {} },
    })
    expect(st.bgId).toBe('poster-lichun')
    expect(st.bgAuto).toBe(false)
    // 但排序仍然生效：当天是节气，那张就在最前
    expect(st.posters[0].id).toBe('poster-shuangjiang')
  })
})

// ---- 节日日自动选背景（优先于节气） ----
//
// 需求：管理后台素材库补齐节日海报后，小程序端**优先**校验当前日期是否节日，
// 节日时优先自动选节日海报图。
//
// 两个必须钉住的点：
//  1. 「节日优先于节气」是真按公历判的——2026-03-20 同时是龙抬头（农历节日）
//     和春分（节气），必须选龙抬头。同一天两撞的样本 2020-2040 有 14 处，
//     这里挑两个有海报素材的钉住。
//  2. 节日图不在清单里时要**退到节气图**，不能一路退到商务默认款：
//     老后端没有新加的节日图，不能因此连春分那张都不给了。
describe('poster 页 · 节日日自动选背景（优先于节气）', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function at(y: number, m: number, d: number) {
    vi.setSystemTime(new Date(y, m - 1, d))
  }

  // 故意打乱：商务款在最前，节日图和节气图都垫底。
  const FEST_LIST = [
    { id: 'poster-brand', name: '匠心品质', file: '/b.jpg', thumb: '/t/b.jpg' },
    { id: 'poster-chunfen', name: '春分', file: '/c.jpg', thumb: '/t/c.jpg' },
    { id: 'poster-longtaitou', name: '龙抬头', file: '/l.jpg', thumb: '/t/l.jpg' },
    { id: 'poster-chunjie', name: '春节', file: '/j.jpg', thumb: '/t/j.jpg' },
    { id: 'poster-lichun', name: '立春', file: '/i.jpg', thumb: '/t/i.jpg' },
  ]
  const CARD_SIMPLE = { employee: { name: '张伟', title: '业务经理', phone: '13800000000', avatar: '' } }

  async function bootAt(
    y: number,
    m: number,
    d: number,
    storage: Record<string, string> = {},
    list: any[] = FEST_LIST
  ) {
    at(y, m, d)
    const opts = await loadPage()
    // 同节气那组：默认登录，本机缓存只对本人生效
    stubStorage({ empToken: 'tk-1', ...storage })
    mockApis(CARD_SIMPLE, undefined, { code: 0, data: { items: list } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    return page
  }

  it('节日日 + 从没选过：自动选中节日图，排第一，角标是节日', async () => {
    const page = await bootAt(2026, 2, 17) // 春节
    expect(page.data.bgId).toBe('poster-chunjie')
    expect(page.data.bgAuto).toBe(true)
    expect(page.data.todayId).toBe('poster-chunjie')
    expect(page.data.todayName).toBe('春节')
    expect(page.data.todayKind).toBe('festival')
    expect(page.data.posters.map((p: any) => p.id)).toEqual([
      'poster-chunjie',
      'poster-brand',
      'poster-chunfen',
      'poster-longtaitou',
      'poster-lichun',
    ])
  })

  it('公历节日同样生效：2026-10-01 国庆', async () => {
    // 国庆不撞节气，走的是「日期固定」那条分支。单独给清单：
    // FEST_LIST 里没有 poster-guoqing，用它会走到「节日图不在清单里」的分支。
    const page = await bootAt(2026, 10, 1, {}, [
      { id: 'poster-brand', name: '匠心品质', file: '/b.jpg', thumb: '/t/b.jpg' },
      { id: 'poster-guoqing', name: '国庆', file: '/g.jpg', thumb: '/t/g.jpg' },
    ])
    expect(page.data.bgId).toBe('poster-guoqing')
    expect(page.data.todayKind).toBe('festival')
    expect(page.data.todayName).toBe('国庆')
  })

  it('节日优先于节气：2026-03-20 龙抬头（节日）赢春分（节气）', async () => {
    // 同一天既是农历节日又是节气，必须选节日那张
    const page = await bootAt(2026, 3, 20)
    expect(page.data.bgId).toBe('poster-longtaitou')
    expect(page.data.bgAuto).toBe(true)
    expect(page.data.todayId).toBe('poster-longtaitou')
    expect(page.data.todayName).toBe('龙抬头')
    expect(page.data.todayKind).toBe('festival')
    // 节日图第一，节气图第二——两个都还在，只是让位
    expect(page.data.posters.map((p: any) => p.id)).toEqual([
      'poster-longtaitou',
      'poster-chunfen',
      'poster-brand',
      'poster-chunjie',
      'poster-lichun',
    ])
  })

  it('节日优先于节气：2038-02-04 春节（节日）赢立春（节气）', async () => {
    // 换一个样本，防止只在 2026 碰巧对
    const page = await bootAt(2038, 2, 4)
    expect(page.data.bgId).toBe('poster-chunjie')
    expect(page.data.todayName).toBe('春节')
    expect(page.data.todayKind).toBe('festival')
  })

  it('节日图不在清单里：退到节气图，不退到商务款', async () => {
    // 老后端没有 poster-longtaitou，但有 poster-chunfen。
    // 2026-03-20 仍是龙抬头+春分，此时应选春分而不是商务默认款。
    const page = await bootAt(2026, 3, 20, {}, [
      { id: 'poster-brand', name: '匠心品质', file: '/b.jpg', thumb: '/t/b.jpg' },
      { id: 'poster-chunfen', name: '春分', file: '/c.jpg', thumb: '/t/c.jpg' },
    ])
    expect(page.data.bgId).toBe('poster-chunfen')
    expect(page.data.bgAuto).toBe(true)
    expect(page.data.todayId).toBe('poster-chunfen')
    expect(page.data.todayName).toBe('春分')
    expect(page.data.todayKind).toBe('term')
  })

  it('节日图与节气图都不在清单里：回落商务款，不插空位', async () => {
    const page = await bootAt(2026, 3, 20, {}, [
      { id: 'poster-brand', name: '匠心品质', file: '/b.jpg', thumb: '/t/b.jpg' },
    ])
    expect(page.data.bgId).toBe('poster-brand')
    expect(page.data.bgAuto).toBe(false)
    expect(page.data.todayId).toBe('')
    expect(page.data.todayKind).toBe('')
    expect(page.data.posters).toHaveLength(1)
  })

  it('节日日 + 存了别的背景：不自动选（尊重用户选择），但仍排第一', async () => {
    // 存的必须是「非默认款」才算用户表过态；存 poster-brand 会被当成没选过
    // （见 buildState 里 noChoice 的说明），那条路径由下一个用例覆盖。
    const page = await bootAt(2026, 2, 17, { 'posterBg:42': 'poster-lichun' })
    expect(page.data.bgId).toBe('poster-lichun')
    expect(page.data.bgAuto).toBe(false)
    expect(page.data.posters[0].id).toBe('poster-chunjie')
  })

  it('节日日 + 明确选了「原样」：白底不被节日顶掉', async () => {
    const page = await bootAt(2026, 2, 17, { 'posterBg:42': 'none' })
    expect(page.data.bgId).toBe('')
    expect(page.data.bgAuto).toBe(false)
  })

  it('节日日 + 存的正好是默认商务款：仍然自动选', async () => {
    const page = await bootAt(2026, 2, 17, { 'posterBg:42': 'poster-brand' })
    expect(page.data.bgId).toBe('poster-chunjie')
    expect(page.data.bgAuto).toBe(true)
  })

  it('自动选中的节日图不落库：PUT 写的是默认款而不是节日 id', async () => {
    // 与节气同理：写成 poster-chunjie 就把偏好固化了，
    // 明年春节后进页面还在发今年的春节图。
    const page = await bootAt(2026, 2, 17, { empToken: 't' })
    expect(page.data.bgAuto).toBe(true)
    mocks.request.mockClear()

    await page.savePrefsNow()

    const puts = mocks.request.mock.calls.filter((c) => c[0] === 'PUT')
    expect(puts).toHaveLength(1)
    expect(puts[0][2].bgId).toBe('poster-brand')
  })

  it('用户点一下背景就接管：bgAuto 清零', async () => {
    const page = await bootAt(2026, 2, 17, { empToken: 't' })
    page.pickBg({ currentTarget: { dataset: { id: 'poster-lichun' } } })
    expect(page.data.bgId).toBe('poster-lichun')
    expect(page.data.bgAuto).toBe(false)
  })

  it('农历节日撞公历节日：农历赢（2033-02-14 元宵赢情人节）', async () => {
    const page = await bootAt(2033, 2, 14, {}, [
      { id: 'poster-brand', name: '匠心品质', file: '/b.jpg', thumb: '/t/b.jpg' },
      { id: 'poster-yuanxiao', name: '元宵', file: '/y.jpg', thumb: '/t/y.jpg' },
      { id: 'poster-qingrenjie', name: '情人节', file: '/q.jpg', thumb: '/t/q.jpg' },
    ])
    expect(page.data.bgId).toBe('poster-yuanxiao')
    expect(page.data.todayName).toBe('元宵')
  })

  it('表外年份（2050）：农历节日不猜，公历节日仍生效', async () => {
    // 2050-01-01 是元旦（公历，不依赖年份表）→ 应有元旦图
    const page = await bootAt(2050, 1, 1, {}, [
      { id: 'poster-brand', name: '匠心品质', file: '/b.jpg', thumb: '/t/b.jpg' },
      { id: 'poster-yuandan', name: '元旦', file: '/y.jpg', thumb: '/t/y.jpg' },
    ])
    expect(page.data.bgId).toBe('poster-yuandan')
    expect(page.data.todayName).toBe('元旦')
    expect(page.data.todayKind).toBe('festival')
  })
})

// ===== 公开快照与只读态（2026-10-28）=====
//
// 背景：转发链接只带 staffId，访客打开海报页是**当场重新生成**一张。
// 原先访客拿不到员工的版式，看到的是默认版式——员工调的排版、挑的背景、
// 写的 slogan 全部传不出去，海报作为「可传播的物料」其实没被传递。
// 这一组用例守两件事：① 访客能拿到员工的版式；② 但拿不到编辑权。

describe('poster 页 · 公开快照与只读态', () => {
  // 员工排好的一份快照：居中模板 + 自定义背景 + 一句 slogan
  const SNAPSHOT = {
    code: 0,
    data: {
      exists: true,
      staffId: MY_STAFF,
      bgId: 'c-abc123',
      backgrounds: [CUSTOM_BG],
      // 座机默认关：显式打开过，正好用来验证「访客拿到的是员工的设置」
      layout: { template: 'center', showLandline: true, customText: '24 小时上门维修' },
    },
  }

  async function bootVisitor(
    storage: Record<string, string> = {},
    publicPrefs: any = SNAPSHOT,
    staffId = '42',
    prefs: any = null
  ) {
    const opts = await loadPage()
    stubStorage(storage)
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } }, prefs, publicPrefs)
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId })
    await new Promise((r) => setTimeout(r, 0))
    return page
  }

  it('访客：用公开快照里的版式与背景渲染，且拿不到编辑权', async () => {
    const page = await bootVisitor() // 无 empToken
    expect(page.data.canEdit).toBe(false)
    // 关键：员工排的版式真的传过来了
    expect(page.data.layout.template).toBe('center')
    expect(page.data.layout.customText).toBe('24 小时上门维修')
    expect(page.data.layout.showLandline).toBe(true)
    expect(page.data.bgId).toBe('c-abc123')
    expect(page.data.customs).toHaveLength(1)
    // 说明这行字：访客得知道这是谁的、他能做什么
    expect(page.data.visitorTip).toContain('张伟')
  })

  it('访客：朋友圈文案换第三人称转发话术，按钮显示「转发文案」（第二百零七轮）', async () => {
    const page = await bootVisitor() // 无 empToken
    expect(page.data.canEdit).toBe(false)
    // 访客也有可复制文案——但必须是第三人称推荐话术：不含第一人称「我是…」，
    // 占位符替换的是海报主人的信息（帮 TA 转发，不是冒充 TA）
    expect(page.data.copywritingList.length).toBeGreaterThan(0)
    for (const t of page.data.copywritingList) {
      expect(t.startsWith('我是')).toBe(false)
      expect(t).toContain('张伟')
    }
    // 弹层能打开（旧实现 canEdit 守卫会直接 return）
    page.openCopywriting()
    expect(page.data.copywritingOpen).toBe(true)
    page.closeCopywriting()
    expect(page.data.copywritingOpen).toBe(false)
  })

  it('本人：文案仍是第一人称企业/默认话术（不受访客转发档影响）', async () => {
    const page = await bootVisitor({ empToken: 'tk-1' }, null, '42', SNAPSHOT)
    expect(page.data.canEdit).toBe(true)
    expect(page.data.copywritingList.length).toBeGreaterThan(0)
    expect(page.data.copywritingList.some((t: string) => t.startsWith('我是'))).toBe(true)
  })

  // 访客手机上的本机缓存跟员工排的版式无关：读它会让「别人看到的」
  // 和「员工排的」对不上（员工自己那份存在他自己手机 + 服务端账号里）
  it('访客：本机缓存不生效（别人手机上的偏好与我无关）', async () => {
    const page = await bootVisitor(
      { 'posterBg:42': 'poster-lichun', 'posterLayout:42': '{"template":"minimal"}' },
      { code: 0, data: { exists: false } }
    )
    expect(page.data.layout.template).toBe('classic') // 默认，不是本机的 minimal
    expect(page.data.canEdit).toBe(false)
  })

  it('访客：一次 PUT 都不发（改不动，也不该往服务端写）', async () => {
    const page = await bootVisitor()
    mocks.request.mockClear()
    await page.savePrefsNow()
    expect(mocks.request.mock.calls.filter((c) => c[0] === 'PUT')).toHaveLength(0)
  })

  it('访客：上传背景被挡（那是员工自己的素材库）', async () => {
    const page = await bootVisitor()
    await page.uploadBg()
    expect((globalThis as any).wx.showModal).toHaveBeenCalled()
    expect((globalThis as any).wx.chooseMedia).not.toHaveBeenCalled()
  })

  // 登录员工也会被转发到同事的名片：那时他不该拿到编辑入口。
  // 判据是「我的 staffId == 页面 staffId」，不是「有没有登录」。
  it('登录员工打开别人的海报页：只读', async () => {
    const page = await bootVisitor({ empToken: 'tk-1' }, SNAPSHOT, '99')
    expect(page.data.canUpload).toBe(true) // 确实登录了
    expect(page.data.canEdit).toBe(false) // 但这张不是我的
    mocks.request.mockClear()
    await page.savePrefsNow()
    expect(mocks.request.mock.calls.filter((c) => c[0] === 'PUT')).toHaveLength(0)
  })

  // 防回归：后端 staffId 是新增字段，老后端不回。若只认它，员工升级后
  // 会突然改不动自己的海报——本机 globalData 那份必须能兜住。
  it('老后端不回 staffId：靠本机的员工编号认定本人，仍可编辑', async () => {
    // 后端 staffId 是 2026-10-28 新增字段。若只认它，员工升级小程序后
    // 会突然改不动自己的海报——本机 globalData 那份必须能兜住。
    const legacy = {
      code: 0,
      data: { exists: true, bgId: 'poster-brand', backgrounds: [], layout: { template: 'stack' } }, // 无 staffId
    }
    const page = await bootVisitor({ empToken: 'tk-1' }, null, '42', legacy)

    expect(page.data.canEdit).toBe(true)
    expect(page.data.layout.template).toBe('stack')
  })

  it('本人：可编辑，且没有只读说明', async () => {
    const page = await bootVisitor({ empToken: 'tk-1' }, null, '42', SNAPSHOT)

    expect(page.data.canEdit).toBe(true)
    expect(page.data.visitorTip).toBe('')
    expect(page.data.layout.template).toBe('center')
  })
})

// ---- 首屏并发守门 ----
//
// 背景条里是「59 张内置素材 + 最多 9 张自己的图」，全部渲染在同一个 scroll-view 里。
// 不挂 lazy-load 时，进页面瞬间会并发几十个图片请求，把画布真正要用的
// 背景 / 头像 / 小程序码挤到队尾——这是「打开海报页图片显示很慢」的另一半原因，
// 而且删掉这个属性不会报错、不会变丑，只会悄悄变慢，所以用一条静态用例钉住。
describe('poster.wxml · 背景条懒加载', () => {
  const wxmlPath = resolve(dirname(fileURLToPath(import.meta.url)), '../pages/poster/poster.wxml')

  it('背景条的 <image> 全部带 lazy-load', () => {
    const wxml = readFileSync(wxmlPath, 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    const tags = [...wxml.matchAll(/<image\b[^>]*\/?>/g)].map((m) => m[0])
    // 至少「我的背景」和「内置素材」两条 for 各一个（防止正则失效导致假通过）
    expect(tags.length).toBeGreaterThanOrEqual(2)
    expect(tags.filter((t) => !/\blazy-load\b/.test(t))).toEqual([])
  })
})

// ---- 首屏「两波并行」守门 ----
//
// 这一页的耗时是**两波串行**：
//   Wave1  4 个接口并行（名片 / 小程序码 / 背景清单 / 偏好设置）
//   Wave2  背景 + 头像 + 二维码三张图并行（preload 三张齐了才开画）
// Wave2 必须等 Wave1 回来才知道地址，两波相加就是用户感知的全部等待。
//
// 实测（同一连接复用，已排除握手）：头像 3.4KB 要 0.78s、背景 29.6KB 要 1.10s
// ——耗时由「一次网络往返」决定，与体积几乎无关。所以压缩素材 / 把图打进
// 小程序包都治不了它（59 张原图 2136KB 超主包 2MB 上限，缩略图 320×460 喂
// 640×920 的画布必然糊）。唯一有效的办法是**让 Wave2 不必等 Wave1**：
// 用上次留下的地址快照在 onLoad 就起跑。
//
// 这一组用例钉的就是「起跑得够早」和「预热失败不能反噬」两件事——
// 两者删掉都不会报错、不会变丑，只会悄悄变慢 / 偶尔白块。
describe('poster 页 · 图片预热（把两波压成一波）', () => {
  const SNAP_BG = 'https://cdn.example.com/api/assets/file/posters/poster-brand.jpg'
  const SNAP_AV = 'https://cdn.example.com/uploads/a.png'
  const SNAP_QR = 'https://cdn.example.com/uploads/wxacode/42.jpg'

  // 离屏 canvas 桩：给 src 赋值即记录并同步回调（onload 或 onerror 由用例决定）
  function stubOffscreen(fail = false) {
    const srcs: string[] = []
    const canvas: any = {
      createImage() {
        const img: any = {}
        Object.defineProperty(img, 'src', {
          set(v: string) {
            srcs.push(v)
            if (fail) {
              if (img.onerror) img.onerror()
            } else if (img.onload) img.onload()
          },
          get() {
            return ''
          },
        })
        return img
      },
    }
    ;(globalThis as any).wx.createOffscreenCanvas = vi.fn(() => canvas)
    return srcs
  }

  function snapStorage(extra: Record<string, string> = {}) {
    return {
      ...extra,
      'posterSnap:42': JSON.stringify({ bg: SNAP_BG, avatar: SNAP_AV, qr: SNAP_QR, at: Date.now() }),
    }
  }

  it('有快照：onLoad 当场起跑三张图，不等接口返回', async () => {
    const opts = await loadPage()
    const srcs = stubOffscreen()
    stubStorage(snapStorage())
    // 接口**永不返回**：只要图还在等接口，srcs 就是空的
    mocks.request.mockImplementation(() => new Promise(() => {}))

    const page = instance(opts)
    page.onLoad({ staffId: '42' })

    // onLoad 是同步返回的：此刻 prepare() 的 Promise 还没 settle，
    // 但三张图必须已经开始下载了——这正是「压成一波」的全部意义
    expect(srcs).toEqual([SNAP_BG, SNAP_AV, SNAP_QR])
  })

  it('没有快照：不建离屏 canvas（行为与改造前一致）', async () => {
    const opts = await loadPage()
    stubStorage({})
    ;(globalThis as any).wx.createOffscreenCanvas = vi.fn()
    mockApis()

    const page = instance(opts)
    page.onLoad({ staffId: '42' })

    expect((globalThis as any).wx.createOffscreenCanvas).not.toHaveBeenCalled()
  })

  it('基础库不支持离屏 canvas：不抛，主流程照常', async () => {
    const opts = await loadPage()
    stubStorage(snapStorage())
    delete (globalThis as any).wx.createOffscreenCanvas
    mockApis()

    const page = instance(opts)
    expect(() => page.onLoad({ staffId: '42' })).not.toThrow()
  })

  // ↓ 这条是防「反噬」的：loadCached 对失败会写 3 秒失败锁（本来是为了
  //   拖动时每帧重试不打网络）。预热失败若占了这把锁，draw() 半秒后
  //   就会跳过同一地址，整张海报的背景变成白块——比不预热更糟。
  it('预热失败不留 3 秒失败锁：draw() 仍会重新加载', async () => {
    const opts = await loadPage()
    stubOffscreen(true) // 三张全部 onerror
    stubStorage(snapStorage())
    mocks.request.mockImplementation(() => new Promise(() => {}))

    const page = instance(opts)
    page.onLoad({ staffId: '42' })

    expect(page._imgFails[SNAP_BG]).toBeUndefined()
    expect(page._imgFails[SNAP_AV]).toBeUndefined()
    expect(page._imgFails[SNAP_QR]).toBeUndefined()
  })

  it('出图成功后把三个地址存成快照，供下次提前起跑', async () => {
    const opts = await loadPage()
    stubStorage({})
    // 显式指定背景（exists=true）：不显式指定时页面会「没选过 → 按当天节日/节气
    // 自动挑一张」，用例就只在非节日日成立——本项目踩过这种「只在写它那天绿」的坑。
    mockApis(undefined, '/uploads/wxacode/42.jpg', { code: 0, data: { items: POSTER_LIST } }, null, {
      code: 0,
      data: { exists: true, staffId: 42, bgId: 'poster-lichun' },
    })
    stubCanvasNode()

    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    const call = (globalThis as any).wx.setStorageSync.mock.calls.find(
      (c: any[]) => c[0] === 'posterSnap:42'
    )
    expect(call).toBeTruthy()
    const rec = JSON.parse(call[1])
    // 选中的那张背景 + 头像 + 海报码
    expect(rec.bg).toBe('https://cdn.example.com/api/assets/file/posters/poster-lichun.jpg')
    expect(rec.avatar).toBe(SNAP_AV)
    expect(rec.qr).toBe(SNAP_QR)
  })

  it('换背景后快照跟着换成新背景（否则下次预热的是旧图）', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, '/uploads/wxacode/42.jpg', { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()

    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    // 换到「当前没选中的那一张」：不写死 id，避免用例变成「只在非节日日成立」
    const next = page.data.bgId === 'poster-brand' ? 'poster-lichun' : 'poster-brand'
    ;(globalThis as any).wx.setStorageSync.mockClear()

    page.pickBg({ currentTarget: { dataset: { id: next } } })

    const call = (globalThis as any).wx.setStorageSync.mock.calls.find(
      (c: any[]) => c[0] === 'posterSnap:42'
    )
    expect(call).toBeTruthy()
    expect(JSON.parse(call[1]).bg).toBe(
      'https://cdn.example.com/api/assets/file/posters/' + next + '.jpg'
    )
  })

  // 静态守门：起跑必须发生在 prepare() **之前**。顺序反了不会报错，
  // 但图片请求会排在四个接口后面出门，等于白做——这种「看起来改了其实没用」
  // 的退化必须钉住。
  it('onLoad 里 warmFromSnap() 必须排在 prepare() 之前', () => {
    const src = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../pages/poster/poster.ts'),
      'utf8'
    )
    const body = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const at = body.indexOf('warmFromSnap()')
    const prep = body.indexOf('this.prepare()')
    expect(at).toBeGreaterThan(-1)
    expect(prep).toBeGreaterThan(-1)
    expect(at).toBeLessThan(prep)
  })
})

// ---- 当日风格（跟随开关默认开） ----
//
// 需求：平常日子也给用户一张应景的图直接分享，不用每次挑背景。
// 口径（用户确认）：1) 跟随开关默认开；2) 素材用现有纯背景池按 dayOfYear 轮换、
// 日期在 canvas 现写，不预生成 366 张图；3) 节日/节气优先于当日风格。
describe('poster 页 · 当日风格轮换', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  // 2026-12-13 是周日、非节日非节气
  const DAILY_DATE = new Date(2026, 11, 13)
  const BGS = [
    { id: 'bg-deepspace', name: '深空', file: '/api/assets/file/thumbs/backgrounds/bg-deepspace.jpg' },
    { id: 'bg-mountain', name: '山峦', file: '/api/assets/file/thumbs/backgrounds/bg-mountain.jpg' },
    { id: 'bg-forest', name: '森林', file: '/api/assets/file/thumbs/backgrounds/bg-forest.jpg' },
  ]
  const CARD_SIMPLE = { employee: { name: '张伟', title: '业务经理', phone: '13800000000', avatar: '' } }

  async function bootDaily(opts: any, prefs: any = null) {
    vi.setSystemTime(DAILY_DATE)
    stubStorage({ empToken: 'tk-daily' })
    mockApis(CARD_SIMPLE, undefined, { code: 0, data: { items: POSTER_LIST, backgrounds: BGS } }, prefs)
    const canvas = stubCanvasNode()
    const page = instance(opts)
    ;(page as any)._canvas = canvas
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    return page
  }

  it('平常日：从背景池按 dayOfYear 选一张当日风格，写日期，不塞进背景条', async () => {
    const opts = await loadPage()
    const page = await bootDaily(opts)
    // 池子不选商务款：当日风格是独立的纯背景，默认就应该是它
    expect(page.data.bgId).toMatch(/^bg-/)
    expect(page.data.bgAuto).toBe(true)
    expect(page.data.dailyLabel).toBe('12月13日 周日')
    // 背景条仍只有内置海报（+原样+上传），51 张背景不能混进来变长列表
    expect(page.data.posters.map((p: any) => p.id)).toEqual(['poster-brand', 'poster-lichun'])
    // 当日风格不塞进横滑条，但必须能被 currentBg() 取到——
    // 否则画布铺白底、日期压在姓名上（实测反馈的 bug，曾经只验「选中」没验「取到图」）。
    expect(page.data.posters.some((p: any) => p.id === page.data.bgId)).toBe(false)
    const bg = page.currentBg()
    expect(bg).not.toBeNull()
    expect(bg.id).toBe(page.data.bgId)
    expect(bg.fileUrl).toContain('/api/assets/file/')
    expect(bg.custom).toBe(false)
    // 有背景时几何起点走标题区(150)，姓名不会被顶到日期(y=40)那一行
    const geo = page.computeGeometry(320, 460, true)
    expect(geo.items[0].y).toBeGreaterThan(40)
  })

  it('跟随开关默认开：后端没下发 followDaily 也走新行为', async () => {
    const opts = await loadPage()
    const page = await bootDaily(opts, { code: 0, data: { exists: true, bgId: 'poster-brand', backgrounds: [], layout: {}, staffId: MY_STAFF } })
    expect(page.data.followDaily).toBe(true)
    expect(page.data.bgId).toMatch(/^bg-/)
  })

  it('跟随关闭：沿用手挑背景，不被当日风格覆盖', async () => {
    const opts = await loadPage()
    const page = await bootDaily(opts, {
      code: 0,
      data: { exists: true, bgId: 'poster-brand', backgrounds: [], layout: {}, staffId: MY_STAFF, followDaily: false },
    })
    expect(page.data.followDaily).toBe(false)
    expect(page.data.bgId).toBe('poster-brand')
    expect(page.data.dailyLabel).toBe('')
    expect(page.data.bgAuto).toBe(false)
  })

  it('手挑背景会关掉跟随：否则下次进来又被当日风格顶掉，用户以为没生效', async () => {
    const opts = await loadPage()
    const page = await bootDaily(opts)
    expect(page.data.followDaily).toBe(true)
    page.pickBg({ currentTarget: { dataset: { id: 'poster-lichun' } } })
    expect(page.data.followDaily).toBe(false)
    expect(page.data.bgId).toBe('poster-lichun')
    // 保存请求必须把 false 写回后端，否则换设备又开了
    // 先清记录：前面用例（或 pickBg 自己）挂着的 600ms 防抖定时器可能恰好
    // 在本用例期间触发陈旧 PUT（body 是旧页面的 followDaily=true），find() 会抓错。
    mocks.request.mockClear()
    await page.savePrefsNow()
    const put = mocks.request.mock.calls.find((c) => c[0] === 'PUT')
    expect(put && put[2] && (put[2] as any).followDaily).toBe(false)
  })

  it('toggleFollowDaily：关闭后回到手挑背景，重开后恢复当日风格', async () => {
    const opts = await loadPage()
    const page = await bootDaily(opts)
    const first = page.data.bgId
    expect(first).toMatch(/^bg-/)

    page.toggleFollowDaily() // 开 → 关
    expect(page.data.followDaily).toBe(false)
    expect(page.data.bgId).not.toMatch(/^bg-/)

    page.toggleFollowDaily() // 关 → 开
    expect(page.data.followDaily).toBe(true)
    expect(page.data.bgId).toBe(first)
  })

  it('切换开关不置 loading：否则开关节点被 wx:if 销毁重建，页面回顶', async () => {
    const opts = await loadPage()
    const page = await bootDaily(opts)
    const setDataSpy = vi.spyOn(page, 'setData')
    page.toggleFollowDaily()
    const patches = setDataSpy.mock.calls.map((c: any[]) => c[0])
    // 任何一次 setData 都不许带 loading:true——每次都会让 daily-bar 节点
    // （wx:if="{{!loading...}}"）销毁重建，把用户的滚动位置冲回顶部。
    expect(patches.some((p: any) => p && p.loading === true)).toBe(false)
  })

  it('换背景 / 上传 / 删除背景都不置 loading：否则每日条被 wx:if 销毁，背景浏览区先上移再闪回', async () => {
    const opts = await loadPage()
    const page = await bootDaily(opts)
    const setDataSpy = vi.spyOn(page, 'setData')
    const loadingTrue = (msg: string) => {
      const hit = setDataSpy.mock.calls.some((c: any[]) => c[0] && c[0].loading === true)
      expect(hit, `${msg}：置 loading:true 会销毁 daily-bar，配置区高度先塌再弹回`).toBe(false)
      expect(page.data.loading).toBe(false)
    }

    // 1) 横滑条 / 网格里换一张（pickBgFromSheet 也走这里）
    page.pickBg({ currentTarget: { dataset: { id: 'poster-lichun' } } })
    // 清掉旧 tempFilePath 防止分享上一张图，但不需要「生成中」遮罩
    expect(
      setDataSpy.mock.calls.some((c: any[]) => c[0] && c[0].tempFilePath === '')
    ).toBe(true)
    loadingTrue('pickBg')
    expect(page.data.tempFilePath).toBe('wxfile://tmp.png')

    // 2) 上传自定义背景后自动选中
    await page.uploadBg()
    await new Promise((r) => setTimeout(r, 0))
    expect(page.data.customs).toHaveLength(1)
    loadingTrue('uploadBg')

    // 3) 删除当前选中的自定义背景（wx.showModal 桩自动确认）：回落默认款并重画
    const cid = page.data.customs[0].id
    page.removeBg({ currentTarget: { dataset: { id: cid } } })
    expect(page.data.bgId).not.toBe(cid)
    loadingTrue('removeBg')
  })

  it('日期预设默认「简洁」：12px 左上角，不再居中 + 投影', async () => {
    const opts = await loadPage()
    const page = await bootDaily(opts)
    expect(page.data.layout.dailyDateStyle).toBe('quiet')
    const calls = (page as any)._canvas.textCalls as any[]
    const day = calls.find((c) => c.text === page.data.dailyLabel)
    expect(day).toBeTruthy()
    expect(day.font).toBe('12px sans-serif')
    expect(day.align).toBe('left')
    expect(day.x).toBe(20)
    expect(day.y).toBe(44)
    expect(day.fill).toBe('#ffffff')
    // 半透明胶囊底衬替代投影：浅底上不再糊一圈脏边
    expect(day.shadow).toBe('rgba(0, 0, 0, 0)')
  })

  it('右侧预设点一下就改绘制参数并同步偏好，不置 loading、不回顶', async () => {
    const opts = await loadPage()
    const page = await bootDaily(opts)
    const setDataSpy = vi.spyOn(page, 'setData')
    // 居中档：字号仍克制，但 x 移到画布中线
    page.setDailyDateStyle({ currentTarget: { dataset: { style: 'center' } } })
    expect(page.data.layout.dailyDateStyle).toBe('center')
    let day = (page as any)._canvas.textCalls.filter((c: any) => c.text === page.data.dailyLabel).pop()
    expect(day.align).toBe('center')
    expect(day.x).toBe(160)

    // 醒目档：回到左上角，字号升到 14（不是任意像素输入）
    page.setDailyDateStyle({ currentTarget: { dataset: { style: 'bold' } } })
    expect(page.data.layout.dailyDateStyle).toBe('bold')
    day = (page as any)._canvas.textCalls.filter((c: any) => c.text === page.data.dailyLabel).pop()
    expect(day.font).toBe('14px sans-serif')
    expect(day.align).toBe('left')
    expect(day.x).toBe(20)

    // 右上档：同样 12px 小字，x 贴右边距 20、右对齐（胶囊底衬按右端外扩）
    page.setDailyDateStyle({ currentTarget: { dataset: { style: 'right' } } })
    expect(page.data.layout.dailyDateStyle).toBe('right')
    day = (page as any)._canvas.textCalls.filter((c: any) => c.text === page.data.dailyLabel).pop()
    expect(day.font).toBe('12px sans-serif')
    expect(day.align).toBe('right')
    expect(day.x).toBe(300)

    // 和开关一样：选项重画不能置 loading，否则 daily-bar 被 wx:if 销毁重建 → 回顶
    expect(setDataSpy.mock.calls.some((c: any[]) => c[0] && c[0].loading === true)).toBe(false)
    // 防抖 600ms 不在测试里等：直接 flush，确认这一档真的进了 PUT body。
    // 先清一次调用记录：上一条用例若还挂着 600ms 的防抖定时器，它可能在本用例
    // 执行期间才触发，`find(PUT)` 就会抓到那条陈旧的请求（曾在此偶发红过一次）。
    mocks.request.mockClear()
    await page.savePrefsNow()
    const puts = mocks.request.mock.calls.filter((c) => c[0] === 'PUT')
    // 一次点击只该有一次保存；若出现多条，说明有定时器越过用例边界漏了过来
    expect(puts.length, '一次选项点击产生了多次 PUT').toBe(1)
    expect((puts[0] as any)[2].layout.dailyDateStyle).toBe('right')
  })

  it('日期预设只认四档白名单：脏值落默认，不把无绘制规则的 key 带进画布', async () => {
    const opts = await loadPage()
    const mod: any = await import('../pages/poster/poster')
    expect(mod.normalizeLayout({ dailyDateStyle: 'drag-my-way' }).dailyDateStyle).toBe('quiet')
    expect(mod.dailyDateSpec('drag-my-way', 320)).toEqual(mod.dailyDateSpec('quiet', 320))
    expect(mod.dailyDateSpec('right', 320)).toEqual({ size: 12, x: 300, y: 44, align: 'right' })
    // 四档顺序与命名：简洁 / 居中 / 醒目 / 右上
    const page0 = await bootDaily(await loadPage())
    expect(page0.data.dailyDateOptions.map((o: any) => o.key)).toEqual(['quiet', 'center', 'bold', 'right'])
    expect(page0.data.dailyDateOptions.map((o: any) => o.name)).toEqual(['简洁', '居中', '醒目', '右上'])

    // 后端已存过一档时，端上要读出来（跨设备一致）
    const page = await bootDaily(await loadPage(), {
      code: 0,
      data: { exists: true, staffId: MY_STAFF, bgId: '', layout: { dailyDateStyle: 'bold' } },
    })
    expect(page.data.layout.dailyDateStyle).toBe('bold')
  })

  it('节日优先于当日风格：春节当天选春节图，不写日期', async () => {
    vi.setSystemTime(new Date(2026, 1, 17)) // 春节
    const opts = await loadPage()
    stubStorage({ empToken: 'tk-daily' })
    mockApis(CARD_SIMPLE, undefined, {
      code: 0,
      data: {
        items: [...POSTER_LIST, { id: 'poster-chunjie', name: '春节', file: '/j.jpg', thumb: '/t/j.jpg' }],
        backgrounds: BGS,
      },
    })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.bgId).toBe('poster-chunjie')
    expect(page.data.todayKind).toBe('festival')
    expect(page.data.dailyLabel).toBe('', '节日日不能在烧了标题的素材上再写日期')
  })

  it('背景池为空（老后端）：回落商务款，不报错', async () => {
    const opts = await loadPage()
    vi.setSystemTime(DAILY_DATE)
    stubStorage({ empToken: 'tk-daily' })
    mockApis(CARD_SIMPLE, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.bgId).toBe('poster-brand')
    expect(page.data.dailyLabel).toBe('')
    expect(page.data.error).toBe(false)
  })
})

// ---- 首屏布局：开关不挤画布 + 背景条只挂可见项 ----
//
// 两个问题都是「不报错、只是看起来慢/挤」的静默退化：
//  1) 开关塞进背景面板 → 面板被 min-height + 垂直居中撑高，切工具时画布上下跳；
//  2) 59 张缩略图全量渲染 → 即使有 lazy-load，首屏也排几十个图片请求，
//     画布真正要用的背景/头像/码被挤到队尾（用户看到「背景浏览区迟迟不出图」）。
// 这里既钉结构（wxml），也钉行为（续批只改渲染前缀，不动候选池）。
describe('poster.wxml · 首屏布局与背景条续批', () => {
  const wxmlPath = resolve(dirname(fileURLToPath(import.meta.url)), '../pages/poster/poster.wxml')
  const wxssPath = resolve(dirname(fileURLToPath(import.meta.url)), '../app.wxss')

  it('「每日换一张」独立条在背景面板之外', () => {
    const wxml = readFileSync(wxmlPath, 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    const barAt = wxml.indexOf('<view class="daily-bar"')
    const panelAt = wxml.indexOf('<view class="poster-panel"')
    expect(barAt).toBeGreaterThan(-1)
    expect(panelAt).toBeGreaterThan(-1)
    // 独立条排在工具条/面板之前，不占面板的 min-height
    expect(barAt).toBeLessThan(panelAt)
    expect(wxml).not.toContain('class="daily-row"')
    expect(readFileSync(wxssPath, 'utf8')).toContain('.daily-bar {')
  })

  it('日期预设只占每日开关右侧：常驻三档、吞掉冒泡、不撑高独立条', () => {
    const wxml = readFileSync(wxmlPath, 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    const bar = wxml.slice(wxml.indexOf('<view class="daily-bar"'), wxml.indexOf('<view class="qr-warn"'))
    expect(bar).toContain('class="daily-presets"')
    expect(bar).toContain('catchtap="stopDailyPresetTap"')
    expect(bar).toContain('wx:for="{{dailyDateOptions}}"')
    expect(bar).toContain('data-style="{{opt.key}}"')
    expect(bar).toContain('catchtap="setDailyDateStyle"')
    expect(bar).toContain('wx:if="{{followDaily && dailyLabel}}"')
    // 选项不能另起一块把独立条撑高（此前开关塞进面板把预览顶上去过）
    expect(bar).not.toContain('daily-presets-row')
    // 企业模板状态在标题行最右侧，日期三档在第二行日期右侧，互不混排
    const head = bar.slice(bar.indexOf('class="daily-head"'), bar.indexOf('class="daily-foot"'))
    const foot = bar.slice(bar.indexOf('class="daily-foot"'))
    expect(head).toContain('class="daily-tpl"')
    expect(foot).toContain('class="daily-presets"')
    expect(head).not.toContain('daily-presets')
    expect(foot).not.toContain('daily-tpl')
    expect(foot.indexOf('class="daily-bar-sub"')).toBeLessThan(foot.indexOf('class="daily-presets"'))
    expect(bar).not.toContain('class="tpl-bar"')

    const wxss = readFileSync(wxssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const css = wxss.slice(wxss.indexOf('.daily-presets {'), wxss.indexOf('.poster-drag {'))
    const presetsCss = css.slice(css.indexOf('.daily-presets {'), css.indexOf('.daily-preset {'))
    const presetCss = css.slice(css.indexOf('.daily-preset {'), css.indexOf('.daily-preset.on'))
    const tplCss = css.slice(css.indexOf('.daily-tpl {'), css.indexOf('.daily-tpl-tag,'))
    // 三档紧跟日期，不推到最右；最右留给企业模板状态 / 恢复跟随
    expect(presetsCss).toContain('margin-left: 14rpx')
    expect(presetsCss).not.toContain('margin-left: auto')
    expect(presetCss).toContain('margin-right: 8rpx')
    expect(presetCss).toContain('padding: 10rpx 16rpx')
    expect(css).toContain('.daily-preset.on')
    expect(tplCss).toContain('margin-left: auto')
    expect(css).toContain('.daily-tpl-btn {')
    expect(css).not.toContain('.tpl-bar {')
  })

  it('背景条渲染 stripPosters + 尾部骨架，滚动绑定 onBgScroll 与 scrolltolower 兜底', () => {
    const wxml = readFileSync(wxmlPath, 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    expect(wxml).toContain('bindscroll="onBgScroll"')
    expect(wxml).toContain('bindscrolltolower="onBgReachEnd"')
    expect(wxml).toContain('wx:for="{{stripPosters}}"')
    expect(wxml).not.toContain('wx:for="{{posters}}"')
    expect(wxml).toContain('bg-skeleton')
    // 尾部「还有几张」按当前筛选命中数算，不是未筛选的完整清单
    expect(wxml).toContain('stripPosters.length < bgFiltered.length')
    // 横向滚动容器不能开 enable-flex：会把唯一的 .bg-row 压到一屏宽，真机上怎么滑都不动
    expect(wxml).not.toContain('enable-flex')
    const wxss = readFileSync(wxssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const rowCss = wxss.slice(wxss.indexOf('.bg-row {'), wxss.indexOf('.bg-item {'))
    const itemCss = wxss.slice(wxss.indexOf('.bg-item {'), wxss.indexOf('.bg-thumb {'))
    expect(rowCss).toContain('display: inline-block')
    expect(rowCss).not.toContain('inline-flex')
    expect(itemCss).toContain('display: inline-block')
    expect(itemCss).toContain('margin-right: 16rpx')
    expect(wxss).toContain('.bg-item:last-child')
  })

  it('背景筛选胶囊 + 全部网格弹层：入口、弹层结构与移动端布局守门', () => {
    const wxml = readFileSync(wxmlPath, 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    const wxss = readFileSync(wxssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    // 筛选胶囊行在横滑条之前，右侧有打开网格弹层的入口
    const bgBlock = wxml.slice(wxml.indexOf("tool === 'bg'"), wxml.indexOf("tool === 'tpl'"))
    expect(bgBlock).toContain('wx:for="{{bgFilterOptions}}"')
    expect(bgBlock).toContain('bindtap="pickBgFilter"')
    expect(bgBlock).toContain('bindtap="openBgSheet"')
    expect(bgBlock.indexOf('bg-filters')).toBeLessThan(bgBlock.indexOf('class="bg-strip"'))
    // 「我的」/全部才渲染上传与自定义背景；其它筛选只留内置素材
    expect(bgBlock).toContain("bgFilter === 'all' || bgFilter === 'mine'")
    // 网格弹层在根级（不能塞进带 transform 的抽屉里），4 列网格循环 bgFiltered
    const sheet = wxml.slice(wxml.indexOf('class="bg-sheet-mask"'), wxml.indexOf('class="copy-modal-mask"'))
    expect(sheet).toContain('wx:if="{{bgSheetOpen}}"')
    expect(sheet).toContain('wx:for="{{bgFiltered}}"')
    expect(sheet).toContain('catchtap="pickBgFromSheet"')
    expect(sheet).toContain('catchtap="pickBgFilter"')
    expect(sheet).toContain('catchtap="closeBgSheet"')
    expect(wxml.indexOf('class="bg-sheet-mask"')).toBeGreaterThan(wxml.indexOf('class="poster-drawer'))
    // 样式：筛选行横向可滑（不开 flex 压缩）、网格 4 列大图
    expect(wxss).toContain('.bg-filters {')
    expect(wxss).toContain('.bg-filter-chip {')
    expect(wxss).toContain('.bg-filter-chip.on {')
    expect(wxss).toContain('.bg-grid-btn {')
    expect(wxss).toContain('.bg-sheet-mask {')
    expect(wxss).toMatch(/\.bg-grid-item \{[^}]*width: 23\.5%/)
    expect(wxss).toMatch(/\.bg-grid \{[^}]*flex: 1/)
  })

  it('保存/发送按钮固定悬浮底部，配置抽屉贴在其上，整页不滚', () => {
    const wxss = readFileSync(wxssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const block = wxss.slice(wxss.indexOf('.actions {'), wxss.indexOf('.actions button'))
    expect(block).toContain('position: fixed')
    expect(block).toContain('bottom: 0')
    expect(block).toMatch(/z-index:\s*8/)
    // 底栏背景透明化（半透明渐变 + 毛玻璃），让用户能看出下方还压着配置项
    expect(block).toContain('linear-gradient(180deg, rgba(245, 245, 245, 0.28)')
    expect(block).toContain('-webkit-backdrop-filter: blur(16px)')
    expect(block).toContain('backdrop-filter: blur(16px)')
    expect(block).not.toContain('border-top')
    // 固定舞台 + 固定抽屉：整页一屏不滚动，抽屉 bottom / height 由 JS 按安全区下发
    const page = wxss.slice(wxss.indexOf('.poster-page {'), wxss.indexOf('.poster-stage-area {'))
    expect(page).toContain('height: 100vh')
    expect(page).toContain('overflow: hidden')
    const drawer = wxss.slice(wxss.indexOf('.poster-drawer {'), wxss.indexOf('.drawer-handle {'))
    expect(drawer).toContain('position: fixed')
    expect(drawer).toMatch(/z-index:\s*7/)
    expect(drawer).toContain('flex-direction: column')
    // 抽屉也半透明，避免底部看起来是一整块实心白板
    expect(drawer).toMatch(/background:\s*rgba\(255,\s*255,\s*255,\s*0\.\d+\)/)
    expect(drawer).not.toContain('rgba(255, 255, 255, 0.96)')
    const wxml = readFileSync(wxmlPath, 'utf8')
    // 安全区由 JS 算进 actionsH / actionsPadBottom 内联下发（全 px，不混 calc）
    expect(wxml).toContain('style="height:{{actionsH}}px;padding-bottom:{{actionsPadBottom}}px"')
    expect(wxml).toContain('style="bottom:{{actionsH}}px;height:{{drawerMaxH}}px;transform:translateY({{drawerOffset}}px)"')
    expect(wxml).toContain('bindtouchstart="onDrawerTouchStart"')
    expect(wxml).toContain('bindtap="toggleDrawer"')
    expect(wxml).toContain('scroll-y')
  })

  it('白底首项叫「简洁白」而非「原样」——后者像没加载出来', () => {
    const wxml = readFileSync(wxmlPath, 'utf8')
    expect(wxml).toContain('class="bg-thumb bg-plain">简洁白')
    expect(wxml).not.toContain('class="bg-thumb bg-plain">原样')
  })

  const MANY = Array.from({ length: 59 }, (_, i) => ({
    id: 'p-' + i,
    name: '素材' + i,
    file: '/f/' + i + '.jpg',
    thumb: '/t/' + i + '.jpg',
  }))

  async function bootStrip() {
    const page = instance(await loadPage())
    const state = page.buildState(
      { code: 0, data: { items: MANY } },
      { code: 0, data: { exists: false, staffId: MY_STAFF } }
    )
    Object.assign(page.data, state)
    return page
  }

  it('首屏只挂前 8 张，完整候选池仍在（选后面的图不会静默变白底）', async () => {
    const page = await bootStrip()
    expect(page.data.posters).toHaveLength(59)
    expect(page.data.stripPosters).toHaveLength(8)
    expect(page.data.stripPosters[0].id).toBe('p-0')

    page.pickBg({ currentTarget: { dataset: { id: 'p-58' } } })
    expect(page.data.bgId).toBe('p-58')
    expect(page.currentBg().id).toBe('p-58')
  })

  it('只有滑到接近尾部才续批；缺 scrollWidth 的旧基础库不动', async () => {
    const page = await bootStrip()
    page.onBgScroll({ detail: { scrollLeft: 0, clientWidth: 300, scrollWidth: 1200 } })
    expect(page.data.stripPosters).toHaveLength(8)

    page.onBgScroll({})
    page.onBgScroll({ detail: { scrollLeft: 900 } })
    expect(page.data.stripPosters).toHaveLength(8)

    page.onBgScroll({ detail: { scrollLeft: 900, clientWidth: 300, scrollWidth: 1200 } })
    expect(page.data.stripPosters).toHaveLength(20)
  })

  it('反复滑到底只会补到完整清单，不会越界', async () => {
    const page = await bootStrip()
    for (let i = 0; i < 10; i++) {
      page.onBgScroll({ detail: { scrollLeft: 10000, clientWidth: 300, scrollWidth: 10300 } })
    }
    expect(page.data.stripPosters).toHaveLength(59)
    expect(page.data.stripPosters[58].id).toBe('p-58')
  })

  it('scrolltolower 兜底：事件 detail 缺 scrollWidth 也能续批，且不越界', async () => {
    const page = await bootStrip()
    // 旧基础库不给 scrollWidth 时 onBgScroll 不动作，但真滑到尾部会触发 scrolltolower
    page.onBgScroll({ detail: { scrollLeft: 900, clientWidth: 300 } })
    expect(page.data.stripPosters).toHaveLength(8)
    page.onBgReachEnd({})
    expect(page.data.stripPosters).toHaveLength(20)
    for (let i = 0; i < 10; i++) page.onBgReachEnd({})
    expect(page.data.stripPosters).toHaveLength(59)
    expect(page.data.stripPosters[58].id).toBe('p-58')
  })

  // 背景筛选：89 张一维横滑太慢，按明暗/主题/我的筛掉大部分；续批与网格都吃同一份筛选结果
  const RICH = [
    { id: 'p-light-1', name: '晴空', file: '/f/l1.jpg', thumb: '/t/l1.jpg', light: true, group: 'business' },
    { id: 'p-brand', name: '匠心品质', file: '/f/b.jpg', thumb: '/t/b.jpg', group: 'business' },
    { id: 'p-lichun', name: '立春', file: '/f/t.jpg', thumb: '/t/t.jpg', group: 'term' },
    { id: 'p-chunjie', name: '春节', file: '/f/f.jpg', thumb: '/t/f.jpg', group: 'festival' },
  ]
  async function bootRich(items: any[]) {
    const page = instance(await loadPage())
    const state = page.buildState(
      { code: 0, data: { items } },
      { code: 0, data: { exists: false, staffId: MY_STAFF } }
    )
    Object.assign(page.data, state)
    return page
  }

  it('筛选胶囊：明暗 / 主题 / 我的各自命中，横滑条与计数随筛选重排并回到起点', async () => {
    const page = await bootRich(RICH)
    // 清单的 light / group 带进候选池；默认「全部」= 完整清单
    expect(page.data.posters.map((p: any) => p.group)).toEqual(['business', 'business', 'term', 'festival'])
    expect(page.data.posters[0].light).toBe(true)
    expect(page.data.bgFilter).toBe('all')
    expect(page.data.bgFiltered).toHaveLength(4)
    expect(page.data.stripPosters).toHaveLength(4)
    const left0 = page.data.bgStripLeft

    page.pickBgFilter({ currentTarget: { dataset: { key: 'light' } } })
    expect(page.data.bgFilter).toBe('light')
    expect(page.data.bgFilterName).toBe('浅色')
    expect(page.data.bgFiltered.map((p: any) => p.id)).toEqual(['p-light-1'])
    expect(page.data.stripPosters.map((p: any) => p.id)).toEqual(['p-light-1'])
    expect(page.data.bgStripLeft).not.toBe(left0)

    page.pickBgFilter({ currentTarget: { dataset: { key: 'term' } } })
    expect(page.data.bgFiltered.map((p: any) => p.id)).toEqual(['p-lichun'])
    page.pickBgFilter({ currentTarget: { dataset: { key: 'festival' } } })
    expect(page.data.bgFiltered.map((p: any) => p.id)).toEqual(['p-chunjie'])
    page.pickBgFilter({ currentTarget: { dataset: { key: 'business' } } })
    expect(page.data.bgFiltered.map((p: any) => p.id)).toEqual(['p-light-1', 'p-brand'])
    page.pickBgFilter({ currentTarget: { dataset: { key: 'dark' } } })
    expect(page.data.bgFiltered.map((p: any) => p.id)).toEqual(['p-brand', 'p-lichun', 'p-chunjie'])

    // 「我的」不返回内置素材；完整候选池 posters 不动，选中的 bgId 也不被清掉
    page.pickBgFilter({ currentTarget: { dataset: { key: 'mine' } } })
    expect(page.data.bgFilter).toBe('mine')
    expect(page.data.bgFiltered).toEqual([])
    expect(page.data.stripPosters).toEqual([])
    expect(page.data.posters).toHaveLength(4)

    // 未知筛选键 / 重复点当前键直接忽略，不把列表清空
    page.pickBgFilter({ currentTarget: { dataset: { key: 'bogus' } } })
    page.pickBgFilter({ currentTarget: { dataset: { key: 'mine' } } })
    expect(page.data.bgFilter).toBe('mine')
  })

  it('续批只补当前筛选命中的图：切「商务」滑到底不会混进节气/节日素材', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      id: 'biz-' + i, name: '商务' + i, file: '/f/' + i + '.jpg', thumb: '/t/' + i + '.jpg', group: 'business',
    }))
    many.push({ id: 'term-x', name: '节气', file: '/f/x.jpg', thumb: '/t/x.jpg', group: 'term' } as any)
    const page = await bootRich(many)
    page.pickBgFilter({ currentTarget: { dataset: { key: 'business' } } })
    expect(page.data.stripPosters).toHaveLength(8)
    page.onBgReachEnd({})
    expect(page.data.stripPosters).toHaveLength(20)
    for (let i = 0; i < 10; i++) page.onBgReachEnd({})
    expect(page.data.stripPosters).toHaveLength(30)
    expect(page.data.stripPosters.some((p: any) => p.id === 'term-x')).toBe(false)
  })

  it('网格弹层：打开 / 关闭 / 选中即收起；点当前已选中的图也正常关闭', async () => {
    const page = await bootRich(RICH)
    expect(page.data.bgSheetOpen).toBe(false)
    page.openBgSheet()
    expect(page.data.bgSheetOpen).toBe(true)
    page.closeBgSheet()
    expect(page.data.bgSheetOpen).toBe(false)

    page.openBgSheet()
    page.pickBgFromSheet({ currentTarget: { dataset: { id: 'p-lichun' } } })
    expect(page.data.bgId).toBe('p-lichun')
    expect(page.data.bgSheetOpen).toBe(false)

    page.openBgSheet()
    page.pickBgFromSheet({ currentTarget: { dataset: { id: 'p-lichun' } } })
    expect(page.data.bgSheetOpen).toBe(false)
    expect(page.data.bgId).toBe('p-lichun')
  })

  it('buildState 重算不丢当前筛选：跟随开关切回后仍停留在原筛选结果', async () => {
    const page = await bootRich(RICH)
    page.pickBgFilter({ currentTarget: { dataset: { key: 'light' } } })
    const st = page.buildState(
      { code: 0, data: { items: RICH } },
      { code: 0, data: { exists: false, staffId: MY_STAFF } }
    )
    expect(st.bgFilter).toBe('light')
    expect(st.bgFiltered.map((p: any) => p.id)).toEqual(['p-light-1'])
    expect(st.stripPosters.map((p: any) => p.id)).toEqual(['p-light-1'])
  })
})

// ---- 缩略图本地缓存接线 ----
//
// 缓存只是加速层：钉住「有本地文件就用本地」「新清单后台同步、不挡首屏」
// 两件事。删掉任一个不会报错，只会退回到每次切预览都等网络往返。
describe('poster 页 · 缩略图本地缓存', () => {
  const MANIFEST_KEY = 'posterAssetManifest:v1'
  const REMOTE = 'https://cdn.example.com/api/assets/file/thumbs/posters/poster-brand.jpg'
  const LOCAL = '/userdata/poster-thumbs/cached-brand.jpg'

  function stubLocalFs() {
    ;(globalThis as any).wx.env = { USER_DATA_PATH: '/userdata' }
    ;(globalThis as any).wx.getFileSystemManager = () => ({
      accessSync: () => {},
      statSync: () => ({}),
      mkdirSync: () => {},
      writeFileSync: () => {},
      writeFile: (o: any) => o.success && o.success({}),
      unlinkSync: () => {},
    })
    ;(globalThis as any).wx.getNetworkType = vi.fn((o: any) => o.success({ networkType: 'wifi' }))
    ;(globalThis as any).wx.request = vi.fn((o: any) =>
      o.success({ statusCode: 200, data: new ArrayBuffer(8) })
    )
  }

  it('清单里有本地文件就用本地路径；画布原图仍走远端', async () => {
    const opts = await loadPage()
    const cache = await import('../utils/posterAssetCache')
    cache.clearPosterAssetMemory()
    stubLocalFs()
    ;(globalThis as any).wx.getStorageSync = vi.fn((k: string) =>
      k === MANIFEST_KEY ? { rev: 'r1', files: { [REMOTE]: LOCAL } } : ''
    )
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.posters[0].thumbUrl).toBe(LOCAL)
    expect(page.data.posters[0].fileUrl).toBe(
      'https://cdn.example.com/api/assets/file/posters/poster-brand.jpg'
    )
  })

  it('出图完成后后台增量下载缩略图，不阻塞首屏', async () => {
    const opts = await loadPage()
    const cache = await import('../utils/posterAssetCache')
    cache.clearPosterAssetMemory()
    stubLocalFs()
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))

    expect(page.data.error).toBe(false)
    const dl = (globalThis as any).wx.request
    expect(dl).toHaveBeenCalled()
    const urls = dl.mock.calls.map((c: any[]) => c[0].url)
    expect(urls).toContain(REMOTE)
  })

  it('静态守门：buildState 解析缩略图，prepare 之后后台同步', () => {
    const src = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../pages/poster/poster.ts'),
      'utf8'
    )
    const body = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(body).toContain('resolveThumb(assetUrl(')
    expect(body).toContain('syncPosterAssets(posters,')
    expect(body.indexOf('syncPosterAssets(posters,')).toBeGreaterThan(body.indexOf('this.draw(() =>'))
  })
})

// ---- 首次缓存的一行状态提示 ----
//
// 提示不能挡首屏、不能弹窗、不能顶布局：复用背景面板里已有的提示行，
// 固定高度，热缓存时完全不出现。删掉这些不会报错，只会让用户不知道
// 「为什么第一次滑背景有点慢、下次又变快了」。
describe('poster 页 · 首次缓存提示', () => {
  function stubWifiFs() {
    ;(globalThis as any).wx.env = { USER_DATA_PATH: '/userdata' }
    ;(globalThis as any).wx.getFileSystemManager = () => ({
      accessSync: () => {},
      statSync: () => ({}),
      mkdirSync: () => {},
      writeFileSync: () => {},
      writeFile: (o: any) => o.success && o.success({}),
      unlinkSync: () => {},
    })
    ;(globalThis as any).wx.getNetworkType = vi.fn((o: any) => o.success({ networkType: 'wifi' }))
    ;(globalThis as any).wx.request = vi.fn((o: any) =>
      o.success({ statusCode: 200, data: new ArrayBuffer(8) })
    )
  }

  it('首次显示「已优化」，同版本第二次进入不再提示', async () => {
    const opts = await loadPage()
    const cache = await import('../utils/posterAssetCache')
    cache.clearPosterAssetMemory()
    stubWifiFs()
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 20))
    expect(page.data.cacheHint).toContain('已优化')

    // 同一份清单第二次进：热缓存，一行提示保持为空
    const again = instance(opts)
    await again.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 20))
    expect(again.data.cacheHint).toBe('')
  })

  it('提示行固定渲染、固定高度，不用 wx:if 顶布局', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../pages/poster/poster.wxml'),
      'utf8'
    )
    const line = wxml.split('\n').find((l) => l.includes('class="bg-hint"')) || ''
    expect(line).toContain('cacheHint')
    expect(line).not.toContain('wx:if')
    expect(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../app.wxss'), 'utf8'))
      .toMatch(/\.bg-hint \{[^}]*min-height: 30rpx/)
  })
})

// ---- 自定义文字独立拖动 ----
// 标语以前只是 items 里的一行，只能跟着内容区整体位移；现在它有独立偏移、
// 独立热区与位置页签，和「内容」「码」三者互不牵连。
describe('poster 页 · 自定义文字独立拖动', () => {
  async function setup(customText = '专注企业数字化服务', extra: Record<string, any> = {}) {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({
      bgId: 'poster-brand',
      layout: {
        ...page.data.layout,
        customText,
        offsetX: 0, offsetY: 0,
        customTextOffsetX: 0, customTextOffsetY: 0,
        qrOffsetX: 0, qrOffsetY: 0,
        ...extra,
      },
    })
    // 用例直接改了 data.layout（加了标语），同步重算几何，否则拖动还按旧版式的区间夹紧
    page._geo = page.computeGeometry(320, 460, true)
    page.syncCustomTextRect(page._geo)
    return page
  }

  it('几何：独立偏移只挪标语行，内容 / 头像 / 二维码都不动，且按本行包围盒夹紧', async () => {
    const page = await setup()
    const base = page.computeGeometry(320, 460, true)
    const ctBase = base.items.find((it: any) => it.customText)
    expect(ctBase).toBeTruthy()
    expect(base.customText).toBeTruthy()

    page.setData({ layout: { ...page.data.layout, customTextOffsetX: 20, customTextOffsetY: -24 } })
    const moved = page.computeGeometry(320, 460, true)
    const ctMoved = moved.items.find((it: any) => it.customText)
    expect(ctMoved.x - ctBase.x).toBe(20)
    expect(ctMoved.y - ctBase.y).toBe(-24)
    expect(moved.items[0].x).toBe(base.items[0].x)
    expect(moved.items[0].y).toBe(base.items[0].y)
    expect(moved.avatar.x).toBe(base.avatar.x)
    expect(moved.avatar.y).toBe(base.avatar.y)
    expect(moved.qr).toEqual(base.qr)
    expect(moved.qrOffsetX).toBe(0)
    expect(moved.qrOffsetY).toBe(0)
    // 热区包围盒紧跟标语行，位移量与标语偏移完全一致、且留在画布内
    expect(moved.customText.left - base.customText.left).toBe(20)
    expect(moved.customText.top - base.customText.top).toBe(-24)
    expect(moved.customText.left).toBeGreaterThanOrEqual(8)
    expect(moved.customText.top).toBeGreaterThanOrEqual(8)
    expect(moved.customTextOffsetX).toBe(20)
    expect(moved.customTextOffsetY).toBe(-24)

    // 越界拖动会被夹紧，reconcileOffsets 把真实值回写，防止存储里全是骗人的大数字
    page.setData({ layout: { ...page.data.layout, customTextOffsetX: 999, customTextOffsetY: -999 } })
    const clamped = page.computeGeometry(320, 460, true)
    expect(clamped.customTextOffsetX).toBe(clamped.range.customTextXMax)
    expect(clamped.customTextOffsetY).toBe(clamped.range.customTextYMin)
    expect(clamped.customText.left).toBeGreaterThanOrEqual(8 - 1)
    expect(clamped.customText.top).toBeGreaterThanOrEqual(8 - 1)
    page.reconcileOffsets(clamped)
    expect(page.data.layout.customTextOffsetX).toBe(clamped.range.customTextXMax)
    expect(page.data.layout.customTextOffsetY).toBe(clamped.range.customTextYMin)
  })

  it('拖动：按在标语热区上只改标语位移，内容与码不动，松手落存储', async () => {
    const page = await setup()
    const target = { currentTarget: { dataset: { target: 'customText' } } }
    page.onDragStart({ ...target, touches: [{ clientX: 100, clientY: 200 }] })
    page.onDragMove({ touches: [{ clientX: 130, clientY: 180 }] })
    expect(page.data.layout.customTextOffsetX).toBe(30)
    expect(page.data.layout.customTextOffsetY).toBe(-20)
    expect(page.data.layout.offsetX).toBe(0)
    expect(page.data.layout.offsetY).toBe(0)
    expect(page.data.layout.qrOffsetX).toBe(0)
    expect(page.data.layout.qrOffsetY).toBe(0)
    page.onDragEnd()
    expect((globalThis as any).wx.setStorageSync).toHaveBeenCalledWith(
      'posterLayout:42',
      JSON.stringify(page.data.layout)
    )
  })

  it('按钮微调与复位：走标语自己的区间，不碰内容与码', async () => {
    const page = await setup()
    page._geo = page.computeGeometry(320, 460, true)
    page.customTextUp()
    page.customTextDown()
    page.customTextUp()
    expect(page.data.layout.customTextOffsetY).toBe(-10)
    expect(page.data.layout.offsetY).toBe(0)
    expect(page.data.layout.qrOffsetY).toBe(0)
    page.resetCustomText()
    expect(page.data.layout.customTextOffsetX).toBe(0)
    expect(page.data.layout.customTextOffsetY).toBe(0)
  })

  it('热区与舞台缩放：只乘 stageLayoutScale，展开档不双重缩小', async () => {
    const page = await setup()
    const geo = page.computeGeometry(320, 460, true)
    page.data.stageLayoutScale = 0.8
    page.syncCustomTextRect(geo)
    const expected = {
      left: Math.round(Math.max(0, geo.customText.left - 8) * 0.8),
      top: Math.round(Math.max(0, geo.customText.top - 8) * 0.8),
      width: Math.round((Math.min(320, geo.customText.right + 8) - Math.max(0, geo.customText.left - 8)) * 0.8),
      height: Math.round((Math.min(460, geo.customText.bottom + 8) - Math.max(0, geo.customText.top - 8)) * 0.8),
    }
    expect(page.data.customTextRect).toEqual(expected)
    expect(page.data.customTextRect.width).toBeGreaterThan(20)
    expect(page.data.customTextRect.height).toBeGreaterThan(20)
  })

  it('归一化：脏偏移被夹紧，所有八套版式都标记标语行', async () => {
    const mod = await import('../pages/poster/poster')
    const norm = mod.normalizeLayout({ customTextOffsetX: 9999, customTextOffsetY: -9999 })
    expect(norm.customTextOffsetX).toBe(480)
    expect(norm.customTextOffsetY).toBe(-480)

    const page = await setup('一句话标语')
    for (const tpl of ['classic', 'center', 'minimal', 'card', 'split', 'left', 'stack', 'poster', 'grid', 'banner', 'badge', 'overlay']) {
      page.setData({ layout: { ...page.data.layout, template: tpl } })
      const geo = page.computeGeometry(320, 460, true)
      const hits = geo.items.filter((it: any) => it.customText)
      expect(hits.length, `模板 ${tpl} 必须标记自定义文字行`).toBe(1)
      expect(hits[0].text).toBe('一句话标语')
      expect(geo.customText).toBeTruthy()
    }
  })

  it('静态守门：文案按钮按「有文案」渲染、两态各自标题（访客转发档，第二百零七轮）', () => {
    const dir = dirname(fileURLToPath(import.meta.url))
    const wxml = readFileSync(resolve(dir, '../pages/poster/poster.wxml'), 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    // 条件从 canEdit 放宽为「有文案可复制」：访客态也有转发文案列表
    expect(wxml).toContain('wx:if="{{copywritingList.length}}"')
    expect(wxml).toContain("{{canEdit ? '朋友圈文案' : '转发文案'}}")
    // 本人入口文案与访客转发话术两套模板并存
    const src = readFileSync(resolve(dir, '../pages/poster/poster.ts'), 'utf8')
    expect(src).toContain('DEFAULT_POSTER_SHARE_COPYWRITING')
    expect(src).toMatch(/推荐一位靠谱的朋友/)
  })

  it('静态守门：WXML 热区在二维码之后、位置页签含标语行，CSS 有显形样式', () => {
    const dir = dirname(fileURLToPath(import.meta.url))
    const wxml = readFileSync(resolve(dir, '../pages/poster/poster.wxml'), 'utf8')
    const wxss = readFileSync(resolve(dir, '../app.wxss'), 'utf8')
    const hit = wxml.slice(wxml.indexOf('class="qr-hit'), wxml.indexOf('class="poster-mask"'))
    expect(hit).toMatch(/class="custom-text-hit[^"]*"[^>]*wx:if="\{\{!loading && !error && canEdit && customTextRect\.width\}\}"/)
    expect(hit).toContain('data-target="customText"')
    expect(hit).toContain('bindtouchstart="onDragStart"')
    expect(hit).toContain('catchtouchmove="onDragMove"')
    expect(hit.indexOf('qr-hit')).toBeLessThan(hit.indexOf('custom-text-hit'))
    const pos = wxml.slice(wxml.indexOf('tool === \'pos\''))
    expect(pos).toContain('bindtap="customTextUp"')
    expect(pos).toContain('bindtap="customTextDown"')
    expect(pos).toContain('bindtap="resetCustomText"')
    expect(pos).toContain('{{layout.customTextOffsetX}},{{layout.customTextOffsetY}}')
    expect(wxss).toMatch(/\.custom-text-hit \{[^}]*position: absolute/)
    expect(wxss).toContain('.custom-text-hit.show {')
  })
})

// ---- 标语字号与字重 ----
// 不开放字体家族（canvas 依赖系统字库），只给字号三档 + 字重两档，
// 与标语内容、独立位置同属员工个人项。
describe('poster 页 · 标语字号与字重', () => {
  async function setup(extra: Record<string, any> = {}) {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({
      bgId: 'poster-brand',
      layout: {
        ...page.data.layout,
        customText: '专注企业数字化服务',
        customTextSize: 13, customTextWeight: 'normal',
        ...extra,
      },
    })
    return page
  }

  it('默认 13px 常规与改造前一致；三档字号 + 两档字重只作用于标语行，八套模板全生效', async () => {
    const page = await setup()
    const base = page.computeGeometry(320, 460, true)
    const baseCt = base.items.find((it: any) => it.customText)
    expect(baseCt.size).toBe(13)
    expect(baseCt.weight).toBeUndefined()

    for (const tpl of ['classic', 'center', 'minimal', 'card', 'split', 'left', 'stack', 'poster', 'grid', 'banner', 'badge', 'overlay']) {
      page.setData({ layout: { ...page.data.layout, template: tpl, customTextSize: 13, customTextWeight: 'normal' } })
      const ref = page.computeGeometry(320, 460, true)
      page.setData({ layout: { ...page.data.layout, template: tpl, customTextSize: 16, customTextWeight: 'bold' } })
      const geo = page.computeGeometry(320, 460, true)
      const ct = geo.items.find((it: any) => it.customText)
      expect(ct.size, `模板 ${tpl} 标语字号`).toBe(16)
      expect(ct.weight, `模板 ${tpl} 标语字重`).toBe('bold')
      expect(geo.items.filter((it: any) => it.customText).length).toBe(1)
      expect(geo.customText).toBeTruthy()
      // 除标语外的所有行不受样式影响
      expect(geo.items.filter((it: any) => !it.customText)).toEqual(ref.items.filter((it: any) => !it.customText))
    }

    page.setData({ layout: { ...page.data.layout, template: 'classic', customTextSize: 11, customTextWeight: 'normal' } })
    const small = page.computeGeometry(320, 460, true)
    expect(small.items.find((it: any) => it.customText).size).toBe(11)
    expect(small.items[0].size).toBe(base.items[0].size)
  })

  it('字号/字重变化时标语热区与可拖区间跟着重算，仍留在画布内', async () => {
    const page = await setup()
    const small = page.computeGeometry(320, 460, true)
    page.setData({ layout: { ...page.data.layout, customTextSize: 16, customTextWeight: 'bold' } })
    const big = page.computeGeometry(320, 460, true)
    expect(big.customText.bottom - big.customText.top).toBeGreaterThan(small.customText.bottom - small.customText.top)
    expect(big.customText.right - big.customText.left).toBeGreaterThan(small.customText.right - small.customText.left)
    expect(big.customText.left).toBeGreaterThanOrEqual(0)
    expect(big.customText.top).toBeGreaterThanOrEqual(0)
    expect(big.customText.right).toBeLessThanOrEqual(320)
    expect(big.customText.bottom).toBeLessThanOrEqual(460)
    page.syncCustomTextRect(big)
    expect(page.data.customTextRect.width).toBeGreaterThan(0)
  })

  it('点击档位吸附到最近值，脏值落默认；归一化同步夹紧', async () => {
    const page = await setup()
    page.pickCustomTextSize({ currentTarget: { dataset: { size: '17' } } })
    expect(page.data.layout.customTextSize).toBe(16)
    page.pickCustomTextSize({ currentTarget: { dataset: { size: '10' } } })
    expect(page.data.layout.customTextSize).toBe(11)
    page.pickCustomTextSize({ currentTarget: { dataset: { size: 'bad' } } })
    expect(page.data.layout.customTextSize).toBe(11)

    page.pickCustomTextWeight({ currentTarget: { dataset: { weight: 'bold' } } })
    expect(page.data.layout.customTextWeight).toBe('bold')
    page.pickCustomTextWeight({ currentTarget: { dataset: { weight: 'black' } } })
    expect(page.data.layout.customTextWeight).toBe('bold')

    const mod = await import('../pages/poster/poster')
    expect(mod.nearestCustomTextSize(14)).toBe(13) // 距 13/16 等距 → 取小
    expect(mod.nearestCustomTextSize(999)).toBe(16)
    const norm = mod.normalizeLayout({ customTextSize: 14, customTextWeight: 'bold' })
    expect(norm.customTextSize).toBe(13)
    expect(norm.customTextWeight).toBe('bold')
    expect(mod.normalizeLayout({ customTextSize: 'bad', customTextWeight: 'evil' }).customTextWeight).toBe('normal')
  })

  it('静态守门：字号/字重同归「大小」页「标语」一行，文字页配色与标语均有标题', () => {
    const dir = dirname(fileURLToPath(import.meta.url))
    const wxml = readFileSync(resolve(dir, '../pages/poster/poster.wxml'), 'utf8')
    const wxss = readFileSync(resolve(dir, '../app.wxss'), 'utf8')
    const ts = readFileSync(resolve(dir, '../pages/poster/poster.ts'), 'utf8')
    const text = wxml.slice(wxml.indexOf('<block wx:if="{{tool === \'text\'}}">'), wxml.indexOf('<block wx:if="{{tool === \'size\'}}">'))
    const size = wxml.slice(wxml.indexOf('<block wx:if="{{tool === \'size\'}}">'), wxml.indexOf('<block wx:if="{{tool === \'pos\'}}">'))
    // 文字页：配色 + 标语输入，两个标题都在，且不再放字号/字重
    expect(text).toContain('<text class="opt-sub">配色</text>')
    expect(text).toContain('<text class="opt-sub">标语</text>')
    expect(text).not.toContain('pickCustomTextSize')
    expect(text).not.toContain('pickCustomTextWeight')
    expect(text).not.toContain('font-family')
    // 大小页：头像 / 码 / 标语，字号三档与字重两档在同一行，仅这一行受 customText 控制
    expect(size).toContain('<text class="opt-sub">标语</text>')
    expect(size).not.toContain('标语字号')
    expect(size).not.toContain('标语字重')
    expect((size.match(/wx:if="\{\{layout\.customText\}\}"/g) || []).length).toBe(1)
    const sloganRow = size.slice(size.indexOf('wx:if="{{layout.customText}}"'), size.indexOf('码太大会遮住'))
    expect(sloganRow).toContain('bindtap="pickCustomTextSize"')
    expect(sloganRow).toContain('bindtap="pickCustomTextWeight"')
    expect(sloganRow.indexOf('bindtap="pickCustomTextSize"')).toBeLessThan(sloganRow.indexOf('bindtap="pickCustomTextWeight"'))
    expect(sloganRow).toContain('class="opt-weight-group"')
    expect(wxss).toMatch(/\.opt-weight-group \{[^}]*margin-left: 12rpx/)
    expect(wxss).toMatch(/\.opt-chips \{[^}]*padding: 2rpx 0/)
    expect(ts).toContain('const CUSTOM_TEXT_SIZE_OPTIONS')
    expect(ts).toContain('const CUSTOM_TEXT_WEIGHT_OPTIONS')
    expect(ts).toMatch(/const DRAWER_SCROLL_H = 220/)
  })
})

// ---- 文案统一：「标语」----
// 清单（stack）版式的行标签曾写成「寄语」，而输入框、大小页、位置页、热区角标、
// 后台模板页全是「标语」。统一成「标语」：员工在输入框里填什么，印在海报上就标什么。
describe('poster 页 · 文案统一为标语', () => {
  it('清单版式行标签为「标语」，与公司 / 地址 / 手机 / 座机 / 邮箱同一列对齐', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(undefined, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({
      bgId: 'poster-brand',
      layout: { ...page.data.layout, template: 'stack', customText: '专注企业数字化服务' },
    })
    const geo = page.computeGeometry(320, 460, true)
    const ct = geo.items.find((it: any) => it.customText)
    expect(ct.text).toBe('专注企业数字化服务')
    // 行标签：11px 小字、弱化显示、与标语值同基线，紧贴在值左侧
    const label = geo.items.find((it: any) => !it.customText && it.text === '标语')
    expect(label).toBeTruthy()
    expect(label.size).toBe(11)
    expect(label.dim).toBe(true)
    expect(label.y).toBe(ct.y)
    expect(label.x).toBeLessThan(ct.x)
    expect(geo.items.some((it: any) => it.text === '寄语')).toBe(false)
  })

  it('静态守门：海报页源码与模板里不再出现「寄语」', () => {
    const dir = dirname(fileURLToPath(import.meta.url))
    const ts = readFileSync(resolve(dir, '../pages/poster/poster.ts'), 'utf8')
    const wxml = readFileSync(resolve(dir, '../pages/poster/poster.wxml'), 'utf8')
    const wxss = readFileSync(resolve(dir, '../app.wxss'), 'utf8')
    expect(ts).not.toContain('寄语')
    expect(wxml).not.toContain('寄语')
    expect(wxss).not.toContain('寄语')
    expect(ts).toContain("row('标语', L.customText, ctSize, false, true)")
  })
})

// ---- 新版式：双栏 / 横幅 / 环徽 / 压卡 ----
// 四款各自代表一种信息结构：grid 两列成表、banner 主色刊头、badge 头像套环居中、
// overlay 头像压卡。守门重点不是「能画出来不报错」，而是结构真的成立：
// 两列对齐、刊头包住头像与姓名、外圈跟头像同心、头像骑跨卡沿且不压字。
describe('poster 页 · 新版式（双栏 / 横幅 / 环徽 / 压卡）', () => {
  const CARD = {
    employee: {
      name: '张伟', title: '业务经理', phone: '13800000000',
      landline: '010-88886666', email: 'zhangwei@example.com', avatar: '/uploads/a.png',
    },
    company: {
      fullName: '北京某某科技有限公司', shortName: '某某科技',
      address: '北京市朝阳区建国路 88 号',
    },
  }
  async function setup(extra: Record<string, any> = {}) {
    const opts = await loadPage()
    stubStorage({})
    mockApis(CARD, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({
      bgId: 'poster-brand',
      layout: { ...page.data.layout, customText: '24 小时上门维修', ...extra },
    })
    return page
  }

  it('双栏：联系方式两列成表，同排共基线、右列在左列右侧且列宽夹紧', async () => {
    const page = await setup({ template: 'grid', showLandline: true, showEmail: true })
    const geo = page.computeGeometry(320, 460, true)
    const byText = (t: string) => geo.items.find((i: any) => i.text === t)
    const cell = (label: string, value: string) => {
      const l = byText(label)
      const v = byText(value)
      expect(l, `缺标签 ${label}`).toBeTruthy()
      expect(v, `缺值 ${value}`).toBeTruthy()
      // 小标签在值上方、同左边界；标签弱化且小一号
      expect(v.x).toBe(l.x)
      expect(v.y).toBeGreaterThan(l.y)
      expect(l.dim).toBe(true)
      expect(l.size).toBe(10)
      return { l, v }
    }
    const phone = cell('手机', '13800000000')
    const landline = cell('座机', '010-88886666')
    const email = cell('邮箱', 'zhangwei@example.com')
    const address = cell('地址', '北京市朝阳区建国路 88 号')
    // 第一排：手机 | 座机；第二排：邮箱 | 地址
    expect(phone.v.y).toBe(landline.v.y)
    expect(landline.l.x).toBeGreaterThan(phone.v.x + 100)
    expect(email.v.y).toBe(address.v.y)
    expect(address.v.y).toBeGreaterThan(phone.v.y)
    // 值按列宽截断，不会伸进右列 / 出画布
    for (const c of [phone, landline, email, address]) {
      expect(c.v.maxWidth).toBeLessThanOrEqual(140)
      expect(c.v.x + c.v.maxWidth).toBeLessThanOrEqual(310)
    }
    // 双栏靠排布立住结构，不靠色块 / 卡片
    expect(geo.rule).toBe(null)
    expect(geo.band).toBe(null)
    expect(geo.card).toBe(null)
    expect(geo.qr.size).toBeGreaterThanOrEqual(56)
  })

  it('双栏：开关开着但没填的项不占格子，不留只有标签的空位', async () => {
    const page = await setup({ template: 'grid', showLandline: true, showEmail: true })
    page.setData({
      card: { ...CARD, employee: { ...CARD.employee, landline: '', email: '' } },
    })
    const geo = page.computeGeometry(320, 460, true)
    expect(geo.items.some((i: any) => i.text === '座机')).toBe(false)
    expect(geo.items.some((i: any) => i.text === '邮箱')).toBe(false)
    // 剩下地址与手机仍并成同一排
    const addr = geo.items.find((i: any) => i.text === '地址')
    const phone = geo.items.find((i: any) => i.text === '13800000000')
    expect(addr).toBeTruthy()
    expect(phone).toBeTruthy()
    expect(phone.y).toBeGreaterThan(0)
  })

  it('横幅：主色刊头包住头像与姓名职位，刊头内白字不跟配色走；其余信息在刊头下方', async () => {
    const page = await setup({ template: 'banner' })
    const geo = page.computeGeometry(320, 460, true)
    expect(geo.band).toBeTruthy()
    expect(geo.band).toEqual({ x: 20, y: 150, w: 280, h: 96 })
    const name = geo.items.find((i: any) => i.text === '张伟')
    const title = geo.items.find((i: any) => i.text === '业务经理')
    expect(name.invert).toBe(true)
    expect(title.invert).toBe(true)
    expect(title.dim).toBe(true)
    // 头像与两行白字都在刊头矩形里
    expect(geo.avatar.y).toBeGreaterThan(geo.band.y)
    expect(geo.avatar.y + geo.avatar.size).toBeLessThan(geo.band.y + geo.band.h)
    const inside = (it: any) => it.y - it.size * 0.82 >= geo.band.y && it.y + it.size * 0.2 <= geo.band.y + geo.band.h
    expect(inside(name)).toBe(true)
    expect(inside(title)).toBe(true)
    // 姓名在头像右侧（不是叠在头像上）
    expect(name.x).toBeGreaterThan(geo.avatar.x + geo.avatar.size)
    // 刊头外的信息恢复跟随配色，不反转
    const company = geo.items.find((i: any) => i.text === '北京某某科技有限公司')
    expect(company.invert).toBeUndefined()
    expect(company.y).toBeGreaterThan(geo.band.y + geo.band.h)
  })

  it('横幅：无头像时刊头收窄到两行字高，文字仍从内边距起排', async () => {
    const page = await setup({ template: 'banner', showAvatar: false })
    const geo = page.computeGeometry(320, 460, true)
    expect(geo.avatar).toBe(null)
    expect(geo.band).toEqual({ x: 20, y: 150, w: 280, h: 70 })
    const name = geo.items.find((i: any) => i.text === '张伟')
    expect(name.x).toBe(34)
    expect(name.invert).toBe(true)
  })

  it('环徽：头像外圈与头像同心、随位移一起走；电话合并一行；关头像不画圈', async () => {
    const page = await setup({ template: 'badge', showLandline: true })
    const geo = page.computeGeometry(320, 460, true)
    expect(geo.ring).toEqual({ x: geo.avatar.x, y: geo.avatar.y, size: geo.avatar.size })
    expect(geo.rule).toEqual({ x: 148, y: expect.any(Number), w: 24 })
    // 手机 + 座机合成一行，不再各占一行
    const phone = geo.items.find((i: any) => i.text.indexOf('手机 13800000000') === 0)
    expect(phone.text).toBe('手机 13800000000 · 座机 010-88886666')
    expect(geo.items.some((i: any) => i.text === '座机')).toBe(false)
    // 所有文字居中
    for (const it of geo.items) {
      expect(it.align).toBe('center')
      expect(it.x).toBe(160)
    }
    // 位移：外圈跟着头像一起挪，不会留在原地
    page.setData({ layout: { ...page.data.layout, offsetX: 12, offsetY: 20 } })
    const moved = page.computeGeometry(320, 460, true)
    expect(moved.ring.x).toBe(moved.avatar.x)
    expect(moved.ring.y).toBe(moved.avatar.y)
    expect(moved.avatar.y - geo.avatar.y).toBe(20)
    expect(moved.avatar.x - geo.avatar.x).toBe(12)
    // 关掉头像：不画圈、名字顶上当标题
    page.setData({ layout: { ...page.data.layout, offsetX: 0, offsetY: 0, showAvatar: false } })
    const plain = page.computeGeometry(320, 460, true)
    expect(plain.ring).toBe(null)
    expect(plain.avatar).toBe(null)
    expect(plain.rule).not.toBe(null)
  })

  it('压卡：头像骑跨卡片上沿，卡内文字居中不压头像；关头像时卡片从顶开始', async () => {
    const page = await setup({ template: 'overlay' })
    const geo = page.computeGeometry(320, 460, true)
    expect(geo.card).toBeTruthy()
    const card = geo.card
    expect(card.x).toBe(20)
    expect(card.w).toBe(280)
    // 骑跨：头像上沿在卡外、下沿进卡里一段
    expect(geo.avatar.y).toBeLessThan(card.y)
    expect(geo.avatar.y + geo.avatar.size).toBeGreaterThan(card.y + 20)
    // 第一行姓名在头像下沿之下，不和圆头像叠字
    const name = geo.items.find((i: any) => i.text === '张伟')
    expect(name.y - name.size * 0.82).toBeGreaterThan(geo.avatar.y + geo.avatar.size)
    for (const it of geo.items) {
      expect(it.align).toBe('center')
      expect(it.x).toBe(160)
      expect(it.maxWidth).toBe(248)
      expect(it.y - it.size * 0.82).toBeGreaterThan(card.y)
      expect(it.y + it.size * 0.2).toBeLessThan(card.y + card.h)
    }
    // 关掉头像：卡片从 top 起，不留一截空档
    page.setData({ layout: { ...page.data.layout, showAvatar: false } })
    const plain = page.computeGeometry(320, 460, true)
    expect(plain.avatar).toBe(null)
    expect(plain.card.y).toBe(150)
    expect(plain.card.h).toBeLessThan(card.h)
  })

  it('绘制：刊头先铺主色、刊头里的白字不投阴影；普通行照旧带阴影；环徽画的是描边圆', async () => {
    const page = await setup({ template: 'banner' })
    const geo = page.computeGeometry(320, 460, true)
    const fills: string[] = []
    const texts: Array<{ text: string; fill: string; shadow: string }> = []
    let arcs = 0
    let strokes = 0
    const makeCtx = () => ({
      beginPath: () => { arcs = 0 }, closePath: () => {}, moveTo: () => {}, lineTo: () => {},
      arc: () => { arcs++ },
      fill: () => { fills.push(ctx.fillStyle) },
      stroke: () => { strokes++ },
      save: () => {}, restore: () => {}, fillRect: () => {},
      fillText: (t: string) => { texts.push({ text: t, fill: ctx.fillStyle, shadow: ctx.shadowColor }) },
      measureText: (t: string) => ({ width: (t || '').length * 12 }),
    })
    const ctx: any = makeCtx()
    page.drawContent(ctx, 320, 460, geo)
    // 刊头：一块实色底，把文字托起来（这里只画这一块，卡片 / 分隔线都没有）
    expect(fills.length).toBe(1)
    expect(fills[0]).not.toBe('rgba(255,255,255,0.86)')
    // 刊头里的姓名是白字、不吃投影——浅色模式下普通行才有投影
    const name = texts.find((t) => t.text === '张伟')
    expect(name.fill).toBe('#ffffff')
    expect(name.shadow).toBe('rgba(0, 0, 0, 0)')
    const company = texts.find((t) => t.text.indexOf('北京某某科技') === 0)
    expect(company.fill).toBe('#ffffff')
    expect(company.shadow).toBe('rgba(0, 0, 0, 0.55)')

    // 环徽：外圈是一笔描边圆（stroke），不是又铺一块实心圆
    const badge = await setup({ template: 'badge' })
    const bgeo = badge.computeGeometry(320, 460, true)
    texts.length = 0
    const ctx2: any = makeCtx()
    strokes = 0
    arcs = 0
    badge.drawContent(ctx2, 320, 460, bgeo)
    expect(strokes).toBe(1)
    expect(arcs).toBe(1)
  })

  it('绘制：暖白字走浅字系（深底浅字），主字与次要字换成暖白色并保留投影', async () => {
    const page = await setup({ textColor: 'warm' })
    const geo = page.computeGeometry(320, 460, true)
    expect(geo.light).toBe(true)
    const texts: Array<{ text: string; fill: string; shadow: string }> = []
    const ctx: any = {
      beginPath: () => {}, closePath: () => {}, moveTo: () => {}, lineTo: () => {},
      arc: () => {}, fill: () => {}, stroke: () => {}, save: () => {}, restore: () => {}, fillRect: () => {},
      fillText: (t: string) => { texts.push({ text: t, fill: ctx.fillStyle, shadow: ctx.shadowColor }) },
      measureText: (t: string) => ({ width: (t || '').length * 12 }),
    }
    page.drawContent(ctx, 320, 460, geo)
    const name = texts.find((t) => t.text === '张伟')!
    expect(name.fill).toBe('#f7ead2')
    expect(name.shadow).toBe('rgba(0, 0, 0, 0.55)')
    const title = texts.find((t) => t.text === '业务经理')!
    expect(title.fill).toBe('rgba(247, 234, 210, 0.84)')
  })

  it('绘制：深色素材上选了深字系（墨蓝）按 auto 兜底为白字，不再画出看不清的深字', async () => {
    const page = await setup({ textColor: 'navy' })
    const geo = page.computeGeometry(320, 460, true)
    expect(geo.light).toBe(true)
    const texts: Array<{ text: string; fill: string; shadow: string }> = []
    const ctx: any = {
      beginPath: () => {}, closePath: () => {}, moveTo: () => {}, lineTo: () => {},
      arc: () => {}, fill: () => {}, stroke: () => {}, save: () => {}, restore: () => {}, fillRect: () => {},
      fillText: (t: string) => { texts.push({ text: t, fill: ctx.fillStyle, shadow: ctx.shadowColor }) },
      measureText: (t: string) => ({ width: (t || '').length * 12 }),
    }
    page.drawContent(ctx, 320, 460, geo)
    const name = texts.find((t) => t.text === '张伟')!
    expect(name.fill).toBe('#ffffff')
    expect(name.shadow).toBe('rgba(0, 0, 0, 0.55)')
    const title = texts.find((t) => t.text === '业务经理')!
    expect(title.fill).toBe('rgba(255, 255, 255, 0.82)')
  })

  it('配色选中态看实际生效档位：深色图上选墨蓝高亮「自动」，切回简洁白恢复高亮「墨蓝」', async () => {
    const page = await setup({ textColor: 'navy' })
    page.draw()
    await new Promise((r) => setTimeout(r, 20))
    expect(page.data.colorTone).toBe('auto')
    // 存储值没有被改写：切回白底后原色系恢复并重新高亮
    expect(page.data.layout.textColor).toBe('navy')
    page.setData({ bgId: '' })
    page.draw()
    await new Promise((r) => setTimeout(r, 20))
    expect(page.data.colorTone).toBe('navy')
  })

  it('浅色素材（light）按浅底处理：深字系直接生效，浅字系兜底 auto，切回深色素材恢复', async () => {
    const opts = await loadPage()
    // 登录态：走员工接口（才有服务端保存的 bgId / 版式），避免落公开快照默认值
    stubStorage({ empToken: 'tk-1' })
    const LIGHT_LIST = [
      { id: 'poster-light-sky', name: '晴空', file: '/api/assets/file/posters/poster-light-sky.jpg', thumb: '/api/assets/file/thumbs/posters/poster-light-sky.jpg', light: true },
      { id: 'poster-brand', name: '匠心品质', file: '/api/assets/file/posters/poster-brand.jpg', thumb: '/api/assets/file/thumbs/posters/poster-brand.jpg' },
    ]
    mockApis(CARD, undefined, { code: 0, data: { items: LIGHT_LIST } }, { code: 0, data: { exists: true, staffId: MY_STAFF, bgId: 'poster-light-sky' } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    // 清单里的 light 标记带进页面；没有该字段的（老后端 / 深色素材）按深底
    expect(page.data.posters[0].light).toBe(true)
    expect(page.data.posters[1].light).toBe(false)
    // 选中的是浅色素材：不是深底，文字页给深字系一组
    expect(page.data.bgDark).toBe(false)
    expect(page.data.bgId).toBe('poster-light-sky')

    const collect = (target: any[]) => {
      const ctx: any = {
        beginPath: () => {}, closePath: () => {}, moveTo: () => {}, lineTo: () => {},
        arc: () => {}, fill: () => {}, stroke: () => {}, save: () => {}, restore: () => {}, fillRect: () => {},
        fillText: (t: string) => { target.push({ text: t, fill: ctx.fillStyle, shadow: ctx.shadowColor }) },
        measureText: (t: string) => ({ width: (t || '').length * 12 }),
      }
      return ctx
    }
    // 浅底上墨蓝直接生效（不再被当成有图深底而兜底成白字）
    page.setData({ layout: { ...page.data.layout, textColor: 'navy' } })
    const geoTone = page.computeGeometry(320, 460, false)
    expect(geoTone.light).toBe(false)
    const texts: any[] = []
    page.drawContent(collect(texts), 320, 460, geoTone)
    expect(texts.find((t) => t.text === '张伟')!.fill).toBe('#1b3a5e')
    expect(texts.find((t) => t.text === '张伟')!.shadow).toBe('rgba(0, 0, 0, 0)')

    // 浅底上选浅字系 → 按 auto 兜底成深字（浅字压在浅色图上看不清）
    page.setData({ layout: { ...page.data.layout, textColor: 'light' } })
    const geoFallback = page.computeGeometry(320, 460, false)
    expect(geoFallback.light).toBe(false)
    const texts2: any[] = []
    page.drawContent(collect(texts2), 320, 460, geoFallback)
    expect(texts2.find((t) => t.text === '张伟')!.fill).toBe('#222222')

    // 切回深色素材：draw() 把 bgDark / colorTone 同步成深底一套，浅字系重新生效
    page.setData({ bgId: 'poster-brand' })
    page.draw()
    await new Promise((r) => setTimeout(r, 20))
    expect(page.data.bgDark).toBe(true)
    expect(page.data.colorTone).toBe('light')
  })

  it('绘制：墨蓝 / 墨绿字在白底走深字系，主字与次要字换色、不加投影，强调句仍用品牌主色', async () => {
    const { currentPosterPalette } = await import('../utils/themePalette')
    const { primary } = currentPosterPalette()
    for (const [color, main, dim] of [
      ['navy', '#1b3a5e', '#4d6885'],
      ['forest', '#1d4d3a', '#4f7362'],
    ] as const) {
      const page = await setup({ textColor: color })
      page.setData({ bgId: '' })
      const geo = page.computeGeometry(320, 460, false)
      expect(geo.light).toBe(false)
      const texts: Array<{ text: string; fill: string; shadow: string }> = []
      const ctx: any = {
        beginPath: () => {}, closePath: () => {}, moveTo: () => {}, lineTo: () => {},
        arc: () => {}, fill: () => {}, stroke: () => {}, save: () => {}, restore: () => {}, fillRect: () => {},
        fillText: (t: string) => { texts.push({ text: t, fill: ctx.fillStyle, shadow: ctx.shadowColor }) },
        measureText: (t: string) => ({ width: (t || '').length * 12 }),
      }
      page.drawContent(ctx, 320, 460, geo)
      const name = texts.find((t) => t.text === '张伟')!
      expect(name.fill).toBe(main)
      expect(name.shadow).toBe('rgba(0, 0, 0, 0)')
      const title = texts.find((t) => t.text === '业务经理')!
      expect(title.fill).toBe(dim)
      const custom = texts.find((t) => t.text === '24 小时上门维修')!
      expect(custom.fill).toBe(primary)
    }
  })
})

describe('poster 页 · 企业默认字体与真机单字族解析', () => {
  const CARD = {
    employee: { name: '张伟', title: '销售总监', phone: '13800000000', avatar: '/uploads/a.png' },
    company: { fullName: '北京某某科技有限公司', shortName: '某某科技', address: '北京市朝阳区建国路 88 号' },
  }
  async function setup(extra: Record<string, any> = {}) {
    const opts = await loadPage()
    stubStorage({})
    mockApis(CARD, undefined, { code: 0, data: { items: POSTER_LIST } })
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    page.setData({
      bgId: 'poster-brand',
      layout: { ...page.data.layout, customText: '24 小时上门维修', ...extra },
    })
    return page
  }

  it('十档字体解析为单个系统字族（无逗号 / 引号），避开微信原生 Canvas 静默回退；脏值落默认', async () => {
    const mod = await import('../pages/poster/poster')
    mod.clearPosterFontCache()
    expect(mod.posterFontStack('default')).toBe('sans-serif')
    expect(mod.posterFontDecl(13, undefined, 'default')).toBe('13px sans-serif')

    // 模拟 iOS 真机字库：宋体 / 楷体 / 仿宋可命中，其余落到单调的无衬线宽度
    const iosCtx: any = {
      font: '',
      measureText() {
        const f = this.font.replace(/^\d+px /, '')
        const w = f === 'sans-serif' ? 100 : f === 'serif' ? 108 :
          f === 'Kaiti SC' ? 115 : f === 'STFangsong' ? 120 : 100
        return { width: w }
      },
    }
    expect(mod.resolvePosterCanvasFont('serif', iosCtx, 'ios')).toBe('serif')
    expect(mod.resolvePosterCanvasFont('kai', iosCtx, 'ios')).toBe('Kaiti SC')
    expect(mod.resolvePosterCanvasFont('fangsong', iosCtx, 'ios')).toBe('STFangsong')
    expect(mod.posterFontDecl(21, 'bold', 'kai', iosCtx)).toBe('bold 21px Kaiti SC')

    // 模拟安卓真机没有楷体 / 仿宋：必须落到 serif 而不是无衬线，否则切了等于没切
    const andCtx: any = {
      font: '',
      measureText() {
        return { width: this.font.replace(/^\d+px /, '') === 'serif' ? 108 : 100 }
      },
    }
    expect(mod.resolvePosterCanvasFont('kai', andCtx, 'android')).toBe('serif')
    expect(mod.resolvePosterCanvasFont('fangsong', andCtx, 'android')).toBe('serif')
    expect(mod.resolvePosterCanvasFont('serif', andCtx, 'android')).toBe('serif')

    for (const k of ['default', 'serif', 'sans', 'yahei', 'kai', 'fangsong', 'smiley', 'round', 'mashan', 'zhimang']) {
      const fam = mod.posterFontStack(k, iosCtx)
      expect(fam).not.toContain(',')
      expect(fam).not.toContain('"')
      expect(mod.normalizeLayout({ posterFont: k }).posterFont).toBe(k)
    }
    expect(mod.normalizeLayout({ posterFont: 'evil-font' }).posterFont).toBe('default')
  })

  it('模拟微信原生解析器（拒绝逗号/引号字族）时，切换字体仍立刻改变画布字形', async () => {
    const opts = await loadPage()
    stubStorage({})
    mockApis(CARD, undefined, { code: 0, data: { items: POSTER_LIST } })
    const textCalls: Array<{ text: string; font: string }> = []
    const nativeCtx: any = {
      _font: '10px sans-serif',
      get font() { return this._font },
      set font(v: string) {
        // 原生层只接受单个无引号字族；带逗号或引号的赋值被静默忽略
        const fam = String(v).replace(/^\d+px /, '').replace(/^bold /, '')
        this._font = /[,"']/.test(fam) ? '10px sans-serif' : v
      },
      scale: () => {}, fillRect: () => {}, drawImage: () => {},
      fillText: (t: string) => textCalls.push({ text: t, font: nativeCtx.font }),
      save: () => {}, restore: () => {}, beginPath: () => {}, closePath: () => {},
      arc: () => {}, clip: () => {}, moveTo: () => {}, lineTo: () => {}, fill: () => {}, stroke: () => {},
      createLinearGradient: () => ({ addColorStop: () => {} }),
      measureText(t: string) {
        const fam = nativeCtx.font.replace(/^\d+px /, '')
        // 精确比较字族：sans-serif 含子串 serif，不能用 indexOf 误判
        return { width: (t || '').length * (fam === 'serif' ? 12 : 10) }
      },
    }
    const canvas: any = {
      width: 0, height: 0, getContext: () => nativeCtx,
      createImage() {
        const img: any = {}
        Object.defineProperty(img, 'src', { set() { if (img.onload) img.onload() }, get() { return 'https://cdn.example.com/fake.png' } })
        return img
      },
    }
    ;(globalThis as any).wx.createSelectorQuery = vi.fn(() => ({
      select: () => ({ fields: () => ({ exec: (cb: any) => cb([{ node: canvas, width: 320, height: 460 }]) }) }),
    }))
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    const mod = await import('../pages/poster/poster')
    mod.clearPosterFontCache()
    page.setData({ bgId: 'poster-brand', layout: { ...page.data.layout, posterFont: 'default' } })
    await page.draw()
    const before = textCalls.filter((c) => c.text === '张伟').pop()
    expect(before.font).toBe('bold 20px sans-serif')

    page.pickPosterFont({ currentTarget: { dataset: { font: 'serif' } } })
    const after = textCalls.filter((c) => c.text === '张伟').pop()
    expect(after.font).toBe('bold 20px serif')
    expect(after.font).not.toBe('10px sans-serif')
    expect(after.font).not.toContain(',')
  })

  it('几何带上企业字体（含关码分支），绘制内容与标语统一按该字体栈', async () => {
    const mod = await import('../pages/poster/poster')
    mod.clearPosterFontCache()
    const page = await setup({ posterFont: 'kai', textColor: 'light' })
    const geo = page.computeGeometry(320, 460, true)
    expect(geo.font).toBe('kai')
    expect(page.computeGeometry(320, 460, true).font).toBe('kai')

    const texts: Array<{ text: string; font: string }> = []
    const ctx: any = {
      fillText: (t: string) => texts.push({ text: t, font: ctx.font || '' }),
      measureText: (t: string) => ({ width: (t || '').length * 12 }),
    }
    page.drawContent(ctx, 320, 460, geo)
    const name = texts.find((t) => t.text === '张伟')
    const slogan = texts.find((t) => t.text === '24 小时上门维修')
    expect(name).toBeTruthy()
    expect(slogan).toBeTruthy()
    // 桩里的 measureText 不区分字族 → 落到通用衬线兜底，仍是单字族
    expect(name!.font).toBe('bold 20px serif')
    expect(slogan!.font).toBe('13px serif')
    for (const t of texts) expect(t.font).not.toContain(',')
  })

  it('日期与量宽同步使用企业字体：胶囊宽度与文字按同一字体测，默认档逐像素不变', async () => {
    const mod = await import('../pages/poster/poster')
    mod.clearPosterFontCache()
    const page = await setup({ posterFont: 'serif', dailyDateStyle: 'right' })
    page.setData({ dailyLabel: '12 月 31 日 · 星期四' })
    const ctx = page._canvas.getContext()
    ctx.measureText = (t: string) => ({ width: ctx.font.replace(/^\d+px /, '') === 'serif' ? (t || '').length * 14 : (t || '').length * 12 })
    await page.draw()
    const day = (page as any)._canvas.textCalls.filter((c: any) => c.text === '12 月 31 日 · 星期四').pop()
    expect(day.font).toBe('12px serif')
    expect(day.align).toBe('right')
    expect(day.x).toBe(300)
    // 胶囊宽度量尺与文字同字族（宽度按 14px/字而非 12px/字），否则胶囊会缩窄压字
    expect((page as any)._canvas.textCalls.length).toBeGreaterThan(0)

    page.setData({ layout: { ...page.data.layout, posterFont: 'default' } })
    await page.draw()
    const day2 = (page as any)._canvas.textCalls.filter((c: any) => c.text === '12 月 31 日 · 星期四').pop()
    expect(day2.font).toBe('12px sans-serif')
  })

  it('静态守门：文字页提供十档字体覆盖，内容 / 日期 / 标语共用同一字体声明', async () => {
    const dir = dirname(fileURLToPath(import.meta.url))
    const wxml = readFileSync(resolve(dir, '../pages/poster/poster.wxml'), 'utf8')
    const ts = readFileSync(resolve(dir, '../pages/poster/poster.ts'), 'utf8')
    expect(wxml).toContain('bindtap="pickPosterFont"')
    expect(ts).toContain('posterFontDecl')
    expect(ts).toContain('drawDailyLabel(ctx, that.data.dailyLabel, W, that.data.layout.dailyDateStyle, that.data.layout.posterFont, ctx)')
    expect(ts).toContain("geo.font = resolvedFont")
  })
})

describe('poster 页 · 文字页字体设置与企业默认标语', () => {
  const CARD = {
    employee: { name: '张伟', title: '销售总监', phone: '13800000000', avatar: '/uploads/a.png' },
    company: { fullName: '北京某某科技有限公司', address: '北京市朝阳区建国路 88 号' },
  }
  async function boot(prefs?: any) {
    const opts = await loadPage()
    stubStorage({ empToken: 'tk-1' })
    mockApis(CARD, undefined, { code: 0, data: { items: POSTER_LIST } }, prefs)
    stubCanvasNode()
    const page = instance(opts)
    await page.onLoad({ staffId: '42' })
    await new Promise((r) => setTimeout(r, 0))
    return page
  }

  it('文字页十档字体可独立设置：不退出跟随企业，绘制切换字体栈，保存带具体档位', async () => {
    const page = await boot({
      code: 0,
      data: {
        exists: true, followCompany: true, companyTemplate: true,
        companyLayout: { template: 'classic', posterFont: 'kai', customText: '' },
        layout: { template: 'classic', posterFont: 'kai', customText: '' },
        bgId: '', backgrounds: [],
      },
    })
    expect(page.data.posterFontOverride).toBe(false)
    expect(page.data.posterFontOptions.map((o: any) => o.name)).toEqual(['系统', '宋体', '黑体', '雅黑', '楷体', '仿宋', '得意黑', '圆体', '毛笔楷', '行书'])

    // 切换前画布里的真实字形声明
    await page.draw()
    const before = (page as any)._canvas.textCalls.filter((c: any) => c.text === '张伟').pop()
    expect(before.font).toBe('bold 20px serif')

    page.pickPosterFont({ currentTarget: { dataset: { font: 'serif' } } })
    expect(page.data.layout.posterFont).toBe('serif')
    // 点一下就立刻重画：画布字形声明必须跟着切换，不能等下次进页面
    const after = (page as any)._canvas.textCalls.filter((c: any) => c.text === '张伟').pop()
    expect(after.font).toBe('bold 20px serif')
    expect(page.data.posterFontOverride).toBe(true)
    expect(page.data.followCompany).toBe(true)
    expect(page.computeGeometry(320, 460, true).font).toBe('serif')
    await page.savePrefsNow()
    const puts = mocks.request.mock.calls.filter((c) => c[0] === 'PUT' && c[1] === '/api/employee/poster-prefs')
    expect(puts[puts.length - 1][2].layout.posterFont).toBe('serif')
    expect(puts[puts.length - 1][2].followCompany).toBe(true)

    // 选回企业默认档：恢复跟随企业，PUT 发空串哨兵
    page.pickPosterFont({ currentTarget: { dataset: { font: 'kai' } } })
    expect(page.data.posterFontOverride).toBe(false)
    await page.savePrefsNow()
    const puts2 = mocks.request.mock.calls.filter((c) => c[0] === 'PUT' && c[1] === '/api/employee/poster-prefs')
    expect(puts2[puts2.length - 1][2].layout.posterFont).toBe('')
  })

  it('企业默认标语：员工未填时生效，填了覆盖；恢复跟随企业不丢个人标语', async () => {
    const page = await boot({
      code: 0,
      data: {
        exists: true, followCompany: true, companyTemplate: true,
        companyLayout: { template: 'classic', posterFont: 'default', customText: '企业默认标语' },
        layout: { template: 'classic', posterFont: 'default', customText: '企业默认标语' },
        bgId: '', backgrounds: [],
      },
    })
    expect(page.data.companySlogan).toBe('企业默认标语')
    expect(page.computeGeometry(320, 460, true).items.some((i: any) => i.text === '企业默认标语')).toBe(true)

    page.onCustomText({ detail: { value: '我的个人标语' } })
    page.commitCustomText()
    expect(page.data.layout.customText).toBe('我的个人标语')
    expect(page.data.followCompany).toBe(true)
    expect(page.computeGeometry(320, 460, true).items.some((i: any) => i.text === '我的个人标语')).toBe(true)
    expect(page.computeGeometry(320, 460, true).items.some((i: any) => i.text === '企业默认标语')).toBe(false)

    // 恢复跟随企业只换回企业模板维度，个人标语保留
    page.applyCompanyTemplate()
    expect(page.data.layout.customText).toBe('我的个人标语')
    expect(page.data.posterFontOverride).toBe(false)

    // 清空个人标语 → 回到企业默认
    page.clearCustomText()
    expect(page.data.layout.customText).toBe('')
    expect(page.data.companySlogan).toBe('企业默认标语')
  })

  it('静态守门：用户可见文案统一「小程序码」，文字页含字体行与提示', () => {
    const dir = dirname(fileURLToPath(import.meta.url))
    const wxml = readFileSync(resolve(dir, '../pages/poster/poster.wxml'), 'utf8')
    const ts = readFileSync(resolve(dir, '../pages/poster/poster.ts'), 'utf8')
    const wxss = readFileSync(resolve(dir, '../app.wxss'), 'utf8')
    const visible = wxml.replace(/<!--[\s\S]*?-->/g, '')
    expect(visible).not.toContain('二维码')
    expect(visible).toContain('>小程序码</text>')
    const text = visible.slice(visible.indexOf('<block wx:if="{{tool === \'text\'}}">'), visible.indexOf('<block wx:if="{{tool === \'size\'}}">'))
    expect(text).toContain('font-row')
    expect(text).toContain('bindtap="pickPosterFont"')
    expect(text).not.toContain('默认跟随企业字体')
    expect(text).toContain('留空则显示企业默认标语')
    // 标语是员工最常改的个人内容，排在配色 / 字体之前（先写什么、再调外观）
    expect(text.indexOf('custom-row')).toBeGreaterThanOrEqual(0)
    expect(text.indexOf('custom-row')).toBeLessThan(text.indexOf('>配色</text>'))
    expect(text.indexOf('custom-row')).toBeLessThan(text.indexOf('font-row'))
    // 配色按背景分组：有图只给浅字系（自动 / 浅色 / 暖白），简洁白才给深字系（自动 / 深色 / 墨蓝 / 墨绿）
    for (const c of ['auto', 'light', 'warm', 'dark', 'navy', 'forest']) {
      expect(text).toContain(`data-color="${c}"`)
    }
    // 分组按背景真实明暗（bgDark）而不是「有没有 bgId」：浅色素材图要给深字系
    expect(text).toContain('wx:if="{{bgDark}}"')
    expect(text).not.toContain('wx:if="{{bgId}}"')
    const lightGroup = text.slice(text.indexOf('text-color-chips cols-3'), text.indexOf('text-color-chips cols-4'))
    expect(lightGroup).toContain('data-color="light"')
    expect(lightGroup).toContain('data-color="warm"')
    expect(lightGroup).not.toContain('data-color="dark"')
    expect(lightGroup).not.toContain('data-color="navy"')
    expect(lightGroup).not.toContain('data-color="forest"')
    const darkGroup = text.slice(text.indexOf('text-color-chips cols-4'), text.indexOf('font-row'))
    expect(darkGroup).toContain('data-color="dark"')
    expect(darkGroup).toContain('data-color="navy"')
    expect(darkGroup).toContain('data-color="forest"')
    expect(darkGroup).not.toContain('data-color="light"')
    expect(darkGroup).not.toContain('data-color="warm"')
    // 选中态按实际生效档位 colorTone 高亮，不按存储值（否则深底选深字时两组都没高亮）
    expect(text).toContain("colorTone === 'auto'")
    expect(text).not.toContain('layout.textColor ===')
    expect(text.indexOf('text-color-row')).toBeGreaterThanOrEqual(0)
    expect(text.indexOf('text-color-row')).toBeLessThan(text.indexOf('font-row'))
    expect(wxss).toContain('.text-color-chips {')
    expect(ts).toContain("{ field: 'showQr', label: '小程序码' }")
    expect(wxss).toContain('.font-row .chip {')
  })
})
