// 小程序端「企业管理 → 名片统计」第一百八十轮扩展：
// 按天趋势（逐天补零 + 五指标切换 + 点柱子看当天转化）与按员工（排序 + 前 8 截断 + 八项拆分）。
//
// 守门重点：
//   ① 后端 trend 只回有事件的日期，前端必须按所选区间逐天补零，否则柱状图在空日塌陷；
//   ② 指标口径与 PC 同源：内容浏览 = 案例 + 服务 + 视频，裂变 = 转发 + 海报保存，两者不相加；
//   ③ 切指标 / 点柱子 / 切排序只重算不重查；切区间才重查，且保留当前指标与排序；
//   ④ 员工同值按 staffId 升序稳定排序，缺名兜底「未命名」，零事件员工也列出。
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
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  hasAdminToken: mocks.hasAdminToken,
}))
vi.mock('../utils/adminEntry', () => ({ LOGIN_PAGE: '/pages/admin/login/login' }))

const HERE = dirname(fileURLToPath(import.meta.url))
let wxStub: any

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  wxStub = installWx().wx
  installApp({ myStaffId: 0 })
  mocks.adminRequest.mockReset()
  mocks.hasAdminToken.mockReset()
  mocks.hasAdminToken.mockReturnValue(true)
})

async function loadPage(data: any) {
  mocks.adminRequest.mockResolvedValue({ code: 0, data })
  await import('../pages/admin/stat/stat')
  const mod: any = await import('../pages/admin/stat/stat')
  const p = makeInstance(capturedPage())
  p.onShow()
  await flush()
  return { p, mod }
}

// 近 7 天数据：只有最早一天与今天有事件，其余五天后端不回 → 前端补零。
function weekStats(weekFrom: string, today: string) {
  return {
    summary: { visit: 8, call: 2, save: 1, projectView: 3, serviceView: 2, videoPlay: 1, share: 1, posterSave: 1 },
    insight: { uniqueVisitors: 5, returnVisitors: 1, funnel: { visitSessions: 6, contentSessions: 4, actionSessions: 2 } },
    trend: [
      { date: weekFrom, visit: 5, call: 1, save: 1, projectView: 3, serviceView: 1, videoPlay: 1, share: 1, posterSave: 0 },
      { date: today, visit: 3, call: 1, save: 0, projectView: 0, serviceView: 1, videoPlay: 0, share: 0, posterSave: 1 },
    ],
    byStaff: [
      { staffId: 12, name: '张三', title: '销售', visit: 5, call: 2, save: 1, projectView: 3, serviceView: 1, videoPlay: 1, share: 1, posterSave: 1 },
      { staffId: 13, name: '李四', title: '', visit: 3, call: 0, save: 0, projectView: 0, serviceView: 1, videoPlay: 0, share: 0, posterSave: 0 },
    ],
    topProjects: [{ targetId: 3, name: '案例 A', count: 3 }],
    topServices: [],
  }
}

