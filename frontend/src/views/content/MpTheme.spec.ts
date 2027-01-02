import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick, defineComponent, h, provide, inject } from 'vue'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import MpTheme from './MpTheme.vue'

// 预览图 manifest：浓度遮罩高度按各风格实测高度反算，与生成脚本同源对账。
const MANIFEST = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../assets/theme-previews/manifest.json'
)
// 遮罩图仍在 public 下按 URL 取，别跟着 manifest 一起挪进 src
const MASKS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../public/theme-previews/masks')

// 风格页 P5：核心约束是**只提交 (styleId, brandColorId, bgGradientStrength) 三值**，
// 4 风格 × 10 色档 = 44 个组合全部可选、全部按自己的组合键寻图；顶部浓度随这三值
// 一起保存，并在左侧预览图上按「背景遮罩图」叠白层即时模拟（0~12% 段与真机
// rgba 数学等价）。遮罩图逐像素排除卡片 / 照片 / 控件，所以低浓度时卡片内容
// 不受影响，顶部与卡片外侧背景连续，不会出现颜色硬分界。
// 三个页签共用 /admin/home-layout，但各存各的；整份表单回传会把别的页签刚改过
// 的值一起写回去，所以这里用精确断言钉死 payload，而不是 objectContaining。
// P4 的「非 default 风格清空并禁用色系」已废止：那会让客户对齐好的 VI 主色
// 在切风格时无声消失，而后端 P5 早已放开跨风格组合。
const STYLE_ITEMS = [
  { id: 'default', name: '标准均衡', description: '标准列数与间距、中等圆角', series: 'style', advanced: false, previewPrimary: '#1a8cff', previewSoft: '#e8f1fb' },
  { id: 'ink', name: '紧凑信息', description: '近直角细描边、高信息密度', series: 'style', advanced: true, previewPrimary: '#3d4b5c', previewSoft: '#e8edf2' },
  { id: 'warm', name: '宽松亲和', description: '大圆角胶囊按钮、单列精选大图', series: 'style', advanced: true, previewPrimary: '#8f6320', previewSoft: '#f7efdf' },
  { id: 'teal', name: '疏排透气', description: '中圆角轻投影、疏排网格', series: 'style', advanced: true, previewPrimary: '#0f766e', previewSoft: '#dff2ef' },
]
const BRAND_ITEMS = [
  { id: 'brand-crimson', name: '绛红', description: '绛红主色', series: 'brand', advanced: true, previewPrimary: '#a01f2e', previewSoft: '#f3e2e4' },
  { id: 'brand-coral', name: '朱橘', description: '朱橘主色', series: 'brand', advanced: true, previewPrimary: '#a33d16', previewSoft: '#f3e6e1' },
  { id: 'brand-amber', name: '琥珀', description: '琥珀金主色', series: 'brand', advanced: true, previewPrimary: '#8a5a08', previewSoft: '#f0eadf' },
  { id: 'brand-forest', name: '森绿', description: '森绿主色', series: 'brand', advanced: true, previewPrimary: '#12603a', previewSoft: '#e0eae5' },
  { id: 'brand-ocean', name: '海蓝', description: '海蓝主色', series: 'brand', advanced: true, previewPrimary: '#0b5585', previewSoft: '#dfe9ef' },
  { id: 'brand-indigo', name: '靛青', description: '靛青主色', series: 'brand', advanced: true, previewPrimary: '#38429c', previewSoft: '#e5e6f2' },
  { id: 'brand-violet', name: '紫罗兰', description: '紫罗兰主色', series: 'brand', advanced: true, previewPrimary: '#612a96', previewSoft: '#eae3f1' },
  { id: 'brand-magenta', name: '品红', description: '品红主色', series: 'brand', advanced: true, previewPrimary: '#8c2358', previewSoft: '#f0e2e9' },
  { id: 'brand-royal', name: '宝蓝', description: '宝蓝主色', series: 'brand', advanced: true, previewPrimary: '#0820d0', previewSoft: '#e6ebfa' },
  { id: 'brand-scarlet', name: '正红', description: '正红主色', series: 'brand', advanced: true, previewPrimary: '#d40c0a', previewSoft: '#fbecec' },
]
const STYLE_IDS = STYLE_ITEMS.map((t) => t.id)
const BRAND_IDS = BRAND_ITEMS.map((t) => t.id)
const comboId = (s: string, b: string | null) => `${s}--${b || 'default'}`

// 外观页保存时一并提交的外观维度缺省值：背景、名片 LOGO、封面图名称。
// 各用例的保存断言统一展开这份默认值，改字段时只改一处。
// 展示信息 6 个 show* 与员工自助 2 个开关已不在本页提交（唯一入口分别是
// 「内容与展示」页与「员工管理」页）；转发缩略图与标题模板已迁到「对外物料」页。
const CARD_DEFAULTS = {
  bgImage: '', bgMask: 0,
  cardBgImage: '', cardBgMask: 40,
  logoSize: 'medium', logoAlign: 'center',
  showCategoryName: false, showFeaturedName: false, showServiceName: false,
  coverNameAlign: 'default', coverNameFont: 'default',
  coverNameWeight: 'default', coverNameStyle: 'default', coverNameSize: 'medium',
}

const DEFAULT_LAYOUT = {
  styleId: 'default',
  brandColorId: null,
  bgGradientStrength: 100,
  templateEntitled: true,
  templates: [...STYLE_ITEMS, ...BRAND_ITEMS],
}

const VARIANT_DEFS = [
  { module: 'hero', variants: ['default', 'badge', 'portrait', 'sidebar', 'magazine', 'directory', 'gallery'] },
  { module: 'profile', variants: ['default', 'split', 'cover', 'compact', 'magazine', 'directory', 'gallery'] },
  { module: 'achievements', variants: ['default', 'grid', 'horizontal', 'featured', 'magazine', 'directory', 'gallery'] },
  { module: 'services', variants: ['default', 'icon-grid', 'list', 'cards', 'magazine', 'directory', 'gallery'] },
  { module: 'lead', variants: ['default'] },
]

const mocks = vi.hoisted(() => ({
  getHomeLayout: vi.fn(async (): Promise<any> => ({})),
  saveHomeLayout: vi.fn(async (_payload: any) => ({ code: 0 })),
  getStylePresets: vi.fn(async (): Promise<any> => ({})),
  listLibrary: vi.fn(async (_p?: any): Promise<any> => ({ data: { items: [] } })),
  libraryFileUrl: (rel: string) => (rel ? `/api/assets/file/${rel}` : ''),
}))

