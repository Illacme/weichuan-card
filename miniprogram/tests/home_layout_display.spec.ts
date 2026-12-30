// 0079 首页模块级开关 / 名片卡字段显隐 / 简介截断：端上守门。
//
// 这一轮新增九个开关 + 两个数值/文案配置，端上写法有一个共同的致命点：
// **必须 `!== false`，不能写成 truthy 判断**。缺省值是「显示」，而旧后端 / 旧缓存
// 的响应里根本没有这些字段，读到的是 undefined。写成 `wx:if="{{showProfileBlock}}"`
// 时，undefined 是 falsy → 公司简介、业务服务、联系方式整块凭空消失，
// 编译不报错、运行不打日志，客户只会说「升级完我的资料没了」。
// 所以本文件把三类静默失败都钉住：
//   1) WXML 里出现 truthy 写法（静态扫源码，WXML 不进 TS 编译链）；
//   2) TS 归一漏掉某一项 / 用 `=== true` 归一（旧接口不下发即全关）；
//   3) 简介被真的截断却不给「展开」入口——内容从此读不全且无人报错。
//
// 与其它守门一致，先跑**量尺自检**：正则 / 匹配器必须能抓到黄金坏样本，
// 否则断言写成空转也会全绿。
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

const INDEX_TS = read('miniprogram/pages/index/index.ts')
const INDEX_WXML = read('miniprogram/pages/index/index.wxml')
const INDEX_WXSS = read('miniprogram/pages/index/index.wxss')
const APP_WXSS = read('miniprogram/app.wxss')
const CARD_TS = read('miniprogram/components/employee-card/index.ts')
const CARD_WXML = read('miniprogram/components/employee-card/index.wxml')
const MODEL = read('backend/internal/model/models.go')

// 首页（页面层）负责的九个开关。名字与 model.HomeLayout 的 json tag 一一对应，
// 少了任何一个，用户关掉的东西就还会显示。
const PAGE_SWITCHES = [
  'showCompanyNameOnCard',
  'showCaseButton',
  'showProfileBlock',
  'showServiceBlock',
  'showMoreCases',
  'showPosterCard',
  'showContactPhone',
  'showContactLandline',
  'showContactEmail',
  'showContactAddress',
]

// 其中「整块内容」由首页自己 wx:if 门控；另外六个字段是名片卡内部的行/列，
// 首页只负责把布尔值透传给组件（属性名 kebab-case）。
const PAGE_GATED = ['showProfileBlock', 'showServiceBlock', 'showMoreCases', 'showPosterCard']

// 组件层（employee-card）拿到的属性名：首页把 OnCard 那个改名后透传下来。
const CARD_SWITCHES = [
  'showCompanyName',
  'showCaseButton',
  'showContactPhone',
  'showContactLandline',
  'showContactEmail',
  'showContactAddress',
]

// 首页 wxml 里的属性是 kebab-case（小程序属性名不区分大小写，统一用连字符）。
const KEBAB: Record<string, string> = {
  showCompanyNameOnCard: 'show-company-name',
  showCaseButton: 'show-case-button',
  showContactPhone: 'show-contact-phone',
  showContactLandline: 'show-contact-landline',
  showContactEmail: 'show-contact-email',
  showContactAddress: 'show-contact-address',
}

const stripComments = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '')

/**
 * 找出「把某个开关当条件里的裸真值用」的地方。
 * 只看 wx:if / wx:elif 的条件表达式——属性透传 `x="{{showFoo}}"` 传的本来就是布尔值，
 * 不是真值判断。名字后面紧跟比较运算符（!== / === / != / ==）才算合法。
 */
function truthyConditions(src: string, name: string): string[] {
  const re = new RegExp(
    'wx:(?:if|elif)="\\{\\{[^}]*?\\b' + name + '\\b(?!\\s*(?:!==|===|!=|==))[^}]*?\\}\\}"',
    'g'
  )
  return src.match(re) || []
}

/** 取出「标签文本里出现了某个名字」的所有开始标签，用来查有没有用样式假关 */
function tagsUsing(src: string, name: string): string[] {
  return src.match(new RegExp('<[a-zA-Z-]+[^>]*\\b' + name + '\\b[^>]*>', 'g')) || []
}

// ---------------- 接口桩：与 index_home.spec.ts 同款 ----------------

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

