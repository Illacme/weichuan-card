import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, h, provide, inject, computed } from 'vue'

// 行业包页：包内容编译内置、只读；唯一的后台写操作是「启用 / 停用」开关。
//
// 这里钉四件事：
//   ① 退役包要显示成「已退役」而不是从列表里消失——藏起来会让运营以为自己记错了名字；
//   ② 分类骨架按包里给的顺序展示（数组顺序 = 小程序 Tab 顺序，运营要能对着核对）；
//   ③ 页面没有「新增 / 编辑 / 删除包」入口——那些内容随二进制走，点了也存不下来；
//   ④ 状态列接真实开关：停用后包不可再被选用；风格模板列显示中文名，展开区不再重复。

vi.mock('@/api/industryPacks', () => ({
  listIndustryPacks: vi.fn(),
  getIndustryPack: vi.fn(),
  getCompanyIndustryPack: vi.fn(),
  getIndustryPackHistory: vi.fn(),
  setIndustryPackStatus: vi.fn(),
}))
vi.mock('@/api/stylePresets', () => ({ getStylePresets: vi.fn() }))

const stylePresetsPayload = {
  enabled: false,
  presets: [
    { id: 'compat-default', name: '标准均衡（兼容）', description: '', legacyStyleId: 'default', variants: {} },
    { id: 'compat-ink', name: '紧凑信息（兼容）', description: '', legacyStyleId: 'ink', variants: {} },
  ],
  variants: [
    { module: 'hero', variants: ['default', 'sidebar'] },
    { module: 'achievements', variants: ['default', 'horizontal'] },
  ],
}
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {}, ZoomIn: {} }))
const isPhoneRef = vi.hoisted(() => ({ value: false }))
vi.mock('@/composables/useBreakpoint', async () => {
  const { ref } = await import('vue')
  return { useBreakpoint: () => ({ isPhone: ref(isPhoneRef.value) }) }
})

import { listIndustryPacks, getIndustryPackHistory, setIndustryPackStatus } from '@/api/industryPacks'
import { getStylePresets } from '@/api/stylePresets'
import IndustryPacks from './IndustryPacks.vue'
import { ElSelect, ElOption } from '@/test/elStubs'

const ElCard = defineComponent({ name: 'ElCard', template: `<div class="el-card"><slot /></div>` })
const ElAlert = defineComponent({
  name: 'ElAlert',
  props: ['title', 'description', 'type', 'closable', 'showIcon'],
  template: `<div class="el-alert">{{ title }}{{ description }}</div>`,
})
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['loading', 'type', 'icon'],
  template: `<button class="el-button" v-bind="$attrs"><slot /></button>`,
})
const ElTag = defineComponent({
  name: 'ElTag',
  props: ['type', 'size', 'effect'],
  template: `<span class="el-tag" :data-type="type"><slot /></span>`,
})
const ElEmpty = defineComponent({
  name: 'ElEmpty',
  props: ['description'],
  template: `<div class="el-empty">{{ description }}</div>`,
})
const TableRow = defineComponent({
  name: 'TableRow',
  props: ['row'],
  setup(props, { slots }) {
    provide('tableRow', computed(() => props.row))
    return () => h('div', { class: 'el-table-row' }, slots.default ? slots.default() : [])
  },
})
const ElTable = defineComponent({
  name: 'ElTable',
  props: ['data', 'border', 'stripe'],
  setup(props, { slots }) {
    return () =>
      h(
        'div',
        { class: 'el-table' },
        (props.data || []).map((row: any, i: number) =>
          h(TableRow, { key: i, row }, () => (slots.default ? slots.default() : null))
        )
      )
  },
})
const ElTableColumn = defineComponent({
  name: 'ElTableColumn',
  props: ['prop', 'label', 'width', 'align', 'minWidth', 'type', 'showOverflowTooltip'],
  setup(props, { slots }) {
    const rowRef = inject('tableRow', null) as any
    return () => {
      const row = rowRef ? rowRef.value : null
      // 没有自定义插槽的列（prop="name"）要照真实 el-table 的行为取 row[prop]，
      // 否则桩把「名称」整列渲染成空白，测试会以为页面没数据
      const content = slots.default
        ? slots.default({ row })
        : props.prop && row
          ? String(row[props.prop] ?? '')
          : ''
      return h('div', { class: 'el-table-column', 'data-prop': props.prop, 'data-label': props.label }, content)
    }
  },
})

