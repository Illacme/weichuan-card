import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import LeadFunnel from './LeadFunnel.vue'

// 页面只依赖线索看板接口 + stats 的来源中文名 + useBreakpoint，全部桩掉；
// 卡片 / 按钮 / 日期选择器按项目惯例用轻量 stub，不挂完整 Element Plus。

const SUMMARY = {
  visitors: 100,
  convertedVisitors: 25,
  leads: 40,
  contacted: 30,
  won: 6,
  lost: 4,
  conversionRate: 0.25,
  followRate: 0.75,
  wonRate: 0.15,
  avgFirstFollowHours: 3.4,
}

const makeStaff = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    staffId: 100 + i,
    staffName: i === 0 ? '张三' : '',
    leads: n - i,
    contacted: Math.max(0, n - i - 1),
    won: i === 0 ? 2 : 0,
    lost: 0,
    followRate: 0.5,
    wonRate: 0.2,
  }))

const FUNNEL_DATA = {
  from: '',
  to: '',
  summary: SUMMARY,
  funnel: [
    { key: 'visit', label: '访问名片', count: 100 },
    { key: 'lead', label: '留下线索', count: 40 },
    { key: 'contacted', label: '已跟进', count: 30 },
    { key: 'won', label: '已成交', count: 6 },
  ],
  bySource: [
    { source: 'scan', visitors: 60, leads: 20, convertedVisitors: 15, conversionRate: 0.25, contacted: 16, won: 4, lost: 1, followRate: 0.8, wonRate: 0.2 },
    { source: 'poster', visitors: 20, leads: 10, convertedVisitors: 8, conversionRate: 0.4, contacted: 9, won: 2, lost: 0, followRate: 0.9, wonRate: 0.2 },
    { source: 'company', visitors: 0, leads: 0, convertedVisitors: 0, conversionRate: 0, contacted: 0, won: 0, lost: 0, followRate: 0, wonRate: 0 },
  ],
  byStaff: makeStaff(9),
  trend: [
    { date: '2026-12-29', leads: 10, contacted: 6, won: 1, lost: 0 },
    { date: '2026-12-30', leads: 20, contacted: 12, won: 3, lost: 1 },
    { date: '2026-12-31', leads: 10, contacted: 12, won: 2, lost: 3 },
  ],
}

const mocks = vi.hoisted(() => ({
  adminLeadFunnel: vi.fn(async (_params?: any, _config?: any) => ({} as any)),
  SOURCE_LABELS: {
    scan: '扫码',
    share_card: '转发',
    search: '搜索',
    poster: '海报',
    company: '企业码',
    unknown: '未知',
    other: '其他',
  },
}))
vi.mock('@/api/leads', () => ({ adminLeadFunnel: mocks.adminLeadFunnel }))
vi.mock('@/api/stats', () => ({ SOURCE_LABELS: mocks.SOURCE_LABELS }))

const routerPush = vi.hoisted(() => vi.fn())
vi.mock('vue-router', () => ({ useRouter: () => ({ push: routerPush }) }))

const isPhoneRef = vi.hoisted(() => ({ value: false }))
vi.mock('@/composables/useBreakpoint', async () => {
  const { ref: vueRef } = await import('vue')
  return { useBreakpoint: () => ({ isPhone: vueRef(isPhoneRef.value) }) }
})

const PAGE_VUE = readFileSync(resolve(process.cwd(), 'src/views/LeadFunnel.vue'), 'utf8')
const LEADS_TS = readFileSync(resolve(process.cwd(), 'src/api/leads.ts'), 'utf8')
const LEAD_GO = readFileSync(resolve(process.cwd(), '../backend/internal/handler/lead.go'), 'utf8')
const FUNNEL_GO = readFileSync(resolve(process.cwd(), '../backend/internal/handler/lead_funnel.go'), 'utf8')

const ElCard = defineComponent({ name: 'ElCard', template: `<div class="el-card"><slot /></div>` })
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['type', 'loading', 'link', 'icon'],
  emits: ['click'],
  template: `<button class="el-button" @click="$emit('click')"><slot /></button>`,
})
const ElDatePicker = defineComponent({
  name: 'ElDatePicker',
  props: ['modelValue', 'type', 'valueFormat', 'clearable', 'startPlaceholder', 'endPlaceholder'],
  emits: ['update:modelValue'],
  template: `<div class="el-date-picker" @click="$emit('update:modelValue', ['2026-01-01', '2026-01-31'])" />`,
})

function mountPage() {
  return mount(LeadFunnel, {
    global: {
      stubs: { ElCard, ElButton, ElDatePicker },
    },
  })
}

beforeEach(() => {
  isPhoneRef.value = false
  routerPush.mockReset()
  mocks.adminLeadFunnel.mockReset()
  mocks.adminLeadFunnel.mockResolvedValue(JSON.parse(JSON.stringify(FUNNEL_DATA)))
})