const card = (extra: any = {}) => ({
  code: 0,
  employee: { staffId: 42, name: '张伟', avatar: '/uploads/a.png', title: '工程师' },
  company: {
    id: 7,
    companyId: 7,
    name: '朗汇机电有限公司',
    shortName: '朗汇机电',
    logo: '/uploads/logo.png',
    mpEntryMode: 'staff',
    mpEntryStaffId: 42,
  },
  // introText 刻意默认为空：不做截断的存量名片必须与加配置前逐像素一致。
  profile: { cover: '/uploads/cover.png', videoUrl: '/uploads/intro.mp4', introText: '' },
  ...extra,
})

const ach = { code: 0, categories: [], featured: [] }
const services = { code: 0, data: [{ id: 3, title: '维保', icon: '/uploads/s3.png' }] }

// 注意：这里**故意不带** 0079 的九个字段——缺省场景就是「旧后端不下发」。
const layout = { code: 0, order: ['achievement', 'service'] }

function mockApis(opt: { card?: any; ach?: any; svc?: any; layout?: any; fail?: boolean } = {}) {
  mocks.request.mockImplementation(async (_m: string, path: string): Promise<any> => {
    if (opt.fail) throw new Error('offline')
    if (path.startsWith('/api/card')) return opt.card ?? card()
    if (path === '/api/achievements') return opt.ach ?? ach
    if (path === '/api/services') return opt.svc ?? services
    if (path === '/api/home-layout') return opt.layout ?? layout
    if (path === '/api/stat/track') return { code: 0 }
    if (path === '/api/employee/me') return { code: 0, data: { staffId: 42 } }
    return {}
  })
}

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  installWx()
  installApp({ myStaffId: 0 })
  mocks.request.mockClear()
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

describe('简介截断量尺 introNeedsClamp', () => {
  // 纯函数单独 import：这段判断错了不会抛异常，只会让简介「被截了没有展开入口」
  // 或「没截却多一个按钮」，两种都只有真机能看出来。
  async function loadFn() {
    const mod: any = await import('../pages/index/index')
    return mod.introNeedsClamp as (intro: string, clamp: number) => boolean
  }

  it('量尺自检：函数被导出且可调用（避免 import 失败时整组空转）', async () => {
    const fn = await loadFn()
    expect(typeof fn).toBe('function')
    expect(fn('', 1)).toBe(false)
  })

  it('clamp=0 是合法的「不截断」：再长的简介也不截、不加展开入口', async () => {
    const fn = await loadFn()
    expect(fn('很长的简介'.repeat(500), 0)).toBe(false)
    // undefined / NaN 一律按 0：旧后端不下发字段时读到 undefined
    expect(fn('很长的简介'.repeat(500), undefined as any)).toBe(false)
    expect(fn('很长的简介'.repeat(500), NaN)).toBe(false)
  })

  it('阈值边界：恰好 n×18 字不截（放得下），多一个字才截', async () => {
    const fn = await loadFn()
    // 18 是「每行最少能放几个汉字」的下限；取到阈值就当放得下，
    // 判错的代价不对方：估大 → 内容静默读不全；估小 → 多一个按钮。
    expect(fn('字'.repeat(18), 1)).toBe(false)
    expect(fn('字'.repeat(19), 1)).toBe(true)
    // n=2 时阈值随行数放大，不是固定 18
    expect(fn('字'.repeat(36), 2)).toBe(false)
    expect(fn('字'.repeat(37), 2)).toBe(true)
    // n=8 是后端 MaxIntroClamp 上限
    expect(fn('字'.repeat(144), 8)).toBe(false)
    expect(fn('字'.repeat(145), 8)).toBe(true)
  })

  it('按 code point 计数：emoji 不被劈成两半多算一格', async () => {
    const fn = await loadFn()
    // 18 个 emoji 是 36 个 UTF-16 码元；用 .length 会误判成 36>18 → 白给一个按钮
    expect(fn('😀'.repeat(18), 1)).toBe(false)
    expect(fn('😀'.repeat(19), 1)).toBe(true)
    // 生僻字（代理对）同理
    expect(fn('𠀾'.repeat(18), 1)).toBe(false)
    expect(fn('𠀾'.repeat(19), 1)).toBe(true)
  })

  it('脏 clamp：小数向下取整、负数按 0、字符串数字可用', async () => {
    const fn = await loadFn()
    expect(fn('字'.repeat(19), 1.9)).toBe(true) // 取整成 1
    expect(fn('字'.repeat(19), -5)).toBe(false) // 负数 = 不截断
    expect(fn('字'.repeat(19), '1' as any)).toBe(true) // 后端把数字发成字符串也不崩
  })
})