vi.mock('@/api/content', () => mocks)
vi.mock('@/api/stylePresets', () => mocks)
vi.mock('@/api/assets', () => mocks)
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {} }))
// 手机断点开关：默认 false，手机用例翻 true 验证全屏预览浮层。
const bp = vi.hoisted(() => ({ isPhone: null as any }))
vi.mock('@/composables/useBreakpoint', async () => {
  const { ref } = await import('vue')
  bp.isPhone = ref(false)
  return { useBreakpoint: () => ({ isPhone: bp.isPhone }) }
})
// 0096：分享封面用 UploadField（上传 / 素材库）；测试里换成只暴露 v-model 的输入桩，
// 不拉起真实上传组件（那会连带请求素材库 / 预签名接口）。
vi.mock('@/components/UploadField.vue', () => ({
  default: defineComponent({
    name: 'UploadFieldStub',
    props: ['modelValue', 'libraryType', 'multiple', 'tip'],
    emits: ['update:modelValue'],
    template: `<input class="uf-stub" :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
  }),
}))
// 整页背景原图查看器：只在点效果预览时出现，桩成可点击关闭的浮层即可
vi.mock('@/components/ImageViewer.vue', () => ({
  default: defineComponent({
    name: 'ImageViewerStub',
    props: ['urlList'],
    emits: ['close'],
    template: `<div class="image-viewer" @click="$emit('close')">{{ urlList[0] }}</div>`,
  }),
}))

import { ElMessage } from 'element-plus'

const ElCard = defineComponent({ name: 'ElCard', template: `<div class="el-card"><slot /></div>` })
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['type', 'loading', 'icon', 'link', 'disabled'],
  template: `<button class="el-button" :disabled="disabled" v-bind="$attrs"><slot /></button>`,
  inheritAttrs: true,
})
const ElAlert = defineComponent({
  name: 'ElAlert',
  props: ['type', 'title', 'closable', 'showIcon'],
  template: `<div class="el-alert" :data-type="type"><div class="alert-title">{{ title }}</div><slot /></div>`,
})
const ElTag = defineComponent({ name: 'ElTag', template: `<span class="el-tag"><slot /></span>` })
// 浓度滑杆 stub：渲染原生 range，方便 setValue 驱动 v-model，验证即时预览与保存。
const ElSlider = defineComponent({
  name: 'ElSlider',
  props: ['modelValue', 'min', 'max', 'step', 'disabled'],
  emits: ['update:modelValue'],
  template: `<input type="range" class="el-slider" :value="modelValue" :min="min" :max="max" :step="step" :disabled="disabled" @input="$emit('update:modelValue', Number($event.target.value))" />`,
})
// 模块变体下拉 stub：原生 select，setValue 即可驱动 v-model，直接断言选中值。
const ElSelect = defineComponent({
  name: 'ElSelect',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<select class="el-select" :value="modelValue" @change="$emit('update:modelValue', $event.target.value)"><slot /></select>`,
})
const ElOption = defineComponent({
  name: 'ElOption',
  props: ['label', 'value'],
  template: `<option class="el-option" :value="value">{{ label }}</option>`,
})
// 0096：员工自助开关（el-switch）桩：原生 checkbox，setValue 驱动 v-model。
const ElSwitch = defineComponent({
  name: 'ElSwitch',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<input type="checkbox" class="el-switch" :checked="modelValue" @change="$emit('update:modelValue', $event.target.checked)" />`,
})
// 0116：转发标题模板输入（el-input）桩：原生 input，setValue 驱动 v-model。
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'placeholder', 'maxlength', 'showWordLimit'],
  emits: ['update:modelValue'],
  template: `<input class="el-input-stub" :value="modelValue" :placeholder="placeholder" :maxlength="maxlength" @input="$emit('update:modelValue', $event.target.value)" />`,
})
// 名片 LOGO / 封面图名称迁来后的单选桩，复刻 radio-group 的 v-model 语义。
const ElRadioGroup = defineComponent({
  name: 'ElRadioGroup',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  setup(props, { slots, emit }) {
    provide('radioGroup', { select: (v: string) => emit('update:modelValue', v) })
    return () =>
      h('div', { class: 'el-radio-group', 'data-selected': String(props.modelValue ?? '') }, slots.default ? slots.default() : [])
  },
})
const ElRadio = defineComponent({
  name: 'ElRadio',
  props: ['value', 'label'],
  setup(props, { slots }) {
    const group = inject<any>('radioGroup', null)
    return () =>
      h('button', { class: 'el-radio', onClick: () => group && group.select(props.value ?? props.label) }, slots.default ? slots.default() : [])
  },
})

const mountOpts = {
  global: {
    stubs: {
      'el-card': ElCard,
      'el-button': ElButton,
      'el-alert': ElAlert,
      'el-tag': ElTag,
      'el-slider': ElSlider,
      'el-select': ElSelect,
      'el-option': ElOption,
      'el-switch': ElSwitch,
      'el-input': ElInput,
      'el-radio-group': ElRadioGroup,
      'el-radio': ElRadio,
      'el-form-item': defineComponent({
        name: 'ElFormItem',
        props: ['label'],
        template: `<div class="el-form-item"><label>{{ label }}</label><slot /></div>`,
      }),
    },
    directives: { loading: {} },
  },
}

async function flush() {
  await nextTick()
  await nextTick()
  await nextTick()
}

async function mountPage(layout?: any) {
  mocks.getHomeLayout.mockResolvedValueOnce(layout ?? { ...DEFAULT_LAYOUT })
  const w = mount(MpTheme, mountOpts)
  await flush()
  return w
}

const styleCards = (w: any) => w.findAll('.option-card')
const colorOptions = (w: any) => w.findAll('.color-option')
const previewShot = (w: any) => w.find('img.preview-shot')
const previewSrc = (w: any) => previewShot(w).attributes('src') || ''

describe('content/MpTheme（P5 固定预览区 + 两轴组合四步选择 + 顶部浓度即时预览 + 模块变体）', () => {
  beforeEach(() => {
    bp.isPhone.value = false
    mocks.getHomeLayout.mockReset()
    mocks.saveHomeLayout.mockClear()
    mocks.getStylePresets.mockReset()
    mocks.getStylePresets.mockResolvedValue({ code: 0, data: { presets: [], variants: VARIANT_DEFS } })
    ;(ElMessage.success as any).mockClear()
  })

  it('挂载即拉取清单，按服务端 series 渲染四步选择（含顶部浓度与模块变体）', async () => {
    const w = await mountPage()

    expect(mocks.getHomeLayout).toHaveBeenCalledTimes(1)
    expect(mocks.getStylePresets).toHaveBeenCalledTimes(1)
    expect(w.findAll('.picker-step')).toHaveLength(6)
    expect(w.text()).toContain('整体风格')
    expect(w.text()).toContain('品牌配色')
    expect(w.text()).toContain('顶部主色浓度')
    expect(w.text()).toContain('模块变体')
    // 白名单由后端下发：5 个模块各一行下拉，端上不硬编码模块数
    expect(w.findAll('.variant-row')).toHaveLength(VARIANT_DEFS.length)
    // 4 张风格卡 + 「默认色」+ 10 款品牌色
    expect(styleCards(w)).toHaveLength(4)
    expect(colorOptions(w)).toHaveLength(11)
    expect(styleCards(w)[0].text()).toContain('标准均衡')
    expect(styleCards(w)[1].find('.el-tag').text()).toBe('高级')
    expect(colorOptions(w)[0].text()).toContain('默认色')
    expect(colorOptions(w)[1].text()).toContain('绛红')
  })

  it('整页只有一个固定预览区，默认落在当前组合对应的 PNG', async () => {
    const w = await mountPage()

    expect(w.findAll('.theme-preview')).toHaveLength(1)
    expect(w.find('.preview-pane').exists()).toBe(true)
    expect(previewSrc(w)).toContain('theme-previews/default--default.thumb.png')
    expect(previewShot(w).attributes('alt')).toContain('标准均衡')
    expect(w.find('.theme-preview').classes()).toContain('layout-default')
    expect(w.find('.pane-combo-line').text()).toContain('使用中')
  })

  it('预览区顶边吸附到吸顶页签栏下方，祖先容器放开 overflow 不夹住 sticky', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const src = readFileSync(resolve(here, 'MpTheme.vue'), 'utf-8')
    const parent = readFileSync(resolve(here, 'MpSettings.vue'), 'utf-8')
    expect(src).toMatch(/\.preview-pane\s*\{[^}]*position:\s*sticky/)
    expect(src).toMatch(/\.preview-pane\s*\{[^}]*top:\s*calc\(var\(--tabs-bar-h[^}]*\)/)
    expect(src).toMatch(/\.preview-pane\s*\{[^}]*max-height:\s*calc\(100vh - 150px\)/)
    expect(src).toMatch(/\.mp-theme-card\s*\{[^}]*overflow:\s*visible/)
    expect(src).toMatch(/\.mp-theme-card :deep\(\.el-card__body\)\s*\{[^}]*overflow:\s*visible/)
    expect(parent).toMatch(/--tabs-bar-h:\s*45px/)
    expect(parent).toMatch(/\.mp-settings :deep\(\.el-tabs__content\)\s*\{[^}]*overflow:\s*visible/)
    expect(parent).toMatch(/\.tabs-bar\s*\{[^}]*top:\s*-16px/)
  })

  it('预览区有底层示意 + 非真机角标 + 查看大图入口（悬停才显示）', async () => {
    const w = await mountPage()

    expect(w.find('.preview-fallback').exists()).toBe(true)
    expect(w.find('.fallback-tag').text()).toBe('示意图')
    expect(w.find('.preview-badge').text()).toBe('风格示意 · 非真机截图')
    expect(w.find('.preview-zoom-btn').exists()).toBe(true)
    expect(w.find('.preview-scroll').exists()).toBe(true)
  })

  it('第 1 步选风格：预览切到该风格默认色 PNG，色系区不再被禁用', async () => {
    const w = await mountPage()

    await styleCards(w)[1].trigger('click')
    await flush()

    expect(styleCards(w)[1].classes()).toContain('selected')
    expect(previewSrc(w)).toContain('theme-previews/ink--default.thumb.png')
    expect(w.find('.theme-preview').classes()).toContain('layout-ink')
    expect(w.text()).not.toContain('暂无可用品牌配色')
    for (const c of colorOptions(w)) expect(c.classes()).not.toContain('disabled')
    // 未保存时不能显示「使用中」，否则客户以为已经生效
    expect(w.find('.pane-combo-line').text()).not.toContain('使用中')
  })

  it('第 2 步选品牌色：default 风格下叠色，预览切到该组合 PNG', async () => {
    const w = await mountPage()

    await colorOptions(w)[1].trigger('click')
    await flush()

    expect(colorOptions(w)[1].classes()).toContain('selected')
    expect(previewSrc(w)).toContain('theme-previews/default--brand-crimson.thumb.png')
    expect(styleCards(w)[0].classes()).toContain('selected')
    expect(w.find('.theme-preview').classes()).toContain('layout-default')
  })

  it('P5 全叉乘：非 default 风格下照样能选色系，布局仍是该风格', async () => {
    const w = await mountPage()
    await styleCards(w)[3].trigger('click') // 疏排透气
    await flush()

    await colorOptions(w)[1].trigger('click') // 绛红
    await flush()

    expect(previewSrc(w)).toContain('theme-previews/teal--brand-crimson.thumb.png')
    expect(w.find('.theme-preview').classes()).toContain('layout-teal')
    expect(colorOptions(w)[1].classes()).toContain('selected')

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'teal', brandColorId: 'brand-crimson', bgGradientStrength: 100,
      layoutVariants: {},
      ...CARD_DEFAULTS,
    })
  })

  it('P5：切风格保留已选色系，不再清空，也不会带回跨风格旧限制', async () => {
    const w = await mountPage()

    await colorOptions(w)[1].trigger('click')
    await flush()
    expect(previewSrc(w)).toContain('default--brand-crimson.thumb.png')

    await styleCards(w)[1].trigger('click')
    await flush()
    expect(previewSrc(w)).toContain('ink--brand-crimson.thumb.png')
    expect(colorOptions(w)[1].classes()).toContain('selected')
    expect(colorOptions(w)[0].classes()).not.toContain('selected')

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'ink', brandColorId: 'brand-crimson', bgGradientStrength: 100,
      layoutVariants: {},
      ...CARD_DEFAULTS,
    })
  })

  it('P5 组合矩阵：4 风格 × 10 色档 = 44 个组合，每个都按自己的组合键寻图', async () => {
    const w = await mountPage()
    let seen = 0
    for (let si = 0; si < STYLE_IDS.length; si++) {
      await styleCards(w)[si].trigger('click')
      await flush()
      for (let bi = 0; bi <= BRAND_IDS.length; bi++) {
        await colorOptions(w)[bi].trigger('click')
        await flush()
        const brand = bi === 0 ? null : BRAND_IDS[bi - 1]
        expect(previewSrc(w), `${STYLE_IDS[si]} + ${brand}`)
          .toContain(`theme-previews/${comboId(STYLE_IDS[si], brand)}.thumb.png`)
        expect(w.find('.theme-preview').classes()).toContain(`layout-${STYLE_IDS[si]}`)
        seen++
      }
    }
    expect(seen).toBe(44)
  })

  it('P5：默认色色卡跟随当前风格（紧凑信息的默认色不是全局蓝）', async () => {
    const w = await mountPage()
    const swatch = () => colorOptions(w)[0].find('.color-swatch').attributes('style') || ''
    expect(swatch()).toMatch(/#1a8cff|rgb\(26,\s*140,\s*255\)/)

    await styleCards(w)[1].trigger('click')
    await flush()
    expect(swatch()).toMatch(/#3d4b5c|rgb\(61,\s*75,\s*92\)/)
  })

  it('点回「默认色」清掉已叠加的色系', async () => {
    const w = await mountPage()
    await colorOptions(w)[1].trigger('click')
    await flush()
    expect(previewSrc(w)).toContain('default--brand-crimson.thumb.png')

    await colorOptions(w)[0].trigger('click')
    await flush()
    expect(previewSrc(w)).toContain('default--default.thumb.png')
    expect(colorOptions(w)[0].classes()).toContain('selected')
  })

  it('保存只提交两轴，不回传其它展示字段；成功后才显示「使用中」', async () => {
    const w = await mountPage()

    await colorOptions(w)[2].trigger('click')
    await flush()
    await (w.vm as any).save()
    await flush()

    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: 'brand-coral', bgGradientStrength: 100,
      layoutVariants: {},
      ...CARD_DEFAULTS,
    })
    expect(ElMessage.success).toHaveBeenCalledWith('已保存外观风格设置')
    expect(w.find('.pane-combo-line').text()).toContain('使用中')
  })

  // ===== 顶部主色浓度（第 3 步）：滑杆 → 遮罩即时预览 → 保存三值 =====
  const veil = (w: any) => w.find('.preview-scroll .strength-veil')
  const veilStyle = (w: any) => veil(w).attributes('style') || ''
  // 遮罩是 SVG：白层透明度在第一个 rect 的 fill-opacity。rect 必须带 mask，
  // 否则白层铺满整图会把卡片内文字一起冲淡；只盖到卡片顶的矩形又会让卡片外侧
  // 仍是原色深蓝、与混白后的顶栏割裂。两种回归都由这里的断言钉死。
  const veilAlphaAttr = (w: any) => veil(w).find('rect').attributes('fill-opacity')
  const veilMaskRef = (w: any) => veil(w).find('rect').attributes('mask')
  const veilMaskSrc = (w: any) => (veil(w).find('mask image').attributes('href') || '')

  it('第 3 步有浓度滑杆，默认 100% 原色：遮罩 opacity=0（不遮），白层按背景遮罩取区域', async () => {
    const w = await mountPage()

    expect(w.find('.strength-row').exists()).toBe(true)
    const slider = w.find('.strength-row input.el-slider')
    expect(slider.exists()).toBe(true)
    expect(slider.attributes('value')).toBe('100')
    expect(w.find('.strength-val').text()).toBe('100%')
    // 100% 时白层 fill-opacity=0，遮罩不显；但结构必须在：铺满整图 + mask 限定背景区域
    expect(veil(w).exists()).toBe(true)
    expect(veilAlphaAttr(w)).toBe('0')
    expect(veilStyle(w)).toContain('height: 100%')
    // 高度从 manifest 反算，不写死数字：换服务图会让内容底部整体变矮，
    // 硬编码会像 2026-11-18 那样悄悄红掉。
    const defaultH = JSON.parse(readFileSync(MANIFEST, 'utf-8')).contentBottoms.default + 80
    expect(veil(w).attributes('viewBox')).toBe(`0 0 375 ${defaultH}`)
    expect(veil(w).find('rect').attributes('height')).toBe(String(defaultH))
    expect(veilMaskRef(w)).toBe('url(#wc-veil-mask-preview)')
    expect(veilMaskSrc(w)).toContain('/theme-previews/masks/default.png')
  })

  it('拖低浓度：遮罩 opacity 实时变大、数值联动，保存带上新浓度', async () => {
    const w = await mountPage()

    await w.find('.strength-row input.el-slider').setValue('40')
    await flush()

    expect(w.find('.strength-val').text()).toBe('40%')
    // alpha = (100-40)/100 = 0.6，滑杆一动遮罩即时更新，不必重新切图
    expect(veilAlphaAttr(w)).toBe('0.6')
    expect(veilStyle(w)).toContain('height: 100%')
    // 大图浮层的遮罩必须同步（同一 viewBox / alpha，但 mask id 不能撞车）
    await w.find('.preview-zoom-btn').trigger('click')
    await flush()
    const zoomVeil = w.find('.zoom-scroll .strength-veil')
    expect(zoomVeil.attributes('style')).toBe(veilStyle(w))
    expect(zoomVeil.attributes('viewBox')).toBe(veil(w).attributes('viewBox'))
    expect(zoomVeil.find('rect').attributes('fill-opacity')).toBe('0.6')
    expect(zoomVeil.find('rect').attributes('mask')).toBe('url(#wc-veil-mask-zoom)')
    expect(veilMaskRef(w)).toBe('url(#wc-veil-mask-preview)')

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 40,
      layoutVariants: {},
      ...CARD_DEFAULTS,
    })
  })

  it('浓度滑到 0：值不被 || 吞掉，遮罩 opacity=1（顶部近白），保存的仍是 0', async () => {
    const w = await mountPage()

    await w.find('.strength-row input.el-slider').setValue('0')
    await flush()

    expect(w.find('.strength-val').text()).toBe('0%')
    expect(veilAlphaAttr(w)).toBe('1')
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 0,
      layoutVariants: {},
      ...CARD_DEFAULTS,
    })
  })

  it('浓度<50 时重绘深色公司名（PNG 白字会被遮罩冲淡），≥50 让原白字透出', async () => {
    const w = await mountPage()
    // 100%：白字原样透出，不重绘
    expect(veil(w).find('text').exists()).toBe(false)

    await w.find('.strength-row input.el-slider').setValue('40')
    await flush()
    const text = veil(w).find('text')
    expect(text.exists()).toBe(true)
    expect(text.text()).toBe('示例企业')
    expect(text.attributes('fill')).toBe('#333')
    // 背景块用主色混白（default 默认色 #1a8cff、alpha 0.6），盖住原白字避免双影
    const rects = veil(w).findAll('rect')
    expect(rects).toHaveLength(2)
    expect(rects[1].attributes('fill')).toBe('rgb(163, 209, 255)')

    // 阈值与真机 wxml 的 `< 50` 一致：50 仍是白字（不重绘）
    await w.find('.strength-row input.el-slider').setValue('50')
    await flush()
    expect(veil(w).find('text').exists()).toBe(false)
  })

  it('浓度遮罩按风格与 manifest 对账：画布高度、背景遮罩图四款都不漏不串', async () => {
    // 整图高 = contentBottom + 呼吸 20 + 底栏 60；遮罩图必须和预览图同尺寸，
    // 否则白层与背景错位，要么盖到卡片上，要么卡片外侧漏出原色深蓝。
    const manifest = JSON.parse(readFileSync(MANIFEST, 'utf-8'))
    // 组件里重绘公司名用的占位文案必须与生成脚本一致，否则遮罩里会叠出两种公司名
    expect(manifest.placeholders?.short_name).toBe('示例企业')
    const bottoms: Record<string, number> = manifest.contentBottoms
    const w = await mountPage()
    for (const sid of STYLE_IDS) {
      await styleCards(w)[STYLE_IDS.indexOf(sid)].trigger('click')
      await flush()
      const h = bottoms[sid] + 20 + 60
      expect(veil(w).attributes('viewBox'), `${sid} 画布高度应与 manifest 实测一致`)
        .toBe(`0 0 375 ${h}`)
      expect(veil(w).find('rect').attributes('height')).toBe(String(h))
      expect(veilMaskSrc(w), `${sid} 必须用自己风格的遮罩图`).toContain(`/theme-previews/masks/${sid}.png`)
      expect(existsSync(resolve(MASKS_DIR, `${sid}.png`)), `${sid} 遮罩图必须真实存在`)
        .toBe(true)
      expect(veilMaskRef(w)).toBe('url(#wc-veil-mask-preview)')
    }
  })

  it('load 读回非默认浓度；只改浓度也进「未保存」态，保存后回「使用中」', async () => {
    const w = await mountPage({ ...DEFAULT_LAYOUT, bgGradientStrength: 65 })

    expect(w.find('.strength-val').text()).toBe('65%')
    expect(veilAlphaAttr(w)).toBe('0.35')
    expect(w.find('.pane-combo-line').text()).toContain('使用中')

    await w.find('.strength-row input.el-slider').setValue('30')
    await flush()
    expect(w.find('.pane-combo-line').text()).not.toContain('使用中')
    await (w.vm as any).save()
    await flush()
    expect(w.find('.pane-combo-line').text()).toContain('使用中')
  })

  it('load 读回两轴，预览与保存都只用两轴', async () => {
    const w = await mountPage({
      ...DEFAULT_LAYOUT,
      styleId: 'teal', brandColorId: null,
    })

    expect(styleCards(w)[3].classes()).toContain('selected')
    expect(previewSrc(w)).toContain('teal--default.thumb.png')
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({ styleId: 'teal', brandColorId: null, bgGradientStrength: 100, layoutVariants: {}, ...CARD_DEFAULTS })
  })

  it('P5：load 读回跨风格组合，预览与保存都不丢两轴中的任何一维', async () => {
    const w = await mountPage({
      ...DEFAULT_LAYOUT,
      styleId: 'ink', brandColorId: 'brand-ocean',
    })

    expect(styleCards(w)[1].classes()).toContain('selected')
    expect(colorOptions(w)[5].classes()).toContain('selected')
    expect(previewSrc(w)).toContain('ink--brand-ocean.thumb.png')
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'ink', brandColorId: 'brand-ocean', bgGradientStrength: 100,
      layoutVariants: {},
      ...CARD_DEFAULTS,
    })
  })

  it('旧后端不下发 series：卡片不丢失，色系区给出升级提示', async () => {
    const w = await mountPage({
      styleId: 'default', brandColorId: null, templateEntitled: true,
      templates: STYLE_ITEMS.map(({ id, name, description, advanced, previewPrimary, previewSoft }) =>
        ({ id, name, description, advanced, previewPrimary, previewSoft })),
    })

    expect(styleCards(w)).toHaveLength(4)
    expect(w.text()).toContain('当前服务端版本未提供品牌配色清单')
    expect(previewSrc(w)).toContain('default--default.thumb.png')
  })

  it('单张预览图加载失败：只降级当前组合，重新加载会重试', async () => {
    const w = await mountPage()

    await previewShot(w).trigger('error')
    await flush()
    expect(previewShot(w).exists()).toBe(false)
    expect(w.find('.preview-fallback').exists()).toBe(true)
    expect(w.find('.preview-zoom-btn').exists()).toBe(false)

    await (w.vm as any).load()
    await flush()
    expect(previewShot(w).exists()).toBe(true)
  })

  it('查看大图：打开后随组合切换，可关闭，图降级时自动收起', async () => {
    const w = await mountPage()
    expect(w.find('.preview-zoom').exists()).toBe(false)

    await w.find('.preview-zoom-btn').trigger('click')
    await flush()
    expect(w.find('.preview-zoom').exists()).toBe(true)
    // 大图必须指回原图（750px 宽）：列表窗口用 460px 缩略图，浮层才是看清细节的地方。
    // `.thumb` 不能出现在这里，否则「查看大图」等于放大一张缩略图。
    const zoomSrc = w.find('.zoom-shot').attributes('src') || ''
    expect(zoomSrc).toContain('theme-previews/default--default.png')
    expect(zoomSrc).not.toContain('.thumb')
    expect(w.find('.zoom-note').text()).toContain('非真机截图')
    expect(w.find('.zoom-scroll').find('img.zoom-shot').exists()).toBe(true)

    await colorOptions(w)[1].trigger('click')
    await flush()
    const zoomSrc2 = w.find('.zoom-shot').attributes('src') || ''
    expect(zoomSrc2).toContain('theme-previews/default--brand-crimson.png')
    expect(zoomSrc2).not.toContain('.thumb')

    const closeBtn = w.findAll('.el-button').find((b: any) => b.text().includes('关闭'))
    expect(closeBtn).toBeDefined()
    await closeBtn!.trigger('click')
    await flush()
    expect(w.find('.preview-zoom').exists()).toBe(false)

    await w.find('.preview-zoom-btn').trigger('click')
    await flush()
    await w.find('.preview-zoom').trigger('click')
    await flush()
    expect(w.find('.preview-zoom').exists()).toBe(false)

    await w.find('.preview-zoom-btn').trigger('click')
    await flush()
    await previewShot(w).trigger('error')
    await flush()
    expect(w.find('.preview-zoom').exists()).toBe(false)
  })

  it('未开通高级模板：高级风格与色系置灰且点不动，切回默认仍放行', async () => {
    const w = await mountPage({ ...DEFAULT_LAYOUT, templateEntitled: false })

    expect(w.find('.el-alert').exists()).toBe(true)
    expect(w.text()).toContain('续费后自动恢复')
    expect(styleCards(w)[1].classes()).toContain('locked')
    expect(colorOptions(w)[1].classes()).toContain('locked')

    await styleCards(w)[1].trigger('click')
    await colorOptions(w)[1].trigger('click')
    await flush()
    expect(previewSrc(w)).toContain('default--default.thumb.png')

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({ styleId: 'default', brandColorId: null, bgGradientStrength: 100, layoutVariants: {}, ...CARD_DEFAULTS })
  })

  // 授权到期时后端仍允许「带着同一个组合」保存别的设置，前端不能把已选中的
  // 那款也锁死，否则客户连切回标准均衡都做不到。
  it('授权到期但已选中高级风格：该款不锁，仍可保存或切回默认款', async () => {
    const w = await mountPage({
      ...DEFAULT_LAYOUT,
      styleId: 'ink', brandColorId: null, templateEntitled: false,
    })

    expect(styleCards(w)[1].classes()).not.toContain('locked')
    expect(styleCards(w)[0].classes()).not.toContain('locked')

    await styleCards(w)[0].trigger('click')
    await flush()
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({ styleId: 'default', brandColorId: null, bgGradientStrength: 100, layoutVariants: {}, ...CARD_DEFAULTS })
  })

  it('清单为空：暴露的 templates 为空，父组件据此禁用保存', async () => {
    const w = await mountPage({ ...DEFAULT_LAYOUT, templates: [] })

    expect(styleCards(w)).toHaveLength(0)
    expect((w.vm as any).templates.length).toBe(0)
  })

  it('拉取失败：不白屏，仍能重新加载', async () => {
    mocks.getHomeLayout.mockRejectedValueOnce(new Error('500'))
    const w = await mountPage()
    expect(w.find('.guide-toggle').exists()).toBe(true)
    expect(w.find('.theme-preview').exists()).toBe(true)
  })

  it('保存失败：不提示成功，也不把未保存的组合标成「使用中」', async () => {
    mocks.saveHomeLayout.mockRejectedValueOnce(new Error('403'))
    const w = await mountPage()

    await styleCards(w)[1].trigger('click')
    await flush()
    await (w.vm as any).save()
    await flush()

    expect(ElMessage.success).not.toHaveBeenCalled()
    expect(w.find('.pane-combo-line').text()).not.toContain('使用中')
  })

  // ===== 模块变体（第 4 步）：白名单来自后端；default 不进 payload；未保存不显「使用中」 =====
  const variantSelects = (w: any) => w.findAll('.variant-row .el-select')

  it('变体白名单以服务端为准：换一份清单，下拉项与中文名都跟着变', async () => {
    mocks.getStylePresets.mockResolvedValueOnce({
      code: 0,
      data: { presets: [], variants: [{ module: 'hero', variants: ['default', 'badge'] }] },
    })
    const w = await mountPage()
    await flush()

    expect(variantSelects(w)).toHaveLength(1)
    const opts = w.findAll('.variant-row .el-option')
    expect(opts.map((o: any) => o.attributes('value'))).toEqual(['default', 'badge'])
    expect(opts[1].text()).toBe('工牌单栏')
    expect(w.text()).toContain('顶部名片卡')
  })

  it('选/取消变体：default 从组合里删掉，只有非 default 覆盖项进保存 payload', async () => {
    const w = await mountPage()
    await flush()

    expect(variantSelects(w)[0].attributes('value')).toBe('default')

    await variantSelects(w)[0].setValue('badge')
    await flush()
    expect(variantSelects(w)[0].attributes('value')).toBe('badge')
    // 只改变体也进「未保存」态，不能因为两轴没动就继续显示「使用中」
    expect(w.find('.pane-combo-line').text()).not.toContain('使用中')

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 100,
      layoutVariants: { hero: 'badge' },
      ...CARD_DEFAULTS,
    })
    expect(w.find('.pane-combo-line').text()).toContain('使用中')

    // 切回「跟随整体风格」：覆盖项被删掉，保存时是空对象（清空覆盖）
    await variantSelects(w)[0].setValue('default')
    await flush()
    expect(variantSelects(w)[0].attributes('value')).toBe('default')
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenLastCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 100,
      layoutVariants: {},
      ...CARD_DEFAULTS,
    })
  })

  it('load 读回变体：default 项被清掉，只留非 default 覆盖项', async () => {
    const w = await mountPage({
      ...DEFAULT_LAYOUT,
      layoutVariants: { hero: 'badge', profile: 'default', lead: 'default' },
      ...CARD_DEFAULTS,
    })
    await flush()

    expect(variantSelects(w)[0].attributes('value')).toBe('badge')
    expect(variantSelects(w)[1].attributes('value')).toBe('default')
    expect(w.find('.pane-combo-line').text()).toContain('使用中')

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 100,
      layoutVariants: { hero: 'badge' },
      ...CARD_DEFAULTS,
    })
  })

  it('白名单拉不到：变体选择区留空并提示，前 3 步照常保存', async () => {
    mocks.getStylePresets.mockRejectedValueOnce(new Error('500'))
    const w = await mountPage()
    await flush()

    expect(variantSelects(w)).toHaveLength(0)
    expect(w.text()).toContain('当前服务端版本未提供模块变体清单')

    await styleCards(w)[1].trigger('click')
    await flush()
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'ink', brandColorId: null, bgGradientStrength: 100,
      layoutVariants: {},
      ...CARD_DEFAULTS,
    })
  })

  it('页面说明写明「通用平台 / 不含真实客户资料 / 非真机截图 / 固定预览区 / 44 组合」（默认收起，展开可见）', async () => {
    const w = await mountPage()
    expect(w.find('.guide-body').exists()).toBe(false)
    await w.find('.guide-btn').trigger('click')
    await flush()
    expect(w.text()).toContain('本产品是通用平台')
    expect(w.text()).toContain('不含任何真实企业客户资料')
    expect(w.text()).toContain('不是真机截图')
    expect(w.text()).toContain('固定在一个位置')
    expect(w.text()).toContain('44 种组合')
  })

  // ===== 实时预览（设计 §14.6）：静态封面 + 变体实时渲染，同一套 token / .mv-* 规则 =====
  const modeBtns = (w: any) => w.findAll('.preview-mode .mode-btn')
  const liveFrame = (w: any) => w.find('iframe.live-frame')

  it('默认静态封面：有封面/实时两档切换，未选变体时提示两视图一致', async () => {
    const w = await mountPage()
    expect(modeBtns(w)).toHaveLength(2)
    expect(modeBtns(w)[0].text()).toContain('静态封面')
    expect(modeBtns(w)[1].text()).toContain('实时变体')
    expect(modeBtns(w)[0].classes()).toContain('active')
    expect(previewShot(w).exists()).toBe(true)
    expect(liveFrame(w).exists()).toBe(false)
    expect(w.text()).toContain('未选变体或背景，两视图一致')
  })

  it('选了非默认变体：自动切实时预览，iframe 装了对应 .mv-* 规则与根节点 class', async () => {
    const w = await mountPage()
    await variantSelects(w)[0].setValue('badge')
    await flush()

    expect(modeBtns(w)[1].classes()).toContain('active')
    expect(previewShot(w).exists()).toBe(false)
    expect(liveFrame(w).exists()).toBe(true)
    const src = liveFrame(w).attributes('srcdoc') || ''
    expect(src).toContain('class="phone mv-hero--badge"')
    expect(src).toContain('.mv-hero--badge .emp-card')
    expect(src).not.toContain('__WC_')
    expect(w.text()).toContain('变体实时预览 · 非真机截图')
  })

  it('实时预览画布按内容底边自适应：不裁掉业务服务、不留大片空白', async () => {
    const w = await mountPage()
    await variantSelects(w)[0].setValue('magazine')
    await flush()
    const frame = liveFrame(w)
    expect(frame.exists()).toBe(true)
    const phone = { style: {} as Record<string, string> }
    const doc = {
      documentElement: { style: {} as Record<string, string> },
      body: { style: {} as Record<string, string> },
      querySelector: (sel: string) => (sel === '.phone' ? phone : null),
      querySelectorAll: (sel: string) => {
        expect(sel).toBe('.card, .section')
        return [
          { getBoundingClientRect: () => ({ bottom: 1121 }) },
          { getBoundingClientRect: () => ({ bottom: 1328 }) },
        ]
      },
    }
    Object.defineProperty(frame.element, 'contentDocument', { value: doc, configurable: true })
    await frame.trigger('load')
    await flush()
    // 1328 + 12(间隙) + 60(底栏) + 20(底部留白) = 1420
    expect(doc.documentElement.style.height).toBe('1420px')
    expect(doc.body.style.height).toBe('1420px')
    expect(phone.style.height).toBe('1420px')
    expect(liveFrame(w).attributes('style')).toContain('1420px')
  })

  it('变体切回 default：自动回到静态封面', async () => {
    const w = await mountPage()
    await variantSelects(w)[0].setValue('sidebar')
    await flush()
    expect(liveFrame(w).exists()).toBe(true)

    await variantSelects(w)[0].setValue('default')
    await flush()
    expect(modeBtns(w)[0].classes()).toContain('active')
    expect(liveFrame(w).exists()).toBe(false)
    expect(previewShot(w).exists()).toBe(true)
  })

  it('手动切换：静态封面可点进实时看（即使没选变体），再点回封面', async () => {
    const w = await mountPage()
    await modeBtns(w)[1].trigger('click')
    await flush()
    expect(liveFrame(w).exists()).toBe(true)
    // 无变体 → 根节点空 class、无 .mv-* 规则（视觉零突变）
    const src = liveFrame(w).attributes('srcdoc') || ''
    expect(src).toContain('class="phone "')
    expect(src).not.toContain('.mv-')

    await modeBtns(w)[0].trigger('click')
    await flush()
    expect(liveFrame(w).exists()).toBe(false)
    expect(previewShot(w).exists()).toBe(true)
  })

  it('load 读回存量变体：直接落在实时预览，不等用户再点', async () => {
    const w = await mountPage({ ...DEFAULT_LAYOUT, layoutVariants: { hero: 'portrait' } })
    await flush()
    expect(modeBtns(w)[1].classes()).toContain('active')
    expect(liveFrame(w).exists()).toBe(true)
    expect(liveFrame(w).attributes('srcdoc') || '').toContain('class="phone mv-hero--portrait"')
  })

  it('实时/封面切换不影响保存 payload（仍只提交四步的组合）', async () => {
    const w = await mountPage()
    await variantSelects(w)[0].setValue('badge')
    await modeBtns(w)[0].trigger('click') // 切回封面再保存
    await flush()
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 100,
      layoutVariants: { hero: 'badge' },
      ...CARD_DEFAULTS,
    })
  })
})

// ===== 整套预设一键套用：白名单与预设组合均由后端下发，展开为 layoutVariants 保存 =====
const PRESETS = [
  { id: 'compat-default', name: '标准均衡（兼容）', description: '沿用现有版式', legacyStyleId: 'default', variants: {} },
  { id: 'preset-magazine', name: '杂志封面', description: '方角大图与左名右文', variants: { hero: 'magazine', profile: 'magazine', achievements: 'magazine', services: 'magazine' } },
  { id: 'preset-directory', name: '商务名录', description: '细线表格与高信息密度', variants: { hero: 'directory', profile: 'directory', achievements: 'directory', services: 'directory' } },
  { id: 'preset-gallery', name: '画廊展陈', description: '圆角大图与居中留白', variants: { hero: 'gallery', profile: 'gallery', achievements: 'gallery', services: 'gallery' } },
]

describe('content/MpTheme（整套预设一键套用）', () => {
  const variantSelects = (w: any) => w.findAll('.variant-row .el-select')
  const modeBtns = (w: any) => w.findAll('.preview-mode .mode-btn')
  beforeEach(() => {
    mocks.getHomeLayout.mockReset()
    mocks.saveHomeLayout.mockClear()
    mocks.getStylePresets.mockReset()
    mocks.getStylePresets.mockResolvedValue({
      code: 0,
      data: { presets: PRESETS, variants: VARIANT_DEFS },
    })
    ;(ElMessage.success as any).mockClear()
  })

  it('展示可套用预设，兼容预设不混入；点一套即展开为 layoutVariants 并切实时预览', async () => {
    const w = await mountPage()
    const cards = w.findAll('.preset-card')
    expect(cards).toHaveLength(3)
    expect(cards[0].text()).toContain('杂志封面')
    expect(w.find('.preset-status').text()).toBe('跟随整体风格')

    await cards[0].trigger('click')
    await flush()
    expect(cards[0].classes()).toContain('selected')
    expect(w.find('.preset-status').text()).toBe('已套用：杂志封面')
    expect(modeBtns(w)[1].classes()).toContain('active')
    // 第 4 步逐模块下拉同步反映预设组合
    expect(variantSelects(w)[0].attributes('value')).toBe('magazine')
    expect(variantSelects(w)[1].attributes('value')).toBe('magazine')
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 100,
      layoutVariants: { hero: 'magazine', profile: 'magazine', achievements: 'magazine', services: 'magazine' },
      ...CARD_DEFAULTS,
    })
  })

  it('套用整套预设后再逐模块微调 → 显示自定义态、预设不再高亮，保存微调后的组合', async () => {
    const w = await mountPage()
    await w.findAll('.preset-card')[1].trigger('click')
    await flush()
    expect(w.find('.preset-status').text()).toBe('已套用：商务名录')

    await variantSelects(w)[0].setValue('sidebar')
    await flush()
    expect(w.find('.preset-status').text()).toBe('自定义（已逐模块微调）')
    expect(w.findAll('.preset-card')[1].classes()).not.toContain('selected')
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 100,
      layoutVariants: { hero: 'sidebar', profile: 'directory', achievements: 'directory', services: 'directory' },
      ...CARD_DEFAULTS,
    })
  })

  it('跟随整体风格（清空模块覆盖）→ 空对象保存、回到静态封面、T61 零突变基线', async () => {
    const w = await mountPage({ ...DEFAULT_LAYOUT, layoutVariants: { hero: 'sidebar' } })
    await flush()
    expect(w.find('.preset-status').text()).toBe('自定义（已逐模块微调）')
    await w.find('.preset-clear').trigger('click')
    await flush()
    expect(w.find('.preset-status').text()).toBe('跟随整体风格')
    expect(modeBtns(w)[0].classes()).toContain('active')
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 100,
      layoutVariants: {},
      ...CARD_DEFAULTS,
    })
  })

  it('整套预设区常开，第 4 步逐模块选择独立生效', async () => {
    const w = await mountPage()
    expect(w.find('.preset-apply').exists()).toBe(true)
    expect(variantSelects(w)).toHaveLength(VARIANT_DEFS.length)
    await variantSelects(w)[0].setValue('badge')
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 100,
      layoutVariants: { hero: 'badge' },
      ...CARD_DEFAULTS,
    })
  })
})

describe('content/MpTheme（页面排版）', () => {
  beforeEach(() => {
    mocks.getHomeLayout.mockReset()
    mocks.saveHomeLayout.mockClear()
    mocks.getStylePresets.mockReset()
    mocks.getStylePresets.mockResolvedValue({
      code: 0,
      data: { presets: PRESETS, variants: VARIANT_DEFS },
    })
  })

  it('顶部使用说明默认收起，点击后展示结构化内容', async () => {
    const w = await mountPage()
    expect(w.find('.guide-body').exists()).toBe(false)
    expect(w.find('.guide-btn').attributes('aria-expanded')).toBe('false')
    await w.find('.guide-btn').trigger('click')
    await flush()
    expect(w.find('.guide-body').exists()).toBe(true)
    expect(w.find('.guide-btn').attributes('aria-expanded')).toBe('true')
    expect(w.find('.guide-body').text()).toContain('六步配置')
    expect(w.find('.guide-body').text()).toContain('预览与生效')
  })

  it('整套预设卡片展示模块变体标签网格，选中态带「已套用」徽标', async () => {
    const w = await mountPage()
    const card = w.findAll('.preset-card')[0]
    expect(card.findAll('.preset-tag')).toHaveLength(4)
    expect(card.find('.preset-tag').text()).toContain('名片')
    expect(card.text()).toContain('杂志封面')
    expect(card.find('.preset-check').exists()).toBe(false)
    await card.trigger('click')
    await flush()
    expect(w.findAll('.preset-card')[0].find('.preset-check').text()).toBe('已套用')
  })

  it('清空覆盖按钮位于预设标题行右侧，不单独占卡片下方一行', async () => {
    const w = await mountPage()
    await w.findAll('.preset-card')[0].trigger('click')
    await flush()
    const head = w.find('.preset-apply-head')
    expect(head.find('.preset-clear').exists()).toBe(true)
    expect(head.find('.preset-apply-title').exists()).toBe(true)
    expect(w.find('.preset-apply > .preset-clear').exists()).toBe(false)
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'MpTheme.vue'), 'utf-8')
    expect(src).toMatch(/\.preset-apply-head\s*\{[^}]*justify-content:\s*space-between/)
    expect(src).toMatch(/\.preset-clear\s*\{[^}]*flex:\s*none/)
  })
})

// ===== 0095：背景（第 5 步：整页背景 + 名片卡背景） + 375×812 真机比例 =====
const BG_ITEMS = [
  { id: 'cbg-noir-gold', name: '黑金流纹', category: 'cardbg', style: 'premium', file: 'cardbgs/cbg-noir-gold.jpg', thumb: 'thumbs/cardbgs/cbg-noir-gold.jpg', width: 750, height: 520, tags: [] },
  { id: 'cbg-tech-grid', name: '科技网格', category: 'cardbg', style: 'tech', file: 'cardbgs/cbg-tech-grid.jpg', thumb: 'thumbs/cardbgs/cbg-tech-grid.jpg', width: 750, height: 520, tags: [] },
]
const BG_URL = '/api/assets/file/cardbgs/cbg-noir-gold.jpg'
const PAGE_BG_URL = '/uploads/t/1/page-bg.jpg'

describe('content/MpTheme（0095 背景 + 375×812 真机比例）', () => {
  const modeBtns = (w: any) => w.findAll('.preview-mode .mode-btn')
  const liveFrame = (w: any) => w.find('iframe.live-frame')
  const liveSrc = (w: any) => liveFrame(w).attributes('srcdoc') || ''
  const bgThumbs = (w: any) => w.findAll('.bg-strip .bg-thumb')
  const pageBg = (w: any) => w.find('.page-bg')
  const cardBg = (w: any) => w.find('.card-bg')

  beforeEach(() => {
    mocks.getHomeLayout.mockReset()
    mocks.saveHomeLayout.mockClear()
    mocks.getStylePresets.mockReset()
    mocks.getStylePresets.mockResolvedValue({ code: 0, data: { presets: [], variants: VARIANT_DEFS } })
    mocks.listLibrary.mockReset()
    mocks.listLibrary.mockResolvedValue({ code: 0, data: { items: BG_ITEMS } })
    ;(ElMessage.success as any).mockClear()
  })

  it('页面共 6 步：整体风格 / 品牌配色与顶部浓度 / 模块变体 / 背景 / 名片 LOGO / 封面图名称', async () => {
    const w = await mountPage()
    await flush()
    const steps = w.findAll('.picker-step')
    expect(steps).toHaveLength(6)
    expect(steps.map((s: any) => s.find('h4').text())).toEqual([
      '整体风格', '品牌配色', '模块变体', '背景', '名片 LOGO', '封面图名称',
    ])
    // 顶部主色浓度并入第 2 步品牌配色；转发缩略图与标题模板已迁出到「对外物料」页
    expect(steps[1].findAll('.strength-row')).toHaveLength(1)
    expect(steps[5].find('.share-cover-field').exists()).toBe(false)
    expect(steps[5].find('.share-title-field').exists()).toBe(false)
    expect(steps[4].findAll('.el-form-item label').some((l: any) => l.text() === 'LOGO 位置')).toBe(true)
    expect(steps[5].findAll('.el-form-item label').some((l: any) => l.text() === '名称预设')).toBe(true)
    expect(steps[5].text()).toContain('名称预设')
    // 展示信息与员工自助不再出现在外观页：唯一入口分别是「内容与展示」页与「员工管理」页
    expect(w.findAll('.field-chip')).toHaveLength(0)
    expect(w.findAll('.staff-switch-row')).toHaveLength(0)
    // 默认无背景：名片卡无背景按钮选中、整页无预览
    expect(bgThumbs(w)).toHaveLength(3)
    expect(w.find('.bg-thumb-none').classes()).toContain('selected')
    expect(w.findAll('.strength-row')).toHaveLength(1)
    expect(pageBg(w).find('.bg-preview').exists()).toBe(false)
    expect(mocks.listLibrary).toHaveBeenCalledWith({ type: 'cardbg', size: 60 })
    // 预览区底部状态条：无背景 / 信息全显示
    expect(w.find('.card-status').text()).toContain('名片卡背景：无背景')
    expect(w.find('.card-status').text()).toContain('信息全显示')
  })

  it('整页背景：上传后出现遮罩滑杆与版式预览，拖遮罩即时变深浅，保存提交 bgImage/bgMask', async () => {
    const w = await mountPage()
    await flush()

    await pageBg(w).find('.uf-stub').setValue(PAGE_BG_URL)
    await flush()
    const rows = pageBg(w).findAll('.strength-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].find('.strength-label').text()).toBe('遮罩浓度')
    expect(rows[0].find('.strength-val').text()).toBe('0%')
    const preview = pageBg(w).find('.bg-preview')
    expect(preview.exists()).toBe(true)
    expect(preview.find('.bg-preview-img').attributes('src')).toBe(PAGE_BG_URL)
    expect(preview.find('.bg-preview-mask').attributes('style')).toContain('0')
    expect(w.find('.card-status').text()).toContain('整页背景已设')

    await rows[0].find('input.el-slider').setValue('55')
    await flush()
    expect(pageBg(w).find('.strength-row .strength-val').text()).toBe('55%')
    expect(pageBg(w).find('.bg-preview-mask').attributes('style')).toContain('0.55')

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 100,
      layoutVariants: {},
      ...CARD_DEFAULTS,
      bgImage: PAGE_BG_URL,
      bgMask: 55,
    })
  })

  it('整页背景：点预览打开原图查看器；「清除背景」把图与遮罩一起归零', async () => {
    const w = await mountPage({ ...DEFAULT_LAYOUT, bgImage: PAGE_BG_URL, bgMask: 70 })
    await flush()
    await pageBg(w).find('.bg-preview').trigger('click')
    await flush()
    expect(w.find('.image-viewer').exists()).toBe(true)
    await w.find('.image-viewer').trigger('click')
    await flush()
    expect(w.find('.image-viewer').exists()).toBe(false)

    const clear = pageBg(w).findAll('.el-button').find((b: any) => b.text() === '清除背景')!
    await clear.trigger('click')
    await flush()
    expect(pageBg(w).find('.bg-preview').exists()).toBe(false)
    expect(w.find('.card-status').text()).not.toContain('整页背景已设')
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(expect.objectContaining({ bgImage: '', bgMask: 0 }))
  })

  it('load 读回整页背景与遮罩：预览同步，未改动时保存原样写回并保持「使用中」', async () => {
    const w = await mountPage({ ...DEFAULT_LAYOUT, bgImage: PAGE_BG_URL, bgMask: 30 })
    await flush()
    expect(pageBg(w).find('.bg-preview-mask').attributes('style')).toContain('0.3')
    expect(w.find('.pane-combo-line').text()).toContain('使用中')
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(expect.objectContaining({
      bgImage: PAGE_BG_URL,
      bgMask: 30,
    }))
  })

  it('点选名片卡背景素材：自动切实时预览、注入 has-bg 与反白规则、保存带上背景与遮罩', async () => {
    const w = await mountPage()
    await flush()

    await bgThumbs(w)[1].trigger('click')
    await flush()

    expect(bgThumbs(w)[1].classes()).toContain('selected')
    expect(bgThumbs(w)[0].classes()).not.toContain('selected')
    expect(modeBtns(w)[1].classes()).toContain('active')
    expect(liveFrame(w).exists()).toBe(true)
    const src = liveSrc(w)
    expect(src).toContain('class="card emp-card has-bg"')
    expect(src).toContain(`background-image:url('${BG_URL}')`)
    expect(src).toContain('.card.emp-card.has-bg::before')
    expect(src).toContain('rgba(0,0,0,0.4)') // 默认遮罩 40%
    expect(src).toContain('.card.emp-card.has-bg .ec-name')
    expect(src).toContain('color:#fff')
    // 有覆盖项时不再提示「两视图一致」
    expect(w.find('.mode-hint').exists()).toBe(false)
    // 状态条显示背景名与遮罩
    expect(w.find('.card-status').text()).toContain('名片卡背景：黑金流纹')
    expect(w.find('.card-status').text()).toContain('名片卡遮罩 40%')

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 100,
      layoutVariants: {},
      ...CARD_DEFAULTS,
      cardBgImage: BG_URL,
      cardBgMask: 40,
    })
  })

  it('名片卡遮罩滑杆：拖动即时更新预览里的蒙层透明度，保存新值；点回无背景可清空', async () => {
    const w = await mountPage()
    await flush()
    await bgThumbs(w)[1].trigger('click')
    await flush()

    const rows = cardBg(w).findAll('.strength-row')
    expect(rows).toHaveLength(1)
    const maskRow = rows[0]
    expect(maskRow.find('.strength-label').text()).toBe('遮罩浓度')
    expect(maskRow.find('.strength-val').text()).toBe('40%')

    await maskRow.find('input.el-slider').setValue('75')
    await flush()
    expect(cardBg(w).find('.strength-row .strength-val').text()).toBe('75%')
    expect(liveSrc(w)).toContain('rgba(0,0,0,0.75)')
    expect(w.find('.card-status').text()).toContain('名片卡遮罩 75%')

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(expect.objectContaining({
      cardBgImage: BG_URL,
      cardBgMask: 75,
    }))

    // 点「无背景」清空：回静态封面（无其它覆盖项时），状态条回到无背景
    await w.find('.bg-thumb-none').trigger('click')
    await flush()
    expect(w.find('.bg-thumb-none').classes()).toContain('selected')
    expect(modeBtns(w)[0].classes()).toContain('active')
    expect(w.find('.card-status').text()).toContain('名片卡背景：无背景')
  })

  it('展示信息只读：后端下发的隐藏项在实时预览与状态条同步，本页不提交 6 个 show* 字段', async () => {
    const w = await mountPage({
      ...DEFAULT_LAYOUT,
      cardBgImage: BG_URL,
      cardBgMask: 60,
      showContactEmail: false,
      showContactAddress: false,
    })
    await flush()

    expect(bgThumbs(w)[1].classes()).toContain('selected')
    expect(modeBtns(w)[1].classes()).toContain('active')
    const src = liveSrc(w)
    expect(src).toContain('class="card emp-card has-bg"')
    expect(src).toContain('rgba(0,0,0,0.6)')
    expect(src).toContain('.ec-col-r .ec-line:last-child{display:none;}')
    expect(src).toContain('.card.emp-card .ec-addr{display:none;}')
    expect(w.find('.card-status').text()).toContain('名片卡背景：黑金流纹')
    expect(w.find('.card-status').text()).toContain('名片卡遮罩 60%')
    expect(w.find('.card-status').text()).toContain('已隐藏：邮箱 / 地址')
    expect(w.find('.pane-combo-line').text()).toContain('使用中')
    // 本页没有任何可点的展示信息开关（唯一编辑入口在「内容与展示」页）
    expect(w.findAll('.field-chip')).toHaveLength(0)

    await (w.vm as any).save()
    await flush()
    const payload: any = mocks.saveHomeLayout.mock.calls.at(-1)![0]
    expect(payload).toMatchObject({ cardBgImage: BG_URL, cardBgMask: 60 })
    for (const k of [
      'showCompanyNameOnCard', 'showCaseButton', 'showContactPhone',
      'showContactLandline', 'showContactEmail', 'showContactAddress',
    ]) {
      expect(payload, `${k} 不应由外观页提交`).not.toHaveProperty(k)
    }
  })

  it('0108 海报入口卡片只读：showPosterCard=false 自动切实时预览并隐藏卡片，外观页不提交该字段', async () => {
    const w = await mountPage({ ...DEFAULT_LAYOUT, showPosterCard: false })
    await flush()

    // 静态封面 PNG 画不出显隐，必须自动落到实时预览并注入隐藏 CSS
    expect(modeBtns(w)[1].classes()).toContain('active')
    const src = liveSrc(w)
    expect(src).toContain('<div class="section mp-poster-entry"')
    expect(src).toContain('.phone .mp-poster-entry{display:none;}')
    expect(w.find('.card-status').text()).toContain('已隐藏：生成名片海报')

    await (w.vm as any).save()
    await flush()
    const payload: any = mocks.saveHomeLayout.mock.calls.at(-1)![0]
    expect(payload).not.toHaveProperty('showPosterCard')
  })

  it('旧后端不下发新字段：缺省无背景 / 遮罩 40 / 全显示，静态封面与「使用中」零突变', async () => {
    const w = await mountPage({ ...DEFAULT_LAYOUT })
    await flush()

    expect(w.find('.bg-thumb-none').classes()).toContain('selected')
    expect(modeBtns(w)[0].classes()).toContain('active')
    expect(w.find('.card-status').text()).toContain('信息全显示')
    expect(w.find('.pane-combo-line').text()).toContain('使用中')
    expect(w.find('.mode-hint').text()).toBe('未选变体或背景，两视图一致')

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 100,
      layoutVariants: {},
      ...CARD_DEFAULTS,
    })
  })

  it('素材拉不到：背景区留空并提示升级，其它步骤照常保存', async () => {
    mocks.listLibrary.mockRejectedValueOnce(new Error('500'))
    const w = await mountPage()
    await flush()

    expect(w.findAll('.bg-thumb')).toHaveLength(0)
    expect(w.text()).toContain('当前服务端版本未提供名片卡背景素材')
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalled()
  })

  it('预览窗按 375×812 真机比例显示，并在提示里写明', async () => {
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'MpTheme.vue'), 'utf-8')
    expect(src).toMatch(/\.theme-preview\s*\{[^}]*aspect-ratio:\s*375 \/ 812/)
    const w = await mountPage()
    expect(w.find('.pane-hint').text()).toContain('375×812 真机比例')
  })
})

// ===== 外观页边界守门（转发缩略图与标题模板已迁到「对外物料」页） =====
describe('content/MpTheme（外观页边界）', () => {
  beforeEach(() => {
    mocks.getHomeLayout.mockReset()
    mocks.saveHomeLayout.mockClear()
    mocks.getStylePresets.mockReset()
    mocks.getStylePresets.mockResolvedValue({ code: 0, data: { presets: [], variants: VARIANT_DEFS } })
    mocks.listLibrary.mockReset()
    mocks.listLibrary.mockResolvedValue({ code: 0, data: { items: BG_ITEMS } })
    ;(ElMessage.success as any).mockClear()
  })

  it('外观页不渲染分享封面与转发标题模板，保存也不提交 share* 字段', async () => {
    const w = await mountPage()
    await flush()
    expect(w.find('.share-cover-field').exists()).toBe(false)
    expect(w.find('.share-title-field').exists()).toBe(false)
    await (w.vm as any).save()
    await flush()
    const payload: any = mocks.saveHomeLayout.mock.calls.at(-1)![0]
    expect(payload).not.toHaveProperty('shareCover')
    expect(payload).not.toHaveProperty('shareTitleTemplate')
  })

  it('员工自助开关不在外观页：不渲染两个开关，保存也不提交 staff* 字段', async () => {
    const w = await mountPage()
    await flush()
    expect(w.findAll('.staff-switch-row')).toHaveLength(0)
    expect(w.text()).not.toContain('允许员工自选整体风格')
    await (w.vm as any).save()
    await flush()
    const payload: any = mocks.saveHomeLayout.mock.calls.at(-1)![0]
    expect(payload).not.toHaveProperty('staffStyleEnabled')
    expect(payload).not.toHaveProperty('staffCardBgEnabled')
  })

  it('外观页不再暴露 refreshShowFields：展示信息只在「内容与展示」页可改', async () => {
    const w = await mountPage()
    await flush()
    expect((w.vm as any).refreshShowFields).toBeUndefined()
  })

  it('手机端实时预览改全屏浮层：默认收起，点按钮打开、点关闭回到风格卡', async () => {
    const desktop = await mountPage()
    expect(desktop.find('.preview-pane').exists()).toBe(true)
    expect(desktop.find('.phone-preview-bar').exists()).toBe(false)
    desktop.unmount()

    bp.isPhone.value = true
    const w = await mountPage()
    await flush()
    expect(w.find('.mp-theme-card').classes()).toContain('phone-mode')
    expect(w.find('.phone-preview-bar').exists()).toBe(true)
    expect(w.find('.preview-pane').exists()).toBe(false)
    const open = w.findAll('.phone-preview-bar .el-button').find((b: any) => b.text() === '实时预览')
    expect(open).toBeDefined()
    await open!.trigger('click')
    await flush()
    expect(w.find('.preview-pane.pv-overlay').exists()).toBe(true)
    const close = w.findAll('.preview-pane .el-button').find((b: any) => b.text() === '关闭预览')
    expect(close).toBeDefined()
    await close!.trigger('click')
    await flush()
    expect(w.find('.preview-pane').exists()).toBe(false)
  })
})

// ===== 第 4 项迁入：名片 LOGO / 封面图名称（预设、底档与白名单守门） =====
const API_TS = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../../api/content.ts'),
  'utf-8'
)
function unionValues(name: string): string[] {
  const m = API_TS.match(new RegExp(`export type ${name} = ([^\\n]+)`))
  if (!m) throw new Error(`找不到类型 ${name}`)
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1])
}
function formItemByLabel(w: any, label: string) {
  const item = w.findAll('.el-form-item').find((i: any) => i.find('label').text() === label)
  if (!item) throw new Error('找不到表单项：' + label)
  return item
}
async function pickRadio(w: any, label: string, optionText: string) {
  const radio = formItemByLabel(w, label)
    .findAll('.el-radio')
    .find((r: any) => r.text() === optionText)
  if (!radio) throw new Error(`「${label}」里找不到选项：${optionText}`)
  await radio.trigger('click')
  await flush()
}
function chipLabels(w: any, formLabel: string): string[] {
  return formItemByLabel(w, formLabel).findAll('.preset-chip').map((c: any) => c.text())
}
function chipOn(w: any, formLabel: string, label: string): boolean {
  const chip = formItemByLabel(w, formLabel)
    .findAll('.preset-chip')
    .find((c: any) => c.text() === label)
  if (!chip) throw new Error(`「${formLabel}」里找不到预设：${label}`)
  return chip.classes().includes('preset-chip--on')
}

describe('content/MpTheme（迁入的名片 LOGO 与封面图名称）', () => {
  beforeEach(() => {
    bp.isPhone.value = false
    mocks.getHomeLayout.mockReset()
    mocks.saveHomeLayout.mockClear()
    mocks.getStylePresets.mockReset()
    mocks.getStylePresets.mockResolvedValue({ code: 0, data: { presets: [], variants: VARIANT_DEFS } })
    mocks.listLibrary.mockReset()
    mocks.listLibrary.mockResolvedValue({ code: 0, data: { items: BG_ITEMS } })
    ;(ElMessage.success as any).mockClear()
  })

  it('两组预设条都渲染出来了，每组都带一个「自定义」状态位；默认高亮「标准」「跟随风格」', async () => {
    const w = await mountPage()
    for (const [label, n] of [['LOGO 预设', 4], ['名称预设', 4]] as const) {
      const labels = chipLabels(w, label)
      expect(labels.length, `${label} 药丸数量不对`).toBe(n + 1)
      expect(labels[labels.length - 1], `${label} 缺少自定义状态位`).toBe('自定义')
    }
    expect(chipOn(w, 'LOGO 预设', '标准')).toBe(true)
    expect(chipOn(w, '名称预设', '跟随风格')).toBe(true)
    expect(chipOn(w, '名称预设', '自定义')).toBe(false)
  })

  it('点预设一次写全该组所有字段，保存提交的就是这一套', async () => {
    const w = await mountPage()
    await pickRadio(w, '名称字号', '大')
    expect(chipOn(w, '名称预设', '自定义')).toBe(true)
    await formItemByLabel(w, '名称预设').findAll('.preset-chip')
      .find((c: any) => c.text() === '海报标题')!.trigger('click')
    await flush()
    expect([(w.vm as any).coverNameAlign, (w.vm as any).coverNameFont, (w.vm as any).coverNameWeight,
      (w.vm as any).coverNameStyle, (w.vm as any).coverNameSize])
      .toEqual(['center', 'sans', 'bold', 'normal', 'large'])

    await formItemByLabel(w, 'LOGO 预设').findAll('.preset-chip')
      .find((c: any) => c.text() === '醒目')!.trigger('click')
    await flush()
    expect([(w.vm as any).logoSize, (w.vm as any).logoAlign]).toEqual(['large', 'center'])

    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      styleId: 'default', brandColorId: null, bgGradientStrength: 100,
      layoutVariants: {},
      ...CARD_DEFAULTS,
      coverNameAlign: 'center', coverNameFont: 'sans', coverNameWeight: 'bold',
      coverNameStyle: 'normal', coverNameSize: 'large',
      logoSize: 'large', logoAlign: 'center',
    })
  })

  it('点完预设再微调一档：高亮掉回「自定义」，已改的值不被回滚', async () => {
    const w = await mountPage()
    await formItemByLabel(w, '名称预设').findAll('.preset-chip')
      .find((c: any) => c.text() === '海报标题')!.trigger('click')
    await flush()
    expect(chipOn(w, '名称预设', '海报标题')).toBe(true)
    await pickRadio(w, '名称字号', '中（默认）')
    expect(chipOn(w, '名称预设', '海报标题')).toBe(false)
    expect(chipOn(w, '名称预设', '自定义')).toBe(true)
    const vm = w.vm as any
    expect([vm.coverNameAlign, vm.coverNameFont, vm.coverNameWeight, vm.coverNameStyle])
      .toEqual(['center', 'sans', 'bold', 'normal'])
    expect(vm.coverNameSize).toBe('medium')
  })

  it('载入从不「应用」预设：自定义组合原样保留并原样提交', async () => {
    const custom = {
      ...DEFAULT_LAYOUT,
      coverNameAlign: 'right', coverNameFont: 'fangsong',
      coverNameWeight: 'bold', coverNameStyle: 'italic', coverNameSize: 'large',
      featDotStyle: 'bar', featDotColor: 'amber', featDotSize: 'small', featDotAlign: 'left',
      logoSize: 'small', logoAlign: 'right',
    }
    const w = await mountPage(custom)
    expect(chipOn(w, '名称预设', '自定义')).toBe(true)
    expect(chipOn(w, 'LOGO 预设', '自定义')).toBe(true)
    await (w.vm as any).save()
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({
        coverNameAlign: 'right', coverNameFont: 'fangsong',
        coverNameWeight: 'bold', coverNameStyle: 'italic', coverNameSize: 'large',
        logoSize: 'small', logoAlign: 'right',
      })
    )
    const payload: any = mocks.saveHomeLayout.mock.calls.at(-1)![0]
    expect(payload).not.toHaveProperty('shareCover')
    expect(payload).not.toHaveProperty('shareTitleTemplate')
  })

  it('预设里的每个值都在后端白名单内，底层档位一个不少（1080 / 12）', () => {
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'MpTheme.vue'), 'utf-8')
    const UNIONS: Record<string, string[]> = {
      CoverNameAlign: unionValues('CoverNameAlign'),
      CoverNameFont: unionValues('CoverNameFont'),
      CoverNameWeight: unionValues('CoverNameWeight'),
      CoverNameStyle: unionValues('CoverNameStyle'),
      CoverNameSize: unionValues('CoverNameSize'),
      LogoSize: unionValues('LogoSize'),
      LogoAlign: unionValues('LogoAlign'),
    }
    expect(UNIONS.CoverNameAlign.length).toBe(4)
    expect(UNIONS.CoverNameFont.length).toBe(10)

    const COVER_MAP: Record<string, string> = {
      align: 'CoverNameAlign', font: 'CoverNameFont', weight: 'CoverNameWeight',
      style: 'CoverNameStyle', size: 'CoverNameSize',
    }
    const LOGO_MAP: Record<string, string> = { size: 'LogoSize', align: 'LogoAlign' }
    const tuples = [...src.matchAll(/v:\s*\{([^}]*)\}/g)].map((m) => m[1])
    expect(tuples.length, '预设元组数量和预期不一致').toBe(8) // 4 名称 + 4 LOGO
    let checked = 0
    for (const body of tuples) {
      const pairs = [...body.matchAll(/(\w+):\s*'([^']+)'/g)].map((m) => ({ k: m[1], v: m[2] }))
      const map = pairs.some((p) => p.k === 'font') ? COVER_MAP : LOGO_MAP
      for (const { k, v } of pairs) {
        const bucket = map[k]
        expect(bucket, `元组 ${body.trim()} 里出现了预期外的字段 ${k}`).toBeTruthy()
        expect(UNIONS[bucket], `预设里 ${k}='${v}' 不在 ${bucket} 白名单里`).toContain(v)
        checked++
      }
    }
    expect(checked).toBe(28)

    // 模板顺序：第 5 步 LOGO → 第 6 步封面图名称
    const logoStart = src.indexOf('label="LOGO 位置"')
    expect(logoStart).toBeGreaterThan(-1)
    const logo = src.slice(logoStart, src.indexOf('label="LOGO 预设"', logoStart))
    for (const v of UNIONS.LogoSize) expect(logo, `LOGO 大小缺 ${v}`).toContain(`value="${v}"`)
    for (const v of UNIONS.LogoAlign) expect(logo, `LOGO 位置缺 ${v}`).toContain(`value="${v}"`)

    const coverStart = src.indexOf('label="名称位置"')
    expect(coverStart).toBeGreaterThan(logoStart)
    const cover = src.slice(coverStart, src.indexOf('</template>', coverStart))
    for (const type of ['CoverNameAlign', 'CoverNameFont', 'CoverNameWeight', 'CoverNameStyle', 'CoverNameSize']) {
      for (const v of UNIONS[type]) expect(cover, `${type} 缺 ${v}`).toContain(`value="${v}"`)
    }

    expect(
      UNIONS.CoverNameAlign.length * UNIONS.CoverNameFont.length *
      UNIONS.CoverNameWeight.length * UNIONS.CoverNameStyle.length * UNIONS.CoverNameSize.length
    ).toBe(1080)
    expect(UNIONS.LogoSize.length * UNIONS.LogoAlign.length).toBe(12)

    const customs = [...src.matchAll(/<span\s+class="preset-chip preset-chip--custom"[\s\S]*?>/g)]
    expect(customs.length, '自定义状态位不是 span，或数量不对').toBe(2)
    for (const tag of customs) expect(tag[0]).not.toContain('@click')
  })
})
