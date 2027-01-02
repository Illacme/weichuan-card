import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick, defineComponent } from 'vue'
import MpOrgIdentity from './MpOrgIdentity.vue'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 0113：「小程序设置 → 企业门面」独立承载门面副标题；0117 门面展示扩展后，
// 平台门户企业卡片三项（行业标签 / 一句话简介 / 区域地址）也收在本页，与门面副标题
// 同属企业对外露出的门面信息，不再散落在「公司信息」页。
// 核心风险是 /admin/company-info 被多页共用：保存必须把 fullName / shortName / address /
// tel / logo 原样带回，否则静默丢数据。
const mocks = vi.hoisted(() => ({
  getCompanyInfo: vi.fn(async (): Promise<any> => ({
    id: 1,
    fullName: '廊坊市朗汇机电设备有限公司',
    shortName: '朗汇机电',
    mpOrgTagline: '',
    address: '上海市某路 1 号',
    tel: '021-12345678',
    logo: '/uploads/logo.png',
    portalIndustry: '',
    portalTagline: '',
    portalAddress: '',
    portalHonorCategoryID: 0,
  })),
  saveCompanyInfo: vi.fn(async (_payload: any) => ({ code: 0 })),
  listCategories: vi.fn(async (): Promise<any[]> => []),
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

// 按 placeholder 找输入框：本页现在有 4 个输入（门面副标题 + 门户卡片三项），
// 不能再按「第一个 input」硬定位。
function inputByPlaceholder(w: any, placeholder: string) {
  const el = w.findAll('input.el-input').find((i: any) => i.attributes('placeholder') === placeholder)
  if (!el) throw new Error(`找不到 placeholder=${placeholder} 的输入框`)
  return el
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
      portalIndustry: '',
      portalTagline: '',
      portalAddress: '',
      portalHonorCategoryID: 0,
    }))
    mocks.saveCompanyInfo.mockImplementation(async () => ({ code: 0 }))
    mocks.listCategories.mockImplementation(async () => [])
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
      'address', 'fullName', 'logo', 'mpOrgTagline',
      'portalAddress', 'portalHonorCategoryID', 'portalIndustry', 'portalTagline', 'shortName', 'tel',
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

  it('唯一编辑入口：公司信息页不再放门面副标题与门户卡片三项，小程序设置企业门面页签统一承载', () => {
    const infoSrc = readFileSync(resolve(__dirname, 'CompanyInfo.vue'), 'utf-8')
    expect(infoSrc).not.toContain('门面副标题')
    expect(infoSrc).not.toContain('平台门户卡片')
    expect(infoSrc).not.toContain('portalIndustry')
    expect(infoSrc).not.toContain('portalTagline')
    expect(infoSrc).not.toContain('portalAddress')
    const settingsSrc = readFileSync(resolve(__dirname, 'MpSettings.vue'), 'utf-8')
    expect(settingsSrc).toContain('<el-tab-pane label="企业门面" name="org-identity" lazy>')
    expect(settingsSrc).toContain("tab.value === 'org-identity'")
  })

  // 0117：门户卡片三项在「企业门面」页签内配置——回填、预览、可编辑、随保存提交
  it('门户卡片三项回填并驱动卡片预览；编辑任一项即 dirty；保存提交三项', async () => {
    mocks.getCompanyInfo.mockImplementation(async () => ({
      id: 1,
      fullName: '朗汇机电设备有限公司',
      shortName: '朗汇机电',
      mpOrgTagline: '朗汇官方数字名片',
      address: '上海市某路 1 号',
      tel: '021-12345678',
      logo: '/uploads/logo.png',
      portalIndustry: '工业除尘',
      portalTagline: '专注车间除尘 20 年',
      portalAddress: '江苏苏州',
    }))
    const w = page()
    await Promise.resolve()
    await nextTick()

    expect(inputByPlaceholder(w, '如：工业除尘').element.value).toBe('工业除尘')
    expect(inputByPlaceholder(w, '如：专注车间除尘 20 年').element.value).toBe('专注车间除尘 20 年')
    expect(inputByPlaceholder(w, '如：江苏苏州').element.value).toBe('江苏苏州')
    // 卡片预览：名称 + 行业徽标 + 简介 + 全称 + 地址
    expect(w.find('.portal-card-name').text()).toBe('朗汇机电')
    expect(w.find('.portal-card-industry').text()).toBe('工业除尘')
    expect(w.find('.portal-card-tagline').text()).toBe('专注车间除尘 20 年')
    expect(w.find('.portal-card-sub').text()).toBe('朗汇机电设备有限公司')
    expect(w.find('.portal-card-address').text()).toBe('江苏苏州')
    expect((w.vm as any).dirty).toBe(false)

    // 只改门户卡片字段（不动门面副标题）也必须算有未保存修改
    await inputByPlaceholder(w, '如：工业除尘').setValue('环保设备')
    expect((w.vm as any).dirty).toBe(true)
    expect(w.find('.portal-card-industry').text()).toBe('环保设备')

    // 清空简介与地址：预览里对应节点消失（空串不展示），保存提交空串
    await inputByPlaceholder(w, '如：专注车间除尘 20 年').setValue('')
    await inputByPlaceholder(w, '如：江苏苏州').setValue('')
    await nextTick()
    expect(w.find('.portal-card-tagline').exists()).toBe(false)
    expect(w.find('.portal-card-address').exists()).toBe(false)

    ;(w.vm as any).save()
    await Promise.resolve()
    await Promise.resolve()
    await nextTick()
    expect(mocks.saveCompanyInfo).toHaveBeenCalledTimes(1)
    const payload = mocks.saveCompanyInfo.mock.calls[0][0]
    expect(payload.portalIndustry).toBe('环保设备')
    expect(payload.portalTagline).toBe('')
    expect(payload.portalAddress).toBe('')
    expect(payload.mpOrgTagline).toBe('朗汇官方数字名片')
    expect(payload.fullName).toBe('朗汇机电设备有限公司')
    expect((w.vm as any).dirty).toBe(false)
    w.unmount()
  })

  // 老后端 / 未配置企业：接口没有三项时按空串处理，不出现 undefined，预览退回只显示名称
  it('门户卡片三项缺省时按空串回显，预览不渲染空节点', async () => {
    const w = page()
    await Promise.resolve()
    await nextTick()
    expect(inputByPlaceholder(w, '如：工业除尘').element.value).toBe('')
    expect(w.find('.portal-card-industry').exists()).toBe(false)
    expect(w.find('.portal-card-tagline').exists()).toBe(false)
    expect(w.find('.portal-card-address').exists()).toBe(false)
    expect(w.find('.portal-card-name').text()).toBe('朗汇机电')
    w.unmount()
  })

  // 0121：资质荣誉分类配置——老后端缺列回落 0；回填、编辑即 dirty、保存提交；
  // 分类下拉只列启用中的分类，拉取失败静默降级
  it('资质荣誉分类配置回填与提交；缺列回落自动识别；分类下拉过滤停用', async () => {
    mocks.getCompanyInfo.mockImplementation(async () => ({
      id: 1,
      fullName: '朗汇机电设备有限公司',
      shortName: '朗汇机电',
      mpOrgTagline: '',
      address: '',
      tel: '',
      logo: '',
      portalHonorCategoryID: 5,
    }))
    mocks.listCategories.mockImplementation(async () => [
      { id: 5, name: '资质荣誉', enabled: true },
      { id: 6, name: '已停用分类', enabled: false },
      { id: 7, name: '代表案例', enabled: true },
    ])
    const w = page()
    await Promise.resolve()
    await Promise.resolve()
    await nextTick()
    expect((w.vm as any).form.portalHonorCategoryID).toBe(5)
    expect((w.vm as any).honorCategories.map((c: any) => c.id)).toEqual([5, 7])
    expect((w.vm as any).dirty).toBe(false)

    // 改为关闭（-1）即 dirty，保存提交 -1
    ;(w.vm as any).form.portalHonorCategoryID = -1
    expect((w.vm as any).dirty).toBe(true)
    ;(w.vm as any).save()
    await Promise.resolve()
    await Promise.resolve()
    await nextTick()
    const payload = mocks.saveCompanyInfo.mock.calls[0][0]
    expect(payload.portalHonorCategoryID).toBe(-1)
    expect((w.vm as any).dirty).toBe(false)
    w.unmount()
  })

  it('老后端没有 portalHonorCategoryID 列时回落 0（自动识别），不出现 undefined', async () => {
    const w = page()
    await Promise.resolve()
    await nextTick()
    expect((w.vm as any).form.portalHonorCategoryID).toBe(0)
    expect((w.vm as any).dirty).toBe(false)
    w.unmount()
  })
})
