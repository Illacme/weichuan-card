import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick, defineComponent, h, provide, inject, computed } from 'vue'
import Honors from './Honors.vue'

// 0122 资质荣誉独立管理页：与业务服务页共用 useTable / useSortableRows，
// 但字段完全是「凭证」语义（名称 / 颁发机构 / 获得时间 / 证书图），
// 不出现 categoryId、项目案例或经典业绩的任何耦合。
const mocks = vi.hoisted(() => ({
  listHonors: vi.fn(async (): Promise<any[]> => [
    { id: 1, name: 'ISO 9001 认证', issuer: '中国质量认证中心', issuedAt: '2024-06', certificate: '/uploads/c1.png', sort: 1 },
    { id: 2, name: '守合同重信用企业', issuer: '市监局', issuedAt: '2023', certificate: '', sort: 2 },
  ]),
  createHonor: vi.fn(async (_payload: any) => ({ id: 9 })),
  updateHonor: vi.fn(async (_id: number, _payload?: any) => ({ code: 0 })),
  deleteHonor: vi.fn(async (_id: number) => ({ code: 0 })),
  sortHonors: vi.fn(async (_items: { id: number; sort: number }[]) => ({ code: 0 })),
}))

vi.mock('@/api/content', () => mocks)
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  ElMessageBox: { confirm: vi.fn(async () => 'confirm') },
}))
vi.mock('@element-plus/icons-vue', () => ({
  Refresh: {}, Plus: {}, Search: {}, Rank: {}, ArrowUp: {}, ArrowDown: {},
}))
vi.mock('@/composables/useBreakpoint', async () => {
  const { ref } = await import('vue')
  return { useBreakpoint: () => ({ isPhone: ref(false) }) }
})

import { ElMessage } from 'element-plus'

