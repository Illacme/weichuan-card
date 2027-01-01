// 名片首页：整个小程序的落地页，把「员工卡片 + 业绩分类 + 精选案例 + 服务 + 首页布局」
// 四次请求并行拼出来。
//
// 这页历史上出过两个只在真机上才看得见的错，测试专门钉住：
// 1) /api/card 的 employee/company/profile 在响应**根级**（不是 data 包裹）——
//    误读会让卡片页恒走 notFound，扫码进来的访客一律看到「员工不存在」；
// 2) loadAll 里 reject 直接冒泡出 async 函数会让页面永久停在「加载中…」。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackPayload } from './helpers/trackPayload'
import {
  installPageCapture,
  capturedPage,
  makeInstance,
  installWx,
  installApp,
  flush,
} from './helpers/harness'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
  companyId: 0,
  bindScene: vi.fn(),
  configChanged: vi.fn(async (): Promise<boolean> => false),
}))

// 启动标题以 app.json 为唯一真值源；测试不硬编码「微传名片」，
// 否则企业改了 app.json 标题，测试会假红，又退回「要改两处」。
const CONFIGURED_APP_NAME: string = JSON.parse(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../app.json'), 'utf8')
).window.navigationBarTitleText

vi.mock('../utils/request', () => ({
  request: mocks.request,
  assetUrl: (u: string) =>
    u ? (/^https?:\/\//i.test(u) ? u : `https://cdn.test${u.startsWith('/') ? '' : '/'}${u}`) : '',
  apiBaseUrl: () => 'https://api.test',
}))
vi.mock('../utils/tenant', () => ({
  getCompanyId: () => mocks.companyId,
  isPinned: () => false,
  bindCompanyFromScene: (...args: any[]) => mocks.bindScene(...args),
}))
vi.mock('../utils/configVersion', () => ({ configVersionChanged: () => mocks.configChanged() }))

let wxStub: any
let storage: Map<string, any>
let app: any

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  const installed = installWx()
  wxStub = installed.wx
  storage = installed.storage
  app = installApp({ myStaffId: 0 })
  mocks.request.mockClear()
  mocks.bindScene.mockClear()
  mocks.configChanged.mockClear()
  mocks.configChanged.mockResolvedValue(false)
  mocks.companyId = 0
})

async function page(query: any = { staffId: '42' }) {
  await import('../pages/index/index')
  const p = makeInstance(capturedPage())
  p.onLoad(query)
  await flush()
  return p
}

const card = (extra: any = {}) => ({
  code: 0,
  employee: { staffId: 42, name: '张伟', avatar: '/uploads/a.png', title: '工程师' },
  // mpEntryMode / mpEntryStaffId 是后台「企业管理」里配的默认入口，
  // 名片页拿它核对「本地缓存有没有偏离后台」（见 reconcileEntry）。
  // 默认值与 page() 的 staffId=42 一致 = 后台认可当前这位。
  company: {
    id: 7,
    companyId: 7,
    name: '朗汇机电有限公司',
    shortName: '朗汇机电',
    logo: '/uploads/logo.png',
    mpEntryMode: 'staff',
    mpEntryStaffId: 42,
  },
  profile: { cover: '/uploads/cover.png', videoUrl: '/uploads/intro.mp4' },
  ...extra,
})

const ach = (extra: any = {}) => ({
  code: 0,
  categories: [{ id: 1, name: '机电安装', icon: '/uploads/c1.png' }],
  featured: [{ id: 9, name: '厂房配电', cover: '/uploads/p9.jpg' }],
  ...extra,
})

const services = { code: 0, data: [{ id: 3, title: '维保', icon: '/uploads/s3.png' }] }
const layout = { code: 0, order: ['achievement', 'service'], bgImage: '/uploads/bg.jpg', bgMask: 60 }
// 0049 用：数量截断要能看出「取前 N 个」而不是随便砍几个
const manyAch = {
  code: 0,
  categories: [1, 2, 3, 4, 5].map((id) => ({ id, name: '分类' + id, icon: '/uploads/c' + id + '.png' })),
  featured: [1, 2, 3, 4].map((id) => ({ id, name: '案例' + id, cover: '/uploads/p' + id + '.jpg' })),
}

// 按 path 分发四次并行请求（loadAll 用 Promise.all 一次性打出去）
function mockApis(opt: { card?: any; ach?: any; svc?: any; layout?: any; fail?: boolean } = {}) {
  mocks.request.mockImplementation(async (_m: string, path: string): Promise<any> => {
    if (opt.fail) throw new Error('offline')
    if (path.startsWith('/api/card')) return opt.card ?? card()
    if (path === '/api/achievements') return opt.ach ?? ach()
    if (path === '/api/services') return opt.svc ?? services
    if (path === '/api/home-layout') return opt.layout ?? layout
    if (path === '/api/stat/track') return { code: 0 }
    if (path === '/api/employee/me') return { code: 0, data: { staffId: 42, avatar: '/uploads/a.png' } }
    return {}
  })
}

