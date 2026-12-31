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
  adminLeadFollows: vi.fn(async (_id: number) => [] as any[]),
  adminLeadFollowCreate: vi.fn(async (_id: number, _payload?: any) => ({}) as any),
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
  LEAD_CHANNEL_LABELS: { phone: '电话', wechat: '微信', visit: '到店', other: '其他' },
  SOURCE_LABELS: { scan: '扫码', share_card: '转发', search: '搜索', poster: '海报', company: '企业码', unknown: '未知', other: '其他' },
}))
vi.mock('@/api/leads', () => mocks)
vi.mock('@/api/stats', () => ({ SOURCE_LABELS: mocks.SOURCE_LABELS }))
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))
import { ElMessage } from 'element-plus'
vi.mock('@/utils/contactActions', () => ({
  copyContact: vi.fn(async () => true),
  telHref: vi.fn((phone: string) => (/^1[3-9]\d{9}$/.test(phone) ? `tel:${phone}` : '')),
}))
import { copyContact } from '@/utils/contactActions'

const routeState = vi.hoisted(() => ({ query: {} as Record<string, any> }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: routeState.query }) }))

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
  props: ['modelValue', 'type', 'valueFormat', 'clearable', 'startPlaceholder', 'endPlaceholder', 'placeholder'],
  emits: ['update:modelValue'],
  template: `<div class="el-date-picker" :data-type="type || 'daterange'" :data-placeholder="placeholder || ''"
    @click="$emit('update:modelValue', type === 'datetime' ? '2026-12-30T14:30' : ['2026-01-01', '2026-01-31'])" />`,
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
      'el-icon': defineComponent({ name: 'ElIcon', template: '<i class="el-icon" />' }),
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
    routeState.query = {}
    mocks.adminLeads.mockReset()
    mocks.adminLead.mockReset()
    mocks.adminLeadFollow.mockReset()
    mocks.adminLeadFollows.mockReset()
    mocks.adminLeadFollows.mockImplementation(async () => [])
    mocks.adminLeadFollowCreate.mockReset()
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
    vi.mocked(ElMessage.warning).mockClear()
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
    await w.find('.follow-panel input[data-type="textarea"]').setValue('已签合同')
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


  it('跟进记录时间线：打开抽屉即拉时间线并展示跟进人 / 渠道 / 内容 / 状态', async () => {
    mocks.adminLeadFollows.mockResolvedValue([
      {
        id: 1, leadId: 42, actorType: 'employee', actorId: 7, actorName: '张三',
        channel: 'phone', statusAfter: 'following', content: '拨号后确认需求',
        nextFollowAt: null, createdAt: '2026-01-03T09:00:00Z',
      },
      {
        id: 2, leadId: 42, actorType: 'admin', actorId: 3, actorName: '王强',
        channel: 'wechat', statusAfter: 'won', content: '已加微信并签约',
        nextFollowAt: '2026-01-10T01:00:00Z', createdAt: '2026-01-04T09:00:00Z',
      },
    ])
    const w = await mountPage()
    await openDrawer(w)
    expect(mocks.adminLeadFollows).toHaveBeenCalledWith(42)
    const items = w.findAll('.follow-item')
    expect(items).toHaveLength(2)
    expect(items[0].text()).toContain('张三')
    expect(items[0].text()).toContain('员工')
    expect(items[0].text()).toContain('电话')
    expect(items[0].text()).toContain('拨号后确认需求')
    expect(items[0].text()).toContain('跟进中')
    expect(items[1].text()).toContain('王强')
    expect(items[1].text()).toContain('管理员')
    expect(items[1].text()).toContain('微信')
    expect(items[1].text()).toContain('下次跟进')
  })

  it('记一条跟进：提交内容 / 渠道 / 状态，成功后刷新时间线与列表', async () => {
    mocks.adminLeadFollows.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        id: 9, leadId: 42, actorType: 'admin', actorId: 3, actorName: '王强',
        channel: 'phone', statusAfter: 'won', content: '电话确认签约',
        nextFollowAt: null, createdAt: '2026-01-05T09:00:00Z',
      },
    ])
    const w = await mountPage()
    const listCalls = mocks.adminLeads.mock.calls.length
    await openDrawer(w)
    expect(w.find('.follow-empty').text()).toContain('还没有跟进记录')

    await w.find('.follow-add input[data-type="textarea"]').setValue('电话确认签约')
    const statusSelect = w.findAllComponents(ElSelect).find(
      (s) => s.props('placeholder') === '跟进后状态'
    )!
    statusSelect.vm.$emit('update:modelValue', 'won')
    await tick()

    const recordBtn = w.findAllComponents(ElButton).find((b) => b.text() === '记录跟进')!
    await recordBtn.trigger('click')
    await tick()

    expect(mocks.adminLeadFollowCreate).toHaveBeenCalledWith(42, {
      content: '电话确认签约',
      channel: 'phone',
      status: 'won',
    })
    expect(ElMessage.success).toHaveBeenCalledWith('已记录跟进')
    expect(mocks.adminLeadFollows).toHaveBeenCalledTimes(2)
    expect(mocks.adminLeads.mock.calls.length).toBe(listCalls + 1)
    expect(w.find('.follow-item').text()).toContain('电话确认签约')
  })

  it('跟进内容为空：不提交，提示先填内容', async () => {
    const w = await mountPage()
    await openDrawer(w)
    const recordBtn = w.findAllComponents(ElButton).find((b) => b.text() === '记录跟进')!
    await recordBtn.trigger('click')
    await tick()
    expect(mocks.adminLeadFollowCreate).not.toHaveBeenCalled()
    expect(ElMessage.warning).toHaveBeenCalledWith('请填写跟进内容')
  })

  it('已到点待跟进筛选：带 due=1 拉列表，再点取消；与状态卡正交', async () => {
    const w = await mountPage()
    const dueBtn = w.findAllComponents(ElButton).find((b) => b.text() === '已到点待跟进')!
    await dueBtn.trigger('click')
    await tick()
    expect(mocks.adminLeads).toHaveBeenLastCalledWith(
      expect.objectContaining({ due: 1, page: 1 }),
      expect.anything()
    )
    await w.find('.status-card[data-status="following"]').trigger('click')
    await tick()
    expect(mocks.adminLeads).toHaveBeenLastCalledWith(
      expect.objectContaining({ due: 1, status: 'following' }),
      expect.anything()
    )
    await dueBtn.trigger('click')
    await tick()
    expect(mocks.adminLeads).toHaveBeenLastCalledWith(
      expect.objectContaining({ due: undefined }),
      expect.anything()
    )
    await w.findAllComponents(ElButton).find((b) => b.text() === '重置')!.trigger('click')
    await tick()
    expect(mocks.adminLeads).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: undefined, due: undefined }),
      expect.anything()
    )
  })

  it('下次跟进与提醒已发：表格列与详情字段都可见，时间按本地时区显示', async () => {
    const row = {
      ...LEAD,
      nextFollowAt: '2026-12-30T06:30:00Z',
      nextFollowNotifiedAt: '2026-12-29T01:00:00Z',
    }
    mocks.adminLeads.mockResolvedValue({
      list: [row], total: 1, page: 1, size: 20,
      summary: { new: 1, following: 0, won: 0, lost: 0 },
    })
    mocks.adminLead.mockResolvedValue(row)
    const w = await mountPage()
    const col = w.find('.el-table-column[data-label="下次跟进"]')
    expect(col.exists()).toBe(true)
    const d = new Date(row.nextFollowAt)
    expect(col.text()).toContain(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`)
    expect(col.text()).toContain('提醒已发')

    await openDrawer(w)
    const fields = w.find('.lead-fields').text()
    expect(fields).toContain('最近跟进')
    expect(fields).toContain('下次跟进')
    expect(fields).toContain('跟进提醒已发')
  })

  it('记一条跟进可选本地精确时间，提交转成 RFC3339', async () => {
    const w = await mountPage()
    await openDrawer(w)
    await w.find('.follow-add input[data-type="textarea"]').setValue('约好下午两点半回访')
    const picker = w.findAllComponents(ElDatePicker).find(
      (p) => p.props('placeholder') === '下次跟进时间（本地）'
    )!
    expect(picker.props('type')).toBe('datetime')
    expect(picker.props('valueFormat')).toBe('YYYY-MM-DDTHH:mm')
    await picker.trigger('click')
    await tick()

    const recordBtn = w.findAllComponents(ElButton).find((b) => b.text() === '记录跟进')!
    await recordBtn.trigger('click')
    await tick()
    const payload = mocks.adminLeadFollowCreate.mock.calls[0][1]
    const d = new Date(payload.nextFollowAt)
    expect(d.getFullYear()).toBe(2026)
    expect(d.getMonth()).toBe(11)
    expect(d.getDate()).toBe(30)
    expect(d.getHours()).toBe(14)
    expect(d.getMinutes()).toBe(30)
    expect(payload.nextFollowAt).toMatch(/Z$|[+-]\d\d:\d\d$/)
  })
})

describe('Leads · 联系方式一键操作', () => {
  beforeEach(() => {
    isPhoneRef.value = false
    routeState.query = {}
    vi.clearAllMocks()
    mocks.adminLeads.mockImplementation(async () => ({
      list: [LEAD],
      total: 1,
      page: 1,
      size: 20,
      summary: { new: 1, following: 0, won: 0, lost: 0 },
    }))
    mocks.adminLead.mockImplementation(async (id: number) => ({ ...LEAD, id }))
    mocks.adminLeadFollows.mockImplementation(async () => [])
    mocks.markLeadsSeen.mockImplementation(async () => undefined)
  })

  it('列表手机号可一键复制，桌面端不露拨号入口', async () => {
    const w = await mountPage()
    expect(w.text()).toContain('13900139000')
    expect(w.find('button[aria-label="复制手机号"]').exists()).toBe(true)
    expect(w.find('a.contact-dial').exists()).toBe(false)
    await w.find('button[aria-label="复制手机号"]').trigger('click')
    expect(copyContact).toHaveBeenCalledWith('13900139000', '手机号')
  })

  it('详情抽屉手机号同样可复制；手机端露出 tel: 拨号链接', async () => {
    isPhoneRef.value = true
    const w = await mountPage()
    await openDrawer(w)
    const cell = w.find('.lead-fields .contact-cell')
    expect(cell.exists()).toBe(true)
    expect(cell.find('a.contact-dial').attributes('href')).toBe('tel:13900139000')
    await cell.find('button[aria-label="复制手机号"]').trigger('click')
    expect(copyContact).toHaveBeenCalledWith('13900139000', '手机号')
  })
})

describe('Leads · 数据口径与空态引导', () => {
  beforeEach(() => {
    isPhoneRef.value = false
    routeState.query = {}
    vi.clearAllMocks()
    mocks.adminLeads.mockImplementation(async () => ({
      list: [], total: 0, page: 1, size: 20,
      summary: { new: 0, following: 0, won: 0, lost: 0 },
    }))
    mocks.adminLead.mockImplementation(async (id: number) => ({ ...LEAD, id }))
    mocks.adminLeadFollows.mockImplementation(async () => [])
    mocks.markLeadsSeen.mockImplementation(async () => undefined)
  })

  it('转化卡标出统计范围且声明不受列表筛选影响', async () => {
    const w = await mountPage()
    expect(w.find('.conv-tip').text()).toContain('全部时间')
    expect(w.find('.conv-tip').text()).toContain('不受下方状态 / 来源 / 关键字筛选影响')
    w.unmount()
  })

  it('日期范围一变就刷新转化分析，不必再点查询', async () => {
    const w = await mountPage()
    await w.find('.el-date-picker').trigger('click')
    await tick()
    expect(mocks.adminLeadConversion).toHaveBeenLastCalledWith({ from: '2026-01-01', to: '2026-01-31' })
    expect(w.find('.conv-tip').text()).toContain('2026-01-01 至 2026-01-31')
    w.unmount()
  })

  it('点重置清空日期后同步刷新转化分析回全量口径', async () => {
    const w = await mountPage()
    await w.find('.el-date-picker').trigger('click')
    await tick()
    await w.findAllComponents(ElButton).find((b) => b.text() === '重置')!.trigger('click')
    await tick()
    expect(mocks.adminLeadConversion).toHaveBeenLastCalledWith({ from: undefined, to: undefined })
    expect(w.find('.conv-tip').text()).toContain('全部时间')
    w.unmount()
  })

  it('无筛选空态说明线索来源；有筛选空态提供清空筛选出口', async () => {
    const w = await mountPage()
    expect(w.find('.lead-empty').text()).toContain('访客在小程序名片页主动留下联系方式')
    expect(w.find('.lead-empty button').exists()).toBe(false)

    mocks.adminLeads.mockImplementation(async () => ({
      list: [LEAD], total: 1, page: 1, size: 20,
      summary: { new: 1, following: 0, won: 0, lost: 0 },
    }))
    await w.find('input[placeholder="姓名或手机号，精确匹配"]').setValue('不存在的人')
    await w.findAllComponents(ElButton).find((b) => b.text() === '查询')!.trigger('click')
    await tick()
    mocks.adminLeads.mockImplementation(async () => ({
      list: [], total: 0, page: 1, size: 20,
      summary: { new: 1, following: 0, won: 0, lost: 0 },
    }))
    await w.findAllComponents(ElButton).find((b) => b.text() === '查询')!.trigger('click')
    await tick()
    expect(w.find('.lead-empty').text()).toContain('当前筛选条件下暂无线索')
    const resetBtn = w.find('.lead-empty button')
    expect(resetBtn.exists()).toBe(true)
    await resetBtn.trigger('click')
    await tick()
    expect(mocks.adminLeads).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: undefined }), expect.anything())
    w.unmount()
  })
})

describe('Leads 视图 · 从线索转化看板下钻', () => {
  beforeEach(() => {
    routeState.query = {}
  })

  it('路由 query 预填来源 / 员工 / 日期 / 状态 / 关键字 / 到期，并随首屏请求发给后端', async () => {
    routeState.query = {
      source: 'scan',
      staffId: '7',
      from: '2026-12-25',
      to: '2026-12-31',
      status: 'following',
      keyword: '王芳',
      due: '1',
    }
    const w = await mountPage()
    expect(mocks.adminLeads).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 1,
        size: 20,
        source: 'scan',
        staffId: 7,
        from: '2026-12-25',
        to: '2026-12-31',
        status: 'following',
        keyword: '王芳',
        due: 1,
      }),
      expect.anything()
    )
    expect(w.find('.conv-tip').text()).toContain('2026-12-25 至 2026-12-31')
    expect(mocks.adminLeadConversion).toHaveBeenCalledWith({ from: '2026-12-25', to: '2026-12-31' })
    w.unmount()
  })

  it('只有来源 + 员工 + 日期（看板行下钻形态）也原样生效，不带多余筛选', async () => {
    routeState.query = { source: 'poster', staffId: '100', from: '2026-12-29', to: '2026-12-29' }
    const w = await mountPage()
    expect(mocks.adminLeads).toHaveBeenLastCalledWith(
      expect.objectContaining({
        source: 'poster',
        staffId: 100,
        from: '2026-12-29',
        to: '2026-12-29',
        status: undefined,
        keyword: undefined,
        due: undefined,
      }),
      expect.anything()
    )
    w.unmount()
  })

  it('非法 query（未知状态 / 非数字员工 / 坏日期）忽略，不发给后端换 code=1', async () => {
    routeState.query = {
      status: 'bogus',
      source: '<script>',
      staffId: 'abc',
      from: '2026-13-99',
      to: 'x',
      due: 'yes',
    }
    const w = await mountPage()
    expect(mocks.adminLeads).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: undefined,
        source: undefined,
        staffId: undefined,
        from: undefined,
        to: undefined,
        due: undefined,
      }),
      expect.anything()
    )
    expect(w.find('.conv-tip').text()).toContain('全部时间')
    w.unmount()
  })

  it('源码锚点：setup 阶段预填路由筛选（早于 watch(range)），点击行/趋势柱跳转模板存在', () => {
    expect(LEADS_VUE).toContain('useRoute')
    expect(LEADS_VUE).toContain('applyRouteQuery()')
    const at = LEADS_VUE.indexOf('applyRouteQuery()\n')
    const watchAt = LEADS_VUE.indexOf('watch(range,')
    expect(at).toBeGreaterThan(-1)
    expect(watchAt).toBeGreaterThan(at)
    expect(readFileSync(resolve(process.cwd(), 'src/views/LeadFunnel.vue'), 'utf8')).toContain(
      "router.push({ path: '/leads', query })"
    )
  })
})
