import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick, defineComponent } from 'vue'
import ShareMaterials from './ShareMaterials.vue'

// 「对外物料」页的对外分享区：只提交 shareCover / shareTitleTemplate，
// 与「外观风格」「内容与展示」「海报模板」各自保存自己的维度，互不冲掉。
const SHARE_URL = '/uploads/t/1/share-cover.png'
const mocks = vi.hoisted(() => ({
  getHomeLayout: vi.fn(async (): Promise<any> => ({})),
  saveHomeLayout: vi.fn(async (_payload: any) => ({ code: 0 })),
}))
vi.mock('@/api/content', () => mocks)
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {} }))
const bp = vi.hoisted(() => ({ isPhone: null as any }))
vi.mock('@/composables/useBreakpoint', async () => {
  const { ref } = await import('vue')
  bp.isPhone = ref(false)
  return { useBreakpoint: () => ({ isPhone: bp.isPhone }) }
})
vi.mock('@/components/UploadField.vue', () => ({
  default: defineComponent({
    name: 'UploadFieldStub',
    props: ['modelValue', 'libraryType', 'multiple', 'tip'],
    emits: ['update:modelValue'],
    template: `<input class="uf-stub" :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
  }),
}))

import { ElMessage } from 'element-plus'

const ElCard = defineComponent({ name: 'ElCard', template: `<div class="el-card"><slot /></div>` })
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['type', 'loading', 'icon', 'link'],
  template: `<button class="el-button" v-bind="$attrs"><slot /></button>`,
  inheritAttrs: true,
})
const ElAlert = defineComponent({
  name: 'ElAlert',
  props: ['type', 'title', 'closable', 'showIcon'],
  template: `<div class="el-alert" :data-type="type"><div class="alert-title">{{ title }}</div><slot /></div>`,
})
const ElDivider = defineComponent({
  name: 'ElDivider',
  props: ['contentPosition'],
  template: `<div class="el-divider"><slot /></div>`,
})
const ElForm = defineComponent({ name: 'ElForm', template: `<form class="el-form"><slot /></form>` })
const ElFormItem = defineComponent({
  name: 'ElFormItem',
  props: ['label'],
  template: `<div class="el-form-item"><label>{{ label }}</label><slot /></div>`,
})
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'placeholder', 'maxlength', 'showWordLimit'],
  emits: ['update:modelValue'],
  template: `<input class="el-input-stub" :value="modelValue" :placeholder="placeholder" :maxlength="maxlength" @input="$emit('update:modelValue', $event.target.value)" />`,
})

const mountOpts = {
  global: {
    stubs: {
      'el-card': ElCard,
      'el-button': ElButton,
      'el-alert': ElAlert,
      'el-divider': ElDivider,
      'el-form': ElForm,
      'el-form-item': ElFormItem,
      'el-input': ElInput,
    },
  },
}

async function flush() {
  await nextTick()
  await nextTick()
  await nextTick()
}
async function mountPage(layout?: any) {
  mocks.getHomeLayout.mockResolvedValueOnce(layout ?? {})
  const w = mount(ShareMaterials, mountOpts)
  await flush()
  return w
}
const coverInput = (w: any) => w.find('.uf-stub')
const titleInput = (w: any) => w.find('.el-input-stub')

describe('content/ShareMaterials（对外物料：转发缩略图与聊天标题）', () => {
  beforeEach(() => {
    bp.isPhone.value = false
    mocks.getHomeLayout.mockReset()
    mocks.saveHomeLayout.mockClear()
    ;(ElMessage.success as any).mockClear()
    ;(ElMessage.warning as any).mockClear()
  })

  it('缺省：两项为空，示例按默认模板渲染，保存精确只提交这两项且零突变', async () => {
    const w = await mountPage()
    expect(coverInput(w).attributes('value')).toBe('')
    expect(titleInput(w).attributes('value')).toBe('')
    expect(titleInput(w).attributes('placeholder')).toContain('{{name}} · {{title}} | {{company}}')
    expect(w.find('.sm-preview').text()).toContain('张伟 · 销售总监 | 朗汇机电')
    expect((w.vm as any).dirty).toBe(false)
    expect((w.vm as any).canSave).toBe(true)

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      shareCover: '',
      shareTitleTemplate: '',
    })
    expect((w.vm as any).dirty).toBe(false)
  })

  it('设置转发缩略图：保存只提交 shareCover/shareTitleTemplate，未保存前 dirty=true', async () => {
    const w = await mountPage()
    await coverInput(w).setValue(SHARE_URL)
    await flush()
    expect((w.vm as any).dirty).toBe(true)

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      shareCover: SHARE_URL,
      shareTitleTemplate: '',
    })
    expect((w.vm as any).dirty).toBe(false)
    expect(ElMessage.success).toHaveBeenCalledWith('已保存对外分享设置')
  })

  it('load 读回已保存的两项并保持零突变', async () => {
    const w = await mountPage({ shareCover: SHARE_URL, shareTitleTemplate: '{{company}} · {{name}}' })
    expect(coverInput(w).attributes('value')).toBe(SHARE_URL)
    expect(titleInput(w).attributes('value')).toBe('{{company}} · {{name}}')
    expect(w.find('.sm-preview').text()).toContain('朗汇机电 · 张伟')
    expect((w.vm as any).dirty).toBe(false)
  })

  it('转发标题模板：填写后示例即时更新，保存提交并回显已保存值', async () => {
    const w = await mountPage()
    await titleInput(w).setValue('{{company}} · {{name}}')
    await flush()
    expect(w.find('.sm-preview').text()).toContain('朗汇机电 · 张伟')
    expect((w.vm as any).dirty).toBe(true)

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      shareCover: '',
      shareTitleTemplate: '{{company}} · {{name}}',
    })

    const w2 = await mountPage({ shareTitleTemplate: '{{company}} · {{name}}' })
    expect(titleInput(w2).attributes('value')).toBe('{{company}} · {{name}}')
    expect(w2.find('.sm-preview').text()).toContain('朗汇机电 · 张伟')
  })

  it('加载失败：禁用保存、显示错误横幅，不发请求以免清空企业已配内容', async () => {
    mocks.getHomeLayout.mockRejectedValueOnce(new Error('500'))
    const w = await mount(ShareMaterials, mountOpts)
    await flush()
    expect((w.vm as any).loadOk).toBe(false)
    expect((w.vm as any).canSave).toBe(false)
    expect(w.find('.sm-load-fail').text()).toContain('已禁用保存')
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).not.toHaveBeenCalled()
    expect(ElMessage.warning).toHaveBeenCalled()
  })

  it('文案边界：只讲转发效果，不泄漏内部编号或架构术语', () => {
    const text = wText()
    expect(text).not.toMatch(/01\d\d|独立证书墙|home_layouts|shareTitleTemplate/)
    expect(text).toContain('转发给朋友时的呈现')
  })
})

function wText(): string {
  const w = mount(ShareMaterials, { ...mountOpts, shallow: false })
  const text = w.text()
  w.unmount()
  return text
}