describe('index 首页', () => {
  // ---- 进入参数 ----

  // 用户 2026-11-25 反馈：配置「直接进指定员工」时，从名片墙 reLaunch 过来
  // 顶部会再闪一句裸的「加载中…」。首帧改为中性启动态；
  // 用户随后要求启动标题以 app.json 的名称为最高优先级（企业独立发布显示自己的标题）。
  it('启动标题优先用 app.json 配置名，后台 brand_name 不能盖过它', async () => {
    wxStub.setStorageSync('publicSettingsCache', JSON.stringify({ brand_name: '部署方品牌' }))
    mocks.request.mockReturnValueOnce(new Promise(() => {}))

    const p = await page({ staffId: '42' })

    expect(p.data.loading).toBe(true)
    expect(p.data.booting).toBe(true)
    expect(p.data.bootTitle).toBe(CONFIGURED_APP_NAME)
    expect(p.data.bootVisible).toBe(true)
    expect(p.data.bootFade).toBe(false)
    // 决策还没落定，伪造一个 transitionend 也不能把遮罩撤掉。
    p.onBootFadeEnd()
    expect(p.data.bootVisible).toBe(true)
  })

  it('后台没配 brand_name：启动标题仍来自配置文件，与后台状态无关', async () => {
    mocks.request.mockReturnValueOnce(new Promise(() => {}))

    const p = await page({ staffId: '42' })

    expect(p.data.loading).toBe(true)
    expect(p.data.bootTitle).toBe(CONFIGURED_APP_NAME)
    expect(p.data.bootVisible).toBe(true)
    expect(p.data.bootFade).toBe(false)
  })

  it('带 staffId：直接加载，不弹输入框', async () => {
    mockApis()
    const p = await page({ staffId: '42' })

    expect(p.data.staffId).toBe(42)
    expect(wxStub.showModal).not.toHaveBeenCalled()
    expect(p.data.employee.name).toBe('张伟')
    // 内容已经和 loading:false 同一帧就位，遮罩才开始淡出；淡出结束才撤节点。
    expect(p.data.booting).toBe(false)
    expect(p.data.bootFade).toBe(true)
    expect(p.data.bootVisible).toBe(true)
    p.onBootFadeEnd()
    expect(p.data.bootVisible).toBe(false)
  })

  // 扫小程序码进来，微信把参数塞进 scene（形如 staffId=12）
  it('从 scene 解析 staffId', async () => {
    mockApis()
    const p = await page({ scene: encodeURIComponent('staffId=12') })

    expect(p.data.staffId).toBe(12)
    // 四次内容请求都带竞态 signal（首页版本探针与首屏可并发），旧响应必须能被丢弃。
    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/card?staffId=12', undefined,
      expect.objectContaining({ aborted: expect.any(Boolean) }))
  })

  // 从「我的」页切回名片页：已登录员工用自己的编号，不必再输
  it('无参数时用 globalData.myStaffId 兜底', async () => {
    mockApis()
    app.globalData.myStaffId = 42
    const p = await page({})

    expect(p.data.staffId).toBe(42)
    expect(wxStub.showModal).not.toHaveBeenCalled()
  })

  // 无参数也无登录态（0114）：这里**绝不能**弹「输入员工编号」——那是开发期联调兜底。
  // 落点是裸启动落点：平台版 → 门户企业列表；独立版 → 企业门户页（utils/entry.entryLandingUrl）。
  // 名片墙 pages/team/team 已降级为员工内部页，匿名进去会被送回，不能再往那儿送。
  it('既无参数也无登录态：回裸启动落点（门户页），不弹输入框', async () => {
    mockApis()
    const p = await page({})

    expect(p.data.loading).toBe(false)
    // 本用例把租户桩成平台版（isPinned=false）→ 落门户企业列表
    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/portal/portal' })
    expect(wxStub.showModal).not.toHaveBeenCalled()
    // 没有 staffId 就不该去拉名片（否则会打一个 staffId=0 的请求回来）
    expect(mocks.request).not.toHaveBeenCalled()
  })

  // 平台模式下扫码/分享带 companyId 要粘滞到本机，企业内容才跟着走
  it('把 scene / companyId 交给租户绑定（平台模式粘滞）', async () => {
    mockApis()
    await page({ staffId: '42', scene: 'c=1', companyId: '7' })

    expect(mocks.bindScene).toHaveBeenCalledWith('c=1', '7')
  })

  // ---- 自定义顶栏 ----

  it('按状态栏高度算顶栏避让（44 + 44）', async () => {
    mockApis()
    const p = await page({ staffId: '42' })

    expect(p.data.statusBarHeight).toBe(44)
    expect(p.data.navHeight).toBe(88)
  })

  // ---- 四次请求的拼装 ----

  it('卡片字段取自响应根级，图片一律拼绝对 URL', async () => {
    mockApis()
    const p = await page({ staffId: '42' })

    expect(p.data.employee.avatar).toBe('https://cdn.test/uploads/a.png')
    expect(p.data.company.logo).toBe('https://cdn.test/uploads/logo.png')
    expect(p.data.profile.cover).toBe('https://cdn.test/uploads/cover.png')
    expect(p.data.profile.videoUrl).toBe('https://cdn.test/uploads/intro.mp4')
    expect(p.data.categories[0].icon).toBe('https://cdn.test/uploads/c1.png')
    expect(p.data.featured[0].cover).toBe('https://cdn.test/uploads/p9.jpg')
    expect(p.data.services[0].icon).toBe('https://cdn.test/uploads/s3.png')
    expect(p.data.loading).toBe(false)
  })

  // 视频地址漏了 assetUrl 是真实的线上故障：上传直传失败回退 multipart 时
  // 后端会返回 /uploads/xxx.mp4 相对路径，小程序 <video src> 不认，
  // 表现就是一块黑屏 + 00:00，没有任何报错弹窗（2026-11-05 用户截图）。
  it('视频地址补成绝对 URL；已经是外链的保持原样', async () => {
    mockApis()
    const p1 = await page({ staffId: '42' })
    expect(p1.data.profile.videoUrl).toBe('https://cdn.test/uploads/intro.mp4')

    mockApis({
      card: card({
        profile: {
          cover: '/uploads/cover.png',
          videoSource: 'url',
          videoUrl: 'https://other.cdn.example.com/a.mp4',
        },
      }),
    })
    const p2 = await page({ staffId: '42' })
    // 外链不能被拼到我们自己的服务域名下，否则必然 404
    expect(p2.data.profile.videoUrl).toBe('https://other.cdn.example.com/a.mp4')
  })

  // 备用地址只在主源失败那一刻才被请求：那时才发现是相对路径，表现就是
  // 「兜底也黑屏」，比没有兜底更迷惑。和主源同一套 assetUrl 规则。
  it('备用兜底地址也补成绝对 URL，外链保持原样', async () => {
    mockApis({
      card: card({
        profile: {
          cover: '/uploads/cover.png',
          videoSource: 'url',
          videoUrl: 'https://cdn.test/uploads/main.mp4',
          videoBackupUrl: '/uploads/backup.mp4',
        },
      }),
    })
    const p1 = await page({ staffId: '42' })
    expect(p1.data.profile.videoBackupUrl).toBe('https://cdn.test/uploads/backup.mp4')

    mockApis({
      card: card({
        profile: {
          cover: '/uploads/cover.png',
          videoSource: 'url',
          videoUrl: 'https://cdn.test/uploads/main.mp4',
          videoBackupUrl: 'https://other.cdn.example.com/backup.mp4',
        },
      }),
    })
    const p2 = await page({ staffId: '42' })
    expect(p2.data.profile.videoBackupUrl).toBe('https://other.cdn.example.com/backup.mp4')
  })

  // 迁移 0038 之前部署的后端不下发这一列：缺字段要归一成空串，
  // 不能把 undefined 塞进 WXML（组件会拿到字符串 "undefined" 之类的怪值）。
  it('后端没下发备用地址时归一为空串', async () => {
    mockApis()
    const p = await page({ staffId: '42' })
    expect(p.data.profile.videoBackupUrl).toBe('')
  })

  it('首页布局：order 生效，背景图与遮罩浓度换算成 0~1', async () => {
    mockApis()
    const p = await page({ staffId: '42' })

    expect(p.data.homeOrder).toEqual(['achievement', 'service'])
    expect(p.data.bgImage).toBe('https://cdn.test/uploads/bg.jpg')
    expect(p.data.bgMask).toBe(60)
    expect(p.data.bgMaskAlpha).toBeCloseTo(0.6)
  })

  // 顶部主色浓度：后台滑杆 0~100 → alpha 0~1，fade 恒为 top×0.9（渐变单调递减）
  it('顶部主色浓度 75：top=0.75、fade=0.675，注入 wxml 渐变', async () => {
    mockApis({ layout: { ...layout, bgGradientStrength: 75 } })
    const p = await page({ staffId: '42' })

    expect(p.data.bgGradientStrength).toBe(75)
    expect(p.data.bgGradientAlpha).toBeCloseTo(0.75)
    expect(p.data.bgGradientFadeAlpha).toBeCloseTo(0.675)
  })

  // 缺省 100（原色，存量零突变）与显式 0（几乎不显主色）都要正确——
  // 0 是最容易被 || 误判成缺省弹回 100 的值。
  it('顶部浓度缺省=100 原色；显式 0 不被当缺省吞掉', async () => {
    mockApis()
    const p1 = await page({ staffId: '42' })
    expect(p1.data.bgGradientStrength).toBe(100)
    expect(p1.data.bgGradientAlpha).toBeCloseTo(1)
    expect(p1.data.bgGradientFadeAlpha).toBeCloseTo(0.9)

    mockApis({ layout: { ...layout, bgGradientStrength: 0 } })
    const p2 = await page({ staffId: '42' })
    expect(p2.data.bgGradientStrength).toBe(0)
    expect(p2.data.bgGradientAlpha).toBeCloseTo(0)
  })

  it('顶部浓度越界被钳制到 0~100（防旧后端脏值让 alpha>1）', async () => {
    mockApis({ layout: { ...layout, bgGradientStrength: 999 } })
    const p = await page({ staffId: '42' })
    expect(p.data.bgGradientStrength).toBe(100)
    expect(p.data.bgGradientAlpha).toBeCloseTo(1)
  })

  // 0049：后台三项展示配置必须在首页真正生效，不能只存库不呈现。
  it('业绩分类按后台数量截断：取前 N 个，0=隐藏分类网格', async () => {
    mockApis({ ach: manyAch, layout: { ...layout, categoryLimit: 2 } })
    const p = await page({ staffId: '42' })
    expect(p.data.categories.map((c: any) => c.id)).toEqual([1, 2])
    expect(p.data.categoryLimit).toBe(2)

    // 0 是合法的「隐藏」，不能用 || 兜底成 20
    mockApis({ ach: manyAch, layout: { ...layout, categoryLimit: 0 } })
    const p0 = await page({ staffId: '42' })
    expect(p0.data.categories).toEqual([])
    expect(p0.data.categoryLimit).toBe(0)
  })

  it('首页透传完整精选列表 + 每页张数 + 效果；截断交给组件，0 也能下发', async () => {
    const few = { code: 0, categories: [], featured: manyAch.featured.slice(0, 2) }
    mockApis({ ach: few, layout: { ...layout, featuredCount: 3, featuredEffect: 'flip' } })
    const p = await page({ staffId: '42' })
    expect(p.data.featured.length).toBe(2) // 首页不截断，组件按 3 分页后只有一页 2 张
    expect(p.data.featuredCount).toBe(3)
    expect(p.data.featuredEffect).toBe('flip')

    mockApis({ ach: manyAch, layout: { ...layout, featuredCount: 1, featuredEffect: 'fade' } })
    const p1 = await page({ staffId: '42' })
    expect(p1.data.featured.map((f: any) => f.id)).toEqual([1, 2, 3, 4])
    expect(p1.data.featuredCount).toBe(1)

    // 0 是合法的「不显示精选」，不能用 || 兜底成 3；列表仍下发，由组件按 0 不渲染
    mockApis({ ach: manyAch, layout: { ...layout, featuredCount: 0 } })
    const p0 = await page({ staffId: '42' })
    expect(p0.data.featured.map((f: any) => f.id)).toEqual([1, 2, 3, 4])
    expect(p0.data.featuredCount).toBe(0)
  })

  it('展示数量越界钳制、未知效果回落 static（防旧后端脏值）', async () => {
    mockApis({
      ach: manyAch,
      layout: { ...layout, categoryLimit: -5, featuredCount: 99, featuredEffect: 'carousel-3d' },
    })
    const p = await page({ staffId: '42' })
    expect(p.data.categoryLimit).toBe(0)
    expect(p.data.categories).toEqual([])
    expect(p.data.featuredCount).toBe(3)
    expect(p.data.featured.map((f: any) => f.id)).toEqual([1, 2, 3, 4])
    expect(p.data.featuredEffect).toBe('static')

    mockApis({
      ach: manyAch,
      layout: { ...layout, featuredCount: -1 },
    })
    const p2 = await page({ staffId: '42' })
    expect(p2.data.featuredCount).toBe(0) // 负数钳到 0，而不是被当缺省弹回 3
  })

  // 业绩区在首页 → 箭头朝下（滚过去）；被布局隐藏 → 朝右（跳案例页）
  it('业绩区在首页时箭头朝下', async () => {
    mockApis()
    const p = await page({ staffId: '42' })

    expect(p.data.caseArrow).toBe('▾')
  })

  it('业绩区被隐藏时箭头朝右', async () => {
    mockApis({ layout: { code: 0, order: ['service'] } })
    const p = await page({ staffId: '42' })

    expect(p.data.caseArrow).toBe('▸')
  })

  it('布局接口没给 order 时回落默认顺序', async () => {
    mockApis({ layout: { code: 0 } })
    const p = await page({ staffId: '42' })

    expect(p.data.homeOrder).toEqual(['achievement', 'service'])
  })

  it('员工已停用（code=2）：显示停用态而不是「不存在」', async () => {
    mockApis({ card: { code: 2 } })
    const p = await page({ staffId: '42' })

    expect(p.data.disabled).toBe(true)
    expect(p.data.notFound).toBe(false)
    expect(p.data.loading).toBe(false)
  })

  it('员工不存在（code=1）：notFound 并提示', async () => {
    mockApis({ card: { code: 1 } })
    const p = await page({ staffId: '42' })

    expect(p.data.notFound).toBe(true)
    expect(wxStub.showToast).toHaveBeenCalledWith({ title: '员工不存在', icon: 'none' })
    expect(p.data.loading).toBe(false)
  })

  it('card 里没有 employee 字段也按不存在处理', async () => {
    mockApis({ card: { code: 0 } })
    const p = await page({ staffId: '42' })

    expect(p.data.notFound).toBe(true)
  })

  // 回归：reject 冒泡出 async 函数会让页面永远停在「加载中…」（真实缺陷）
  it('请求异常：落到错误态且 loading 必须落下', async () => {
    mockApis({ fail: true })
    const p = await page({ staffId: '42' })

    expect(p.data.error).toBe(true)
    expect(p.data.loading).toBe(false)
    expect(p.data.booting).toBe(false)
    expect(p.data.bootFade).toBe(true)
    // 错误态自带可截图诊断行：失败接口 / 包 hash / 环境都在，审核驳回截图即可判读
    expect(Array.isArray(p.data.errorDiag)).toBe(true)
    expect(p.data.errorDiag.length).toBeGreaterThan(0)
    expect(p.data.errorDiag.join('\n')).toContain('失败接口：')
    expect(p.data.errorDiag.join('\n')).toContain('前端包：')
  })

  // 0067 版本探针与首屏 loadAll 并发：旧响应后回来不能盖掉刚拉到的新配置。
  it('版本自动刷新与首屏并发时，旧响应不覆盖新配置', async () => {
    const oldCard = card({ employee: { staffId: 42, name: '旧张伟', avatar: '/uploads/a.png', title: '工程师' } })
    const freshCard = card({ employee: { staffId: 42, name: '新张伟', avatar: '/uploads/a.png', title: '工程师' } })
    let cardCall = 0
    let releaseOld: (v: any) => void = () => {}
    const slowCard = new Promise<any>((resolve) => { releaseOld = resolve })

    mocks.request.mockImplementation(async (_m: string, path: string): Promise<any> => {
      if (path.startsWith('/api/card')) {
        cardCall++
        return cardCall === 1 ? slowCard : freshCard
      }
      if (path === '/api/achievements') return ach()
      if (path === '/api/services') return services
      if (path === '/api/home-layout') return layout
      if (path === '/api/stat/track') return { code: 0 }
      if (path === '/api/employee/me') return { code: 0, data: { staffId: 42, avatar: '/uploads/a.png' } }
      return {}
    })
    mocks.configChanged.mockResolvedValue(true)

    await import('../pages/index/index')
    const p = makeInstance(capturedPage())
    p.onLoad({ staffId: '42' })
    await flush()

    // onShow 里的版本探针触发第二轮 loadAll（silent），拿到的是新配置
    p.onShow()
    await flush()
    expect(p.data.employee.name).toBe('新张伟')

    // 首屏那次旧响应此时才回来：必须被 latest-guard 丢弃
    releaseOld(oldCard)
    await flush()
    expect(p.data.employee.name).toBe('新张伟')
  })

  // ---- 访问埋点 ----

  it('加载成功后上报一次访问', async () => {
    mockApis()
    await page({ staffId: '42' })

    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(1)
    expect(trackPayload(tracks[0][2])).toEqual({ staffId: 42, eventType: 'visit' })
  })

  // onShow 每次显示都会触发；不去重的话「我的」↔名片来回切几下访问量就虚高
  it('同一员工多次 onShow 只上报一次访问', async () => {
    mockApis()
    const p = await page({ staffId: '42' })
    const before = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track').length

    p.onShow()
    p.onShow()
    await flush()

    const after = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track').length
    expect(after).toBe(before)
  })

  // 时序兜底：真机上 onLoad 之后立刻会 onShow，而 staffId 可能要等解析完成才就绪。
  // 只挂 onShow 会漏计，所以 loadAll 成功后要再补一次 trackVisit（内部按 staffId 去重）。
  //
  // 这条用例原先是「弹窗输入编号进入时也计入访问」——弹窗那条路径已随「裸启动改跳
  // 名片墙」删掉了，但**时序不变量本身还在**，所以按真机顺序手工驱动一遍来守它。
  it('onShow 早于 staffId 就绪时，加载完成后补报访问', async () => {
    mockApis()
    const p = await page({ staffId: '42' })
    const tracks = () => mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    const before = tracks().length

    // 回到「staffId 尚未解析出来」的时刻，模拟 onShow 先到
    p.data.staffId = 0
    p.data.lastVisitStaffId = 0
    p.onShow()
    await flush()
    expect(tracks().length).toBe(before) // 没有 staffId 就什么都不报

    // staffId 就绪 → loadAll 末尾那次 trackVisit 补上
    p.setData({ staffId: 42 })
    p.trackVisit()
    expect(tracks().length).toBe(before + 1)
    expect(trackPayload(tracks()[before][2])).toEqual({ staffId: 42, eventType: 'visit' })
  })

  // ---- 顶栏「我的」入口 ----

  it('未登录：顶栏不显示头像', async () => {
    mockApis()
    const p = await page({ staffId: '42' })
    p.onShow()
    await flush()

    expect(p.data.meAvatar).toBe('')
    expect(mocks.request.mock.calls.some((c) => c[1] === '/api/employee/me')).toBe(false)
  })

  it('已登录：顶栏显示员工头像（绝对 URL）', async () => {
    mockApis()
    storage.set('empToken', 'tk-1')
    const p = await page({ staffId: '42' })
    p.onShow()
    await flush()

    expect(p.data.meAvatar).toBe('https://cdn.test/uploads/a.png')
  })

  it('取资料失败：静默清空头像，不弹错（游客不该被报错骚扰）', async () => {
    mockApis()
    storage.set('empToken', 'tk-1')
    const p = await page({ staffId: '42' })
    wxStub.showToast.mockClear()
    mocks.request.mockImplementation(async (_m: string, path: string): Promise<any> => {
      if (path === '/api/employee/me') throw new Error('401')
      return { code: 0 }
    })

    p.onShow()
    await flush()

    expect(p.data.meAvatar).toBe('')
    expect(wxStub.showToast).not.toHaveBeenCalled()
  })

  // ---- 首页海报入口「今日新」角标（第二百一十轮）----
  // 复用 loadMeInfo 的 /api/employee/me：只在登录员工本人看自己名片、且当天
  // 未保存海报时亮；访客态 / 看别人名片 / 退出登录都不亮，避免语义误导。
  const mockMePosterRemind = (posterRemind: boolean) => {
    mocks.request.mockImplementation(async (_m: string, path: string): Promise<any> => {
      if (path === '/api/employee/me') {
        return { code: 0, data: { staffId: 42, avatar: '/uploads/a.png' }, posterRemind }
      }
      if (path.startsWith('/api/card')) return card()
      if (path === '/api/achievements') return ach()
      if (path === '/api/services') return services
      if (path === '/api/home-layout') return layout
      return { code: 0 }
    })
  }

  it('本人看自己名片 + 当天未保存海报 → 首页海报入口亮「今日新」', async () => {
    mockMePosterRemind(true)
    storage.set('empToken', 'tk-1')
    const p = await page({ staffId: '42' })
    p.onShow()
    await flush()
    expect(p.data.posterRemind).toBe(true)
  })

  it('访客态 / 看别人名片 / 后端 posterRemind=false → 首页角标不亮', async () => {
    mockMePosterRemind(true)
    storage.set('empToken', 'tk-1')
    let p = await page({ staffId: '99' }) // 登录了，但看的是别人名片
    p.onShow()
    await flush()
    expect(p.data.posterRemind).toBe(false)

    mockMePosterRemind(false)
    p = await page({ staffId: '42' }) // 看自己，但今天已经保存过海报
    p.onShow()
    await flush()
    expect(p.data.posterRemind).toBe(false)

    storage.delete('empToken')
    mockMePosterRemind(true)
    p = await page({ staffId: '42' }) // 未登录访客
    p.onShow()
    await flush()
    expect(p.data.posterRemind).toBe(false)
  })

  it('首页「今日新」角标受 posterRemind 控制，且只在海报入口卡内（源码级）', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/index/index.wxml'),
      'utf-8',
    )
    const posterCard = wxml.slice(
      wxml.indexOf('class="section mp-poster-entry"'),
      wxml.indexOf('<!-- P2 自定义字段'),
    )
    expect(posterCard).toContain('wx:if="{{posterRemind}}" aria-label="今日有新海报"')
    expect(posterCard).not.toContain('goTeam')
  })

  // ---- 「查看案例」 ----

  it('没有分类：提示暂无案例，不跳转', async () => {
    mockApis({ ach: { code: 0, categories: [], featured: [] } })
    const p = await page({ staffId: '42' })

    p.onEnterCase()

    expect(wxStub.showToast).toHaveBeenCalledWith({ title: '暂无案例', icon: 'none' })
    expect(wxStub.pageScrollTo).not.toHaveBeenCalled()
    expect(wxStub.navigateTo).not.toHaveBeenCalled()
  })

  it('业绩区在首页：滚动到该区块（不离开名片页）', async () => {
    mockApis()
    const p = await page({ staffId: '42' })

    p.onEnterCase()

    expect(wxStub.pageScrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ selector: '#sec-achievement' })
    )
    expect(wxStub.navigateTo).not.toHaveBeenCalled()
  })

  it('业绩区被隐藏：跳全部案例列表', async () => {
    mockApis({ layout: { code: 0, order: ['service'] } })
    const p = await page({ staffId: '42' })

    p.onEnterCase()

    expect(wxStub.navigateTo).toHaveBeenCalledWith({
      url: '/pages/project/list/list?categoryId=0&staffId=42',
    })
  })

  // ---- 分享 ----

  // 0116：默认转发标题改为「姓名 · 职位 | 企业简称」，聊天列表里一眼认出是谁发的
  it('分享：标题按默认模板「姓名 · 职位 | 企业简称」渲染，路径带 staffId 与 companyId', async () => {
    mockApis()
    mocks.companyId = 5
    const p = await page({ staffId: '42' })

    const share = p.onShareAppMessage()

    expect(share.title).toBe('张伟 · 工程师 | 朗汇机电')
    expect(share.path).toBe('/pages/index/index?staffId=42&companyId=5')
  })

  it('没有简称时用全称', async () => {
    mockApis({
      card: card({ company: { fullName: '朗汇机电设备有限公司', logo: '' } }),
    })
    const p = await page({ staffId: '42' })

    expect(p.onShareAppMessage().title).toBe('张伟 · 工程师 | 朗汇机电设备有限公司')
  })

  it('职位缺失时收敛分隔符（不留「张伟 ·  | 朗汇机电」）', async () => {
    mockApis({
      card: card({ employee: { staffId: 42, name: '张伟', avatar: '' } }),
    })
    const p = await page({ staffId: '42' })

    expect(p.onShareAppMessage().title).toBe('张伟 | 朗汇机电')
  })

  it('企业缺失时只留姓名与职位', async () => {
    mockApis({
      card: card({ company: {} }),
    })
    const p = await page({ staffId: '42' })

    expect(p.onShareAppMessage().title).toBe('张伟 · 工程师')
  })

  it('企业配置了转发标题模板：按模板渲染（占位符替换）', async () => {
    mockApis({ layout: { ...layout, shareTitleTemplate: '{{company}}｜{{name}}（{{title}}）' } })
    const p = await page({ staffId: '42' })

    expect(p.data.shareTitleTemplate).toBe('{{company}}｜{{name}}（{{title}}）')
    expect(p.onShareAppMessage().title).toBe('朗汇机电｜张伟（工程师）')
  })

  it('模板为空串 / 旧后端不下发时回落默认模板', async () => {
    mockApis({ layout: { ...layout, shareTitleTemplate: '' } })
    const p = await page({ staffId: '42' })

    expect(p.onShareAppMessage().title).toBe('张伟 · 工程师 | 朗汇机电')
  })

  it('名片未加载时分享用产品名兜底（不是任何具体企业名）', async () => {
    mockApis({ fail: true })
    const p = await page({ staffId: '42' })

    // 兜底必须是产品名：一套代码多租户，写死某个客户名对第二个客户就是错的
    expect(p.onShareAppMessage().title).toBe(CONFIGURED_APP_NAME)
    expect(p.onShareAppMessage().path).toBe('/pages/index/index?staffId=42')
  })

  // 转发名片埋点（targetId=0，区别于案例/服务详情的转发）：
  // 转发量是「员工愿不愿意把这张名片推出去」的直接信号
  it('分享名片：上报 share（不带 targetId）', async () => {
    mockApis()
    const p = await page({ staffId: '42' })
    mocks.request.mockClear() // 清掉加载过程的访问埋点，只看分享这一条

    p.onShareAppMessage()

    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(1)
    expect(trackPayload(tracks[0][2])).toEqual({ staffId: 42, eventType: 'share' })
  })

  // 每次转发都计一次（不去重）：转发意愿的频次本身就是信号，
  // 与 visit 的页面实例级去重不是一回事
  it('多次分享各计一次 share', async () => {
    mockApis()
    const p = await page({ staffId: '42' })
    mocks.request.mockClear()

    p.onShareAppMessage()
    p.onShareAppMessage()

    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(2)
  })

  // ---- 顶部滚动遮罩 ----

  it('滚动遮罩随 scrollTop 渐显，并裁到 0~1', async () => {
    mockApis()
    const p = await page({ staffId: '42' }) // navHeight = 88

    p.onPageScroll({ scrollTop: 44 })
    expect(p.data.navMask).toBe(0.5)

    p.onPageScroll({ scrollTop: 176 }) // 2.0 → 裁到 1
    expect(p.data.navMask).toBe(1)

    p.onPageScroll({ scrollTop: -10 }) // 负值 → 0
    expect(p.data.navMask).toBe(0)
  })

  // 0.01 死区：每帧都 setData 会让滚动发涩（这是刻意的性能取舍）
  it('小于 0.01 的变化不触发更新', async () => {
    mockApis()
    const p = await page({ staffId: '42' })

    p.onPageScroll({ scrollTop: 44 }) // 0.5
    p.onPageScroll({ scrollTop: 44.44 }) // 0.505，差 0.005
    expect(p.data.navMask).toBe(0.5)

    p.onPageScroll({ scrollTop: 45 }) // 0.511，超过死区
    expect(p.data.navMask).toBeCloseTo(0.511, 3)
  })
})

