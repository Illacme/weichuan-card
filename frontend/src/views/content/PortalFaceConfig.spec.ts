import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, nextTick, ref } from 'vue'
import PortalFaceConfig from './PortalFaceConfig.vue'

const bp = vi.hoisted(() => ({ isPhone: null as any }))
vi.mock('@/composables/useBreakpoint', async () => {
  bp.isPhone = ref(false)
  return { useBreakpoint: () => ({ isPhone: bp.isPhone }) }
})

const mocks = vi.hoisted(() => ({
  getHomeLayout: vi.fn(async (): Promise<any> => ({
    portalHero: '',
    portalHeroMask: 40,
    portalHeadline: '',
    portalShowContact: true,
    portalShowTel: true,
    portalShowAddress: true,
    portalShowIntro: true,
    portalShowHonors: true,
    portalShowProjects: true,
    portalShowServices: true,
    portalShowHonorsTitle: true,
    portalHonorsTitle: '',
    portalShowProjectsTitle: true,
    portalProjectsTitle: '',
    portalShowServicesTitle: true,
    portalServicesTitle: '',
    portalShowStaffTitle: true,
    portalStaffTitle: '',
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
const ElButton = defineComponent({
  name: 'ElButton',
  template: `<button class="el-button"><slot /></button>`,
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
      'el-button': ElButton,
      'el-switch': ElSwitch,
      'el-input': ElInput,
      'el-slider': ElSlider,
      UploadField: UploadFieldStub,
    },
  },
}

const previewCompany = {
  fullName: '廊坊市朗汇机电设备有限公司',
  shortName: '朗汇机电',
  logo: '/uploads/t/101/logo.png',
  tel: '0316-8023950',
  address: '廊坊市广阳区紫金城商住楼',
}

async function flush() {
  await Promise.resolve()
  await nextTick()
}

function switches(w: any): any[] {
  return w.findAll('.show-row .el-switch')
}

function titleSwitches(w: any): any[] {
  return w.findAll('.title-row .el-switch')
}

function defaultPayload(): Record<string, any> {
  return {
    portalHero: '',
    portalHeroMask: 40,
    portalHeadline: '',
    portalShowTel: true,
    portalShowAddress: true,
    portalShowIntro: true,
    portalShowHonors: true,
    portalShowProjects: true,
    portalShowServices: true,
    portalShowHonorsTitle: true,
    portalHonorsTitle: '',
    portalShowProjectsTitle: true,
    portalProjectsTitle: '',
    portalShowServicesTitle: true,
    portalServicesTitle: '',
    portalShowStaffTitle: true,
    portalStaffTitle: '',
    portalShowProjectCategories: false,
    portalShowCategories: false,
    portalShowCategoriesTitle: true,
    portalCategoriesTitle: '',
    portalOrder: ['intro', 'honors', 'projects', 'services', 'staff', 'categories'],
  }
}

function srcdoc(w: any): string {
  return w.find('iframe.pv-frame').attributes('srcdoc') || ''
}

function blockOrder(html: string): string[] {
  return ['cc-profile', 'cc-honors', 'cc-projects', 'cc-services', 'cc-staff', 'cc-categories']
    .filter((c) => html.includes(`class="${c}"`))
    .sort((a, b) => html.indexOf(`class="${a}"`) - html.indexOf(`class="${b}"`))
}

describe('content/PortalFaceConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    bp.isPhone.value = false
    mocks.getHomeLayout.mockResolvedValue({
      portalHero: '',
      portalHeroMask: 40,
      portalHeadline: '',
      portalShowContact: true,
      portalShowTel: true,
      portalShowAddress: true,
      portalShowIntro: true,
      portalShowHonors: true,
      portalShowProjects: true,
      portalShowServices: true,
      portalShowHonorsTitle: true,
      portalHonorsTitle: '',
      portalShowProjectsTitle: true,
      portalProjectsTitle: '',
      portalShowServicesTitle: true,
      portalServicesTitle: '',
      portalShowStaffTitle: true,
      portalStaffTitle: '',
      portalShowProjectCategories: false,
      portalShowCategories: false,
      portalShowCategoriesTitle: true,
      portalCategoriesTitle: '',
    })
  })

  it('缺省回显与升级前一致，375px 真实预览按默认六块顺序与企业信息渲染', async () => {
    const w = mount(PortalFaceConfig, {
      ...mountOpts,
      props: { company: previewCompany, companyName: '朗汇机电' },
    })
    await flush()
    expect((w.vm as any).dirty).toBe(false)
    const html = srcdoc(w)
    expect(w.find('iframe.pv-frame').exists()).toBe(true)
    expect(html).not.toContain('class="cc-face-banner"')
    expect(html).toContain('<div class="cc-fullname">廊坊市朗汇机电设备有限公司</div>')
    expect(html).not.toContain('class="cc-headline"')
    expect(html).toContain('0316-8023950')
    expect(html).toContain('廊坊市广阳区紫金城商住楼')
    expect(blockOrder(html)).toEqual(['cc-profile', 'cc-honors', 'cc-projects', 'cc-services', 'cc-staff'])
    expect(html).toContain('<div class="cc-block-title">资质荣誉</div>')
    expect(html).toContain('<div class="cc-block-title">精选案例</div>')
    expect(html).toContain('<div class="cc-block-title">业务服务</div>')
    expect(html).toContain('<div class="cc-block-title">员工名片墙</div>')
    expect(html).not.toContain('class="cc-categories"')
    expect(html).not.toContain('<div class="cc-cat-chips">')
    expect(w.findAll('.show-switches .show-label').map((s) => s.text())).toEqual([
      '联系电话', '企业地址', '企业视频与简介', '资质荣誉', '精选案例', '业务服务',
      '精选案例分类胶囊', '业绩分类导航',
    ])
    expect(w.findAll('.title-row .show-label').map((s) => s.text())).toEqual([
      '资质荣誉', '精选案例', '业务服务', '员工名片墙', '业绩分类导航',
    ])
    expect(switches(w).map((s) => s.attributes('data-on'))).toEqual([
      'true', 'true', 'true', 'true', 'true', 'true', 'false', 'false',
    ])
    expect(titleSwitches(w).every((s) => s.attributes('data-on') === 'true')).toBe(true)
    w.unmount()
  })

  it('头图、遮罩、标语、八个开关与板块顺序均回填并驱动实时预览；保存只提交本页二十三项', async () => {
    mocks.getHomeLayout.mockResolvedValue({
      portalHero: '/uploads/t/1/portal/hero.jpg',
      portalHeroMask: 60,
      portalHeadline: '专注车间除尘 20 年',
      portalShowTel: false,
      portalShowAddress: false,
      portalShowIntro: true,
      portalShowHonors: false,
      portalShowProjects: false,
      portalShowServices: true,
      portalShowHonorsTitle: false,
      portalHonorsTitle: '',
      portalShowProjectsTitle: true,
      portalProjectsTitle: '工程案例',
      portalShowServicesTitle: true,
      portalServicesTitle: '',
      portalShowStaffTitle: true,
      portalStaffTitle: '我们的团队',
      portalShowCategories: true,
      portalOrder: ['projects', 'honors', 'intro', 'services', 'staff', 'categories'],
    })
    const w = mount(PortalFaceConfig, { ...mountOpts, props: { company: previewCompany } })
    await flush()
    const html = srcdoc(w)
    expect(html).toContain('<div class="cc-face-banner">')
    expect(html).toContain('rgba(0,0,0,0.60)')
    // 头图只加不替：预览里 LOGO、企业全称与标语仍完整显示，不会因配置头图而消失
    expect(html).toContain('<img class="cc-logo" src="/uploads/t/101/logo.png"')
    expect(html).toContain('<div class="cc-fullname">廊坊市朗汇机电设备有限公司</div>')
    expect(html).toContain('<div class="cc-headline">专注车间除尘 20 年</div>')
    expect(html).not.toContain('联系电话')
    expect(html).not.toContain('企业地址')
    // 与真机同序：隐藏块不输出 DOM、不占位
    expect(blockOrder(html)).toEqual(['cc-profile', 'cc-services', 'cc-staff', 'cc-categories'])
    expect(html).toContain('<div class="cc-block-title">业务服务</div>')
    expect(html).toContain('<div class="cc-block-title">我们的团队</div>')
    expect(w.findAll('.order-row .order-label').map((r) => r.text())).toEqual([
      '精选案例', '资质荣誉', '企业视频与简介', '业务服务', '员工名片墙', '业绩分类导航',
    ])
    expect(switches(w).map((s: any) => s.attributes('data-on'))).toEqual([
      'false', 'false', 'true', 'false', 'false', 'true', 'false', 'true',
    ])
    expect(titleSwitches(w).map((s: any) => s.attributes('data-on'))).toEqual([
      'false', 'true', 'true', 'true', 'true',
    ])

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledTimes(1)
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      ...defaultPayload(),
      portalHero: '/uploads/t/1/portal/hero.jpg',
      portalHeroMask: 60,
      portalHeadline: '专注车间除尘 20 年',
      portalShowTel: false,
      portalShowAddress: false,
      portalShowHonors: false,
      portalShowProjects: false,
      portalShowServices: true,
      portalShowHonorsTitle: false,
      portalProjectsTitle: '工程案例',
      portalStaffTitle: '我们的团队',
      portalShowCategories: true,
      portalOrder: ['projects', 'honors', 'intro', 'services', 'staff', 'categories'],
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
    expect(srcdoc(w)).toContain('<div class="cc-headline">让每一次商务相遇都有回响</div>')

    await w.find('.set-hero').trigger('click')
    await flush()
    expect(w.find('input.el-slider').exists()).toBe(true)
    await w.find('input.el-slider').setValue('25')
    await flush()
    expect(srcdoc(w)).toContain('rgba(0,0,0,0.25)')

    await w.find('.clear-hero').trigger('click')
    await flush()
    expect(w.find('input.el-slider').exists()).toBe(false)
    expect(srcdoc(w)).not.toContain('class="cc-face-banner"')

    await headline.setValue('')
    await flush()
    expect(srcdoc(w)).not.toContain('class="cc-headline"')

    // 「企业视频与简介」属可排序板块，隐藏后预览按真实 DOM 收起该块
    await switches(w)[2].trigger('click')
    expect(srcdoc(w)).not.toContain('class="cc-profile"')
    expect(blockOrder(srcdoc(w))).toHaveLength(4) // honors / projects / services / staff（categories 默认关）
    w.unmount()
  })

  it('0127：精选案例与业务服务各自独立显隐与排序，隐藏任一个不联动另一个', async () => {
    const w = mount(PortalFaceConfig, mountOpts)
    await flush()
    await switches(w)[4].trigger('click')
    await flush()
    expect(blockOrder(srcdoc(w))).toEqual(['cc-profile', 'cc-honors', 'cc-services', 'cc-staff'])
    expect(switches(w).map((s: any) => s.attributes('data-on'))).toEqual([
      'true', 'true', 'true', 'true', 'false', 'true', 'false', 'false',
    ])

    // 把「业务服务」提到「精选案例」前面，两块可分别调序
    await w.findAll('.order-row')[3].findAll('.order-move')[0].trigger('click')
    await flush()
    expect(w.findAll('.order-row .order-label').map((r) => r.text())).toEqual([
      '企业视频与简介', '资质荣誉', '业务服务', '精选案例', '员工名片墙', '业绩分类导航',
    ])
    expect(blockOrder(srcdoc(w))).toEqual(['cc-profile', 'cc-honors', 'cc-services', 'cc-staff'])

    await (w.vm as any).save()
    await flush()
    const payload = mocks.saveHomeLayout.mock.calls[0][0]
    expect(payload.portalShowProjects).toBe(false)
    expect(payload.portalShowServices).toBe(true)
    expect(payload.portalOrder).toEqual(['intro', 'honors', 'services', 'projects', 'staff', 'categories'])
    expect(payload.portalShowShowcase).toBeUndefined()
    w.unmount()
  })

  it('0128：联系电话与企业地址独立开关、四块标题改名与隐藏均驱动实时预览，保存二十三项', async () => {
    const w = mount(PortalFaceConfig, { ...mountOpts, props: { company: previewCompany } })
    await flush()
    // 只关联系电话，企业地址照常显示在预览里
    await switches(w)[0].trigger('click')
    await flush()
    expect(srcdoc(w)).not.toContain('联系电话')
    expect(srcdoc(w)).not.toContain('0316-8023950')
    expect(srcdoc(w)).toContain('企业地址')
    expect(srcdoc(w)).toContain('廊坊市广阳区紫金城商住楼')

    // 隐藏业务服务标题：服务白卡内容仍在，只收标题
    await titleSwitches(w)[2].trigger('click')
    await flush()
    expect(srcdoc(w)).not.toContain('<div class="cc-block-title">业务服务</div>')
    expect(srcdoc(w)).toContain('class="cc-service-grid"')

    // 精选案例标题改名，实时预览同步
    const titleInputs = w.findAll('.title-row input.el-input')
    await titleInputs[1].setValue('重点工程')
    await flush()
    expect(srcdoc(w)).toContain('<div class="cc-block-title">重点工程</div>')
    expect(srcdoc(w)).not.toContain('<div class="cc-block-title">精选案例</div>')

    await (w.vm as any).save()
    await flush()
    const payload = mocks.saveHomeLayout.mock.calls[0][0]
    expect(payload).toEqual({
      ...defaultPayload(),
      portalShowTel: false,
      portalShowServicesTitle: false,
      portalProjectsTitle: '重点工程',
    })
    expect(payload.portalShowContact).toBeUndefined()
    w.unmount()
  })

  it('0128：旧后端只返回 portalShowContact 时两颗联系开关同步回落', async () => {
    mocks.getHomeLayout.mockResolvedValue({
      portalHero: '',
      portalHeroMask: 40,
      portalHeadline: '',
      portalShowContact: false,
      portalShowIntro: true,
      portalShowHonors: true,
      portalShowProjects: true,
      portalShowServices: true,
    })
    const w = mount(PortalFaceConfig, { ...mountOpts, props: { company: previewCompany } })
    await flush()
    expect(switches(w).map((s: any) => s.attributes('data-on')).slice(0, 2)).toEqual(['false', 'false'])
    expect(srcdoc(w)).not.toContain('联系电话')
    expect(srcdoc(w)).not.toContain('企业地址')
    expect((w.vm as any).dirty).toBe(false)
    w.unmount()
  })

  it('0127 / 0130：三套预设、上下移与恢复默认均驱动实时预览，且只提交精确二十三项', async () => {
    const w = mount(PortalFaceConfig, mountOpts)
    await flush()
    expect(w.find('.order-preset.active').text()).toBe('默认顺序')

    await w.findAll('.order-preset')[1].trigger('click')
    await flush()
    expect(w.findAll('.order-row .order-label').map((r) => r.text())).toEqual([
      '精选案例', '业绩分类导航', '资质荣誉', '企业视频与简介', '业务服务', '员工名片墙',
    ])
    expect(blockOrder(srcdoc(w))).toEqual(['cc-projects', 'cc-honors', 'cc-profile', 'cc-services', 'cc-staff'])
    expect(w.find('.order-preset.active').text()).toBe('案例优先')
    expect((w.vm as any).dirty).toBe(true)

    // 首行上移禁用，末行下移禁用；把「员工名片墙」上移一格
    expect(w.findAll('.order-move')[0].attributes('disabled')).toBeDefined()
    await w.findAll('.order-row')[5].findAll('.order-move')[0].trigger('click')
    await flush()
    expect(w.findAll('.order-row .order-label').map((r) => r.text())).toEqual([
      '精选案例', '业绩分类导航', '资质荣誉', '企业视频与简介', '员工名片墙', '业务服务',
    ])
    expect(w.find('.order-preset.active').exists()).toBe(false)
    expect(blockOrder(srcdoc(w))).toEqual(['cc-projects', 'cc-honors', 'cc-profile', 'cc-staff', 'cc-services'])

    await w.find('.order-reset').trigger('click')
    await flush()
    expect(w.find('.order-preset.active').text()).toBe('默认顺序')
    expect((w.vm as any).dirty).toBe(false)

    await w.findAll('.order-preset')[2].trigger('click')
    await flush()
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      ...defaultPayload(),
      portalOrder: ['staff', 'projects', 'services', 'categories', 'honors', 'intro'],
    })
    w.unmount()
  })

  it('0127 / 0130：接口返回脏顺序时回落默认六键，旧四键旧值原位展开且不把旧值提交回后端', async () => {
    mocks.getHomeLayout.mockResolvedValue({
      portalHero: '',
      portalHeroMask: 40,
      portalHeadline: '',
      portalShowContact: true,
      portalShowIntro: true,
      portalShowHonors: true,
      portalShowProjects: true,
      portalShowServices: true,
      portalOrder: ['intro', 'intro'],
    })
    const w = mount(PortalFaceConfig, mountOpts)
    await flush()
    expect(w.findAll('.order-row .order-label').map((r) => r.text())).toEqual([
      '企业视频与简介', '资质荣誉', '精选案例', '业务服务', '员工名片墙', '业绩分类导航',
    ])
    expect((w.vm as any).dirty).toBe(false)
    w.unmount()

    mocks.getHomeLayout.mockResolvedValue({
      ...mocks.getHomeLayout.getMockImplementation()!(),
      portalOrder: ['showcase', 'honors', 'intro', 'staff'],
    })
    const w2 = mount(PortalFaceConfig, mountOpts)
    await flush()
    expect(w2.findAll('.order-row .order-label').map((r) => r.text())).toEqual([
      '精选案例', '业务服务', '资质荣誉', '企业视频与简介', '员工名片墙', '业绩分类导航',
    ])
    expect((w2.vm as any).dirty).toBe(false)
    w2.unmount()
  })

  it('0130：精选案例分类胶囊与独立业绩分类导航各自独立、默认关闭，开启后预览同显隐并支持导航标题改名', async () => {
    const w = mount(PortalFaceConfig, { ...mountOpts, props: { company: previewCompany } })
    await flush()
    // 方案 1 单独开启：案例卡内出现分类胶囊，独立板块不出现
    await switches(w)[6].trigger('click')
    await flush()
    expect(srcdoc(w)).toContain('<div class="cc-cat-chips">')
    expect(srcdoc(w)).not.toContain('class="cc-categories"')
    // 方案 2 单独开启：独立板块出现，且默认标题「业绩分类」；两开关互不联动
    await switches(w)[7].trigger('click')
    await flush()
    expect(srcdoc(w)).toContain('class="cc-categories"')
    expect(srcdoc(w)).toContain('<div class="cc-block-title">业绩分类</div>')
    expect(switches(w).map((s: any) => s.attributes('data-on')).slice(6)).toEqual(['true', 'true'])
    // 导航标题改名与隐藏
    const titleInputs = w.findAll('.title-row input.el-input')
    await titleInputs[4].setValue('按业务找案例')
    await flush()
    expect(srcdoc(w)).toContain('<div class="cc-block-title">按业务找案例</div>')
    await titleSwitches(w)[4].trigger('click')
    await flush()
    expect(srcdoc(w)).not.toContain('<div class="cc-block-title">按业务找案例</div>')
    expect(srcdoc(w)).toContain('class="cc-categories"')

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      ...defaultPayload(),
      portalShowProjectCategories: true,
      portalShowCategories: true,
      portalShowCategoriesTitle: false,
      portalCategoriesTitle: '按业务找案例',
    })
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

  it('0129：实时预览按「内容与展示」同款贴右侧吸顶，手机端改全屏浮层按需打开', async () => {
    const w = mount(PortalFaceConfig, { ...mountOpts, props: { company: previewCompany } })
    await flush()
    expect(w.find('.face-workbench').exists()).toBe(true)
    expect(w.find('.face-form-col').exists()).toBe(true)
    expect(w.find('.face-form-col form').exists()).toBe(true)
    // 预览位于表单右侧的独立 aside，不再堆在表单下方
    expect(w.find('.face-workbench > aside.pv-pane').exists()).toBe(true)
    expect(w.find('aside.pv-pane iframe.pv-frame').exists()).toBe(true)
    expect(w.find('.pv-phone-bar').exists()).toBe(false)
    expect(srcdoc(w)).toContain('cc-fullname')
    w.unmount()

    bp.isPhone.value = true
    const m = mount(PortalFaceConfig, { ...mountOpts, props: { company: previewCompany } })
    await flush()
    expect(m.find('.pv-phone-bar').exists()).toBe(true)
    expect(m.find('.pv-pane').exists()).toBe(false)
    const open = m.findAll('.pv-phone-bar .el-button').find((b: any) => b.text() === '实时预览')
    expect(open).toBeDefined()
    await open!.trigger('click')
    await flush()
    expect(m.find('.pv-pane.pv-overlay').exists()).toBe(true)
    const close = m.findAll('.pv-pane .el-button').find((b: any) => b.text() === '关闭预览')
    expect(close).toBeDefined()
    await close!.trigger('click')
    await flush()
    expect(m.find('.pv-pane').exists()).toBe(false)
    m.unmount()

    // 吸顶口径与「内容与展示」逐项对齐，且父级卡片放开 overflow
    const faceSrc = readFileSync(resolve(__dirname, './PortalFaceConfig.vue'), 'utf8')
    expect(faceSrc).toMatch(/\.pv-pane\s*\{[^}]*position:\s*sticky;/)
    expect(faceSrc).toMatch(/\.pv-pane\s*\{[^}]*top:\s*calc\(var\(--tabs-bar-h,\s*45px\)\s*-\s*16px\s*\+\s*8px\);/)
    expect(faceSrc).toMatch(/\.pv-pane\s*\{[^}]*max-height:\s*calc\(100vh - 150px\);/)
    expect(faceSrc).toMatch(/\.pv-pane\s*\{[^}]*overflow-y:\s*auto;/)
    expect(faceSrc).toMatch(/@media \(max-width: 1179px\)[\s\S]*?\.pv-pane\s*\{[^}]*position:\s*static;[^}]*max-height:\s*none;[^}]*overflow:\s*visible;/)
    const orgSrc = readFileSync(resolve(__dirname, './MpOrgIdentity.vue'), 'utf8')
    expect(orgSrc).toMatch(/\.el-card\s*\{[^}]*overflow:\s*visible;/)
    expect(orgSrc).toMatch(/\.el-card :deep\(\.el-card__body\)\s*\{[^}]*overflow:\s*visible;/)
  })
})
