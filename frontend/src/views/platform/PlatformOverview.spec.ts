import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, h, provide, inject, computed } from 'vue'

// 平台运营看板（平台超管专属，只读）。钉五件事：
//   1. 首屏按默认近 30 天请求并带竞态 signal，渲染汇总卡与按线索量降序的企业行；
//   2. 授权文案（试用 / 已过期 / 未配置）与剩余天数、比率分母为 0、存储格式化；
//   3. 排序（到期 / 存储）与状态筛选在前端完成；
//   4. 接口业务失败 / 网络异常落到错误空态；旧响应被守门丢弃；
//   5. 路由标了 platformOnly 且归平台管理组。

vi.mock('@/api/platformOverview', () => ({ getPlatformOverview: vi.fn() }))
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {} }))
const isPhoneRef = vi.hoisted(() => ({ value: false }))
vi.mock('@/composables/useBreakpoint', async () => {
  const { ref } = await import('vue')
  return { useBreakpoint: () => ({ isPhone: ref(isPhoneRef.value) }) }
})

import { ElMessage } from 'element-plus'
import { getPlatformOverview } from '@/api/platformOverview'
import { routes } from '@/router'
import PlatformOverview from './PlatformOverview.vue'

const ElCard = defineComponent({ name: 'ElCard', template: `<div><slot /></div>` })
const ElAlert = defineComponent({
  name: 'ElAlert',
  props: ['title', 'description'],
  template: `<div class="el-alert">{{ title }}{{ description }}</div>`,
})
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['loading', 'icon'],
  emits: ['click'],
  template: `<button class="refresh" @click="$emit('click')"><slot /></button>`,
})
const ElTag = defineComponent({
  name: 'ElTag',
  props: ['type', 'size', 'effect'],
  template: `<span class="el-tag"><slot /></span>`,
})
const ElSelect = defineComponent({
  name: 'ElSelect',
  props: ['modelValue', 'placeholder'],
  emits: ['update:modelValue', 'change'],
  template: `<select class="el-select" :value="modelValue" @change="$emit('update:modelValue', $event.target.value); $emit('change', $event.target.value)"><slot /></select>`,
})
const ElOption = defineComponent({
  name: 'ElOption',
  props: ['label', 'value'],
  template: `<option :value="value">{{ label }}</option>`,
})
const ElDatePicker = defineComponent({
  name: 'ElDatePicker',
  props: ['modelValue'],
  emits: ['update:modelValue', 'change'],
  template: `<div class="date-picker" />`,
})
const TableRow = defineComponent({
  name: 'TableRow',
  props: ['row'],
  setup(props, { slots }) {
    provide('tableRow', computed(() => props.row))
    return () => h('div', { class: 'row' }, slots.default ? slots.default() : [])
  },
})
const ElTable = defineComponent({
  name: 'ElTable',
  props: ['data'],
  setup(props, { slots }) {
    return () => {
      const rows = props.data || []
      if (!rows.length) return h('div', { class: 'el-table empty' }, slots.empty ? slots.empty() : [])
      return h(
        'div',
        { class: 'el-table' },
        rows.map((row: any, i: number) =>
          h(TableRow, { key: i, row }, () => (slots.default ? slots.default() : null))
        )
      )
    }
  },
})
const ElTableColumn = defineComponent({
  name: 'ElTableColumn',
  props: ['label', 'minWidth', 'width', 'align', 'prop'],
  setup(props, { slots }) {
    const rowRef = inject('tableRow', null) as any
    return () =>
      h(
        'div',
        { class: 'col', 'data-label': props.label },
        slots.default ? slots.default({ row: rowRef?.value ?? {} }) : []
      )
  },
})