// ---- 默认入口缓存失效的自愈（2026-11-04）----
//
// 企业门户页会凭「本地缓存的默认入口」直接跳进名片页（省掉一次 /api/team 往返）。
// 代价是缓存可能指向一个已经不可用的员工。这条路径必须自己收尾：
// 清缓存 + 退回企业门户页（独立版）/ 门户企业列表（平台版），由落点页重新问后端。
//
// 没有它的话有两个后果，都很糟：
//   1. 访客停在一句「员工不存在」上，而这页没有返回入口；
//   2. 下次冷启动还会跳到同一张死名片——永远出不来。
describe('index 首页 · 默认入口缓存失效的自愈', () => {
  const cacheKey = 'entryStaff:0' // mocks.companyId = 0

  it('缓存指向的员工已不存在：清缓存并退回裸启动落点，且不弹「员工不存在」', async () => {
    storage.set(cacheKey, JSON.stringify({ staffId: 42, at: Date.now() }))
    mockApis({ card: { code: 1 } })

    await page({ staffId: '42', fromEntryCache: '1' })

    expect(storage.get(cacheKey)).toBeUndefined()
    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/portal/portal' })
    // 访客从没输过编号，跟他说「员工不存在」只会更困惑
    expect(wxStub.showToast).not.toHaveBeenCalled()
  })

  it('缓存指向的员工已被停用（code=2）：同样自愈', async () => {
    storage.set(cacheKey, JSON.stringify({ staffId: 42, at: Date.now() }))
    mockApis({ card: { code: 2 } })

    await page({ staffId: '42', fromEntryCache: '1' })

    expect(storage.get(cacheKey)).toBeUndefined()
    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/portal/portal' })
  })

  // 不是凭缓存跳进来的（扫码 / 分享链接指到一个失效员工）：保持原样，
  // 不碰缓存、不跳走——那张缓存可能是另一条路径存的，不该被这条路径清掉。
  it('没有 fromEntryCache 标记：保持原有行为，不动缓存也不跳走', async () => {
    storage.set(cacheKey, JSON.stringify({ staffId: 42, at: Date.now() }))
    mockApis({ card: { code: 1 } })

    await page({ staffId: '42' })

    expect(storage.get(cacheKey)).toBeDefined()
    expect(wxStub.reLaunch).not.toHaveBeenCalled()
    expect(wxStub.showToast).toHaveBeenCalledWith({ title: '员工不存在', icon: 'none' })
  })

  // ---- 以后台配置为准 ----
  //
  // 缓存只负责省掉名片墙那一次往返；**谁的名片该被打开始终由后台说了算**。
  // 权威答案就在 /api/card 的 company.mpEntryMode / mpEntryStaffId 里，
  // 所以核对既不用额外请求，也不用改后端。

  it('后台仍认可当前这位：不跳，正常渲染', async () => {
    mockApis() // company.mpEntryMode=staff, mpEntryStaffId=42，与当前 staffId 一致

    const p = await page({ staffId: '42', fromEntryCache: '1' })

    expect(wxStub.reLaunch).not.toHaveBeenCalled()
    expect(p.data.employee.name).toBe('张伟')
  })

  // 管理员把默认员工换成了别人：缓存里是旧的，必须纠正到后台现在指定的那位
  it('后台把默认员工换成了别人：改道到新的那位，并清缓存', async () => {
    storage.set(cacheKey, JSON.stringify({ staffId: 42, at: Date.now() }))
    mockApis({ card: card({ company: { ...card().company, mpEntryStaffId: 99 } }) })

    await page({ staffId: '42', fromEntryCache: '1' })

    expect(wxStub.reLaunch).toHaveBeenCalledWith({
      url: '/pages/index/index?staffId=99&companyId=7',
    })
    expect(storage.get(cacheKey)).toBeUndefined()
  })

  // 管理员关掉了「指定员工名片页」：访客该看到企业门户页，而不是被旧缓存按在某人名片上
  it('后台取消了默认入口：回企业门户页 / 门户列表', async () => {
    storage.set(cacheKey, JSON.stringify({ staffId: 42, at: Date.now() }))
    mockApis({ card: card({ company: { ...card().company, mpEntryMode: 'portal', mpEntryStaffId: 0 } }) })

    await page({ staffId: '42', fromEntryCache: '1' })

    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/portal/portal' })
    expect(storage.get(cacheKey)).toBeUndefined()
  })

  // 历史数据 / 旧后台留下的 mpEntryMode='wall'：等价于企业门户页，同样把人送回落点页
  it('历史值 mpEntryMode=wall 按企业门户页处理', async () => {
    storage.set(cacheKey, JSON.stringify({ staffId: 42, at: Date.now() }))
    mockApis({ card: card({ company: { ...card().company, mpEntryMode: 'wall', mpEntryStaffId: 0 } }) })

    await page({ staffId: '42', fromEntryCache: '1' })

    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/portal/portal' })
  })

  // 扫码进来直接看某个人（staffId 明显不是默认入口）：绝不能把人纠正走。
  // 这条是上一条的反面——核对只在 fromEntryCache 为真时生效。
  it('扫码看指定员工：即使与后台默认入口不同也不纠正', async () => {
    mockApis({ card: card({ company: { ...card().company, mpEntryStaffId: 99 } }) })

    const p = await page({ staffId: '42' })

    expect(wxStub.reLaunch).not.toHaveBeenCalled()
    expect(p.data.employee.name).toBe('张伟')
  })
})