// 折叠区桩：把默认插槽和 title 插槽都渲染出来，这样「规划中」区块的文案可被断言。
const ElCollapse = defineComponent({ name: 'ElCollapse', template: `<div class="el-collapse"><slot /></div>` })
const ElCollapseItem = defineComponent({
  name: 'ElCollapseItem',
  template: `<div class="el-collapse-item"><div class="el-collapse-title"><slot name="title" /></div><slot /></div>`,
})
const ElDialog = defineComponent({
  name: 'ElDialog',
  props: ['modelValue', 'title', 'width'],
  setup(props, { slots }) {
    return () =>
      props.modelValue
        ? h('div', { class: 'el-dialog', 'data-title': props.title }, slots.default ? slots.default() : [])
        : null
  },
})
const stubs = {
  'el-select': ElSelect,
  'el-option': ElOption,
  'el-card': ElCard,
  'el-alert': ElAlert,
  'el-button': ElButton,
  'el-tag': ElTag,
  'el-empty': ElEmpty,
  'el-table': ElTable,
  'el-table-column': ElTableColumn,
  'el-dialog': ElDialog,
  'el-collapse': ElCollapse,
  'el-collapse-item': ElCollapseItem,
}

const packs = [
  {
    code: 'engineering-electrical', name: '工程机电', version: '1.0.0', status: 'stable',
    runtimeEnabled: true,
    description: '机电安装、配电施工、设备工程类企业', styleId: 'default', styleName: '标准均衡', brandColorId: 'brand-indigo', brandColorName: '靛蓝', primaryColor: '#38429c', bgGradientStrength: 100,
    stylePresetId: 'compat-default', variants: { hero: 'badge', achievements: 'grid' },
    advancedAppearance: false, features: [],
    categories: [
      { name: '居住住宅', sort: 1, iconAssetId: 'icon-building-2', iconThumb: 'icons/icon-building-2.png' },
      { name: '医院、学校', sort: 2, iconAssetId: 'icon-hospital', iconThumb: 'icons/icon-hospital.png' },
    ],
    content: {
      introTitle: '企业简介', achievementTitle: '工程业绩',
      serviceTitle: '业务范围', leadEntryTitle: '获取工程报价',
    },
    workflow: { showLeadEntry: true, leadPromiseDays: 3 },
    assets: { iconKeywords: ['工程', '配电'], coverKeywords: ['专业', '科技'], posterKeywords: ['民生', '高端'] },
    recommendedAssets: [
      { category: 'icon', keywords: ['工程'], items: [{ id: 'icon-building-2', name: '楼宇建筑', thumb: 'icons/icon-building-2.png' }] },
      { category: 'cover', keywords: ['专业'], items: [{ id: 'cover-skyline', name: '城市天际线', thumb: 'thumbs/covers/cover-skyline.jpg' }] },
      { category: 'poster', keywords: ['高端'], items: [{ id: 'poster-arcs', name: '弧线海报', thumb: 'thumbs/posters/poster-arcs.jpg' }] },
    ],
    dashboard: { dimensions: ['region'], cards: ['shareRate'] },
    usage: { boundCompanies: 5, outdatedCompanies: 2, lastAppliedAt: '2026-12-10T10:00:00+08:00' },
  },
  {
    code: 'old-pack', name: '老包', version: '0.9.0', status: 'deprecated',
    runtimeEnabled: false,
    description: '', styleId: 'ink', styleName: '紧凑信息', brandColorId: 'brand-blue', brandColorName: '宝蓝', primaryColor: '#334155', bgGradientStrength: 80,
    stylePresetId: 'compat-ink', variants: {}, advancedAppearance: true,
    features: ['mp_template_advanced'],
    categories: [{ name: '旧分类', sort: 1 }],
    content: { introTitle: null, achievementTitle: null, serviceTitle: null, leadEntryTitle: null },
    workflow: { showLeadEntry: null, leadPromiseDays: null },
    assets: { iconKeywords: [] },
    recommendedAssets: [],
    dashboard: { dimensions: [], cards: [] },
    usage: { boundCompanies: 0, outdatedCompanies: 0, lastAppliedAt: null },
  },
]

