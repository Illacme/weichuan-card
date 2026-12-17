import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, h, provide, inject, computed } from 'vue'

// 行业看板页（平台跨企业，只读）。
// 钉三件事：维度选项来自包的 dashboard.dimensions；卡片列按 dashboard.cards 顺序
// 且只显示声明过的；比率格式化成百分数、留资数显示整数。

vi.mock('@/api/industryPacks', () => ({ listIndustryPacks: vi.fn() }))
vi.mock('@/api/industryDashboard', () => ({ getIndustryDashboard: vi.fn() }))
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {} }))

import { listIndustryPacks } from '@/api/industryPacks'
import { getIndustryDashboard } from '@/api/industryDashboard'
import IndustryDashboard from './IndustryDashboard.vue'

const ElCard = defineComponent({ name: 'ElCard', template: `<div><slot /></div>` })
const ElAlert = defineComponent({
  name: 'ElAlert', props: ['title', 'description'], template: `<div>{{ title }}{{ description }}</div>`,
})
const ElButton = defineComponent({
  name: 'ElButton', props: ['loading', 'icon'], template: `<button class="refresh"><slot /></button>`,
})
const ElTag = defineComponent({
  name: 'ElTag', props: ['type', 'size', 'effect'], template: `<span class="el-tag"><slot /></span>`,
})
const ElSelect = defineComponent({
  name: 'ElSelect', props: ['modelValue', 'placeholder'],
  emits: ['update:modelValue', 'change'],
  template: `<select class="el-select" :value="modelValue" @change="$emit('update:modelValue', $event.target.value); $emit('change', $event.target.value)"><slot /></select>`,
})
const ElOption = defineComponent({
  name: 'ElOption', props: ['label', 'value'],
  template: `<option :value="value">{{ label }}</option>`,
})
const ElDatePicker = defineComponent({
  name: 'ElDatePicker', props: ['modelValue'], emits: ['update:modelValue', 'change'], template: `<div class="date-picker" />`,
})
const TableRow = defineComponent({
  name: 'TableRow', props: ['row'],
  setup(props, { slots }) {
    provide('tableRow', computed(() => props.row))
    return () => h('div', { class: 'row' }, slots.default ? slots.default() : [])
  },
})
const ElTable = defineComponent({
  name: 'ElTable', props: ['data'],
  setup(props, { slots }) {
    return () => h('div', { class: 'el-table' },
      (props.data || []).map((row: any, i: number) => h(TableRow, { key: i, row }, () => slots.default ? slots.default() : null)))
  },
})
const ElTableColumn = defineComponent({
  name: 'ElTableColumn', props: ['label', 'minWidth', 'width', 'align'],
  setup(props, { slots }) {
    const rowRef = inject('tableRow', null) as any
    return () => h('div', { class: 'col', 'data-label': props.label },
      slots.default ? slots.default({ row: rowRef?.value ?? {} }) : [])
  },
  template: undefined,
})

const packs = [
  {
    code: 'manufacturing-dealer', name: '制造业经销商', status: 'stable',
    dashboard: { dimensions: ['dealerLevel', 'region'], cards: ['shareRate', 'leadCount'] },
  },
  {
    code: 'engineering-electrical', name: '工程机电', status: 'stable',
    dashboard: { dimensions: ['region'], cards: ['shareRate', 'posterRate'] },
  },
]

const dashboardData = {
  packCode: 'manufacturing-dealer', dimension: 'dealerLevel', dimensionName: '经销等级',
  totalCompanies: 3, filledCompanies: 2, fillRate: 66.7,
  groups: [
    { value: '一级', companies: 2, shareRate: 25, leadCount: 4, posterRate: 10 },
    { value: '未填写', companies: 1, shareRate: 0, leadCount: 0, posterRate: 0 },
  ],
}

function mountPage() {
  return mount(IndustryDashboard, {
    global: {
      directives: { loading: {} },
      stubs: {
        ElCard, ElAlert, ElButton, ElTag, ElSelect, ElOption, ElDatePicker, ElTable, ElTableColumn,
      },
    },
  })
}

