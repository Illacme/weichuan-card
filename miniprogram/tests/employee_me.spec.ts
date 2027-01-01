// 员工「我的」页：登录态总开关 + 改密入口。
// 改密这条链路尤其要紧——成功后旧令牌立即失效，必须真的把人踢回未登录态，
// 否则页面还显示着「已登录」，下一步操作全部 401。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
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
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
  goAdminArea: vi.fn(async () => {}),
}))

vi.mock('../utils/request', () => ({
  request: mocks.request,
  assetUrl: (u: string) =>
    u ? (/^https?:\/\//i.test(u) ? u : `https://cdn.test${u.startsWith('/') ? '' : '/'}${u}`) : '',
  apiBaseUrl: () => 'https://api.test',
}))
vi.mock('../utils/adminEntry', () => ({ goAdminArea: mocks.goAdminArea }))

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
  mocks.goAdminArea.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
  // 线索角标用例按请求路径装了 mockImplementation，这里恢复默认，
  // 免得实现泄漏到后面用例（mockClear 只清调用记录，不清实现）。
  mocks.request.mockReset()
  mocks.request.mockImplementation(async () => ({}))
})

async function page() {
  await import('../pages/employee/me/me')
  return makeInstance(capturedPage())
}

function lastToast(): string {
  const calls = wxStub.showToast.mock.calls
  return calls.length ? calls[calls.length - 1][0].title : ''
}

// 「我的」页 onShow 会读平台包公开配置（注册开关 + 门户介绍文案），
// 这是与登录态无关的常驻请求。断言「未登录不发业务请求」时要把它排除，
// 只校验没有资料 / 线索等真正需要登录态的请求。
function businessCalls(): any[] {
  return mocks.request.mock.calls.filter(
    (args: any[]) => args[1] !== '/api/company-register/config' && args[1] !== '/api/public/settings'
  )
}

const meData = {
  code: 0,
  pendingModify: true,
  data: { staffId: 42, name: '张伟', avatar: '/uploads/a.png', phone: '138' },
}

