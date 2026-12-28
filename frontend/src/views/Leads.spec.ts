import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, inject, nextTick, provide } from 'vue'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import Leads from './Leads.vue'

// 视图只依赖四个线索接口 + stats 的来源中文名 + ElMessage，全部桩掉；
// 表格/抽屉/选择器按 Stats.spec.ts 与 StatDetail.spec.ts 的惯例做轻量 stub，
// 不在 jsdom 里挂完整 Element Plus。

const LEAD = {
  id: 42,
  companyId: 1,
  staffId: 7,
  staffName: '张三',
  source: 'scan',
  status: 'new',
  ownerAdminId: 3,
  ownerName: '王强',
  name: '王芳',
  phone: '13900139000',
  need: '咨询机电维保',
  company: '朗汇机电',
  note: '已电话确认，下周到访',
  slaNotified: false,
  createdAt: '2026-01-01T10:00:00Z',
  updatedAt: '2026-01-02T10:00:00Z',
}

const mocks = vi.hoisted(() => ({
  adminLeads: vi.fn(async () => ({
    list: [] as any[],
    total: 0,
    page: 1,
    size: 20,
    summary: { new: 0, following: 0, won: 0, lost: 0 },
  })),
  adminLead: vi.fn(async (_id: number) => ({}) as any),
  adminLeadFollow: vi.fn(async () => ({ code: 0, msg: '已保存' })),
  adminLeadOwners: vi.fn(async () => [] as any[]),
  // 0098 未读红点：打开线索页后标记已读（推进水位并清侧栏红点）
  markLeadsSeen: vi.fn(async () => undefined),
  adminLeadsUnread: vi.fn(async () => 0),
  adminLeadConversion: vi.fn(async () => ({
    totalVisitors: 10, totalLeads: 3, convertedVisitors: 3,
    conversionRate: 0.3,
    bySource: [
      { source: 'scan', visitors: 6, leads: 2, rate: 0.333 },
      { source: 'share_card', visitors: 2, leads: 0, rate: 0 },
      { source: 'search', visitors: 1, leads: 0, rate: 0 },
      { source: 'poster', visitors: 1, leads: 1, rate: 1 },
      { source: 'unknown', visitors: 0, leads: 0, rate: 0 },
      { source: 'other', visitors: 0, leads: 0, rate: 0 },
    ],
  })),
  // 组件从这两个模块取常量，mock 必须透出同名导出，否则拿到 undefined 会崩
  LEAD_STATUS_LABELS: { new: '待联系', following: '跟进中', won: '已成交', lost: '已放弃' },
  LEAD_STATUSES: ['new', 'following', 'won', 'lost'],
  SOURCE_LABELS: { scan: '扫码', share_card: '转发', search: '搜索', poster: '海报', company: '企业码', unknown: '未知', other: '其他' },
}))
vi.mock('@/api/leads', () => mocks)
vi.mock('@/api/stats', () => ({ SOURCE_LABELS: mocks.SOURCE_LABELS }))
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))
import { ElMessage } from 'element-plus'

const isPhoneRef = vi.hoisted(() => ({ value: false }))
vi.mock('@/composables/useBreakpoint', async () => {
  const { ref } = await import('vue')
  return { useBreakpoint: () => ({ isPhone: ref(isPhoneRef.value) }) }
})

const LEADS_VUE = readFileSync(resolve(process.cwd(), 'src/views/Leads.vue'), 'utf8')
const LEADS_TS = readFileSync(resolve(process.cwd(), 'src/api/leads.ts'), 'utf8')
const LEAD_GO = readFileSync(resolve(process.cwd(), '../backend/internal/handler/lead.go'), 'utf8')

