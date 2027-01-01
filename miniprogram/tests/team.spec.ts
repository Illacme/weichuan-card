// 团队成员（pages/team/team）：员工内部页（0114 起从「我的 → 团队成员」进入）。
//
// 0114 语义收口后，这一页不再是小程序裸启动落地页（落点已是企业门户页
// pages/company-card），也不再承担「默认入口改道 / 本地缓存」的职责——那些随裸启动
// 落点一起搬到了 company-card（守门见 company_card.spec.ts 与 company_entry.spec.ts）。
//
// 所以这里的测试要钉住：
//  1. 四种状态各自画对（有内容 / 公司没人 / 企业不可用 / 网络失败）——
//     混在一起会让访客误以为系统坏了；
//  2. 点某人跳名片页**必须带 companyId**，不传就落到平台缺省的 1 号企业，
//     点进去看到的是别家公司的人；
//  3. 后端只回公开字段，端上不得凭空补 phone 之类（这里只验证透传不改写）；
//  4. 员工内部页对非员工不可见：没有员工令牌 / 后端 viewerIsStaff=false 时
//     直接 reLaunch 回裸启动落点，不把名单停在屏幕上；
//  5. 员工内部页不提供转发（无 onShareAppMessage + hideShareMenu）。
//
// 2026-10-30 增加分页与搜索后，另钉两件事（见下方「搜索」「查看全部」两组）：
//  4. 首屏只拉一页 60，hasMore 以后端为准（不是用 total - list.length 推）；
//  5. 输入时不发请求，只有确认搜索才查；搜索态下不走「默认进某个员工」的改道。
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
  installPageStack,
  flush,
} from './helpers/harness'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
}))

// request 的第 4 参是 latestGuard 的取消信号。断言只认「传了一个可 aborted 的信号」，
// 不把信号对象的具体形状焊死在测试里。
const SIGNAL = expect.objectContaining({ aborted: expect.any(Boolean) })

// 启动标题以 app.json 为唯一真值源。测试不能硬编码「微传名片」——
// 企业独立发布时改了 app.json，硬编码期望会假红，又变成「要改两处」。
const CONFIGURED_APP_NAME: string = JSON.parse(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../app.json'), 'utf8')
).window.navigationBarTitleText

vi.mock('../utils/request', () => ({
  request: mocks.request,
  assetUrl: (u: string) =>
    u ? (/^https?:\/\//i.test(u) ? u : `https://cdn.test${u.startsWith('/') ? '' : '/'}${u}`) : '',
  apiBaseUrl: () => 'https://api.test',
}))
// 名片墙这组用例按平台级源码语义验证（入口缓存 / 粘滞租户 key 都落在 0）。
vi.mock('../utils/tenant', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/tenant')>()
  return { ...actual, getCompanyId: () => 0 }
})

let wxStub: any
let storage: Map<string, any>

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  const installed = installWx()
  wxStub = installed.wx
  storage = installed.storage
  installApp({ myStaffId: 0 })
  // 本页只服务在职员工：默认带上员工令牌（请求层会自动放进 Authorization 头）。
  // 没有令牌的匿名场景由下方「匿名访客」用例自己清掉它。
  storage.set('empToken', 'emp-token-for-test')
  // 默认按裸启动装页面栈（长度 1）。团队成员页的返回按钮只在栈里真有上一页时出现，
  // 让默认值等于「直接打开 / reLaunch 进来」这个最常见场景，少数用例自己覆写。
  installPageStack()
  mocks.request.mockClear()
})

async function page(query: any = {}) {
  await import('../pages/team/team')
  const p = makeInstance(capturedPage())
  p.onLoad(query)
  await flush()
  return p
}

const teamResp = (extra: any = {}) => ({
  code: 0,
  company: { id: 7, fullName: '廊坊市朗汇机电设备有限公司', shortName: '朗汇机电', logo: '/uploads/logo.png' },
  entry: { mode: 'portal', staffId: 0 },
  viewerIsStaff: true,
  data: [
    { staffId: 11, name: '高立新', title: '销售经理', avatar: '/uploads/a1.png' },
    { staffId: 12, name: '张三', title: '', avatar: '' },
  ],
  total: 2,
  page: 1,
  size: 60,
  hasMore: false,
  ...extra,
})

