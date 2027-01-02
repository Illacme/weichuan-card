import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick, defineComponent, h, provide, inject, computed } from 'vue'
import { createRouter, createMemoryHistory } from 'vue-router'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import MpSettings from './MpSettings.vue'
import MpEntry from './MpEntry.vue'
import HomeLayout from './HomeLayout.vue'
import MpTheme from './MpTheme.vue'
import MyIndustryPack from './MyIndustryPack.vue'
import CustomFields from './CustomFields.vue'
import { routes } from '@/router'
import { ElMessageBox } from 'element-plus'

// 「小程序设置」= 一个菜单项 + 五个页签（访客先看到谁 / 名片页面样式 / 整体风格 /
// 我的行业包 / 自定义字段）。
//
// 拆开时客户得自己猜「首页布局」其实也是小程序的事，合并后菜单少一项、名字变成
// 客户语言。但合并有一个真风险：两页是**两个接口**，页签若同时挂载，进页面就会
// 多打一个请求（企业管理员第一次进这页会看到两个 loading、两次可能失败的提示）。
// 所以这里的核心用例是「未激活的页签不挂载」——它对应 el-tab-pane 的 lazy，
// 漏了这个属性，页面照样能用，只是白打一次接口，靠人眼看是看不出来的。
const mpMocks = vi.hoisted(() => ({
  getMpEntry: vi.fn(),
  saveMpEntry: vi.fn(async (_p: any) => ({ code: 0 })),
  searchEntryStaff: vi.fn(async (_k: string) => []),
}))
const contentMocks = vi.hoisted(() => ({
  getHomeLayout: vi.fn(),
  saveHomeLayout: vi.fn(async (_p: any) => ({ code: 0 })),
  getCompanyInfo: vi.fn(async (): Promise<any> => ({
    fullName: '廊坊市朗汇机电设备有限公司',
    shortName: '朗汇机电',
    mpOrgTagline: '',
    address: '',
    tel: '',
    logo: '',
    portalIndustry: '',
    portalTagline: '',
    portalAddress: '',
  })),
  saveCompanyInfo: vi.fn(async (_p: any) => ({ code: 0 })),
  getPosterTemplate: vi.fn(),
  savePosterTemplate: vi.fn(async (_p: any) => ({ layout: {}, configured: true })),
  resetPosterTemplate: vi.fn(async () => ({ layout: {}, configured: false })),
}))
const settingsMocks = vi.hoisted(() => ({
  refreshPublicCache: vi.fn(async () => ({ code: 0, data: { cacheVersion: 2 } })),
}))
const packMocks = vi.hoisted(() => ({
  getMyIndustryPack: vi.fn(),
  getMyIndustryPackHistory: vi.fn(),
}))
const fieldsMocks = vi.hoisted(() => ({
  listFields: vi.fn(async () => [] as any[]),
  getFieldValues: vi.fn(async () => ({}) as Record<string, any>),
  saveFieldValues: vi.fn(async () => ({ saved: 1 })),
  createField: vi.fn(async () => ({})),
  updateField: vi.fn(async () => ({})),
  deleteField: vi.fn(async () => ({})),
}))
const empApiMocks = vi.hoisted(() => ({ listEmployees: vi.fn(async () => ({ list: [] })) }))
const authState = vi.hoisted(() => ({ isPlatform: false }))

vi.mock('@/api/mpEntry', () => mpMocks)
vi.mock('@/api/content', () => contentMocks)
vi.mock('@/api/settings', () => settingsMocks)
vi.mock('@/api/industryPacks', () => packMocks)
vi.mock('@/api/fields', () => fieldsMocks)
vi.mock('@/api/employees', () => empApiMocks)
vi.mock('@/api/audit', () => ({ ACTION_LABELS: {} }))
vi.mock('@/store/auth', () => ({ useAuthStore: () => authState }))
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  ElMessageBox: { confirm: vi.fn(async () => 'confirm') },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {}, Plus: {} }))

const wallCfg = {
  mode: 'portal',
  staffId: 0,
  effectiveMode: 'portal',
  staffName: '',
  staffTitle: '',
  staffAvatar: '',
  staffStatus: '',
  staffMissing: false,
}