describe('线索转化看板 · 数据展示', () => {
  it('首屏拉取全部时间数据，渲染五张结论卡（留资率 / 成交率 / 平均首次跟进）', async () => {
    const w = mountPage()
    await flushPromises()
    expect(mocks.adminLeadFunnel).toHaveBeenCalledTimes(1)
    expect(mocks.adminLeadFunnel.mock.calls[0][0]).toEqual({ from: undefined, to: undefined })

    const values = w.findAll('.funnel-card-value').map((n) => n.text())
    expect(values).toEqual(['100', '40', '25.0%', '6', '3.4 小时'])
    const subs = w.findAll('.funnel-card-sub').map((n) => n.text())
    expect(subs[0]).toContain('其中留资访客 25')
    expect(subs[1]).toContain('已跟进 30')
    expect(subs[1]).toContain('已放弃 4')
    expect(subs[3]).toContain('成交率 15.0%')
    expect(subs[3]).toContain('跟进率 75.0%')
  })

  it('四步漏斗：计数与各步转化率，第一条 100% 宽、末步按比例收窄', async () => {
    const w = mountPage()
    await flushPromises()
    const rows = w.findAll('.funnel-row')
    expect(rows).toHaveLength(4)
    expect(rows.map((r) => r.find('.funnel-row-label').text())).toEqual([
      '访问名片', '留下线索', '已跟进', '已成交',
    ])
    expect(rows.map((r) => r.find('.funnel-row-count').text())).toEqual(['100', '40', '30', '6'])
    expect(rows.map((r) => r.find('.funnel-row-rate').text())).toEqual([
      '基数', '留资率 25.0%', '跟进率 75.0%', '成交率 15.0%',
    ])
    expect(rows[0].find('.funnel-bar').attributes('style')).toContain('width: 100%')
    expect(rows[3].find('.funnel-bar').attributes('style')).toContain('width: 6%')
  })

  it('按来源：中文来源名 + 分母为 0 的比率显示「—」，不出现 NaN', async () => {
    const w = mountPage()
    await flushPromises()
    const tables = w.findAll('.funnel-table')
    const srcRows = tables[0].findAll('tbody tr')
    expect(srcRows).toHaveLength(3)
    expect(srcRows[0].findAll('td').map((d) => d.text())).toEqual([
      '扫码', '60', '20', '25.0%', '16', '4', '20.0%',
    ])
    expect(srcRows[2].findAll('td').map((d) => d.text())).toEqual([
      '企业码', '0', '0', '—', '0', '0', '—',
    ])
    expect(w.text()).not.toContain('NaN')
  })

  it('按员工：默认只显示前 8 人、点「查看全部 9 人」展开，「收起」收回；无姓名回退「未命名」', async () => {
    const w = mountPage()
    await flushPromises()
    const staffTable = () => w.findAll('.funnel-table')[1]
    expect(staffTable().findAll('tbody tr')).toHaveLength(8)
    expect(staffTable().findAll('tbody tr')[0].findAll('td')[0].text()).toBe('张三（100）')
    expect(staffTable().findAll('tbody tr')[1].findAll('td')[0].text()).toBe('未命名（101）')

    let moreBtn = w.find('.funnel-more button')
    expect(moreBtn.text()).toContain('查看全部 9 人')
    await moreBtn.trigger('click')
    expect(staffTable().findAll('tbody tr')).toHaveLength(9)
    moreBtn = w.find('.funnel-more button')
    expect(moreBtn.text()).toContain('收起')
    await moreBtn.trigger('click')
    expect(staffTable().findAll('tbody tr')).toHaveLength(8)
  })

  it('趋势条按天渲染，首日标注日期（MM-DD），空数据给空态', async () => {
    const w = mountPage()
    await flushPromises()
    let cols = w.findAll('.funnel-trend-col')
    expect(cols).toHaveLength(3)
    expect(cols[0].find('.funnel-trend-date').text()).toBe('12-29')
    expect(cols[0].attributes('title')).toContain('线索 10')
    expect(cols[1].find('.funnel-trend-bar.leads').attributes('style')).toContain('height: 100%')
    expect(cols[0].find('.funnel-trend-bar.won').attributes('style')).toContain('height: 5%')

    mocks.adminLeadFunnel.mockResolvedValueOnce({
      ...FUNNEL_DATA,
      summary: { ...SUMMARY, visitors: 0, leads: 0, convertedVisitors: 0, contacted: 0, won: 0, lost: 0, conversionRate: 0, followRate: 0, wonRate: 0, avgFirstFollowHours: null },
      funnel: [],
      bySource: [],
      byStaff: [],
      trend: [],
    })
    const w2 = mountPage()
    await flushPromises()
    expect(w2.findAll('.funnel-trend-col')).toHaveLength(0)
    expect(w2.text()).toContain('所选时段暂无线索数据')
    expect(w2.text()).toContain('所选时段暂无员工线索')
    expect(w2.findAll('.funnel-card-value').map((n) => n.text())).toEqual(['0', '0', '0.0%', '0', '—'])
  })
})

