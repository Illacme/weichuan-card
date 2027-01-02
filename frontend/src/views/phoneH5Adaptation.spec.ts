import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// P2 全 15 页 H5 手机适配：小程序设置簇 + 消息通知簇 + 公司信息 / 公司简介 /
// CDN 刷新 / 行业运营 / 系统设置逐页接 isPhone，由 useBreakpoint 的 isPhone
// 显式驱动 .phone-mode 结构适配（不只靠全局 @media 兜底）。
const bp = vi.hoisted(() => ({ isPhone: null as any }))
vi.mock('@/composables/useBreakpoint', async () => {
  const { ref } = await import('vue')
  bp.isPhone = ref(false)
  return { useBreakpoint: () => ({ isPhone: bp.isPhone }) }
})

vi.mock('@/api/notify', () => ({ getNotifyHealth: vi.fn(async () => ({ code: 0, data: { channels: [] } })) }))
vi.mock('@/api/wecom', () => ({ testWecomBot: vi.fn() }))
vi.mock('@/api/wecomApp', () => ({ testWecomApp: vi.fn(), getWecomApp: vi.fn() }))
vi.mock('@/api/settings', () => ({ refreshPublicCache: vi.fn(async () => ({ code: 0 })) }))
vi.mock('@/api/storage', () => ({ cdnRefresh: vi.fn(async () => ({ code: 0 })) }))
vi.mock('@/api/storageProfiles', () => ({ listDeliveryProfiles: vi.fn(async () => []) }))
vi.mock('element-plus', () => ({ ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {} }))

const pass = (name: string, cls = '') =>
  defineComponent({
    name,
    template: `<div class="${cls}"><slot /></div>`,
  })

// 子页签桩：各自有独立单测，这里只钉住父级在手机断点下的切换栏与状态块。
// vi.mock 工厂会被提升到顶部，故在工厂内直接建桩，不引用文件级变量。
vi.mock('@/views/content/MpEntry.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'ChildStub', props: ['embedded'], template: '<div class="child-stub"><slot /></div>' }) }
})
vi.mock('@/views/content/HomeLayout.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'ChildStub', props: ['embedded'], template: '<div class="child-stub"><slot /></div>' }) }
})
vi.mock('@/views/content/MpTheme.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'ChildStub', props: ['embedded'], template: '<div class="child-stub"><slot /></div>' }) }
})
vi.mock('@/views/content/PosterTemplate.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'ChildStub', props: ['embedded'], template: '<div class="child-stub"><slot /></div>' }) }
})
vi.mock('@/views/content/ShareMaterials.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'ChildStub', props: ['embedded'], template: '<div class="child-stub"><slot /></div>' }) }
})
vi.mock('@/views/content/MyIndustryPack.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'ChildStub', props: ['embedded'], template: '<div class="child-stub"><slot /></div>' }) }
})
vi.mock('@/views/content/CustomFields.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'ChildStub', props: ['embedded'], template: '<div class="child-stub"><slot /></div>' }) }
})
vi.mock('@/views/content/PortalFaceConfig.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'ChildStub', template: '<div class="child-stub" />' }) }
})
vi.mock('@/views/content/WecomNotify.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'ChildStub', props: ['embedded'], template: '<div class="child-stub"><slot /></div>' }) }
})
vi.mock('@/views/content/WecomApp.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({ name: 'ChildStub', props: ['embedded'], template: '<div class="child-stub"><slot /></div>' }) }
})

import MpSettings from '@/views/content/MpSettings.vue'
import NotifySettings from '@/views/content/NotifySettings.vue'
import CdnRefresh from '@/views/platform/CdnRefresh.vue'
import { createRouter, createMemoryHistory } from 'vue-router'

const Blank = defineComponent({ template: '<div />' })

const stubs = {
  'el-card': pass('ElCard', 'el-card'),
  'el-button': defineComponent({
    name: 'ElButton',
    template: `<button class="el-button" v-bind="$attrs"><slot /></button>`,
    inheritAttrs: true,
  }),
  'el-tabs': defineComponent({
    name: 'ElTabs',
    props: ['modelValue'],
    emits: ['update:modelValue', 'tab-change'],
    setup(_props, { slots }) {
      return () => h('div', { class: 'el-tabs' }, slots.default ? slots.default() : [])
    },
  }),
  'el-tab-pane': defineComponent({
    name: 'ElTabPane',
    props: ['label', 'name', 'lazy'],
    setup(props, { slots }) {
      return () => h('div', { class: 'el-tab-pane', 'data-name': props.name }, slots.default ? slots.default() : [])
    },
  }),
  'el-alert': defineComponent({
    name: 'ElAlert',
    props: ['type', 'title', 'closable'],
    template: `<div class="el-alert"><span class="el-alert__title">{{ title }}</span><slot /></div>`,
  }),
  'el-tag': pass('ElTag', 'el-tag'),
  'el-input': defineComponent({
    name: 'ElInput',
    props: ['modelValue', 'type', 'rows', 'placeholder'],
    emits: ['update:modelValue'],
    template: `<textarea class="el-input" :value="modelValue"
      @input="$emit('update:modelValue', $event.target.value)" />`,
  }),
}

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf-8')

