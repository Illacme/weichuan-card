// 小程序端「企业管理 → 线索转化」（第二百零一轮）。
//
// 守门重点：
//   ① 未登录先闪数据；401 也要退回登录页；
//   ② 切区间 / 下拉并发拉同一聚合接口，旧响应盖回来就是「切到近 30 天却显示近 7 天漏斗」；
//   ③ 手机端裁剪规则：来源只列有数据的行、员工默认前 8 位可展开、分母 0 显示「—」；
//   ④ 页面只展示聚合计数，不读取也不渲染访客姓名与手机号。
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

const mocks = vi.hoisted(() => ({
  adminRequest: vi.fn(async (_m: string, _p: string, _d?: any, _s?: any): Promise<any> => ({})),
  hasAdminToken: vi.fn(() => true),
  endAdminSession: vi.fn(),
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  hasAdminToken: mocks.hasAdminToken,
}))
vi.mock('../utils/adminEntry', () => ({
  HOME_PAGE: '/pages/admin/home/home',
  LOGIN_PAGE: '/pages/admin/login/login',
  endAdminSession: mocks.endAdminSession,
}))

const SIGNAL = expect.objectContaining({ aborted: expect.any(Boolean) })
const HERE = dirname(fileURLToPath(import.meta.url))
// 与 utils/leadFunnel.dayOffset 同一口径（本地日历）；这里不静态 import 它，
// 因为它经 track → request 顶层调 getApp()，而 getApp 由 beforeEach 的 installApp 装。
function pad2(n: number) {
  return n < 10 ? '0' + n : '' + n
}
function dayOffset(days: number) {
  const d = new Date()
  d.setDate(d.getDate() - days)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}
const TODAY = dayOffset(0)
const WEEK_FROM = dayOffset(6)
const FUNNEL_STAFF_PREVIEW = 8
let wxStub: any

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  wxStub = installWx().wx
  installApp({ myStaffId: 0 })
  mocks.adminRequest.mockReset()
  mocks.hasAdminToken.mockReset()
  mocks.hasAdminToken.mockReturnValue(true)
  mocks.endAdminSession.mockClear()
})

function funnelData(from: string = WEEK_FROM, to: string = TODAY, over: any = {}) {
  return {
    from,
    to,
    summary: {
      visitors: 100, convertedVisitors: 25, leads: 40, contacted: 30, won: 6, lost: 4,
      conversionRate: 0.25, followRate: 0.75, wonRate: 0.15, avgFirstFollowHours: 3.4,
    },
    funnel: [
      { key: 'visit', label: '访问名片', count: 100 },
      { key: 'lead', label: '留下线索', count: 40 },
      { key: 'contacted', label: '已跟进', count: 30 },
      { key: 'won', label: '已成交', count: 6 },
    ],
    bySource: [
      {
        source: 'scan', visitors: 50, leads: 20, convertedVisitors: 10, conversionRate: 0.2,
        contacted: 15, won: 3, lost: 2, followRate: 0.75, wonRate: 0.15,
      },
      // 全 0 来源（如 company）：手机端不列
      {
        source: 'company', visitors: 0, leads: 0, convertedVisitors: 0, conversionRate: 0,
        contacted: 0, won: 0, lost: 0, followRate: 0, wonRate: 0,
      },
    ],
    byStaff: [
      { staffId: 10, staffName: '张三', leads: 30, contacted: 22, won: 5, lost: 3, followRate: 0.7333, wonRate: 0.1667 },
      { staffId: 11, staffName: '', leads: 10, contacted: 8, won: 1, lost: 1, followRate: 0.8, wonRate: 0.1 },
    ],
    trend: [
      { date: from, leads: 22, contacted: 18, won: 5, lost: 2 },
      { date: to, leads: 18, contacted: 12, won: 1, lost: 2 },
    ],
    ...over,
  }
}

function manyStaff() {
  const rows = [
    { staffId: 10, staffName: '张三', leads: 30, contacted: 22, won: 5, lost: 3, followRate: 0.7333, wonRate: 0.1667 },
  ]
  for (let i = 1; i < 10; i++) {
    rows.push({
      staffId: 10 + i, staffName: '员工' + i, leads: 10 - i, contacted: 5, won: 1, lost: 1,
      followRate: 0.5, wonRate: 0.1,
    })
  }
  return rows
}

async function mount() {
  await import('../pages/admin/lead-funnel/lead-funnel')
  return makeInstance(capturedPage())
}