describe('线索转化看板 · 日期范围与异常', () => {
  it('改日期范围即按 from/to 重查（无需点查询），并收起按员工展开态', async () => {
    const w = mountPage()
    await flushPromises()
    await w.find('.funnel-more button').trigger('click')
    expect(w.findAll('.funnel-table')[1].findAll('tbody tr')).toHaveLength(9)

    await w.find('.el-date-picker').trigger('click')
    await flushPromises()
    expect(mocks.adminLeadFunnel).toHaveBeenCalledTimes(2)
    expect(mocks.adminLeadFunnel.mock.calls[1][0]).toEqual({ from: '2026-01-01', to: '2026-01-31' })
    expect(w.text()).toContain('2026-01-01 至 2026-01-31')
    expect(w.findAll('.funnel-table')[1].findAll('tbody tr')).toHaveLength(8)
  })

  it('首次加载失败给重试提示，点刷新成功后正常渲染', async () => {
    mocks.adminLeadFunnel.mockRejectedValueOnce(new Error('boom'))
    const w = mountPage()
    await flushPromises()
    expect(w.find('.funnel-error').exists()).toBe(true)
    expect(w.find('.funnel-error').text()).toContain('加载失败')
    expect(w.find('.funnel-cards').exists()).toBe(false)

    await w.find('.bar-right .el-button').trigger('click')
    await flushPromises()
    expect(w.find('.funnel-error').exists()).toBe(false)
    expect(w.findAll('.funnel-card-value')[0].text()).toBe('100')
  })

  it('手机模式：根节点挂 phone-mode，窄屏收成两列卡片', async () => {
    isPhoneRef.value = true
    const w = mountPage()
    await flushPromises()
    expect(w.find('.lead-funnel').classes()).toContain('phone-mode')
    expect(PAGE_VUE).toContain('.phone-mode .funnel-cards')
    expect(PAGE_VUE).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))')
  })
})

describe('线索转化看板 · 下钻到访客线索', () => {
  it('默认无日期：点来源行 / 员工行 / 趋势柱都带对应筛选跳 /leads', async () => {
    const w = mountPage()
    await flushPromises()
    const srcRow = w.findAll('.funnel-table')[0].findAll('tbody tr')[0]
    expect(srcRow.classes()).toContain('funnel-click')
    await srcRow.trigger('click')
    expect(routerPush).toHaveBeenLastCalledWith({ path: '/leads', query: { source: 'scan' } })

    const staffRow = w.findAll('.funnel-table')[1].findAll('tbody tr')[0]
    await staffRow.trigger('click')
    expect(routerPush).toHaveBeenLastCalledWith({ path: '/leads', query: { staffId: '100' } })

    const col = w.findAll('.funnel-trend-col')[0]
    expect(col.classes()).toContain('funnel-click')
    await col.trigger('click')
    expect(routerPush).toHaveBeenLastCalledWith({
      path: '/leads',
      query: { from: '2026-12-29', to: '2026-12-29' },
    })
  })

  it('选了日期范围后下钻带上 from/to；点趋势柱按当天覆盖范围', async () => {
    const w = mountPage()
    await flushPromises()
    await w.find('.el-date-picker').trigger('click')
    await flushPromises()

    const srcRows = w.findAll('.funnel-table')[0].findAll('tbody tr')
    await srcRows[1].trigger('click')
    expect(routerPush).toHaveBeenLastCalledWith({
      path: '/leads',
      query: { from: '2026-01-01', to: '2026-01-31', source: 'poster' },
    })

    await w.findAll('.funnel-trend-col')[2].trigger('click')
    expect(routerPush).toHaveBeenLastCalledWith({
      path: '/leads',
      query: { from: '2026-12-31', to: '2026-12-31' },
    })
  })
})

describe('线索转化看板 · 契约与菜单入口守门', () => {
  it('前后端接口路径一致（/admin/leads/funnel），路由与侧栏 / 命令面板 / 悬停说明均有入口', () => {
    expect(LEADS_TS).toContain("http.get('/admin/leads/funnel'")
    expect(LEAD_GO).toContain('"/api/admin/leads/funnel"')
    expect(PAGE_VUE).toContain('adminLeadFunnel')
    expect(FUNNEL_GO).toContain('只聚合计数') // 隐私边界注释留在后端
    const router = readFileSync(resolve(process.cwd(), 'src/router/index.ts'), 'utf8')
    expect(router).toContain("path: 'lead-funnel'")
    expect(router).toContain("title: '线索转化'")
    const layout = readFileSync(resolve(process.cwd(), 'src/layout/AdminLayout.vue'), 'utf8')
    expect(layout).toContain("{ path: '/lead-funnel', title: '线索转化' }")
    expect(layout).toContain('/^\\/lead-funnel$/')
    const guides = readFileSync(resolve(process.cwd(), 'src/utils/storageGuides.ts'), 'utf8')
    expect(guides).toContain("'/lead-funnel':")
    expect(PAGE_VUE).not.toContain('row.name')
    expect(PAGE_VUE).not.toContain('row.phone')
  })
})