describe('管理员统计页：按天趋势', () => {
  it('近 7 天逐天补零：缺日补 0、峰值标记、首中尾标签、非零最小高度', async () => {
    const { p, mod } = await loadPage({})
    const week = mod.rangeOf('week')
    const today = mod.rangeOf('today').from
    mocks.adminRequest.mockResolvedValue({ code: 0, data: weekStats(week.from, today) })
    p.onRangeChange({ currentTarget: { dataset: { key: 'week' } } })
    await flush()

    const bars = p.data.trendBars
    expect(bars).toHaveLength(7)
    expect(bars[0].date).toBe(week.from)
    expect(bars[6].date).toBe(today)
    // 日期升序且不重复
    for (let i = 1; i < bars.length; i++) expect(bars[i].date > bars[i - 1].date).toBe(true)
    expect(bars.map((b: any) => b.value)).toEqual([5, 0, 0, 0, 0, 0, 3])
    expect(bars[0].peak).toBe(true)
    expect(bars[6].peak).toBe(false)
    expect(bars[0].heightPct).toBe('100%')
    // 3/5 = 60%
    expect(bars[6].heightPct).toBe('60%')
    expect(bars[1].heightPct).toBe('0%')
    // 首 / 中 / 尾三处标签，其余不显示
    expect(bars.map((b: any) => b.showLabel)).toEqual([true, false, false, true, false, false, true])
    expect(bars[0].label).toBe(week.from.slice(5))
    expect(p.data.trendEmpty).toBe(false)
  })

  it('内容浏览与裂变按合计口径；切指标只重算不重查', async () => {
    const { p, mod } = await loadPage({})
    const week = mod.rangeOf('week')
    const today = mod.rangeOf('today').from
    mocks.adminRequest.mockResolvedValue({ code: 0, data: weekStats(week.from, today) })
    p.onRangeChange({ currentTarget: { dataset: { key: 'week' } } })
    await flush()
    const callsBefore = mocks.adminRequest.mock.calls.length

    p.onMetricChange({ currentTarget: { dataset: { key: 'content' } } })
    expect(p.data.metricLabel).toBe('内容浏览')
    // 最早一天 3+1+1=5；今天 0+1+0=1
    expect(p.data.trendBars.map((b: any) => b.value)).toEqual([5, 0, 0, 0, 0, 0, 1])

    p.onMetricChange({ currentTarget: { dataset: { key: 'fission' } } })
    expect(p.data.metricLabel).toBe('裂变')
    // 最早一天 share 1 + posterSave 0 = 1；今天 0+1=1
    expect(p.data.trendBars.map((b: any) => b.value)).toEqual([1, 0, 0, 0, 0, 0, 1])

    p.onMetricChange({ currentTarget: { dataset: { key: 'call' } } })
    expect(p.data.trendBars.map((b: any) => b.value)).toEqual([1, 0, 0, 0, 0, 0, 1])

    // 切指标不重新请求
    expect(mocks.adminRequest.mock.calls.length).toBe(callsBefore)
  })

  it('点柱子显示当天转化三项，再点取消；切区间清掉选中', async () => {
    const { p, mod } = await loadPage({})
    const week = mod.rangeOf('week')
    const today = mod.rangeOf('today').from
    mocks.adminRequest.mockResolvedValue({ code: 0, data: weekStats(week.from, today) })
    p.onRangeChange({ currentTarget: { dataset: { key: 'week' } } })
    await flush()

    p.onTrendPick({ currentTarget: { dataset: { date: week.from } } })
    expect(p.data.trendPicked).toBe(week.from)
    expect(p.data.trendPickedText).toBe(`${week.from.slice(5)} · 访问 5 · 电话 1 · 存联系人 1`)
    // 点击命中峰值柱高亮由 WXML 的 picked 类表达
    expect(p.data.trendBars[0].value).toBe(5)

    p.onTrendPick({ currentTarget: { dataset: { date: week.from } } })
    expect(p.data.trendPicked).toBe('')
    expect(p.data.trendPickedText).toBe('')

    p.onTrendPick({ currentTarget: { dataset: { date: today } } })
    expect(p.data.trendPickedText).toContain('访问 3')
    p.onRangeChange({ currentTarget: { dataset: { key: 'month' } } })
    expect(p.data.trendPicked).toBe('')
    expect(p.data.trendPickedText).toBe('')
  })

  it('所选时段全 0 显示空态；缺 trend 字段（旧后端）不炸', async () => {
    const { p } = await loadPage({ summary: { visit: 8 }, insight: {}, topProjects: [], topServices: [] })
    expect(p.data.trendBars).toHaveLength(1)
    expect(p.data.trendBars[0].value).toBe(0)
    expect(p.data.trendEmpty).toBe(true)
    expect(p.data.staffAll).toEqual([])
    expect(p.data.staffList).toEqual([])
    expect(p.data.staffTotal).toBe(0)
    expect(p.data.staffHasMore).toBe(false)
  })

  it('401 跳管理员登录，业务失败显示错误文案', async () => {
    mocks.adminRequest.mockResolvedValueOnce({ code: 401, msg: '登录已失效' })
    await import('../pages/admin/stat/stat')
    let p = makeInstance(capturedPage())
    p.onShow()
    await flush()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })

    vi.resetModules()
    installPageCapture()
    mocks.adminRequest.mockResolvedValue({ code: 1, msg: '查询失败' })
    await import('../pages/admin/stat/stat')
    p = makeInstance(capturedPage())
    p.onShow()
    await flush()
    expect(p.data.error).toBe('查询失败')
  })
})