async function load(resp: any = { code: 0, data: funnelData() }) {
  mocks.adminRequest.mockResolvedValue(resp)
  const p = await mount()
  p.onShow()
  await flush()
  return p
}

describe('线索转化页：登录守卫与默认区间', () => {
  it('未登录当帧跳登录页，零请求', async () => {
    mocks.hasAdminToken.mockReturnValue(false)
    const p = await load()
    expect(p.data.ready).toBe(false)
    expect(mocks.adminRequest).not.toHaveBeenCalled()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })

  it('默认近 7 天：请求带 from/to 与取消信号，渲染结论卡 / 漏斗 / 来源 / 员工 / 趋势', async () => {
    const p = await load()
    expect(p.data.ready).toBe(true)
    expect(p.data.loading).toBe(false)
    expect(p.data.range).toBe('week')
    expect(p.data.rangeLabel).toBe('近 7 天')
    expect(mocks.adminRequest).toHaveBeenCalledTimes(1)
    expect(mocks.adminRequest.mock.calls[0].slice(0, 3)).toEqual([
      'GET', '/api/admin/leads/funnel', { from: WEEK_FROM, to: TODAY },
    ])
    expect(mocks.adminRequest.mock.calls[0][3]).toEqual(SIGNAL)

    // 六项结论 + 平均首跟 / 放弃说明
    expect(p.data.summary).toMatchObject({
      visitors: 100, leads: 40, conversionRateText: '25.0%', contacted: 30, won: 6,
      wonRateText: '15.0%', avgFollowText: '3.4 小时', lost: 4,
    })
    // 四步漏斗：宽度按最大值归一，比率分母都是线索数
    expect(p.data.funnelRows.map((r: any) => [r.key, r.count, r.pct, r.rateText])).toEqual([
      ['visit', 100, 100, '基数'],
      ['lead', 40, 40, '留资率 25.0%'],
      ['contacted', 30, 30, '跟进率 75.0%'],
      ['won', 6, 6, '成交率 15.0%'],
    ])
    // 来源只列有数据的行：全 0 的 company 不出现；标签翻中文
    expect(p.data.sourceRows.map((s: any) => s.source)).toEqual(['scan'])
    expect(p.data.sourceRows[0]).toMatchObject({
      label: '扫码', visitors: 50, leads: 20, contacted: 15, won: 3,
      conversionRateText: '20.0%', wonRateText: '15.0%',
    })
    // 员工：有姓名带括号 id，缺名兜底「未命名（id）」
    expect(p.data.staffList.map((s: any) => s.name)).toEqual(['张三（10）', '未命名（11）'])
    expect(p.data.staffTotal).toBe(2)
    expect(p.data.staffHasMore).toBe(false)
    // 趋势：真线索 → 不显示空态；标签取 MM-DD；最小柱高 4%
    expect(p.data.trendEmpty).toBe(false)
    expect(p.data.trendBars).toHaveLength(2)
    expect(p.data.trendBars[0].label).toBe(WEEK_FROM.slice(5))
    expect(p.data.trendBars[0].leadsPct).toBe('100%')
    expect(p.data.trendBars[1].leadsPct).toBe('82%')
    expect(p.data.trendBars[0].wonPct).toBe('23%')
    expect(p.data.trendBars[1].wonPct).toBe('5%')
  })

  it('空数据：计数全 0、平均首跟显示 —、趋势空态、各列表为空（不炸）', async () => {
    const p = await load({ code: 0, data: {} })
    expect(p.data.summary).toMatchObject({
      visitors: 0, leads: 0, contacted: 0, won: 0, lost: 0,
      conversionRateText: '0.0%', wonRateText: '0.0%', avgFollowText: '—',
    })
    expect(p.data.funnelRows).toEqual([])
    expect(p.data.sourceRows).toEqual([])
    expect(p.data.staffList).toEqual([])
    expect(p.data.trendBars).toEqual([])
    expect(p.data.trendEmpty).toBe(true)
    expect(p.data.error).toBe('')
  })

  it('整天趋势全 0（有日期但无线索）也走空态，不画一排空柱', async () => {
    const data = funnelData(WEEK_FROM, TODAY, {
      trend: [{ date: WEEK_FROM, leads: 0, contacted: 0, won: 0, lost: 0 }, { date: TODAY, leads: 0, contacted: 0, won: 0, lost: 0 }],
    })
    const p = await load({ code: 0, data })
    expect(p.data.trendEmpty).toBe(true)
  })

  it('个人（非企业）无员工字段时 byStaff 缺省也不炸', async () => {
    const p = await load({ code: 0, data: funnelData(WEEK_FROM, TODAY, { byStaff: undefined, bySource: undefined }) })
    expect(p.data.staffList).toEqual([])
    expect(p.data.sourceRows).toEqual([])
    expect(p.data.staffTotal).toBe(0)
  })
})