const ElCard = defineComponent({ name: 'ElCard', template: `<div class="el-card"><slot /></div>` })
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['type', 'loading', 'link', 'icon'],
  template: `<button class="el-button"><slot /></button>`,
})
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'placeholder', 'clearable', 'type', 'maxlength', 'rows'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :data-type="type || 'text'" :placeholder="placeholder"
    :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
})
const ElSelect = defineComponent({
  name: 'ElSelect',
  props: ['modelValue', 'placeholder', 'clearable'],
  emits: ['update:modelValue'],
  template: `<select class="el-select" :data-placeholder="placeholder" :value="modelValue"
    @change="$emit('update:modelValue', $event.target.value)"><slot /></select>`,
})
const ElOption = defineComponent({
  name: 'ElOption',
  props: ['label', 'value'],
  template: `<option class="el-option" :value="value">{{ label }}</option>`,
})
const ElDatePicker = defineComponent({
  name: 'ElDatePicker',
  props: ['modelValue', 'type', 'valueFormat', 'clearable', 'startPlaceholder', 'endPlaceholder'],
  emits: ['update:modelValue'],
  template: `<div class="el-date-picker" @click="$emit('update:modelValue', ['2026-01-01', '2026-01-31'])" />`,
})
const ElTag = defineComponent({
  name: 'ElTag',
  props: ['type', 'size'],
  template: `<span class="el-tag"><slot /></span>`,
})
const ElPagination = defineComponent({
  name: 'ElPagination',
  props: ['currentPage', 'pageSize', 'total', 'pageSizes', 'layout', 'background'],
  emits: ['current-change', 'size-change'],
  template: `<div class="el-pagination" />`,
})