// ── 两套子页面的桩（合并自 MpEntry.spec / HomeLayout.spec） ──────────────
const ElCard = defineComponent({ name: 'ElCard', template: `<div class="el-card"><slot /></div>` })
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['type', 'loading', 'icon', 'link'],
  template: `<button class="el-button" v-bind="$attrs"><slot /></button>`,
  inheritAttrs: true,
})
const ElForm = defineComponent({ name: 'ElForm', template: `<form class="el-form"><slot /></form>` })
const ElFormItem = defineComponent({
  name: 'ElFormItem',
  props: ['label'],
  template: `<div class="el-form-item"><label>{{ label }}</label><slot /></div>`,
})
const ElDivider = defineComponent({
  name: 'ElDivider',
  props: ['contentPosition'],
  template: `<div class="el-divider"><slot /></div>`,
})
const ElTag = defineComponent({ name: 'ElTag', template: `<span class="el-tag"><slot /></span>` })
const ElAlert = defineComponent({
  name: 'ElAlert',
  props: ['type', 'title', 'closable', 'showIcon'],
  template: `<div class="el-alert" :data-type="type">
    <div class="alert-title">{{ title }}</div><slot name="title" /><slot />
  </div>`,
})
const ElRadioGroup = defineComponent({
  name: 'ElRadioGroup',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  setup(_props, { slots, emit }) {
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
      h(
        'button',
        { class: 'el-radio', onClick: () => group && group.select(props.value ?? props.label) },
        slots.default ? slots.default() : []
      )
  },
})
const ElSlider = defineComponent({
  name: 'ElSlider',
  props: ['modelValue', 'min', 'max', 'step'],
  emits: ['update:modelValue'],
  template: `<input class="el-slider" type="range" :value="modelValue"
    @input="$emit('update:modelValue', Number($event.target.value))" />`,
  inheritAttrs: true,
})
const ElSelect = defineComponent({
  name: 'ElSelect',
  props: ['modelValue', 'filterable', 'remote', 'clearable', 'remoteMethod', 'loading', 'placeholder'],
  emits: ['update:modelValue'],
  template: `<select class="el-select"><slot /></select>`,
})
const ElOption = defineComponent({
  name: 'ElOption',
  props: ['label', 'value'],
  template: `<option class="el-option" :value="value">{{ label }}</option>`,
})
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'type', 'maxlength', 'placeholder'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :data-type="type" :value="modelValue"
    @input="$emit('update:modelValue', $event.target.value)" />`,
  inheritAttrs: true,
})
const ElDialog = defineComponent({
  name: 'ElDialog',
  props: ['modelValue', 'title'],
  template: `<div v-if="modelValue" class="el-dialog"><slot /><slot name="footer" /></div>`,
})
const UploadField = defineComponent({
  name: 'UploadField',
  props: ['modelValue', 'multiple', 'libraryType', 'tip'],
  emits: ['update:modelValue'],
  template: `<button class="upload-field" @click="$emit('update:modelValue', '/uploads/bg.jpg')">
    {{ modelValue }}</button>`,
})
const ImageViewer = defineComponent({
  name: 'ImageViewer',
  props: ['urlList'],
  emits: ['close'],
  template: `<div class="image-viewer" @click="$emit('close')">{{ urlList[0] }}</div>`,
})

// el-tabs / el-tab-pane：复刻「lazy = 首次激活才渲染，之后保留」。
// 桩必须严格按 lazy 语义走，否则「漏写 lazy」这条缺陷会被桩吞掉（桩替代码兜底了）。
// lazy 必须声明成 Boolean：模板里裸写 `lazy` 在没声明类型的桩上是空字符串（假值），
// 桩会退化成「全都渲染」，缺陷就测不出来了。
const ElTabs = defineComponent({
  name: 'ElTabs',
  props: ['modelValue'],
  emits: ['update:modelValue', 'tab-change'],
  setup(props, { slots }) {
    provide('tabsActive', computed(() => props.modelValue))
    return () => h('div', { class: 'el-tabs' }, slots.default ? slots.default() : [])
  },
})
const ElTabPane = defineComponent({
  name: 'ElTabPane',
  props: { label: String, name: String, lazy: Boolean },
  setup(props, { slots }) {
    const active = inject<any>('tabsActive')
    let seen = false
    return () => {
      const isActive = active?.value === props.name
      if (isActive) seen = true
      if (!isActive && props.lazy && !seen) return null
      return h(
        'div',
        { class: 'el-tab-pane', 'data-name': props.name, 'data-active': String(isActive) },
        slots.default ? slots.default() : []
      )
    }
  },
})

// 内嵌的 HomeLayout 新增两个数量输入框：这里只渲染不交互，给个桩消除 unresolved 警告。
const ElInputNumber = defineComponent({
  name: 'ElInputNumber',
  props: ['modelValue', 'min', 'max', 'step'],
  template: `<input class="el-input-number" type="number" :value="modelValue" />`,
})

// 0050 两个名称开关：必须注册，否则 Vue 只会 warn「Failed to resolve component」，
// v-model 静默失效、保存永远是 false，测试却全绿。
const ElSwitch = defineComponent({
  name: 'ElSwitch',
  props: ['modelValue', 'activeText', 'inactiveText'],
  emits: ['update:modelValue'],
  template: `<button class="el-switch" :data-on="String(!!modelValue)"
    @click="$emit('update:modelValue', !modelValue)">{{ modelValue ? activeText : inactiveText }}</button>`,
})

const mountOpts = {
  global: {
    stubs: {
      'el-card': ElCard,
      'el-button': ElButton,
      'el-form': ElForm,
      'el-form-item': ElFormItem,
      'el-divider': ElDivider,
      'el-tag': ElTag,
      'el-alert': ElAlert,
      'el-radio-group': ElRadioGroup,
      'el-radio': ElRadio,
      'el-slider': ElSlider,
      'el-input-number': ElInputNumber,
      'el-switch': ElSwitch,
      'el-select': ElSelect,
      'el-option': ElOption,
      'el-input': ElInput,
      'el-dialog': ElDialog,
      'el-tabs': ElTabs,
      'el-tab-pane': ElTabPane,
      UploadField,
      ImageViewer,
    },
    directives: { loading: {} },
  },
}

const Blank = defineComponent({ template: `<div />` })

async function flush() {
  await nextTick()
  await nextTick()
  await nextTick()
}

async function mountPage(query = '') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/content/mp-settings', component: Blank }],
  })
  await router.push(`/content/mp-settings${query}`)
  await router.isReady()
  const w = mount(MpSettings, { ...mountOpts, global: { ...mountOpts.global, plugins: [router] } })
  await flush()
  return { w, router }
}

async function pickTab(w: any, name: string) {
  const tabs = w.findComponent({ name: 'ElTabs' })
  tabs.vm.$emit('update:modelValue', name)
  tabs.vm.$emit('tab-change', name)
  await flush()
}

function pane(w: any, name: string) {
  return w.find(`.el-tab-pane[data-name="${name}"]`)
}

describe('content/MpSettings', () => {
  beforeEach(() => {
    mpMocks.getMpEntry.mockReset()
    mpMocks.getMpEntry.mockResolvedValue({ ...wallCfg })
    mpMocks.saveMpEntry.mockClear()
    mpMocks.searchEntryStaff.mockClear()
    contentMocks.getHomeLayout.mockReset()
    contentMocks.getHomeLayout.mockResolvedValue({
      order: ['achievement', 'service'],
      bgImage: '',
      bgMask: 0,
      bgGradientStrength: 100,
      // 首页文字两档位刻意给非缺省值（large 是缺省）：若页面把回显值丢掉、
      // 只提交缺省，断言就会红——用 large 断言则「没接线」也能过。
      companyNameScale: 'small',
      introFontScale: 'hidden',
      // 0053 LOGO 两档同样刻意给非缺省值（medium / center 是缺省）：
      // 回显丢了、或页面忘了提交，断言都会红。
      logoSize: 'large',
      logoAlign: 'right',
      // 0072 留资入口两项同样刻意给非缺省值（true / 0 是缺省）：
      // 回显丢了、或页面忘了提交，下面「保存」那条断言都会红。
      showLeadEntry: false,
      leadPromiseDays: 5,
      coverNameAlign: 'default',
      coverNameFont: 'default',
      coverNameWeight: 'default',
      coverNameStyle: 'default',
      coverNameSize: 'medium',
      styleId: 'default',
      brandColorId: null,
      templateEntitled: true,
      templates: [
        { id: 'default', name: '经典蓝', description: '', advanced: false, previewPrimary: '#1a8cff', previewSoft: '#e8f1fb' },
      ],
    })
    contentMocks.saveHomeLayout.mockClear()
    contentMocks.getPosterTemplate.mockReset()
    contentMocks.getPosterTemplate.mockResolvedValue({
      configured: true,
      layout: {
        template: 'center', textColor: 'light', showAvatar: true, showName: true, showTitle: true,
        showCompany: true, showAddress: true, showPhone: false, showLandline: false, showEmail: false,
        showQr: true, avatarSize: 88, qrSize: 104, customText: '', offsetX: 0, offsetY: 0,
        qrOffsetX: 0, qrOffsetY: 0, dailyDateStyle: 'quiet',
      },
    })
    contentMocks.savePosterTemplate.mockClear()
    contentMocks.savePosterTemplate.mockResolvedValue({
      configured: true,
      layout: {
        template: 'center', textColor: 'light', showAvatar: true, showName: true, showTitle: true,
        showCompany: true, showAddress: true, showPhone: false, showLandline: false, showEmail: false,
        showQr: true, avatarSize: 88, qrSize: 104, customText: '', offsetX: 0, offsetY: 0,
        qrOffsetX: 0, qrOffsetY: 0, dailyDateStyle: 'quiet',
      },
    })
    contentMocks.resetPosterTemplate.mockClear()
    settingsMocks.refreshPublicCache.mockClear()
    settingsMocks.refreshPublicCache.mockResolvedValue({ code: 0, data: { cacheVersion: 2 } })
    authState.isPlatform = false
    packMocks.getMyIndustryPack.mockReset()
    packMocks.getMyIndustryPack.mockResolvedValue({
      code: 0,
      data: {
        companyId: 2, code: 'manufacturing-dealer', version: '1.0.0',
        appliedAt: '2026-12-16T10:00:00Z', outdated: false, offlinePack: false,
        pack: {
          code: 'manufacturing-dealer', name: '制造业经销商', version: '1.0.0',
          styleId: 'default', brandColorId: '', description: '', features: [],
          categories: [],
          content: { introTitle: null, achievementTitle: null, serviceTitle: null, leadEntryTitle: null },
          workflow: { showLeadEntry: null, leadPromiseDays: null },
          assets: { iconKeywords: [] },
          dashboard: { dimensions: [], cards: [] },
        },
      },
    } as any)
    packMocks.getMyIndustryPackHistory.mockReset()
    packMocks.getMyIndustryPackHistory.mockResolvedValue({ code: 0, data: [], total: 0 } as any)
    fieldsMocks.listFields.mockReset()
    fieldsMocks.listFields.mockResolvedValue([])
    fieldsMocks.getFieldValues.mockReset()
    fieldsMocks.getFieldValues.mockResolvedValue({})
    fieldsMocks.saveFieldValues.mockClear()
    fieldsMocks.createField.mockClear()
    fieldsMocks.updateField.mockClear()
    fieldsMocks.deleteField.mockClear()
    empApiMocks.listEmployees.mockClear()
    empApiMocks.listEmployees.mockResolvedValue({ list: [] } as any)
  })

  it('默认进「访客先看到谁」：只拉入口配置，不碰首页布局', async () => {
    const { w } = await mountPage()

    expect(mpMocks.getMpEntry).toHaveBeenCalledTimes(1)
    // 未激活的页签必须不挂载（lazy）：否则企业管理员一进这页就打两个接口
    expect(contentMocks.getHomeLayout).not.toHaveBeenCalled()
    expect(pane(w, 'entry').exists()).toBe(true)
    expect(pane(w, 'appearance').exists()).toBe(false)
  })

  it('两个子页面都按内嵌模式渲染（不重复自己的页面标题）', async () => {
    const { w } = await mountPage()

    expect(w.findComponent(MpEntry).props('embedded')).toBe(true)
    await pickTab(w, 'appearance')
    expect(w.findComponent(HomeLayout).props('embedded')).toBe(true)
  })

  it('切到「名片首页样式」才挂载首页布局，且只拉一次', async () => {
    const { w } = await mountPage()

    await pickTab(w, 'appearance')

    expect(contentMocks.getHomeLayout).toHaveBeenCalledTimes(1)
    expect(pane(w, 'appearance').attributes('data-active')).toBe('true')
    expect(pane(w, 'appearance').text()).toContain('板块顺序')
  })

  it('切走再切回不重复请求（页签已渲染过就保留，不是每次切换都重新拉）', async () => {
    const { w } = await mountPage()
    await pickTab(w, 'appearance')
    await pickTab(w, 'entry')
    await pickTab(w, 'appearance')

    expect(mpMocks.getMpEntry).toHaveBeenCalledTimes(1)
    expect(contentMocks.getHomeLayout).toHaveBeenCalledTimes(1)
  })

  it('?tab=appearance 直接落在首页样式（旧路由 /content/home-layout 重定向的目标）', async () => {
    const { w } = await mountPage('?tab=appearance')

    expect(contentMocks.getHomeLayout).toHaveBeenCalledTimes(1)
    expect(mpMocks.getMpEntry).not.toHaveBeenCalled()
    expect(pane(w, 'entry').exists()).toBe(false)
  })

  it('tab 值不认识时回落第一个页签（旧链接带脏参数不该白屏）', async () => {
    const { w } = await mountPage('?tab=nonsense')

    expect(pane(w, 'entry').exists()).toBe(true)
    expect(mpMocks.getMpEntry).toHaveBeenCalledTimes(1)
    expect(contentMocks.getHomeLayout).not.toHaveBeenCalled()
  })

  it('默认不挂载「我的行业包」页签，也不打企业包接口', async () => {
    const { w } = await mountPage()

    expect(pane(w, 'industry-pack').exists()).toBe(false)
    expect(packMocks.getMyIndustryPack).not.toHaveBeenCalled()
    expect(packMocks.getMyIndustryPackHistory).not.toHaveBeenCalled()
  })

  it('?tab=industry-pack 直接落在只读页签，按内嵌模式渲染并拉一次历史', async () => {
    const { w } = await mountPage('?tab=industry-pack')

    expect(pane(w, 'industry-pack').exists()).toBe(true)
    expect(pane(w, 'industry-pack').attributes('data-active')).toBe('true')
    expect(w.findComponent(MyIndustryPack).props('embedded')).toBe(true)
    expect(packMocks.getMyIndustryPack).toHaveBeenCalledTimes(1)
    expect(packMocks.getMyIndustryPackHistory).toHaveBeenCalledTimes(1)
    expect(mpMocks.getMpEntry).not.toHaveBeenCalled()
  })

  it('「我的行业包」只读页不渲染保存按钮，保留重新加载与刷新缓存', async () => {
    const { w } = await mountPage('?tab=industry-pack')
    const actions = w.find('.tab-actions')
    expect(actions.exists()).toBe(true)
    expect(actions.text()).not.toContain('保存')
    expect(actions.text()).toContain('重新加载')
    expect(actions.text()).toContain('刷新缓存')
  })

  it('平台超管也看得到「我的行业包」页签：按当前企业显示，不按身份拦截', async () => {
    authState.isPlatform = true
    const { w } = await mountPage('?tab=industry-pack')

    expect(pane(w, 'industry-pack').exists()).toBe(true)
    expect(w.findAll('.tab').map((b: any) => b.text())).toContain('我的行业包')
    expect(packMocks.getMyIndustryPack).toHaveBeenCalledTimes(1)
    expect(packMocks.getMyIndustryPackHistory).toHaveBeenCalledTimes(1)
  })

  it('默认不挂载「自定义字段」页签，也不打字段接口', async () => {
    const { w } = await mountPage()

    expect(pane(w, 'custom-fields').exists()).toBe(false)
    expect(fieldsMocks.listFields).not.toHaveBeenCalled()
    expect(fieldsMocks.getFieldValues).not.toHaveBeenCalled()
  })

  it('?tab=custom-fields 直接落在第五页签，内嵌渲染并拉一次字段', async () => {
    const { w } = await mountPage('?tab=custom-fields')

    expect(pane(w, 'custom-fields').exists()).toBe(true)
    expect(pane(w, 'custom-fields').attributes('data-active')).toBe('true')
    expect(w.findComponent(CustomFields).props('embedded')).toBe(true)
    expect(fieldsMocks.listFields).toHaveBeenCalledTimes(1)
    expect(fieldsMocks.getFieldValues).toHaveBeenCalledTimes(1)
    expect(mpMocks.getMpEntry).not.toHaveBeenCalled()
  })

  it('自定义字段内嵌时不再重复「保存字段值」，由父切换栏的「保存本页」提交当前范围', async () => {
    const { w } = await mountPage('?tab=custom-fields')
    const fieldsText = pane(w, 'custom-fields').text()
    expect(fieldsText).not.toContain('保存字段值')
    // 页内的字段定义入口仍在：父切换栏的「保存」只提交字段值，不替用户改定义
    expect(w.findComponent(CustomFields).findAll('button').some((b: any) => b.text() === '新增字段')).toBe(true)

    const save = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text() === '保存本页')
    expect(save).toBeDefined()
    await save!.trigger('click')
    await flush()
    expect(fieldsMocks.saveFieldValues).toHaveBeenCalledWith({
      scope: 'company', staffId: undefined, values: {},
    })
  })

  it('自定义字段页的「重新加载」重读字段定义，企业范围下「保存」可用', async () => {
    const { w } = await mountPage('?tab=custom-fields')
    // 空字段列表 + 企业范围：默认可保存（没有员工选择门槛）
    let save = w.findAll('.el-button').find((b: any) => b.text() === '保存本页')!
    expect(save.attributes('disabled')).toBeUndefined()

    const reload = w.findAll('.el-button').find((b: any) => b.text() === '重新加载')!
    await reload.trigger('click')
    await flush()
    expect(fieldsMocks.listFields).toHaveBeenCalledTimes(2)
  })

  // 合并后旧路径继续存在：文档、收藏、群聊天记录里的链接不能变成空白页
  it('旧的 /content/home-layout、/content/mp-entry、/content/my-industry-pack 与 /content/custom-fields 重定向到对应页签', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: routes as any })

    await router.push('/content/home-layout')
    expect(router.currentRoute.value.path).toBe('/content/mp-settings')
    expect(router.currentRoute.value.query.tab).toBe('appearance')

    await router.push('/content/mp-entry')
    expect(router.currentRoute.value.path).toBe('/content/mp-settings')
    expect(router.currentRoute.value.query.tab).toBe('entry')

    await router.push('/content/my-industry-pack')
    expect(router.currentRoute.value.path).toBe('/content/mp-settings')
    expect(router.currentRoute.value.query.tab).toBe('industry-pack')

    await router.push('/content/custom-fields')
    expect(router.currentRoute.value.path).toBe('/content/mp-settings')
    expect(router.currentRoute.value.query.tab).toBe('custom-fields')
  })

  it('切页签把 tab 写进 URL：照文档发链接给同事，打开就是那一页', async () => {
    const { w, router } = await mountPage()
    expect(router.currentRoute.value.query.tab).toBeUndefined()

    await pickTab(w, 'appearance')
    // 导航是异步的：只 flush 微任务不够，用 waitFor 等 replace 落地
    await vi.waitFor(() => expect(router.currentRoute.value.query.tab).toBe('appearance'))

    await pickTab(w, 'entry')
    await vi.waitFor(() => expect(router.currentRoute.value.query.tab).toBe('entry'))
  })

  // 「风格模板」是第三个页签，同样必须 lazy：它和首页样式共用 home-layout 接口，
  // 一进「小程序设置」就把三页全挂载会多打两次请求，弱网下三个 loading 一起转。
  it('默认不挂载「风格模板」页签', async () => {
    const { w } = await mountPage()

    expect(pane(w, 'theme').exists()).toBe(false)
    expect(contentMocks.getHomeLayout).not.toHaveBeenCalled()
  })

  it('?tab=theme 直接落在风格模板，且按内嵌模式渲染', async () => {
    const { w } = await mountPage('?tab=theme')

    expect(pane(w, 'theme').exists()).toBe(true)
    expect(pane(w, 'theme').attributes('data-active')).toBe('true')
    expect(w.findComponent(MpTheme).props('embedded')).toBe(true)
    expect(contentMocks.getHomeLayout).toHaveBeenCalledTimes(1)
    expect(mpMocks.getMpEntry).not.toHaveBeenCalled()
  })

  it('风格页与样式页各自拉一次；切回已渲染的页签不重复请求', async () => {
    const { w } = await mountPage()
    await pickTab(w, 'theme')
    await pickTab(w, 'appearance')
    await pickTab(w, 'theme')

    expect(contentMocks.getHomeLayout).toHaveBeenCalledTimes(2)
  })

  // 「重新加载 / 保存本页 / 刷新缓存」按钮上移到父组件「小程序设置」的页签切换栏，各页签共用同一组：
  // 切到哪个页就操作哪个内嵌子组件的 load/save；保存文案统一「保存本页」，不再随页签漂移；
  // 刷新缓存是全局操作，常驻第三个按钮，不需要先保存才能点。
  it('每个页签的切换栏右侧统一出现「保存本页 / 重新加载 / 刷新缓存」', async () => {
    const { w } = await mountPage('?tab=entry')
    let actions = w.find('.tab-actions')
    expect(actions.exists()).toBe(true)
    expect(actions.text()).toContain('保存本页')
    expect(actions.text()).toContain('重新加载')
    expect(actions.text()).toContain('刷新缓存')

    await pickTab(w, 'appearance')
    actions = w.find('.tab-actions')
    expect(actions.text()).toContain('保存本页')
    expect(actions.text()).toContain('重新加载')
    expect(actions.text()).toContain('刷新缓存')

    await pickTab(w, 'theme')
    actions = w.find('.tab-actions')
    expect(actions.text()).toContain('保存本页')
    expect(actions.text()).toContain('重新加载')
    expect(actions.text()).not.toContain('保存风格')
    expect(actions.text()).toContain('刷新缓存')
  })

  it('常驻「刷新缓存」按钮调公开接口缓存刷新，且不顺手提交当前页表单', async () => {
    const { w } = await mountPage('?tab=appearance')
    const refresh = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('刷新缓存'))
    expect(refresh).toBeDefined()
    await refresh!.trigger('click')
    await flush()

    expect(settingsMocks.refreshPublicCache).toHaveBeenCalledTimes(1)
    // 刷新缓存与保存是两个独立动作：不能把当前页的草稿顺手提交上去
    expect(contentMocks.saveHomeLayout).not.toHaveBeenCalled()
  })

  it('点切换栏上的「重新加载」会重新拉取模板清单（风格页，重试预览图）', async () => {
    const { w } = await mountPage('?tab=theme')
    const before = contentMocks.getHomeLayout.mock.calls.length
    const reload = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('重新加载'))
    expect(reload).toBeDefined()
    await reload!.trigger('click')
    await flush()
    expect(contentMocks.getHomeLayout.mock.calls.length).toBeGreaterThan(before)
  })

  it('点切换栏上的「保存本页」只提交外观维度（风格页）', async () => {
    const { w } = await mountPage('?tab=theme')
    const save = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('保存本页'))
    expect(save).toBeDefined()
    await save!.trigger('click')
    await flush()
    expect(contentMocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 100,
      layoutVariants: {},
      // 外观页提交自己的维度：整页背景 + 名片卡背景 + 名片 LOGO + 封面图名称。
      // 展示信息 6 个 show* 归「内容与展示」页、转发缩略图与标题模板归「对外物料」页、
      // 员工自助 2 个开关归「员工管理」页，这里刻意都不出现——避免跨页保存互相覆盖。
      bgImage: '', bgMask: 0,
      cardBgImage: '', cardBgMask: 40,
      logoSize: 'large', logoAlign: 'right',
      showCategoryName: false, showFeaturedName: false, showServiceName: false,
      coverNameAlign: 'default', coverNameFont: 'default',
      coverNameWeight: 'default', coverNameStyle: 'default', coverNameSize: 'medium',
    })
  })

  // LOGO 的预览要按「当前风格」摆姿态（标准/浅墨贴右、暖色换到姓名下方、青色落在头像左侧），
  // 所以风格一存就得让样式页重读。不接线的话预览会停在旧姿态，客户照着调、越调越偏。
  it('保存本页后通知样式页刷新 LOGO 预览姿态', async () => {
    // 先进样式页让 HomeLayout 挂载（页签 lazy，从没打开过就没有实例），再切去风格页保存。
    const { w } = await mountPage('?tab=appearance')
    await pickTab(w, 'theme')
    // 清掉两个页签挂载时各自的 getHomeLayout，只数保存之后的那次
    contentMocks.getHomeLayout.mockClear()

    const save = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('保存本页'))
    await save!.trigger('click')
    await flush()

    // MpTheme.save 只发 saveHomeLayout；这一次 getHomeLayout 只能来自 refreshStyle
    expect(contentMocks.getHomeLayout).toHaveBeenCalledTimes(1)
  })

  it('内容与展示保存后通知已挂载的外观页刷新只读预览（海报卡片关掉同步隐藏）', async () => {
    // 两个页签都先挂载（lazy），之后切回外观页不会重跑 load()，必须靠父组件刷新
    const { w } = await mountPage('?tab=appearance')
    await pickTab(w, 'theme')
    await pickTab(w, 'appearance')
    contentMocks.getHomeLayout.mockClear()
    contentMocks.getHomeLayout.mockResolvedValue({
      styleId: 'default', brandColorId: null, showPosterCard: false,
    })

    const save = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('保存本页'))
    await save!.trigger('click')
    await flush()
    // HomeLayout.save 只发 saveHomeLayout；这一次 getHomeLayout 只能来自外观页 refreshReadOnly
    expect(contentMocks.getHomeLayout).toHaveBeenCalledTimes(1)

    await pickTab(w, 'theme')
    await flush()
    expect(w.find('iframe.live-frame').attributes('srcdoc') || '').toContain(
      '.phone .mp-poster-entry{display:none;}'
    )
  })

  it('点切换栏上的「重新加载」会重新拉取入口配置（访客先看到谁页）', async () => {
    const { w } = await mountPage('?tab=entry')
    const before = mpMocks.getMpEntry.mock.calls.length
    const reload = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('重新加载'))
    expect(reload).toBeDefined()
    await reload!.trigger('click')
    await flush()
    expect(mpMocks.getMpEntry.mock.calls.length).toBeGreaterThan(before)
  })

  it('点切换栏上的「保存」只提交入口配置（访客先看到谁页）', async () => {
    const { w } = await mountPage('?tab=entry')
    const save = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('保存本页'))
    expect(save).toBeDefined()
    await save!.trigger('click')
    await flush()
    expect(mpMocks.saveMpEntry).toHaveBeenCalledWith({ mode: 'portal', staffId: 0 })
  })

  it('点切换栏上的「重新加载」会重新拉取首页样式（名片页面样式页）', async () => {
    const { w } = await mountPage('?tab=appearance')
    const before = contentMocks.getHomeLayout.mock.calls.length
    const reload = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('重新加载'))
    expect(reload).toBeDefined()
    await reload!.trigger('click')
    await flush()
    expect(contentMocks.getHomeLayout.mock.calls.length).toBeGreaterThan(before)
  })

  // 首页样式页的保存是全量提交。首次拉取失败时表单停在各字段的初始默认值上，
  // 若还让点保存，就会把企业已配好的背景、板块顺序、LOGO 档位等覆盖成默认值。
  // HomeLayout 内部有守卫，但「按钮看起来能点、点了才说不行」体验很差也容易被当成卡住，
  // 所以切换栏的保存按钮必须真的禁用——这条断言的是禁用态，不是守卫。
  it('名片页面样式页：首次拉取失败时切换栏的「保存」被禁用并给出原因', async () => {
    contentMocks.getHomeLayout.mockRejectedValueOnce(new Error('403'))
    const { w } = await mountPage('?tab=appearance')

    const save = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('保存本页'))
    expect(save).toBeDefined()
    expect(save!.attributes('disabled')).toBeDefined()
    expect(w.find('.load-fail-alert').exists()).toBe(true)
  })

  it('点切换栏上的「保存本页」提交内容与展示维度（名片页面样式页）', async () => {
    const { w } = await mountPage('?tab=appearance')
    const save = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('保存本页'))
    expect(save).toBeDefined()
    await save!.trigger('click')
    await flush()
    expect(contentMocks.saveHomeLayout).toHaveBeenCalledWith({
      order: ['achievement', 'service'],
      // 整页背景、名片 LOGO、封面图名称已移到「外观风格」页，本页不再提交
      categoryLimit: 20,
      featuredCount: 3,
      featuredEffect: 'static',
      featuredSwipeEnabled: true,
      featuredRatio: 'none',
      projectTimeMode: 'date',
      serviceTimeMode: 'date',
      // 两处文字档位必须随保存提交：漏了就是「后台选了、小程序没变」
      companyNameScale: 'small',
      introFontScale: 'hidden',
      // 0075 分页指示条四档：这一处是父切换栏触发的完整 payload 集成断言，
      // 少了任何一档就说明「后台选了、保存时丢了」。非缺省值的回显→提交
      // 链路另由 HomeLayout.spec.ts 的诱饵用例守门，这里只钉缺省不突变。
      featDotStyle: 'bar',
      featDotColor: 'theme',
      featDotSize: 'medium',
      featDotAlign: 'center',
      showIntroTitle: true,
      showAchievementTitle: true,
      showServiceTitle: true,
      introTitle: '',
      achievementTitle: '',
      serviceTitle: '',
      // 0079 十一项：这一处是「父切换栏触发完整 payload」的集成断言，
      // 少提交任何一项都表现为「后台点了开关、小程序没变」且不报错，故逐项钉住。
      showCompanyNameOnCard: true,
      showCaseButton: true,
      showProfileBlock: true,
      showServiceBlock: true,
      showMoreCases: true,
      showPosterCard: true,
      showContactPhone: true,
      showContactLandline: true,
      showContactEmail: true,
      showContactAddress: true,
      showCardCodeEntry: true,
      cardCodeBadgeStyle: 'corner',
      codeModalStyle: 'classic',
      introClamp: 0,
    })
  })

  // 0124：访客留资与门户员工名片墙已迁到「企业门户页」页签；保存该页时两接口一起提交，
  // 且六项留资/名片墙字段只提交本页持有的子集，不碰「内容与展示」的板块顺序等字段。
  it('企业门面页签保存时一并提交访客留资与门户员工名片墙配置', async () => {
    contentMocks.getHomeLayout.mockResolvedValue({
      order: ['achievement', 'service'],
      styleId: 'default',
      brandColorId: null,
      templateEntitled: true,
      templates: [],
      // 刻意不带留资 / 名片墙字段，验证旧后端的缺省回显
    })
    const { w } = await mountPage('?tab=org-identity')
    await flush()
    const save = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('保存本页'))
    await save!.trigger('click')
    await flush()
    await flush()
    expect(contentMocks.saveCompanyInfo).toHaveBeenCalledTimes(1)
    expect(contentMocks.saveHomeLayout).toHaveBeenCalledWith({
      showLeadEntry: true,
      leadEntryTitle: '',
      leadPromiseDays: 0,
      portalLeadTarget: 'admin',
      portalLeadStaffId: 0,
      showTeamWall: false,
    })
    // 企业门户页形象单独保存自己的二十三项（含联系两开关、八项展示开关、五块标题与六块顺序），与访客留资 / 外观页互不覆盖
    expect(contentMocks.saveHomeLayout).toHaveBeenCalledWith({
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
    })
  })

  // 两个配置页签按用户心智改名：外观页管「长什么样」、内容页管「放什么 / 显示哪些」，
  // 各带一句导语；旧名字「名片页面样式 / 风格模板」会让客户分不清该去哪一页改。
  it('页签改名为「内容与展示」/「外观风格」并各带一句导语', async () => {
    const { w } = await mountPage()
    const labels = w.findAll('.tab').map((b: any) => b.text())
    expect(labels).toContain('内容与展示')
    expect(labels).toContain('外观风格')
    expect(labels).not.toContain('名片页面样式')
    expect(labels).not.toContain('风格模板')

    await pickTab(w, 'appearance')
    expect(pane(w, 'appearance').find('.tab-intro').text()).toContain('展示哪些内容')
    await pickTab(w, 'theme')
    expect(pane(w, 'theme').find('.tab-intro').text()).toContain('长什么样')
  })

  // 信息架构收口：七个页签各有统一导语；「企业门面」按页面对象改名为「企业门户页」，
  // 页内按访客第一眼顺序排（形象 → 留资 → 名片墙 → 其他展示位置折叠区）。
  it('七个页签统一导语，企业门户页按访客顺序排列并把低频展示位置收进折叠区', async () => {
    const { w } = await mountPage()
    const labels = w.findAll('.tab').map((b: any) => b.text())
    expect(labels).toContain('企业门户页')
    expect(labels).not.toContain('企业门面')

    for (const name of ['entry', 'org-identity', 'appearance', 'theme', 'poster', 'industry-pack', 'custom-fields']) {
      await pickTab(w, name)
      expect(pane(w, name).find('.tab-intro').text().length, `${name} 缺统一导语`).toBeGreaterThan(20)
    }

    const src = (f: string) => readFileSync(resolve(process.cwd(), 'src/views/content/' + f), 'utf-8')
    const org = src('MpOrgIdentity.vue')
    const face = org.indexOf('<PortalFaceConfig')
    const visitor = org.indexOf('<PortalVisitorConfig')
    const other = org.indexOf('class="fold-head"')
    expect(face).toBeGreaterThan(0)
    expect(visitor).toBeGreaterThan(face)
    expect(other).toBeGreaterThan(visitor)
    expect(org).toContain('const otherOpen = ref(false)')
    expect(src('MpEntry.vue')).toContain('小程序设置 → 企业门户页 → 门户员工名片墙')
  })

  // 源码级守门：防止「切换栏不再固定顶部」或「按钮又退回卡片里」这类只改样式/位置的回归。
  it('标签页切换栏在滚动时固定顶部，且两个按钮与页签在同一行（自有 sticky 栏）', async () => {
    const src = readFileSync(resolve(process.cwd(), 'src/views/content/MpSettings.vue'), 'utf-8')
    expect(src).toMatch(/position:\s*sticky/)
    expect(src).toMatch(/top:\s*-16px/)
    expect(src).toContain('.tabs-bar')
    expect(src).toContain('class="tab-actions"')
    expect(src).toContain('hidden-header')
    // 吸顶要贴到顶栏底边：.mp-settings 出血抵消 .admin-main 的 16px padding，
    // 且顶部不给内边距，否则吸顶栏仍比顶栏低一截、上方漏卡片
    expect(src).toContain('margin: -16px')
    expect(src).toContain('padding: 0 16px 16px')
    // 页签文字上下留白对称：.tabs-bar 用 stretch 让页签撑满栏高，
    // .tab 上下各 12px padding，使文字上沿与栏顶、下沿（含蓝下划线）与栏底等距，
    // 不再只在下方堆 12px 而上方紧贴
    expect(src).toMatch(/align-items:\s*stretch/)
    expect(src).toMatch(/\.tab\s*\{[^}]*padding:\s*12px 0/)
    // 保存/重新加载按钮对所有页签共用、始终显示：.tab-actions 不再用
    // v-if="tab === 'theme'" 限定只在风格页出现（否则另两页的按钮会退回卡片里）
    expect(src).toContain('class="tab-actions"')
    expect(src).not.toContain("v-if=\"tab === 'theme'\"")
    // 三个内嵌子组件都通过 ref 暴露给父组件，驱动切换栏右侧按钮
    expect(src).toContain('ref="entryRef"')
    expect(src).toContain('ref="appearanceRef"')
    expect(src).toContain('ref="themeRef"')
    expect(src).toContain('ref="posterRef"')
    expect(src).toContain('ref="packRef"')
    expect(src).toContain('ref="fieldsRef"')
  })

  // 手机端 7 个页签 + 3 个按钮同排会溢出 375px 屏：改为两行、页签横滑、按钮等宽均分。
  it('手机端页签栏换两行，保存/重新加载不被挤出屏幕', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/views/content/MpSettings.vue'), 'utf-8')
    expect(src, '根节点未接 isPhone 断点').toContain(":class=\"{ 'phone-mode': isPhone }\"")
    expect(src, '页签栏缺窄屏换行规则').toMatch(
      /\.phone-mode \.tabs-bar\s*\{[^}]*flex-wrap:\s*wrap/s,
    )
    expect(src, '操作按钮没有另起一行').toMatch(
      /\.phone-mode \.tab-actions\s*\{[^}]*width:\s*100%[^}]*justify-content:\s*flex-start/s,
    )
    expect(src, '缺页签横滑提示').toContain('左右滑动切换页签')
    // 全局 .phone-mode .tabs 负责横滑，不能退化成折行
    const css = readFileSync(resolve(process.cwd(), 'src/styles/responsive.css'), 'utf-8')
    expect(css).toMatch(/\.phone-mode \.tabs-bar \.tabs\s*\{[^}]*overflow-x:\s*auto/s)
  })

  it('「内容与展示」有未保存修改：保存按钮旁提示，切页签先确认（取消留下 / 确认丢弃）', async () => {
    const { w } = await mountPage('?tab=appearance')
    expect(w.find('.save-dirty').exists()).toBe(false)
    // 点一枚名片卡显隐胶囊制造未保存修改
    const chip = w.findAll('.field-chip').find((b: any) => b.text() === '地址')
    expect(chip).toBeDefined()
    await chip!.trigger('click')
    await flush()
    expect(w.find('.save-dirty').exists()).toBe(true)

    // 取消确认：留在内容页
    ;(ElMessageBox.confirm as any).mockRejectedValueOnce(new Error('cancel'))
    const themeTab = w.findAll('.tab').find((b: any) => b.text() === '外观风格')
    expect(themeTab).toBeDefined()
    await themeTab!.trigger('click')
    await flush()
    expect(w.find('.save-dirty').exists()).toBe(true)
    expect(pane(w, 'appearance').exists()).toBe(true)

    // 确认丢弃：切到外观风格
    ;(ElMessageBox.confirm as any).mockResolvedValueOnce('confirm')
    await themeTab!.trigger('click')
    await flush()
    expect(pane(w, 'theme').exists()).toBe(true)
  })

  it('默认不挂载「海报模板」页签；?tab=poster 落在该页签并拉一次模板，切回不重复请求', async () => {
    const { w } = await mountPage()
    expect(contentMocks.getPosterTemplate).not.toHaveBeenCalled()
    expect(pane(w, 'poster').exists()).toBe(false)

    const { w: w2 } = await mountPage('?tab=poster')
    expect(contentMocks.getPosterTemplate).toHaveBeenCalledTimes(1)
    expect(pane(w2, 'poster').exists()).toBe(true)
    expect(pane(w2, 'poster').find('.tab-intro').text()).toContain('生成海报')

    await pickTab(w2, 'appearance')
    await pickTab(w2, 'poster')
    expect(contentMocks.getPosterTemplate).toHaveBeenCalledTimes(1)
  })

  it('对外物料页：切换栏「保存本页」提交企业海报模板与对外分享维度（不含个人标语 / 位移 / 日期样式）', async () => {
    const { w } = await mountPage('?tab=poster')
    const save = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('保存'))
    expect(save).toBeDefined()
    await save!.trigger('click')
    await flush()
    expect(contentMocks.savePosterTemplate).toHaveBeenCalledTimes(1)
    const arg = contentMocks.savePosterTemplate.mock.calls[0][0]
    expect(arg).toMatchObject({
      template: 'center', textColor: 'light', posterFont: 'default', customText: '',
      showPhone: false, avatarSize: 88, qrSize: 104,
    })
    expect(arg).not.toHaveProperty('customTextSize')
    expect(arg).not.toHaveProperty('offsetX')
    expect(arg).not.toHaveProperty('dailyDateStyle')
  })

  it('海报模板加载失败：保存按钮禁用（避免把默认值写回去覆盖已有模板）', async () => {
    contentMocks.getPosterTemplate.mockRejectedValueOnce(new Error('500'))
    const { w } = await mountPage('?tab=poster')
    const save = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('保存'))
    expect(save!.attributes('disabled')).toBeDefined()
  })

  it('「海报模板」有未保存修改：保存旁提示，切页签先确认（取消留下）', async () => {
    const { w } = await mountPage('?tab=poster')
    expect(w.find('.save-dirty').exists()).toBe(false)
    const card = w
      .findAll('.el-tab-pane[data-name="poster"] .el-radio')
      .find((b: any) => b.text() === '卡片')
    expect(card).toBeDefined()
    await card!.trigger('click')
    await flush()
    expect(w.find('.save-dirty').exists()).toBe(true)

    ;(ElMessageBox.confirm as any).mockRejectedValueOnce(new Error('cancel'))
    const themeTab = w.findAll('.tab').find((b: any) => b.text() === '外观风格')
    await themeTab!.trigger('click')
    await flush()
    expect(w.find('.save-dirty').exists()).toBe(true)
    expect(pane(w, 'poster').exists()).toBe(true)
  })

  it('「对外物料」页签包含海报模板与对外分享，保存同时提交两块各自维度', async () => {
    const { w } = await mountPage('?tab=poster')
    const tab = w.findAll('.tab').find((b: any) => b.text() === '对外物料')
    expect(tab).toBeDefined()
    expect(pane(w, 'poster').find('.tab-intro').text()).toContain('转发到微信')
    expect(pane(w, 'poster').find('.share-materials-card').exists()).toBe(true)

    const save = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('保存'))
    await save!.trigger('click')
    await flush()
    expect(contentMocks.savePosterTemplate).toHaveBeenCalledTimes(1)
    expect(contentMocks.saveHomeLayout).toHaveBeenCalledWith({
      shareCover: '', shareTitleTemplate: '',
    })
  })

  it('「对外物料」页任一子区加载失败都禁用保存，避免清空已配置内容', async () => {
    contentMocks.getHomeLayout.mockRejectedValueOnce(new Error('500'))
    const { w } = await mountPage('?tab=poster')
    const save = w
      .find('.tab-actions')
      .findAll('.el-button')
      .find((b: any) => b.text().includes('保存'))
    expect(save!.attributes('disabled')).toBeDefined()
    expect(pane(w, 'poster').find('.sm-load-fail').exists()).toBe(true)
  })

  it('「对外物料」页转发标题模板改动触发未保存提示', async () => {
    const { w } = await mountPage('?tab=poster')
    expect(w.find('.save-dirty').exists()).toBe(false)
    const input = pane(w, 'poster').find('.share-materials-card .el-input')
    await input.setValue('{{company}} · {{name}}')
    await flush()
    expect(w.find('.save-dirty').exists()).toBe(true)
  })
})