beforeEach(() => {
  vi.mocked(listIndustryPacks).mockResolvedValue({ code: 0, data: packs } as any)
  vi.mocked(getIndustryDashboard).mockResolvedValue({ code: 0, data: dashboardData } as any)
})

describe('行业看板页', () => {
  it('选包后按 dashboard.dimensions 出维度选项，并按 dashboard.cards 顺序渲染卡片列', async () => {
    const w = mountPage()
    await flushPromises()
    // 维度选项 = 制造业包的 dimensions
    const options = w.findAll('.el-select')[1].findAll('option').map((o) => o.text())
    expect(options).toEqual(['dealerLevel', 'region'])
    // 卡片列按包 cards 顺序：分享率、留资数（没有海报率——那是工程包的卡片）
    const labels = Array.from(new Set(
      w.findAll('.col').map((c) => c.attributes('data-label')).filter(Boolean)
    ))
    expect(labels).toEqual(['分组', '企业数', '分享率', '留资数'])
    expect(labels).not.toContain('海报率')
  })

  it('比率格式化成一位百分数，留资数显示整数；未填写组打 warning 标签', async () => {
    const w = mountPage()
    await flushPromises()
    const texts = w.findAll('.row').map((r) => r.text())
    expect(texts[0]).toContain('25.0%')
    expect(texts[0]).toContain('4')
    expect(texts[1]).toContain('未填写')
    expect(w.findAll('.el-tag').length).toBeGreaterThanOrEqual(1)
  })

  it('切换行业包后维度选项与卡片列跟着变，并重新拉看板', async () => {
    const w = mountPage()
    await flushPromises()
    const selects = w.findAll('.el-select')
    // 第一个 select 是行业包，切到工程机电
    await selects[0].setValue('engineering-electrical')
    await flushPromises()
    const options = w.findAll('.el-select')[1].findAll('option').map((o) => o.text())
    expect(options).toEqual(['region'])
    expect(vi.mocked(getIndustryDashboard)).toHaveBeenCalledWith(
      expect.objectContaining({ packCode: 'engineering-electrical', dimension: 'region' })
    )
  })

  it('顶部显示字段填写率（已填数/样本数），填写率够高时不打扰', async () => {
    const w = mountPage()
    await flushPromises()
    const line = w.find('.stat-line').text()
    expect(line).toContain('字段填写率')
    expect(line).toContain('66.7%')
    expect(line).toContain('2/3 家已填')
    expect(w.find('.fill-hint').exists()).toBe(false)
    expect(w.find('.fill-rate-low').exists()).toBe(false)
  })

  it('填写率偏低时给引导提示并标出数字；零样本不算「客户没填」', async () => {
    vi.mocked(getIndustryDashboard).mockResolvedValueOnce({
      code: 0,
      data: { ...dashboardData, totalCompanies: 10, filledCompanies: 2, fillRate: 20 },
    } as any)
    const w = mountPage()
    await flushPromises()
    const hint = w.find('.fill-hint')
    expect(hint.exists()).toBe(true)
    expect(hint.text()).toContain('20.0%')
    expect(hint.text()).toContain('经销等级')
    expect(hint.text()).toContain('自定义字段')
    expect(w.find('.fill-rate-low').exists()).toBe(true)

    // 一家企业都没有：fillRate=0，但那是「没客户」不是「没填字段」，不提示
    vi.mocked(getIndustryDashboard).mockResolvedValueOnce({
      code: 0,
      data: { ...dashboardData, totalCompanies: 0, filledCompanies: 0, fillRate: 0, groups: [] },
    } as any)
    const w2 = mountPage()
    await flushPromises()
    expect(w2.find('.fill-hint').exists()).toBe(false)
  })

  it('后端拒绝时显示错误且不渲染看板', async () => {
    vi.mocked(getIndustryDashboard).mockResolvedValueOnce({ code: 1, msg: '维度不存在' } as any)
    const w = mountPage()
    await flushPromises()
    expect(w.find('.el-table').exists()).toBe(false)
  })
})