const companies = [
  {
    companyId: 2, name: '乙公司', shortName: '乙', status: 'enabled', mpMode: 'independent',
    employees: 1, admins: 1, visitors: 1, leads: 1, won: 1, lost: 0,
    leadRate: 1, wonRate: 1, storageBytes: 1024, wxConfigured: true,
    licenseExists: true, licenseEdition: 'platform', licenseSeats: 0,
    licenseExpiresAt: '2026-01-02', licenseDaysLeft: -3, licenseExpired: true,
  },
  {
    companyId: 1, name: '甲公司', shortName: '甲', status: 'enabled', mpMode: 'platform',
    employees: 2, admins: 1, visitors: 2, leads: 3, won: 1, lost: 1,
    leadRate: 1.5, wonRate: 1 / 3, storageBytes: 2048, wxConfigured: false,
    licenseExists: true, licenseEdition: 'trial', licenseSeats: 5,
    licenseExpiresAt: '2027-01-10', licenseDaysLeft: 10, licenseExpired: false,
  },
  {
    companyId: 3, name: '丙公司', shortName: '丙', status: 'disabled', mpMode: 'platform',
    employees: 0, admins: 0, visitors: 0, leads: 0, won: 0, lost: 0,
    leadRate: 0, wonRate: 0, storageBytes: 0, wxConfigured: false,
    licenseExists: false, licenseEdition: '', licenseSeats: 0,
    licenseExpiresAt: '', licenseDaysLeft: null, licenseExpired: false,
  },
]

const overviewData = {
  from: '2026-12-02',
  to: '2026-12-31',
  summary: {
    companies: 3, enabled: 2, disabled: 1, activeCompanies: 2,
    visitors: 3, leads: 4, won: 2, licenseExpired: 1, licenseExpiring30: 1, storageBytes: 3072,
  },
  companies,
}

function dayOffset(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function mountPage() {
  return mount(PlatformOverview, {
    global: {
      directives: { loading: {} },
      stubs: {
        ElCard, ElAlert, ElButton, ElTag, ElSelect, ElOption, ElDatePicker, ElTable, ElTableColumn,
      },
    },
  })
}

function rowTexts(w: ReturnType<typeof mountPage>): string[] {
  return w.findAll('.row').map((r) => r.text())
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  isPhoneRef.value = false
  vi.mocked(getPlatformOverview).mockReset()
  vi.mocked(getPlatformOverview).mockResolvedValue({ code: 0, data: overviewData } as any)
  vi.mocked(ElMessage.error).mockReset()
})

