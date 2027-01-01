import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick, defineComponent } from 'vue'
import MpOrgIdentity from './MpOrgIdentity.vue'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 0113：「小程序设置 → 企业门面」独立承载门面副标题。
// 核心风险是 /admin/company-info 为全量覆盖写：本页只让改 mpOrgTagline，
// 但保存必须把 fullName / shortName / address / tel / logo 原样带回，否则静默丢数据。
const mocks = vi.hoisted(() => ({
  getCompanyInfo: vi.fn(async (): Promise<any> => ({
    id: 1,
    fullName: '廊坊市朗汇机电设备有限公司',
    shortName: '朗汇机电',
    mpOrgTagline: '',
    address: '上海市某路 1 号',
    tel: '021-12345678',
    logo: '/uploads/logo.png',
  })),
  saveCompanyInfo: vi.fn(async (_payload: any) => ({ code: 0 })),
}))

vi.mock('@/api/content', () => mocks)
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {} }))

import { ElMessage } from 'element-plus'

const ElCard = defineComponent({ name: 'ElCard', template: `<div class="el-card"><slot /></div>` })
const ElAlert = defineComponent({
  name: 'ElAlert',
  props: ['type', 'closable', 'showIcon', 'title'],
  template: `<div class="el-alert"><div class="title">{{ title }}</div><slot /><slot name="title" /></div>`,
})
const ElForm = defineComponent({ name: 'ElForm', template: `<form class="el-form"><slot /></form>` })
const ElFormItem = defineComponent({
  name: 'ElFormItem',
  props: ['label'],
  template: `<div class="el-form-item"><label>{{ label }}</label><slot /></div>`,
})
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'placeholder', 'maxlength', 'showWordLimit', 'disabled'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :placeholder="placeholder" :value="modelValue"
    @input="$emit('update:modelValue', $event.target.value)" />`,
})

const mountOpts = {
  global: {
    stubs: {
      'el-card': ElCard,
      'el-alert': ElAlert,
      'el-form': ElForm,
      'el-form-item': ElFormItem,
      'el-input': ElInput,
    },
  },
}

const DEFAULT_TAGLINE = '企业专属数字名片 · 连接每一次商务相遇'

function page() {
  return mount(MpOrgIdentity, { ...mountOpts, props: { embedded: true } })
}

describe('content/MpOrgIdentity', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getCompanyInfo.mockImplementation(async () => ({
      id: 1,
      fullName: '廊坊市朗汇机电设备有限公司',
      shortName: '朗汇机电',
      mpOrgTagline: '',
      address: '上海市某路 1 号',
      tel: '021-12345678',
      logo: '/uploads/logo.png',
    }))
    mocks.saveCompanyInfo.mockImplementation(async () => ({ code: 0 }))
  })

  it('加载公司信息后显示默认门面副标题预览', async () => {
    const w = page()
    await Promise.resolve()
    await nextTick()
    expect(mocks.getCompanyInfo).toHaveBeenCalledTimes(1)
    expect((w.vm as any).canSave).toBe(true)
    expect((w.vm as any).dirty).toBe(false)
    expect(w.find('.preview-sub').text()).toBe(DEFAULT_TAGLINE)
    w.unmount()
  })

  it('保存时把其余公司信息字段原样带回，只改 mpOrgTagline', async () => {
    const w = page()
    await Promise.resolve()
    await nextTick()
    const input = w.find('input.el-input')
    await input.setValue('以官方身份，连接每一次商务相遇')
    expect((w.vm as any).dirty).toBe(true)
    ;(w.vm as any).save()
    await Promise.resolve()
    await Promise.resolve()
    await nextTick()
    expect(mocks.saveCompanyInfo).toHaveBeenCalledTimes(1)
    const payload = mocks.saveCompanyInfo.mock.calls[0][0]
    expect(Object.keys(payload).sort()).toEqual([
      'address', 'fullName', 'logo', 'mpOrgTagline', 'shortName', 'tel',
    ])
    expect(payload).not.toHaveProperty('id')
    expect(payload.mpOrgTagline).toBe('以官方身份，连接每一次商务相遇')
    expect(payload.fullName).toBe('廊坊市朗汇机电设备有限公司')
    expect(payload.logo).toBe('/uploads/logo.png')
    expect((w.vm as any).dirty).toBe(false)
    expect(ElMessage.success).toHaveBeenCalled()
    w.unmount()
  })

  it('回填企业专属副标题时预览跟着变；清空保存恢复默认文案', async () => {
    mocks.getCompanyInfo.mockImplementation(async () => ({
      id: 1,
      fullName: '朗汇机电',
      shortName: '朗汇',
      mpOrgTagline: '朗汇官方数字名片',
      address: '',
      tel: '',
      logo: '',
    }))
    const w = page()
    await Promise.resolve()
    await nextTick()
    expect((w.find('input.el-input').element as HTMLInputElement).value).toBe('朗汇官方数字名片')
    expect(w.find('.preview-sub').text()).toBe('朗汇官方数字名片')
    await w.find('input.el-input').setValue('')
    expect(w.find('.preview-sub').text()).toBe(DEFAULT_TAGLINE)
    ;(w.vm as any).save()
    await Promise.resolve()
    await nextTick()
    expect(mocks.saveCompanyInfo.mock.calls[0][0].mpOrgTagline).toBe('')
    w.unmount()
  })

  it('首次加载失败时禁止保存，避免空表单覆盖已有公司信息', async () => {
    mocks.getCompanyInfo.mockRejectedValueOnce(new Error('network'))
    const w = page()
    await Promise.resolve()
    await nextTick()
    expect((w.vm as any).canSave).toBe(false)
    await (w.vm as any).save()
    expect(mocks.saveCompanyInfo).not.toHaveBeenCalled()
    expect(ElMessage.warning).toHaveBeenCalled()
    w.unmount()
  })

  it('唯一编辑入口：公司信息页不再放门面副标题，小程序设置新增企业门面页签', () => {
    const infoSrc = readFileSync(resolve(__dirname, 'CompanyInfo.vue'), 'utf-8')
    expect(infoSrc).not.toContain('门面副标题')
    const settingsSrc = readFileSync(resolve(__dirname, 'MpSettings.vue'), 'utf-8')
    expect(settingsSrc).toContain('<el-tab-pane label="企业门面" name="org-identity" lazy>')
    expect(settingsSrc).toContain("tab.value === 'org-identity'")
  })
})