describe('employee/me 页', () => {
  // 未登录是常态（访客也会落到这页），不能因此发请求或报错
  it('无令牌：直接回未登录态，不发请求', async () => {
    const p = await page()

    await p.onShow()
    await flush()

    expect(businessCalls()).toHaveLength(0)
    expect(p.data.me).toBeNull()
    expect(p.data.pendingModify).toBe(false)
  })

  // onShow 而非 onLoad：从登录页/编辑页返回必须刷新登录态与资料
  it('有令牌：onShow 拉资料，头像拼绝对，回写 globalData.myStaffId', async () => {
    storage.set('empToken', 'tk-1')
    mocks.request.mockResolvedValueOnce(meData)
    const p = await page()

    p.onShow()
    await flush()

    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/employee/me')
    expect(p.data.me.name).toBe('张伟')
    expect(p.data.me.avatar).toBe('https://cdn.test/uploads/a.png')
    expect(p.data.pendingModify).toBe(true)
    // 名片页 switchTab 回来靠这个编号取数，漏写会显示别人的名片
    expect(app.globalData.myStaffId).toBe(42)
  })

  it('令牌失效：回到未登录态（不弹错，避免游客被报错骚扰）', async () => {
    storage.set('empToken', 'tk-expired')
    mocks.request.mockResolvedValueOnce({ code: 401, msg: '登录失效' })
    const p = await page()
    p.data.me = { staffId: 1, name: '旧数据' }

    p.onShow()
    await flush()

    expect(p.data.me).toBeNull()
    expect(p.data.pendingModify).toBe(false)
    expect(wxStub.showToast).not.toHaveBeenCalled()
  })

  // ---- 待联系线索角标：三态（读到 N / 读到 0 / 没读到）----
  // 旧实现把「没读到」和「读到 0」都留在 leadNew=0，WXML 的 wx:if 不渲染，
  // 有线索的员工以为没人找过自己。这里把三态分别钉住。

  // 按路径分发，不靠 mockResolvedValueOnce 的顺序：loadMe 里还夹着
  // loadLeadNotifyTemplate 的请求，按次数排位会被它插队。
  function stubLeadReply(reply: () => any) {
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/employee/me') return { ...meData, showLeadEntry: true }
      if (path === '/api/employee/leads') return reply()
      return {}
    })
  }

  async function meWithLeadCount(leadResp: any) {
    storage.set('empToken', 'tk-1')
    stubLeadReply(() => leadResp)
    const p = await page()
    p.onShow()
    await flush()
    return p
  }

  it('线索计数读到 3 条：角标显示真实数字，不标失败', async () => {
    const p = await meWithLeadCount({ code: 0, summary: { new: 3 } })

    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/employee/leads', { page: 1, size: 1 })
    expect(p.data.leadNew).toBe(3)
    expect(p.data.leadCountFailed).toBe(false)
  })

  it('线索计数读到 0 条：是真实 0，不误标为读取失败', async () => {
    const p = await meWithLeadCount({ code: 0, summary: { new: 0 } })

    expect(p.data.leadNew).toBe(0)
    expect(p.data.leadCountFailed).toBe(false)
  })

  it('线索计数请求抛错：显式标失败，不弹窗（这一行可点进线索页）', async () => {
    storage.set('empToken', 'tk-1')
    stubLeadReply(() => { throw new Error('network down') })
    const p = await page()
    p.onShow()
    await flush()

    expect(p.data.leadCountFailed).toBe(true)
    expect(p.data.leadNew).toBe(0)
    expect(wxStub.showToast).not.toHaveBeenCalled()
  })

  it('线索计数返回 code!=0 或后端缺 summary：同样算没读到，不能当 0', async () => {
    storage.set('empToken', 'tk-1')
    stubLeadReply(() => ({ code: 1, msg: 'server error' }))
    let p = await page()
    p.onShow()
    await flush()
    expect(p.data.leadCountFailed).toBe(true)

    // 老后端没下发 summary：契约不成立，也不能当成 0 条
    stubLeadReply(() => ({ code: 0 }))
    p = await page()
    p.onShow()
    await flush()
    expect(p.data.leadCountFailed).toBe(true)
  })

  it('线索计数失败后再次 onShow 成功：失败标记清掉，恢复真实数字', async () => {
    const p = await meWithLeadCount({ code: 0, summary: { new: 2 } })
    // 先制造一次失败（同一实例重拉，等价于下拉刷新）
    stubLeadReply(() => { throw new Error('down') })
    p.onShow()
    await flush()
    expect(p.data.leadCountFailed).toBe(true)

    // 再恢复
    stubLeadReply(() => ({ code: 0, summary: { new: 5 } }))
    p.onShow()
    await flush()
    expect(p.data.leadCountFailed).toBe(false)
    expect(p.data.leadNew).toBe(5)
  })

  it('退出登录：线索角标与失败标记一起清掉，不残留给下一个登录的人', async () => {
    const p = await meWithLeadCount({ code: 0, summary: { new: 7 } })
    expect(p.data.leadNew).toBe(7)

    p.logout()

    expect(p.data.leadNew).toBe(0)
    expect(p.data.leadCountFailed).toBe(false)
  })

  it('未登录态不发线索请求，也不显示读取失败', async () => {
    const p = await page()
    await p.onShow()
    await flush()

    expect(businessCalls()).toHaveLength(0)
    expect(p.data.leadCountFailed).toBe(false)
  })

  it('WXML 三态：有数显示数字、失败显示读取失败、0 条留白（源码级）', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/me/me.wxml'),
      'utf-8',
    )
    expect(wxml).toMatch(/class="cell-value" wx:if="\{\{leadNew > 0\}\}"/)
    expect(wxml).toMatch(/class="cell-value danger" wx:elif="\{\{leadCountFailed\}\}">读取失败</)
    expect(wxml).not.toMatch(/wx:if="\{\{leadNew\}\}"/)
  })

  it('loadLeadCount 不许空 catch，三条出口都要给结果（源码级）', () => {
    const ts = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/me/me.ts'),
      'utf-8',
    )
    const fn = /(async loadLeadCount\(\) \{[\s\S]*?\n  \})/.exec(ts)
    expect(fn).not.toBeNull()
    const body = fn![1]
    expect(body).not.toMatch(/catch\s*\{\s*\}/, '不许空 catch 吞掉读取失败')
    expect(body).toContain('leadCountFailed: false')
    // 成功之外还要有两条失败出口：code!=0 / 缺 summary，以及异常
    expect(body.match(/leadCountFailed: true/g)?.length).toBeGreaterThanOrEqual(2)
  })

  it('生成海报：带上本人编号', async () => {
    const p = await page()
    p.data.me = { staffId: 42 }

    p.goPoster()

    expect(wxStub.navigateTo).toHaveBeenCalledWith({ url: '/pages/poster/poster?staffId=42' })
  })

  // 未登录时点「生成海报」不能跳到 staffId=undefined 的海报页
  it('未登录时不跳海报页', async () => {
    const p = await page()

    p.goPoster()

    expect(wxStub.navigateTo).not.toHaveBeenCalled()
  })

  // 已登录：必须 reLaunch 到自己的名片，不能 navigateBack 复用旧实例。
  // 旧实例 staffId 还是进来时那张「后台默认名片」，onShow 又不重取数据，
  // 于是用户点了「我的名片」却仿佛没反应——线上反馈就是这个。
  it('已登录点「我的名片」：reLaunch 到自己的编号，不带 fromEntryCache', async () => {
    app.globalData.myStaffId = 42
    const p = await page()

    p.goMyCard()

    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index?staffId=42' })
    expect(wxStub.navigateBack).not.toHaveBeenCalled()
  })

  it('未登录点「我的名片」：仍是 navigateBack 回来源名片', async () => {
    app.globalData.myStaffId = 0
    const p = await page()

    p.goMyCard()

    expect(wxStub.navigateBack).toHaveBeenCalledWith(expect.objectContaining({ delta: 1 }))
    expect(wxStub.reLaunch).not.toHaveBeenCalled()
  })

  it('返回名片页：栈内没有名片页时兜底 reLaunch 到首页', async () => {
    const p = await page()
    wxStub.navigateBack.mockImplementationOnce((opt: any) => opt.fail && opt.fail())

    p.goMyCard()

    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' })
  })

  // 团队入口只在登录后的「我的」里，名片页（访客分享链路）不放——企业要传播的是
  // 销售自己的名片，不该让访客顺手看见全公司还有谁。
  // 0114 起这页是员工内部页（无令牌直接送客），不再需要 skipEntryCache 之类的防改道标记。
  it('点「团队成员」：navigateTo 员工内部页（无租户信息时不带 companyId）', async () => {
    const p = await page()

    p.goTeam()

    expect(wxStub.navigateTo).toHaveBeenCalledWith({ url: '/pages/team/team' })
    expect(wxStub.reLaunch).not.toHaveBeenCalled()
  })

  // 平台版「我的」页可能落在缺省租户，必须显式带员工归属的 companyId：
  // 否则后端按匿名口径降级，team 页会把员工送回门户页（点进去像没反应）。
  it('点「团队成员」：带上员工归属的 companyId', async () => {
    const p = await page()
    p.setData({ me: { ...meData.data, companyId: 7 } })

    p.goTeam()

    expect(wxStub.navigateTo).toHaveBeenCalledWith({ url: '/pages/team/team?companyId=7' })
  })

  // 四项菜单授权按员工下发，默认两组相反：海报/统计开（本职功能），
  // 团队/管理员登录关（额外能力）。后端 /api/employee/me 根级回四个布尔。
  it('后端回四项授权：默认海报/统计显示、团队/管理员登录不显示', async () => {
    storage.set('empToken', 'emp-token')
    mocks.request.mockResolvedValueOnce({
      ...meData,
      showPosterEntry: true, showTeamEntry: false, showStatEntry: true, showAdminEntry: false,
    })
    const p = await page()

    await p.onShow()
    await flush()

    expect(p.data.showPosterEntry).toBe(true)
    expect(p.data.showTeamEntry).toBe(false)
    expect(p.data.showStatEntry).toBe(true)
    expect(p.data.showAdminEntry).toBe(false)
  })

  it('管理员开启团队/管理员登录、关掉海报：端上状态跟着走', async () => {
    storage.set('empToken', 'emp-token')
    mocks.request.mockResolvedValueOnce({
      ...meData,
      showPosterEntry: false, showTeamEntry: true, showStatEntry: true, showAdminEntry: true,
    })
    const p = await page()
    await p.onShow()
    await flush()

    expect(p.data.showPosterEntry).toBe(false)
    expect(p.data.showTeamEntry).toBe(true)
    expect(p.data.showStatEntry).toBe(true)
    expect(p.data.showAdminEntry).toBe(true)
  })

  it('老后端缺字段：海报/统计回退 true，团队/管理员回退 false；字符串 "false" 不算 true', async () => {
    storage.set('empToken', 'emp-token')

    // 全部缺字段（老后端 / 老库没跑迁移）：按产品默认兜底
    mocks.request.mockResolvedValueOnce({ ...meData })
    let p = await page()
    await p.onShow()
    await flush()
    expect([p.data.showPosterEntry, p.data.showTeamEntry, p.data.showStatEntry, p.data.showAdminEntry])
      .toEqual([true, false, true, false])

    // 字符串 "false"：!! 会把它当 true 放进来，必须用 === true 挡住
    mocks.request.mockResolvedValueOnce({
      ...meData,
      showPosterEntry: 'false', showTeamEntry: 'false', showStatEntry: 'false', showAdminEntry: 'false',
    })
    p = await page()
    await p.onShow()
    await flush()
    expect([p.data.showPosterEntry, p.data.showTeamEntry, p.data.showStatEntry, p.data.showAdminEntry])
      .toEqual([false, false, false, false])
  })

  // 「每日换一张」提醒（第二百零九轮）：/api/employee/me 根级 posterRemind，
  // 当天尚未保存海报时为 true，「生成海报」单元格旁显示「今日新」。
  it('每日换一张提醒：后端回 true 才亮，false / 缺字段 / 字符串 true 都不亮', async () => {
    storage.set('empToken', 'emp-token')
    mocks.request.mockResolvedValueOnce({ ...meData, posterRemind: true })
    let p = await page()
    await p.onShow()
    await flush()
    expect(p.data.posterRemind).toBe(true)

    mocks.request.mockResolvedValueOnce({ ...meData, posterRemind: false })
    p = await page()
    await p.onShow()
    await flush()
    expect(p.data.posterRemind).toBe(false)

    mocks.request.mockResolvedValueOnce({ ...meData })
    p = await page()
    await p.onShow()
    await flush()
    expect(p.data.posterRemind).toBe(false)

    mocks.request.mockResolvedValueOnce({ ...meData, posterRemind: 'true' })
    p = await page()
    await p.onShow()
    await flush()
    expect(p.data.posterRemind).toBe(false)
  })

  it('退出登录 / 令牌失效：四项授权状态一起清掉，不残留给下一个人', async () => {
    storage.set('empToken', 'emp-token')
    mocks.request.mockResolvedValueOnce({
      ...meData,
      posterRemind: true,
      showPosterEntry: false, showTeamEntry: true, showStatEntry: false, showAdminEntry: true,
    })
    const p = await page()
    await p.onShow()
    await flush()
    expect(p.data.showTeamEntry).toBe(true)
    expect(p.data.posterRemind).toBe(true)

    p.onLogoutTap()
    expect([p.data.showPosterEntry, p.data.showTeamEntry, p.data.showStatEntry, p.data.showAdminEntry])
      .toEqual([true, false, true, false])
    expect(p.data.posterRemind).toBe(false)
  })

  it('「团队成员」只出现在已登录分组里，未登录看不到（不渲染给自己登录访客）', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/me/me.wxml'),
      'utf-8',
    )
    const guestBlock = wxml.slice(wxml.indexOf('class="section guest"'), wxml.indexOf('<!-- 已登录 -->'))
    expect(guestBlock).not.toContain('goTeam')
    const loggedIn = wxml.slice(wxml.indexOf('<!-- 已登录 -->'))
    // 除了「在已登录块内」，还必须受 showTeamEntry 控制——默认不显示的开关
    // 少了这个 wx:if，后台没勾选的员工也会看到入口。
    expect(loggedIn).toMatch(/class="cell" bindtap="goTeam"[^>]*wx:if="\{\{showTeamEntry\}\}"/)
  })

  // 四项入口的 WXML 接线：海报/统计/团队按对应开关控制，管理员登录在登录块外
  // 但已登录员工受 showAdminEntry 控制（未登录访客保留入口，否则非员工管理员被锁在门外）。
  it('五项入口都按授权开关控制显示（源码级）', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/me/me.wxml'),
      'utf-8',
    )
    expect(wxml).toMatch(/bindtap="goPoster"[^>]*wx:if="\{\{showPosterEntry\}\}"/)
    // 第二百零九轮 / 第二百一十一轮：星光 icon 受 posterRemind 控制，不是常驻角标
    expect(wxml).toMatch(/class="poster-remind-icon" wx:if="\{\{posterRemind\}\}" aria-label="今日有新海报"/)
    expect(wxml).toMatch(/bindtap="goTeam"[^>]*wx:if="\{\{showTeamEntry\}\}"/)
    // 数据统计：wx:if 挂在各自的 cell 上，不能整组隐藏——整组隐藏会把线索一起藏掉。
    expect(wxml).toMatch(/bindtap="goStat"[^>]*wx:if="\{\{showStatEntry\}\}"/)
    expect(wxml).not.toMatch(/class="section cells" wx:if="\{\{showStatEntry\}\}"/)
    // 0077：访客线索由 showLeadEntry 单独控制，默认不显示；不能再是常驻入口。
    expect(wxml).toMatch(/bindtap="goLeads"[^>]*wx:if="\{\{showLeadEntry\}\}"/)
    // 管理员登录：!me（未登录访客）或 showAdminEntry（已授权员工）
    expect(wxml).toMatch(/wx:if="\{\{!me \|\| showAdminEntry\}\}"/)
    // 编辑资料弹窗不该再出现功能开关（授权独立）
    expect(wxml).not.toContain('showTeamEntry:')
  })

  // 0077：线索入口默认不显示；后端缺字段兜底 false；只有显式 true 才拉计数。
  it('访客线索入口默认关，且未授权时不发线索计数请求', async () => {
    storage.set('empToken', 'emp-token')
    mocks.request.mockResolvedValueOnce({ ...meData }) // 老后端：不带 showLeadEntry
    const p = await page()
    await p.onShow()
    await flush()
    expect(p.data.showLeadEntry).toBe(false)
    const leadCalls = mocks.request.mock.calls.filter((args: any[]) => String(args[1]).includes('/leads'))
    expect(leadCalls, '未授权时不该拉线索计数').toHaveLength(0)

    // 显式开启：状态为 true，且会拉一次计数
    mocks.request.mockClear()
    storage.set('empToken', 'emp-token')
    mocks.request.mockResolvedValueOnce({ ...meData, showLeadEntry: true })
    mocks.request.mockResolvedValueOnce({ code: 0, summary: { new: 2 } })
    const p2 = await page()
    await p2.onShow()
    await flush()
    expect(p2.data.showLeadEntry).toBe(true)
    const leadCalls2 = mocks.request.mock.calls.filter((args: any[]) => String(args[1]).includes('/leads'))
    expect(leadCalls2.length).toBeGreaterThanOrEqual(1), '授权后应拉取线索计数'
  })

  it('名片页不得再出现团队/名片墙入口（访客链路不放导流）', () => {
    const base = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/index')
    expect(readFileSync(resolve(base, 'index.wxml'), 'utf-8')).not.toMatch(/nav-team|goTeam/)
    expect(readFileSync(resolve(base, 'index.ts'), 'utf-8')).not.toMatch(/goTeam/)
  })

  // 新线索提醒开关已搬到访客线索页（随 showLeadEntry 菜单开关联动）。
  // 「我的」页只允许保留线索角标 leadNew，不得再残留开关 handler / 单元格 /
  // busy 状态，否则两处入口并存：菜单关了仍能从「我的」页开提醒。
  it('新线索提醒开关不在「我的」页：ts/wxml 无开关残留，只留角标（源码级）', () => {
    const base = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/me')
    const ts = readFileSync(resolve(base, 'me.ts'), 'utf-8')
    const wxml = readFileSync(resolve(base, 'me.wxml'), 'utf-8')
    for (const token of ['onToggleLeadNotify', 'leadNotifyBusy', 'leadNotifyReady', 'requestLeadNotifySubscribe']) {
      expect(ts, `"我的"页仍残留 ${token}`).not.toContain(token)
    }
    expect(wxml).not.toContain('onToggleLeadNotify')
    expect(wxml).not.toContain('新线索提醒')
    // 角标还在：线索入口本身仍显示待联系数字，别把角标一起删了
    expect(wxml).toContain('leadNew')
  })

  // 目标页由 adminEntry 在导航前定好；本页绝不自己 navigateTo 审核页，
  // 否则审核页会先渲染「待处理」列表再异步 redirectTo 登录页（真机闪一下）。
  it('点「管理员入口」交给 adminEntry 决策，本页不直接打开审核页', async () => {
    const p = await page()
    await p.goAdminApply()
    expect(mocks.goAdminArea).toHaveBeenCalledTimes(1)
    expect(wxStub.navigateTo).not.toHaveBeenCalled()
  })

  // ---- 企业管理员入口的文案状态 ----
  //
  // 未登录时这一行其实是登录入口，写成「待审申请」会让普通用户误读（2026-11-15 真机反馈）。
  // 状态必须只认 adminToken：员工登录态 / 访客态都不能把它顶成 true，否则又回到老问题。

  it('员工已登录但没有 adminToken：入口仍是「管理员登录」态', async () => {
    storage.set('empToken', 'tk-1')
    mocks.request.mockResolvedValueOnce(meData)
    const p = await page()

    p.onShow()
    await flush()

    // 先证明员工态确实登上了，避免「因为谁都没登录所以是 false」的假绿
    expect(p.data.me.name).toBe('张伟')
    expect(p.data.adminLoggedIn).toBe(false)
  })

  it('已有 adminToken：onShow 把入口刷成「待审申请」态', async () => {
    storage.set('adminToken', 'at-1')
    const p = await page()

    p.onShow()
    await flush()

    expect(p.data.adminLoggedIn).toBe(true)
  })

  // 测承诺本身：状态要跟着管理员令牌变化，而不是只在 onLoad 算一次。
  // 管理员在别的页退出 / 401 清令牌后返回本页，若没重读就会「已退出仍显示待审申请」。
  it('管理员令牌被清掉后再次 onShow：入口文案回退到登录态', async () => {
    storage.set('adminToken', 'at-1')
    const p = await page()
    p.onShow()
    expect(p.data.adminLoggedIn).toBe(true)

    storage.delete('adminToken') // 模拟 endAdminSession / 401 清令牌
    p.onShow()
    await flush()

    expect(p.data.adminLoggedIn).toBe(false)
  })

  // ---- 改密 ----

  it('打开改密弹层时清空上次输入', async () => {
    const p = await page()
    p.data.pwd = { oldPwd: 'old', newPwd: 'new', confirmPwd: 'new' }

    p.openPwd()

    expect(p.data.pwdVisible).toBe(true)
    expect(p.data.pwd).toEqual({ oldPwd: '', newPwd: '', confirmPwd: '' })
  })

  it('原密码/新密码为空：提示且不发请求', async () => {
    const p = await page()
    p.data.pwd = { oldPwd: '', newPwd: 'newpass', confirmPwd: 'newpass' }

    await p.submitPwd()

    expect(lastToast()).toBe('请填写原密码与新密码')
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('新密码短于 6 位：提示且不发请求', async () => {
    const p = await page()
    p.data.pwd = { oldPwd: 'old', newPwd: '12345', confirmPwd: '12345' }

    await p.submitPwd()

    expect(lastToast()).toBe('新密码至少 6 位')
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('两次新密码不一致：提示且不发请求', async () => {
    const p = await page()
    p.data.pwd = { oldPwd: 'old', newPwd: 'newpass1', confirmPwd: 'newpass2' }

    await p.submitPwd()

    expect(lastToast()).toBe('两次输入的新密码不一致')
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('改密失败：提示后端 msg，保持登录态', async () => {
    storage.set('empToken', 'tk-1')
    const p = await page()
    p.openPwd()
    p.data.pwd = { oldPwd: 'old', newPwd: 'newpass', confirmPwd: 'newpass' }
    mocks.request.mockResolvedValueOnce({ code: 1, msg: '原密码不正确' })

    await p.submitPwd()

    expect(lastToast()).toBe('原密码不正确')
    expect(p.data.pwdSaving).toBe(false)
    // 失败不能顺手把人踢下线：令牌仍在，弹层也还开着供重试
    expect(storage.get('empToken')).toBe('tk-1')
    expect(p.data.pwdVisible).toBe(true)
  })

  // 改密后后端 token_version 自增，旧令牌立即失效：必须清本地态，
  // 否则页面仍显示已登录，用户点任何入口都 401
  it('改密成功：提示、关弹层、延时踢回未登录态', async () => {
    vi.useFakeTimers()
    storage.set('empToken', 'tk-1')
    storage.set('empRefreshToken', 'rt-1')
    app.globalData.myStaffId = 42
    const p = await page()
    p.data.pwd = { oldPwd: 'old', newPwd: 'newpass', confirmPwd: 'newpass' }
    mocks.request.mockResolvedValueOnce({ code: 0 })

    const task = p.submitPwd()
    await vi.advanceTimersByTimeAsync(0)
    await task

    expect(lastToast()).toBe('已修改，请重新登录')
    expect(p.data.pwdVisible).toBe(false)
    expect(p.data.pwdSaving).toBe(false)

    await vi.advanceTimersByTimeAsync(800)

    expect(storage.has('empToken')).toBe(false)
    expect(storage.has('empRefreshToken')).toBe(false)
    expect(app.globalData.myStaffId).toBe(0)
    expect(p.data.me).toBeNull()
  })

  it('主动退出：清两个令牌与 globalData，并提示', async () => {
    storage.set('empToken', 'tk-1')
    storage.set('empRefreshToken', 'rt-1')
    app.globalData.myStaffId = 42
    const p = await page()
    p.data.me = { staffId: 42 }

    p.logout()

    expect(storage.has('empToken')).toBe(false)
    expect(storage.has('empRefreshToken')).toBe(false)
    expect(app.globalData.myStaffId).toBe(0)
    expect(p.data.me).toBeNull()
    expect(lastToast()).toBe('已退出登录')
  })

  // bindtap 会把事件对象当首个实参传给 handler：若按钮直接绑 logout，
  // silent 会被事件对象（truthy）顶成「静默」，成功提示永远不弹。
  // onLogoutTap 必须显式走 logout(false)，这里用带事件对象的调用守住这条。
  it('点「退出登录」按钮（带事件对象）仍弹提示，不被误判为静默', async () => {
    storage.set('empToken', 'tk-1')
    const p = await page()
    p.data.me = { staffId: 42 }

    // 模拟真实 tap：事件对象作为首个实参传入
    ;(p as any).onLogoutTap({ type: 'tap', detail: {} })

    expect(storage.has('empToken')).toBe(false)
    expect(lastToast()).toBe('已退出登录')
  })

  // 改密后的静默登出不该再弹「已退出登录」，那时已经提示过「请重新登录」了
  it('静默登出不弹提示', async () => {
    const p = await page()

    p.logout(true)

    expect(wxStub.showToast).not.toHaveBeenCalled()
  })
})

// 注销账号（PIPL 删除权）：不可逆特权动作，必须两次强确认 + 成功后清本地态。
// 走两次 showModal（第一次讲后果、第二次红字「确认注销」），任一取消都不能真删。
describe('employee/me 注销账号', () => {
  let wxStub: any
  let storage: Map<string, any>
  let app: any

  beforeEach(() => {
    vi.resetModules()
    installPageCapture()
    const installed = installWx({
      // 默认两次 modal 都点「确认」
      showModal: vi.fn((o: any) => o && o.success && o.success({ confirm: true })),
    })
    wxStub = installed.wx
    storage = installed.storage
    app = installApp({ myStaffId: 42 })
    mocks.request.mockClear()
  })

  async function cancelPage() {
    await import('../pages/employee/me/me')
    return makeInstance(capturedPage())
  }

  it('两次确认后调用注销接口并清本地态', async () => {
    storage.set('empToken', 'tk-1')
    storage.set('empRefreshToken', 'rt-1')
    app.globalData.myStaffId = 42
    mocks.request.mockResolvedValueOnce({ code: 0 })
    const p = await cancelPage()

    p.cancelAccount()
    await flush()

    // 本人身份注销：无 id 参数，靠令牌鉴权（结构上杜绝删别人）
    expect(mocks.request).toHaveBeenCalledWith('POST', '/api/employee/me/cancel')
    expect(storage.has('empToken')).toBe(false)
    expect(storage.has('empRefreshToken')).toBe(false)
    expect(app.globalData.myStaffId).toBe(0)

    // 成功后 800ms 才 reLaunch（先把 toast 亮出来）。这个定时器必须在本文件内
    // 走完：本套件以「单 fork 顺序跑全部文件」执行，遗留的定时器会在后一个
    // 文件里触发，那时 wx 桩已换成没有 reLaunch 的最小桩 → 抛未捕获异常，
    // 表现为「某个毫不相干的文件莫名红了」（2026-10-27 实测抓到）。
    await new Promise((r) => setTimeout(r, 900))
    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' })
  })

  it('第一次取消确认：不调注销接口、不动本地态', async () => {
    storage.set('empToken', 'tk-1')
    mocks.request.mockResolvedValue({ code: 0 })
    const p = await cancelPage()
    // 第一个 modal 点「取消」
    wxStub.showModal.mockImplementationOnce((o: any) => o && o.success && o.success({ confirm: false }))

    p.cancelAccount()
    await flush()

    expect(mocks.request).not.toHaveBeenCalledWith('POST', '/api/employee/me/cancel')
    expect(storage.get('empToken')).toBe('tk-1')
  })

  it('接口失败：提示且保留本地登录态', async () => {
    storage.set('empToken', 'tk-1')
    mocks.request.mockResolvedValueOnce({ code: 1, msg: '注销失败：服务端异常' })
    const p = await cancelPage()

    p.cancelAccount()
    await flush()

    expect(mocks.request).toHaveBeenCalledWith('POST', '/api/employee/me/cancel')
    expect(storage.get('empToken')).toBe('tk-1')
    const calls = wxStub.showToast.mock.calls
    expect(calls[calls.length - 1][0].title).toContain('注销失败')
  })

  // 2026-12-10 版本诊断：长按底部版本戳，弹窗同时给出前端包 hash 与后端下发值，
  // 用来区分「体验版是旧代码包」和「后台配置没生效」——此前这类问题只能靠猜。
  describe('版本诊断入口', () => {
    it('长按版本戳弹结构化诊断窗，分组含前端 hash / 环境 / 后端 / 缓存版本 / 下发配色', async () => {
      mocks.request.mockImplementation(async (method: string, path: string) => {
        if (path === '/api/home-layout') {
          return { code: 0, featDotColor: 'lightGray', featDotStyle: 'bar', achievementTitle: '工程案例' }
        }
        return {}
      })
      const p = await page()
      await p.onDiagnoseLongPress()
      await flush()

      // 自定义弹窗：不再用 showModal（它会把文本挤成一坨），改为结构化分组
      expect(wxStub.showModal).not.toHaveBeenCalled()
      expect(p.data.diagVisible).toBe(true)
      const labels = p.data.diagGroups.map((g: any) => g.label)
      expect(labels).toContain('前端包')
      expect(labels).toContain('运行环境')
      expect(labels).toContain('后台下发')
      const text = p.data.diagText
      for (const kw of ['Hash', '环境', '后端', '缓存版本', 'lightGray', '工程案例']) {
        expect(text, `诊断窗漏了「${kw}」`).toContain(kw)
      }
      // 复制文本得是可读的分组格式（含分组标题 + 键值行）
      expect(text).toContain('[前端包]')
      expect(text).toMatch(/Hash: /)
    })

    it('一键复制：把诊断文本写入剪贴板并反馈「已复制」', async () => {
      mocks.request.mockImplementation(async () => ({ code: 0, featDotColor: 'theme' }))
      const p = await page()
      await p.onDiagnoseLongPress()
      await flush()
      wxStub.setClipboardData.mockClear()

      p.copyDiagnose()
      await flush()

      expect(wxStub.setClipboardData).toHaveBeenCalledTimes(1)
      const arg = wxStub.setClipboardData.mock.calls[0][0]
      expect(arg.data).toBe(p.data.diagText)
      expect(p.data.diagCopied).toBe(true)
    })

    it('关闭弹窗：遮罩点击与关闭按钮都收起', async () => {
      mocks.request.mockImplementation(async () => ({ code: 0 }))
      const p = await page()
      await p.onDiagnoseLongPress()
      await flush()
      expect(p.data.diagVisible).toBe(true)

      p.closeDiagnose()
      expect(p.data.diagVisible).toBe(false)
    })

    it('后端读取失败也要弹窗并标明失败，不能静默——否则排查时以为按了没反应', async () => {
      mocks.request.mockImplementation(async () => { throw new Error('network down') })
      const p = await page()
      await p.onDiagnoseLongPress()
      await flush()

      expect(p.data.diagVisible).toBe(true)
      expect(p.data.diagText).toContain('请求失败')
      const down = p.data.diagGroups.find((g: any) => g.label === '后台下发')
      expect(down.rows[0].v).toBe('请求失败')
    })

    it('源码守门：wxml 绑长按、buildInfo 有盖章锚点、盖章脚本存在', () => {
      const base = resolve(dirname(fileURLToPath(import.meta.url)), '..')
      const wxml = readFileSync(resolve(base, 'pages/employee/me/me.wxml'), 'utf-8')
      expect(wxml).toMatch(/class="build-stamp" bindlongpress="onDiagnoseLongPress"/)
      expect(wxml).toContain('{{buildStamp}}')
      const ts = readFileSync(resolve(base, 'pages/employee/me/me.ts'), 'utf-8')
      expect(ts).toContain('import { BUILD_HASH, BUILD_TIME }')
      expect(ts).toContain('onDiagnoseLongPress()')
      expect(ts).toContain('apiBaseUrl()')
      expect(ts).toContain('publicCacheVersion')
      // 自定义弹窗排版 + 复制：分组渲染、复制按钮、遮罩关闭缺一不可
      expect(wxml).toContain('class="diag-dialog"')
      expect(wxml).toContain('wx:for="{{diagGroups}}"')
      expect(wxml).toContain('bindtap="copyDiagnose"')
      expect(wxml).toContain('bindtap="closeDiagnose"')
      expect(ts).toContain('wx.setClipboardData')
      const appWxss = readFileSync(resolve(base, 'app.wxss'), 'utf-8')
      expect(appWxss).toContain('.diag-dialog')
      expect(appWxss).toContain('.diag-row')
      const info = readFileSync(resolve(base, 'utils/buildInfo.ts'), 'utf-8')
      expect(info).toMatch(/export const BUILD_HASH = '/)
      expect(info).toMatch(/export const BUILD_TIME = '/)
      const stamp = resolve(base, '..', 'scripts/stamp_mp_version.sh')
      expect(() => readFileSync(stamp, 'utf-8')).not.toThrow()
    })
  })
})
