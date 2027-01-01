import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick, defineComponent, h, provide, inject } from 'vue'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import HomeLayout from './HomeLayout.vue'

// 模块顺序是产品约定（名片卡显示内容 → 名片 LOGO → 公司简介展示 → … → 详情页时间显示）。
// 模板重排属于视觉要求，Vitest 挂载后看不出「谁在前」，只能读源码守门。
// 2026-12-28 起整页背景 / 名片卡背景移到「外观风格」页签（MpTheme），本页不再有背景字段。
const PAGE_SRC = resolve(dirname(fileURLToPath(import.meta.url)), './HomeLayout.vue')

// 「内容与展示」页：板块顺序 + 名片卡显示内容 + 各档位。
// 关键约束是「保存时提交的是完整顺序数组」——只提交 firstBlock 会让后端
// 无从拼出顺序。
// 顶部主色浓度、整页背景与名片卡背景都已移到「外观风格」页签（与风格/配色同页），
// 本页不读写、不提交这三个字段；后端 PUT 是部分更新，保存本页不会冲掉它们。
const mocks = vi.hoisted(() => ({
  getHomeLayout: vi.fn(async (): Promise<any> => ({
    order: ['achievement', 'service'],
    bgImage: '',
    bgMask: 0,
    categoryLimit: 20,
    featuredCount: 3,
    featuredEffect: 'static',
    featuredRatio: 'none',
    companyNameScale: 'large',
    introFontScale: 'large',
    styleId: 'default',
  })),
  saveHomeLayout: vi.fn(async (_payload: any) => ({ code: 0 })),
}))

vi.mock('@/api/content', () => mocks)
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {} }))
// 手机断点开关：默认 false（桌面/平板仍走两栏吸顶预览），手机用例翻 true。
const bp = vi.hoisted(() => ({ isPhone: null as any }))
vi.mock('@/composables/useBreakpoint', async () => {
  const { ref } = await import('vue')
  bp.isPhone = ref(false)
  return { useBreakpoint: () => ({ isPhone: bp.isPhone }) }
})

import { ElMessage } from 'element-plus'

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
// contentPosition 必须声明为 prop，否则会作为多余 attr 落在 fragment 根节点上报 warn
const ElDivider = defineComponent({
  name: 'ElDivider',
  props: ['contentPosition'],
  template: `<div class="el-divider"><slot /></div>`,
})
const ElTag = defineComponent({ name: 'ElTag', template: `<span class="el-tag"><slot /></span>` })
// 加载失败横幅：title 单独渲染成 .el-alert__title，正文走默认 slot。
// show-icon 必须声明为 prop，否则会作为多余 attr 落到根节点上报 warn。
const ElAlert = defineComponent({
  name: 'ElAlert',
  props: ['type', 'title', 'closable', 'showIcon'],
  template: `<div class="el-alert" :data-type="type">
    <span class="el-alert__title">{{ title }}</span>
    <span class="el-alert__body"><slot /></span>
  </div>`,
})

