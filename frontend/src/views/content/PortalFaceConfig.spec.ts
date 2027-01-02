import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import PortalFaceConfig from './PortalFaceConfig.vue'

const mocks = vi.hoisted(() => ({
  getHomeLayout: vi.fn(async (): Promise<any> => ({
    portalHero: '',
    portalHeroMask: 40,
    portalHeadline: '',
    portalShowContact: true,
    portalShowIntro: true,
    portalShowHonors: true,
    portalShowShowcase: true,
    // 其它页签持有的字段，保存时必须完全不出现
    styleId: 'teal',
    order: ['achievement', 'service'],
    showLeadEntry: false,
    portalLeadTarget: 'staff',
    portalLeadStaffId: 9,
  })),
  saveHomeLayout: vi.fn(async (_payload: any) => ({ code: 0 })),
}))

vi.mock('@/api/content', () => mocks)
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
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<button class="el-switch" :data-on="String(!!modelValue)"
    @click="$emit('update:modelValue', !modelValue)">{{ modelValue ? '显示' : '隐藏' }}</button>`,
})
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'placeholder'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :placeholder="placeholder" :value="modelValue"
    @input="$emit('update:modelValue', $event.target.value)" />`,
})
const ElSlider = defineComponent({
  name: 'ElSlider',
  props: ['modelValue', 'min', 'max'],
  emits: ['update:modelValue'],
  template: `<input class="el-slider" type="range" :min="min" :max="max" :value="modelValue"
    @input="$emit('update:modelValue', Number($event.target.value))" />`,
})
const UploadFieldStub = defineComponent({
  name: 'UploadField',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<div class="upload-field" :data-value="modelValue">
    <button class="set-hero" @click="$emit('update:modelValue', '/uploads/t/1/portal/hero.jpg')">设头图</button>
    <button class="clear-hero" @click="$emit('update:modelValue', '')">清头图</button>
  </div>`,
})

const mountOpts = {
  global: {
    stubs: {
      'el-form': ElForm,
      'el-form-item': ElFormItem,
      'el-switch': ElSwitch,
      'el-input': ElInput,
      'el-slider': ElSlider,
      UploadField: UploadFieldStub,
    },
  },
}

async function flush() {
  await Promise.resolve()
  await nextTick()
}

function switches(w: any): any[] {
  return w.findAll('.show-row .el-switch')
}

describe('content/PortalFaceConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getHomeLayout.mockResolvedValue({
      portalHero: '',
      portalHeroMask: 40,
      portalHeadline: '',
      portalShowContact: true,
      portalShowIntro: true,
      portalShowHonors: true,
      portalShowShowcase: true,
    })
  })

  it('缺省回显与升级前一致，首屏预览无头图 / 无标语时只显示企业名称与四项标签', async () => {
    const w = mount(PortalFaceConfig, { ...mountOpts, props: { companyName: '朗汇机电' } })
    await flush()
    expect((w.vm as any).dirty).toBe(false)
    expect(w.find('.face-name').text()).toBe('朗汇机电')
    expect(w.find('.face-banner').exists()).toBe(false)
    expect(w.find('.face-hero').exists()).toBe(false)
    expect(w.find('.face-headline').exists()).toBe(false)
    expect(w.findAll('.face-tag').map((t) => t.text())).toEqual([
      '企业视频与简介', '资质荣誉', '精选案例与服务', '员工名片墙',
    ])
    expect(switches(w).every((s) => s.attributes('data-on') === 'true')).toBe(true)
    w.unmount()
  })

  it('头图、遮罩、标语、四个开关与板块顺序均回填并驱动预览；保存只提交本页八项', async () => {
    mocks.getHomeLayout.mockResolvedValue({
      portalHero: '/uploads/t/1/portal/hero.jpg',
      portalHeroMask: 60,
      portalHeadline: '专注车间除尘 20 年',
      portalShowContact: false,
      portalShowIntro: true,
      portalShowHonors: false,
      portalShowShowcase: true,
      portalOrder: ['showcase', 'honors', 'intro', 'staff'],
    })
    const w = mount(PortalFaceConfig, { ...mountOpts, props: { companyName: '廊坊市朗汇机电设备有限公司' } })
    await flush()
    expect(w.find('.face-banner').exists()).toBe(true)
    expect(w.find('img.face-hero').attributes('src')).toBe('/uploads/t/1/portal/hero.jpg')
    expect(w.find('.face-mask').attributes('style')).toContain('0.6)')
    // 头图只加不替：预览里企业全称与标语仍完整显示，不会因配置头图而消失
    expect(w.find('.face-name').text()).toBe('廊坊市朗汇机电设备有限公司')
    expect(w.find('.face-headline').text()).toBe('专注车间除尘 20 年')
    // 预览标签与 portalOrder 同序；隐藏的块标「已隐藏」但不挪位
    expect(w.findAll('.face-tag').map((t) => t.text())).toEqual([
      '精选案例与服务', '资质荣誉已隐藏', '企业视频与简介', '员工名片墙',
    ])
    expect(w.findAll('.face-tag.is-hidden')).toHaveLength(1)
    expect(w.findAll('.order-row .order-label').map((r) => r.text())).toEqual([
      '精选案例与服务', '资质荣誉', '企业视频与简介', '员工名片墙',
    ])
    expect(switches(w).map((s: any) => s.attributes('data-on'))).toEqual([
      'false', 'true', 'false', 'true',
    ])

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledTimes(1)
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      portalHero: '/uploads/t/1/portal/hero.jpg',
      portalHeroMask: 60,
      portalHeadline: '专注车间除尘 20 年',
      portalShowContact: false,
      portalShowIntro: true,
      portalShowHonors: false,
      portalShowShowcase: true,
      portalOrder: ['showcase', 'honors', 'intro', 'staff'],
    })
    expect((w.vm as any).dirty).toBe(false)
    w.unmount()
  })

  it('改动任一项即 dirty；清空头图后遮罩控件收起，标语清空后预览不渲染空节点', async () => {
    const w = mount(PortalFaceConfig, mountOpts)
    await flush()
    const headline = w.find('input.el-input')
    await headline.setValue('让每一次商务相遇都有回响')
    expect((w.vm as any).dirty).toBe(true)
    expect(w.find('.face-headline').text()).toBe('让每一次商务相遇都有回响')

    await w.find('.set-hero').trigger('click')
    await flush()
    expect(w.find('input.el-slider').exists()).toBe(true)
    await w.find('input.el-slider').setValue('25')
    await flush()
    expect(w.find('.face-mask').attributes('style')).toContain('0.25')

    await w.find('.clear-hero').trigger('click')
    await flush()
    expect(w.find('input.el-slider').exists()).toBe(false)
    expect(w.find('.face-hero').exists()).toBe(false)

    await headline.setValue('')
    await flush()
    expect(w.find('.face-headline').exists()).toBe(false)

    // 「企业视频与简介」属可排序板块，隐藏后预览标「已隐藏」但不挪位
    await switches(w)[1].trigger('click')
    expect(w.findAll('.face-tag')).toHaveLength(4)
    expect(w.findAll('.face-tag.is-hidden')).toHaveLength(1)
    w.unmount()
  })

  it('0126：三套预设、上下移与恢复默认均驱动同序预览，且只提交精确八项', async () => {
    const w = mount(PortalFaceConfig, mountOpts)
    await flush()
    expect(w.find('.order-preset.active').text()).toBe('默认顺序')

    await w.findAll('.order-preset')[1].trigger('click')
    await flush()
    expect(w.findAll('.order-row .order-label').map((r) => r.text())).toEqual([
      '精选案例与服务', '资质荣誉', '企业视频与简介', '员工名片墙',
    ])
    expect(w.findAll('.face-tag').map((t) => t.text())).toEqual([
      '精选案例与服务', '资质荣誉', '企业视频与简介', '员工名片墙',
    ])
    expect(w.find('.order-preset.active').text()).toBe('案例优先')
    expect((w.vm as any).dirty).toBe(true)

    // 首行上移禁用，末行下移禁用；把「员工名片墙」上移一格
    expect(w.findAll('.order-move')[0].attributes('disabled')).toBeDefined()
    await w.findAll('.order-row')[3].findAll('.order-move')[0].trigger('click')
    await flush()
    expect(w.findAll('.order-row .order-label').map((r) => r.text())).toEqual([
      '精选案例与服务', '资质荣誉', '员工名片墙', '企业视频与简介',
    ])
    expect(w.find('.order-preset.active').exists()).toBe(false)
    expect(w.findAll('.face-tag').map((t) => t.text())).toEqual([
      '精选案例与服务', '资质荣誉', '员工名片墙', '企业视频与简介',
    ])

    await w.find('.order-reset').trigger('click')
    await flush()
    expect(w.find('.order-preset.active').text()).toBe('默认顺序')
    expect((w.vm as any).dirty).toBe(false)

    await w.findAll('.order-preset')[2].trigger('click')
    await flush()
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      portalHero: '',
      portalHeroMask: 40,
      portalHeadline: '',
      portalShowContact: true,
      portalShowIntro: true,
      portalShowHonors: true,
      portalShowShowcase: true,
      portalOrder: ['staff', 'showcase', 'honors', 'intro'],
    })
    w.unmount()
  })

  it('0126：接口返回脏顺序时回落默认四键，不把脏数据提交回后端', async () => {
    mocks.getHomeLayout.mockResolvedValue({
      portalHero: '',
      portalHeroMask: 40,
      portalHeadline: '',
      portalShowContact: true,
      portalShowIntro: true,
      portalShowHonors: true,
      portalShowShowcase: true,
      portalOrder: ['intro', 'intro'],
    })
    const w = mount(PortalFaceConfig, mountOpts)
    await flush()
    expect(w.findAll('.order-row .order-label').map((r) => r.text())).toEqual([
      '企业视频与简介', '资质荣誉', '精选案例与服务', '员工名片墙',
    ])
    expect((w.vm as any).dirty).toBe(false)
    w.unmount()
  })

  it('首次加载失败时禁止保存，防止把已有门户页形象冲成缺省', async () => {
    mocks.getHomeLayout.mockRejectedValueOnce(new Error('403'))
    const w = mount(PortalFaceConfig, mountOpts)
    await flush()
    expect((w.vm as any).canSave).toBe(false)
    await (w.vm as any).save()
    expect(mocks.saveHomeLayout).not.toHaveBeenCalled()
    w.unmount()
  })
})