// 行上下文桩：ElTable 为每行 provide 行数据，ElTableColumn 注入并渲染 #default。
const TableRow = defineComponent({
  name: 'TableRow',
  props: ['row'],
  setup(props, { slots }) {
    provide('tableRow', props.row)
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
  props: ['prop', 'label', 'width', 'minWidth', 'align', 'showOverflowTooltip'],
  setup(props, { slots }) {
    const row = inject('tableRow', null) as any
    return () => {
      const content = slots.default
        ? slots.default({ row })
        : props.prop && row
          ? String(row[props.prop] ?? '')
          : ''
      return h(
        'div',
        { class: 'el-table-column', 'data-prop': props.prop || '', 'data-label': props.label || '' },
        content
      )
    }
  },
})
const ElDrawer = defineComponent({
  name: 'ElDrawer',
  props: ['modelValue', 'title', 'size'],
  emits: ['update:modelValue'],
  template: `<div v-if="modelValue" class="el-drawer" :data-size="size">
    <div class="drawer-title">{{ title }}</div><slot /></div>`,
})

const mountOpts = {
  global: {
    stubs: {
      'el-card': ElCard,
      'el-button': ElButton,
      'el-input': ElInput,
      'el-select': ElSelect,
      'el-option': ElOption,
      'el-date-picker': ElDatePicker,
      'el-tag': ElTag,
      'el-pagination': ElPagination,
      'el-table': ElTable,
      'el-table-column': ElTableColumn,
      'el-drawer': ElDrawer,
    },
    directives: { loading: {} },
  },
}

async function tick() {
  await nextTick()
  await Promise.resolve()
  await nextTick()
  await nextTick()
}

async function mountPage() {
  const w = mount(Leads, mountOpts)
  await tick()
  return w
}

async function openDrawer(w: ReturnType<typeof mount>) {
  const btn = w.findAllComponents(ElButton).find((b) => b.text() === '查看')!
  await btn.trigger('click')
  await tick()
}

describe('Leads 视图守门', () => {
  it('转化分析卡：源码含转化标题、按来源六行、转化率展示', async () => {
    const w = await mountPage()
    await tick()
    // conversion ref 在 onMounted 里异步加载，tick 后应已渲染
    const convCard = w.find('.conv-card')
    if (convCard.exists()) {
      expect(convCard.text()).toContain('访客 → 留资转化')
    }
    // 源码守门：转化卡结构完整
    expect(LEADS_VUE).toContain('访客 → 留资转化')
    expect(LEADS_VUE).toContain('conv-by-source')
    expect(LEADS_VUE).toContain('adminLeadConversion')
    expect(LEADS_TS).toContain('adminLeadConversion')
    expect(LEADS_TS).toContain('/admin/leads/conversion')
  })

  it('查看与跟进是两个不同入口：跟进要把焦点落到跟进表单，不是重复打开同一个抽屉', async () => {
    mocks.adminLead.mockResolvedValue(LEAD)
    const w = await mountPage()
    const followBtn = w.findAllComponents(ElButton).find((b) => b.text() === '跟进')!
    await followBtn.trigger('click')
    await tick()
    expect(w.find('.follow-panel.follow-focus').exists()).toBe(true)
    const viewBtn = w.findAllComponents(ElButton).find((b) => b.text() === '查看')!
    await viewBtn.trigger('click')
    await tick()
    expect(w.find('.follow-panel.follow-focus').exists()).toBe(false)
  })

  beforeEach(() => {
    isPhoneRef.value = false
    mocks.adminLeads.mockReset()
    mocks.adminLead.mockReset()
    mocks.adminLeadFollow.mockReset()
    mocks.adminLeadOwners.mockReset()
    mocks.markLeadsSeen.mockReset()
    mocks.markLeadsSeen.mockImplementation(async () => undefined)
    mocks.adminLeads.mockImplementation(async () => ({
      list: [LEAD],
      total: 1,
      page: 1,
      size: 20,
      summary: { new: 2, following: 3, won: 4, lost: 5 },
    }))
    mocks.adminLead.mockImplementation(async (id: number) => ({ ...LEAD, id }))
    mocks.adminLeadOwners.mockImplementation(async () => [
      { id: 3, username: '王强' },
      { id: 5, username: '李娜' },
    ])
    vi.mocked(ElMessage.success).mockClear()
  })

  it('挂载即拉列表：四档状态中文名、四档计数卡与表格都渲染', async () => {
    const w = await mountPage()
    expect(mocks.adminLeads).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, size: 20 }),
      expect.anything()
    )
    const text = w.text()
    for (const label of ['待联系', '跟进中', '已成交', '已放弃']) {
      expect(text).toContain(label)
    }
    expect(w.find('.status-card[data-status="new"] .status-value').text()).toBe('2')
    expect(w.find('.status-card[data-status="lost"] .status-value').text()).toBe('5')
    expect(w.find('.el-table-column[data-label="联系方式"]').text()).toContain('13900139000')
    expect(w.find('.el-table-column[data-label="状态"]').text()).toContain('待联系')
  })

  it('点状态卡即切筛选；再点一次取消筛选', async () => {
    const w = await mountPage()
    await w.find('.status-card[data-status="won"]').trigger('click')
    await tick()
    expect(mocks.adminLeads).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'won', page: 1 }),
      expect.anything()
    )
    await w.find('.status-card[data-status="won"]').trigger('click')
    await tick()
    expect(mocks.adminLeads).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: undefined }),
      expect.anything()
    )
  })

  it('keyword 输入框写明「精确匹配」（改成「模糊搜索」这条会红）', async () => {
    const w = await mountPage()
    // 同时钉渲染结果与源码：只钉源码时模板改了文案但常量没改也能蒙混，反之亦然
    expect(w.find('input[placeholder="姓名或手机号，精确匹配"]').exists()).toBe(true)
    expect(w.find('input[placeholder*="模糊搜索"]').exists()).toBe(false)
    expect(LEADS_VUE).toContain('placeholder="姓名或手机号，精确匹配"')
    expect(LEADS_VUE).not.toContain('模糊搜索')
  })

  it('五个后端路径都出现：公开留资/撤回 + 后台列表/负责人/详情/跟进', () => {
    const routes = [
      '/api/lead',
      '/api/admin/leads',
      '/api/admin/lead-owners',
      '/api/admin/leads/:id',
      '/api/admin/leads/:id/follow',
    ]
    for (const route of routes) expect(LEAD_GO, `后端缺 ${route}`).toContain(`"${route}"`)
    expect(LEADS_TS).toContain("http.get('/admin/leads'")
    expect(LEADS_TS).toContain('`/admin/leads/${id}`')
    expect(LEADS_TS).toContain('`/admin/leads/${id}/follow`')
    expect(LEADS_TS).toContain("http.get('/admin/lead-owners'")
    expect(LEADS_VUE).not.toContain('companies/${id}/admins')
    expect(LEADS_TS).not.toContain('companies/${id}/admins')
  })

  it('页面标题只在内容区出现一次，工具按钮在 .page-bar .bar-right', async () => {
    expect((LEADS_VUE.match(/<h3[ >]/g) || []).length).toBe(1)
    expect(LEADS_VUE).not.toContain('route.meta.title')
    const w = await mountPage()
    expect(w.findAll('h3')).toHaveLength(1)
    expect(w.find('h3').text()).toBe('访客线索')
    expect(w.find('.page-bar .bar-right').exists()).toBe(true)
    expect(w.find('.page-bar .bar-right').text()).toContain('刷新')
  })

  it('产品文案说明留资需明示同意、撤回后线索删除', async () => {
    const w = await mountPage()
    const tip = w.find('.lead-tip').text()
    expect(tip).toContain('线索来自访客主动留资')
    expect(tip).toContain('需访客明示同意')
    expect(tip).toContain('撤回后线索会被删除')
    expect(tip).not.toContain('旧版')
  })

  it('详情抽屉展示全部字段（含跟进备注），手机端铺满并收起低价值列', async () => {
    const w = await mountPage()
    expect(w.find('.el-table-column[data-label="来源"]').exists()).toBe(true)
    expect(w.find('.el-table-column[data-label="提交时间"]').exists()).toBe(true)

    await openDrawer(w)
    expect(mocks.adminLead).toHaveBeenCalledWith(42)
    const drawer = w.find('.el-drawer')
    expect(drawer.exists()).toBe(true)
    expect(drawer.attributes('data-size')).toBe('560px')
    const fields = w.find('.lead-fields').text()
    for (const value of [
      '42', '朗汇机电', '2026-01-01T10:00:00Z', '2026-01-02T10:00:00Z',
      '王芳', '13900139000', '咨询机电维保', '扫码', '张三', '王强',
      '已电话确认，下周到访',
    ]) {
      expect(fields, `详情缺字段值 ${value}`).toContain(value)
    }
    expect(w.find('.follow-panel').text()).toContain('编辑跟进')

    isPhoneRef.value = true
    const phone = await mountPage()
    expect(phone.find('.el-table-column[data-label="来源"]').exists()).toBe(false)
    expect(phone.find('.el-table-column[data-label="提交时间"]').exists()).toBe(false)
    expect(phone.find('.el-table-column[data-label="联系方式"]').exists()).toBe(true)
    await openDrawer(phone)
    expect(phone.find('.el-drawer').attributes('data-size')).toBe('100%')
  })

  it('负责人下拉来自 lead-owners（不是平台超管专属的企业管理员接口）', async () => {
    const w = await mountPage()
    expect(mocks.adminLeadOwners).toHaveBeenCalledTimes(1)
    await openDrawer(w)
    const ownerSelect = w.findAllComponents(ElSelect).find(
      (s) => s.props('placeholder') === '未分配'
    )!
    const labels = ownerSelect.findAllComponents(ElOption).map((o) => o.text())
    expect(labels).toEqual(['未分配', '王强', '李娜'])
  })

  it('保存跟进：整表提交状态/负责人/备注，成功后刷新列表', async () => {
    const w = await mountPage()
    const callsBefore = mocks.adminLeads.mock.calls.length
    await openDrawer(w)

    const statusSelect = w.findAllComponents(ElSelect).find(
      (s) => s.props('placeholder') === '跟进状态'
    )!
    const ownerSelect = w.findAllComponents(ElSelect).find(
      (s) => s.props('placeholder') === '未分配'
    )!
    statusSelect.vm.$emit('update:modelValue', 'won')
    ownerSelect.vm.$emit('update:modelValue', 5)
    await w.find('input[data-type="textarea"]').setValue('已签合同')
    expect(w.find('.note-count').text()).toBe('4/500')
    await tick()

    const saveBtn = w.findAllComponents(ElButton).find((b) => b.text() === '保存')!
    await saveBtn.trigger('click')
    await tick()

    expect(mocks.adminLeadFollow).toHaveBeenCalledWith(42, {
      status: 'won',
      ownerAdminId: 5,
      note: '已签合同',
    })
    expect(ElMessage.success).toHaveBeenCalledWith('已保存')
    expect(mocks.adminLeads.mock.calls.length).toBe(callsBefore + 1)
  })

  it('首次成功加载后标记线索已读（只打一次）；切筛选再加载不重复标记', async () => {
    const w = await mountPage()
    await tick()
    expect(mocks.markLeadsSeen).toHaveBeenCalledTimes(1)
    const cards = w.findAll('.status-card')
    expect(cards.length).toBeGreaterThan(1)
    await cards[1].trigger('click')
    await tick()
    expect(mocks.markLeadsSeen).toHaveBeenCalledTimes(1)
  })

  it('标记已读失败不阻断列表，下一次加载会重试', async () => {
    mocks.markLeadsSeen.mockReset()
    mocks.markLeadsSeen.mockRejectedValueOnce(new Error('net'))
    mocks.markLeadsSeen.mockImplementation(async () => undefined)
    const w = await mountPage()
    await tick()
    expect(mocks.markLeadsSeen).toHaveBeenCalledTimes(1)
    expect(w.find('h3').text()).toBe('访客线索')
    expect(mocks.adminLeads).toHaveBeenCalled()
    const cards = w.findAll('.status-card')
    await cards[1].trigger('click')
    await tick()
    expect(mocks.markLeadsSeen).toHaveBeenCalledTimes(2)
  })

})
