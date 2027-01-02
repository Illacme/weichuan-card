import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import PortalVisitorConfig from './PortalVisitorConfig.vue'

const mocks = vi.hoisted(() => ({
  getHomeLayout: vi.fn(async (): Promise<any> => ({
    showLeadEntry: true,
    leadEntryTitle: '',
    leadPromiseDays: 0,
    portalLeadTarget: 'admin',
    portalLeadStaffId: 0,
    showTeamWall: false,
    // 其它页签持有的字段，不应被本组件提交
    order: ['achievement', 'service'],
    styleId: 'teal',
  })),
  saveHomeLayout: vi.fn(async (_payload: any) => ({ code: 0 })),
  listEmployees: vi.fn(async (): Promise<any> => ({
    list: [
      { staffId: 7, name: '葛春磊', title: '总经理', status: 'enabled' },
      { staffId: 9, name: '李工', title: '销售经理', status: 'enabled' },
      { staffId: 12, name: '已停用', status: 'disabled' },
    ],
    total: 3,
  })),
}))

vi.mock('@/api/content', () => mocks)
vi.mock('@/api/employees', () => mocks)
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))

const ElForm = defineComponent({ name: 'ElForm', template: `<form><slot /></form>` })
const ElFormItem = defineComponent({
  name: 'ElFormItem',
  props: ['label'],
  template: `<div class="el-form-item"><label>{{ label }}</label><slot /></div>`,
})
const ElSwitch = defineComponent({
  name: 'ElSwitch',
  props: ['modelValue', 'activeText', 'inactiveText'],
  emits: ['update:modelValue'],
  template: `<button class="el-switch" @click="$emit('update:modelValue', modelValue === '显示' || activeText === '显示' ? '不显示' : '显示')">{{ modelValue }}</button>`,
})
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'placeholder'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :placeholder="placeholder" :value="modelValue"
    @input="$emit('update:modelValue', $event.target.value)" />`,
})
const ElInputNumber = defineComponent({
  name: 'ElInputNumber',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<input class="el-input-number" :value="modelValue"
    @input="$emit('update:modelValue', Number($event.target.value))" />`,
})
const ElRadioGroup = defineComponent({
  name: 'ElRadioGroup',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<div class="el-radio-group"><slot /></div>`,
})
const ElRadio = defineComponent({
  name: 'ElRadio',
  props: ['value'],
  template: `<label class="el-radio" :data-value="value"><slot /></label>`,
})
const ElSelect = defineComponent({
  name: 'ElSelect',
  props: ['modelValue', 'placeholder'],
  emits: ['update:modelValue'],
  template: `<select class="el-select" :value="modelValue"
    @change="$emit('update:modelValue', Number($event.target.value))"><slot /></select>`,
})
const ElOption = defineComponent({
  name: 'ElOption',
  props: ['label', 'value'],
  template: `<option :value="value">{{ label }}</option>`,
})

const mountOpts = {
  global: {
    stubs: {
      'el-form': ElForm,
      'el-form-item': ElFormItem,
      'el-switch': ElSwitch,
      'el-input': ElInput,
      'el-input-number': ElInputNumber,
      'el-radio-group': ElRadioGroup,
      'el-radio': ElRadio,
      'el-select': ElSelect,
      'el-option': ElOption,
    },
  },
}

async function flush() {
  await Promise.resolve()
  await Promise.resolve()
  await nextTick()
}

function itemByLabel(w: any, label: string) {
  const el = w.findAll('.el-form-item').find((i: any) => i.find('label').text() === label)
  if (!el) throw new Error(`找不到表单项 ${label}`)
  return el
}

describe('content/PortalVisitorConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getHomeLayout.mockImplementation(async () => ({
      showLeadEntry: true,
      leadEntryTitle: '',
      leadPromiseDays: 0,
      portalLeadTarget: 'admin',
      portalLeadStaffId: 0,
      showTeamWall: false,
      order: ['achievement', 'service'],
      styleId: 'teal',
    }))
    mocks.listEmployees.mockImplementation(async () => ({
      list: [
        { staffId: 7, name: '葛春磊', title: '总经理', status: 'enabled' },
        { staffId: 9, name: '李工', title: '销售经理', status: 'enabled' },
        { staffId: 12, name: '已停用', status: 'disabled' },
      ],
      total: 3,
    }))
  })

  it('默认发给企业管理员；保存只提交本模块的六项，不碰其它页签字段', async () => {
    const w = mount(PortalVisitorConfig, { ...mountOpts, props: { embedded: true } })
    await flush()
    expect((w.vm as any).canSave).toBe(true)
    expect(w.text()).toContain('发给企业管理员')
    expect(w.text()).toContain('发给指定员工')
    expect(w.text()).not.toContain('承接员工')

    await (w.vm as any).save(true)
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledTimes(1)
    expect(mocks.saveHomeLayout.mock.calls[0][0]).toEqual({
      showLeadEntry: true,
      leadEntryTitle: '',
      leadPromiseDays: 0,
      portalLeadTarget: 'admin',
      portalLeadStaffId: 0,
      showTeamWall: false,
    })
  })

  it('改为指定员工后显示在职下拉，停用的员工不出现；保存带上所选员工', async () => {
    const w = mount(PortalVisitorConfig, { ...mountOpts, props: { embedded: true } })
    await flush()
    // 点「发给指定员工」的 radio，直接改组件内部状态不便时用 select 的父级 radio 触发
    const radios = w.findAll('.el-radio')
    expect(radios).toHaveLength(2)
    // 父组件 ElRadioGroup 只转发 update:modelValue；这里通过点击 radio 的父级派发
    w.findComponent({ name: 'ElRadioGroup' }).vm.$emit('update:modelValue', 'staff')
    await flush()
    expect(itemByLabel(w, '承接员工').exists()).toBe(true)
    const opts = w.findAll('option')
    expect(opts.map((o) => o.text())).toEqual(['葛春磊 · 总经理', '李工 · 销售经理'])
    // 未选员工时不允许保存
    expect((w.vm as any).canSave).toBe(false)

    const sel = w.find('select.el-select')
    await sel.setValue('9')
    await flush()
    expect((w.vm as any).canSave).toBe(true)
    await (w.vm as any).save(true)
    expect(mocks.saveHomeLayout.mock.calls[0][0]).toMatchObject({
      portalLeadTarget: 'staff',
      portalLeadStaffId: 9,
    })
  })

  it('切回管理员时清空员工编号，不留下与界面不一致的旧值', async () => {
    mocks.getHomeLayout.mockImplementation(async () => ({
      showLeadEntry: true,
      leadEntryTitle: '获取工程报价',
      leadPromiseDays: 3,
      portalLeadTarget: 'staff',
      portalLeadStaffId: 7,
      showTeamWall: true,
    }))
    const w = mount(PortalVisitorConfig, { ...mountOpts, props: { embedded: true } })
    await flush()
    expect(w.find('.lead-sample').text()).toBe('已提交，我会在 3 天内联系您')
    w.findComponent({ name: 'ElRadioGroup' }).vm.$emit('update:modelValue', 'admin')
    await flush()
    await (w.vm as any).save(true)
    expect(mocks.saveHomeLayout.mock.calls[0][0]).toMatchObject({
      portalLeadTarget: 'admin',
      portalLeadStaffId: 0,
      showTeamWall: true,
    })
  })

  it('文案准确面向企业客户，无内部编号与实现术语', () => {
    const src = require('node:fs').readFileSync(
      require('node:path').resolve(__dirname, 'PortalVisitorConfig.vue'),
      'utf8',
    )
    expect(src).not.toMatch(/0124|0123|home_layouts|portal_lead_target|independent|接口|租户/)
    expect(src).toContain('发给企业管理员')
    expect(src).toContain('发给指定员工')
  })
})