describe('平台运营看板页', () => {
  it('首屏按默认近 30 天请求（带 signal），渲染汇总卡与按线索量降序的企业行', async () => {
    const w = mountPage()
    await flushPromises()

    expect(getPlatformOverview).toHaveBeenCalledTimes(1)
    const [params, cfg] = vi.mocked(getPlatformOverview).mock.calls[0]
    expect(params).toEqual({ from: dayOffset(-29), to: dayOffset(0) })
    expect((cfg as any)?.signal).toBeInstanceOf(AbortSignal)

    // 汇总卡
    const cards = w.findAll('.overview-card').map((c) => c.text())
    expect(cards.length).toBe(5)
    expect(cards[0]).toContain('企业')
    expect(cards[0]).toContain('3')
    expect(cards[0]).toContain('活跃 2')
    expect(cards[1]).toContain('区间访客')
    expect(cards[1]).toContain('3')
    expect(cards[2]).toContain('区间线索')
    expect(cards[2]).toContain('4')
    expect(cards[2]).toContain('已成交 2')
    expect(cards[3]).toContain('授权到期')
    expect(cards[3]).toContain('30 天内到期 1 家')
    expect(w.find('.overview-card-alert').exists()).toBe(true)
    expect(cards[4]).toContain('3.0 KB')

    // 行顺序：甲公司 3 条线索 → 乙公司 1 条 → 丙公司 0 条（不受接口数组原顺序影响）
    const rows = rowTexts(w)
    expect(rows.length).toBe(3)
    expect(rows[0]).toContain('甲公司')
    expect(rows[1]).toContain('乙公司')
    expect(rows[2]).toContain('丙公司')

    // 授权文案与剩余天数
    expect(rows[0]).toContain('试用中')
    expect(rows[0]).toContain('5 席 · 2027-01-10 · 剩 10 天')
    expect(rows[0]).toContain('150.0%') // leadRate 1.5 → 150.0%
    expect(rows[0]).toContain('2.0 KB')
    expect(rows[1]).toContain('已过期')
    expect(rows[1]).toContain('已过期 3 天')
    expect(rows[1]).toContain('100.0%')
    expect(rows[2]).toContain('未配置')
    expect(rows[2]).toContain('不受席位与到期限制')
    expect(rows[2]).toContain('已停用')
    // 访客为 0 时留资率显示「—」，存储 0 也显示「—」
    expect(rows[2]).toContain('—')
    expect(w.find('.phone-sub').exists()).toBe(false)
  })

  it('排序与状态筛选在前端生效：到期 / 存储 / 仅停用', async () => {
    const w = mountPage()
    await flushPromises()
    const selects = w.findAll('select.el-select')
    expect(selects.length).toBe(2)

    // 按授权到期：已过期（-3）→ 剩 10 天 → 未配置
    await selects[1].setValue('expiry')
    let rows = rowTexts(w)
    expect(rows[0]).toContain('乙公司')
    expect(rows[1]).toContain('甲公司')
    expect(rows[2]).toContain('丙公司')

    // 按存储用量降序
    await selects[1].setValue('storage')
    rows = rowTexts(w)
    expect(rows[0]).toContain('甲公司')
    expect(rows[1]).toContain('乙公司')
    expect(rows[2]).toContain('丙公司')

    // 只看已停用
    await selects[0].setValue('disabled')
    rows = rowTexts(w)
    expect(rows.length).toBe(1)
    expect(rows[0]).toContain('丙公司')
    expect(w.find('.filter-count').text()).toContain('共 1 家')

    // 排序与筛选不改接口请求（不重复拉取）
    expect(getPlatformOverview).toHaveBeenCalledTimes(1)
  })

  it('业务失败（code=1）弹出错误并落到错误空态；网络异常同样不炸页面', async () => {
    vi.mocked(getPlatformOverview).mockResolvedValueOnce({ code: 1, msg: '查询失败' } as any)
    const w = mountPage()
    await flushPromises()
    expect(ElMessage.error).toHaveBeenCalledWith('查询失败')
    expect(w.find('.overview-error').exists()).toBe(true)
    expect(w.findAll('.row').length).toBe(0)

    vi.mocked(getPlatformOverview).mockRejectedValueOnce(new Error('network'))
    await w.find('.refresh').trigger('click')
    await flushPromises()
    expect(w.find('.overview-error').exists()).toBe(true)
  })

  it('旧响应被竞态守门丢弃：连点刷新时先到的新响应不会被后到的旧响应覆盖', async () => {
    const d1 = deferred<any>()
    const d2 = deferred<any>()
    vi.mocked(getPlatformOverview)
      .mockImplementationOnce(() => d1.promise)
      .mockImplementationOnce(() => d2.promise)

    const w = mountPage()
    await Promise.resolve()
    // 第一次请求还在途，点刷新发起第二轮
    await w.find('.refresh').trigger('click')
    expect(getPlatformOverview).toHaveBeenCalledTimes(2)

    const fresh = {
      ...overviewData,
      companies: [{ ...companies[0], companyId: 9, name: '新企业' }],
    }
    const stale = {
      ...overviewData,
      companies: [{ ...companies[0], companyId: 8, name: '旧企业' }],
    }
    d2.resolve({ code: 0, data: fresh })
    await flushPromises()
    expect(w.text()).toContain('新企业')

    d1.resolve({ code: 0, data: stale })
    await flushPromises()
    expect(w.text()).toContain('新企业')
    expect(w.text()).not.toContain('旧企业')
  })

  it('手机端收掉次要列，改在企业名下用副文本给出访客 / 线索 / 成交', async () => {
    isPhoneRef.value = true
    const w = mountPage()
    await flushPromises()
    expect(w.findAll('.phone-sub').length).toBe(3)
    expect(w.findAll('.phone-sub')[0].text()).toContain('2 访客 · 3 线索 · 1 成交')
  })

  it('路由：platform/overview 归平台管理组且标了 platformOnly', () => {
    const flat: any[] = []
    const walk = (list: any[]) => {
      for (const r of list) {
        flat.push(r)
        if (r.children) walk(r.children)
      }
    }
    walk(routes as any[])
    const hit = flat.find((r) => r.path === 'platform/overview')
    expect(hit, '未找到 platform/overview 路由').toBeTruthy()
    expect(hit.name).toBe('platform-overview')
    expect(hit.meta.title).toBe('运营看板')
    expect(hit.meta.group).toBe('平台管理')
    expect(hit.meta.platformOnly).toBe(true)
    expect(typeof hit.component).toBe('function')
  })
})