describe('线索转化页：区间切换、点柱与员工展开', () => {
  it('切区间按新范围重查；点同区间不重查；区间说明同步', async () => {
    const p = await load()
    expect(mocks.adminRequest).toHaveBeenCalledTimes(1)

    p.onRangeChange({ currentTarget: { dataset: { key: 'week' } } })
    await flush()
    expect(mocks.adminRequest).toHaveBeenCalledTimes(1)

    p.onRangeChange({ currentTarget: { dataset: { key: 'today' } } })
    await flush()
    expect(p.data.range).toBe('today')
    expect(p.data.rangeLabel).toBe('今天')
    expect(mocks.adminRequest).toHaveBeenCalledTimes(2)
    expect(mocks.adminRequest.mock.calls[1][2]).toEqual({ from: TODAY, to: TODAY })

    p.onRangeChange({ currentTarget: { dataset: { key: 'month' } } })
    await flush()
    expect(p.data.rangeLabel).toBe('近 30 天')
    expect(mocks.adminRequest.mock.calls[2][2]).toEqual({ from: dayOffset(29), to: TODAY })
  })

  it('点柱子显示当天说明，再点取消；切区间清掉选中', async () => {
    const p = await load()
    p.onTrendPick({ currentTarget: { dataset: { date: TODAY } } })
    expect(p.data.trendPicked).toBe(TODAY)
    expect(p.data.trendPickedText).toBe(`${TODAY.slice(5)} · 线索 18 · 已跟进 12 · 成交 1`)

    p.onTrendPick({ currentTarget: { dataset: { date: TODAY } } })
    expect(p.data.trendPicked).toBe('')
    expect(p.data.trendPickedText).toBe('')

    p.onTrendPick({ currentTarget: { dataset: { date: TODAY } } })
    p.onRangeChange({ currentTarget: { dataset: { key: 'month' } } })
    expect(p.data.trendPicked).toBe('')
    expect(p.data.trendPickedText).toBe('')
    await flush()
  })

  it('员工超过 8 人：默认前 8、可展开全部再收起；切区间自动收起', async () => {
    const p = await load({ code: 0, data: funnelData(WEEK_FROM, TODAY, { byStaff: manyStaff() }) })
    expect(p.data.staffTotal).toBe(10)
    expect(p.data.staffHasMore).toBe(true)
    expect(p.data.staffList).toHaveLength(FUNNEL_STAFF_PREVIEW)
    expect(p.data.staffExpanded).toBe(false)

    p.onStaffExpand()
    expect(p.data.staffExpanded).toBe(true)
    expect(p.data.staffList).toHaveLength(10)

    p.onStaffExpand()
    expect(p.data.staffExpanded).toBe(false)
    expect(p.data.staffList).toHaveLength(8)

    p.onStaffExpand()
    p.onRangeChange({ currentTarget: { dataset: { key: 'month' } } })
    expect(p.data.staffExpanded).toBe(false)
    await flush()
    // 切区间重查后仍按默认截断，但展开态被重置
    expect(p.data.staffList).toHaveLength(8)
    expect(p.data.staffHasMore).toBe(true)
  })

  it('旧响应晚回来被守门丢掉，不覆盖新区间结果', async () => {
    let resolveOld: any
    const oldPromise = new Promise((r) => (resolveOld = r))
    mocks.adminRequest.mockImplementationOnce(() => oldPromise)
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: funnelData(TODAY, TODAY) })
    const p = await mount()
    p.onShow()
    await flush()

    p.onRangeChange({ currentTarget: { dataset: { key: 'today' } } })
    await flush()
    expect(p.data.range).toBe('today')
    expect(p.data.summary.leads).toBe(40)

    resolveOld({ code: 0, data: funnelData(WEEK_FROM, TODAY, { summary: { leads: 999 } }) })
    await flush()
    expect(p.data.summary.leads).toBe(40)
    expect(p.data.loading).toBe(false)
  })
})