describe('首页 0079 配置透传', () => {
  it('旧后端不下发九个开关时一律 true：升级当天不许凭空藏内容', async () => {
    mockApis()
    const p = await page()
    for (const k of PAGE_SWITCHES) {
      expect(p.data[k], `${k} 缺省应为 true`).toBe(true)
    }
    // 数值/文案缺省：0 = 不截断，'' = 回落默认标题
    expect(p.data.introClamp).toBe(0)
    expect(p.data.introClamped).toBe(false)
    expect(p.data.leadEntryTitle).toBe('')
  })

  it('显式 false 逐个生效（九个开关都要能单独关掉）', async () => {
    for (const k of PAGE_SWITCHES) {
      mockApis({ layout: { ...layout, [k]: false } })
      const p = await page()
      expect(p.data[k], `${k} 关不掉`).toBe(false)
      // 只有被点名的那个变 false，其余仍是 true——否则「关一个全关」，客户更懵
      for (const other of PAGE_SWITCHES) {
        if (other === k) continue
        expect(p.data[other], `关掉 ${k} 时 ${other} 被连带关掉`).toBe(true)
      }
      // 真值也要能传回 true（不是只认 false 的单向逻辑）
      mockApis({ layout: { ...layout, [k]: true } })
      const p2 = await page()
      expect(p2.data[k]).toBe(true)
    }
  })

  it('introClamp 脏值钳制到 0~8：越界不许把简介折成一行', async () => {
    mockApis({ layout: { ...layout, introClamp: 999 } })
    expect((await page()).data.introClamp).toBe(8)

    mockApis({ layout: { ...layout, introClamp: -3 } })
    expect((await page()).data.introClamp).toBe(0)

    // 0 是合法值，不能被 || 兜底成别的档
    mockApis({ layout: { ...layout, introClamp: 0 } })
    expect((await page()).data.introClamp).toBe(0)

    // 小数 / 字符串数字：归一成整数档位，class 名才对得上 .intro-clamp-N
    mockApis({ layout: { ...layout, introClamp: 3.7 } })
    expect((await page()).data.introClamp).toBe(3)
    mockApis({ layout: { ...layout, introClamp: '2' } })
    expect((await page()).data.introClamp).toBe(2)

    // 脏到无法解析：回落 0（不截断优于截断后没有展开入口）
    mockApis({ layout: { ...layout, introClamp: 'abc' } })
    expect((await page()).data.introClamp).toBe(0)
  })

  it('leadEntryTitle：空 / 全空格回落空串，超长按 32 字截断', async () => {
    mockApis({ layout: { ...layout, leadEntryTitle: '' } })
    expect((await page()).data.leadEntryTitle).toBe('')

    mockApis({ layout: { ...layout, leadEntryTitle: '   ' } })
    expect((await page()).data.leadEntryTitle).toBe('')

    mockApis({ layout: { ...layout, leadEntryTitle: '  留下联系方式  ' } })
    expect((await page()).data.leadEntryTitle).toBe('留下联系方式')

    // 32 个汉字以内原样；33 个截到 32（后端同样按 rune 截，端上再兜一层防旧库脏值）
    const exactly32 = '标'.repeat(32)
    mockApis({ layout: { ...layout, leadEntryTitle: exactly32 } })
    expect((await page()).data.leadEntryTitle).toBe(exactly32)

    mockApis({ layout: { ...layout, leadEntryTitle: '标'.repeat(40) } })
    expect((await page()).data.leadEntryTitle).toBe('标'.repeat(32))
  })

  it('简介真的超长才置 introClamped，并且展开/收起只切显示态', async () => {
    const longIntro = '这是一段很长的公司简介，用来验证截断与展开入口。'.repeat(4)
    mockApis({
      card: card({ profile: { cover: '', videoUrl: '', introText: longIntro } }),
      layout: { ...layout, introClamp: 1 },
    })
    const p = await page()
    expect(p.data.introClamped).toBe(true)
    // 每次重新拉配置都回到「收起」：否则同一页两次进来高度不同
    expect(p.data.introExpanded).toBe(false)

    p.toggleIntro()
    expect(p.data.introExpanded).toBe(true)
    p.toggleIntro()
    expect(p.data.introExpanded).toBe(false)

    // 短文 + 同样的 clamp：不截断也不给按钮（存量名片零变化）
    mockApis({
      card: card({ profile: { cover: '', videoUrl: '', introText: '专注机电安装二十年。' } }),
      layout: { ...layout, introClamp: 1 },
    })
    const p2 = await page()
    expect(p2.data.introClamped).toBe(false)
  })

  it('字号档设成 hidden 时不给「展开全文」：正文都不渲染，按钮点了也没反应', async () => {
    const longIntro = '简介'.repeat(200)
    // 字号档 hidden 时 wxml 里正文那个 text 整段不渲染（profile.introFontScale !== 'hidden'）。
    // 若此时还给展开入口，客户看到的是一个下面没有正文的按钮，点了什么都不发生。
    mockApis({
      card: card({
        profile: { cover: '', videoUrl: '', introText: longIntro, introFontScale: 'hidden' },
      }),
      layout: { ...layout, introClamp: 2 },
    })
    const p = await page()
    expect(p.data.introClamped).toBe(false)
    expect(p.data.introClamp, 'clamp 本身仍照常下发，只是不生效').toBe(2)

    // 同样的简介换成三档字号之一：照常截断并给入口（别把正常档一起关掉）
    mockApis({
      card: card({
        profile: { cover: '', videoUrl: '', introText: longIntro, introFontScale: 'medium' },
      }),
      layout: { ...layout, introClamp: 2 },
    })
    const p2 = await page()
    expect(p2.data.introClamped).toBe(true)
  })

  it('展开状态在下一次加载后复位成收起', async () => {
    const longIntro = '简介'.repeat(200)
    mockApis({
      card: card({ profile: { cover: '', videoUrl: '', introText: longIntro } }),
      layout: { ...layout, introClamp: 2 },
    })
    const p = await page()
    p.toggleIntro()
    expect(p.data.introExpanded).toBe(true)

    mocks.request.mockClear()
    await p.loadAll()
    await flush()
    expect(p.data.introExpanded).toBe(false)
  })

  // 加载失败时不能把开关全刷成 false——那等于一次断网就把客户内容全关掉。
  it('接口失败时不动已有开关（保留上一次成功加载的值）', async () => {
    mockApis({ layout: { ...layout, showProfileBlock: false } })
    const p = await page()
    expect(p.data.showProfileBlock).toBe(false)

    mockApis({ fail: true })
    await p.loadAll()
    await flush()
    expect(p.data.showProfileBlock).toBe(false)
    expect(p.data.showServiceBlock).toBe(true)
  })
})