const PAGES: { file: string; css: string[] }[] = [
  {
    file: 'src/views/content/MpSettings.vue',
    css: ['.phone-mode .tabs-bar {', '.phone-mode .tab-actions .el-button {', '左右滑动切换页签'],
  },
  {
    file: 'src/views/content/NotifySettings.vue',
    css: ['.phone-mode .health-grid {', '.phone-mode .health-row {', '.phone-mode .health-link {'],
  },
  {
    file: 'src/views/content/WecomApp.vue',
    css: [
      '.phone-mode .wa-map-grid {',
      '.phone-mode .wa-map-row {',
      '.phone-mode .wa-test-input {',
      '.phone-mode .wa-provider-group {',
    ],
  },
  {
    file: 'src/views/content/WecomNotify.vue',
    css: ['.phone-mode .wecom-foot .el-button {', '.phone-mode .wecom-switch-tip {'],
  },
  {
    file: 'src/views/content/HomeLayout.vue',
    css: ['.phone-mode .pv-pane.pv-overlay {', 'pv-phone-bar', 'previewOpen'],
  },
  {
    file: 'src/views/content/MpTheme.vue',
    css: ['.phone-mode .preview-pane.pv-overlay {', 'phone-preview-bar', 'previewOpen'],
  },
  {
    file: 'src/views/content/PosterTemplate.vue',
    css: ['.phone-mode .pt-radios {', '.phone-mode .pt-tip {'],
  },
  {
    file: 'src/views/content/MyIndustryPack.vue',
    css: ['.phone-mode .info-row {', '.phone-mode .info-label {'],
  },
  {
    file: 'src/views/content/MpEntry.vue',
    css: ['.phone-mode .el-radio-group {', '.phone-mode .field-tip.inline {'],
  },
  {
    file: 'src/views/content/CustomFields.vue',
    css: ['.phone-mode .field-row {', '.phone-mode .field-ops .el-button {', '.phone-mode .values-form {'],
  },
  {
    file: 'src/views/content/CompanyInfo.vue',
    css: ['.phone-mode .el-form {', '.phone-mode .field-tip {'],
  },
  {
    file: 'src/views/content/CompanyProfile.vue',
    css: ['.phone-mode .channels-guide {', '.phone-mode .channels-guide-row {', '.phone-mode .el-form {'],
  },
  {
    file: 'src/views/platform/CdnRefresh.vue',
    css: ['.phone-mode .actions .el-button {', '.phone-mode .refresh-links a {'],
  },
  {
    file: 'src/views/platform/IndustryHub.vue',
    css: ['.phone-mode .tabs-bar .tabs {', '.phone-mode .tab {'],
  },
  {
    file: 'src/views/platform/Settings.vue',
    css: [
      '.phone-mode .bar-actions .el-button {',
      '.phone-mode .module-pill {',
      '.phone-mode .group-card :deep(.el-card__header) {',
    ],
  },
]

describe('P2 H5 手机适配（15 页 isPhone + .phone-mode）', () => {
  beforeEach(() => {
    bp.isPhone.value = false
  })

  it('15 页全部接 useBreakpoint / isPhone / .phone-mode 并有各自手机布局规则', () => {
    for (const p of PAGES) {
      const s = src(p.file)
      expect(s, `${p.file} 未引入 useBreakpoint`).toContain("import { useBreakpoint } from '@/composables/useBreakpoint'")
      expect(s, `${p.file} 未定义 isPhone`).toContain('const { isPhone } = useBreakpoint()')
      expect(s, `${p.file} 根节点未挂 .phone-mode`).toContain(":class=\"{ 'phone-mode': isPhone }\"")
      for (const needle of p.css) {
        expect(s, `${p.file} 缺少手机规则 ${needle}`).toContain(needle)
      }
    }
  })

  it('全局 responsive.css 提供横滑页签与单选换行的 .phone-mode 公共规则', () => {
    const css = src('src/styles/responsive.css')
    expect(css).toMatch(/\.phone-mode \.tabs-bar \.tabs\s*\{[^}]*overflow-x:\s*auto/s)
    expect(css).toMatch(/\.phone-mode \.tabs-bar \.tab\s*\{[^}]*white-space:\s*nowrap/s)
    expect(css).toMatch(/\.phone-mode \.el-radio-group\s*\{[^}]*flex-wrap:\s*wrap/s)
  })

  it('小程序设置页：手机端出现横滑提示与 phone-mode，桌面端不渲染', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/content/mp-settings', component: Blank }] })
    await router.push('/content/mp-settings')
    await router.isReady()
    const w = mount(MpSettings, { global: { plugins: [router], stubs } })
    expect(w.find('.mp-settings').classes()).not.toContain('phone-mode')
    expect(w.find('.phone-tabs-hint').exists()).toBe(false)

    bp.isPhone.value = true
    const p = mount(MpSettings, { global: { plugins: [router], stubs } })
    expect(p.find('.mp-settings').classes()).toContain('phone-mode')
    expect(p.find('.phone-tabs-hint').text()).toBe('左右滑动切换页签')
  })

  it('消息通知页：手机端状态块单列 phone-mode，桌面端不挂类', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/content/notify', component: Blank }] })
    await router.push('/content/notify')
    await router.isReady()
    const w = mount(NotifySettings, { global: { plugins: [router], stubs } })
    expect(w.find('.notify-settings').classes()).not.toContain('phone-mode')

    bp.isPhone.value = true
    const p = mount(NotifySettings, { global: { plugins: [router], stubs } })
    expect(p.find('.notify-settings').classes()).toContain('phone-mode')
  })

  it('CDN 刷新页：手机端挂 phone-mode 让提交按钮全宽，桌面端不挂类', () => {
    const w = mount(CdnRefresh, { global: { stubs } })
    expect(w.find('.el-card').classes()).not.toContain('phone-mode')

    bp.isPhone.value = true
    const p = mount(CdnRefresh, { global: { stubs } })
    expect(p.find('.el-card').classes()).toContain('phone-mode')
  })
})