describe('线索转化页：失败分支', () => {
  it('401 退管理员登录页', async () => {
    mocks.adminRequest.mockResolvedValue({ code: 401, msg: '登录已失效' })
    const p = await mount()
    p.onShow()
    await flush()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
    expect(p.data.error).toBe('')
  })

  it('业务失败显示后端文案，缺失时兜底「转化看板加载失败」', async () => {
    mocks.adminRequest.mockResolvedValue({ code: 1, msg: '日期范围无效' })
    let p = await mount()
    p.onShow()
    await flush()
    expect(p.data.error).toBe('日期范围无效')
    expect(p.data.loading).toBe(false)

    vi.resetModules()
    installPageCapture()
    mocks.adminRequest.mockResolvedValue({ code: 1 })
    p = await mount()
    p.onShow()
    await flush()
    expect(p.data.error).toBe('转化看板加载失败')
  })

  it('网络异常显示可重试文案，下拉刷新恢复并收起下拉指示器', async () => {
    mocks.adminRequest.mockRejectedValueOnce(new Error('net'))
    const p = await mount()
    p.onShow()
    await flush()
    expect(p.data.error).toBe('网络异常，请下拉刷新重试')
    expect(p.data.loading).toBe(false)

    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: funnelData() })
    p.onPullDownRefresh()
    await flush()
    expect(p.data.error).toBe('')
    expect(p.data.summary.leads).toBe(40)
    expect(wxStub.stopPullDownRefresh).toHaveBeenCalled()
  })
})

describe('线索转化页：页面守门与入口（源码级）', () => {
  it('WXML：区间胶囊 / 漏斗 / 趋势 / 来源 / 员工 / 隐私说明齐全，无姓名手机号字段', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/lead-funnel/lead-funnel.wxml'), 'utf-8')
    for (const needle of [
      'wx:if="{{ready}}"',
      'bindtap="onRangeChange"',
      'bindtap="onTrendPick"',
      'bindtap="onStaffExpand"',
      'bindtap="onSourceTap"',
      'bindtap="onStaffTap"',
      'bindtap="onPickedLeads"',
      'bindtap="onPullDownRefresh"',
      'alf-funnel-fill',
      'item.pct',
      'trendPickedText',
      'trendEmpty',
      'staffHasMore',
      '查看全部',
      '只展示聚合计数',
    ]) {
      expect(wxml, needle).toContain(needle)
    }
    // 接口只回计数，页面也不该出现任何访客个人字段（员工姓名 item.name 是聚合维度，不算）
    expect(wxml).not.toMatch(/\.(phone|mobile|wechat|wechatId|visitorBid)\b/)
    expect(wxml).not.toContain('phone')
    expect(wxml).not.toContain('<canvas')
    const json = JSON.parse(readFileSync(resolve(HERE, '../pages/admin/lead-funnel/lead-funnel.json'), 'utf-8'))
    expect(json.navigationBarTitleText).toBe('线索转化')
    expect(json.enablePullDownRefresh).toBe(true)
  })

  it('WXSS：漏斗与双柱有独立颜色与选中态', () => {
    const css = readFileSync(resolve(HERE, '../pages/admin/lead-funnel/lead-funnel.wxss'), 'utf-8')
    for (const needle of ['.alf-funnel-fill', '.alf-fill-won', '.alf-bar-col.picked', '.alf-bar-leads', '.alf-bar-won']) {
      expect(css, needle).toContain(needle)
    }
  })

  it('工作台首页有线索转化入口，app.json 已注册页面', () => {
    const home = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    expect(home).toContain('/pages/admin/lead-funnel/lead-funnel')
    expect(home).toContain('线索转化')
    const app = JSON.parse(readFileSync(resolve(HERE, '../app.json'), 'utf-8'))
    expect(app.pages).toContain('pages/admin/lead-funnel/lead-funnel')
  })
})