describe('管理员统计页：按员工', () => {
  function manyStaff() {
    const rows = [
      { staffId: 12, name: '张三', title: '销售', visit: 5, call: 2, save: 1, projectView: 3, serviceView: 1, videoPlay: 1, share: 1, posterSave: 1 },
      { staffId: 13, name: '李四', title: '', visit: 3, call: 0, save: 0, projectView: 0, serviceView: 1, videoPlay: 0, share: 0, posterSave: 0 },
      // 与 13 同访问量：稳定排序按 staffId 升序，13 在前
      { staffId: 14, name: '王五', title: '', visit: 3, call: 1, save: 0, projectView: 0, serviceView: 0, videoPlay: 0, share: 3, posterSave: 0 },
      { staffId: 15, name: '', title: '', visit: 0, call: 0, save: 0 },
    ]
    for (let i = 16; i <= 22; i++) {
      rows.push({ staffId: i, name: '员工' + i, title: '', visit: 1, call: 0, save: 0, projectView: 0, serviceView: 0, videoPlay: 0, share: 0, posterSave: 0 })
    }
    return rows
  }

  it('默认按访问降序稳定排序，前 8 位截断并可展开全部；缺名兜底未命名', async () => {
    const { p } = await loadPage({ summary: { visit: 8 }, byStaff: manyStaff() })
    expect(p.data.staffTotal).toBe(11)
    expect(p.data.staffHasMore).toBe(true)
    expect(p.data.staffList).toHaveLength(8)
    expect(p.data.staffList[0].staffId).toBe(12)
    expect(p.data.staffList[0].sortValue).toBe(5)
    // 同访问量 13 在 14 前（staffId 升序）
    expect(p.data.staffList.map((s: any) => s.staffId).slice(0, 4)).toEqual([12, 13, 14, 16])
    // 缺名兜底 + 零事件员工仍在列表（排在后面，展开后才看得到）
    const all = p.data.staffAll
    const zero = all.filter((s: any) => s.staffId === 15)[0]
    expect(zero.name).toBe('未命名')
    expect(zero.visit).toBe(0)

    p.onStaffExpand()
    expect(p.data.staffExpanded).toBe(true)
    expect(p.data.staffList).toHaveLength(11)
    const zeroListed = p.data.staffList.filter((s: any) => s.staffId === 15)[0]
    expect(zeroListed.sortValue).toBe(0)
    p.onStaffExpand()
    expect(p.data.staffExpanded).toBe(false)
    expect(p.data.staffList).toHaveLength(8)
  })

  it('点员工行展开/收起八项拆分（同一时间只展开一人）', async () => {
    const { p } = await loadPage({ summary: { visit: 8 }, byStaff: manyStaff() })
    expect(p.data.expandedStaffId).toBe(0)
    p.onStaffToggle({ currentTarget: { dataset: { id: 12 } } })
    expect(p.data.expandedStaffId).toBe(12)
    p.onStaffToggle({ currentTarget: { dataset: { id: 13 } } })
    expect(p.data.expandedStaffId).toBe(13)
    p.onStaffToggle({ currentTarget: { dataset: { id: 13 } } })
    expect(p.data.expandedStaffId).toBe(0)
    const first = p.data.staffList[0]
    expect(first).toMatchObject({
      visit: 5, call: 2, save: 1, projectView: 3, serviceView: 1, videoPlay: 1, share: 1, posterSave: 1,
    })
  })

  it('切排序指标按合计口径重排且不重查；切区间保留当前排序与趋势指标', async () => {
    const { p } = await loadPage({ summary: { visit: 8 }, byStaff: manyStaff() })
    const callsBefore = mocks.adminRequest.mock.calls.length

    p.onStaffSortChange({ currentTarget: { dataset: { key: 'content' } } })
    expect(p.data.staffSortLabel).toBe('内容浏览')
    // 张三 content = 3+1+1 = 5，其余人 0 或 1
    expect(p.data.staffList[0].staffId).toBe(12)
    expect(p.data.staffList[0].sortValue).toBe(5)

    p.onStaffSortChange({ currentTarget: { dataset: { key: 'fission' } } })
    expect(p.data.staffSortLabel).toBe('裂变')
    // 王五 share 3 + posterSave 0 = 3 排第一（张三 share 1 + posterSave 1 = 2 第二）
    expect(p.data.staffList[0].staffId).toBe(14)
    expect(p.data.staffList[0].sortValue).toBe(3)
    expect(mocks.adminRequest.mock.calls.length).toBe(callsBefore)

    // 切区间重查后仍按裂变排序，且趋势指标保持当前选择
    p.onMetricChange({ currentTarget: { dataset: { key: 'call' } } })
    mocks.adminRequest.mockResolvedValue({ code: 0, data: { summary: { visit: 8 }, byStaff: manyStaff() } })
    p.onRangeChange({ currentTarget: { dataset: { key: 'week' } } })
    await flush()
    expect(p.data.staffSort).toBe('fission')
    expect(p.data.staffList[0].staffId).toBe(14)
    expect(p.data.metric).toBe('call')
    expect(p.data.trendBars[0].value).toBe(0)
  })
})

describe('管理员统计页：页面守门', () => {
  it('WXML：趋势柱状图与按员工绑定齐全，不依赖 canvas', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/stat/stat.wxml'), 'utf-8')
    for (const needle of [
      'bindtap="onMetricChange"',
      'bindtap="onTrendPick"',
      'bindtap="onStaffSortChange"',
      'bindtap="onStaffToggle"',
      'bindtap="onStaffExpand"',
      'ast-bar-fill',
      'item.heightPct',
      'trendPickedText',
      'staffSortLabel',
      'expandedStaffId === item.staffId',
      'staffHasMore',
      '查看全部',
      '案例浏览',
      '服务浏览',
      '视频播放',
      '转发',
      '海报保存',
    ]) {
      expect(wxml, needle).toContain(needle)
    }
    // 纯 view 柱状图，不引入 canvas
    expect(wxml).not.toContain('<canvas')
    const json = JSON.parse(readFileSync(resolve(HERE, '../pages/admin/stat/stat.json'), 'utf-8'))
    expect(json.navigationBarTitleText).toBe('名片统计')
  })

  it('WXSS：柱高按百分比撑满轨道，选中与峰值有独立高亮', () => {
    const css = readFileSync(resolve(HERE, '../pages/admin/stat/stat.wxss'), 'utf-8')
    expect(css).toContain('.ast-bars')
    expect(css).toContain('.ast-bar-col.picked .ast-bar-fill')
    expect(css).toContain('.ast-bar-col.peak .ast-bar-fill')
    expect(css).toContain('.ast-staff-detail')
  })
})
