import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mount } from '@vue/test-utils'
import { nextTick, defineComponent, h, provide, inject } from 'vue'
import Employees from './Employees.vue'
import { ElSelect, ElOption } from '@/test/elStubs'

// 员工管理页依赖 api/employees（列表 / 增 / 停启用 / 重置密码）与 element-plus 的消息 / 确认框，
// 全部 mock 掉网络与 UI 反馈层；分页用真实的 useServerTable（服务端分页组合式函数），
// 顺带覆盖其与视图的联动（翻页 / 改每页条数 / 操作后重载）。
// 注意：vi.mock 工厂会被提升到文件顶部，里面引用的 mock 必须经 vi.hoisted 预先创建，
// 否则访问 const 会撞 TDZ（Cannot access before initialization）。
const mocks = vi.hoisted(() => ({
  getWxacode: vi.fn(),
  // 列表接口返回服务端分页信封 { list, total, page, size }（见 api/request.ts 的 Paged）
  // 标注 any：夹具只填断言用到的字段，免去为每行补齐全部 Employee 字段
  listEmployees: vi.fn(async (): Promise<any> => ({
    list: [
      { staffId: 1, name: '张三', title: '工程师', phone: '13800000001', landline: '021-11111111', email: 'z@a.com', avatar: '', status: 'enabled', createdAt: '2026-01-01 10:00:00', wechatBound: true, openid: 'o****0001' },
      { staffId: 2, name: '李四', title: '销售', phone: '13900000002', landline: '', email: 'l@a.com', avatar: '', status: 'disabled', createdAt: '2026-01-02 10:00:00', wechatBound: false, openid: '' },
      { staffId: 3, name: '王五', title: '经理', phone: '13700000003', landline: '', email: 'w@a.com', avatar: '', status: 'enabled', createdAt: '2026-01-03 10:00:00', wechatBound: true, openid: 'o****0003' },
    ],
    total: 3,
    page: 1,
    size: 10,
  })),
  createEmployee: vi.fn(async () => ({ staffId: 99, initialPassword: 'init123' })),
  updateEmployee: vi.fn(async () => ({ code: 0 })),
  updateEmployeeEntries: vi.fn(async () => ({ code: 0 })),
  disableEmployee: vi.fn(async () => ({ code: 0 })),
  enableEmployee: vi.fn(async () => ({ code: 0 })),
  resetPassword: vi.fn(async () => 'reset123'),
  exportEmployee: vi.fn(async () => {}),
  exportEmployees: vi.fn(async () => {}),
}))
// 手机断点开关：useBreakpoint 的 isPhone 由用例按需置 true，验证窄屏卡片视图路径
// 员工自助样式卡片读写 /api/admin/home-layout（与「小程序设置」同一份配置）
const contentMocks = vi.hoisted(() => ({
  getHomeLayout: vi.fn(async (): Promise<any> => ({})),
  saveHomeLayout: vi.fn(async (_p: any) => ({ code: 0 })),
  getStaffStyleOverrideCount: vi.fn(async () => 0),
  resetStaffStyleOverrides: vi.fn(async () => 0),
}))
const isPhoneRef = vi.hoisted(() => ({ value: false }))
const {
  listEmployees,
  createEmployee,
  updateEmployee,
  updateEmployeeEntries,
  disableEmployee,
  enableEmployee,
  resetPassword,
  exportEmployee,
  exportEmployees,
} = mocks
import { getWxacode } from '@/api/wechat'

vi.mock('@/api/employees', () => mocks)
vi.mock('@/api/wechat', () => ({ getWxacode: mocks.getWxacode }))
vi.mock('@/api/content', () => contentMocks)
vi.mock('@/composables/useBreakpoint', async () => {
  const { ref } = await import('vue')
  return { useBreakpoint: () => ({ isPhone: ref(isPhoneRef.value) }) }
})
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  ElMessageBox: { confirm: vi.fn(async () => 'confirm') },
}))
vi.mock('@/utils/contactActions', () => ({
  copyContact: vi.fn(async () => true),
  telHref: vi.fn((phone: string) => (/^1[3-9]\d{9}$/.test(phone) ? `tel:${phone}` : '')),
}))
import { copyContact } from '@/utils/contactActions'
// 图标仅作为 prop 值传递（:prefix-icon）或模板渲染（UploadField 的「从素材库选择」），桩成普通对象即可
vi.mock('@element-plus/icons-vue', () => ({
  Refresh: {}, Plus: {}, Search: {}, Download: {}, Picture: {}, CopyDocument: {}, Phone: {},
}))

import { ElMessageBox } from 'element-plus'