describe('线索转化页：下钻到管理员线索页', () => {
  it('点来源行 / 员工行带当前区间与对应筛选跳线索页', async () => {
    const p = await load()
    wxStub.navigateTo.mockClear()
    p.onSourceTap({ currentTarget: { dataset: { source: 'scan' } } })
    expect(wxStub.navigateTo).toHaveBeenLastCalledWith({
      url: `/pages/admin/leads/leads?from=${WEEK_FROM}&to=${TODAY}&source=scan`,
    })
    p.onStaffTap({ currentTarget: { dataset: { id: 10 } } })
    expect(wxStub.navigateTo).toHaveBeenLastCalledWith({
      url: `/pages/admin/leads/leads?from=${WEEK_FROM}&to=${TODAY}&staffId=10`,
    })
  })

  it('点柱选中的当天可跳「当天线索」；未选中时点不跳', async () => {
    const p = await load()
    wxStub.navigateTo.mockClear()
    p.onPickedLeads()
    expect(wxStub.navigateTo).not.toHaveBeenCalled()

    p.onTrendPick({ currentTarget: { dataset: { date: TODAY } } })
    p.onPickedLeads()
    expect(wxStub.navigateTo).toHaveBeenLastCalledWith({
      url: `/pages/admin/leads/leads?from=${TODAY}&to=${TODAY}`,
    })

    // 再点取消选中后不跳
    wxStub.navigateTo.mockClear()
    p.onTrendPick({ currentTarget: { dataset: { date: TODAY } } })
    p.onPickedLeads()
    expect(wxStub.navigateTo).not.toHaveBeenCalled()
  })

  it('区间切到今天后下钻带当天起止；空来源/0 员工点击不跳', async () => {
    const p = await load()
    p.onRangeChange({ currentTarget: { dataset: { key: 'today' } } })
    await flush()
    wxStub.navigateTo.mockClear()
    p.onSourceTap({ currentTarget: { dataset: { source: '' } } })
    p.onStaffTap({ currentTarget: { dataset: { id: 0 } } })
    expect(wxStub.navigateTo).not.toHaveBeenCalled()

    p.onSourceTap({ currentTarget: { dataset: { source: 'poster' } } })
    expect(wxStub.navigateTo).toHaveBeenLastCalledWith({
      url: `/pages/admin/leads/leads?from=${TODAY}&to=${TODAY}&source=poster`,
    })
  })
})