// radio-group 通过 provide 把「选中」事件转给子项，复刻真实组件的 v-model 语义。
// data-selected 暴露当前值：没有它就只能靠「点一下再存」间接验证回显，
// 而回显写错（比如把档位读成别的字段）恰好会被这种间接断言放过。
const ElRadioGroup = defineComponent({
  name: 'ElRadioGroup',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  setup(_props, { slots, emit }) {
    provide('radioGroup', { select: (v: string) => emit('update:modelValue', v) })
    return () =>
      h(
        'div',
        { class: 'el-radio-group', 'data-selected': String(_props.modelValue ?? '') },
        slots.default ? slots.default() : []
      )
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
// disabled 不是声明的 prop，会落到 $attrs 上——正是要断言的那个
const ElSlider = defineComponent({
  name: 'ElSlider',
  props: ['modelValue', 'min', 'max', 'step'],
  emits: ['update:modelValue'],
  template: `<input class="el-slider" type="range" :value="modelValue"
    @input="$emit('update:modelValue', Number($event.target.value))" />`,
  inheritAttrs: true,
})
// 两个数量输入是 el-input-number：测试里用原生 number input 复刻 v-model，
// 否则未注册的自定义元素不发射 update:modelValue，回显与保存都测不到。
const ElInputNumber = defineComponent({
  name: 'ElInputNumber',
  props: ['modelValue', 'min', 'max', 'step'],
  emits: ['update:modelValue'],
  template: `<input class="el-input-number" type="number" :min="min" :max="max" :value="modelValue"
    @input="$emit('update:modelValue', Number($event.target.value))" />`,
  inheritAttrs: true,
})
// el-input（0076 三个板块标题改名、0079 留资入口标题）：同样复刻 v-model。
// 之前只靠源码守门断言「有 v-model="xxx"」，测不到「改完值有没有真的进 payload」；
// 补上桩以后两类断言都能做，且不影响既有那几个只看源码的用例。
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'maxlength', 'placeholder', 'clearable'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :value="modelValue" :placeholder="placeholder"
    :maxlength="maxlength" @input="$emit('update:modelValue', $event.target.value)" />`,
  inheritAttrs: true,
})
// el-switch（0050 两个名称开关）：同样必须复刻 v-model，否则未注册的自定义元素
// 不发射 update:modelValue——开关点了没反应、保存永远是 false，测试还会「绿」。
const ElSwitch = defineComponent({
  name: 'ElSwitch',
  props: ['modelValue', 'activeText', 'inactiveText'],
  emits: ['update:modelValue'],
  template: `<button class="el-switch" :data-on="String(!!modelValue)"
    @click="$emit('update:modelValue', !modelValue)">{{ modelValue ? activeText : inactiveText }}</button>`,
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

const mountOpts = {
  global: {
    stubs: {
      'el-card': ElCard,
      'el-button': ElButton,
      'el-form': ElForm,
      'el-form-item': ElFormItem,
      'el-divider': ElDivider,
      'el-tag': ElTag,
      'el-radio-group': ElRadioGroup,
      'el-radio': ElRadio,
      'el-slider': ElSlider,
      'el-input-number': ElInputNumber,
      'el-input': ElInput,
      'el-switch': ElSwitch,
      'el-alert': ElAlert,
      UploadField,
      ImageViewer,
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
  if (layout) mocks.getHomeLayout.mockResolvedValueOnce(layout)
  const w = mount(HomeLayout, mountOpts)
  await flush()
  return w
}

function orderTags(w: any): string[] {
  return w.findAll('.el-tag').map((t: any) => t.text())
}

function saveButton(w: any) {
  const btn = w.findAll('.el-button').find((b: any) => b.text() === '保存')
  if (!btn) throw new Error('找不到保存按钮')
  return btn
}

// 按表单项 label 定位某一组时间档位控件：页面里有两组（案例 / 服务），
// 直接 findAll('.el-radio') 会把两组合成一个列表，做不到「只改一组」的断言。
function formItemByLabel(w: any, label: string) {
  const item = w.findAll('.el-form-item').find((i: any) => i.find('label').text() === label)
  if (!item) throw new Error('找不到表单项：' + label)
  return item
}

async function pickTimeMode(w: any, label: string, optionText: string) {
  const radio = formItemByLabel(w, label)
    .findAll('.el-radio')
    .find((r: any) => r.text() === optionText)
  if (!radio) throw new Error(`「${label}」里找不到选项：${optionText}`)
  await radio.trigger('click')
  await flush()
}

// 通用版：按表单项 label + 选项文字点选。LOGO 的两组档位文案是「小 / 靠左」这类
// 短词，与时间档位共用一套定位逻辑，但错一个字就会静默点空，所以找不到直接抛。
async function pickRadio(w: any, label: string, optionText: string) {
  const radio = formItemByLabel(w, label)
    .findAll('.el-radio')
    .find((r: any) => r.text() === optionText)
  if (!radio) throw new Error(`「${label}」里找不到选项：${optionText}`)
  await radio.trigger('click')
  await flush()
}

describe('content/HomeLayout', () => {
  beforeEach(() => {
    bp.isPhone.value = false
    mocks.getHomeLayout.mockClear()
    mocks.saveHomeLayout.mockClear()
    ;(ElMessage.success as any).mockClear()
    ;(ElMessage.warning as any).mockClear()
  })

  it('挂载即拉取布局并按顺序渲染标签', async () => {
    const w = await mountPage()

    expect(mocks.getHomeLayout).toHaveBeenCalledTimes(1)
    expect(orderTags(w)).toEqual(['经典业绩', '业务服务'])
  })

  // 只挪表单项、把 divider 留在原地，会出现「标题说名片卡显示内容，底下是板块顺序」的错位，
  // 所以直接钉死各分区标题在源码里的相对位置。2026-12-28 用户要求重排：
  // 名片卡显示内容（卡片上显示哪些字段）是首块，名片 LOGO（位置在前、可关闭）其次，
  // 原「首页文字展示」改名「公司简介展示」排第三；之后是板块显示 → 板块标题 → 板块顺序
  // → 业绩与案例展示 → 详情页时间显示。
  // 首页背景已于 2026-12-28 移到「外观风格」页签，不再是本页首块。
  it('配置模块顺序：名片卡显示内容 → 名片 LOGO → 公司简介展示 → 板块显示 → 板块标题 → 板块顺序 → 业绩与案例展示 → 详情页时间显示', () => {
    const src = readFileSync(PAGE_SRC, 'utf-8')
    const anchors = [
      '名片卡显示内容',
      '名片 LOGO',
      '公司简介展示',
      '板块显示',
      '板块标题',
      '板块顺序',
      '业绩与案例展示',
      '详情页时间显示',
    ].map((name) => `<el-divider content-position="left">${name}</el-divider>`)
    const idx = anchors.map((a) => {
      const i = src.indexOf(a)
      // 锚点不存在时 indexOf 返回 -1，后面的 > 比较会拿 -1 当「最靠前」，
      // 于是「删掉一个分组」照样全绿——必须显式断言存在。
      expect(i, `锚点 ${a} 不在模板里，顺序断言会空转`).toBeGreaterThan(-1)
      return i
    })
    expect(idx).toEqual([...idx].sort((a, b) => a - b))

    // 背景分区已迁走：本页模板里不应再有「首页背景」divider
    expect(src).not.toContain('<el-divider content-position="left">首页背景</el-divider>')
    // 2026-12-28 改名：旧分区名「首页文字展示」不得残留（连同说明里的引用一起换掉）
    expect(src).not.toContain('首页文字展示')

    // 「板块标题」必须紧挨「板块顺序」正上方：两者之间不能夹别的分区，
    // 否则只是「在前面」而非用户要的「移到上面」。
    const titleDiv = '<el-divider content-position="left">板块标题</el-divider>'
    const orderDiv = '<el-divider content-position="left">板块顺序</el-divider>'
    const between = src.slice(src.indexOf(titleDiv) + titleDiv.length, src.indexOf(orderDiv))
    expect(between, '板块标题与板块顺序之间夹了别的分区').not.toContain('<el-divider')
  })

  // 2026-12-28 用户反馈整页文字太啰嗦（一整段总说明 + 每块一大段背景故事）。
  // 现在页首直接进第一个分区（页签导语已在 MpSettings），每个分区只留一句短说明，
  // 细节放控件悬停提示。守门防回归：不许再出现整页长说明，分区说明不得超过 60 字。
  it('页面不啰嗦：无整页长说明，每个分区只留一句短说明（≤ 60 字）', async () => {
    const src = readFileSync(PAGE_SRC, 'utf-8')
    expect(src, '整页长说明应已删除（导语在 MpSettings 页签）').not.toContain('<p class="desc">')
    const w = await mountPage()
    expect(w.findAll('p.desc').filter((p: any) => !p.classes().includes('desc-tight'))).toHaveLength(0)
    const descs = [...src.matchAll(/<p class="desc desc-tight">([\s\S]*?)<\/p>/g)].map((m) =>
      m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, '')
    )
    // 13 个分区各一句；漏掉某个分区的说明守门会空转
    expect(descs.length).toBeGreaterThanOrEqual(12)
    for (const d of descs) {
      expect(d.length, `分区说明太长（${d.length} 字）：${d}`).toBeLessThanOrEqual(60)
    }
  })

  // 首页五个板块只有两块可换序，其余四层位置固定——运营看到「谁在前」只有两个选项时
  // 常误以为是功能缺失。守门钉住这段说明，防止以后有人「简化」掉又招来同样的疑问。
  it('板块顺序分区说明讲清两块可调、四块固定', () => {
    const src = readFileSync(PAGE_SRC, 'utf-8')
    const orderDiv = '<el-divider content-position="left">板块顺序</el-divider>'
    const from = src.indexOf(orderDiv)
    expect(from, '板块顺序锚点缺失').toBeGreaterThan(-1)
    const seg = src.slice(from, src.indexOf('<el-form-item label="谁在前"', from))
    for (const kw of ['经典业绩', '业务服务', '精选案例', '名片卡', '公司简介', '访客留资入口', '底部操作栏']) {
      expect(seg, `板块顺序说明漏了「${kw}」`).toContain(kw)
    }
  })

  // ---- 名片 LOGO 尺寸 / 位置（0053）----
  //
  // 客户的原话是「正方形图看起来偏左，要能调大小和位置」。这里守三件事：
  // ① 历史行没有这两列时回显不能落空（否则 radio 一个都不选中，看起来像配置丢了）；
  // ② 切档后保存提交的是新值（不是永远缺省）；
  // ③ 预览随档位联动——预览不动的控件等于让客户盲调。
  it('历史行没有这两列（0053 之前的存量）：回显成 中 / 居中', async () => {
    // 默认 mock 刻意不带 logoSize / logoAlign，模拟旧后端 / 旧行
    const w = await mountPage()

    expect(formItemByLabel(w, 'LOGO 大小').find('.el-radio-group').attributes('data-selected')).toBe(
      'medium'
    )
    expect(formItemByLabel(w, 'LOGO 位置').find('.el-radio-group').attributes('data-selected')).toBe(
      'center'
    )
  })

  it('后端下发 大 / 靠右：控件回显，预览同步换成大区块并贴右', async () => {
    const w = await mountPage({ order: [], logoSize: 'large', logoAlign: 'right' })

    expect(formItemByLabel(w, 'LOGO 大小').find('.el-radio-group').attributes('data-selected')).toBe(
      'large'
    )
    expect(formItemByLabel(w, 'LOGO 位置').find('.el-radio-group').attributes('data-selected')).toBe(
      'right'
    )
    const slot = w.find('.lp-slot')
    expect(slot.classes()).toContain('lp-slot-large')
    expect(slot.classes()).toContain('lp-align-right')
    expect(w.find('.lp-img').classes()).toContain('lp-img-large')
  })

  it('把 LOGO 调成 小 / 靠左 后保存：提交新档位，预览跟着变', async () => {
    const w = await mountPage()

    await pickRadio(w, 'LOGO 大小', '小')
    await pickRadio(w, 'LOGO 位置', '靠左')

    const slot = w.find('.lp-slot')
    expect(slot.classes()).toContain('lp-slot-small')
    expect(slot.classes()).toContain('lp-align-left')

    await saveButton(w).trigger('click')
    await flush()

    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ logoSize: 'small', logoAlign: 'left' })
    )
  })

  const hasFormItem = (w: any, label: string) =>
    w.findAll('.el-form-item').some((i: any) => i.find('label').text() === label)

  it('LOGO 位置选「关闭」：下面三组配置（大小 / 预设 / 效果预览）一起收起，只留一句已关闭提示；选回位置才展开', async () => {
    const w = await mountPage()
    // 默认居中：位置 / 大小 / 预设 / 效果预览都在，预览里有 LOGO 区块
    expect(hasFormItem(w, 'LOGO 大小')).toBe(true)
    expect(hasFormItem(w, 'LOGO 预设')).toBe(true)
    expect(hasFormItem(w, '效果预览')).toBe(true)
    expect(w.find('.lp-slot').exists()).toBe(true)

    await pickRadio(w, 'LOGO 位置', '关闭（不显示 LOGO）')
    expect(formItemByLabel(w, 'LOGO 位置').find('.el-radio-group').attributes('data-selected')).toBe(
      'hidden'
    )
    // 渐进披露：关闭时不显示 LOGO，调大小 / 预设 / 预览没有意义，整组收起
    expect(hasFormItem(w, 'LOGO 大小')).toBe(false)
    expect(hasFormItem(w, 'LOGO 预设')).toBe(false)
    expect(hasFormItem(w, '效果预览')).toBe(false)
    expect(w.find('.lp-slot').exists()).toBe(false)
    expect(formItemByLabel(w, 'LOGO 位置').text()).toContain('已关闭')

    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ logoAlign: 'hidden' })
    )

    // 选回任一位置档：三组配置与预览一起回来（关闭不是单向死路）
    await pickRadio(w, 'LOGO 位置', '靠左')
    expect(hasFormItem(w, 'LOGO 大小')).toBe(true)
    expect(hasFormItem(w, 'LOGO 预设')).toBe(true)
    expect(hasFormItem(w, '效果预览')).toBe(true)
    expect(w.find('.lp-slot').exists()).toBe(true)
    expect(w.find('.lp-slot').classes()).toContain('lp-align-left')
  })

  it('后端下发 logoAlign=hidden：位置回显关闭，下面三组配置同样不渲染（不能写死 center）', async () => {
    const w = await mountPage({ order: [], logoSize: 'large', logoAlign: 'hidden' })
    expect(formItemByLabel(w, 'LOGO 位置').find('.el-radio-group').attributes('data-selected')).toBe(
      'hidden'
    )
    expect(hasFormItem(w, 'LOGO 大小')).toBe(false)
    expect(hasFormItem(w, 'LOGO 预设')).toBe(false)
    expect(hasFormItem(w, '效果预览')).toBe(false)
    expect(w.find('.lp-slot').exists()).toBe(false)
  })

  it('LOGO 分区内部顺序：位置 → 大小 → 预设 → 效果预览；位置档「关闭」排第一，其余三组包在 v-if 里', () => {
    const src = readFileSync(PAGE_SRC, 'utf-8')
    const pos = src.indexOf('<el-form-item label="LOGO 位置">')
    const size = src.indexOf('<el-form-item label="LOGO 大小">')
    const preset = src.indexOf('<el-form-item label="LOGO 预设">')
    const preview = src.indexOf('<el-form-item label="效果预览">')
    for (const [n, i] of [['位置', pos], ['大小', size], ['预设', preset], ['效果预览', preview]] as [string, number][]) {
      expect(i, `LOGO ${n} 表单项缺失`).toBeGreaterThan(-1)
    }
    expect(pos, 'LOGO 位置应排在 LOGO 大小之前').toBeLessThan(size)
    expect(size, 'LOGO 大小应排在 LOGO 预设之前').toBeLessThan(preset)
    expect(preset, 'LOGO 预设应排在效果预览之前').toBeLessThan(preview)

    // 关闭档必须是第一个选项，随后才是 靠左 / 居中 / 靠右
    const hiddenRadio = src.indexOf('<el-radio value="hidden">关闭（不显示 LOGO）</el-radio>')
    const leftRadio = src.indexOf('<el-radio value="left">靠左</el-radio>')
    const centerRadio = src.indexOf('<el-radio value="center">居中（默认）</el-radio>')
    const rightRadio = src.indexOf('<el-radio value="right">靠右</el-radio>')
    expect(hiddenRadio, '关闭档缺失').toBeGreaterThan(pos)
    expect(hiddenRadio, '关闭档应排在靠左之前').toBeLessThan(leftRadio)
    expect(leftRadio).toBeLessThan(centerRadio)
    expect(centerRadio).toBeLessThan(rightRadio)

    // 三组配置必须整体包在 v-if="logoAlign !== 'hidden'" 里（漏包一个 = 关了还露出来）
    const gate = src.indexOf(`<template v-if="logoAlign !== 'hidden'">`)
    expect(gate, '缺少关闭时的 v-if 包裹').toBeGreaterThan(pos)
    expect(gate, 'v-if 必须包住 LOGO 大小 / 预设 / 效果预览 全部三组').toBeLessThan(size)
    const gateEnd = src.indexOf('</template>', preview)
    expect(gateEnd, 'v-if 没在效果预览之后闭合').toBeGreaterThan(preview)
  })

  // ---- 预览必须按「当前风格」摆姿态（否则预览会骗人）----
  //
  // LOGO 区块在卡片里的落点由风格决定：标准/浅墨贴右边缘、暖色换行到姓名下方居中、
  // 青色因头像在右而落在中部。只画一种姿态时，暖色 / 青色的客户就是对着一个真机上
  // 不存在的落点调档位——调得越认真偏得越多。
  const LAYOUT_FULL = {
    order: ['achievement', 'service'],
    bgImage: '',
    bgMask: 0,
    categoryLimit: 20,
    featuredCount: 3,
    featuredEffect: 'static',
    featuredRatio: 'none',
    companyNameScale: 'large',
    introFontScale: 'large',
    logoSize: 'medium',
    logoAlign: 'center',
  }

  it('风格是暖色：预览换成上下堆叠（LOGO 在姓名下方），并标出当前风格名', async () => {
    const w = await mountPage({ ...LAYOUT_FULL, styleId: 'warm' })

    expect(w.find('.lp-card').classes()).toContain('lp-layout-stack')
    expect(w.text()).toContain('当前风格')
    expect(w.text()).toContain('暖色')
  })

  it('风格是青色：预览用左右翻转（头像在右，LOGO 落在头像左侧）', async () => {
    const w = await mountPage({ ...LAYOUT_FULL, styleId: 'teal' })

    expect(w.find('.lp-card').classes()).toContain('lp-layout-reverse')
    expect(w.text()).toContain('青色')
  })

  it('标准 / 浅墨：预览是常规横排（LOGO 贴卡片右边缘）', async () => {
    for (const styleId of ['default', 'ink']) {
      const w = await mountPage({ ...LAYOUT_FULL, styleId })
      expect(w.find('.lp-card').classes(), `${styleId} 应该是横排姿态`).toContain('lp-layout-row')
    }
  })

  it('refreshStyle 只重读风格：客户在本页未保存的档位不会被冲掉', async () => {
    const w = await mountPage({ ...LAYOUT_FULL, styleId: 'default' })
    // 先把本页改到「小 / 靠左」，但刻意不保存
    await pickRadio(w, 'LOGO 大小', '小')
    await pickRadio(w, 'LOGO 位置', '靠左')

    mocks.getHomeLayout.mockResolvedValueOnce({ ...LAYOUT_FULL, styleId: 'warm' })
    await (w.vm as any).refreshStyle()
    await flush()

    expect(w.find('.lp-card').classes()).toContain('lp-layout-stack')
    expect(formItemByLabel(w, 'LOGO 大小').find('.el-radio-group').attributes('data-selected')).toBe(
      'small'
    )
    expect(w.find('.lp-slot').classes()).toContain('lp-align-left')
  })

  // order[0] 决定谁是「在前」的板块
  it('后端 order 以 service 开头时，「当前顺序」与选中项同步', async () => {
    const w = await mountPage({ order: ['service', 'achievement'], bgImage: '', bgMask: 0 })

    expect(orderTags(w)).toEqual(['业务服务', '经典业绩'])
  })

  it('切换板块顺序：当前顺序实时反过来', async () => {
    const w = await mountPage()
    // 页面里有多组 radio（文字档位 / 板块顺序 / 时间档位），按 label 限定到「谁在前」，
    // 不能用 findAll('.el-radio')[1]——新增控件会让下标漂移。
    const radios = formItemByLabel(w, '谁在前').findAll('.el-radio')

    await radios[1].trigger('click') // 「服务在前，业绩在后」
    await flush()

    expect(orderTags(w)).toEqual(['业务服务', '经典业绩'])
  })

  it('保存提交完整顺序数组（只交 firstBlock 后端拼不出顺序）', async () => {
    const w = await mountPage()
    await formItemByLabel(w, '谁在前').findAll('.el-radio')[1].trigger('click')
    await flush()

    await saveButton(w).trigger('click')
    await flush()

    expect(mocks.saveHomeLayout).toHaveBeenCalledWith({
      order: ['service', 'achievement'],
      categoryLimit: 20,
      featuredCount: 3,
      featuredEffect: 'static',
      featuredSwipeEnabled: true,
      // 0115：新企业门户员工名片墙默认关闭（mock 未下发该字段 → 按关闭提交）
      showTeamWall: false,
      featuredRatio: 'none',
      showCategoryName: false,
      showFeaturedName: false,
      showServiceName: false,
      projectTimeMode: 'date',
      serviceTimeMode: 'date',
      companyNameScale: 'large',
      introFontScale: 'large',
      logoSize: 'medium',
      logoAlign: 'center',
      // 0072 留资两项：mock 没下发 → 按缺省回显（显示 + 不承诺），且必须随保存提交
      showLeadEntry: true,
      leadPromiseDays: 0,
      coverNameAlign: 'default',
      coverNameFont: 'default',
      coverNameWeight: 'default',
      coverNameStyle: 'default',
      coverNameSize: 'medium',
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
      // 0079 十一项：mock 没下发 → 按缺省回显（九项显示 / 不截断 / 空标题）。
      // 这段刻意写成全量而非 objectContaining：漏提交任何一项，后端指针语义会当成
      // 「本次不提交」保持原值，客户点了开关没生效且不报错——必须逐项钉住。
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
      leadEntryTitle: '',
    })
  })

  // 0049 三项展示配置：0 是合法值（隐藏分类 / 隐藏精选），回显不能用 || 兜底；改动要随同一份 payload 提交。
  it('业绩分类数量 / 精选案例数量 / 循环效果：回显后端值，修改后随保存提交', async () => {
    const w = await mountPage({
      order: ['achievement', 'service'], bgImage: '', bgMask: 0,
      categoryLimit: 0, featuredCount: 0, featuredEffect: 'scroll',
    })

    expect(formItemByLabel(w, '业绩分类数量').find('.el-input-number').element.value).toBe('0')
    expect(formItemByLabel(w, '精选案例数量').find('.el-input-number').element.value).toBe('0')

    await formItemByLabel(w, '业绩分类数量').find('.el-input-number').setValue(6)
    await formItemByLabel(w, '精选案例数量').find('.el-input-number').setValue(3)
    const flip = formItemByLabel(w, '循环呈现效果')
      .findAll('.el-radio')
      .find((b: any) => b.text() === '立体翻转')
    expect(flip).toBeDefined()
    await flip.trigger('click')
    await flush()

    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ categoryLimit: 6, featuredCount: 3, featuredEffect: 'flip' })
    )
  })

  // 0093 手势滑动开关：缺省开启（纯增量交互）；后端显式 false 能回显、能切换并随保存提交。
  it('精选案例手势滑动翻页开关：缺省开启，关闭态可回显并切换提交', async () => {
    const def = await mountPage()
    expect((def.vm as any).featuredSwipeEnabled).toBe(true)

    const w = await mountPage({ featuredSwipeEnabled: false })
    expect((w.vm as any).featuredSwipeEnabled).toBe(false)
    expect(formItemByLabel(w, '手势滑动翻页').find('.el-switch').attributes('data-on')).toBe('false')

    await formItemByLabel(w, '手势滑动翻页').find('.el-switch').trigger('click')
    await flush()
    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ featuredSwipeEnabled: true })
    )
  })

  // 0094 / 0115 门户员工名片墙开关：新企业默认关闭（隐私默认）；后端显式 true 能回显、
  // 能切换并随保存提交，旧后端不下发该字段时按关闭处理（不能静默公开全员名单）。
  it('门户员工名片墙开关：缺省关闭，开启态可回显并切换提交', async () => {
    const def = await mountPage()
    expect((def.vm as any).showTeamWall).toBe(false)

    const w = await mountPage({ showTeamWall: true })
    expect((w.vm as any).showTeamWall).toBe(true)
    expect(formItemByLabel(w, '员工名片墙').find('.el-switch').attributes('data-on')).toBe('true')

    await formItemByLabel(w, '员工名片墙').find('.el-switch').trigger('click')
    await flush()
    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ showTeamWall: false })
    )
  })

  // 0066 裁切比例：单列枚举天然互斥，缺省 none 保持原图（升级零视觉突变）。
  it('精选案例裁切比例：缺省原图不裁切，四档可切且随保存提交', async () => {
    const w = await mountPage()
    const group = () => formItemByLabel(w, '精选案例裁切比例').find('.el-radio-group')
    expect(group().attributes('data-selected'), '缺省必须 none，否则存量租户升级当天封面就被裁').toBe('none')

    for (const [label, value] of [
      ['16:9', '16:9'], ['4:3', '4:3'], ['2:1', '2:1'], ['1:1', '1:1'], ['原图比例', 'none'],
    ]) {
      const radio = group().findAll('.el-radio').find((b: any) => b.text() === label)
      expect(radio, `缺少 ${label} 档位`).toBeDefined()
      await radio.trigger('click')
      await flush()
      expect(group().attributes('data-selected')).toBe(value)
    }

    await group().findAll('.el-radio').find((b: any) => b.text() === '2:1')!.trigger('click')
    await flush()
    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ featuredRatio: '2:1' })
    )
  })

  it('精选案例裁切比例：回显后端值（刷新后仍保持已选比例）', async () => {
    const w = await mountPage({ order: ['achievement', 'service'], featuredRatio: '4:3' })
    expect(formItemByLabel(w, '精选案例裁切比例').find('.el-radio-group').attributes('data-selected')).toBe('4:3')
  })

  // 0050：封面图里已经画了名称（业绩是带字方图、服务是带字竖版卡），
  // 所以默认关闭；客户换成素图后打开开关，端上才在图下补一行。
  // 两个开关必须独立——分类图与服务卡常常不是同一批素材风格。
  it('封面图名称开关：缺省关闭，打开后随保存提交 true，且互不影响', async () => {
    const w = await mountPage()

    const catSwitch = () => formItemByLabel(w, '业绩分类名称').find('.el-switch')
    const featSwitch = () => formItemByLabel(w, '精选案例名称').find('.el-switch')
    const svcSwitch = () => formItemByLabel(w, '业务服务名称').find('.el-switch')

    // 缺省 false —— 若这里变成 true，所有存量租户的首页会立刻多出一行重复文字
    expect(catSwitch().attributes('data-on')).toBe('false')
    expect(featSwitch().attributes('data-on')).toBe('false')
    expect(svcSwitch().attributes('data-on')).toBe('false')

    // 只打开业绩分类：案例与服务必须保持关闭（三列独立，不是同一个总开关）
    await catSwitch().trigger('click')
    expect(catSwitch().attributes('data-on')).toBe('true')
    expect(featSwitch().attributes('data-on')).toBe('false')
    expect(svcSwitch().attributes('data-on')).toBe('false')

    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ showCategoryName: true, showFeaturedName: false, showServiceName: false })
    )
  })

  it('封面图名称开关：回显后端值（打开过的开关刷新后仍是打开的）', async () => {
    const w = await mountPage({
      order: ['achievement', 'service'],
      showCategoryName: false,
      showFeaturedName: true,
      showServiceName: true,
    })

    expect(formItemByLabel(w, '业绩分类名称').find('.el-switch').attributes('data-on')).toBe('false')
    expect(formItemByLabel(w, '精选案例名称').find('.el-switch').attributes('data-on')).toBe('true')
    expect(formItemByLabel(w, '业务服务名称').find('.el-switch').attributes('data-on')).toBe('true')
  })

  // 整页背景（bgImage / bgMask）与名片卡背景已移到「外观风格」页签（MpTheme），
  // 本页不再渲染背景控件、load 读到旧值也不展示、保存也不提交这两个字段——
  // 否则两页都能改背景，谁最后保存谁覆盖对方。
  it('本页不再有背景控件：load 返回背景也不渲染上传/滑杆/预览，保存不提交 bgImage/bgMask', async () => {
    const w = await mountPage({
      order: ['achievement', 'service'], bgImage: '/uploads/bg.jpg', bgMask: 40,
    })

    expect(w.findAll('.upload-field')).toHaveLength(0)
    expect(w.findAll('.el-slider')).toHaveLength(0)
    expect(w.find('.bg-preview').exists()).toBe(false)
    expect(w.findAll('.el-button').some((b: any) => b.text() === '清除背景')).toBe(false)

    await saveButton(w).trigger('click')
    await flush()
    const payload: any = mocks.saveHomeLayout.mock.calls.at(-1)![0]
    expect(payload).not.toHaveProperty('bgImage')
    expect(payload).not.toHaveProperty('bgMask')
  })

  it('保存成功提示', async () => {
    const w = await mountPage()

    await saveButton(w).trigger('click')
    await flush()

    expect(ElMessage.success).toHaveBeenCalledWith(
      '已保存小程序展示设置，访客下次进入小程序即可看到最新内容'
    )
  })

  it('保存失败：不提示成功，按钮可从 loading 复位', async () => {
    mocks.saveHomeLayout.mockRejectedValueOnce(new Error('500'))
    const w = await mountPage()

    await saveButton(w).trigger('click')
    await flush()

    expect(ElMessage.success).not.toHaveBeenCalled()
    expect(saveButton(w).exists()).toBe(true)
  })

  // 接口失败时保留默认布局，页面仍可浏览与改控件（保存另见下一条）
  it('拉取失败：保留默认顺序并继续可用', async () => {
    mocks.getHomeLayout.mockRejectedValueOnce(new Error('403'))
    const w = await mountPage()

    expect(orderTags(w)).toEqual(['经典业绩', '业务服务'])
    expect(saveButton(w).exists()).toBe(true)
  })

  // 拉取失败时表单停在各字段的初始默认值上，而本页保存是「全量提交」。
  // 不拦的话，一次 403 之后管理员再点保存，就会把客户配好的背景、板块顺序、
  // LOGO 档位、封面名称样式一次性覆盖成默认值——没有任何报错，是最难排查的一类丢失。
  it('拉取失败：保存被拦下，不发请求并说明原因', async () => {
    mocks.getHomeLayout.mockRejectedValueOnce(new Error('403'))
    const w = await mountPage()

    expect(w.find('.load-fail-alert').exists()).toBe(true)
    expect(w.find('.load-fail-alert').text()).toContain('配置未加载成功')

    await saveButton(w).trigger('click')
    await flush()

    expect(mocks.saveHomeLayout).not.toHaveBeenCalled()
    expect(ElMessage.success).not.toHaveBeenCalled()
    expect(ElMessage.warning).toHaveBeenCalled()
  })

  // 反方向同样要钉死：一次成功之后再点「重新加载」失败，表单里仍是上一次读到的
  // 有效值，写回去的还是库里那一套（无害）。此时若也把保存禁掉，客户会被一条
  // 网络抖动永久卡住、且横幅上的「重新加载」也救不回来。
  it('加载成功后再重新加载失败：仍可保存（表单是上次的有效值）', async () => {
    const w = await mountPage()
    expect(w.find('.load-fail-alert').exists()).toBe(false)

    mocks.getHomeLayout.mockRejectedValueOnce(new Error('500'))
    const reload = w.findAll('.el-button').find((b: any) => b.text() === '重新加载')
    if (!reload) throw new Error('找不到重新加载按钮')
    await reload.trigger('click')
    await flush()

    expect(w.find('.load-fail-alert').exists()).toBe(false)

    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalled()
  })

  // ---- 详情页时间显示：案例与服务分开控制 ----
  // 两列独立是这次需求的核心：改案例那一栏不能顺手把服务也改掉。
  it('拉取到的两个档位分别回填到各自的控件，保存时原样提交', async () => {
    const w = await mountPage({
      order: ['achievement', 'service'],
      bgImage: '',
      bgMask: 0,
      projectTimeMode: 'hidden',
      serviceTimeMode: 'minute',
    })

    await saveButton(w).trigger('click')
    await flush()

    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ projectTimeMode: 'hidden', serviceTimeMode: 'minute' })
    )
  })

  it('只切换项目案例档位：业务服务那一栏保持原值', async () => {
    const w = await mountPage({
      order: ['achievement', 'service'],
      bgImage: '',
      bgMask: 0,
      projectTimeMode: 'date',
      serviceTimeMode: 'minute',
    })

    await pickTimeMode(w, '项目案例详情', '不显示')
    await saveButton(w).trigger('click')
    await flush()

    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ projectTimeMode: 'hidden', serviceTimeMode: 'minute' })
    )
  })

  it('只切换业务服务档位：项目案例那一栏保持原值', async () => {
    const w = await mountPage({
      order: ['achievement', 'service'],
      bgImage: '',
      bgMask: 0,
      projectTimeMode: 'hidden',
      serviceTimeMode: 'date',
    })

    await pickTimeMode(w, '业务服务详情', '显示到分')
    await saveButton(w).trigger('click')
    await flush()

    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ projectTimeMode: 'hidden', serviceTimeMode: 'minute' })
    )
  })

  // 客户不该靠猜 hidden/date/minute 的含义，控件下方直接给出效果文案
  it('档位下方给出「小程序效果」预览，选不显示时不带「更新于」', async () => {
    const w = await mountPage({
      order: ['achievement', 'service'],
      bgImage: '',
      bgMask: 0,
      projectTimeMode: 'hidden',
      serviceTimeMode: 'date',
    })

    expect(formItemByLabel(w, '项目案例详情').text()).toContain('小程序效果：不显示时间')
    expect(formItemByLabel(w, '业务服务详情').text()).toMatch(/小程序效果：更新于 \d{4}-\d{2}-\d{2}/)
  })

  // ---- 首页视频下方文字：公司名称 / 简介文字各四档（大/中/小/关闭）----
  // 控件从公司信息 / 公司简介页搬来，钉四件事：缺省 large（存量零视觉突变）、
  // 后端值能回显、选中档随 saveHomeLayout 提交、两处互不串。
  async function pickScale(w: any, label: string, optionText: string) {
    const radio = formItemByLabel(w, label)
      .findAll('.el-radio')
      .find((r: any) => r.text() === optionText)
    if (!radio) throw new Error(`「${label}」里找不到选项：${optionText}`)
    await radio.trigger('click')
    await flush()
  }

  it('两处文字档位缺省「大」，四档都可选', async () => {
    const w = await mountPage()
    for (const label of ['公司名称', '简介文字']) {
      const texts = formItemByLabel(w, label).findAll('.el-radio').map((r: any) => r.text())
      expect(texts).toHaveLength(4)
      expect(texts[0]).toBe('大')
      expect(texts[1]).toBe('中')
      expect(texts[2]).toBe('小')
      expect(texts[3]).toContain('关闭')
      // 选项文案不能带「当前」之类动态语义：它曾硬编码在「大」上，实际选中「小」时
      // 会自相矛盾（2026-11-18 用户截图）。当前值由单选选中态表达，默认值在说明里写。
      expect(texts.join('')).not.toContain('当前')
    }
  })

  it('后端回显两处档位，保存时原样提交', async () => {
    const w = await mountPage({
      order: ['achievement', 'service'], bgImage: '', bgMask: 0,
      companyNameScale: 'small', introFontScale: 'hidden',
    })
    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ companyNameScale: 'small', introFontScale: 'hidden' })
    )
  })

  it('只改公司名称档位，简介档位保持原值（两处互不串）', async () => {
    const w = await mountPage({
      order: ['achievement', 'service'], bgImage: '', bgMask: 0,
      companyNameScale: 'large', introFontScale: 'medium',
    })
    await pickScale(w, '公司名称', '关闭（不显示公司名）')
    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ companyNameScale: 'hidden', introFontScale: 'medium' })
    )
  })

  it('字段缺失时归一到「大」（历史行 / 老后端）', async () => {
    const w = await mountPage({ order: ['achievement', 'service'], bgImage: '', bgMask: 0 })
    expect((w.vm as any).companyNameScale).toBe('large')
    expect((w.vm as any).introFontScale).toBe('large')
  })

  // 0072 访客留资两项：入口开关 + 对外承诺天数。
  // 守两件事：① 回显值必须随保存提交（漏提交 = 后台关了、名片页还在收线索）；
  // ② 缺省必须落在「显示 + 不承诺」——用 === true 判断会在旧后端下把开关
  // 显示成「不显示」，客户以为功能坏了，一保存就可能把入口真的关掉。
  it('留资入口开关与承诺天数：回显后端值并随保存提交', async () => {
    const w = await mountPage({
      order: ['achievement', 'service'], bgImage: '', bgMask: 0,
      showLeadEntry: false, leadPromiseDays: 7,
    })
    expect((w.vm as any).showLeadEntry).toBe(false)
    expect((w.vm as any).leadPromiseDays).toBe(7)
    // 预览句跟着天数走：客户不用对着数字想象访客看到什么
    expect(w.text()).toContain('已提交，我会在 7 天内联系您')

    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ showLeadEntry: false, leadPromiseDays: 7 })
    )
  })

  it('留资两项缺失时按缺省回显（显示 + 不承诺），不误判成关闭', async () => {
    const w = await mountPage({ order: ['achievement', 'service'], bgImage: '', bgMask: 0 })
    expect((w.vm as any).showLeadEntry).toBe(true)
    expect((w.vm as any).leadPromiseDays).toBe(0)
    // 0 = 不承诺：预览句只能是「尽快」，不能拼出「在 0 天内联系您」
    expect(w.text()).toContain('已提交，我会尽快联系您')
    expect(w.text()).not.toContain('0 天内联系')
  })

  // 0073 封面图名称的位置 / 字体：缺省必须是 default（跟随风格 / 系统字体），
  // 拿后端值回显并随保存提交；漏提交会让客户「保存成功但小程序没变化」。
  it('封面图名称位置 / 字体 / 字重 / 倾斜：回显后端档位并随保存提交', async () => {
    const w = await mountPage({
      order: ['achievement', 'service'], bgImage: '', bgMask: 0,
      coverNameAlign: 'right', coverNameFont: 'fangsong',
      coverNameWeight: 'bold', coverNameStyle: 'italic', coverNameSize: 'large',
    })
    expect((w.vm as any).coverNameAlign).toBe('right')
    expect((w.vm as any).coverNameFont).toBe('fangsong')
    expect((w.vm as any).coverNameWeight).toBe('bold')
    expect((w.vm as any).coverNameStyle).toBe('italic')
    expect((w.vm as any).coverNameSize).toBe('large')

    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({
        coverNameAlign: 'right', coverNameFont: 'fangsong',
        coverNameWeight: 'bold', coverNameStyle: 'italic', coverNameSize: 'large',
      })
    )
  })

  it('封面图名称五档缺失时回缺省，不误判成「左对齐 / 某款字体 / 加粗 / 斜体 / 大字」', async () => {
    const w = await mountPage({ order: ['achievement', 'service'], bgImage: '', bgMask: 0 })
    expect((w.vm as any).coverNameAlign).toBe('default')
    expect((w.vm as any).coverNameFont).toBe('default')
    expect((w.vm as any).coverNameWeight).toBe('default')
    expect((w.vm as any).coverNameStyle).toBe('default')
    expect((w.vm as any).coverNameSize).toBe('medium')
  })

  // 0075：四档缺省逐字等于改造前写死的观感。后端没下发时不能变成空串，
  // 否则后台 radio 一个都不选中、保存一次就把存量客户的样式改掉。
  it('分页指示条四档缺失时回缺省（bar/theme/medium/center）', async () => {
    const w = await mountPage({ order: ['achievement', 'service'], bgImage: '', bgMask: 0 })
    expect((w.vm as any).featDotStyle).toBe('bar')
    expect((w.vm as any).featDotColor).toBe('theme')
    expect((w.vm as any).featDotSize).toBe('medium')
    expect((w.vm as any).featDotAlign).toBe('center')
  })

  it('分页指示条四档：回显后端值并随保存提交', async () => {
    const w = await mountPage({
      order: ['achievement', 'service'], bgImage: '', bgMask: 0,
      featDotStyle: 'number', featDotColor: 'capsule', featDotSize: 'large', featDotAlign: 'right',
    })
    expect((w.vm as any).featDotStyle).toBe('number')
    expect((w.vm as any).featDotColor).toBe('capsule')
    expect((w.vm as any).featDotSize).toBe('large')
    expect((w.vm as any).featDotAlign).toBe('right')

    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({
        featDotStyle: 'number', featDotColor: 'capsule',
        featDotSize: 'large', featDotAlign: 'right',
      })
    )
  })

  // 只改 vm 不改表单，客户看不到也点不到——源码守门钉住四组 radio 与可选档位。
  it('分页指示条四组 radio 都在表单里，档位与后端白名单一致', () => {
    const src = readFileSync(PAGE_SRC, 'utf-8')
    expect(src).toContain('<el-divider content-position="left">分页指示条</el-divider>')
    for (const field of ['featDotStyle', 'featDotColor', 'featDotSize', 'featDotAlign']) {
      expect(src).toContain(`v-model="${field}"`)
    }
    expect(src).toContain('value="number"')
    expect(src).toContain('value="capsule"')
    // 新增四档配色：radio 必须出现，否则运营选不到、后端白名单形同虚设
    expect(src).toContain('value="amber"')
    expect(src).toContain('value="darkGray"')
    expect(src).toContain('value="lightGray"')
    // 类型契约也要同步，否则 vue-tsc 会把新值当非法值
    const apiTs = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../../api/content.ts'), 'utf-8')
    expect(apiTs).toContain("export type FeatDotColor = 'theme' | 'amber' | 'darkGray' | 'lightGray' | 'capsule'")
    expect(src).toContain('value="large"')
    expect(src).toContain('value="right"')
  })

  // 0076：只改 vm 不渲染表单，客户看不到也点不到——源码守门钉住三组开关 + 输入框。
  it('板块标题：三个显示开关与三个改名输入框都在表单里，缺省名与 maxlength 正确', () => {
    const src = readFileSync(PAGE_SRC, 'utf-8')
    expect(src).toContain('<el-divider content-position="left">板块标题</el-divider>')
    // 改名后不能残留在旧名：两个名字都是产品约定，混用会让运营找不到入口。
    expect(src).not.toContain('<el-divider content-position="left">模块标题</el-divider>')
    for (const f of ['showIntroTitle', 'showAchievementTitle', 'showServiceTitle']) {
      expect(src).toContain(`v-model="${f}"`)
    }
    for (const f of ['introTitle', 'achievementTitle', 'serviceTitle']) {
      expect(src).toContain(`v-model="${f}"`)
    }
    expect(src).toContain('默认：公司简介')
    expect(src).toContain('默认：经典业绩')
    expect(src).toContain('默认：业务服务')
    expect(src).toContain('maxlength="32"')
  })

  // ---- 0079 名片卡字段显隐 / 板块整块开关 / 简介行数 / 留资标题 ----
  //
  // 这十一项的共同陷阱是「缺省」：九个开关的缺省是「显示」，旧后端不下发时后台
  // 必须显示成开着的；行数 0 与空标题都是合法值，用 || 兜底会被当成「没配置」。
  // 两种错法都不报错——前者让客户以为内容丢了，后者让「不限制」被改成别的档。
  //
  // 2026-12-28 起名片卡六项显隐改回一行胶囊 chips（原外观风格页第 6 步的形态，
  // 这里才是唯一编辑入口），另三项板块整块开关仍是 el-switch。
  const CARD_CHIPS: Array<[string, string]> = [
    ['公司名', 'showCompanyNameOnCard'],
    ['案例按钮', 'showCaseButton'],
    ['手机', 'showContactPhone'],
    ['座机', 'showContactLandline'],
    ['邮箱', 'showContactEmail'],
    ['地址', 'showContactAddress'],
  ]
  const BLOCK_SWITCHES: Array<[string, string]> = [
    ['公司简介', 'showProfileBlock'],
    ['业务服务', 'showServiceBlock'],
    ['更多案例入口', 'showMoreCases'],
  ]
  const ALL_SWITCHES = [...CARD_CHIPS, ...BLOCK_SWITCHES]

  function switchOn(w: any, label: string) {
    return formItemByLabel(w, label).find('.el-switch').attributes('data-on')
  }
  function cardChipBtn(w: any, label: string) {
    return w.findAll('.field-chip').find((b: any) => b.text() === label)
  }
  function cardChipOn(w: any, label: string): boolean {
    return cardChipBtn(w, label)?.classes().includes('on') === true
  }
  it('名片卡显示内容 chips 顺序：公司名 → 地址 → 案例按钮 → 手机 → 座机 → 邮箱（地址紧跟公司名称）', async () => {
    const w = await mountPage()
    expect(w.findAll('.field-chip').map((b: any) => b.text())).toEqual([
      '公司名', '地址', '案例按钮', '手机', '座机', '邮箱',
    ])
  })

  /** 关掉某一项：六枚胶囊点一下、三枚板块开关点 el-switch */
  async function turnOff(w: any, label: string) {
    const chip = cardChipBtn(w, label)
    if (chip) await chip.trigger('click')
    else await formItemByLabel(w, label).find('.el-switch').trigger('click')
    await flush()
  }

  it('九个开关：旧后端不下发时全部回显为「显示」，不许显示成已关闭', async () => {
    // 默认 mock 刻意不带 0079 字段，模拟「后端还是旧二进制」
    const w = await mountPage()
    for (const [label] of CARD_CHIPS) {
      expect(cardChipOn(w, label), `${label} 缺省回显不是「显示」`).toBe(true)
    }
    for (const [label] of BLOCK_SWITCHES) {
      expect(switchOn(w, label), `${label} 缺省回显不是「显示」`).toBe('true')
    }
  })

  it('九个开关：逐个关掉后随保存提交 false，且不连带关掉别的项', async () => {
    for (const [label, key] of ALL_SWITCHES) {
      const w = await mountPage()
      await turnOff(w, label)
      if (cardChipBtn(w, label)) {
        expect(cardChipOn(w, label), `${label} 点了没切换`).toBe(false)
      } else {
        expect(switchOn(w, label), `${label} 点了没切换`).toBe('false')
      }

      await saveButton(w).trigger('click')
      await flush()
      const payload: any = mocks.saveHomeLayout.mock.calls.at(-1)![0]
      expect(payload[key], `${label} 关掉后没提交 false`).toBe(false)
      for (const [, other] of ALL_SWITCHES) {
        if (other === key) continue
        expect(payload[other], `关掉 ${label} 时 ${other} 被连带关掉`).toBe(true)
      }
      mocks.saveHomeLayout.mockClear()
    }
  })

  it('0108 生成名片海报卡片开关：缺省显示、回显 false 不写死、关掉后随保存提交 false，预览同步显隐', async () => {
    const w = await mountPage()
    const frame = () => w.find('iframe.pv-frame').attributes('srcdoc') || ''
    expect(switchOn(w, '生成名片海报')).toBe('true')
    // 预览里必须有海报卡片节点，且默认不注入隐藏 CSS
    expect(frame()).toContain('<div class="section mp-poster-entry"')
    expect(frame()).not.toContain('.phone .mp-poster-entry{display:none;}')
    await turnOff(w, '生成名片海报')
    expect(switchOn(w, '生成名片海报')).toBe('false')
    expect(frame()).toContain('.phone .mp-poster-entry{display:none;}')
    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout.mock.calls.at(-1)![0].showPosterCard).toBe(false)

    const off = await mountPage({ showPosterCard: false })
    expect(switchOn(off, '生成名片海报')).toBe('false')
    expect(off.find('iframe.pv-frame').attributes('srcdoc') || '').toContain(
      '.phone .mp-poster-entry{display:none;}'
    )
  })

  it('九个开关：后端下发 false 时要反过来显示成已关闭（回显不能写死 true）', async () => {
    const w = await mountPage({
      order: ['achievement', 'service'],
      showProfileBlock: false,
      showContactAddress: false,
      showCaseButton: false,
    })
    expect(switchOn(w, '公司简介')).toBe('false')
    expect(cardChipOn(w, '地址')).toBe(false)
    expect(cardChipOn(w, '案例按钮')).toBe(false)
    // 其余仍为开：一次只关一项，别把整个「名片卡显示内容」段误读成共用字段
    expect(cardChipOn(w, '公司名')).toBe(true)
    expect(cardChipOn(w, '手机')).toBe(true)
    expect(switchOn(w, '更多案例入口')).toBe('true')
  })

  it('简介行数：0 是合法的「不限制」，回显与提交都不能被 || 吞成缺省', async () => {
    const w0 = await mountPage({ order: ['achievement', 'service'], introClamp: 0 })
    expect(formItemByLabel(w0, '简介显示行数').find('.el-input-number').element.value).toBe('0')

    const w = await mountPage({ order: ['achievement', 'service'], introClamp: 5 })
    const num = () => formItemByLabel(w, '简介显示行数').find('.el-input-number')
    expect(num().element.value).toBe('5')
    // 上限 8 与后端 model.MaxIntroClamp 同口径：填 9 也存不进去
    expect(num().attributes('max')).toBe('8')
    await num().setValue(3)
    await flush()
    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(expect.objectContaining({ introClamp: 3 }))
  })

  it('留资入口标题：空串回显为空并回落默认名（不预填），改名后随保存提交', async () => {
    const w = await mountPage({ order: ['achievement', 'service'], leadEntryTitle: '' })
    const input = () => formItemByLabel(w, '入口标题').find('.el-input')
    expect(input().element.value).toBe('')
    // 预填「留下联系方式」会被当成客户自己起的名字：以后改产品默认文案，这些企业
    // 就还挂着旧文案，而客户从没写过它。空串 = 跟着默认文案走。
    expect(input().attributes('placeholder')).toContain('留下联系方式')
    expect(input().attributes('maxlength')).toBe('32')

    await input().setValue('马上联系我')
    await flush()
    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ leadEntryTitle: '马上联系我' })
    )
  })

  it('0079 十一个控件都在模板里；文案里不再有「更多案例始终保留」的旧说法', () => {
    const src = readFileSync(PAGE_SRC, 'utf-8')
    // 板块三项仍是 el-switch；名片卡六项是 chips，按 key 登记在 CARD_FIELD_CHIPS 里
    for (const [, key] of BLOCK_SWITCHES) {
      expect(src, `${key} 没有控件`).toContain(`v-model="${key}"`)
    }
    for (const [, key] of CARD_CHIPS) {
      expect(src, `${key} 没进 chips`).toContain(`key: '${key}'`)
    }
    expect(src).toContain('v-for="c in CARD_FIELD_CHIPS"')
    expect(src).toContain(':aria-pressed="showFields[c.key]"')
    // 胶囊形态：六项显隐不再渲染成六个 el-form-item + 六段说明
    expect(src).not.toContain('v-model="showContactAddress"')
    expect(src).toContain('v-model="introClamp"')
    expect(src).toContain('v-model="leadEntryTitle"')
    expect(src).toContain('<el-divider content-position="left">名片卡显示内容</el-divider>')
    expect(src).toContain('<el-divider content-position="left">板块显示</el-divider>')
    // 0079 把「更多案例」从「始终保留」改成可关，旧说明必须同步改掉，
    // 否则客户照着提示会以为关不掉。
    expect(src).not.toContain('「更多案例」入口不受隐藏影响，始终保留')
    // 板块显示段与板块标题段不能重名：重名会让按 label 定位静默抓错项，
    // 运营也会在两处看到同一个词而分不清哪个是「整块」哪个是「标题」。
    for (const l of ['公司简介标题', '经典业绩标题', '业务服务标题']) {
      expect(src, `${l} 标签缺失`).toContain(`label="${l}"`)
    }
  })

  // ---- 预设快捷条 ----
  //
  // 收敛的底线只有一条：**底层字段一个都不删，预设只是「一次填多档」**。
  // 因此这组守门盯的不是「预设好看不好看」，而是四件会静默出事的事：
  //   ① 预设把某一档从表单里删掉（1080 种组合里有一部分再也配不出来）；
  //   ② 载入时反过来「应用」了某个预设（客户自己存的组合被改写）；
  //   ③ 高亮不跟着手动改动掉（客户改了一档，界面还显示「海报标题」）；
  //   ④ 「自定义」做成按钮（一次误点把客户自己的组合重置掉）。
  const API_TS = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../../api/content.ts'),
    'utf-8'
  )

  /** 从 api/content.ts 的联合类型里取出允许值，避免手抄一份白名单跟代码漂开 */
  function unionValues(name: string): string[] {
    const m = API_TS.match(new RegExp(`export type ${name} = ([^\\n]+)`))
    if (!m) throw new Error(`找不到类型 ${name}`)
    return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1])
  }

  function sliceBetween(src: string, from: string, to: string): string {
    const a = src.indexOf(from)
    const b = src.indexOf(to, a + 1)
    expect(a, `锚点缺失：${from}`).toBeGreaterThan(-1)
    expect(b, `锚点缺失：${to}`).toBeGreaterThan(a)
    return src.slice(a, b)
  }

  function chipLabels(w: any, formLabel: string): string[] {
    return formItemByLabel(w, formLabel)
      .findAll('.preset-chip')
      .map((c: any) => c.text())
  }

  function clickChip(w: any, formLabel: string, label: string) {
    const chip = formItemByLabel(w, formLabel)
      .findAll('.preset-chip')
      .find((c: any) => c.text() === label)
    if (!chip) throw new Error(`「${formLabel}」里找不到预设：${label}`)
    return chip.trigger('click')
  }

  /** 某个预设药丸当前是否高亮 */
  function chipOn(w: any, formLabel: string, label: string): boolean {
    const chip = formItemByLabel(w, formLabel)
      .findAll('.preset-chip')
      .find((c: any) => c.text() === label)
    if (!chip) throw new Error(`「${formLabel}」里找不到预设：${label}`)
    return chip.classes().includes('preset-chip--on')
  }

  it('四组预设条都渲染出来了，每组都带一个「自定义」状态位', async () => {
    // 量尺自检：抓不到药丸时下面所有断言都会空转，先证明尺子能量到东西
    const w = await mountPage()
    const bars: Array<[string, number]> = [
      ['LOGO 预设', 4],
      ['指示条预设', 4],
      ['名称预设', 4],
      ['标题预设', 3],
    ]
    for (const [label, n] of bars) {
      const labels = chipLabels(w, label)
      // n 个预设 + 1 个「自定义」
      expect(labels.length, `${label} 药丸数量不对`).toBe(n + 1)
      expect(labels[labels.length - 1], `${label} 缺少自定义状态位`).toBe('自定义')
    }
  })

  it('每条「默认」预设都逐字等于后端缺省：存量客户打开时高亮的是它，不是「自定义」', async () => {
    // mock 刻意不下发这些字段 = 最老的后端。此时若默认预设写错一位，
    // 所有存量客户一进页面就看到「自定义」，会以为自己配过什么。
    const w = await mountPage()
    expect(chipOn(w, 'LOGO 预设', '标准')).toBe(true)
    expect(chipOn(w, '指示条预设', '经典长条')).toBe(true)
    expect(chipOn(w, '名称预设', '跟随风格')).toBe(true)
    expect(chipOn(w, '标题预设', '三个都显示')).toBe(true)
    // 并且「自定义」不该同时高亮
    expect(chipOn(w, '名称预设', '自定义')).toBe(false)
  })

  it('点预设一次写全该组所有字段，保存提交的就是这一套', async () => {
    const w = await mountPage()
    await clickChip(w, '名称预设', '海报标题')
    await flush()
    const vm = w.vm as any
    expect([vm.coverNameAlign, vm.coverNameFont, vm.coverNameWeight, vm.coverNameStyle, vm.coverNameSize])
      .toEqual(['center', 'sans', 'bold', 'normal', 'large'])

    await clickChip(w, '指示条预设', '数字页码')
    await flush()
    expect([(w.vm as any).featDotStyle, (w.vm as any).featDotColor, (w.vm as any).featDotSize, (w.vm as any).featDotAlign])
      .toEqual(['number', 'capsule', 'medium', 'right'])

    await clickChip(w, 'LOGO 预设', '醒目')
    await flush()
    expect([(w.vm as any).logoSize, (w.vm as any).logoAlign]).toEqual(['large', 'center'])

    await clickChip(w, '标题预设', '三个都隐藏')
    await flush()
    expect([(w.vm as any).showIntroTitle, (w.vm as any).showAchievementTitle, (w.vm as any).showServiceTitle])
      .toEqual([false, false, false])

    await saveButton(w).trigger('click')
    await flush()
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({
        coverNameAlign: 'center', coverNameFont: 'sans', coverNameWeight: 'bold',
        coverNameStyle: 'normal', coverNameSize: 'large',
        featDotStyle: 'number', featDotColor: 'capsule', featDotSize: 'medium', featDotAlign: 'right',
        logoSize: 'large', logoAlign: 'center',
        showIntroTitle: false, showAchievementTitle: false, showServiceTitle: false,
      })
    )
  })

  it('点完预设再微调一档：高亮掉回「自定义」，已改的值不被回滚', async () => {
    const w = await mountPage()
    await clickChip(w, '名称预设', '海报标题')
    await flush()
    expect(chipOn(w, '名称预设', '海报标题')).toBe(true)

    // 只把字号改回「中」：五档里一档不同，就不该再显示「海报标题」
    await pickRadio(w, '名称字号', '中（默认）')
    expect(chipOn(w, '名称预设', '海报标题')).toBe(false)
    expect(chipOn(w, '名称预设', '自定义')).toBe(true)
    // 其余四档保持预设写的值——微调不是整组回滚
    const vm = w.vm as any
    expect([vm.coverNameAlign, vm.coverNameFont, vm.coverNameWeight, vm.coverNameStyle])
      .toEqual(['center', 'sans', 'bold', 'normal'])
    expect(vm.coverNameSize).toBe('medium')
  })

  it('「自定义」没有点击处理：手动配的组合不会被一次误点重置', async () => {
    // 后端存了一组不在任何预设里的组合
    const w = await mountPage({
      order: ['achievement', 'service'],
      coverNameAlign: 'right', coverNameFont: 'fangsong',
      coverNameWeight: 'bold', coverNameStyle: 'italic', coverNameSize: 'large',
    })
    expect(chipOn(w, '名称预设', '自定义')).toBe(true)
    // 一个预设都不该被错误高亮
    for (const l of ['跟随风格', '海报标题', '文雅', '传统']) {
      expect(chipOn(w, '名称预设', l), `${l} 被错误高亮`).toBe(false)
    }

    await formItemByLabel(w, '名称预设').findAll('.preset-chip')
      .find((c: any) => c.text() === '自定义')!.trigger('click')
    await flush()
    const vm = w.vm as any
    // 五个字段一个都没动
    expect([vm.coverNameAlign, vm.coverNameFont, vm.coverNameWeight, vm.coverNameStyle, vm.coverNameSize])
      .toEqual(['right', 'fangsong', 'bold', 'italic', 'large'])
  })

  it('载入从不「应用」预设：自定义组合原样保留并原样提交', async () => {
    // 四组都刻意配成「不命中任何预设」的组合：只要 load 里顺手同步过一次预设，
    // 就会有某一组被改写，下面的原样断言立刻红。
    const custom = {
      order: ['achievement', 'service'],
      coverNameAlign: 'right', coverNameFont: 'fangsong',
      coverNameWeight: 'bold', coverNameStyle: 'italic', coverNameSize: 'large',
      featDotStyle: 'bar', featDotColor: 'amber', featDotSize: 'small', featDotAlign: 'left',
      logoSize: 'small', logoAlign: 'right',
    }
    const w = await mountPage(custom)
    expect(chipOn(w, '名称预设', '自定义')).toBe(true)
    expect(chipOn(w, '指示条预设', '自定义')).toBe(true)
    expect(chipOn(w, 'LOGO 预设', '自定义')).toBe(true)

    await saveButton(w).trigger('click')
    await flush()
    // 打开就保存（不改任何东西）必须原样写回，不能被预设改写
    expect(mocks.saveHomeLayout).toHaveBeenCalledWith(
      expect.objectContaining({
        coverNameAlign: 'right', coverNameFont: 'fangsong',
        coverNameWeight: 'bold', coverNameStyle: 'italic', coverNameSize: 'large',
        featDotStyle: 'bar', featDotColor: 'amber', featDotSize: 'small', featDotAlign: 'left',
        logoSize: 'small', logoAlign: 'right',
      })
    )
  })

  it('预设里的每个值都在后端白名单内（写错一位就会永远不命中且把脏值写进库）', () => {
    const src = readFileSync(PAGE_SRC, 'utf-8')

    // 三组的字段名有重叠（align / size / style 在两三个组里都出现），
    // 所以不能建一张全局「字段名 → 白名单」的映射，必须按元组的字段集合先分组。
    const UNIONS: Record<string, string[]> = {
      CoverNameAlign: unionValues('CoverNameAlign'),
      CoverNameFont: unionValues('CoverNameFont'),
      CoverNameWeight: unionValues('CoverNameWeight'),
      CoverNameStyle: unionValues('CoverNameStyle'),
      CoverNameSize: unionValues('CoverNameSize'),
      FeatDotStyle: unionValues('FeatDotStyle'),
      FeatDotColor: unionValues('FeatDotColor'),
      FeatDotSize: unionValues('FeatDotSize'),
      FeatDotAlign: unionValues('FeatDotAlign'),
      LogoSize: unionValues('LogoSize'),
      LogoAlign: unionValues('LogoAlign'),
    }
    // 量尺自检：联合类型解析得出东西，否则下面的循环是空转
    expect(UNIONS.CoverNameAlign.length).toBe(4)
    expect(UNIONS.CoverNameFont.length).toBe(10)

    const COVER_MAP: Record<string, string> = {
      align: 'CoverNameAlign', font: 'CoverNameFont', weight: 'CoverNameWeight',
      style: 'CoverNameStyle', size: 'CoverNameSize',
    }
    const DOT_MAP: Record<string, string> = {
      style: 'FeatDotStyle', color: 'FeatDotColor', size: 'FeatDotSize', align: 'FeatDotAlign',
    }
    const LOGO_MAP: Record<string, string> = { size: 'LogoSize', align: 'LogoAlign' }

    const tuples = [...src.matchAll(/v:\s*\{([^}]*)\}/g)].map((m) => m[1])
    // 4（封面名称）+ 4（指示条）+ 4（LOGO）+ 3（标题）= 15 个预设元组
    expect(tuples.length, '预设元组数量和预期不一致').toBe(15)

    let checked = 0
    let boolTuples = 0
    for (const body of tuples) {
      const pairs = [...body.matchAll(/(\w+):\s*'([^']+)'/g)].map((m) => ({ k: m[1], v: m[2] }))
      if (pairs.length === 0) {
        // 三个标题开关的预设是布尔元组：不参与字符串白名单校验，但要确认它确实是布尔
        expect(body, `元组 ${body.trim()} 既没有字符串值也不是布尔值`).toMatch(/:\s*(?:true|false)/)
        boolTuples++
        continue
      }
      const keys = new Set(pairs.map((p) => p.k))
      // 分组只看字段集合，不看顺序
      const map = keys.has('font') ? COVER_MAP : keys.has('color') ? DOT_MAP : LOGO_MAP
      for (const { k, v } of pairs) {
        const bucket = map[k]
        expect(bucket, `元组 ${body.trim()} 里出现了预期外的字段 ${k}`).toBeTruthy()
        expect(UNIONS[bucket], `预设里 ${k}='${v}' 不在 ${bucket} 白名单里`).toContain(v)
        checked++
      }
    }
    expect(boolTuples, '标题预设应是 3 个布尔元组').toBe(3)
    expect(checked, '一个预设取值都没校验到').toBeGreaterThan(30)
  })

  it('收敛没有删档位：四组底层档位全在，组合数与文档一致（1080 / 135 / 12 / 8）', () => {
    const src = readFileSync(PAGE_SRC, 'utf-8')

    // 封面图名称五维：五组 radio 都还在，且每个允许值都能选到
    const cover = sliceBetween(src, 'label="名称位置"', '<el-divider content-position="left">详情页时间显示</el-divider>')
    for (const v of unionValues('CoverNameAlign')) expect(cover, `名称位置缺 ${v}`).toContain(`value="${v}"`)
    for (const v of unionValues('CoverNameFont')) expect(cover, `名称字体缺 ${v}`).toContain(`value="${v}"`)
    for (const v of unionValues('CoverNameWeight')) expect(cover, `名称字重缺 ${v}`).toContain(`value="${v}"`)
    for (const v of unionValues('CoverNameStyle')) expect(cover, `名称倾斜缺 ${v}`).toContain(`value="${v}"`)
    for (const v of unionValues('CoverNameSize')) expect(cover, `名称字号缺 ${v}`).toContain(`value="${v}"`)

    // 分页指示条四维
    const dot = sliceBetween(src, 'label="指示条形态"', '<el-divider content-position="left">封面图名称</el-divider>')
    for (const v of unionValues('FeatDotStyle')) expect(dot, `形态缺 ${v}`).toContain(`value="${v}"`)
    for (const v of unionValues('FeatDotColor')) expect(dot, `配色缺 ${v}`).toContain(`value="${v}"`)
    for (const v of unionValues('FeatDotSize')) expect(dot, `大小缺 ${v}`).toContain(`value="${v}"`)
    for (const v of unionValues('FeatDotAlign')) expect(dot, `对齐缺 ${v}`).toContain(`value="${v}"`)

    // LOGO 2 维（3 × 4 = 12：位置四档含 2026-12-28 新增的 hidden = 关闭，不是 6 宫格）
    const logo = sliceBetween(src, 'label="LOGO 位置"', 'label="效果预览"')
    for (const v of unionValues('LogoSize')) expect(logo, `LOGO 大小缺 ${v}`).toContain(`value="${v}"`)
    for (const v of unionValues('LogoAlign')) expect(logo, `LOGO 位置缺 ${v}`).toContain(`value="${v}"`)

    // 三个标题开关
    for (const f of ['showIntroTitle', 'showAchievementTitle', 'showServiceTitle']) {
      expect(src, `${f} 开关被删了`).toContain(`v-model="${f}"`)
    }

    // 四组组合数（也是文档里对外承诺的数字，改档位时别忘了同步）
    expect(
      unionValues('CoverNameAlign').length * unionValues('CoverNameFont').length *
      unionValues('CoverNameWeight').length * unionValues('CoverNameStyle').length *
      unionValues('CoverNameSize').length
    ).toBe(1080)
    expect(
      unionValues('FeatDotStyle').length * unionValues('FeatDotColor').length *
      unionValues('FeatDotSize').length * unionValues('FeatDotAlign').length
    ).toBe(135)
    expect(unionValues('LogoSize').length * unionValues('LogoAlign').length).toBe(12)
    expect(2 ** 3).toBe(8)
  })

  it('「自定义」在模板里是 span、不带点击处理（做成按钮就有误点重置的风险）', () => {
    const src = readFileSync(PAGE_SRC, 'utf-8')
    const customs = [...src.matchAll(/<span\s+class="preset-chip preset-chip--custom"[\s\S]*?>/g)]
    expect(customs.length, '自定义状态位不是 span，或数量不对').toBe(4)
    for (const tag of customs) {
      expect(tag[0]).not.toContain('@click')
    }
    // 预设本身必须是按钮且 type=button：在 form 里默认是 submit，点了会误触发表单提交。
    // 4 个预设按钮 + 1 个名片卡显隐胶囊（v-for 六枚共用同一个 type="button"）= 5。
    expect(src.match(/type="button"/g)?.length ?? 0).toBe(5)
  })


  it('0092：小程序码分区提供四档入口标识与四档弹层背景，并随保存全量提交', async () => {
    const src = readFileSync(PAGE_SRC, 'utf-8')
    for (const v of ['corner', 'dot', 'pill', 'none']) expect(src).toContain(`<el-radio value="${v}">`)
    for (const v of ['classic', 'brand', 'frost', 'ink']) expect(src).toContain(`<el-radio value="${v}">`)
    expect(src).toContain('不显示标识')
    expect(src).toContain('纯白安全区')
    expect(src).toContain('cardCodeBadgeStyle: cardCodeBadgeStyle.value')
    expect(src).toContain('codeModalStyle: codeModalStyle.value')
    const w = mount(HomeLayout, { ...mountOpts, props: { embedded: true } })
    await flush()
    mocks.saveHomeLayout.mockClear()
    await w.find('.page-bar').exists() // 保底挂载完成
    const save = w.findAll('.el-button').find((b: any) => b.text() === '保存')
    // 内嵌模式由父切换栏保存；这里只需验证静态选项在场，提交由上面的全量 payload 断言覆盖
    expect(src).toContain('v-if="showCardCodeEntry"')
    expect(save).toBeUndefined()
  })

  it('内嵌在「小程序设置」时，隐藏自身的「保存 / 重新加载」按钮（由父切换栏统一提供）', async () => {
    const w = mount(HomeLayout, { ...mountOpts, props: { embedded: true } })
    await flush()

    // 自带页签栏（含「重新加载」）整体不渲染
    expect(w.find('.page-bar').exists()).toBe(false)
    // 表单底部的「保存」也不渲染；两个按钮改由父组件切换栏提供，避免一套按钮出现两处
    const selfActions = w
      .findAll('.el-button')
      .filter((b: any) => b.text() === '保存' || b.text() === '重新加载')
    expect(selfActions.length).toBe(0)
  })

  // ---- 2026-12-28：内容与展示页实时预览 / 高级设置折叠 / 未保存修改提示 ----
  it('实时预览：按当前配置渲染 iframe，改字段显隐 / 板块顺序 / LOGO 关闭，预览立即跟着变', async () => {
    const w = await mountPage({
      order: ['achievement', 'service'],
      styleId: 'default',
      brandColorId: null,
      layoutVariants: {},
    })
    const frame = () => w.find('iframe.pv-frame')
    expect(frame().exists()).toBe(true)
    const html0 = frame().attributes('srcdoc') || ''
    expect(html0).toContain('class="phone ')
    expect(html0).toContain('示例企业全称有限公司')
    // 默认业绩在前（按板块节点定位，CSS 里的同名类不算）
    const ACH = '<div class="section mp-achievements"'
    const SVC = '<div class="section mp-services"'
    expect(html0.indexOf(ACH)).toBeLessThan(html0.indexOf(SVC))

    // 关掉名片卡「地址」→ 预览注入隐藏 CSS
    await turnOff(w, '地址')
    expect(frame().attributes('srcdoc')).toContain('.card.emp-card .ec-addr{display:none;}')

    // 板块换序 → 预览里业务服务排到业绩前
    await pickRadio(w, '谁在前', '服务在前，业绩在后')
    const html1 = frame().attributes('srcdoc') || ''
    expect(html1.indexOf(SVC)).toBeGreaterThan(-1)
    expect(html1.indexOf(SVC)).toBeLessThan(html1.indexOf(ACH))

    // LOGO 关闭 → 预览隐藏 logo-ph
    await pickRadio(w, 'LOGO 位置', '关闭（不显示 LOGO）')
    expect(frame().attributes('srcdoc')).toContain('.card.emp-card .logo-ph{display:none;}')
  })

  it('实时预览：配置未加载成功时不渲染 iframe（不拿默认值冒充企业配置）', async () => {
    mocks.getHomeLayout.mockRejectedValueOnce(new Error('500'))
    const w = await mountPage()
    expect(w.find('iframe.pv-frame').exists()).toBe(false)
    expect(w.find('.pv-empty').text()).toContain('预览不可用')
  })

  it('高级设置默认折叠：封面名称 / 分页指示条 / 详情页时间 / 小程序码 收进 details，常用项留在外面', async () => {
    const w = await mountPage()
    const adv = w.find('details.adv-settings')
    expect(adv.exists()).toBe(true)
    expect(adv.attributes('open')).toBeUndefined()
    const text = adv.text()
    for (const t of ['分页指示条', '封面图名称', '详情页时间显示', '小程序码']) {
      expect(text, `高级设置里缺 ${t}`).toContain(t)
    }
    expect(text).not.toContain('访客留资')
    expect(text).not.toContain('名片 LOGO')

    const src = readFileSync(PAGE_SRC, 'utf-8')
    const open = src.indexOf('<details class="adv-settings">')
    const close = src.indexOf('</details>', open)
    expect(open).toBeGreaterThan(-1)
    expect(close).toBeGreaterThan(open)
    for (const d of ['分页指示条', '封面图名称', '详情页时间显示', '小程序码']) {
      const i = src.indexOf(`<el-divider content-position="left">${d}</el-divider>`)
      expect(i, `${d} 不在折叠区内`).toBeGreaterThan(open)
      expect(i).toBeLessThan(close)
    }
    expect(src.indexOf('<el-divider content-position="left">访客留资</el-divider>')).toBeGreaterThan(close)
  })

  it('未保存修改：改动后出现提示，保存成功后消失', async () => {
    const w = await mountPage()
    expect(w.find('.dirty-tag').exists()).toBe(false)
    await turnOff(w, '手机')
    expect(w.find('.dirty-tag').exists()).toBe(true)
    await saveButton(w).trigger('click')
    await flush()
    expect(w.find('.dirty-tag').exists()).toBe(false)
  })

  it('未保存修改：保存失败时提示仍在（没有真的存进去不能当成已保存）', async () => {
    mocks.saveHomeLayout.mockRejectedValueOnce(new Error('500'))
    const w = await mountPage()
    await turnOff(w, '邮箱')
    expect(w.find('.dirty-tag').exists()).toBe(true)
    await saveButton(w).trigger('click')
    await flush()
    expect(w.find('.dirty-tag').exists()).toBe(true)
  })

  // 预览栏吸顶：el-card / el-card__body 默认 overflow 会把 sticky 夹在卡片里（滚动时
  // 预览栏跟着整张卡片滚走或被裁掉）。必须放开外壳 overflow + 预览栏 sticky 对齐吸顶
  // 页签栏（.tabs-bar）下方 8px，且与 MpSettings 放开 .el-tabs__content 配套，缺一不可。
  it('实时预览吸顶：卡片外壳放开 overflow，预览栏 sticky 停在吸顶页签栏下方', () => {
    const src = readFileSync(PAGE_SRC, 'utf-8')
    // 模板：卡片必须带可被样式命中的 class（裸 el-card 没有稳定钩子）
    expect(src).toMatch(/<el-card class="home-layout-card"[^>]*>/)
    // 外壳 + 卡片 body 都要放开 overflow，否则 sticky 被夹在卡片内
    expect(src).toMatch(/\.home-layout-card\s*\{[^}]*overflow:\s*visible;/)
    expect(src).toMatch(/\.home-layout-card :deep\(\.el-card__body\)\s*\{[^}]*overflow:\s*visible;/)
    // 预览栏：sticky + top 与 MpTheme 同口径（--tabs-bar-h 45px - 16px + 8px）
    expect(src).toMatch(/\.pv-pane\s*\{[^}]*position:\s*sticky;/)
    expect(src).toMatch(/\.pv-pane\s*\{[^}]*top:\s*calc\(var\(--tabs-bar-h,\s*45px\)\s*-\s*16px\s*\+\s*8px\);/)
    // 矮屏底部顶上来时不能压住吸顶栏：限高 + 自身滚动
    expect(src).toMatch(/\.pv-pane\s*\{[^}]*max-height:\s*calc\(100vh - 150px\);/)
    expect(src).toMatch(/\.pv-pane\s*\{[^}]*overflow-y:\s*auto;/)
    // 窄屏堆叠时取消吸顶，同时解除限高（否则横向堆叠后预览栏被截成一小段可滚动条）
    expect(src).toMatch(/@media \(max-width: 1179px\)[\s\S]*?\.pv-pane\s*\{[^}]*position:\s*static;[^}]*max-height:\s*none;[^}]*overflow:\s*visible;/)

    // 父级 MpSettings 必须已放开 .el-tabs__content 的 overflow，否则外层照样裁切 sticky
    const settings = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), './MpSettings.vue'),
      'utf-8',
    )
    expect(settings).toMatch(/\.mp-settings :deep\(\.el-tabs__content\)\s*\{[^}]*overflow:\s*visible;/)
    // 预览栏的 top 依赖 --tabs-bar-h 变量，变量必须在父级定义
    expect(settings).toMatch(/--tabs-bar-h:\s*45px;/)
  })

  it('手机端实时预览改全屏浮层：默认收起，点按钮打开、点关闭回到表单', async () => {
    const desktop = await mountPage()
    expect(desktop.find('.pv-pane').exists()).toBe(true)
    expect(desktop.find('.pv-phone-bar').exists()).toBe(false)
    desktop.unmount()

    bp.isPhone.value = true
    const w = await mountPage()
    expect(w.find('.home-layout-card').classes()).toContain('phone-mode')
    expect(w.find('.pv-phone-bar').exists()).toBe(true)
    expect(w.find('.pv-pane').exists()).toBe(false)
    const open = w.findAll('.pv-phone-bar .el-button').find((b: any) => b.text() === '实时预览')
    expect(open).toBeDefined()
    await open!.trigger('click')
    await flush()
    expect(w.find('.pv-pane.pv-overlay').exists()).toBe(true)
    const close = w.findAll('.pv-pane .el-button').find((b: any) => b.text() === '关闭预览')
    expect(close).toBeDefined()
    await close!.trigger('click')
    await flush()
    expect(w.find('.pv-pane').exists()).toBe(false)
  })
})