// ── 轻量 stub（jsdom 下完整 Element Plus 过重易 OOM） ──
const ElCard = defineComponent({ name: 'ElCard', template: `<div class="el-card"><slot /></div>` })
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'placeholder', 'clearable'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :placeholder="placeholder" :value="modelValue"
    @input="$emit('update:modelValue', $event.target.value)" />`,
})
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['type', 'loading', 'link'],
  template: `<button class="el-button"><slot /></button>`,
})
const ElForm = defineComponent({
  name: 'ElForm',
  methods: {
    validate: () => Promise.resolve(true),
    clearValidate: () => {},
  },
  template: `<form class="el-form"><slot /></form>`,
})
const ElFormItem = defineComponent({ name: 'ElFormItem', template: `<div class="el-form-item"><slot /></div>` })
const ElImage = defineComponent({ name: 'ElImage', props: ['src', 'fit'], template: `<img class="el-image" />` })
const ElTag = defineComponent({ name: 'ElTag', props: ['type', 'effect'], template: `<span class="el-tag"><slot /></span>` })
const ElDialog = defineComponent({
  name: 'ElDialog',
  props: ['modelValue', 'title', 'width'],
  template: `<div v-if="modelValue" class="el-dialog"><h3>{{ title }}</h3><slot /><slot name="footer" /></div>`,
})
const ElDescriptions = defineComponent({ name: 'ElDescriptions', props: ['column', 'border'], template: `<div class="el-descriptions"><slot /></div>` })
const ElDescriptionsItem = defineComponent({ name: 'ElDescriptionsItem', props: ['label'], template: `<div class="el-descriptions-item"><slot /></div>` })
const ElPagination = defineComponent({
  name: 'ElPagination',
  props: ['currentPage', 'pageSize', 'total', 'pageSizes', 'layout', 'background'],
  emits: ['update:currentPage', 'update:pageSize'],
  template: `<div class="el-pagination" />`,
})

// 表格行上下文：ElTable 为每一行包一层 TableRow 并 provide 行数据，
// ElTableColumn 注入后转发给本列 #default 槽——复刻 Element Plus「列槽拿 { row }」的行为。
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
  props: ['prop', 'label', 'width', 'align', 'fixed', 'minWidth', 'showOverflowTooltip'],
  setup(props, { slots }) {
    const row = inject('tableRow', null) as any
    return () => {
      // 复刻 Element Plus：无作用域槽时按 prop 直接取行字段渲染（如姓名 / 手机列）
      const content = slots.default
        ? slots.default({ row })
        : props.prop && row
          ? String(row[props.prop] ?? '')
          : ''
      return h('div', { class: 'el-table-column' }, content)
    }
  },
})

// el-switch：外层带 data-model-value，用例据此断言「开关当前是开还是关」，
// 并可以点击切换（复刻 Element Plus 的点击行为：翻转 modelValue）
const ElSwitch = defineComponent({
  name: 'ElSwitch',
  props: ['modelValue', 'activeText', 'inactiveText'],
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('button', {
        class: 'el-switch',
        'data-model-value': String(!!props.modelValue),
        onClick: () => emit('update:modelValue', !props.modelValue),
      }, props.modelValue ? props.activeText : props.inactiveText)
  },
})

const mountOpts = {
  global: {
    stubs: {
      'el-card': ElCard,
      'el-input': ElInput,
      'el-button': ElButton,
      'el-form': ElForm,
      'el-form-item': ElFormItem,
      'el-image': ElImage,
      'el-tag': ElTag,
      'el-dialog': ElDialog,
      'el-descriptions': ElDescriptions,
      'el-descriptions-item': ElDescriptionsItem,
      'el-pagination': ElPagination,
      'el-table': ElTable,
      'el-table-column': ElTableColumn,
      'el-switch': ElSwitch,
      'el-select': ElSelect,
      'el-option': ElOption,
      'el-icon': defineComponent({ name: 'ElIcon', template: '<i class="el-icon" />' }),
    },
    // el-table 上的 v-loading 指令在 stub 下无需行为，注册个空指令消除告警
    directives: { loading: {} },
  },
}

function mountEmployees() {
  return mount(Employees, mountOpts)
}

// 等挂载后的 onMounted → load() 的微任务链走完
async function flushLoad(_w: ReturnType<typeof mountEmployees>) {
  await nextTick()
  await nextTick()
  await nextTick()
}

describe('Employees', () => {
  beforeEach(() => {
    isPhoneRef.value = false
    vi.mocked(listEmployees).mockClear()
    vi.mocked(createEmployee).mockClear()
    vi.mocked(updateEmployee).mockClear()
    vi.mocked(updateEmployeeEntries).mockClear()
    vi.mocked(disableEmployee).mockClear()
    vi.mocked(enableEmployee).mockClear()
    vi.mocked(resetPassword).mockClear()
    vi.mocked(exportEmployee).mockClear()
    vi.mocked(exportEmployees).mockClear()
    vi.mocked(getWxacode).mockClear()
    vi.mocked(getWxacode).mockResolvedValue('') // 默认拉不到小程序码（未配微信凭据的降级路径）
    contentMocks.getHomeLayout.mockReset()
    contentMocks.getHomeLayout.mockResolvedValue({})
    contentMocks.saveHomeLayout.mockClear()
    contentMocks.getStaffStyleOverrideCount.mockReset()
    contentMocks.getStaffStyleOverrideCount.mockResolvedValue(0)
    contentMocks.resetStaffStyleOverrides.mockReset()
    contentMocks.resetStaffStyleOverrides.mockResolvedValue(0)
    vi.mocked(ElMessageBox.confirm).mockClear()
    vi.mocked(ElMessageBox.confirm).mockImplementation(async () => 'confirm' as any)
  })

  it('预览：弹窗展示名片摘要 + 小程序码；二维码拉取失败时静默降级为文字提示', async () => {
    const w = mountEmployees()
    await flushLoad(w)

    // 第一行（张三，staffId=1）：getWxacode 返回空 → 弹窗显示降级文案，不抛错
    const previewBtns = () => w.findAll('button.el-button').filter((b) => b.text() === '预览')
    await previewBtns()[0].trigger('click')
    await vi.waitFor(() => expect(vi.mocked(getWxacode)).toHaveBeenCalledWith(1))
    expect(w.text()).toContain('访客视角的实际效果')
    expect(w.text()).toContain('小程序码暂不可用')

    // 关掉弹窗，换成有二维码的行（李四，staffId=2）
    await w.findAll('.el-dialog button.el-button').find((b) => b.text() === '知道了')!.trigger('click')
    vi.mocked(getWxacode).mockResolvedValue('http://qr/2.jpg')
    await previewBtns()[1].trigger('click')
    await vi.waitFor(() => expect(vi.mocked(getWxacode)).toHaveBeenCalledWith(2))
    expect(w.text()).toContain('编号 2')
    expect(w.text()).not.toContain('小程序码暂不可用')
  })

  it('挂载即加载列表：表格数据 / 分页总数 / 行内容正确', async () => {
    const w = mountEmployees()
    await flushLoad(w)

    const table = w.findComponent(ElTable)
    expect(vi.mocked(listEmployees)).toHaveBeenCalledTimes(1)
    expect(table.props('data')).toHaveLength(3)
    expect(w.findComponent(ElPagination).props('total')).toBe(3)
    // 行上下文已注入列槽：姓名 / 状态文案渲染出来
    expect(w.text()).toContain('张三')
    expect(w.text()).toContain('李四')
    expect(w.text()).toContain('已停用') // 李四 status=disabled
    expect(w.text()).toContain('正常') // 张三 / 王五
    // 「创建时间」列经 formatDateTime 渲染：解析与格式化都走本地时区，
    // 往返结果恒定，故此断言在任意时区（含 CI 的 UTC）下都成立。
    expect(w.text()).toContain('2026-01-01 10:00:00')
    expect(w.text()).not.toContain('T10:00') // 未把原始 RFC3339 串直接透出

    // 列定义：title 由「岗位」改名「职位」，并新增「座机」列（stub 不渲染 label，只能查 props）
    const labels = w.findAllComponents(ElTableColumn).map((c) => c.props('label'))
    expect(labels).toContain('职位')
    expect(labels).toContain('座机')
    expect(labels).not.toContain('岗位')
  })

  // 关键字筛选已下沉到服务端：界面只负责把关键字传进请求参数，
  // 「筛完剩几条」由后端回包的 list/total 决定（见 composables/useServerTable）。
  it('关键字输入后把关键字带进请求参数（服务端筛选）', async () => {
    const w = mountEmployees()
    await flushLoad(w)

    // 命中手机：mock 只回 1 条，界面按回包渲染
    vi.mocked(listEmployees).mockImplementation(async (): Promise<any> => ({
      list: [{ staffId: 3, name: '王五', title: '经理', phone: '13700000003', status: 'enabled', createdAt: '2026-01-03 10:00:00' }],
      total: 1,
      page: 1,
      size: 10,
    }))
    await w.find('input.el-input').setValue('137')
    await vi.waitFor(() => expect(vi.mocked(listEmployees)).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(w.findComponent(ElTable).props('data')).toHaveLength(1))

    const calls = vi.mocked(listEmployees).mock.calls as any[]
    expect(calls[calls.length - 1][0]).toMatchObject({ keyword: '137' })
    expect(w.findComponent(ElTable).props('data')[0].name).toBe('王五')
    // 总数来自服务端回包（不是前端数出来的长度）
    expect(w.findComponent(ElPagination).props('total')).toBe(1)
  })

  it('停用：确认后调 disableEmployee 并重新加载', async () => {
    const w = mountEmployees()
    await flushLoad(w)

    const disableBtn = w.findAll('button.el-button').find((b) => b.text() === '停用')
    expect(disableBtn).toBeTruthy()
    await disableBtn!.trigger('click')
    await vi.waitFor(() => expect(vi.mocked(ElMessageBox.confirm)).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(vi.mocked(disableEmployee)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(disableEmployee)).toHaveBeenCalledWith(1) // 张三（第一个 enabled 行）
    await vi.waitFor(() => expect(vi.mocked(listEmployees)).toHaveBeenCalledTimes(2)) // 停用后重载
  })

  it('停用被取消时不调用接口', async () => {
    vi.mocked(ElMessageBox.confirm).mockImplementation(async () => Promise.reject(new Error('cancel')))
    const w = mountEmployees()
    await flushLoad(w)

    const disableBtn = w.findAll('button.el-button').find((b) => b.text() === '停用')
    await disableBtn!.trigger('click')
    await vi.waitFor(() => expect(vi.mocked(ElMessageBox.confirm)).toHaveBeenCalledTimes(1))
    await nextTick()
    await nextTick()
    expect(vi.mocked(disableEmployee)).not.toHaveBeenCalled()
  })

  it('启用：对已停用行调 enableEmployee 并重新加载', async () => {
    const w = mountEmployees()
    await flushLoad(w)

    const enableBtn = w.findAll('button.el-button').find((b) => b.text() === '启用')
    expect(enableBtn).toBeTruthy()
    await enableBtn!.trigger('click')
    await vi.waitFor(() => expect(vi.mocked(enableEmployee)).toHaveBeenCalledWith(2)) // 李四
    await vi.waitFor(() => expect(vi.mocked(listEmployees)).toHaveBeenCalledTimes(2))
  })

  it('重置密码：确认后调 resetPassword 并弹窗展示新初始密码', async () => {
    const w = mountEmployees()
    await flushLoad(w)

    const resetBtn = w.findAll('button.el-button').find((b) => b.text() === '重置密码')
    await resetBtn!.trigger('click')
    await vi.waitFor(() => expect(vi.mocked(ElMessageBox.confirm)).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(vi.mocked(resetPassword)).toHaveBeenCalledWith(1))
    await vi.waitFor(() => expect(w.text()).toContain('reset123'))
    expect(w.text()).toContain('重置密码成功')
  })

  it('重置密码取消时不调用接口', async () => {
    vi.mocked(ElMessageBox.confirm).mockImplementation(async () =>
      Promise.reject(new Error('cancel'))
    )
    const w = mountEmployees()
    await flushLoad(w)

    const resetBtn = w.findAll('button.el-button').find((b) => b.text() === '重置密码')
    await resetBtn!.trigger('click')
    await vi.waitFor(() => expect(vi.mocked(ElMessageBox.confirm)).toHaveBeenCalledTimes(1))
    await nextTick()
    await nextTick()
    expect(vi.mocked(resetPassword)).not.toHaveBeenCalled()
  })

  it('编辑员工：默认只回填一个手机号，点「+ 备用手机号」展开后保存副号', async () => {
    const w = mountEmployees()
    await flushLoad(w)

    await w.findAll('button.el-button').find((b) => b.text() === '编辑')!.trigger('click')
    await nextTick()
    expect(w.text()).toContain('编辑员工') // 弹窗标题区分编辑 / 新增

    // 默认收起备用号：姓名 / 手机 / 职位 / 座机 / 邮箱 五个输入框（该员工无 phone2）
    let inputs = w.findAll('.el-dialog input.el-input')
    expect(inputs).toHaveLength(5)
    expect((inputs[0].element as HTMLInputElement).value).toBe('张三')
    expect((inputs[1].element as HTMLInputElement).value).toBe('13800000001')
    expect((inputs[2].element as HTMLInputElement).value).toBe('工程师')
    expect((inputs[3].element as HTMLInputElement).value).toBe('021-11111111')
    expect((inputs[4].element as HTMLInputElement).value).toBe('z@a.com')

    // 点右侧「+ 备用手机号」才展开第二个输入框（与小程序端同一套交互）
    await w.findAll('.el-dialog button.el-button').find((b) => b.text().includes('备用手机号'))!.trigger('click')
    await nextTick()
    inputs = w.findAll('.el-dialog input.el-input')
    expect(inputs).toHaveLength(6)
    // 展开后插在「手机」之后：姓名 / 手机 / 手机号2 / 职位 / 座机 / 邮箱
    expect((inputs[2].element as HTMLInputElement).value).toBe('')

    await inputs[4].setValue('021-99999999') // 座机
    await inputs[2].setValue('13900000009') // 手机号2
    await w.findAll('.el-dialog button.el-button').find((b) => b.text() === '保存')!.trigger('click')

    await vi.waitFor(() => expect(vi.mocked(updateEmployee)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateEmployee)).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        name: '张三',
        phone: '13800000001',
        phone2: '13900000009',
        landline: '021-99999999',
      })
    )
    await vi.waitFor(() => expect(vi.mocked(listEmployees)).toHaveBeenCalledTimes(2))
  })

  it('编辑员工：已有备用号时自动展开输入框', async () => {
    // 首屏列表就带一个有副号的员工（mockResolvedValueOnce 只作用于挂载后的第一次 load）
    vi.mocked(listEmployees).mockResolvedValueOnce({
      list: [
        {
          staffId: 9,
          name: '赵六',
          title: '总监',
          phone: '13600000009',
          phone2: '13500000008',
          landline: '',
          email: 'z@a.com',
          avatar: '',
          status: 'enabled',
          createdAt: '2026-01-04 10:00:00',
        },
      ],
      total: 1,
      page: 1,
      size: 10,
    } as any)
    const w = mountEmployees()
    await flushLoad(w)

    await w.findAll('button.el-button').find((b) => b.text() === '编辑')!.trigger('click')
    await nextTick()
    const inputs = w.findAll('.el-dialog input.el-input')
    // 有值就自动展开：姓名 / 手机 / 手机号2 / 职位 / 座机 / 邮箱
    expect(inputs).toHaveLength(6)
    expect((inputs[1].element as HTMLInputElement).value).toBe('13600000009')
    expect((inputs[2].element as HTMLInputElement).value).toBe('13500000008')
  })

  it('新增员工：校验通过后调 createEmployee、弹初始密码并重载', async () => {
    const w = mountEmployees()
    await flushLoad(w)

    // 打开新增弹窗 → 填表 → 保存
    await w.findAll('button.el-button').find((b) => b.text() === '新增员工')!.trigger('click')
    await nextTick()
    const inputs = w.findAll('.el-dialog input.el-input')
    await inputs[0].setValue('赵六')
    await inputs[1].setValue('13600000004')
    await w.findAll('.el-dialog button.el-button').find((b) => b.text() === '保存')!.trigger('click')

    await vi.waitFor(() => expect(vi.mocked(createEmployee)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createEmployee)).toHaveBeenCalledWith(
      expect.objectContaining({ name: '赵六', phone: '13600000004' })
    )
    await vi.waitFor(() => expect(w.text()).toContain('init123'))
    await vi.waitFor(() => expect(vi.mocked(listEmployees)).toHaveBeenCalledTimes(2))
  })

  it('微信绑定列显示状态与掩码，未绑定的不留空 span、也不铺开 openid 原文', async () => {
    const w = mountEmployees()
    await flushLoad(w)

    const cells = w.findAll('.wx-bind-cell')
    expect(cells).toHaveLength(3)
    expect(cells[0].attributes('data-bound')).toBe('true')
    expect(cells[0].text()).toContain('已绑定')
    expect(cells[0].find('.wx-bind-mask').text()).toBe('o****0001')
    expect(cells[1].attributes('data-bound')).toBe('false')
    expect(cells[1].text()).toContain('未绑定')
    expect(cells[1].find('.wx-bind-mask').exists()).toBe(false)
    // 掩码是唯一的展示值；后端只回它，完整 openid 根本到不了这一层
    expect(cells[0].attributes('data-masked')).toBe('o****0001')
    expect(cells[2].attributes('data-masked')).toBe('o****0003')
    expect(cells[0].find('.wx-bind-mask').attributes('title')).toBe('o****0001')
  })

  it('批量导出：点击「批量导出」调 exportEmployees（带当前关键字）', async () => {
    const w = mountEmployees()
    await flushLoad(w)

    const exportBtn = w
      .findAll('button.el-button')
      .find((b) => b.text() === '批量导出')
    expect(exportBtn).toBeTruthy()
    await exportBtn!.trigger('click')
    await vi.waitFor(() => expect(vi.mocked(exportEmployees)).toHaveBeenCalledTimes(1))
    // 缺省无关键字 / 状态 → 只带空串（与列表页同口径，导出「当前看到的筛选结果」）
    expect(vi.mocked(exportEmployees)).toHaveBeenCalledWith({ keyword: '' })
  })

  it('状态筛选：把 status 带进列表请求，批量导出同口径；切换只发一次请求', async () => {
    const w = mountEmployees()
    await flushLoad(w)
    vi.mocked(listEmployees).mockClear()

    await w.find('select.el-select').setValue('disabled')
    await vi.waitFor(() =>
      expect(vi.mocked(listEmployees)).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'disabled', page: 1 })
      )
    )
    expect(vi.mocked(listEmployees)).toHaveBeenCalledTimes(1)
    const exportBtn = w.findAll('button.el-button').find((b) => b.text() === '批量导出')!
    await exportBtn.trigger('click')
    await vi.waitFor(() =>
      expect(vi.mocked(exportEmployees)).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'disabled' })
      )
    )
  })

  it('手机宽度下卡片保留「导出」按钮，点击下载该员工个人信息', async () => {
    isPhoneRef.value = true
    const w = mountEmployees()
    await flushLoad(w)

    // 走了手机卡片布局（没有桌面表格），且每张卡片操作区都带「导出」
    expect(w.find('.el-table').exists()).toBe(false)
    const cards = w.findAll('.emp-card')
    expect(cards).toHaveLength(3)
    const exportBtn = cards[0].findAll('button.el-button').find((b) => b.text() === '导出')
    expect(exportBtn).toBeTruthy()

    await exportBtn!.trigger('click')
    await vi.waitFor(() => expect(vi.mocked(exportEmployee)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(exportEmployee)).toHaveBeenCalledWith(1)
  })
})

// 小程序菜单功能授权（2026-11-26）：列表「操作 → 功能授权」弹窗，四项按员工授权。
// 产品口径：海报/统计默认开（本职功能），团队/管理员登录默认关（额外能力）。
// 三条都必须钉住——漏任何一条都会变成「后台开了不生效」或「开了关不掉」：
//   1. 默认值两组相反，老数据缺字段按同样的默认处理；
//   2. 回填已有值，保存走**独立**接口（不能混进编辑资料）；
//   3. 关掉也要**显式传 false**（后端按地图更新，省略就等于保持原值）。
// 员工自助样式：原在「小程序设置 → 外观风格」页第 8 步，2026-12-28 移到员工管理页顶部。
// 它管的是「员工能自己改什么」的权限，不是小程序外观，所以和员工资料放一页。
describe('Employees · 员工自助样式', () => {
  const selfToggle = (w: any) => w.find('.self-toggle')
  const selfSwitches = (w: any) => w.findAll('.self-row .el-switch')
  const selfSaveBtn = (w: any) =>
    w.findAll('.self-actions .el-button').find((b: any) => b.text() === '保存')!
  async function openPanel(w: any) {
    await selfToggle(w).trigger('click')
    await flushLoad(w)
  }

  it('默认收起：只一行状态条（未开启），不渲染两个开关；点「配置」才展开', async () => {
    const w = mountEmployees()
    await flushLoad(w)

    expect(contentMocks.getHomeLayout).toHaveBeenCalledTimes(1)
    expect(w.find('.self-style-bar').text()).toContain('员工自助样式')
    expect(w.find('.self-bar-summary').text()).toBe('未开启 · 员工统一使用企业配置')
    expect(selfToggle(w).text()).toContain('配置')
    // 不常用：收起态不渲染面板，员工列表不被挤压
    expect(w.find('.self-panel').exists()).toBe(false)
    expect(selfSwitches(w)).toHaveLength(0)

    await openPanel(w)
    expect(selfToggle(w).text()).toContain('收起')
    expect(selfSwitches(w)).toHaveLength(2)
    expect(selfSwitches(w)[0].attributes('data-model-value')).toBe('false')
    expect(selfSwitches(w)[1].attributes('data-model-value')).toBe('false')
    expect(w.find('.self-style-bar').text()).toContain('允许员工自选整体风格')
    expect(w.find('.self-style-bar').text()).toContain('允许员工自选名片卡背景')

    // 收起再展开：未保存的勾选保留在内存里，不会被收起清掉
    await selfSwitches(w)[0].trigger('click')
    await flushLoad(w)
    expect(selfSwitches(w)[0].attributes('data-model-value')).toBe('true')
    await selfToggle(w).trigger('click')
    await flushLoad(w)
    expect(w.find('.self-panel').exists()).toBe(false)
    await openPanel(w)
    expect(selfSwitches(w)[0].attributes('data-model-value')).toBe('true')
  })

  it('后端已打开时收起态直接写出已开启项；关掉其中一个保存只提交这两个字段并自动收起', async () => {
    contentMocks.getHomeLayout.mockResolvedValueOnce({
      staffStyleEnabled: true, staffCardBgEnabled: true,
    })
    const w = mountEmployees()
    await flushLoad(w)
    expect(w.find('.self-bar-summary').text()).toBe('已开启 2/2 · 可自选整体风格、可自选名片卡背景')
    expect(w.find('.self-bar-summary').classes()).toContain('on')

    await openPanel(w)
    expect(selfSwitches(w)[0].attributes('data-model-value')).toBe('true')
    expect(selfSwitches(w)[1].attributes('data-model-value')).toBe('true')
    expect(w.find('.self-dirty').exists()).toBe(false)

    await selfSwitches(w)[0].trigger('click')
    await flushLoad(w)
    expect(w.find('.self-dirty').exists()).toBe(true)

    await selfSaveBtn(w).trigger('click')
    await vi.waitFor(() => expect(contentMocks.saveHomeLayout).toHaveBeenCalledTimes(1))
    // 只提交两个开关：后端 PUT 指针语义，风格 / 背景 / 内容页配置保持原值
    expect(contentMocks.saveHomeLayout).toHaveBeenCalledWith({
      staffStyleEnabled: false,
      staffCardBgEnabled: true,
    })
    await flushLoad(w)
    // 保存成功自动收起，状态条同步为 1/2，不留展开区
    expect(w.find('.self-panel').exists()).toBe(false)
    expect(selfToggle(w).text()).toContain('配置')
    expect(w.find('.self-bar-summary').text()).toBe('已开启 1/2 · 可自选名片卡背景')
    expect(w.find('.self-dirty').exists()).toBe(false)
  })

  it('拉取失败：展开后保存按钮禁用，直接调用也不发请求（不会把开关写回默认关闭）', async () => {
    contentMocks.getHomeLayout.mockRejectedValueOnce(new Error('500'))
    const w = mountEmployees()
    await flushLoad(w)
    await openPanel(w)

    expect(selfSaveBtn(w).attributes('disabled')).toBeDefined()
    await (w.vm as any).saveSelfStyle()
    await flushLoad(w)
    expect(contentMocks.saveHomeLayout).not.toHaveBeenCalled()
  })

  it('源码守门：状态条位于员工列表上方、默认收起（面板 v-if），文案写明入口在「小程序设置 → 外观风格」', () => {
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), './Employees.vue'), 'utf-8')
    expect(src.indexOf('class="self-style-bar"')).toBeGreaterThan(-1)
    expect(src.indexOf('class="self-style-bar"')).toBeLessThan(src.indexOf('<h3>员工管理</h3>'))
    expect(src).toContain('「小程序设置 → 外观风格」')
    // 默认收起：初值 false + 面板 v-if，不常用功能不默认占版面
    expect(src).toContain('const selfExpanded = ref(false)')
    expect(src).toContain('v-if="selfExpanded"')
  })

  it('已自定义人数：面板显示人数与「全部恢复企业默认」，确认后清空并归零', async () => {
    contentMocks.getHomeLayout.mockResolvedValueOnce({ staffStyleEnabled: true, staffCardBgEnabled: true })
    contentMocks.getStaffStyleOverrideCount.mockResolvedValueOnce(3)
    contentMocks.resetStaffStyleOverrides.mockResolvedValueOnce(3)
    const w = mountEmployees()
    await flushLoad(w)

    // 收起态状态条也写出人数（开了开关，还要知道有多少人在用）
    expect(w.find('.self-bar-summary').text()).toBe(
      '已开启 2/2 · 可自选整体风格、可自选名片卡背景 · 3 人已自定义'
    )
    await openPanel(w)
    expect(w.find('.self-custom-count').text()).toBe('3 人')
    expect(w.find('.self-custom-count').classes()).toContain('on')

    const resetBtn = () => w.find('.self-custom .el-button')
    expect(resetBtn().attributes('disabled')).toBeUndefined()
    await resetBtn().trigger('click')
    await vi.waitFor(() => expect(contentMocks.resetStaffStyleOverrides).toHaveBeenCalledTimes(1))
    await flushLoad(w)
    expect(w.find('.self-custom-count').text()).toBe('0 人')
    expect(w.find('.self-custom-count').classes()).not.toContain('on')
    // 归零后按钮禁用，避免无意义的二次请求
    expect(resetBtn().attributes('disabled')).toBeDefined()
  })

  it('已自定义人数：取消确认不调用重置接口；人数为 0 时按钮禁用', async () => {
    const w = mountEmployees()
    await flushLoad(w)
    await openPanel(w)
    expect(w.find('.self-custom-count').text()).toBe('0 人')
    expect(w.find('.self-custom .el-button').attributes('disabled')).toBeDefined()

    contentMocks.getStaffStyleOverrideCount.mockResolvedValueOnce(2)
    contentMocks.resetStaffStyleOverrides.mockResolvedValueOnce(2)
    const w2 = mountEmployees()
    await flushLoad(w2)
    await openPanel(w2)
    ;(ElMessageBox.confirm as any).mockRejectedValueOnce(new Error('cancel'))
    await w2.find('.self-custom .el-button').trigger('click')
    await flushLoad(w2)
    expect(contentMocks.resetStaffStyleOverrides).not.toHaveBeenCalled()
    expect(w2.find('.self-custom-count').text()).toBe('2 人')
  })
})

describe('Employees · 功能授权弹窗', () => {
  const rowWith = (extra: any = {}) => ({
    staffId: 9,
    name: '赵六',
    title: '总监',
    phone: '13600000009',
    phone2: '',
    landline: '',
    email: 'z@a.com',
    avatar: '',
    status: 'enabled',
    createdAt: '2026-01-04 10:00:00',
    ...extra,
  })

  async function openWith(row: any, buttonText: string) {
    vi.mocked(listEmployees).mockResolvedValueOnce({ list: [row], total: 1, page: 1, size: 10 } as any)
    const w = mountEmployees()
    await flushLoad(w)
    await w.findAll('button.el-button').find((b) => b.text() === buttonText)!.trigger('click')
    await nextTick()
    return w
  }

  // 弹窗里五项开关按模板顺序排列：海报 / 团队 / 线索 / 统计 / 管理员。
  // stub 的 el-form-item 不渲染 label，所以按序取即可（源码级守门另有断言锁住顺序与文案）。
  const SWITCH_ORDER = ['生成海报', '团队成员', '访客线索', '数据统计', '管理员登录']
  function switchOf(w: any, label: string) {
    return w.findAll('.el-dialog .el-switch')[SWITCH_ORDER.indexOf(label)]
  }

  function switchValues(w: any) {
    return w.findAll('.el-dialog .el-switch').map((s: any) => s.attributes('data-model-value'))
  }

  it('操作列有「功能授权」按钮，点击后弹窗五项开关按产品默认回填', async () => {
    const w = await openWith(rowWith(), '功能授权')

    expect(w.find('.el-dialog').exists()).toBe(true)
    expect(w.find('.el-dialog h3').text()).toContain('功能授权')
    // 海报/统计开，团队/管理员/访客线索关——两组默认值相反
    expect(switchValues(w)).toEqual(['true', 'false', 'false', 'true', 'false'])
  })

  it('编辑弹窗不再有功能开关：资料保存不会误改授权', async () => {
    const w = await openWith(rowWith({ showTeamEntry: true }), '编辑')
    expect(w.findAll('.el-dialog .el-switch')).toHaveLength(0)
  })

  it('保存五项授权走独立接口；关掉的项显式传 false，而不是省略', async () => {
    const w = await openWith(rowWith(), '功能授权')

    // 关「生成海报」（默认开 → 关），开「团队成员」+「管理员登录」（默认关 → 开）
    await switchOf(w, '生成海报').trigger('click')
    await switchOf(w, '团队成员').trigger('click')
    await switchOf(w, '管理员登录').trigger('click')
    await nextTick()
    expect(switchValues(w)).toEqual(['false', 'true', 'false', 'true', 'true'])

    await w.findAll('.el-dialog button.el-button').find((b) => b.text() === '保存授权')!.trigger('click')
    await vi.waitFor(() => expect(vi.mocked(updateEmployeeEntries)).toHaveBeenCalledTimes(1))
    const [id, payload] = vi.mocked(updateEmployeeEntries).mock.calls[0] as unknown as [number, any]
    expect(id).toBe(9)
    expect(payload).toEqual({
      showPosterEntry: false,
      showTeamEntry: true,
      showStatEntry: true,
      showAdminEntry: true,
      showLeadEntry: false,
    })
    // 不能误调编辑资料接口
    expect(vi.mocked(updateEmployee)).not.toHaveBeenCalled()
  })

  it('老数据缺字段：海报/统计仍按默认开，团队/管理员/线索按默认关', async () => {
    const w = await openWith(rowWith(), '功能授权')
    expect(switchValues(w)).toEqual(['true', 'false', 'false', 'true', 'false'])
  })

  it('功能授权弹窗里只读提示企业级名片样式自助，并可「去配置」展开员工自助样式面板', async () => {
    contentMocks.getHomeLayout.mockResolvedValueOnce({ staffStyleEnabled: true, staffCardBgEnabled: false })
    const w = await openWith(rowWith(), '功能授权')
    const note = w.find('.entries-self-note')
    expect(note.exists()).toBe(true)
    expect(note.text()).toContain('已开启')
    expect(note.text()).toContain('整体风格')
    // 只是企业级只读提示，不把公司级开关塞进按员工的五项授权里
    expect(w.findAll('.el-dialog .el-switch')).toHaveLength(5)

    await w.find('.entries-self-link').trigger('click')
    await flushLoad(w)
    expect(w.find('.el-dialog').exists()).toBe(false)
    expect(w.find('.self-panel').exists()).toBe(true)
  })

  it('回填已有授权值：五项都按后端返回的状态显示', async () => {
    const w = await openWith(rowWith({
      showPosterEntry: false, showTeamEntry: true, showLeadEntry: true, showStatEntry: false, showAdminEntry: true,
    }), '功能授权')
    expect(switchValues(w)).toEqual(['false', 'true', 'true', 'false', 'true'])
  })

  it('关闭弹窗再开另一个员工：不残留上一个员工的授权状态', async () => {
    const w = await openWith(rowWith({ showTeamEntry: true, showAdminEntry: true }), '功能授权')
    // 线索默认关：rowWith 未带该字段，不能沿用上一个员工的状态
    expect(switchValues(w)).toEqual(['true', 'true', 'false', 'true', 'true'])
    const vm = w.vm as any

    vm.entriesVisible = false
    await nextTick()
    // 用另一个员工打开（openEntries 每次都从行数据重填，不沿用上次的表单值）
    vm.openEntries(rowWith({ staffId: 10, name: '新人' }))
    await nextTick()
    expect(switchValues(w)).toEqual(['true', 'false', 'false', 'true', 'false'])
  })
})


// 源码级守门：五项开关的文案与顺序是产品口径的一部分（默认两组相反）。
// 行为用例能测出默认值错了，但测不出「文案被改成别的」——那会让管理员勾错项。
describe('Employees · 功能授权弹窗源码守门', () => {
  const src = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), './Employees.vue'),
    'utf-8',
  )

  it('操作列（桌面与手机卡片）都要有「功能授权」按钮', () => {
    const hits = (src.match(/@click="openEntries\(row\)">功能授权</g) || []).length
    // 桌面表格 1 处 + 手机卡片 1 处
    expect(hits).toBe(2)
  })

  it('五项开关的标签与默认口径按固定顺序写在弹窗里', () => {
    const dialog = src.slice(src.indexOf('功能授权：五项小程序菜单入口'), src.indexOf('<!-- 名片预览'))
    const labels = ['生成海报', '团队成员', '访客线索', '数据统计', '管理员登录']
    let pos = 0
    for (const label of labels) {
      const at = dialog.indexOf(`label="${label}"`, pos)
      expect(at, `弹窗缺少或顺序错乱：${label}`).toBeGreaterThan(-1)
      pos = at
    }
  })

  it('entriesForm 初值：海报/统计 true，团队/管理员/线索 false（与后端列默认一致）', () => {
    const block = src.slice(src.indexOf('const entriesForm = reactive'), src.indexOf('function openEntries'))
    expect(block).toMatch(/showPosterEntry:\s*true/)
    expect(block).toMatch(/showTeamEntry:\s*false/)
    expect(block).toMatch(/showStatEntry:\s*true/)
    expect(block).toMatch(/showAdminEntry:\s*false/)
    expect(block).toMatch(/showLeadEntry:\s*false/)
  })

  it('编辑资料表单不再含任何菜单开关（授权独立于资料）', () => {
    const form = src.slice(src.indexOf('新增 / 编辑员工（同一表单'), src.indexOf('<!-- 功能授权'))
    expect(form).not.toContain('showTeamEntry')
    expect(form).not.toContain('el-switch')
  })
})

describe('Employees · 操作列宽度与授权弹窗提示文案', () => {
  const src = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), './Employees.vue'),
    'utf-8',
  )

  it('操作列收窄到 280px（从 320px 收 40px，避免压住创建时间列）', () => {
    expect(src).toMatch(/<el-table-column label="操作" width="280" fixed="right"/)
    expect(src).not.toMatch(/<el-table-column label="操作" width="320"/)
  })

  it('授权弹窗五项开关都带功能提示（生成海报 / 数据统计也要有）', () => {
    const dialog = src.slice(src.indexOf('<!-- 功能授权'), src.indexOf('<!-- 名片预览'))
    for (const label of ['生成海报', '团队成员', '访客线索', '数据统计', '管理员登录']) {
      const at = dialog.indexOf(`label="${label}"`)
      expect(at, `缺少开关：${label}`).toBeGreaterThan(-1)
      const next = dialog.indexOf('</el-form-item>', at)
      expect(dialog.slice(at, next), `${label} 缺少功能提示`).toContain('class="field-tip"')
    }
  })
})

describe('Employees · 一次性账号信息自动复制', () => {
  beforeEach(() => {
    isPhoneRef.value = false
    vi.mocked(listEmployees).mockClear()
    vi.mocked(createEmployee).mockClear()
    vi.mocked(resetPassword).mockClear()
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(async (_text: string) => {}) },
      configurable: true,
    })
  })

  it('新增员工成功即自动复制完整交接文本，弹窗保留手动复制入口', async () => {
    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const w = mountEmployees()
    await flushLoad(w)
    await w.findAll('button.el-button').find((b) => b.text() === '新增员工')!.trigger('click')
    await nextTick()
    const inputs = w.findAll('.el-dialog input.el-input')
    await inputs[0].setValue('赵六')
    await inputs[1].setValue('13600000004')
    await w.findAll('.el-dialog button.el-button').find((b) => b.text() === '保存')!.trigger('click')

    await vi.waitFor(() => expect(vi.mocked(createEmployee)).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const copied = writeText.mock.calls[0][0] as string
    expect(copied).toContain('员工编号：99')
    expect(copied).toContain('姓名：赵六')
    expect(copied).toContain('登录账号：13600000004')
    expect(copied).toContain('初始密码：init123')
    expect(copied).toContain('首次登录后请修改密码')
    expect(w.text()).toContain('姓名：赵六')
    const dialog = w.findAll('.el-dialog').find((d) => d.text().includes('init123'))
    expect(dialog!.findAll('button.el-button').some((b) => b.text().includes('复制'))).toBe(true)
  })

  it('重置密码也走同一交接口径，自动复制姓名与登录账号', async () => {
    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const w = mountEmployees()
    await flushLoad(w)
    await w.findAll('button.el-button').find((b) => b.text() === '重置密码')!.trigger('click')
    await vi.waitFor(() => expect(vi.mocked(resetPassword)).toHaveBeenCalledWith(1))
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const copied = writeText.mock.calls[0][0] as string
    expect(copied).toContain('员工编号：1')
    expect(copied).toContain('姓名：张三')
    expect(copied).toContain('登录账号：13800000001')
    expect(copied).toContain('初始密码：reset123')
  })

  it('剪贴板不可用时弹窗照常展示完整账号信息，不让管理员丢密码', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    const w = mountEmployees()
    await flushLoad(w)
    await w.findAll('button.el-button').find((b) => b.text() === '新增员工')!.trigger('click')
    await nextTick()
    const inputs = w.findAll('.el-dialog input.el-input')
    await inputs[0].setValue('赵六')
    await inputs[1].setValue('13600000004')
    await w.findAll('.el-dialog button.el-button').find((b) => b.text() === '保存')!.trigger('click')
    await vi.waitFor(() => expect(w.text()).toContain('init123'))
    expect(w.text()).toContain('首次登录后请修改密码')
  })
})

describe('Employees · 联系方式一键操作', () => {
  beforeEach(() => {
    isPhoneRef.value = false
    vi.clearAllMocks()
  })

  it('表格手机号与备用号都可一键复制，主号复制走统一口径', async () => {
    const w = mountEmployees()
    await flushLoad(w)
    const cells = w.findAllComponents({ name: 'ContactCell' })
    expect(cells.length).toBeGreaterThan(0)
    const copy = w.find('button[aria-label="复制手机号"]')
    expect(copy.exists()).toBe(true)
    await copy.trigger('click')
    expect(copyContact).toHaveBeenCalledWith('13800000001', '手机号')
  })

  it('手机卡片视图露出 tel: 拨号链接，点击复制不冒泡', async () => {
    isPhoneRef.value = true
    const w = mountEmployees()
    await flushLoad(w)
    const dial = w.find('a.contact-dial')
    expect(dial.exists()).toBe(true)
    expect(dial.attributes('href')).toBe('tel:13800000001')
    await w.find('button[aria-label="复制手机号"]').trigger('click')
    expect(copyContact).toHaveBeenCalledWith('13800000001', '手机号')
  })
})