describe('WXML 静态守门：开关必须是 !== false', () => {
  it('量尺自检：能区分正确写法与四种误用', () => {
    const ok = '<view wx:if="{{showProfileBlock !== false}}">'
    expect(truthyConditions(ok, 'showProfileBlock')).toEqual([])
    // 裸真值：旧后端不下发 → undefined → 整块消失
    expect(truthyConditions('<view wx:if="{{showProfileBlock}}">', 'showProfileBlock').length).toBe(1)
    // 用 && 串联也会被当条件
    expect(
      truthyConditions('<view wx:if="{{showProfileBlock && a}}">', 'showProfileBlock').length
    ).toBe(1)
    // 多条件里混一个裸真值（另一个写了 !== false 也会被一起放过 → 必须逐个判）
    expect(
      truthyConditions(
        '<view wx:if="{{showCompanyName !== false || showCaseButton}}">',
        'showCaseButton'
      ).length
    ).toBe(1)
    // 合法：与 false 比较（组件里加修饰类就是这么写的）
    expect(
      truthyConditions('<view wx:if="{{showCompanyName === false}}">', 'showCompanyName')
    ).toEqual([])
    // 属性透传不是条件判断：`show-company-name="{{showCompanyNameOnCard}}"` 传的是布尔值
    expect(
      truthyConditions('<employee-card show-company-name="{{showCompanyNameOnCard}}" />', 'showCompanyNameOnCard')
    ).toEqual([])
    // 前缀相同的另一个字段不能误伤
    expect(truthyConditions('<view wx:if="{{showCompanyNameOnCard}}">', 'showCompanyName')).toEqual([])
    // 标签抓取器自检：抓得到，且假关写法能被看见
    expect(tagsUsing('<view style="{{showContactPhone ? \'\' : \'display:none\'}}">', 'showContactPhone').length).toBe(1)
  })

  it('首页：三个整块开关都以 !== false 门控，没有一处裸真值', () => {
    for (const k of PAGE_GATED) {
      expect(INDEX_WXML, `${k} 在首页 wxml 里没有 !== false 门控`).toContain(`${k} !== false`)
    }
    for (const k of PAGE_SWITCHES) {
      expect(truthyConditions(INDEX_WXML, k), `${k} 在首页 wxml 里被当裸真值用`).toEqual([])
    }
  })

  it('名片卡：六个字段全部以 !== false 门控，没有一处裸真值', () => {
    for (const k of CARD_SWITCHES) {
      // showCompanyName 在 class 修饰里用的是 `=== false`，门控本身仍必须 !false
      expect(CARD_WXML, `${k} 在组件 wxml 里没有 !== false 门控`).toContain(`${k} !== false`)
      expect(truthyConditions(CARD_WXML, k), `${k} 在组件 wxml 里被当裸真值用`).toEqual([])
    }
  })

  it('首页六个属性按 kebab-case 透传到 employee-card', () => {
    const tag = INDEX_WXML.match(/<employee-card\b[\s\S]*?\/>/)?.[0]
    expect(tag, '量尺自检：必须找到 employee-card 节点').toBeTruthy()
    for (const [camel, kebab] of Object.entries(KEBAB)) {
      expect(tag, `${kebab} 未透传`).toContain(`${kebab}="{{${camel}}}"`)
    }
  })

  it('组件六个属性都声明为 Boolean 且缺省 true（旧页面不传即显示）', () => {
    const props = CARD_TS.slice(CARD_TS.indexOf('properties:'), CARD_TS.indexOf('data:'))
    for (const k of CARD_SWITCHES) {
      const re = new RegExp(k + ':\\s*\\{[^}]*type:\\s*Boolean[^}]*value:\\s*true')
      expect(props, `${k} 缺省不是 true`).toMatch(re)
    }
  })

  // 关闭必须靠 wx:if 摘节点，不能用 display:none / visibility:hidden 假关：
  // 假关之后 padding / border / 空行还在，客户看到的是一条空白带。
  it('关闭靠 wx:if 摘节点，不用 display:none / visibility:hidden 假关', () => {
    let touched = 0
    for (const src of [stripComments(INDEX_WXML), stripComments(CARD_WXML)]) {
      for (const k of [...PAGE_SWITCHES, 'showCompanyName']) {
        for (const tag of tagsUsing(src, k)) {
          touched++
          expect(tag, `${k} 用样式假关：${tag.slice(0, 80)}`).not.toMatch(
            /display\s*:\s*none|visibility\s*:\s*hidden/
          )
        }
      }
    }
    // 量尺自检：一条也没扫到说明正则写挂（或开关全被删了），此时断言恒真
    expect(touched, '没扫到任何使用开关的标签').toBeGreaterThan(5)
  })

  it('联系表整块只在三列全关时收掉，不留下空标题与留白', () => {
    // .ec-rows 是整块（含分隔线），三列都关必须整块摘掉
    expect(CARD_WXML).toMatch(
      /<view class="ec-rows"\s+wx:if="\{\{showContactPhone !== false \|\| showContactLandline !== false \|\| showContactEmail !== false\}\}"/
    )
    // 地址在 ec-addr 里，独立于 ec-rows——关掉地址不能把手机邮箱一起带走
    expect(CARD_WXML).toMatch(/<view class="ec-addr" wx:if="\{\{company\.address && showContactAddress !== false\}\}"/)
    // 公司名与「查看案例」共处一行：只剩按钮时要贴右缘，否则按钮会飘在左半
    expect(CARD_WXML).toContain("showCompanyName === false ? ' ec-line3--no-cname' : ''")
    expect(APP_WXSS).toContain('.emp-card .ec-line3--no-cname')
  })

  it('简介截断用具体类名八档，且与后端 MaxIntroClamp 逐档对齐', () => {
    const max = Number(MODEL.match(/MaxIntroClamp\s*=\s*(\d+)/)?.[1])
    expect(max, '量尺自检：后端 MaxIntroClamp 必须能读到').toBeGreaterThan(0)

    const classes = [...INDEX_WXSS.matchAll(/\.intro-clamp-(\d+)\s*\{\s*-webkit-line-clamp:\s*(\d+)/g)]
      .map((m) => ({ cls: Number(m[1]), line: Number(m[2]) }))
    expect(classes.length, '简介档位类数量应与 MaxIntroClamp 相同').toBe(max)
    for (let i = 1; i <= max; i++) {
      const hit = classes.find((c) => c.cls === i)
      expect(hit, `缺 .intro-clamp-${i}`).toBeTruthy()
      // 类名与 line-clamp 值必须同号，错位会让「选 3 行」显示 5 行
      expect(hit!.line).toBe(i)
    }
    // 多一档没有意义：端上归一上限是 8，写 9 档会被 MaxIntroClamp 挡在外面
    expect(INDEX_WXSS).not.toMatch(/\.intro-clamp-9\b/)

    // -webkit-line-clamp 只在 -webkit-box 下生效：缺 display 会让类形同虚设。
    // 选择器必须是双类 `.intro.intro-clamp`：app.wxss 的 `.intro { display: block }`
    // 与它同为单类选择器，靠「页面样式排在全局之后」取胜太脆——构建顺序一变，
    // clamp 整体失效，而症状与「微信客户端不认 -webkit-box」一模一样，真机排查会被带偏。
    const base = INDEX_WXSS.match(/\.intro\.intro-clamp\s*\{([^}]*)\}/)?.[1] || ''
    expect(base, '基础截断规则必须用 .intro.intro-clamp 双类选择器').toBeTruthy()
    expect(base).toContain('display: -webkit-box')
    expect(base).toContain('-webkit-box-orient: vertical')
    expect(base).toContain('overflow: hidden')
    // 反向兜底：单类写法的旧选择器不许再出现（否则上面的双类匹配会同时命中半截）
    expect(INDEX_WXSS).not.toMatch(/(^|[\s,}])\.intro-clamp\s*\{/m)
  })

  it('展开入口绑在 toggleIntro 上，文案随状态切换', () => {
    expect(INDEX_WXML).toMatch(/wx:if="\{\{introClamped\}\}"/)
    expect(INDEX_WXML).toContain('bindtap="toggleIntro"')
    expect(INDEX_WXML).toContain("{{introExpanded ? '收起' : '展开全文'}}")
    // 截断类只在「已截且未展开」时加：展开后必须整体撤掉，
    // 否则 -webkit-box 会在末尾补省略号，看起来像没展开
    expect(INDEX_WXML).toContain(
      "{{introClamped && !introExpanded ? ' intro-clamp intro-clamp-' + introClamp : ''}}"
    )
    expect(INDEX_TS).toContain('toggleIntro()')
    expect(INDEX_TS).toMatch(/introExpanded:\s*!this\.data\.introExpanded/)
  })

  it('留资入口标题空串回落默认名，不渲染空节点', () => {
    expect(INDEX_WXML).toContain("{{leadEntryTitle || '留下联系方式'}}")
  })

  it('模块级开关包裹的是整块 section，不只是一个标题', () => {
    // 简介整块
    expect(INDEX_WXML).toMatch(/<view wx:if="\{\{showProfileBlock !== false\}\}" class="section mp-profile"/)
    // 业务服务整块（跟着板块顺序里的 service 项）
    expect(INDEX_WXML).toMatch(
      /<view wx:if="\{\{item === 'service' && showServiceBlock !== false\}\}" class="section mp-services"/
    )
    // 「更多案例」是精选案例里的次级入口，单独门控
    expect(INDEX_WXML).toMatch(/<view class="sec-link" wx:if="\{\{showMoreCases !== false\}\}" bindtap="goAllCases"/)
  })

  it('首页 TS 九个开关都用 !== false 归一（不是 === true）', () => {
    for (const k of PAGE_SWITCHES) {
      expect(INDEX_TS, `${k} 归一写法不是 !== false`).toContain(`const ${k} = layout.${k} !== false`)
      // 必须进 setData，否则 wxml 永远是初值 true
      expect(INDEX_TS).toMatch(new RegExp('^\\s+' + k + ',$', 'm'))
    }
    expect(INDEX_TS).toContain('const introClamp = Math.max(0, Math.min(8, Math.floor(Number(layout.introClamp) || 0)))')
    expect(INDEX_TS).toContain('const leadEntryTitle = normalizeTitle(layout.leadEntryTitle)')
  })
})