async function setup() {
  const w = mount(IndustryPacks, { global: { stubs, directives: { loading: {} } } })
  await flushPromises()
  return w
}

describe('行业包页 · 只读清单', () => {
  beforeEach(() => {
    isPhoneRef.value = false
    vi.clearAllMocks()
    // 每例拿独立副本：开关用例会更新行状态，不能让下一例读到上一例的残留值
    ;(listIndustryPacks as any).mockResolvedValue({ code: 0, data: structuredClone(packs) })
    ;(getStylePresets as any).mockResolvedValue({ code: 0, data: stylePresetsPayload })
    ;(setIndustryPackStatus as any).mockResolvedValue({ code: 0 })
    ;(getIndustryPackHistory as any).mockResolvedValue({
      code: 0,
      data: [
        {
          version: '1.0.0', current: true,
          changes: [{ kind: 'changed', section: '板块标题', target: '业绩标题', text: '板块标题「业绩标题」：项目业绩 → 工程业绩' }],
        },
        {
          version: '0.9.0', current: false,
          changes: [{ kind: 'added', section: '版本', target: '0.9.0', text: '初始版本' }],
        },
      ],
    })
  })

  it('版本历史只读弹窗：按包拉归档 diff，且与企业应用历史分开', async () => {
    const w = await setup()
    const btn = w.findAll('button').find((b) => b.text() === '版本历史')!
    expect(btn, '版本行应有只读入口').toBeTruthy()
    await btn.trigger('click')
    await flushPromises()
    expect(getIndustryPackHistory).toHaveBeenCalledWith('engineering-electrical')
    const dialog = w.find('.el-dialog')
    expect(dialog.exists()).toBe(true)
    expect(dialog.attributes('data-title')).toContain('版本历史 · 工程机电')
    expect(dialog.text()).toContain('板块标题「业绩标题」：项目业绩 → 工程业绩')
    expect(dialog.text()).toContain('当前版本')
    expect(dialog.text()).toContain('历史版本')
    expect(dialog.text()).toContain('初始版本')
  })

  it('按后端清单渲染，分类骨架顺序与包一致', async () => {
    const w = await setup()
    const text = w.text()
    expect(text).toContain('工程机电')
    expect(text).toContain('engineering-electrical')
    expect(text).toContain('1.0.0')
    // 分类按 sort 顺序展示（数组顺序 = 小程序 Tab 顺序）
    const first = text.indexOf('居住住宅')
    const second = text.indexOf('医院、学校')
    expect(first).toBeGreaterThan(-1)
    expect(second).toBeGreaterThan(first)
  })

  it('分类骨架展示默认封面缩略图，src 走素材库公开端点（与 iconAssetId 同源）', async () => {
    const w = await setup()
    const thumbs = w.findAll('.cat-thumb')
    expect(thumbs.length, '两条带 iconAssetId 的分类各出一张缩略图').toBe(2)
    const srcs = thumbs.map((i) => i.attributes('src') || '')
    expect(srcs[0]).toContain('/assets/file/icons/icon-building-2.png')
    expect(srcs[1]).toContain('/assets/file/icons/icon-hospital.png')
    // 缩略图来自后端下发的 iconThumb，不在前端拿 ID 反查素材库
    expect(srcs.every((s) => s.includes('/assets/file/'))).toBe(true)
    // 没给 iconThumb 的退役包分类不渲染空图（否则会挂一个碎图占位）
    const retired = w.findAll('.el-table-row').find((r) => r.text().includes('老包'))!
    expect(retired.find('.cat-thumb').exists()).toBe(false)
  })

  it('展开显示完整清单：板块标题 / 流程开关 / 推荐素材 / 看板预置（注明仅说明）', async () => {
    const w = await setup()
    const text = w.text()
    expect(text).toContain('简介：企业简介')
    expect(text).toContain('业绩：工程业绩')
    expect(text).toContain('留资：获取工程报价')
    expect(text).toContain('留资入口：显示')
    expect(text).toContain('承诺联系：3 天内')
    expect(text).toContain('配电')
    expect(text).toContain('封面 专业')
    expect(text).toContain('封面 科技')
    expect(text).toContain('海报 民生')
    expect(text).toContain('海报 高端')
    expect(text).toContain('看板预置（维度字段与卡片；实际分布见「行业看板」）')
    expect(text).toContain('维度：region')
    expect(text).toContain('卡片：shareRate')
  })

  it('展开显示推荐素材缩略图，三组都走素材库公开端点（不是只给关键词）', async () => {
    const w = await setup()
    const thumbs = w.findAll('.rec-thumb')
    expect(thumbs.length, '工程机电三组各一张').toBe(3)
    const srcs = thumbs.map((i) => i.attributes('src') || '')
    expect(srcs[1]).toContain('/assets/file/thumbs/covers/cover-skyline.jpg')
    expect(srcs[2]).toContain('/assets/file/thumbs/posters/poster-arcs.jpg')
    expect(srcs.every((s) => s.includes('/assets/file/'))).toBe(true)
    const retired = w.findAll('.el-table-row').find((r) => r.text().includes('老包'))!
    expect(retired.findAll('.rec-thumb').length).toBe(0)
    expect(retired.text()).toContain('未配置')
  })

  it('内容大图只放大本包分类封面与推荐素材，不塞演示租户整页示意', async () => {
    const w = await setup()
    const btn = w.findAll('button').find((b) => b.text() === '查看内容大图')!
    expect(btn, '包详情应有内容大图入口').toBeTruthy()
    await btn.trigger('click')
    await flushPromises()
    const dialog = w.find('.el-dialog')
    expect(dialog.exists()).toBe(true)
    expect(dialog.attributes('data-title')).toContain('包内容大图 · 工程机电')
    expect(dialog.find('iframe').exists()).toBe(false)
    expect(dialog.text()).toContain('分类默认封面（2 个分类）')
    expect(dialog.text()).toContain('1. 居住住宅')
    expect(dialog.text()).toContain('推荐封面素材（专业）')
    expect(dialog.text()).toContain('城市天际线')
    expect(dialog.text()).not.toContain('示例企业')
    expect(dialog.text()).toContain('不含企业演示数据')
    const covers = dialog.findAll('.big-cover').map((i) => i.attributes('src') || '')
    expect(covers.length).toBeGreaterThanOrEqual(5)
    expect(covers.every((s) => s.includes('/assets/file/'))).toBe(true)
  })

  it('状态列显示运行时有效状态；退役包不给开关（不能靠开关复活）', async () => {
    const w = await setup()
    const rows = w.findAll('.el-table-row')
    const stable = rows.find((r) => r.text().includes('工程机电'))!
    const retired = rows.find((r) => r.text().includes('老包'))!
    expect(stable.text()).toContain('可用于开通')
    expect(stable.findAll('button').some((b) => b.text() === '停用')).toBe(true)
    expect(retired.text()).toContain('已退役')
    expect(retired.findAll('button').some((b) => ['启用', '停用'].includes(b.text()))).toBe(false)
  })

  it('旧后端未下发运行时字段时跟随 status，不把整页误报成「已停用」', async () => {
    // devserver / 生产后端还是旧二进制时，packView 没有 runtimeEnabled；
    // 此时显示「可用于开通」才与后端 packRuntimeEnabled 的「缺行跟随 status」一致。
    const legacy = structuredClone(packs).map(({ runtimeEnabled: _enabled, ...rest }: any) => rest)
    ;(listIndustryPacks as any).mockResolvedValueOnce({ code: 0, data: legacy })
    const w = await setup()
    const stable = w.findAll('.el-table-row').find((r) => r.text().includes('工程机电'))!
    expect(stable.text()).toContain('可用于开通')
    expect(stable.text()).not.toContain('已停用')
  })

  it('停用 / 启用调用后台覆盖接口并同步行内状态（同一时刻只处理一个包）', async () => {
    const w = await setup()
    let stable = w.findAll('.el-table-row').find((r) => r.text().includes('工程机电'))!
    await stable.findAll('button').find((b) => b.text() === '停用')!.trigger('click')
    await flushPromises()
    expect(setIndustryPackStatus).toHaveBeenCalledWith('engineering-electrical', false)
    stable = w.findAll('.el-table-row').find((r) => r.text().includes('工程机电'))!
    expect(stable.text()).toContain('已停用')
    expect(stable.text()).not.toContain('可用于开通')

    await stable.findAll('button').find((b) => b.text() === '启用')!.trigger('click')
    await flushPromises()
    expect(setIndustryPackStatus).toHaveBeenCalledWith('engineering-electrical', true)
    stable = w.findAll('.el-table-row').find((r) => r.text().includes('工程机电'))!
    expect(stable.text()).toContain('可用于开通')
    expect(stable.text()).not.toContain('已启用')
  })

  it('显式启用过的包与从未配置的包显示同一种可用状态，不叠概念', async () => {
    // 显式 enabled=true 与「没有覆盖行、跟随清单」业务上完全等价。
    // 运营不该从两个绿色标签里猜二者有没有差别。
    const explicit = structuredClone(packs).map((p: any) => ({
      ...p,
      runtimeOverride: p.code === 'engineering-electrical',
    }))
    ;(listIndustryPacks as any).mockResolvedValueOnce({ code: 0, data: explicit })
    const w = await setup()
    const stable = w.findAll('.el-table-row').find((r) => r.text().includes('工程机电'))!
    expect(stable.text()).toContain('可用于开通')
    expect(stable.text()).not.toContain('已启用')
  })

  it('开关请求失败时保持本地状态，不把失败显示成成功', async () => {
    ;(setIndustryPackStatus as any).mockRejectedValueOnce(new Error('boom'))
    const w = await setup()
    const stable = w.findAll('.el-table-row').find((r) => r.text().includes('工程机电'))!
    await stable.findAll('button').find((b) => b.text() === '停用')!.trigger('click')
    await flushPromises()
    const after = w.findAll('.el-table-row').find((r) => r.text().includes('工程机电'))!
    expect(after.text()).toContain('可用于开通')
  })

  it('风格模板列显示服务端下发的中文名，展开区不再重复外观说明', async () => {
    const w = await setup()
    const labels = w.findAll('.el-table-column').map((c) => c.attributes('data-label'))
    expect(labels).toContain('状态')
    expect(labels).toContain('风格模板')
    expect(labels).not.toContain('授权依赖')
    const engineering = w.findAll('.el-table-row').find((r) => r.text().includes('工程机电'))!
    expect(engineering.text()).toContain('标准均衡')
    expect(engineering.text()).toContain('靛蓝 · 100%')
    const swatch = engineering.find('.color-swatch')
    expect(swatch.exists()).toBe(true)
    expect((swatch.element as HTMLElement).style.backgroundColor).toBe('rgb(56, 66, 156)')
    expect(w.text()).not.toContain('内置风格与配色全部基础可用')
    expect(w.text()).not.toContain('授权：')
  })

  it('旧后端没下发中文名时回落 id，不留空白列', async () => {
    const legacy = structuredClone(packs).map((p) => {
      const copy = { ...p } as Record<string, unknown>
      delete copy.styleName
      delete copy.brandColorName
      delete copy.primaryColor
      delete copy.bgGradientStrength
      return copy
    })
    ;(listIndustryPacks as any).mockResolvedValue({ code: 0, data: legacy })
    const w = await setup()
    const old = w.findAll('.el-table-row').find((r) => r.text().includes('老包'))!
    expect(old.text()).toContain('ink')
    expect(old.text()).toContain('brand-blue')
    expect(old.text()).not.toContain('%')
    expect(old.find('.color-swatch').exists()).toBe(false)
  })

  it('包没给的项显示为「默认/未配置」，不把 null 当内容渲染', async () => {
    const w = await setup()
    const rows = w.findAll('.el-table-row')
    const retired = rows.find((r) => r.text().includes('老包'))
    expect(retired, '退役包行应存在').toBeTruthy()
    expect(retired!.text()).toContain('简介：默认（公司简介）')
    expect(retired!.text()).toContain('留资入口：默认（显示）')
    expect(retired!.text()).toContain('承诺联系：默认（不承诺）')
    expect(retired!.text()).toContain('未配置')
  })

  it('退役包显示为「已退役」，仍在列表里（藏起来等于让人以为记错了名字）', async () => {
    const w = await setup()
    // 必须按行断言：只查全文里有没有这两个词，把标签贴反了也照样通过
    const rows = w.findAll('.el-table-row')
    const stable = rows.find((r) => r.text().includes('工程机电'))
    const retired = rows.find((r) => r.text().includes('老包'))
    expect(stable, '可用包应出现在列表里').toBeTruthy()
    expect(retired, '退役包也要留在列表里').toBeTruthy()
    expect(stable!.text()).toContain('可用于开通')
    expect(stable!.text()).not.toContain('已退役')
    expect(retired!.text()).toContain('已退役')
    expect(retired!.text()).not.toContain('可用于开通')
  })

  it('风格预设组合只读展示：整组套用标未开放，指向风格模板第 4 步的逐模块选择', async () => {
    const w = await setup()
    expect(getStylePresets).toHaveBeenCalled()
    const collapse = w.find('.style-preset-collapse')
    expect(collapse.exists()).toBe(true) // 预设区块应渲染
    const text = collapse.text()
    expect(text).toContain('只读 · 整组套用未开放')
    expect(text).not.toContain('规划中') // 单模块变体早已可选，不能再让人误以为整套风格系统没做完
    expect(text).toContain('整组套用未开放') // enabled=false 只挡整组套用，不能让人以为整体不可选
    expect(text).toContain('内容管理 → 风格模板')
    expect(text).toContain('第 4 步')
    expect(text).toContain('真机验收 T61–T66')
    // 第 0 期旧文案不得回潮：变体已可选可存，不再说端上不支持 / 后续版本上线
    expect(text).not.toContain('端上尚未支持')
    expect(text).not.toContain('端上渲染将在后续版本')
    expect(text).not.toContain('已启用')
    // 模块变体来自接口，不在前端写死
    expect(text).toContain('hero')
    expect(text).toContain('sidebar')
    expect(text).toContain('horizontal')
    // 4 个兼容预设里至少出现前两个（名字 + 对应旧风格）
    expect(text).toContain('标准均衡（兼容）')
    expect(text).toContain('兼容现有风格 default')
  })

  it('预设接口失败时静默降级：不渲染预设区块，主包清单不受影响', async () => {
    ;(getStylePresets as any).mockRejectedValue(new Error('boom'))
    const w = await setup()
    expect(w.find('.style-preset-collapse').exists()).toBe(false)
    // 主清单仍要正常渲染——预设是附加信息，失败不能拖垮整页
    expect(w.text()).toContain('工程机电')
  })

  it('不再展示授权/收费文案：内置风格与配色全部基础可用', async () => {
    const w = await setup()
    expect(w.text()).not.toContain('mp_template_advanced')
    expect(w.text()).not.toContain('基础版即可')
    expect(w.text()).not.toContain('需要授权')
  })

  it('使用情况列显示绑定数、可升级数与最近应用时间，未绑定的包不显示可升级', async () => {
    const w = await setup()
    const rows = w.findAll('.el-table-row')
    const used = rows.find((r) => r.text().includes('工程机电'))
    const unused = rows.find((r) => r.text().includes('老包'))
    expect(used, '工程机电行应存在').toBeTruthy()
    expect(unused, '老包行应存在').toBeTruthy()
    expect(used!.text()).toContain('绑定 5 家')
    expect(used!.text()).toContain('可升级 2 家')
    expect(used!.text()).toContain('最近应用 2026-12-10')
    expect(unused!.text()).toContain('绑定 0 家')
    expect(unused!.text()).toContain('暂无企业绑定')
    expect(unused!.text()).not.toContain('可升级')
    expect(unused!.text()).not.toContain('最近应用')
  })

  it('清单读取失败时给提示且不白屏', async () => {
    ;(listIndustryPacks as any).mockRejectedValue(new Error('boom'))
    const w = await setup()
    const { ElMessage } = await import('element-plus')
    expect((ElMessage.error as any)).toHaveBeenCalled()
    // 失败后应落到空态，而不是抛错让整页空白
    expect(w.find('.el-empty').exists()).toBe(true)
  })

  it('包内容没有新增 / 编辑 / 删除入口；启停是唯一被允许的后台写操作', async () => {
    const w = await setup()
    const labels = w.findAll('button').map((b) => b.text())
    for (const banned of ['新增', '编辑', '删除', '保存']) {
      expect(labels.some((l) => l.includes(banned)), `不该有「${banned}」入口：包随版本发布，后台改不了`).toBe(false)
    }
    expect(labels.some((l) => l === '停用')).toBe(true)
  })

  it('状态筛选：按可用于开通 / 已停用 / 已退役过滤，与状态列口径一致', async () => {
    const w = await setup()
    expect(w.findAll('.el-table-row')).toHaveLength(2)
    await w.find('select.status-filter').setValue('retired')
    expect(w.findAll('.el-table-row')).toHaveLength(1)
    expect(w.text()).toContain('老包')
    await w.find('select.status-filter').setValue('disabled')
    expect(w.findAll('.el-table-row')).toHaveLength(0)
    await w.find('select.status-filter').setValue('enabled')
    expect(w.findAll('.el-table-row')).toHaveLength(1)
    expect(w.text()).toContain('工程机电')
  })

  it('手机端收掉次要列，只留展开/名称/版本/状态，启停与版本历史仍可点', async () => {
    const desk = await setup()
    expect(desk.findAll('.el-table-row')[0].findAll('.el-table-column')).toHaveLength(8)

    isPhoneRef.value = true
    const phone = await setup()
    const cols = phone.findAll('.el-table-row')[0].findAll('.el-table-column')
    expect(cols.map((c) => c.attributes('data-label'))).toEqual([undefined, '名称', '版本', '状态'])
    expect(cols[2].text()).toContain('版本历史')
    expect(cols[3].text()).toContain('停用')
  })

  it('源码守门：四个次要列按 isPhone 收，两个弹窗都挂 resp-dialog 手机全屏', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/views/platform/IndustryPacks.vue'), 'utf8')
    expect(src).toContain("import { useBreakpoint } from '@/composables/useBreakpoint'")
    for (const label of ['编码', '风格模板', '分类数', '使用情况']) {
      expect(src, `${label} 列在手机上没收掉`).toMatch(
        new RegExp(`<el-table-column[^>]*label="${label}"[^>]*v-if="!isPhone"`),
      )
    }
    expect(src.match(/class="resp-dialog"/g)).toHaveLength(2)
  })
})

describe('行业包页 · 风格预设 enabled=true 的现行口径', () => {
  beforeEach(() => {
    isPhoneRef.value = false
    vi.clearAllMocks()
    ;(listIndustryPacks as any).mockResolvedValue({ code: 0, data: structuredClone(packs) })
    ;(getStylePresets as any).mockResolvedValue({
      code: 0,
      data: { ...stylePresetsPayload, enabled: true },
    })
    ;(getIndustryPackHistory as any).mockResolvedValue({ code: 0, data: [] })
  })

  it('enabled=true 时标「已启用」，整组套用入口指向风格模板第 4 步', async () => {
    const w = await setup()
    const collapse = w.find('.style-preset-collapse')
    const text = collapse.text()
    expect(text).toContain('已支持整组套用')
    expect(text).toContain('已启用')
    expect(text).not.toContain('整组套用未开放')
    expect(text).toContain('内容管理 → 风格模板')
    expect(text).toContain('第 4 步')
    expect(text).toContain('T61–T67')
  })
})