// 名片页是访客分享链路（2026-11-26 决定）：企业要传播的是销售自己的名片，
// 把「这家公司还有谁」摆在访客眼前是替企业做导流决定。团队入口只放在登录后的
// 「我的」页，所以这里反向钉死：名片页不得再出现任何回名片墙的按钮。
describe('名片页不提供团队/名片墙入口（源码级）', () => {
  const read = (p: string) =>
    readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', p), 'utf-8')

  it('名片页模板与样式里没有 nav-team，也没有 goTeam', () => {
    expect(read('pages/index/index.wxml')).not.toMatch(/nav-team|goTeam/)
    expect(read('pages/index/index.wxss')).not.toMatch(/nav-team/)
    expect(read('pages/index/index.ts')).not.toMatch(/goTeam/)
  })
})

// 组件逻辑没有独立的运行时测试桩（小程序 Component 依赖微信运行时），
// 用源码守门钉死「后台效果 id → 首页 → 组件 → 样式」这条接线，
// 避免只改了后台枚举、端上却漏接导致设置存了不生效。
describe('精选案例循环效果的接线守门（源码级）', () => {
  const read = (p: string) =>
    readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', p), 'utf-8')

  // 2026-11-25 真机反馈：从名片墙跳过来时顶部会再闪一句「加载中…」。
  it('首屏是与名片墙同源的 .wc-boot 遮罩，不再是裸的“加载中…”', () => {
    const wxml = read('pages/index/index.wxml')
    const start = wxml.indexOf('<view class="wc-boot')
    expect(start).toBeGreaterThanOrEqual(0)
    const end = wxml.indexOf('</view>', wxml.indexOf('正在打开…', start)) + '</view>'.length
    const bootBlock = wxml.slice(start, end)

    expect(bootBlock).toContain('wx:if="{{bootVisible}}"')
    expect(bootBlock).toContain('bootFade ? \'wc-boot-off\'')
    expect(bootBlock).toContain('bindtransitionend="onBootFadeEnd"')
    expect(bootBlock).toContain('bootTitle')
    expect(bootBlock).toContain('正在打开…')
    expect(bootBlock).not.toContain('加载中…')
    // 遮罩独立成帧；内容分支不能再挂在它的 elif 链上，否则淡出期间没有内容可露。
    expect(wxml).toMatch(/<block wx:if="\{\{error\}\}">/)
    expect(wxml).toMatch(/<block wx:elif="\{\{!loading\}\}">/)
    // 错误态必须渲染诊断行（wx:for errorDiag），否则审核截图只有一句「网络异常」无法判读
    expect(wxml).toContain('class="error-diag"')
    expect(wxml).toContain('wx:for="{{errorDiag}}"')
    // 顶层不能再有 <block wx:else> 挂到 boot 遮罩后面；内容区内部的
    // disabled / notFound 三元分支是合法的，别把它一起禁掉。
    expect(wxml).not.toMatch(/<\/view>\s*<block wx:else>\s*<!-- 顶部主色浓度/)
  })

  // 2026-11-18 截图：业务服务卡下方空出一大块——WXML 末尾的 120rpx spacer
  // 与 .page 的 padding-bottom（已含底栏避让 + 呼吸 + 安全区）叠加，重复留白。
  // 底部避让必须只有一处负责，且保留 env() 安全区，否则底栏会盖住最后一张卡。
  it('首页底部留白只由 .page 的 padding-bottom 负责，不叠加写死 spacer', () => {
    const wxml = read('pages/index/index.wxml')
    const wxss = read('pages/index/index.wxss')
    expect(wxml).not.toMatch(/<view style="height:\s*120rpx/)
    expect(wxml).toContain('<action-bar')
    expect(wxss).toMatch(/\.page\s*\{[^}]*padding-bottom:\s*calc\(123rpx \+ env\(safe-area-inset-bottom\)\)/)
  })

  it('首页把后台数量 / 效果 id 都透传给精选案例组件', () => {
    const wxml = read('pages/index/index.wxml')
    expect(wxml).toMatch(/<featured-projects[^>]*featuredCount="\{\{featuredCount\}\}"/)
    expect(wxml).toMatch(/<featured-projects[^>]*effect="\{\{featuredEffect\}\}"/)
  })

  it('组件四档效果齐全，且只在多页非静态时启动定时轮播', () => {
    const ts = read('components/featured-projects/index.ts')
    for (const effect of ['static', 'fade', 'scroll', 'flip']) expect(ts).toContain(`'${effect}'`)
    expect(ts).toContain("pages.length > 1 && this.data.effect !== 'static'")
    expect(ts).toContain('setInterval')
    expect(ts).toContain('clearInterval')
    expect(ts).toContain('hide()') // 页面切后台要停表，不然后台空转
  })

  it('WXML 按每页实际张数均分整行；static / 单页只渲染第一页', () => {
    const wxml = read('components/featured-projects/index.wxml')
    expect(wxml).toContain('wx:if="{{pageCount > 0}}"')
    expect(wxml).toContain('wx:for="{{visiblePages}}"')
    expect(wxml).toContain('style="width:{{p.width}}"')
    expect(wxml).toContain('bindtap="onDot"')
  })

  // 真机曾出现「分类下方一大片空白、精选图全没了」：轮播页把 wx:if 和 wx:for
  // 写在同一个标签，wx:if 阶段取不到 wx:for-index，条件恒假导致整页被跳过，
  // 只剩 visibility:hidden 的占位撑出高度。这条守门绝不允许该写法回归。
  it('WXML 不把 wx:if 与 wx:for 写在同一个标签上', () => {
    const wxml = read('components/featured-projects/index.wxml')
    const both = (wxml.match(/<[^>]+>/g) || []).filter(
      (tag) => /wx:for=/.test(tag) && /wx:if=/.test(tag)
    )
    expect(both).toEqual([])
  })

  // 所有页重叠在同一 grid 单元格，容器高度取最高那页；静态只渲染第一页。
  // 旧做法用隐藏 sizer + absolute 页，切页要换 sizer 的图片 src——iOS 上 widthFix
  // 换 src 的加载间隙高度塌成 0，整页缩短后 WebView 把滚动位置钳回顶部。
  it('所有页 grid 重叠、静态只渲染第一页，不再有隐藏 sizer 占位', () => {
    const wxml = read('components/featured-projects/index.wxml')
    const ts = read('components/featured-projects/index.ts')
    const wxss = read('components/featured-projects/index.wxss')
    expect(wxml).not.toContain('feat-page-sizer')
    expect(ts).not.toContain('sizerItems')
    expect(wxml).toContain("{{cycleOn ? 'feat-page-cycle' : ''}}")
    expect(wxss).toMatch(/\.featured-paged\s*\{[^}]*display:\s*grid/)
    expect(wxss).toMatch(/\.feat-page\s*\{[^}]*grid-area:\s*1\s*\/\s*1/)
    expect(wxml.match(/class="feat-page /g)).toHaveLength(1) // 真实页始终一个模板
  })

  // 无裁切档（none，缺省）：宽度由均分规则给出，高度按原图比例自适应，不被风格层固定高度裁成扁条。
  // style="height:auto" 覆盖风格层三段选择器的固定高度；不用 !important，否则连 widthFix
  // 运行时算出的高度一起压掉。裁切档走另一个 aspectFill 分支，这里只守 none 分支不被污染。
  it('精选图 none 档按原图比例自适应高度，不写死高度也不压掉 widthFix', () => {
    const wxml = read('components/featured-projects/index.wxml')
    const wxss = read('components/featured-projects/index.wxss')
    const images = wxml.match(/<image\b[^>]*>/g) || []
    expect(images).toHaveLength(2) // none 分支的真实页 + 裁切分支，没有隐藏占位
    const plain = images.filter((tag) => tag.includes('mode="widthFix"'))
    expect(plain).toHaveLength(1)
    for (const tag of plain) {
      expect(tag).toContain('style="height:auto"')
    }
    expect(wxss).not.toMatch(/height:\s*auto\s*!important/)
    expect(wxss).toMatch(/\.feat-page \{[^}]*align-items:\s*flex-start/)
  })

  // 0066 裁切比例：none 与四档必须拆成两个互斥分支（表达式拼 mode 会让两类语义混在一起），
  // 裁切档用固定比例容器 + aspectFill，取短边贴合、长边居中裁掉。
  it('精选案例裁切比例：none / 四档双分支 + 固定比例容器 + aspectFill 居中裁切', () => {
    const wxml = read('components/featured-projects/index.wxml')
    const ts = read('components/featured-projects/index.ts')
    // 裁切样式必须在全局 app.wxss：.wc-theme 挂在页面节点，组件内样式隔离匹配不到。
    const appwxss = read('app.wxss')

    // 组件必须暴露 ratio 属性，缺省 none
    expect(ts).toMatch(/ratio:\s*\{\s*type:\s*String,\s*value:\s*'none'\s*\}/)
    // 两个互斥分支：裁切档 wx:if ratio !== none，else 里是 widthFix 原图
    expect(wxml).toContain('wx:if="{{ratio !== \'none\'}}"')
    expect(wxml).toContain('mode="aspectFill"')
    // 类名必须用 ratioClass（已把冒号换连字符），不能直接拼原始 ratio。
    // 后端枚举是 16:9，直接拼会得到 feat-ratio-16:9，与 CSS 的 .feat-ratio-16-9
    // 对不上——裁切样式全失效，绝对定位填充图铺满精选区盖住名称（真实 bug）。
    expect(wxml).toMatch(/class="feat-cover feat-ratio-\{\{ratioClass\}\}"/)
    expect(wxml).not.toMatch(/class="feat-cover feat-ratio-\{\{ratio\}\}"/)
    // 容器裁掉长边溢出：overflow hidden + 四档 aspect-ratio，都在全局层
    expect(appwxss).toMatch(/\.feat-cover\.feat-ratio-16-9[\s\S]*?overflow:\s*hidden/)
    for (const [sel, ratio] of [
      ['feat-ratio-16-9', '16 \/ 9'], ['feat-ratio-4-3', '4 \/ 3'],
      ['feat-ratio-2-1', '2 \/ 1'], ['feat-ratio-1-1', '1 \/ 1'],
    ]) {
      expect(appwxss, `全局缺 ${sel} 比例容器`).toMatch(new RegExp(`\\.${sel}\\s*\\{[^}]*aspect-ratio:\\s*${ratio}`))
    }
    // 填充图铺满容器（组件内、无前缀，作用于自身节点），不撑破比例
    expect(read('components/featured-projects/index.wxss')).toMatch(/\.feat-cover-fill\s*\{[^}]*position:\s*absolute[^}]*width:\s*100%[^}]*height:\s*100%/)
    // 端上必须有「冒号 → 连字符」的映射，否则上面两处对不上。
    expect(ts).toMatch(/replace\(\/:\/g,\s*'-'\)/)
  })

  // 回归守门：裁切样式绝不能只写在组件 WXSS 里带主题前缀的选择器上。
  // 主题类挂在页面根节点（index.wxml），组件样式隔离下匹配不到，样式会全部失效：
  // 填充图相对最外层绝对定位铺满、盖住 .feat-name（真实 bug：名称不显示）。
  // 必须是「组件内自包含规则」或「全局 app.wxss 规则」，二者至少有一处且不依赖主题类。
  it('裁切样式不得依赖组件内的主题类选择器（样式隔离回归）', () => {
    const compWxss = read('components/featured-projects/index.wxss')
    // 组件内不得出现带主题类的选择器——它在组件样式隔离下命中不了页面节点
    expect(compWxss, '组件内不得用主题类前缀（匹配不到页面节点）').not.toMatch(/\.wc-theme\s/)
    // 组件内若写裁切规则，必须是自包含的（.featured/.feat-item 前缀），不能裸写
    expect(compWxss).toMatch(/\.featured \.feat-item \.feat-cover\.feat-ratio-16-9/)
    // 全局层也必须有一份（双写保底）：带 .mp-achievements（组件所在的页面父容器）
    const appwxss = read('app.wxss')
    expect(appwxss).toMatch(/\.wc-theme \.mp-achievements \.feat-cover\.feat-ratio-16-9/)
    // 名称必须有 z-index 保底：裁切样式万一没生效，也要浮在绝对定位填充图之上显示
    expect(compWxss, '组件内 .feat-name 缺 z-index 保底').toMatch(/\.feat-name\s*\{[^}]*z-index:\s*1/)
    expect(appwxss, '全局 .feat-name 缺 z-index 保底').toMatch(/\.feat-name\s*\{[^}]*z-index:\s*1/)
  })

  // 回归守门：ratio=16:9 必须产出类名 feat-ratio-16-9（连字符），
  // 这样 .feat-ratio-16-9 的 aspect-ratio/overflow 才生效、填充图才不会盖住名称。
  it('比例类名映射：16:9 → feat-ratio-16-9，none → 空（真实 bug 回归）', async () => {
    vi.resetModules()
    let opts: any = null
    vi.stubGlobal('Component', (o: any) => { opts = o })
    await import('../components/featured-projects/index')
    expect(opts).toBeTruthy()

    const inst: any = {
      data: { ...JSON.parse(JSON.stringify(opts.data)), featured: [], featuredCount: 0 },
      setData(patch: any) { Object.assign(this.data, patch) },
      stopTimer() {}, applyStyles() {}, startTimer() {},
    }
    for (const [k, v] of Object.entries(opts.methods)) inst[k] = (v as any).bind(inst)

    // 四档：冒号必须换成连字符（返回的是后缀，WXML 再拼 feat-ratio- 前缀）
    for (const [ratio, suffix] of [
      ['16:9', '16-9'], ['4:3', '4-3'],
      ['2:1', '2-1'], ['1:1', '1-1'],
    ]) {
      inst.data.ratio = ratio
      inst.sync()
      expect(inst.data.ratioClass, `${ratio} 应映射成后缀 ${suffix}`).toBe(suffix)
    }
    // none：空类名，走 widthFix 原图分支
    inst.data.ratio = 'none'
    inst.sync()
    expect(inst.data.ratioClass).toBe('')
  })

  it('首页透传裁切比例给组件，未知档位端上白名单归一回 none', async () => {
    const wxml = read('pages/index/index.wxml')
    expect(wxml).toMatch(/<featured-projects[^>]*ratio="\{\{featuredRatio\}\}"/)

    // 合法档位按公开接口下发值透传
    mockApis({ layout: { ...layout, featuredRatio: '4:3' } })
    const p = await page()
    expect(p.data.featuredRatio).toBe('4:3')

    // 未知档位（脏数据 / 老后端）不能让固定比例容器类名拼出未知选择器，
    // 白名单归一回 none，端上按原图渲染，不破坏版式。
    mockApis({ layout: { ...layout, featuredRatio: '3:2' } })
    const p2 = await page()
    expect(p2.data.featuredRatio).toBe('none')
  })

  it('轮播切页不换图片 src（iOS 滚动不再归零），回退仍同步到源数据', async () => {
    vi.resetModules()
    let opts: any = null
    vi.stubGlobal('Component', (o: any) => { opts = o })
    await import('../components/featured-projects/index')
    const full = (id: number) => `http://h/uploads/cover-${id}.jpg`
    const thumb = (id: number) => `http://h/uploads/cover-${id}_thumb.jpg`
    const inst: any = {
      data: {
        ...JSON.parse(JSON.stringify(opts.data)),
        featured: [1, 2, 3, 4].map((id) => ({ id, cover: full(id), coverThumb: thumb(id) })),
        featuredCount: 2,
        effect: 'scroll',
      },
      setData(patch: any) { patches.push(patch); Object.assign(this.data, patch) },
    }
    for (const [k, v] of Object.entries(opts.methods)) inst[k] = (v as any).bind(inst)

    const patches: any[] = []
    inst.sync()
    patches.length = 0 // 只数切页那一次，sync 的初始化不算
    const before = JSON.stringify(inst.data.visiblePages)
    inst.next()
    expect(inst.data.current).toBe(1)
    // 关键：切页只改 current / transform，绝不重建图片数组。iOS 上换 src 会让
    // widthFix 图片在加载间隙失去高度，整页缩短 → WebView 把滚动位置钳回 0。
    expect(JSON.stringify(inst.data.visiblePages)).toBe(before)
    expect(patches.some((p: any) => 'visiblePages' in p), '切页不能重建图片数组：iOS 会因高度重排把页面滚回顶部').toBe(false)

    inst.onImgErr({ currentTarget: { dataset: { idx: 2, full: full(3) } } })
    expect(inst.data.visiblePages[1].items[0].coverThumb).toBe(full(3))
    expect(inst.data.featured[2].coverThumb).toBe(full(3))
    inst.stopTimer()
  })

  it('轮播高度由 grid 中最高页撑出，不写死高度；指示点跟随主题主色', () => {
    const wxss = read('components/featured-projects/index.wxss')
    expect(wxss).toContain('.feat-page-cycle')
    expect(wxss).toContain('transition: transform')
    expect(wxss).toContain('var(--wc-primary')
    // 所有页挤在同一网格单元重叠，容器高度自然取最高页；不再靠隐藏 sizer + absolute，
    // 也就没有「切页换 src 导致 iOS 滚动归零」的路径。
    expect(wxss).toMatch(/\.featured-paged\s*\{[^}]*display:\s*grid/)
    expect(wxss).toMatch(/\.feat-page\s*\{[^}]*grid-area:\s*1\s*\/\s*1/)
    expect(wxss).not.toContain('feat-page-sizer')
    // scroll 时相邻页 translateX(±100%) 滑出主区，容器必须裁切，否则两侧露出别页的图
    expect(wxss).toMatch(/\.featured-paged\s*\{[^}]*overflow:\s*hidden/)
  })

  it('组件分页：N 决定每页张数与均分宽度，0 不渲染，多页才动画', async () => {
    vi.resetModules()
    let opts: any = null
    vi.stubGlobal('Component', (o: any) => {
      opts = o
    })
    await import('../components/featured-projects/index')
    expect(opts).toBeTruthy()

    const inst: any = {
      data: {
        ...JSON.parse(JSON.stringify(opts.data)),
        featured: [1, 2, 3, 4].map((id) => ({ id })),
        featuredCount: 2,
        effect: 'scroll',
      },
      setData(patch: any) {
        Object.assign(this.data, patch)
      },
    }
    for (const [k, v] of Object.entries(opts.methods)) inst[k] = (v as any).bind(inst)

    inst.sync()
    expect(inst.data.pageSize).toBe(2)
    expect(inst.data.pageCount).toBe(2)
    expect(inst.data.visiblePages.length).toBe(2)
    expect(inst.data.visiblePages[0].items.map((x: any) => x.id)).toEqual([1, 2])
    expect(inst.data.visiblePages[0].items.map((x: any) => x.width)).toEqual(['50%', '50%'])
    expect(inst.data.visiblePages[0].items.map((x: any) => x.globalIdx)).toEqual([0, 1])
    expect(inst.data.cycleOn).toBe(true)

    // 末页不足按实际数量，仍铺满整行
    inst.setData({ featured: [{ id: 1 }, { id: 2 }, { id: 3 }] })
    inst.sync()
    expect(inst.data.visiblePages[1].items.map((x: any) => x.width)).toEqual(['100%'])
    expect(inst.data.visiblePages[1].items[0].globalIdx).toBe(2)

    // 1 张铺满、3 张各三分之一
    inst.setData({ featuredCount: 1 })
    inst.sync()
    expect(inst.data.visiblePages[1].items.map((x: any) => x.width)).toEqual(['100%'])
    expect(inst.data.pageCount).toBe(3)
    inst.setData({ featured: [{ id: 1 }, { id: 2 }, { id: 3 }], featuredCount: 3 })
    inst.sync()
    expect(inst.data.visiblePages[0].items[0].width).toMatch(/^33\.33/)
    expect(inst.data.pageCount).toBe(1)

    // 0 = 整块不渲染（连占位一起清掉，不能留下空白）
    inst.setData({ featuredCount: 0 })
    inst.sync()
    expect(inst.data.pageCount).toBe(0)
    expect(inst.data.visiblePages).toEqual([])

    // static 多页只显示第一页，不做动画
    inst.setData({ featured: [1, 2, 3, 4].map((id) => ({ id })), featuredCount: 2, effect: 'static' })
    inst.sync()
    expect(inst.data.pageCount).toBe(2)
    expect(inst.data.cycleOn).toBe(false)
    expect(inst.data.visiblePages.length).toBe(1)
    expect(inst.data.visiblePages[0].items.map((x: any) => x.id)).toEqual([1, 2])
    // static 多页只渲染第一页：grid 里只有一页，容器高度就是这一页自己的高度

    // 切回轮播后占位恢复，绝对定位的页仍有高度来源
    inst.setData({ effect: 'fade' })
    inst.sync()
    expect(inst.data.cycleOn).toBe(true)
    expect(inst.data.visiblePages[0].items.map((x: any) => x.width)).toEqual(['50%', '50%'])

    // 页动画：横移走环形最短距离，末页回首页从右侧滑入；翻转只显当前页
    inst.setData({ effect: 'scroll' })
    inst.sync()
    expect(inst.data.pageStyles[0]).toContain('translateX(0%)')
    expect(inst.data.pageStyles[1]).toContain('translateX(100%)')
    inst.next()
    expect(inst.data.current).toBe(1)
    inst.setData({ effect: 'flip' })
    inst.sync()
    expect(inst.data.pageStyles[0]).toContain('rotateY(180deg)')
    expect(inst.data.pageStyles[1]).toContain('rotateY(0deg)')
    inst.stopTimer() // 测试里不留定时器
  })

  // 真机「设置怎么改都没图、只剩一块空白」的真实根因（2026-11-18）：种子/存量素材
  // 没有 _thumb 兄弟图，缩略图必 404；通用 onThumbError 回退改的是外层 featured，
  // 而组件真正渲染的是重排后的 visiblePages，回退打空 → image 一直裂着。
  it('缩略图 404 回退改到正在渲染的 visiblePages 项，不让精选变空白', async () => {
    vi.resetModules()
    let opts: any = null
    vi.stubGlobal('Component', (o: any) => { opts = o })
    await import('../components/featured-projects/index')

    const seed = [
      { id: 101, cover: 'http://h/uploads/cover-daxing.jpg', coverThumb: 'http://h/uploads/cover-daxing_thumb.jpg' },
      { id: 102, cover: 'http://h/uploads/cover-hospital.jpg', coverThumb: 'http://h/uploads/cover-hospital_thumb.jpg' },
    ]
    const inst: any = {
      data: { ...JSON.parse(JSON.stringify(opts.data)), featured: seed, featuredCount: 2, effect: 'fade' },
      setData(patch: any) { Object.assign(this.data, patch) },
    }
    for (const [k, v] of Object.entries(opts.methods)) inst[k] = (v as any).bind(inst)

    inst.sync()
    expect(inst.data.visiblePages[0].items[0].coverThumb).toContain('_thumb')
    inst.onImgErr({ currentTarget: { dataset: {
      idx: 0, full: 'http://h/uploads/cover-daxing.jpg',
    } } })
    // 屏幕上那张图必须回退到原图；不能再让裂图只剩占位空白
    expect(inst.data.visiblePages[0].items[0].coverThumb).toBe('http://h/uploads/cover-daxing.jpg')
    // 另一张不受影响
    expect(inst.data.visiblePages[0].items[1].coverThumb).toContain('_thumb')
    // 源数据 featured 也回退：再次 sync（切后台回来）不会用旧 _thumb 重建、让图再裂一次
    expect(inst.data.featured[0].coverThumb).toBe('http://h/uploads/cover-daxing.jpg')
    inst.sync()
    expect(inst.data.visiblePages[0].items[0].coverThumb).toBe('http://h/uploads/cover-daxing.jpg')
    // 已回退过的不再重复 setData（靠 coverThumb !== full 判断，无死循环）
    inst.stopTimer()
  })

  // 真机反馈：点企业 Logo 弹的却是「员工名片码」，且码图显示「暂未能生成码」。
  // ① 自定义组件 triggerEvent 的类型在 e.detail.kind，不是 e.currentTarget.dataset.kind；
  // ② 后端本地存储返回 /uploads/p/wxacode/*.jpg 相对路径，<image> 必须过 assetUrl 拼基址。
  it('弹码按组件 e.detail.kind 分流员工码 / 企业码，并把相对码图拼成绝对地址', async () => {
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path.indexOf('/api/wechat/wxacode?') === 0) {
        return { code: 0, data: { url: path.indexOf('companyId=') > 0
          ? '/uploads/p/wxacode/company_7.jpg'
          : '/uploads/p/wxacode/42.jpg' } }
      }
      if (path.indexOf('/api/card') === 0) return card()
      if (path.indexOf('/api/achievements') === 0) return ach()
      if (path.indexOf('/api/services') === 0) return services
      if (path.indexOf('/api/home-layout') === 0) return layout
      return {}
    })
    const p = await page()
    p.onShowCode({ detail: { kind: 'company' } })
    await flush()
    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/wechat/wxacode?companyId=7')
    expect(p.data.codeKind).toBe('company')
    expect(p.data.codeUrl).toBe('https://cdn.test/uploads/p/wxacode/company_7.jpg')
    expect(p.data.codeErr).toBe('')

    p.onShowCode({ detail: { kind: 'staff' } })
    await flush()
    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/wechat/wxacode?staffId=42')
    expect(p.data.codeKind).toBe('staff')
    expect(p.data.codeUrl).toBe('https://cdn.test/uploads/p/wxacode/42.jpg')
  })

  it('0092：首屏静默预热两张码，点击弹层直接命中端上缓存不再等请求', async () => {
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path.indexOf('/api/wechat/wxacode?') === 0) {
        return { code: 0, data: { url: path.indexOf('companyId=') > 0
          ? '/uploads/p/wxacode/company_7.jpg'
          : '/uploads/p/wxacode/42.jpg' } }
      }
      if (path.indexOf('/api/card') === 0) return card()
      if (path.indexOf('/api/achievements') === 0) return ach()
      if (path.indexOf('/api/services') === 0) return services
      if (path.indexOf('/api/home-layout') === 0) return layout
      return {}
    })
    const p = await page()
    expect(p.data.codePrefetchStaff).toBe('https://cdn.test/uploads/p/wxacode/42.jpg')
    expect(p.data.codePrefetchCompany).toBe('https://cdn.test/uploads/p/wxacode/company_7.jpg')
    const codeCalls = () => mocks.request.mock.calls.filter(([, u]) => String(u).indexOf('/api/wechat/wxacode') === 0).length
    const before = codeCalls()
    p.onShowCode({ detail: { kind: 'staff' } })
    expect(p.data.codeLoading).toBe(false)
    expect(p.data.codeUrl).toBe('https://cdn.test/uploads/p/wxacode/42.jpg')
    p.onShowCode({ detail: { kind: 'company' } })
    expect(p.data.codeLoading).toBe(false)
    expect(p.data.codeUrl).toBe('https://cdn.test/uploads/p/wxacode/company_7.jpg')
    expect(codeCalls(), '预热命中后点击不应再发请求').toBe(before)
  })

  it('后端出码失败时把可读原因显示到弹层，而不是笼统一句「暂未能生成码」', async () => {
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path.indexOf('/api/wechat/wxacode?') === 0) {
        return { code: 1, msg: 'invalid page: 小程序尚未发布正式版' }
      }
      if (path.indexOf('/api/card') === 0) return card()
      if (path.indexOf('/api/achievements') === 0) return ach()
      if (path.indexOf('/api/services') === 0) return services
      if (path.indexOf('/api/home-layout') === 0) return layout
      return {}
    })
    const p = await page()
    p.onShowCode({ detail: { kind: 'company' } })
    await flush()
    expect(p.data.codeUrl).toBe('')
    expect(p.data.codeErr).toContain('小程序尚未发布正式版')
  })
})