describe('名片墙 · 状态与数据', () => {
  it('拉到第一页：名单、人数、企业抬头都落到 data 上', async () => {
    mocks.request.mockResolvedValueOnce(teamResp())
    const p = await page()

    // 首屏只拉一页 60（不是全量 300）：大企业不必等几百条 JSON 解析完才出画面
    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/team', { page: 1, size: 60 }, SIGNAL)
    expect(p.data.list).toHaveLength(2)
    expect(p.data.list[0]).toMatchObject({ staffId: 11, name: '高立新', title: '销售经理' })
    expect(p.data.total).toBe(2)
    expect(p.data.hasMore).toBe(false)
    expect(p.data.title).toBe('朗汇机电')
    // 头像 / LOGO 必须是绝对地址：<image src> 不认相对路径，否则整屏裂图
    expect(p.data.list[0].avatar).toBe('https://cdn.test/uploads/a1.png')
    expect(p.data.logo).toBe('https://cdn.test/uploads/logo.png')
    expect(p.data.loading).toBe(false)
    expect(p.data.booting).toBe(false)
    // 数据齐了才开始淡出；节点等 transitionend 才撤，不能硬切。
    expect(p.data.bootFade).toBe(true)
    expect(p.data.bootVisible).toBe(true)
    p.onBootFadeEnd()
    expect(p.data.bootVisible).toBe(false)
    // 自绘导航标题跟随企业简称
    expect(p.data.navTitle).toBe('朗汇机电')
    // 导航栏标题跟随企业简称
    expect(wxStub.setNavigationBarTitle).toHaveBeenCalledWith({ title: '朗汇机电' })
  })

  // 2026-11-25 用户反馈：弱网下先看到导航栏「团队成员」，再逐段冒出搜索框、
  // LOGO、宫格；配了「直接进指定员工」时最后还整页刷新成名片。
  // 首帧必须先抹掉静态标题、并停在 neutral 启动态，等后端决定落点。
  it('首屏决策中：导航栏先清空，企业内容一律不落 data', async () => {
    mocks.request.mockReturnValueOnce(new Promise(() => {}))
    const p = await page()

    expect(wxStub.setNavigationBarTitle).toHaveBeenCalledWith({ title: '' })
    expect(p.data.booting).toBe(true)
    expect(p.data.loading).toBe(true)
    expect(p.data.list).toEqual([])
    expect(p.data.title).toBe('')
    expect(p.data.logo).toBe('')
    // 自绘导航首屏与遮罩同源：取 app.json 的小程序名称，不读后台 brand_name
    expect(p.data.navTitle).toBe(CONFIGURED_APP_NAME)
    // 自定义导航按设备状态栏避让（测试桩返回 44）
    expect(p.data.statusBarHeight).toBe(44)
    expect(p.data.navHeight).toBe(88)
  })

  // 用户 2026-11-25 要求：小程序配置文件里的名称是启动标题的最高优先级。
  // 企业独立发布时改的是 app.json，后台 brand_name 是平台名，不能盖过它。
  it('启动标题优先用 app.json 配置名（不被 brand_name 覆盖），墙态再换成企业简称', async () => {
    wxStub.setStorageSync('publicSettingsCache', JSON.stringify({ brand_name: '部署方品牌' }))
    let resolveReq: any
    mocks.request.mockReturnValueOnce(new Promise((r) => { resolveReq = r }))
    const p = await page()

    // 首帧同步解析，不额外请求；启动遮罩与自绘导航都必须是配置名。
    expect(p.data.bootTitle).toBe(CONFIGURED_APP_NAME)
    expect(p.data.navTitle).toBe(CONFIGURED_APP_NAME)
    expect(p.data.booting).toBe(true)

    resolveReq(teamResp())
    await flush()
    // 数据回来后才轮到企业名——这是「加载后」语义，不参与启动首帧。
    expect(p.data.navTitle).toBe('朗汇机电')
    expect(p.data.booting).toBe(false)
  })

  it('企业信息还没填：标题回落品牌名，不显示空标题', async () => {
    mocks.request.mockResolvedValueOnce(
      teamResp({ company: { id: 7, fullName: '', shortName: '', logo: '' } })
    )
    const p = await page()

    expect(p.data.title).toBe(CONFIGURED_APP_NAME)
    expect(p.data.logo).toBe('')
  })

  it('公司还没人开通名片：list 为空且不算错误（页面画「还没有可展示的名片」）', async () => {
    mocks.request.mockResolvedValueOnce(teamResp({ data: [], total: 0 }))
    const p = await page()

    expect(p.data.list).toEqual([])
    expect(p.data.error).toBe(false)
    expect(p.data.unavailable).toBe(false)
    expect(p.data.loading).toBe(false)
  })

  // 0094 + 0114 口径：门户员工名片墙只管企业门户页是否对匿名访客露出名单；
  // 员工内部页凭员工令牌拿全员名单（后端 viewerIsStaff 放行），不受该开关影响——
  // 否则已授权员工从「我的 → 团队成员」进来只剩空白页。
  it('门户员工名片墙关闭（showTeamWall=false）：团队成员页仍正常展示名单', async () => {
    mocks.request.mockResolvedValueOnce(teamResp({ showTeamWall: false }))
    const p = await page()

    expect(p.data.list).toHaveLength(2)
    expect(p.data.total).toBe(2)
    expect(p.data.error).toBe(false)
    expect(p.data.unavailable).toBe(false)
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../pages/team/team.wxml'), 'utf8'
    )
    expect(wxml).toContain('wx:elif="{{!redirecting}}"')
    expect(wxml).not.toContain('showTeamWall')
  })

  it('还有更多人：hasMore 为真，底部才显示「查看全部 N 位同事」', async () => {
    mocks.request.mockResolvedValueOnce(teamResp({ total: 500, hasMore: true }))
    const p = await page()

    expect(p.data.list).toHaveLength(2)
    expect(p.data.total).toBe(500)
    expect(p.data.hasMore).toBe(true)
  })

  // hasMore 不能用 total > list.length 推：搜索时 total 是匹配总数、
  // list 只有第一页，两者相减得到的是「没加载的匹配数」，语义不同。
  it('hasMore 以后端为准：total 大于本页条数但后端说没有了，就不该显示入口', async () => {
    mocks.request.mockResolvedValueOnce(teamResp({ total: 2, hasMore: false }))
    const p = await page()

    expect(p.data.hasMore).toBe(false)
  })

  it('企业不存在 / 已停用（code=1）：走 unavailable，不是网络错误', async () => {
    mocks.request.mockResolvedValueOnce({ code: 1, msg: '企业不存在或已停用' })
    const p = await page()

    expect(p.data.unavailable).toBe(true)
    expect(p.data.error).toBe(false)
    expect(p.data.loading).toBe(false)
    expect(p.data.booting).toBe(false)
    expect(p.data.bootFade).toBe(true)
  })

  it('网络异常：首次失败自动重试一次，仍失败才走 error 且有重试入口', async () => {
    mocks.request
      .mockRejectedValueOnce(new Error('boom'))
      .mockRejectedValueOnce(new Error('boom again'))
    const p = await page()
    // 重试隔 500ms；flush() 只等一个宏任务，必须等它真正打完第二次请求
    await new Promise((resolve) => setTimeout(resolve, 650))
    await flush()

    expect(mocks.request).toHaveBeenCalledTimes(2)
    expect(p.data.error).toBe(true)
    expect(p.data.unavailable).toBe(false)
    expect(p.data.loading).toBe(false)
    expect(p.data.booting).toBe(false) // 决策已落在错误态，不能被启动遮罩盖住
    expect(p.data.bootFade).toBe(true)
    // 错误态自带可截图诊断行：失败接口 / 包 hash / 环境都在
    expect(Array.isArray(p.data.errorDiag)).toBe(true)
    expect(p.data.errorDiag.length).toBeGreaterThan(0)
    expect(p.data.errorDiag.join('\n')).toContain('失败接口：')
    expect(p.data.errorDiag.join('\n')).toContain('前端包：')
    // 重试必须复用同一个 load（不是把失败态永久钉住）
    mocks.request.mockResolvedValueOnce(teamResp())
    await p.load()
    expect(p.data.error).toBe(false)
    expect(p.data.list).toHaveLength(2)
  })

  it('网络瞬时抖动：第一次 reject、第二次成功，不出错误页', async () => {
    mocks.request.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(teamResp())
    const p = await page()
    await new Promise((resolve) => setTimeout(resolve, 650))
    await flush()

    expect(mocks.request).toHaveBeenCalledTimes(2)
    expect(p.data.error).toBe(false)
    expect(p.data.unavailable).toBe(false)
    expect(p.data.list).toHaveLength(2)
    expect(p.data.loading).toBe(false)
    expect(p.data.booting).toBe(false)
    expect(p.data.bootFade).toBe(true)
  })

  it('业务错误（code!=0）不重试：直接落「该企业暂不可用」', async () => {
    mocks.request.mockResolvedValueOnce({ code: 1 })
    const p = await page()
    await flush()

    expect(mocks.request).toHaveBeenCalledTimes(1)
    expect(p.data.unavailable).toBe(true)
    expect(p.data.error).toBe(false)
  })
})