const ElCard = defineComponent({ name: 'ElCard', template: `<div><slot /></div>` })
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'placeholder', 'clearable', 'prefixIcon', 'maxlength', 'showWordLimit'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :placeholder="placeholder" :value="modelValue"
    @input="$emit('update:modelValue', $event.target.value)" />`,
})
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['type', 'loading', 'link', 'icon'],
  template: `<button class="el-button" v-bind="$attrs"><slot /></button>`,
  inheritAttrs: true,
})
const ElForm = defineComponent({
  name: 'ElForm',
  setup(_p, { expose, slots }) {
    expose({ validate: () => Promise.resolve(true), clearValidate: () => {} })
    return () => h('form', { class: 'el-form' }, slots.default ? slots.default() : [])
  },
})
const ElFormItem = defineComponent({
  name: 'ElFormItem',
  props: ['label', 'prop'],
  template: `<div class="el-form-item"><label>{{ label }}</label><slot /></div>`,
})
const ElDialog = defineComponent({
  name: 'ElDialog',
  props: ['modelValue', 'title'],
  emits: ['closed'],
  template: `<div v-if="modelValue" class="el-dialog"><h3>{{ title }}</h3><slot /><slot name="footer" /></div>`,
})
const ElPagination = defineComponent({
  name: 'ElPagination',
  props: ['currentPage', 'pageSize', 'total'],
  template: `<div class="el-pagination" :data-total="total" />`,
})
const ElInputNumber = defineComponent({
  name: 'ElInputNumber',
  props: ['modelValue', 'min'],
  emits: ['update:modelValue'],
  template: `<input class="el-input-number" type="number" :value="modelValue"
    @input="$emit('update:modelValue', Number($event.target.value))" />`,
})
const ElIcon = defineComponent({ name: 'ElIcon', template: `<i><slot /></i>` })
const TableRow = defineComponent({
  name: 'TableRow',
  props: ['row'],
  setup(props, { slots }) {
    provide('tableRow', computed(() => props.row))
    return () => h('div', { class: 'el-table-row' }, slots.default ? slots.default() : [])
  },
})
const ElTable = defineComponent({
  name: 'ElTable',
  props: ['data'],
  setup(props, { slots, expose }) {
    expose({})
    return () =>
      h('div', { class: 'el-table' }, (props.data || []).map((row: any, i: number) =>
        h(TableRow, { key: i, row }, () => (slots.default ? slots.default() : null))))
  },
})
const ElTableColumn = defineComponent({
  name: 'ElTableColumn',
  props: ['prop', 'label', 'minWidth', 'width'],
  setup(props, { slots }) {
    const rowRef = inject('tableRow', null) as any
    return () => {
      const row = rowRef ? rowRef.value : null
      const content = slots.default ? slots.default({ row }) : props.prop && row ? String(row[props.prop] ?? '') : ''
      return h('div', { class: 'el-table-column' }, content)
    }
  },
})
const ImageThumb = defineComponent({ name: 'ImageThumb', props: ['src'], template: `<img class="thumb" />` })
const UploadField = defineComponent({
  name: 'UploadField',
  props: ['modelValue', 'libraryType'],
  emits: ['update:modelValue'],
  template: `<button class="upload-field" @click="$emit('update:modelValue', '/uploads/cert.png')" />`,
})

const mountOpts = {
  global: {
    stubs: {
      'el-card': ElCard, 'el-input': ElInput, 'el-button': ElButton,
      'el-form': ElForm, 'el-form-item': ElFormItem, 'el-dialog': ElDialog,
      'el-pagination': ElPagination, 'el-input-number': ElInputNumber,
      'el-table': ElTable, 'el-table-column': ElTableColumn, 'el-icon': ElIcon,
      ImageThumb, UploadField,
    },
  },
}

describe('content/Honors（企业资质荣誉管理）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listHonors.mockImplementation(async () => [
      { id: 1, name: 'ISO 9001 认证', issuer: '中国质量认证中心', issuedAt: '2024-06', certificate: '/uploads/c1.png', sort: 1 },
      { id: 2, name: '守合同重信用企业', issuer: '市监局', issuedAt: '2023', certificate: '', sort: 2 },
    ])
  })

  it('加载独立资质荣誉列表并展示名称 / 颁发机构 / 获得时间 / 证书图', async () => {
    const w = mount(Honors, mountOpts)
    await Promise.resolve()
    await nextTick()
    expect(mocks.listHonors).toHaveBeenCalledTimes(1)
    const text = w.text()
    expect(text).toContain('ISO 9001 认证')
    expect(text).toContain('中国质量认证中心')
    expect(text).toContain('2024-06')
    // 页面说明必须是企业客户视角：讲清做什么、展示在哪、怎么填，
    // 不出现内部迭代号、架构名或「修过的 bug」这类工程描述
    expect(text).toContain('资质证书与荣誉奖项')
    expect(text).toContain('小程序企业主页')
    expect(text).toContain('名称必填')
    expect(text).toContain('暂未上传时以文字卡片展示')
    expect(text).not.toMatch(/0122|独立证书墙|互不重复|经典业绩|全屏看大图|企业门户页/)
    w.unmount()
  })

  it('新增提交凭证字段而非业绩分类，成功后刷新列表', async () => {
    const w = mount(Honors, mountOpts)
    await Promise.resolve()
    await nextTick()
    await w.findAll('button').find((b) => b.text().includes('新增资质荣誉'))!.trigger('click')
    await nextTick()
    const inputs = w.find('.el-dialog').findAll('input.el-input')
    await inputs[0].setValue('AAA 级信用企业')
    await inputs[1].setValue('评定协会')
    await inputs[2].setValue('2025')
    await w.find('button.upload-field').trigger('click')
    await w.findAll('button').find((b) => b.text() === '保存')!.trigger('click')
    await Promise.resolve()
    await Promise.resolve()
    await nextTick()
    expect(mocks.createHonor).toHaveBeenCalledTimes(1)
    const payload = mocks.createHonor.mock.calls[0][0]
    expect(payload.name).toBe('AAA 级信用企业')
    expect(payload.issuer).toBe('评定协会')
    expect(payload.issuedAt).toBe('2025')
    expect(payload.certificate).toBe('/uploads/cert.png')
    expect(payload).not.toHaveProperty('categoryId')
    expect(mocks.listHonors).toHaveBeenCalledTimes(2)
    expect(ElMessage.success).toHaveBeenCalled()
    w.unmount()
  })

  it('删除需要二次确认，确认后调用 deleteHonor', async () => {
    const w = mount(Honors, mountOpts)
    await Promise.resolve()
    await nextTick()
    await w.findAll('button').find((b) => b.text().includes('删除'))!.trigger('click')
    await Promise.resolve()
    await Promise.resolve()
    await nextTick()
    expect(mocks.deleteHonor).toHaveBeenCalledWith(1)
    w.unmount()
  })
})
