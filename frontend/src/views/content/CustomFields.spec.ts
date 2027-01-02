import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, h, provide, inject } from 'vue'
import { ElMessageBox } from 'element-plus'
import CustomFields from './CustomFields.vue'

// 自定义字段页守的是「半接线」：接口通了但表单不按类型渲染、值保存时漏掉范围，
// 页面看起来完全正常，客户填完发现名片上什么都没多出来。
const api = vi.hoisted(() => ({
  listFields: vi.fn(async () => [] as any[]),
  createField: vi.fn(async () => ({ fieldKey: 'custom' })),
  updateField: vi.fn(async () => ({})),
  deleteField: vi.fn(async () => ({})),
  getFieldValues: vi.fn(async () => ({}) as Record<string, any>),
  saveFieldValues: vi.fn(async () => ({ saved: 1 })),
}))
const empApi = vi.hoisted(() => ({ listEmployees: vi.fn(async () => ({ list: [] })) }))

vi.mock('@/api/fields', () => api)
vi.mock('@/api/employees', () => empApi)
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
  ElMessageBox: { confirm: vi.fn(async () => 'confirm') },
}))
vi.mock('@element-plus/icons-vue', () => ({ Plus: {}, Refresh: {} }))

const ElCard = defineComponent({ name: 'ElCard', template: '<div class="el-card"><slot /></div>' })
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['type', 'loading', 'icon', 'link'],
  template: '<button class="el-button" v-bind="$attrs"><slot /></button>',
})
const ElTag = defineComponent({ name: 'ElTag', template: '<span class="el-tag"><slot /></span>' })
const ElForm = defineComponent({ name: 'ElForm', template: '<form class="el-form"><slot /></form>' })
const ElFormItem = defineComponent({
  name: 'ElFormItem',
  props: ['label'],
  template: '<div class="el-form-item"><label>{{ label }}</label><slot /></div>',
})
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'type', 'maxlength', 'placeholder'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :data-type="type" :value="modelValue"
    @input="$emit('update:modelValue', $event.target.value)" />`,
})
const ElSelect = defineComponent({
  name: 'ElSelect',
  props: ['modelValue', 'placeholder'],
  setup(_props, { slots, attrs }) {
    return () => h('div', { class: 'el-select', ...attrs }, slots.default ? slots.default() : [])
  },
})
const ElOption = defineComponent({
  name: 'ElOption',
  props: ['label', 'value'],
  template: '<div class="el-option">{{ label }}</div>',
})
const ElDialog = defineComponent({
  name: 'ElDialog',
  props: ['modelValue', 'title'],
  setup(props, { slots }) {
    return () =>
      props.modelValue
        ? h('div', { class: 'el-dialog', 'data-title': props.title }, [
            slots.default ? slots.default() : [],
            slots.footer ? slots.footer() : [],
          ])
        : null
  },
})
const ElRadioGroup = defineComponent({
  name: 'ElRadioGroup',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  setup(props, { slots, emit }) {
    provide('radioGroup', { select: (v: string) => emit('update:modelValue', v) })
    return () => h('div', { class: 'el-radio-group' }, slots.default ? slots.default() : [])
  },
})
const ElRadio = defineComponent({
  name: 'ElRadio',
  props: ['value', 'label'],
  setup(props, { slots }) {
    const group = inject<any>('radioGroup', null)
    return () =>
      h('button', { class: 'el-radio', 'data-value': props.value, onClick: () => group && group.select(props.value) },
        slots.default ? slots.default() : [])
  },
})

const stubs = {
  ElCard, ElButton, ElTag, ElForm, ElFormItem, ElInput, ElSelect, ElOption,
  ElDialog, ElRadioGroup, ElRadio,
}

const defs = [
  { id: 1, key: 'level', label: '经销等级', type: 'single_select', scope: 'company', options: ['一级', '二级'], sort: 1, createdAt: '' },
  { id: 2, key: 'tags', label: '服务标签', type: 'multi_select', scope: 'company', options: ['安装', '维保'], sort: 2, createdAt: '' },
  { id: 3, key: 'due', label: '维保到期日', type: 'date', scope: 'employee', options: [], sort: 3, createdAt: '' },
]

function mountPage(embedded = false) {
  return mount(CustomFields, { props: { embedded }, global: { stubs } })
}

beforeEach(() => {
  vi.clearAllMocks()
  api.listFields.mockResolvedValue(defs as any)
  api.getFieldValues.mockResolvedValue({ level: '一级', tags: ['安装'], due: '2027-01-01' })
  empApi.listEmployees.mockResolvedValue({ list: [{ staffId: 9, name: '张员工' }] } as any)
  vi.mocked(ElMessageBox.confirm).mockResolvedValue('confirm' as any)
})

describe('自定义字段管理页', () => {
  it('空态说清用途与下一步：没有字段时名片不显示补充信息，并指向新增字段', async () => {
    api.listFields.mockResolvedValue([] as any)
    const w = mountPage()
    await flushPromises()
    const text = w.text()
    expect(text).toContain('访客名片上「补充信息」的字段')
    expect(text).toContain('访客名片上不会出现「补充信息」')
    expect(text).toContain('点「新增字段」定义一项')
    expect(text).toContain('主营区域')
    expect(text).toContain('再到下方填值')
    // 下半屏空态也要能自解释，不能只说「无需填写」让人不知道为什么
    expect(text).toContain('切换到另一种填写范围')
    expect(text).toContain('这里没有字段时，访客名片也不会显示「补充信息」')
    expect(text).not.toContain('暂无自定义字段')
    expect(text).not.toContain('当前范围没有字段，无需填写')
  })

  it('按字段类型渲染输入控件，并把空值补成可编辑槽位', async () => {
    const w = mountPage()
    await flushPromises()
    expect(w.text()).toContain('经销等级')
    expect(w.text()).toContain('服务标签')
    // 企业范围只渲染企业字段，员工的日期字段不能混进填写表单（定义列表仍会列出它）
    expect(w.find('.values-form').text()).not.toContain('维保到期日')
    const selects = w.findAll('.el-select')
    expect(selects.length).toBe(2)
    // 多选控件落 multiple 属性，单选控件不落——类型决定控件，这是最关键的接线
    expect(selects.filter((s) => s.attributes('multiple') !== undefined).length).toBe(1)
    expect(api.getFieldValues).toHaveBeenCalledWith('company', undefined)
  })

  it('保存企业值时按 company 范围提交全部字段', async () => {
    const w = mountPage()
    await flushPromises()
    const saveBtn = w.findAll('button').find((b) => b.text() === '保存字段值')!
    await saveBtn.trigger('click')
    await flushPromises()
    expect(api.saveFieldValues).toHaveBeenCalledWith({
      scope: 'company',
      staffId: undefined,
      values: { level: '一级', tags: ['安装'] },
    })
  })

  it('切到员工范围必须带 staffId，未选员工不读值', async () => {
    const w = mountPage()
    await flushPromises()
    const employeeRadio = w.findAll('.el-radio').find((b) => b.attributes('data-value') === 'employee')!
    await employeeRadio.trigger('click')
    await flushPromises()
    expect(api.getFieldValues).toHaveBeenCalledTimes(1) // 未选员工时 onScopeChange 不读值
    expect(w.find('.values-form').text()).not.toContain('经销等级')
    expect(w.find('.values-form').text()).toContain('维保到期日')
  })

  it('员工值必须选人后才能保存，保存时带 staffId', async () => {
    const w = mountPage()
    await flushPromises()
    const employeeRadio = w.findAll('.el-radio').find((b) => b.attributes('data-value') === 'employee')!
    await employeeRadio.trigger('click')
    await flushPromises()
    const saveBtn = () => w.findAll('button').find((b) => b.text() === '保存字段值')!
    expect(saveBtn().attributes('disabled')).toBeDefined()

    w.findAllComponents(ElSelect)[0].vm.$emit('update:modelValue', 9)
    await flushPromises()
    expect(saveBtn().attributes('disabled')).toBeUndefined()
    await saveBtn().trigger('click')
    await flushPromises()
    expect(api.saveFieldValues).toHaveBeenCalledWith({
      scope: 'employee',
      staffId: 9,
      values: { due: '2027-01-01' },
    })
  })

  it('新增字段提交名称 / 类型 / 选项，删除需二次确认', async () => {
    const w = mountPage()
    await flushPromises()
    const addBtn = w.findAll('button').find((b) => b.text() === '新增字段')!
    await addBtn.trigger('click')
    expect(w.find('.el-dialog').attributes('data-title')).toBe('新增字段')

    const editBtns = w.findAll('button').filter((b) => b.text() === '编辑')
    const saveDialogBtn = w.findAll('button').filter((b) => b.text() === '保存')
    // 弹窗里也有编辑入口说明的字段列表；用 dialog 内的输入框填名称
    const input = w.find('.el-dialog .el-input')
    await input.setValue('门店等级')
    await saveDialogBtn[0].trigger('click')
    await flushPromises()
    expect(api.createField).toHaveBeenCalledWith(expect.objectContaining({ label: '门店等级', type: 'text', scope: 'company' }))
    expect(editBtns.length).toBe(3)

    const delBtn = w.findAll('button').find((b) => b.text() === '删除')!
    await delBtn.trigger('click')
    await flushPromises()
    expect(api.deleteField).toHaveBeenCalledWith(1)
    expect(ElMessageBox.confirm).toHaveBeenCalledWith(
      expect.stringContaining('不可恢复'), '确认删除字段',
      expect.objectContaining({ type: 'warning' }),
    )
  })

  it('删除字段取消确认时不发删除请求（不依赖原生 window.confirm）', async () => {
    const w = mountPage()
    await flushPromises()
    vi.mocked(ElMessageBox.confirm).mockRejectedValueOnce(new Error('cancel'))
    const delBtn = w.findAll('button').find((b) => b.text() === '删除')!
    await delBtn.trigger('click')
    await flushPromises()
    expect(ElMessageBox.confirm).toHaveBeenCalled()
    expect(api.deleteField).not.toHaveBeenCalled()
  })

  it('内嵌到小程序设置时只保留页内字段定义入口，标题/刷新/重复保存按钮收起', async () => {
    const w = mountPage(true)
    await flushPromises()
    expect(w.find('h3').exists()).toBe(false) // 自有标题不重复渲染
    expect(w.findAll('button').some((b) => b.text() === '刷新')).toBe(false)
    expect(w.findAll('button').some((b) => b.text() === '保存字段值')).toBe(false)
    expect(w.findAll('button').some((b) => b.text() === '新增字段')).toBe(true)
    expect(w.text()).toContain('右上角「保存本页」')
  })

  it('内嵌时向父切换栏暴露 load/save/canSave，保存只提交字段值', async () => {
    const w = mountPage(true)
    await flushPromises()
    const vm = w.vm as any
    expect(typeof vm.load).toBe('function')
    expect(typeof vm.save).toBe('function')
    expect(vm.canSave).toBe(true)

    await vm.save()
    await flushPromises()
    expect(api.saveFieldValues).toHaveBeenCalledWith({
      scope: 'company', staffId: undefined, values: { level: '一级', tags: ['安装'] },
    })

    // 员工范围未选人：父切换栏据此禁用「保存」，避免空 staffId 提交
    const employeeRadio = w.findAll('.el-radio').find((b) => b.attributes('data-value') === 'employee')!
    await employeeRadio.trigger('click')
    await flushPromises()
    expect(vm.canSave).toBe(false)
  })

  it('窄屏表单固定宽下拉改为自适应：选择员工不超过容器宽', () => {
    const src = readFileSync('src/views/content/CustomFields.vue', 'utf8')
    expect(src).toContain('style="width: 100%; max-width: 240px"')
    expect(src).not.toContain('style="width: 240px"')
  })
})