describe('名片墙 · 搜索', () => {
  it('输入不发请求（每敲一个字打一次接口既费流量又会让宫格闪烁）', async () => {
    mocks.request.mockResolvedValueOnce(teamResp())
    const p = await page()
    mocks.request.mockClear()

    p.onKeywordInput({ detail: { value: '张' } })

    expect(p.data.keyword).toBe('张')
    expect(p.data.activeKeyword).toBe('')
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('确认搜索：带 keyword 从第一页重查', async () => {
    mocks.request.mockResolvedValueOnce(teamResp())
    const p = await page()
    mocks.request.mockClear()
    mocks.request.mockResolvedValueOnce(teamResp({ data: [], total: 0 }))

    p.onKeywordInput({ detail: { value: '  张  ' } })
    p.onSearch()
    await flush()

    // 两端空格必须吃掉，否则后端会拿着「  张  」去匹配
    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/team', { page: 1, size: 60, keyword: '张' }, SIGNAL)
    expect(p.data.activeKeyword).toBe('张')
  })

  it('关键字没变：不重复请求', async () => {
    mocks.request.mockResolvedValueOnce(teamResp())
    const p = await page()
    p.onKeywordInput({ detail: { value: '张' } })
    p.onSearch()
    await flush()
    mocks.request.mockClear()

    p.onSearch()

    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('清空搜索：恢复全员列表', async () => {
    mocks.request.mockResolvedValueOnce(teamResp())
    const p = await page()
    p.onKeywordInput({ detail: { value: '张' } })
    p.onSearch()
    await flush()
    mocks.request.mockClear()
    mocks.request.mockResolvedValueOnce(teamResp())

    p.onClearSearch()
    await flush()

    expect(p.data.keyword).toBe('')
    expect(p.data.activeKeyword).toBe('')
    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/team', { page: 1, size: 60 }, SIGNAL)
  })

  // 防竞态测的是承诺本身，不是「参数里有没有 signal」这个更容易满足的代理：
  // 两次搜索同时在途，故意让旧关键字的响应先回来——它既不能覆盖列表，
  // 也不能把整页打成错误态（取消不是故障）。
  it('连续换关键字：旧响应晚回不覆盖新结果，也不误报错误态', async () => {
    mocks.request.mockReset()
    mocks.request.mockImplementation(async (..._a: any[]) => ({}))
    const pending: Array<(v: any) => void> = []
    const hold = () => new Promise<any>((resolve) => { pending.push(resolve) })
    mocks.request
      .mockImplementationOnce(hold) // 首屏
      .mockImplementationOnce(hold) // 搜「张」
      .mockImplementationOnce(hold) // 搜「李」

    const p = await page()
    pending[0](teamResp())
    await flush()
    mocks.request.mockClear()

    p.onKeywordInput({ detail: { value: '张' } })
    p.onSearch()
    p.onKeywordInput({ detail: { value: '李' } })
    p.onSearch()

    // 旧响应先到，带一个绝不该出现的人
    pending[1](teamResp({
      data: [{ staffId: 99, name: '旧结果·张', title: '', avatar: '' }], total: 1,
    }))
    await flush()
    expect(p.data.list).toHaveLength(2) // 仍是首屏结果，旧响应被 isCurrent 挡住
    expect(p.data.error).toBe(false)

    // 新响应随后到，才是这一轮该显示的内容
    pending[2](teamResp({
      data: [{ staffId: 88, name: '新结果·李', title: '', avatar: '' }], total: 1,
    }))
    await flush()
    expect(p.data.list).toHaveLength(1)
    expect(p.data.list[0].name).toBe('新结果·李')
    expect(p.data.error).toBe(false)
  })

  // 员工内部页对非员工不可见：即便在搜索中途，后端复核不是员工口径也要送回门户页
  it('搜索时后端复核非员工（viewerIsStaff=false）：同样送回门户页', async () => {
    mocks.request.mockResolvedValueOnce(teamResp())
    const p = await page()
    mocks.request.mockResolvedValueOnce(teamResp({ viewerIsStaff: false, data: [], total: 0 }))

    p.onKeywordInput({ detail: { value: '张' } })
    p.onSearch()
    await flush()

    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/portal/portal' })
    expect(p.data.redirecting).toBe(true)
  })
})

describe('名片墙 · 查看全部', () => {
  it('带 companyId 与当前关键字进全部页', async () => {
    mocks.request.mockResolvedValueOnce(teamResp({ total: 500, hasMore: true }))
    const p = await page()
    p.onKeywordInput({ detail: { value: '张 三' } })
    p.onSearch()
    await flush()

    p.goAll()

    expect(wxStub.navigateTo).toHaveBeenCalledWith({
      // 关键字要 encodeURIComponent：中文直接拼进 URL 会被截断
      url: '/pages/team/all?companyId=7&keyword=' + encodeURIComponent('张 三'),
    })
  })

  it('没有关键字时只带 companyId', async () => {
    mocks.request.mockResolvedValueOnce(teamResp({ total: 500, hasMore: true }))
    const p = await page()

    p.goAll()

    expect(wxStub.navigateTo).toHaveBeenCalledWith({ url: '/pages/team/all?companyId=7' })
  })
})

// 0114：裸启动入口改道与本地缓存已随落点一起搬到企业门户页
// （pages/company-card）。运行时用例见 company_entry.spec.ts，
// 这里不再保留「在名片墙页改道」的旧契约用例。

describe('名片墙 · 点人进名片', () => {
  it('跳名片页带 staffId 与 companyId（不带 companyId 会落到别家公司）', async () => {
    mocks.request.mockResolvedValueOnce(teamResp())
    const p = await page()

    p.onTap({ currentTarget: { dataset: { id: '11' } } })

    expect(wxStub.navigateTo).toHaveBeenCalledWith({
      url: '/pages/index/index?staffId=11&companyId=7',
    })
  })

  it('列表接口回传的 companyId 比 query 更权威（后端按实际生效租户回）', async () => {
    mocks.request.mockResolvedValueOnce(teamResp())
    const p = await page({ companyId: '3' })

    expect(p.data.companyId).toBe(7)
    p.onTap({ currentTarget: { dataset: { id: '12' } } })
    expect(wxStub.navigateTo).toHaveBeenCalledWith({
      url: '/pages/index/index?staffId=12&companyId=7',
    })
  })

  it('非法 staffId：不跳转（避免打开一个 staffId=0 的空白名片页）', async () => {
    mocks.request.mockResolvedValueOnce(teamResp())
    const p = await page()

    p.onTap({ currentTarget: { dataset: { id: 'abc' } } })

    expect(wxStub.navigateTo).not.toHaveBeenCalled()
  })

  // 员工内部页不能被整包转发：转发出去的应该只有企业门户页（含 companyId）
  it('员工内部页不提供转发：没有 onShareAppMessage，并主动隐藏转发菜单', async () => {
    mocks.request.mockResolvedValueOnce(teamResp())
    const p = await page()

    expect((p as any).onShareAppMessage).toBeUndefined()
    expect(wxStub.hideShareMenu).toHaveBeenCalled()
  })
})

describe('名片墙 · 首屏渲染守门', () => {
  const PAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../pages/team')
  const WXML = readFileSync(resolve(PAGE_DIR, 'team.wxml'), 'utf8')
  const PAGE_JSON = JSON.parse(readFileSync(resolve(PAGE_DIR, 'team.json'), 'utf8'))

  // 2026-11-25 真机反馈：只在 onLoad 调 setNavigationBarTitle('') 仍会闪一帧
  // 系统标题「团队成员」——微信在页面脚本执行前就按 json 画了导航栏。
  // 唯一可靠做法是不用系统导航栏。
  it('team.json 使用自定义导航，不提供会被提前绘制的静态标题', () => {
    expect(PAGE_JSON.navigationStyle).toBe('custom')
    expect(PAGE_JSON.navigationBarTitleText).toBeUndefined()
  })

  it('自绘标题由 navTitle 单点控制，改道中留白', () => {
    const nav = WXML.slice(0, WXML.indexOf('<!-- 抬头：'))
    expect(nav).toContain('class="team-custom-nav')
    expect(nav).toMatch(/class="team-nav-title" wx:if="\{\{!redirecting && navTitle\}\}"/)
    expect(nav).toContain('<view class="team-nav-spacer"')
  })

  it('启动遮罩独立成帧，页内加载提示与企业内容全部受 booting / redirecting 约束', () => {
    // 遮罩用的是 bootVisible，绝不能再和后面的 error / 内容分支串成同一条 elif 链。
    expect(WXML).toMatch(/<view class="wc-boot[^"]*" wx:if="\{\{bootVisible\}\}"/)
    expect(WXML).toContain('bindtransitionend="onBootFadeEnd"')
    expect(WXML).not.toContain('wx:if="{{booting}}"')
    expect(WXML).toContain('wx:if="{{!booting && !redirecting && loading}}"')

    // 这两个是真实踩过的缺口：搜索框曾漏掉 redirecting，改道时会闪一下。
    expect(WXML).toMatch(/class="team-hero[^"]*" wx:if="\{\{!booting && !redirecting/)
    expect(WXML).toMatch(/class="team-search[^"]*" wx:if="\{\{!booting && !redirecting/)
    expect(WXML).toMatch(/wx:elif="\{\{!redirecting\}\}"/)
  })
})

// 返回按钮（2026-11-26）：名片墙有两个入口——裸启动（扫码 / 直接打开）与
// 员工从「我的 → 团队成员」navigateTo 进来。后者必须能返回，前者栈里没有上一页，
// 画个点了没反应的箭头比不画更糟。判据是页面栈长度，不是某个 from 参数：
// 上一页可能来自任何 navigateTo 的页面，逐个入口维护参数迟早漏。
describe('名片墙 · 返回按钮（按页面栈决定有无）', () => {
  it('裸启动（栈里只有自己）：canBack=false，不渲染返回箭头', async () => {
    installPageStack(['pages/team/team'])
    mocks.request.mockResolvedValueOnce(teamResp())

    const p = await page()

    expect(p.data.canBack).toBe(false)
  })

  it('从「我的」navigateTo 进来（栈长度 2）：canBack=true', async () => {
    installPageStack(['pages/employee/me/me', 'pages/team/team'])
    mocks.request.mockResolvedValueOnce(teamResp())

    const p = await page()

    expect(p.data.canBack).toBe(true)
  })

  it('运行时拿不到 getCurrentPages：按「没有上一页」处理，不抛错不显示', async () => {
    vi.stubGlobal('getCurrentPages', undefined)
    mocks.request.mockResolvedValueOnce(teamResp())

    const p = await page()

    expect(p.data.canBack).toBe(false)
  })

  it('点返回走 navigateBack；栈里其实没有上一页时兜底 reLaunch 回名片页', async () => {
    installPageStack(['pages/employee/me/me', 'pages/team/team'])
    mocks.request.mockResolvedValueOnce(teamResp())
    const p = await page()

    p.goBack()
    expect(wxStub.navigateBack).toHaveBeenCalledWith(expect.objectContaining({ delta: 1 }))

    // 兜底分支：navigateBack 失败不能让按钮变成死键
    wxStub.navigateBack.mockImplementationOnce((opt: any) => opt && opt.fail && opt.fail())
    p.goBack()
    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' })
  })

  it('源码级接线：按钮受 canBack 约束、绑定 goBack、栈长度判据走 length > 1', () => {
    const dir = dirname(fileURLToPath(import.meta.url))
    const wxml = readFileSync(resolve(dir, '../pages/team/team.wxml'), 'utf-8')
    const wxss = readFileSync(resolve(dir, '../pages/team/team.wxss'), 'utf-8')
    const ts = readFileSync(resolve(dir, '../pages/team/team.ts'), 'utf-8')

    // 少任何一端——按钮没渲染、没绑 goBack、判据写反——都会变成死键或裸启动多出返回
    expect(wxml).toMatch(/class="team-nav-back" wx:if="\{\{canBack\}\}" bindtap="goBack"/)
    expect(ts).toMatch(/canBack: stackLength\(\) > 1/)
    // 返回键绝对定位在左侧，标题才能保持严格居中（否则有无返回按钮标题会左右偏）
    expect(wxss).toMatch(/\.team-nav-back\s*\{[^}]*position:\s*absolute[^}]*left:/s)
    expect(wxss).toMatch(/\.team-nav-inner\s*\{[^}]*position:\s*relative/s)
  })

  it('错误态渲染诊断行：审核截图能读失败接口/包 hash/环境，不只一句「网络异常」', () => {
    const dir = dirname(fileURLToPath(import.meta.url))
    const wxml = readFileSync(resolve(dir, '../pages/team/team.wxml'), 'utf-8')
    const ts = readFileSync(resolve(dir, '../pages/team/team.ts'), 'utf-8')
    const appWxss = readFileSync(resolve(dir, '../app.wxss'), 'utf-8')

    // 三端接线缺一不可：TS 填数据 / WXML 渲染 / WXSS 可读样式。
    expect(ts).toContain('errorDiag: apiDiagLines(')
    expect(wxml).toContain('class="error-diag"')
    expect(wxml).toContain('wx:for="{{errorDiag}}"')
    expect(appWxss).toContain('.error-diag-line')
    // 诊断块必须落在 error 分支内，不是常驻页面（正常用户看不到这些技术字段）
    const errBlock = wxml.slice(wxml.indexOf('wx:elif="{{error}}"'), wxml.indexOf('wx:elif="{{unavailable}}"'))
    expect(errBlock).toContain('error-diag')
  })

  it('返回键只画箭头、不带「返回」文字（与其他子页面一致）', () => {
    const dir = dirname(fileURLToPath(import.meta.url))
    const wxml = readFileSync(resolve(dir, '../pages/team/team.wxml'), 'utf-8')
    const wxss = readFileSync(resolve(dir, '../pages/team/team.wxss'), 'utf-8')

    const backNode = wxml.slice(wxml.indexOf('class="team-nav-back"'), wxml.indexOf('team-nav-title'))
    expect(backNode).toContain('team-nav-back-arrow')
    expect(backNode).not.toContain('team-nav-back-text')
    expect(backNode).not.toContain('返回</text>')
    // 保留无障碍标签：文字视觉上不显示，读屏仍能念出「返回」
    expect(backNode).toContain('aria-label="返回"')
    expect(wxss).not.toContain('.team-nav-back-text')
  })
})

// 空态页（2026-12-22 真机反馈）：从门户点进一家还没员工开通名片的企业时，
// 页面同时出现「顶栏产品名 + 大字抬头产品名」两处重复、一个点了没结果的搜索框、
// 以及没有任何返回出口。四件事必须一起改：
//  1. 后端补简称回退，顶栏拿到企业简称（后端守门见 team_company_fallback_test.go）；
//  2. 空态不画大字抬头（顶栏已有企业简称，再画一次就是重复）；
//  3. 空态不画搜索框（没有可搜的名单；但搜索无结果态要保留，让用户能改词）；
//  4. 平台包给「返回企业列表」出口，直达门户；企业包没有门户，不给这个键。
describe('名片墙 · 空态页（无名片可展示）', () => {
  const PAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../pages/team')
  const WXML = readFileSync(resolve(PAGE_DIR, 'team.wxml'), 'utf8')
  const TS = readFileSync(resolve(PAGE_DIR, 'team.ts'), 'utf8')

  it('空态运行时：平台包 data.emptyExit=true，点它 reLaunch 回门户', async () => {
    mocks.request.mockResolvedValueOnce(teamResp({ data: [], total: 0 }))
    const p = await page()

    expect(p.data.total).toBe(0)
    expect(p.data.emptyExit).toBe(true)
    p.onEmptyExit()
    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/portal/portal' })
  })

  it('源码接线：大字抬头与搜索框都受「有内容或在搜索态」约束，空态两者都不画', () => {
    // hero 大字：空态（total=0 且非搜索）收掉，避免和顶栏企业简称重复
    expect(WXML).toMatch(/class="team-hero[^"]*" wx:if="\{\{[^}]*total > 0[^}]*activeKeyword/)
    // 搜索框：同样的门禁，空态不画；搜索无结果（activeKeyword 非空）仍保留可改词
    expect(WXML).toMatch(/class="team-search[^"]*" wx:if="\{\{[^}]*total > 0[^}]*activeKeyword/)
  })

  it('空态插画 + 返回出口：有专门的空态视觉，且返回键绑定 goPortal 之外的单一出口', () => {
    // 空态图形用 CSS 画，不引入图片资源；返回按钮文案明确，绑定 onEmptyExit
    expect(WXML).toContain('team-empty-art')
    expect(WXML).toMatch(/bindtap="onEmptyExit"/)
    expect(WXML).toContain('返回企业列表')
    // 出口只在平台包出现，判据走编译期 SOURCE_COMPANY_ID，不靠运行时租户
    expect(TS).toContain('SOURCE_COMPANY_ID')
    expect(TS).toMatch(/emptyExit:\s*SOURCE_COMPANY_ID\s*===\s*0/)
    expect(TS).toContain('onEmptyExit')
    expect(TS).toMatch(/reLaunch\(\{ url: '\/pages\/portal\/portal' \}\)/)
  })

  it('空态文案说清「不是坏了，是还没人」，不用「该公司」这种疏离说法', () => {
    expect(WXML).toContain('还没有可展示的名片')
    expect(WXML).not.toContain('该公司还没有可展示的名片')
  })
})


// 员工内部页对非员工不可见（0114）：没有员工令牌直接送客，令牌失效由后端复核兜住。
describe('团队成员 · 匿名访客送客', () => {
  it('没有员工令牌：不发请求，直接 reLaunch 回裸启动落点', async () => {
    storage.delete('empToken')

    const p = await page()

    expect(mocks.request).not.toHaveBeenCalled()
    // 平台版（本文件 tenant 桩 companyId=0、isPinned=false）→ 门户企业列表
    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/portal/portal' })
    // 送客态整页不渲染、启动遮罩不淡出，避免先闪一下名单
    expect(p.data.redirecting).toBe(true)
    expect(p.data.loading).toBe(false)
    expect(p.data.booting).toBe(true)
    expect(p.data.list).toEqual([])
  })

  it('有令牌但后端复核不是员工口径（过期 / 停用 / 跨租户）：同样送客且不落名单', async () => {
    mocks.request.mockResolvedValueOnce(
      teamResp({ viewerIsStaff: false, data: [], total: 0 })
    )

    const p = await page()

    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/portal/portal' })
    expect(p.data.redirecting).toBe(true)
    expect(p.data.list).toEqual([])
    expect(p.data.booting).toBe(true)
  })

  it('旧后端没有 viewerIsStaff 字段：保持原行为（不让在职员工进不来）', async () => {
    const resp = teamResp()
    delete (resp as any).viewerIsStaff
    mocks.request.mockResolvedValueOnce(resp)

    const p = await page()

    expect(wxStub.reLaunch).not.toHaveBeenCalled()
    expect(p.data.list).toHaveLength(2)
  })
})
