import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'

const mocks = vi.hoisted(() => ({
  listCompanyOptions: vi.fn(),
}))
vi.mock('@/api/tenants', () => ({ listCompanyOptions: mocks.listCompanyOptions }))

import PortalCompanyPicker from './PortalCompanyPicker.vue'

// 只保留组件真正用到的契约。el-select 必须把 filter-method 作为 prop 暴露——
// 搜索是本地过滤（企业数百级，全量一次拉完），测试要能驱动这个过滤入口。
const ElSelect = defineComponent({
  name: 'ElSelect',
  // 布尔 prop 必须显式声明类型，否则模板里无值的 `multiple` 会变成空串，
  // 而真实 Element Plus 这里是 true（测试断言要看的正是这个契约）
  props: {
    modelValue: null,
    placeholder: String,
    multiple: Boolean,
    filterable: Boolean,
    filterMethod: Function,
    disabled: Boolean,
    fallbackPlacements: Array,
  },
  emits: ['change'],
  template: `<div class="el-select" :data-multiple="multiple" :data-filterable="filterable" :data-placeholder="placeholder"><slot /></div>`,
})
const ElOption = defineComponent({
  name: 'ElOption',
  props: { label: String, value: Number, disabled: Boolean },
  template: `<div class="el-option" :data-value="value" :data-disabled="disabled">{{ label }}</div>`,
})
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['size', 'text', 'type'],
  template: `<button class="el-button"><slot /></button>`,
})

const mountOpts = {
  global: {
    stubs: {
      'el-select': ElSelect,
      'el-option': ElOption,
      'el-button': ElButton,
    },
  },
}

function fixture() {
  return [
    { id: 1, name: '朗汇机电设备有限公司', shortName: '朗汇机电', status: 'enabled' as const },
    { id: 101, name: '示例科技有限公司', shortName: '示例科技', status: 'enabled' as const },
    { id: 2, name: '已停用的老企业', shortName: '老企业', status: 'disabled' as const },
  ]
}

async function setup(modelValue = '') {
  const w = mount(PortalCompanyPicker, { props: { modelValue }, ...mountOpts })
  await vi.waitFor(() => expect(w.find('.el-option').exists()).toBe(true))
  return w
}

describe('PortalCompanyPicker 门户企业多选', () => {
  beforeEach(() => {
    mocks.listCompanyOptions.mockReset()
    mocks.listCompanyOptions.mockResolvedValue(fixture())
  })

  it('把 ID 串显示成企业简称，不再是让运营猜的「101,102」', async () => {
    const w = await setup('1,101')
    const text = w.text()
    expect(text).toContain('朗汇机电')
    expect(text).toContain('示例科技')
    // 多选 + 可搜索，且给出可见的占位提示
    const select = w.findComponent(ElSelect)
    expect(select.props('multiple')).toBe(true)
    expect(select.props('filterable')).toBe(true)
    expect(select.props('placeholder')).toContain('搜索')
  })

  it('搜索只过滤本地全量列表，不每敲一个字就打一次接口', async () => {
    const w = await setup('1,101')
    expect(mocks.listCompanyOptions).toHaveBeenCalledTimes(1)
    w.findComponent(ElSelect).props('filterMethod')!('科技')
    await nextTick()
    const labels = w.findAll('.el-option').map((o) => o.text())
    // 已选中的企业始终保留，否则 filterable 把选中项的 el-option 过滤掉后标签会消失
    expect(labels).toContain('朗汇机电')
    expect(labels).toContain('示例科技')
    expect(labels).not.toContain('老企业')
    expect(mocks.listCompanyOptions).toHaveBeenCalledTimes(1)
  })

  it('多选结果回写为逗号分隔 ID 串，兼容后端原有校验和存储格式', async () => {
    const w = await setup('1')
    w.findComponent(ElSelect).vm.$emit('change', [101, 2, 1])
    await nextTick()
    expect(w.emitted('update:modelValue')).toEqual([['101,2,1']])

    // 控件回写必须自己清洗：直接 String(array) 会把重复值、0、负数、非数字
    // 一起塞进设置值，后端校验才报错，而运营看不到是哪一家出了问题。
    const w2 = await setup('1')
    w2.findComponent(ElSelect).vm.$emit('change', [101, 101, 'x', 2, 0, -1])
    await nextTick()
    expect(w2.emitted('update:modelValue')).toEqual([['101,2']])
  })

  it('停用或已删除的企业不静默丢失，明确提示要先移除', async () => {
    const w = await setup('2,999')
    const text = w.text()
    // 后端 portalCompanyIDs 校验要求「存在且启用」，这类存量值若不提示，
    // 运营一保存就报「企业不存在」，却看不到是哪一家出了问题。
    expect(text).toContain('老企业')
    expect(text).toContain('#999')
    expect(text).toContain('已停用')
    expect(text).toContain('移除')
    // 已选中的停用企业仍可反选移除，否则运营被存量值卡死
    const disabled = w.findAll('.el-option').find((o) => o.attributes('data-value') === '2')!
    expect(disabled.attributes('data-disabled')).toBe('false')
  })

  it('未选中的停用企业不可再勾选，避免保存时才发现不合法', async () => {
    const w = await setup('1')
    const disabled = w.findAll('.el-option').find((o) => o.attributes('data-value') === '2')!
    expect(disabled.attributes('data-disabled')).toBe('true')
  })

  it('企业列表加载失败时给重试入口，不清空已选值', async () => {
    mocks.listCompanyOptions.mockRejectedValueOnce(new Error('network'))
    const w = mount(PortalCompanyPicker, { props: { modelValue: '101' }, ...mountOpts })
    await vi.waitFor(() => expect(w.text()).toContain('加载失败'))
    expect(w.text()).toContain('重新加载')
    expect(w.findComponent(ElSelect).props('modelValue')).toEqual([101])
  })
})
