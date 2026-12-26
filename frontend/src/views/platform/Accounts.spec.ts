import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import { ElSelect, ElOption } from '@/test/elStubs'

const mocks = vi.hoisted(() => ({
  listPlatformAdmins: vi.fn(async (): Promise<any> => ({
    list: [
      { id: 1, username: 'admin', createdAt: '2026-01-01 10:00:00', wechatBound: true, wxOpenidMasked: 'o****1' },
      { id: 2, username: 'ops_li', createdAt: '2026-01-02 10:00:00', wechatBound: false, wxOpenidMasked: '' },
    ],
    total: 2,
    page: 1,
    size: 20,
  })),
  getMe: vi.fn(async () => ({ code: 0, data: { adminId: 1 } })),
  createPlatformAdmin: vi.fn(),
  deletePlatformAdmin: vi.fn(),
  renamePlatformAdmin: vi.fn(),
  resetPlatformAdminPassword: vi.fn(),
  adminLogout: vi.fn(),
}))

vi.mock('@/api/admins', () => mocks)
vi.mock('@/api/auth', () => ({ getMe: mocks.getMe, adminLogout: mocks.adminLogout }))
vi.mock('@/store/auth', () => ({ useAuthStore: () => ({ hydrate: vi.fn(), logout: vi.fn() }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ replace: vi.fn() }) }))
vi.mock('@/composables/useBreakpoint', async () => {
  const { ref } = await import('vue')
  return { useBreakpoint: () => ({ isPhone: ref(false) }) }
})
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  ElMessageBox: { confirm: vi.fn(), prompt: vi.fn() },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {}, Plus: {}, Search: {} }))

import Accounts from './Accounts.vue'

const ElCard = defineComponent({ name: 'ElCard', template: `<div class="el-card"><slot /></div>` })
const ElAlert = defineComponent({ name: 'ElAlert', template: `<div class="el-alert"><slot /></div>` })
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :value="modelValue"
    @input="$emit('update:modelValue', $event.target.value)">`,
})
const ElTable = defineComponent({ name: 'ElTable', props: ['data'], template: `<div class="el-table"><slot /></div>` })
const ElTableColumn = defineComponent({ name: 'ElTableColumn', template: `<div class="el-table-column" />` })
const ElTag = defineComponent({ name: 'ElTag', template: `<span class="el-tag"><slot /></span>` })
const ElButton = defineComponent({ name: 'ElButton', template: `<button class="el-button"><slot /></button>` })
const ElPagination = defineComponent({ name: 'ElPagination', template: `<div class="el-pagination" />` })
const ElDialog = defineComponent({ name: 'ElDialog', template: `<div class="el-dialog"><slot /></div>` })
const ElForm = defineComponent({ name: 'ElForm', template: `<form class="el-form"><slot /></form>` })
const ElFormItem = defineComponent({ name: 'ElFormItem', template: `<div class="el-form-item"><slot /></div>` })
const WechatBindingCell = defineComponent({ name: 'WechatBindingCell', template: `<span class="wx-cell" />` })

const mountOpts = {
  global: {
    stubs: {
      'el-card': ElCard,
      'el-alert': ElAlert,
      'el-input': ElInput,
      'el-select': ElSelect,
      'el-option': ElOption,
      'el-table': ElTable,
      'el-table-column': ElTableColumn,
      'el-tag': ElTag,
      'el-button': ElButton,
      'el-pagination': ElPagination,
      'el-dialog': ElDialog,
      'el-form': ElForm,
      'el-form-item': ElFormItem,
      WechatBindingCell,
    },
    directives: { loading: {} },
  },
}

async function setup() {
  const w = mount(Accounts, mountOpts)
  await vi.waitFor(() => expect(mocks.listPlatformAdmins).toHaveBeenCalled())
  await nextTick()
  return w
}

describe('Accounts 平台账号管理', () => {
  beforeEach(() => {
    mocks.listPlatformAdmins.mockClear()
    mocks.listPlatformAdmins.mockImplementation(async (): Promise<any> => ({
      list: [
        { id: 1, username: 'admin', createdAt: '2026-01-01 10:00:00', wechatBound: true, wxOpenidMasked: 'o****1' },
        { id: 2, username: 'ops_li', createdAt: '2026-01-02 10:00:00', wechatBound: false, wxOpenidMasked: '' },
      ],
      total: 2,
      page: 1,
      size: 20,
    }))
  })

  it('挂载即按默认分页查询一次，空筛选不传多余键', async () => {
    await setup()
    expect(mocks.listPlatformAdmins).toHaveBeenCalledWith({ page: 1, size: 20 })
  })

  it('关键词输入防抖后带 keyword 查询', async () => {
    const w = await setup()
    mocks.listPlatformAdmins.mockClear()
    vi.useFakeTimers()
    try {
      await w.find('input.kw-filter').setValue('ops')
      await nextTick()
      expect(mocks.listPlatformAdmins, '关键词应防抖，不能每敲一下就发一次请求').not.toHaveBeenCalled()
      vi.advanceTimersByTime(300)
      await flushPromises()
    } finally {
      vi.useRealTimers()
    }
    expect(mocks.listPlatformAdmins).toHaveBeenCalledWith(
      expect.objectContaining({ keyword: 'ops', page: 1 }),
    )
  })

  it('微信绑定筛选带 wxBound，清空后不传该键', async () => {
    const w = await setup()
    mocks.listPlatformAdmins.mockClear()
    await w.find('select.wx-filter').setValue('true')
    await nextTick()
    expect(mocks.listPlatformAdmins).toHaveBeenCalledWith({ page: 1, size: 20, wxBound: 'true' })

    mocks.listPlatformAdmins.mockClear()
    await w.find('select.wx-filter').setValue('')
    await nextTick()
    expect(mocks.listPlatformAdmins).toHaveBeenCalledWith({ page: 1, size: 20 })
  })

  it('关键词与微信绑定筛选可组合', async () => {
    const w = await setup()
    mocks.listPlatformAdmins.mockClear()
    await w.find('select.wx-filter').setValue('false')
    await nextTick()
    vi.useFakeTimers()
    try {
      await w.find('input.kw-filter').setValue('ops')
      vi.advanceTimersByTime(300)
      await flushPromises()
    } finally {
      vi.useRealTimers()
    }
    expect(mocks.listPlatformAdmins).toHaveBeenCalledWith(
      expect.objectContaining({ keyword: 'ops', wxBound: 'false', page: 1 }),
    )
  })
})