describe('线索转化纯逻辑（utils/leadFunnel）', () => {
  async function logic() {
    return import('../utils/leadFunnel')
  }

  it('区间映射：未知 key 回落近 7 天；今天起止同一天', async () => {
    const { funnelRangeOf } = await logic()
    const today = funnelRangeOf('today')
    expect(today).toEqual({ from: TODAY, to: TODAY, label: '今天' })
    expect(funnelRangeOf('week')).toEqual({ from: WEEK_FROM, to: TODAY, label: '近 7 天' })
    expect(funnelRangeOf('month').from).toBe(dayOffset(29))
    expect(funnelRangeOf('nope')).toEqual(funnelRangeOf('week'))
  })

  it('pctText / rateText：非有限数兜底 0.0%，分母 0 显示 —', async () => {
    const { pctText, rateText } = await logic()
    expect(pctText(0.25)).toBe('25.0%')
    expect(pctText(1)).toBe('100.0%')
    expect(pctText(undefined)).toBe('0.0%')
    expect(pctText('abc')).toBe('0.0%')
    expect(rateText(0.5, 0)).toBe('—')
    expect(rateText(0.5, 2)).toBe('50.0%')
    expect(rateText(undefined, 2)).toBe('0.0%')
  })

  it('summaryOf：平均首跟空值显示 —，0 小时是有效值；负数按 0', async () => {
    const { summaryOf } = await logic()
    expect(summaryOf({}).avgFollowText).toBe('—')
    expect(summaryOf({ avgFirstFollowHours: null }).avgFollowText).toBe('—')
    expect(summaryOf({ avgFirstFollowHours: '' }).avgFollowText).toBe('—')
    expect(summaryOf({ avgFirstFollowHours: 0 }).avgFollowText).toBe('0.0 小时')
    expect(summaryOf({ avgFirstFollowHours: 3.44 }).avgFollowText).toBe('3.4 小时')
    const s = summaryOf({ visitors: -5, leads: '8', conversionRate: 0.5, wonRate: null })
    expect(s).toMatchObject({
      visitors: 0, leads: 8, conversionRate: 0.5, conversionRateText: '50.0%', wonRateText: '0.0%',
    })
  })

  it('funnelRowsOf：按最大值归一、非零最小 2%、全 0 不画宽条', async () => {
    const { funnelRowsOf } = await logic()
    const rows = funnelRowsOf(
      [
        { key: 'visit', label: '访问名片', count: 0 },
        { key: 'lead', label: '留下线索', count: 5 },
        { key: 'contacted', label: '已跟进', count: 1 },
        { key: 'won', label: '已成交', count: 0 },
      ],
      { conversionRate: 0, followRate: 0.2, wonRate: 0 },
    )
    expect(rows.map((r: any) => r.pct)).toEqual([0, 100, 20, 0])
    expect(rows[2].rateText).toBe('跟进率 20.0%')
    // 只有 1 与 100 的差：最小 2%
    const tiny = funnelRowsOf(
      [{ key: 'visit', count: 100 }, { key: 'lead', count: 1 }],
      { conversionRate: 0.01, followRate: 0, wonRate: 0 },
    )
    expect(tiny[1].pct).toBe(2)
    expect(tiny[1].rateText).toBe('留资率 1.0%')
  })

  it('trendBarsOf：空数组返回空；长区间按步长抽标签且首末必显示；最小柱高 4%', async () => {
    const { trendBarsOf } = await logic()
    expect(trendBarsOf([])).toEqual([])
    expect(trendBarsOf(undefined)).toEqual([])
    // 14 天 → step = ceil(14/8) = 2，标签落在 0,2,4,6,8,10,12 与末位 13
    const days = Array.from({ length: 14 }, (_, i) => ({
      date: `2026-12-${String(i + 1).padStart(2, '0')}`,
      leads: i === 13 ? 50 : 0,
      contacted: 0,
      won: i === 13 ? 1 : 0,
      lost: 0,
    }))
    const bars = trendBarsOf(days)
    expect(bars).toHaveLength(14)
    expect(bars.filter((b: any) => b.showLabel).map((b: any) => b.date)).toEqual([
      '2026-12-01', '2026-12-03', '2026-12-05', '2026-12-07',
      '2026-12-09', '2026-12-11', '2026-12-13', '2026-12-14',
    ])
    expect(bars[0].label).toBe('12-01')
    expect(bars[1].label).toBe('')
    expect(bars[13].leadsPct).toBe('100%')
    expect(bars[13].wonPct).toBe('4%') // 1/50=2%，抬到最小 4%
    expect(bars[0].leadsPct).toBe('0%')
    expect(bars[0].wonPct).toBe('0%')
  })

  it('trendPickedTextOf：未选中 / 日期不在趋势里都返回空串', async () => {
    const { trendPickedTextOf } = await logic()
    const trend = [{ date: '2026-12-30', leads: 3, contacted: 2, won: 1, lost: 0 }]
    expect(trendPickedTextOf(trend, '')).toBe('')
    expect(trendPickedTextOf(trend, '2026-12-31')).toBe('')
    expect(trendPickedTextOf(trend, '2026-12-30')).toBe('12-30 · 线索 3 · 已跟进 2 · 成交 1')
  })

  it('sourceRowsOf：过滤全 0 行、来源翻中文、空来源兜底「未知」、分母 0 比率显示 —', async () => {
    const { sourceRowsOf } = await logic()
    const rows = sourceRowsOf([
      { source: 'scan', visitors: 10, leads: 2, conversionRate: 0.2, contacted: 1, won: 1, wonRate: 0.5 },
      { source: 'company', visitors: 0, leads: 0, contacted: 0, won: 0 },
      { source: 'legacy-vip', visitors: 3, leads: 0, contacted: 0, won: 0 },
      { source: '', visitors: 2, leads: 0, contacted: 0, won: 0 },
    ])
    expect(rows.map((r: any) => r.label)).toEqual(['扫码', 'legacy-vip', '未知'])
    expect(rows[0]).toMatchObject({ conversionRateText: '20.0%', wonRateText: '50.0%' })
    // 有访客无线索：留资率按访客为分母正常算 0.0%，成交率分母是线索 0 → —
    expect(rows[1].conversionRateText).toBe('0.0%')
    expect(rows[1].wonRateText).toBe('—')
  })

  it('staffRowsOf：有姓名带括号 id，缺名兜底「未命名（id）」，比率分母是线索数', async () => {
    const { staffRowsOf } = await logic()
    const rows = staffRowsOf([
      { staffId: 10, staffName: '张三', leads: 4, contacted: 3, won: 1, lost: 1, followRate: 0.75, wonRate: 0.25 },
      { staffId: 11, staffName: '', leads: 0, contacted: 0, won: 0, lost: 0, followRate: 0, wonRate: 0 },
    ])
    expect(rows.map((r: any) => r.name)).toEqual(['张三（10）', '未命名（11）'])
    expect(rows[0]).toMatchObject({
      leads: 4, contacted: 3, won: 1, lost: 1, followRateText: '75.0%', wonRateText: '25.0%',
    })
    expect(rows[1].followRateText).toBe('—')
    expect(rows[1].wonRateText).toBe('—')
  })
})
