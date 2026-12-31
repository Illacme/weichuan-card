import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick, defineComponent, h, provide, inject, computed, watch } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import Companies from './Companies.vue'

// 企业管理页 · 租户小程序凭据。
//
// 这个功能的失败模式很具体：企业员工扫码进的是**平台**小程序（因为该企业没配
// AppID/AppSecret，静默回落了），客诉到来时后台完全看不出哪家没配。所以这里钉住
// 三件事：列表能看出谁没配、点开能回填、密钥留空=保持且只有显式点「清空」才确认。
const mocks = vi.hoisted(() => ({
  listCompanies: vi.fn(),
  createCompany: vi.fn(async () => ({ code: 0 })),
  updateCompany: vi.fn(async () => ({ code: 0 })),
  setCompanyStatus: vi.fn(async () => ({ code: 0 })),
  setCompanyMPMode: vi.fn(async () => ({ code: 0 })),
  // 显式标注 data 为 any[]：不标会被推成 never[]，之后任何一条用例想 mock 出
  // 真实管理员列表都会撞 TS2322（"真实数据不能赋给 never"）。
  listCompanyAdmins: vi.fn(async (): Promise<{ code: number; data: any[] }> => ({ code: 0, data: [] })),
  createCompanyAdmin: vi.fn(async () => ({ code: 0 })),
  resetCompanyAdminPassword: vi.fn(async () => 'abc12345'),
  getCompanyWXApp: vi.fn(),
  saveCompanyWXApp: vi.fn(async () => ({ code: 0 })),
  // B4 授权 / B3 存储配额：组件 setup 里就 import 了这四个，
  // 漏 mock 会让 openLicense 里调用 undefined 直接抛 TypeError
  getCompanyLicense: vi.fn(),
  saveCompanyLicense: vi.fn(async () => ({ code: 0 })),
  getStorageUsage: vi.fn(),
  saveStorageQuota: vi.fn(async () => ({ code: 0 })),
}))

vi.mock('@/api/tenants', () => mocks)
vi.mock('@/api/storageProfiles', () => ({
  listStorageProfiles: vi.fn(async () => []),
  listDeliveryProfiles: vi.fn(async () => []),
  listStorageBindings: vi.fn(async () => ({ global: {}, companies: [] })),
  saveCompanyBinding: vi.fn(async () => ({})),
  resetCompanyBinding: vi.fn(async () => ({})),
}))
// 开通弹窗的「行业包」选择器要读包清单。不 mock 就会拉起真实 request.ts
// （axios + router + element-plus 整条依赖链），本机内存跑 vitest 会直接被杀。
// 清单内容刻意含一个退役包：那条不能选，是「退役包不许再开通」在界面上的唯一体现。
vi.mock('@/api/industryPacks', () => ({
  listIndustryPacks: vi.fn(async () => ({
    code: 0,
    data: [
      {
        code: 'engineering-electrical', name: '工程机电', version: '1.0.0', status: 'stable',
        description: '', styleId: 'default', brandColorId: 'brand-indigo',
        // 后端 mptemplate 清单下发的中文展示名与色块主色；预览必须显示这些而非裸 id。
        styleName: '紧凑信息', brandColorName: '靛蓝', primaryColor: '#38429c', bgGradientStrength: 100,
        features: [],
        categories: [
          { name: '居住住宅', sort: 1 }, { name: '政务办公', sort: 2 }, { name: '医院、学校', sort: 3 },
        ],
        content: {
          introTitle: '企业简介', achievementTitle: '工程业绩',
          serviceTitle: '业务范围', leadEntryTitle: '获取工程报价',
        },
        workflow: { showLeadEntry: true, leadPromiseDays: 3 },
        assets: { iconKeywords: ['工程', '配电'] },
        dashboard: { dimensions: ['region'], cards: ['shareRate'] },
      },
      {
        code: 'manufacturing-dealer', name: '制造业经销商', version: '1.0.0', status: 'stable',
        description: '', styleId: 'default', brandColorId: '',         features: [],
        categories: [
          { name: '经销商', sort: 1 }, { name: '工程项目', sort: 2 },
          { name: '售后网点', sort: 3 }, { name: '设备维保', sort: 4 },
        ],
        content: {
          introTitle: '企业简介', achievementTitle: '交付案例',
          serviceTitle: '产品与代理', leadEntryTitle: '获取经销报价',
        },
        workflow: { showLeadEntry: true, leadPromiseDays: 2 },
        assets: { iconKeywords: ['工厂', '设备', '交付', '售后'] },
        dashboard: { dimensions: ['region', 'dealerLevel'], cards: ['shareRate', 'leadCount'] },
      },
      {
        code: 'old-pack', name: '已退役包', version: '0.9.0', status: 'deprecated',
        description: '', styleId: 'default', brandColorId: '',         features: [],
        categories: [],
        content: { introTitle: null, achievementTitle: null, serviceTitle: null, leadEntryTitle: null },
        workflow: { showLeadEntry: null, leadPromiseDays: null },
        assets: { iconKeywords: [] },
        dashboard: { dimensions: [], cards: [] },
      },
    ],
  })),
  getIndustryPack: vi.fn(),
  getCompanyIndustryPack: vi.fn(),
  previewCompanyIndustryPack: vi.fn(),
  upgradeCompanyIndustryPack: vi.fn(),
  bindCompanyIndustryPack: vi.fn(),
  switchCompanyIndustryPack: vi.fn(),
  previewCompanyPackSwitch: vi.fn(),
}))
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  ElMessageBox: { confirm: vi.fn(async () => 'confirm') },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {}, Plus: {}, Search: {} }))
// 固定桌面端：手机端会裁掉编号/员工数等列，断言按桌面列来
const isPhoneRef = vi.hoisted(() => ({ value: false }))
vi.mock('@/composables/useBreakpoint', async () => {
  const { ref } = await import('vue')
  return { useBreakpoint: () => ({ isPhone: ref(isPhoneRef.value) }) }
})

import { ElMessage, ElMessageBox } from 'element-plus'
import * as bindingApi from '@/api/storageProfiles'
import {
  bindCompanyIndustryPack,
  previewCompanyIndustryPack,
  previewCompanyPackSwitch,
  switchCompanyIndustryPack,
  upgradeCompanyIndustryPack,
} from '@/api/industryPacks'

// 四家租户：已配置 / 完全没配 / 只填了 AppID 而 Secret 被清空（后端算未配置）/ 授权已过期
// 授权状态用四种：正式、试用中、未配置、已过期——列表标签要能一眼分清这四种
const companies = [
  {
    id: 1, name: '甲方公司', shortName: '甲方', status: 'enabled', createdAt: '2026-10-01T10:00:00',
    employeeCount: 12, adminCount: 2, mpMode: 'independent', wxConfigured: true, loginCode: 'jiufang',
    storageBytes: 1572864, licenseExists: true, licenseEdition: 'platform', licenseSeats: 0,
    licenseExpiresAt: '', licenseExpired: false,
  },
  {
    id: 2, name: '乙方公司', shortName: '', status: 'enabled', createdAt: '2026-10-02T10:00:00',
    employeeCount: 3, adminCount: 1, mpMode: 'independent', wxConfigured: false,
    storageBytes: 0, licenseExists: true, licenseEdition: 'trial', licenseSeats: 5,
    licenseExpiresAt: '2026-11-09', licenseExpired: false,
  },
  {
    id: 3, name: '丙方公司', shortName: '丙方', status: 'disabled', createdAt: '2026-10-03T10:00:00',
    employeeCount: 0, adminCount: 0, mpMode: 'independent', wxConfigured: false,
    storageBytes: 0, licenseExists: false, licenseEdition: '', licenseSeats: 0,
    licenseExpiresAt: '', licenseExpired: false,
  },
  {
    id: 4, name: '丁方公司', shortName: '', status: 'enabled', createdAt: '2026-10-04T10:00:00',
    employeeCount: 8, adminCount: 1, mpMode: 'independent', wxConfigured: false,
    storageBytes: 0, licenseExists: true, licenseEdition: 'trial', licenseSeats: 5,
    licenseExpiresAt: '2026-10-01', licenseExpired: true,
  },
]

const ElCard = defineComponent({ name: 'ElCard', template: `<div class="el-card"><slot /></div>` })
const ElDropdown = defineComponent({
  name: 'ElDropdown',
  emits: ['command'],
  setup(_props, { slots, emit }) {
    provide('dropdown-emit', emit)
    return () => h('span', { class: 'el-dropdown' }, [slots.default?.(), slots.dropdown?.()])
  },
})
const ElDropdownMenu = defineComponent({ name: 'ElDropdownMenu', template: `<div class="el-dropdown-menu"><slot /></div>` })
const ElDropdownItem = defineComponent({
  name: 'ElDropdownItem',
  props: ['command', 'disabled'],
  setup(props, { slots }) {
    const emit = inject<any>('dropdown-emit', () => {})
    return () =>
      h(
        'button',
        {
          class: 'el-dropdown-menu__item',
          'data-command': props.command,
          disabled: props.disabled,
          onClick: () => emit('command', props.command),
        },
        slots.default?.(),
      )
  },
})
const ElAlert = defineComponent({
  name: 'ElAlert',
  props: ['type', 'title', 'description', 'closable', 'showIcon'],
  template: `<div class="el-alert" :data-type="type" :data-title="title">{{ description }}</div>`,
})
const ElInput = defineComponent({
  name: 'ElInput',
  props: ['modelValue', 'type', 'placeholder', 'clearable', 'showPassword', 'rows', 'resize'],
  emits: ['update:modelValue'],
  template: `<input class="el-input" :class="[$attrs.class]" :type="type === 'textarea' ? 'text' : (type || 'text')"
    :data-input-type="type || 'text'" :rows="rows" :placeholder="placeholder"
    :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
})
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['type', 'loading', 'link', 'icon', 'disabled'],
  template: `<button class="el-button" :disabled="disabled" v-bind="$attrs"><slot /></button>`,
})
const ElTag = defineComponent({
  name: 'ElTag',
  props: ['type', 'effect', 'size'],
  template: `<span class="el-tag" :data-type="type"><slot /></span>`,
})
// tooltip 的文案是「为什么这家是未配置」的唯一解释位，必须能在 DOM 里断言到
const ElTooltip = defineComponent({
  name: 'ElTooltip',
  props: ['content', 'placement'],
  template: `<span class="el-tooltip" :data-content="content"><slot /></span>`,
})
const ElDivider = defineComponent({ name: 'ElDivider', template: `<div class="el-divider"><slot /></div>` })
const ElPagination = defineComponent({
  name: 'ElPagination',
  props: ['currentPage', 'pageSize', 'total', 'pageSizes', 'layout', 'background'],
  template: `<div class="el-pagination" :data-total="total" />`,
})
const ElForm = defineComponent({
  name: 'ElForm',
  props: ['model', 'rules', 'labelPosition', 'labelWidth'],
  setup(props, { expose, slots }) {
    // 真跑一遍 rules（required + validator），不恒 resolve：
    // 「AppID 不以 wx 开头不许保存」必须真的在测试里被触发一次，
    // 否则桩的 validate 恒真，这条校验等于没测。
    async function validate(): Promise<boolean> {
      const model = (props.model || {}) as Record<string, any>
      const rules = (props.rules || {}) as Record<string, any[]>
      for (const key of Object.keys(rules)) {
        for (const rule of rules[key]) {
          if (rule.required && !String(model[key] ?? '').trim()) return false
          if (typeof rule.validator === 'function') {
            const ok = await new Promise<boolean>((res) =>
              rule.validator(null, model[key], (err: any) => res(!err))
            )
            if (!ok) return false
          }
        }
      }
      return true
    }
    expose({ validate, clearValidate: () => {} })
    // 必须渲染默认插槽，否则输入框不进 DOM，断言就是对着空气验证
    // label-position 暴露到 DOM：凭据弹窗「长标签竖排」的修法就是顶部对齐，
    // 这是能断言到的事实，不能只靠肉眼看截图
    return () => h('form', { class: 'el-form', 'data-label-position': props.labelPosition || 'right' }, slots.default ? slots.default() : [])
  },
})
const ElFormItem = defineComponent({
  name: 'ElFormItem',
  props: ['label', 'prop'],
  template: `<div class="el-form-item" :data-prop="prop"><label>{{ label }}</label><slot /></div>`,
})
// 平台代发开关。桩把开关态暴露成 data-checked，点一下即反转并发 update:modelValue，
// 这样「关掉开关再保存」这条链路能在测试里真的走一遍
const ElSwitch = defineComponent({
  name: 'ElSwitch',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<div class="el-switch" :data-checked="String(!!modelValue)" @click="$emit('update:modelValue', !modelValue)" />`,
})
// ===== 授权/配额弹窗用到的控件 =====
// el-select 桩渲染成原生 <select>：这样"换版本标识"在测试里是真的选出来的，
// 而不是靠直接改组件内部状态（改内部状态等于测试自己给自己作弊）。
const ElSelect = defineComponent({
  name: 'ElSelect',
  props: ['modelValue'],
  emits: ['update:modelValue', 'change'],
  // 真 emit change：换包目标包靠 @change 拉只读预览。桩不 emit 这条，
  // 「选包 → 拉预览 → 逐项选冲突」整条链路在测试里根本不会走一遍。
  template: `<select class="el-select" :value="modelValue" @change="$emit('update:modelValue', $event.target.value); $emit('change', $event.target.value)"><slot /></select>`,
})
const ElOption = defineComponent({
  name: 'ElOption',
  props: ['label', 'value'],
  template: `<option :value="value">{{ label }}</option>`,
})
// 开通企业的「复制分类模板」勾选框。同样把勾选态暴露成 data-checked、点一下即反转，
// 这样「取消勾选后开通」这条链路能真的走一遍，而不是直接改组件内部状态。
const ElCheckbox = defineComponent({
  name: 'ElCheckbox',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `<label class="el-checkbox" :data-checked="String(!!modelValue)" @click="$emit('update:modelValue', !modelValue)"><slot /></label>`,
})
const ElInputNumber = defineComponent({
  name: 'ElInputNumber',
  props: ['modelValue', 'min', 'max', 'step'],
  emits: ['update:modelValue'],
  template: `<input class="el-input-number" type="number" :value="modelValue" @input="$emit('update:modelValue', Number($event.target.value))" />`,
})
// 升级冲突项逐项选择用的单选组：桩把当前选中值传给子项、点子项即回传新值，
// 这样「默认保留 → 点采用新版本 → 确认升级」在测试里真的走一遍 v-model 链路。
const ElRadioGroup = defineComponent({
  name: 'ElRadioGroup',
  props: ['modelValue', 'size'],
  emits: ['update:modelValue'],
  setup(props, { slots, emit }) {
    provide(
      'elRadioGroup',
      computed(() => ({
        value: props.modelValue,
        select: (v: any) => emit('update:modelValue', v),
      }))
    )
    return () => h('div', { class: 'el-radio-group' }, slots.default ? slots.default() : [])
  },
})
const ElRadio = defineComponent({
  name: 'ElRadio',
  props: ['value', 'label'],
  setup(props, { slots }) {
    const grp = inject('elRadioGroup', null) as any
    return () => {
      const val = props.value ?? props.label
      const g = grp ? grp.value : null
      return h(
        'label',
        {
          class: 'el-radio',
          'data-value': val,
          'data-checked': String(!!g && g.value === val),
          onClick: () => g?.select(val),
        },
        slots.default ? slots.default() : [val]
      )
    }
  },
})
// value-format="YYYY-MM-DD" 在桩里恒为字符串，正是被测代码假设的形状
const ElDatePicker = defineComponent({
  name: 'ElDatePicker',
  props: ['modelValue', 'type', 'valueFormat', 'placeholder'],
  emits: ['update:modelValue'],
  template: `<input class="el-date-picker" :placeholder="placeholder" :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
})
const ElDialog = defineComponent({
  name: 'ElDialog',
  // align-center 暴露成 data 属性：凭据弹窗「不垂直居中」的修法就是它，
  // 这是能断言到的事实（否则截图里贴顶的问题没有任何量尺守住）
  props: ['modelValue', 'title', 'width', 'alignCenter'],
  emits: ['closed'],
  setup(props, { emit }) {
    // 真实 el-dialog 在关闭动画结束后抛 closed（页面靠它对齐表单状态）。
    // 桩原先只声明了 emit 却从不触发，于是「关掉弹窗再打开，勾选态是否复位」
    // 这类用例在桩上永远测不到——补上这个 watch，桩才和真组件行为一致。
    watch(
      () => props.modelValue,
      (v) => {
        if (!v) emit('closed')
      }
    )
  },
  // 真渲染两个插槽：弹窗里的输入框和底部按钮都要能点到
  // 桩根节点是单元素，Vue 默认把外部传入的 class（如 resp-dialog 限高钩子）
  // 自动合并到根 div 上，无需 v-bind="$attrs"，DOM 层就能查到这个 class。
  template: `<div v-if="modelValue" class="el-dialog" :data-align-center="String(!!alignCenter)"><h3>{{ title }}</h3><slot /><slot name="footer" /></div>`,
})
const TableRow = defineComponent({
  name: 'TableRow',
  props: ['row'],
  setup(props, { slots }) {
    provide('tableRow', computed(() => props.row))
    return () => h('div', { class: 'el-table-row', 'data-row-id': props.row?.id }, slots.default ? slots.default() : [])
  },
})
const ElTable = defineComponent({
  name: 'ElTable',
  props: ['data', 'border', 'stripe'],
  setup(props, { slots, expose }) {
    expose({})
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
    const rowRef = inject('tableRow', null) as any
    return () => {
      const row = rowRef ? rowRef.value : null
      const content = slots.default
        ? slots.default({ row })
        : props.prop && row
          ? String(row[props.prop] ?? '')
          : ''
      return h('div', { class: 'el-table-column', 'data-prop': props.prop }, content)
    }
  },
})

const mountOpts = {
  global: {
    stubs: {
      'el-card': ElCard,
      'el-dropdown': ElDropdown,
      'el-dropdown-menu': ElDropdownMenu,
      'el-dropdown-item': ElDropdownItem,
      'el-alert': ElAlert,
      'el-input': ElInput,
      'el-button': ElButton,
      'el-tag': ElTag,
      'el-tooltip': ElTooltip,
      'el-divider': ElDivider,
      'el-pagination': ElPagination,
      'el-form': ElForm,
      'el-form-item': ElFormItem,
      'el-switch': ElSwitch,
      'el-checkbox': ElCheckbox,
      'el-radio-group': ElRadioGroup,
      'el-radio': ElRadio,
      'el-select': ElSelect,
      'el-option': ElOption,
      'el-input-number': ElInputNumber,
      'el-date-picker': ElDatePicker,
      'el-dialog': ElDialog,
      'el-table': ElTable,
      'el-table-column': ElTableColumn,
    },
    directives: { loading: {} },
  },
}

async function flush() {
  for (let i = 0; i < 6; i++) await nextTick()
}

// listCompanies 在 api 层已把响应体收敛成 Paged（{list,total,page,size}），
// useServerTable 直接消费这个形状——所以 mock 必须回同样的形状，
// 回 {data:[...]} 会让 rows 恒为空，表格一行都不渲染。
function paged(list: any[]) {
  return { list, total: list.length, page: 1, size: 20 }
}

async function setup() {
  const w = mount(Companies, mountOpts)
  await vi.waitFor(() => expect(mocks.listCompanies).toHaveBeenCalled())
  await flush()
  return w
}

/** 找到某一行（按 data-row-id） */
function rowOf(w: any, id: number) {
  return w.findAll(`.el-table-row[data-row-id="${id}"]`)[0]
}

/** 在指定行里找按钮 */
function btnIn(row: any, text: string) {
  return row.findAll('button.el-button').find((b: any) => b.text().includes(text))
}

/** 按标题定位弹窗。页面上有六七个 el-dialog，直接 find('.el-dialog') 会命中
 *  当前正好打开的那个以外的东西（或压根命中空的），断言必须锁定到具体那一个。 */
function dialogByTitle(w: any, kw: string) {
  return w.findAll('.el-dialog').find((d: any) => d.find('h3').text().includes(kw))
}

/** 每个用例前重置全部 mock。两个 describe 共用这一份——只重置"自己关心的那几个"
 *  会让另一个 describe 的残留实现漏进来（比如某条用例把套餐改成已过期）。 */
function resetAll() {
  setActivePinia(createPinia())
  isPhoneRef.value = false
  mocks.listCompanies.mockReset()
  mocks.setCompanyMPMode.mockReset()
  mocks.setCompanyMPMode.mockImplementation(async () => ({ code: 0 }))
  mocks.getCompanyWXApp.mockReset()
  mocks.saveCompanyWXApp.mockReset()
  mocks.getCompanyLicense.mockReset()
  mocks.saveCompanyLicense.mockReset()
  mocks.getStorageUsage.mockReset()
  mocks.saveStorageQuota.mockReset()
  mocks.saveCompanyWXApp.mockImplementation(async () => ({ code: 0 }))
  mocks.saveCompanyLicense.mockImplementation(async () => ({ code: 0 }))
  mocks.saveStorageQuota.mockImplementation(async () => ({ code: 0 }))
  mocks.listCompanies.mockImplementation(async () => paged(companies))
  // 企业管理员相关：组件 setup 里 import 了这三个，漏 mock 会在点开弹窗时抛 TypeError
  mocks.listCompanyAdmins.mockReset()
  mocks.createCompanyAdmin.mockReset()
  mocks.resetCompanyAdminPassword.mockReset()
  mocks.listCompanyAdmins.mockImplementation(async () => ({ code: 0, data: [] }))
  mocks.createCompanyAdmin.mockImplementation(async () => ({ code: 0 }))
  mocks.resetCompanyAdminPassword.mockImplementation(async () => 'abc12345')
  mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: '', configured: false } }))
  mocks.getCompanyLicense.mockImplementation(async () => ({
    code: 0,
    data: {
      companyId: 3, exists: false, edition: '', seats: 0, expiresAt: '', features: '',
      expired: false, employeeCount: 0, trial: { enabled: true, days: 14, seats: 5 },
    },
  }))
  mocks.getStorageUsage.mockImplementation(async () => ({
    code: 0,
    data: {
      companyId: 3, bytes: 0, files: 0, quotaBytes: 0, quotaMb: 0, percent: 0,
      humanBytes: '0.0 MB', humanQuota: '0.0 MB', unlimited: true, quotaGlobal: 0,
    },
  }))
  // 换包目标包的 @change 会拉只读预览。给空态默认，免得别的用例选包时
  // 因 mock 返回 undefined 抛 TypeError（被 catch 吞掉，却掩盖真实缺口）。
  vi.mocked(previewCompanyPackSwitch).mockReset()
  vi.mocked(previewCompanyPackSwitch).mockImplementation(async () => ({
    code: 0,
    data: {
      fromVersion: '1.0.0',
      toVersion: '1.0.0',
      applied: [],
      kept: [],
      addedCategories: [],
      keptCategories: [],
      filledCategoryIcons: [],
    },
  }))
  vi.mocked(ElMessageBox.confirm).mockClear()
  vi.mocked(ElMessage.success).mockClear()
  vi.mocked(ElMessage.warning).mockClear()
  vi.mocked(ElMessage.error).mockClear()
}

describe('企业管理 · 租户小程序凭据', () => {
  beforeEach(resetAll)

  // 用户截图反馈：弹窗贴着视口顶边不居中；长标签（管理员待办提醒·模板 ID / 新线索提醒·模板 ID）
  // 被挤成竖排、字段糊成一长条不友好。这三条量尺钉住修法：垂直居中 + 标签顶部对齐 +
  // 分节标题；同时保证 10 个输入框的 DOM 顺序不被分组改动打乱（保存 payload 全靠它）。
  it('凭据弹窗布局：垂直居中 + 标签顶部对齐 + 分节，且字段顺序不变', async () => {
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()

    const dlg = dialogByTitle(w, '小程序凭据')
    expect(dlg.attributes('data-align-center')).toBe('true')
    expect(dlg.find('form').attributes('data-label-position')).toBe('top')
    // 分节标题：基础凭据 / 订阅消息（三套场景各自独立） / 平台代发
    expect(dlg.text()).toContain('基础凭据')
    expect(dlg.text()).toContain('订阅消息（三套场景各自独立）')
    expect(dlg.text()).toContain('平台代发')
    // 10 个输入框：0=AppID 1=AppSecret 2=上传密钥 ... 8=新线索提醒·字段顺序 9=源码目录
    const inputs = dlg.findAll('input.el-input')
    expect(inputs).toHaveLength(10)
    expect(inputs[0].attributes('placeholder')).toContain('AppID')
    expect(inputs[9].attributes('placeholder')).toContain('源码目录')
    expect(dlg.find('.el-switch').exists()).toBe(true)
  })

  it('凭据弹窗：上传密钥用多行 textarea，AppSecret 仍是单行密码框', async () => {
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()
    const inputs = w.findAll('.el-dialog input.el-input')
    // 上传密钥（索引 2）必须多行——PEM 私钥有换行，单行框粘贴会把换行吞成空格
    expect(inputs[2].attributes('data-input-type')).toBe('textarea')
    // AppSecret（索引 1）是单行密码，保持 password
    expect(inputs[1].attributes('data-input-type')).toBe('password')
  })

  it('列表把 wxConfigured 渲染成「已配置 / 未配置」标签', async () => {
    const w = await setup()
    // 只能取「小程序」列里那个标签：状态列也有 el-tag（运营中/已停用），
    // 直接 find('.el-tag') 会先命中状态列
    const tag = (id: number) => rowOf(w, id).find('.el-tooltip .el-tag')
    expect(tag(1).text()).toBe('已配置')
    expect(tag(2).text()).toBe('未配置')
    expect(tag(3).text()).toBe('未配置')
    // 未配置用警示色，已配置用成功色——扫一眼就能分出该补哪家
    expect(tag(1).attributes('data-type')).toBe('success')
    expect(tag(2).attributes('data-type')).toBe('warning')
  })

  it('未配置的 tooltip 说明会回落到平台全局小程序', async () => {
    const w = await setup()
    expect(rowOf(w, 2).find('.el-tooltip').attributes('data-content')).toContain('回落')
    expect(rowOf(w, 1).find('.el-tooltip').attributes('data-content')).toContain('独立小程序')
  })

  it('点「凭据」拉取该企业当前值并回填 AppID', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({
      code: 0,
      data: { appId: 'wxexisting0001', configured: true },
    }))
    const w = await setup()
    await btnIn(rowOf(w, 2), '凭据').trigger('click')
    await flush()

    expect(mocks.getCompanyWXApp).toHaveBeenCalledWith(2)
    const dlg = w.find('.el-dialog')
    expect(dlg.exists()).toBe(true)
    expect(dlg.find('h3').text()).toContain('乙方公司')
    expect((dlg.find('input.el-input').element as HTMLInputElement).value).toBe('wxexisting0001')
  })

  it('已配置时弹窗顶部是「已配置」提示，未配置时提示会回落', async () => {
    const w = await setup()

    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: 'wxok12345678', configured: true } }))
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()
    expect(w.find('.el-dialog .el-alert').attributes('data-type')).toBe('success')

    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '取消')!.trigger('click') // 取消关闭
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: '', configured: false } }))
    await btnIn(rowOf(w, 2), '凭据').trigger('click')
    await flush()
    expect(w.find('.el-dialog .el-alert').attributes('data-type')).toBe('warning')
  })

  it('半配置（有 AppID 但 Secret 被清空）单独提示，不与「从没配过」混为一谈', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({
      code: 0,
      data: { appId: 'wxhalf000001', configured: false },
    }))
    const w = await setup()
    await btnIn(rowOf(w, 2), '凭据').trigger('click')
    await flush()

    const alert = w.find('.el-dialog .el-alert')
    expect(alert.attributes('data-title')).toContain('只填了 AppID')
    // Secret 输入框提示去补填，而不是「已配置」那套说法
    const secretInput = w.findAll('.el-dialog input.el-input')[1]
    expect(secretInput.attributes('placeholder')).toContain('补填')
    // AppID 仍在输入框里，用户知道要补的是哪一份
    expect((w.findAll('.el-dialog input.el-input')[0].element as HTMLInputElement).value).toBe('wxhalf000001')
  })

  // 三套订阅消息的名称必须带场景、风格统一，否则运营分不清哪个发给谁。
  it('三套订阅场景名称统一且带应用场景，用户能区分收件人', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: 'wxok12345678', configured: true } }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()
    const text = w.find('.el-dialog').text()
    for (const name of ['审核结果通知', '管理员待办提醒', '新线索提醒']) {
      expect(text).toContain(`${name} · 模板 ID`)
      expect(text).toContain(`${name} · 字段顺序`)
    }
    expect(text).not.toContain('订阅模板 ID')
    expect(text).not.toContain('订阅字段')
  })

  // 审核结果第二项是「审核通过/未通过」这类 ≤5 字短语，必须是 phrase 类型。
  // 旧示例 thing6,thing5,thing4 会误导运营把第二项当 thing 长文本填，照抄就发不出去。
  it('审核结果字段示例用 phrase，且提示照抄模板实际字段名', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: 'wxok12345678', configured: true } }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()
    const ph = w.findAll('.el-dialog input.el-input')[4].attributes('placeholder') || ''
    expect(ph).toContain('thing5,phrase1,thing4')
    expect(ph).toContain('照抄模板详情')
    expect(ph).not.toContain('thing6,thing5,thing4')
  })

  it('填了 AppSecret：直接保存，不弹二次确认', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: 'wxok12345678', configured: true } }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()

    const inputs = w.findAll('.el-dialog input.el-input')
    await inputs[0].setValue('wxnew1234567')
    await inputs[1].setValue('secret-abc')
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(ElMessageBox.confirm).not.toHaveBeenCalled()
    expect(mocks.saveCompanyWXApp).toHaveBeenCalledWith(1, {
      appId: 'wxnew1234567',
      appSecret: 'secret-abc',
      releaseEnabled: true,
      subscribeTmplId: '',
      subscribeTmplFields: '',
      adminTodoTmplId: '',
      adminTodoTmplFields: '',
      leadNotifyTmplId: '',
      leadNotifyTmplFields: '',
      sourceDir: '',
    })
  })

  // 上传密钥与 AppSecret 同为不可回读的敏感字段：留空=保持、点清空才删除。
  // 两者清掉的后果不同：AppSecret 清了整体回落平台小程序，上传密钥清了只是改用平台全局那把。
  it('上传密钥：填了就随保存一起提交', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: 'wxok12345678', configured: true } }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()

    const inputs = w.findAll('.el-dialog input.el-input')
    await inputs[1].setValue('secret-abc')
    // 刻意不用真 PEM 串：测试要验证的是「输入框里的值原样进 payload」，
    // 密钥长什么样由后端 mpupload.KeyProblems 负责判断
    await inputs[2].setValue('fake-upload-key-body')
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(ElMessageBox.confirm).not.toHaveBeenCalled()
    expect(mocks.saveCompanyWXApp).toHaveBeenCalledWith(1, {
      appId: 'wxok12345678',
      appSecret: 'secret-abc',
      uploadKey: 'fake-upload-key-body',
      releaseEnabled: true,
      subscribeTmplId: '',
      subscribeTmplFields: '',
      adminTodoTmplId: '',
      adminTodoTmplFields: '',
      leadNotifyTmplId: '',
      leadNotifyTmplFields: '',
      sourceDir: '',
    })
  })

  // 审核结果通知模板（仅企业独立版小程序需要，与 AppID 绑定）：填了就随保存一起提交，
  // 输入框的值原样进 payload。这是「企业小程序也能发审核结果通知」的关键接线。
  it('审核结果通知模板：填了就随保存一起提交', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: 'wxok12345678', configured: true } }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()

    const inputs = w.findAll('.el-dialog input.el-input')
    // 顺序：0=AppID 1=AppSecret 2=上传密钥 3=审核结果通知·模板ID 4=审核结果通知·字段顺序
    await inputs[1].setValue('secret-abc')
    await inputs[3].setValue('TPL-ENTERPRISE')
    await inputs[4].setValue('thing6,thing5,thing4')
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(mocks.saveCompanyWXApp).toHaveBeenCalledWith(1, {
      appId: 'wxok12345678',
      appSecret: 'secret-abc',
      releaseEnabled: true,
      subscribeTmplId: 'TPL-ENTERPRISE',
      subscribeTmplFields: 'thing6,thing5,thing4',
      adminTodoTmplId: '',
      adminTodoTmplFields: '',
      leadNotifyTmplId: '',
      leadNotifyTmplFields: '',
      sourceDir: '',
    })
  })

  // 管理员待办模板与审核模板必须分开提交：一次性订阅按模板计配额，
  // 混用会让员工收到管理员待办（或管理员收到审批结果）。
  it('管理员待办提醒模板：填了就随保存一起提交', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: 'wxok12345678', configured: true } }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()

    const inputs = w.findAll('.el-dialog input.el-input')
    // 顺序：0=AppID 1=AppSecret 2=上传密钥 3=审核结果通知·模板ID 4=审核结果通知·字段顺序
    //       5=管理员待办提醒·模板ID 6=管理员待办提醒·字段顺序
    await inputs[1].setValue('secret-abc')
    await inputs[5].setValue('TPL-ADMIN-TODO')
    await inputs[6].setValue('thing6,thing5,thing4')
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(mocks.saveCompanyWXApp).toHaveBeenCalledWith(1, {
      appId: 'wxok12345678',
      appSecret: 'secret-abc',
      releaseEnabled: true,
      subscribeTmplId: '',
      subscribeTmplFields: '',
      adminTodoTmplId: 'TPL-ADMIN-TODO',
      adminTodoTmplFields: 'thing6,thing5,thing4',
      leadNotifyTmplId: '',
      leadNotifyTmplFields: '',
      sourceDir: '',
    })
  })

  // 审核结果通知模板是明文回传、打开弹窗会回填，留空=用户主动删掉，断言 payload 带空串；
  // 这与两个不可回读的密钥字段口径不同（那两个留空=保持）。
  it('审核结果通知模板：留空保存回传空串（回落平台全局模板）', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({
      code: 0,
      data: { appId: 'wxok12345678', configured: true, subscribeTmplId: 'OLD-TPL', subscribeTmplFields: 'thing1,phrase2,thing3' },
    }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()

    // 已配过时回填：填报后输入框应是清空前的原值（验证 openWX 把回包填进了表单）
    // 注意 el-input 用 property 绑定，这里改用 v-model 的副作用：保存时回传空串即代表已清空
    const inputs = w.findAll('.el-dialog input.el-input')
    await inputs[1].setValue('secret-abc')
    await inputs[3].setValue('')
    await inputs[4].setValue('')
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(mocks.saveCompanyWXApp).toHaveBeenCalledWith(1, {
      appId: 'wxok12345678',
      appSecret: 'secret-abc',
      releaseEnabled: true,
      subscribeTmplId: '',
      subscribeTmplFields: '',
      adminTodoTmplId: '',
      adminTodoTmplFields: '',
      leadNotifyTmplId: '',
      leadNotifyTmplFields: '',
      sourceDir: '',
    })
  })

  // 本次改造的核心场景：用户只想换上传密钥，AppSecret 框是空的（密钥不可回读）。
  // 旧实现会把空 AppSecret 当成清空并弹确认框；新实现必须整个字段都不出现在 payload。
  it('只改上传密钥：AppSecret 不出现在 payload，且不弹确认框', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({
      code: 0,
      data: { appId: 'wxok12345678', configured: true, uploadKeyConfigured: true },
    }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()

    const inputs = w.findAll('.el-dialog input.el-input')
    // AppSecret（索引 1）保持空白；只往上传密钥（索引 2）填新值
    await inputs[2].setValue('fake-upload-key-body')
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(ElMessageBox.confirm).not.toHaveBeenCalled()
    const payload: Record<string, unknown> = (mocks.saveCompanyWXApp.mock.calls[0] as any)[1]
    expect(payload).not.toHaveProperty('appSecret')
    expect(payload.uploadKey).toBe('fake-upload-key-body')
  })

  it('两把密钥都留空不动：不弹确认，payload 省略两个字段', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({
      code: 0, data: { appId: 'wxok12345678', configured: true, uploadKeyConfigured: true },
    }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(ElMessageBox.confirm).not.toHaveBeenCalled()
    const payload: Record<string, unknown> = (mocks.saveCompanyWXApp.mock.calls[0] as any)[1]
    expect(payload).not.toHaveProperty('appSecret')
    expect(payload).not.toHaveProperty('uploadKey')
  })

  it('点「清空上传密钥」：占位符说明留空=保持，确认文案点名上传密钥', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({
      code: 0,
      data: { appId: 'wxok12345678', configured: true, uploadKeyConfigured: true },
    }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()
    // 已配置时的占位符改为「留空=保持不变」，不再说「留空保存=清空」
    expect(w.findAll('.el-dialog input.el-input')[2].attributes('placeholder')).toContain('留空=保持不变')

    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '清空上传密钥')!.trigger('click')
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(ElMessageBox.confirm).toHaveBeenCalled()
    const msg = String(vi.mocked(ElMessageBox.confirm).mock.calls[0][0])
    expect(msg).toContain('上传密钥')
    const payload: Record<string, unknown> = (mocks.saveCompanyWXApp.mock.calls[0] as any)[1]
    expect(payload.uploadKey).toBe('')
    expect(payload).not.toHaveProperty('appSecret')
  })

  it('点「清空 AppSecret」：弹确认框，取消则不保存', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: 'wxok12345678', configured: true } }))
    vi.mocked(ElMessageBox.confirm).mockImplementationOnce(async () => {
      throw new Error('cancel') // 用户点了取消
    })
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()

    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '清空 AppSecret')!.trigger('click')
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(ElMessageBox.confirm).toHaveBeenCalled()
    expect(mocks.saveCompanyWXApp).not.toHaveBeenCalled()
  })

  it('点「清空 AppSecret」：确认后只带 appSecret 空串', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: 'wxok12345678', configured: true } }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()

    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '清空 AppSecret')!.trigger('click')
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(ElMessageBox.confirm).toHaveBeenCalled()
    expect(mocks.saveCompanyWXApp).toHaveBeenCalledWith(1, {
      appId: 'wxok12345678',
      appSecret: '',
      releaseEnabled: true,
      subscribeTmplId: '',
      subscribeTmplFields: '',
      adminTodoTmplId: '',
      adminTodoTmplFields: '',
      leadNotifyTmplId: '',
      leadNotifyTmplFields: '',
      sourceDir: '',
    })
  })

  // D1：整份清空是独立动作，提交空 AppID，后端回落平台统一版。
  it('点「清空该企业全部凭据」：提交空 AppID 并提示回落平台', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: 'wxok12345678', configured: true } }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()

    await w.findAll('.el-dialog .el-button').find((b: any) => b.text().includes('清空该企业全部凭据'))!.trigger('click')
    await flush()

    expect(ElMessageBox.confirm).toHaveBeenCalled()
    expect(mocks.saveCompanyWXApp).toHaveBeenCalledWith(1, { appId: '', appSecret: '', uploadKey: '' })
    expect(ElMessage.success).toHaveBeenCalledWith('已清空，该企业回落平台统一版')
  })

  // 平台代发开关是「能不能替这家企业提审/发布」的总闸。关掉后后端会拒绝一切
  // 代发动作（handler 侧 releaseAllowed），所以前端必须原样把开关值带上去。
  it('平台代发开关：缺省允许，关掉后随保存提交 false', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: 'wxok12345678', configured: true } }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()

    // 回包没带 releaseEnabled 字段（存量数据）→ 视为允许
    expect(w.find('.el-dialog .el-switch').attributes('data-checked')).toBe('true')
    await w.find('.el-dialog .el-switch').trigger('click')
    expect(w.find('.el-dialog .el-switch').attributes('data-checked')).toBe('false')

    const inputs = w.findAll('.el-dialog input.el-input')
    await inputs[1].setValue('secret-abc')
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(mocks.saveCompanyWXApp).toHaveBeenCalledWith(1, {
      appId: 'wxok12345678',
      appSecret: 'secret-abc',
      releaseEnabled: false,
      subscribeTmplId: '',
      subscribeTmplFields: '',
      adminTodoTmplId: '',
      adminTodoTmplFields: '',
      leadNotifyTmplId: '',
      leadNotifyTmplFields: '',
      sourceDir: '',
    })
  })

  // 客户专属小程序一份源码一个品牌，源码目录按企业配。回填与提交都要走 sourceDir，
  // 否则运营在界面填了保存不上、或只看一眼就被清空，上传时还是用全局那份。
  it('源码目录：回包 sourceDir 回填，填写后随保存提交', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({
      code: 0,
      data: { appId: 'wxok12345678', configured: true, sourceDir: '/www/miniprogram-langhui' },
    }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()

    const inputs = w.findAll('.el-dialog input.el-input')
    expect((inputs[9].element as HTMLInputElement).value).toBe('/www/miniprogram-langhui')
    await inputs[1].setValue('secret-abc') // 填了 Secret 才会带进 payload
    await inputs[9].setValue('/www/miniprogram-langhui-v2')
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(mocks.saveCompanyWXApp).toHaveBeenCalledWith(1, {
      appId: 'wxok12345678',
      appSecret: 'secret-abc',
      releaseEnabled: true,
      subscribeTmplId: '',
      subscribeTmplFields: '',
      adminTodoTmplId: '',
      adminTodoTmplFields: '',
      leadNotifyTmplId: '',
      leadNotifyTmplFields: '',
      sourceDir: '/www/miniprogram-langhui-v2',
    })
  })

  it('平台代发开关：回包 releaseEnabled=false 时显示关闭态', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({
      code: 0,
      data: { appId: 'wxok12345678', configured: true, releaseEnabled: false },
    }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()
    expect(w.find('.el-dialog .el-switch').attributes('data-checked')).toBe('false')
  })

  it('AppID 不以 wx 开头：校验不通过，不发保存请求', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: '', configured: false } }))
    const w = await setup()
    await btnIn(rowOf(w, 2), '凭据').trigger('click')
    await flush()

    const inputs = w.findAll('.el-dialog input.el-input')
    await inputs[0].setValue('gh_1234567890')
    await inputs[1].setValue('whatever')
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(mocks.saveCompanyWXApp).not.toHaveBeenCalled()
  })

  it('AppID 为空：必填校验不通过，不发保存请求', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: '', configured: false } }))
    const w = await setup()
    await btnIn(rowOf(w, 2), '凭据').trigger('click')
    await flush()

    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(mocks.saveCompanyWXApp).not.toHaveBeenCalled()
  })

  it('保存成功后重新拉列表，让「小程序」列反映新状态', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: '', configured: false } }))
    const w = await setup()
    await btnIn(rowOf(w, 2), '凭据').trigger('click')
    await flush()

    const inputs = w.findAll('.el-dialog input.el-input')
    await inputs[0].setValue('wxbrand000002')
    await inputs[1].setValue('secret-xyz')
    mocks.listCompanies.mockClear()
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(mocks.listCompanies).toHaveBeenCalled()
    expect(ElMessage.success).toHaveBeenCalledWith('凭据已保存')
  })

  it('点「清空 AppSecret」保存后提示已清空，不再笼统说回落', async () => {
    mocks.getCompanyWXApp.mockImplementation(async () => ({ code: 0, data: { appId: 'wxok12345678', configured: true } }))
    const w = await setup()
    await btnIn(rowOf(w, 1), '凭据').trigger('click')
    await flush()
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '清空 AppSecret')!.trigger('click')
    await w.findAll('.el-dialog .el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(ElMessage.success).toHaveBeenCalledWith('已清空AppSecret')
  })

  it('凭据入口不受独立版企业锁定禁用（凭据是阻塞性配置）', async () => {
    localStorage.setItem('admin_independent_lock', '1')
    setActivePinia(createPinia())
    const w = await setup()
    // 编辑按钮被锁，凭据按钮仍可点
    expect(btnIn(rowOf(w, 1), '编辑').attributes('disabled')).toBeDefined()
    expect(btnIn(rowOf(w, 1), '凭据').attributes('disabled')).toBeUndefined()
    localStorage.removeItem('admin_independent_lock')
  })
})

// 授权与存储配额。
//
// 失败模式：客户到期后后台自动只读，而界面看不出"这家已过期"——运营只能等客户
// 打电话来问；或者反方向：本来让客户续费三年，结果把到期日填成当天零点，
// 客户上午就被停服。所以这里钉住四件事：四种授权状态分得清、点开能回填、
// 保存把授权与配额各发一次、到期日填在过去必须二次确认。
describe('企业管理 · 授权与存储配额', () => {
  beforeEach(resetAll)

  /** 某行「授权」列里的标签。每行有两个 tooltip（小程序 / 授权），取第二个 */
  function licTag(row: any) {
    return row.findAll('.el-tooltip .el-tag')[1]
  }

  async function openLic(w: any, id: number) {
    await btnIn(rowOf(w, id), '授权').trigger('click')
    await flush()
    return w.find('.el-dialog')
  }

  it('列表把四种授权状态渲染成不同标签：正式 / 试用中 / 未配置 / 已过期', async () => {
    const w = await setup()
    expect(licTag(rowOf(w, 1)).text()).toBe('正式')
    expect(licTag(rowOf(w, 1)).attributes('data-type')).toBe('success')
    expect(licTag(rowOf(w, 2)).text()).toBe('试用中')
    expect(licTag(rowOf(w, 2)).attributes('data-type')).toBe('warning')
    // 未配置不是"过期"，绝不能用同一个红色——那会让运营去催一个根本没约束的客户
    expect(licTag(rowOf(w, 3)).text()).toBe('未配置')
    expect(licTag(rowOf(w, 3)).attributes('data-type')).toBe('info')
    expect(licTag(rowOf(w, 4)).text()).toBe('已过期')
    expect(licTag(rowOf(w, 4)).attributes('data-type')).toBe('danger')
  })

  it('已过期的 tooltip 说清后果与恢复方式', async () => {
    const w = await setup()
    const tip = rowOf(w, 4).findAll('.el-tooltip')[1].attributes('data-content')
    expect(tip).toContain('只读')
    expect(tip).toContain('恢复')
  })

  it('存储列按人话显示用量（字节数直接显示没人看得懂）', async () => {
    const w = await setup()
    expect(rowOf(w, 1).text()).toContain('1.5 MB')
    expect(rowOf(w, 2).text()).toContain('0 B')
  })

  it('点「授权」同时拉授权与用量，并把当前值回填到表单', async () => {
    mocks.getCompanyLicense.mockImplementation(async () => ({
      code: 0,
      data: {
        companyId: 2, exists: true, edition: 'trial', seats: 5, expiresAt: '2026-11-09',
        features: '', expired: false, employeeCount: 3, trial: { enabled: true, days: 14, seats: 5 },
      },
    }))
    mocks.getStorageUsage.mockImplementation(async () => ({
      code: 0,
      data: {
        companyId: 2, bytes: 629145, files: 3, quotaBytes: 104857600, quotaMb: 100,
        percent: 1, humanBytes: '0.6 MB', humanQuota: '100.0 MB', unlimited: false, quotaGlobal: 2048,
      },
    }))
    const w = await setup()
    const dlg = await openLic(w, 2)

    expect(mocks.getCompanyLicense).toHaveBeenCalledWith(2)
    expect(mocks.getStorageUsage).toHaveBeenCalledWith(2)
    expect(dlg.find('h3').text()).toContain('乙方公司')
    expect((dlg.find('select.el-select').element as HTMLSelectElement).value).toBe('trial')
    const nums = dlg.findAll('input.el-input-number')
    expect((nums[0].element as HTMLInputElement).value).toBe('5') // 席位
    // 配额栏回填的是**覆盖值**（100），不是生效上限：显示生效值会让运营以为
    // 这家已经单独设过配额，之后改全局却"没生效"时查不出来
    expect((nums[1].element as HTMLInputElement).value).toBe('100')
    expect((dlg.find('input.el-date-picker').element as HTMLInputElement).value).toBe('2026-11-09')
    // 全局兜底值要在提示里说明，不然"0 = 跟随全局"跟到多少没人知道
    expect(dlg.text()).toContain('2048 MB')
    expect(dlg.text()).toContain('0.6 MB')
  })

  it('已切到自有桶的企业：平台配额不适用，存储上限禁用并提示使用自有存储', async () => {
    mocks.getStorageUsage.mockImplementation(async () => ({
      code: 0,
      data: {
        companyId: 2, bytes: 629145, files: 3, quotaBytes: 0, quotaMb: 0,
        percent: 0, humanBytes: '0.6 MB', humanQuota: '0.0 MB', unlimited: true, quotaGlobal: 0,
        platformQuotaApplies: false,
      },
    }))
    const w = await setup()
    const dlg = await openLic(w, 2)
    // 后端明确说平台配额不适用：界面必须说出来，不能把"已用 X"当成"快满了"
    expect(dlg.text()).toContain('该企业使用自有存储')
    const nums = dlg.findAll('input.el-input-number')
    // 第二个 el-input-number 是「存储上限」，不适用时禁用（设了也不会拦这家）
    expect((nums[1].element as HTMLInputElement).disabled).toBe(true)
  })

  it('平台配额适用的企业：不显示自有存储提示，存储上限可编辑（反向）', async () => {
    // getStorageUsage 不回 platformQuotaApplies（旧后端 / 缺省）→ 视为适用
    const w = await setup()
    const dlg = await openLic(w, 3)
    expect(dlg.text()).not.toContain('该企业使用自有存储')
    const nums = dlg.findAll('input.el-input-number')
    expect((nums[1].element as HTMLInputElement).disabled).toBe(false)
  })

  it('未配置授权的企业顶部提示「不受限制」，而不是红着脸说已过期', async () => {
    const w = await setup()
    const dlg = await openLic(w, 3)
    expect(dlg.find('.el-alert').attributes('data-type')).toBe('info')
    expect(dlg.find('.el-alert').attributes('data-title')).toContain('尚未配置授权')
  })

  it('试用中显示天数与席位口径', async () => {
    // 默认 mock 回的是"未配置"，这条用例要的是试用行——不显式给就会断言到另一档提示上
    mocks.getCompanyLicense.mockImplementation(async () => ({
      code: 0,
      data: {
        companyId: 2, exists: true, edition: 'trial', seats: 5, expiresAt: '2026-11-09',
        features: '', expired: false, employeeCount: 3, trial: { enabled: true, days: 14, seats: 5 },
      },
    }))
    const w = await setup()
    const dlg = await openLic(w, 2)
    expect(dlg.find('.el-alert').attributes('data-title')).toContain('14 天')
    expect(dlg.find('.el-alert').attributes('data-title')).toContain('5 席')
  })

  it('保存：授权与配额各发一次，payload 原样，顺序先是授权后是配额', async () => {
    const w = await setup()
    const dlg = await openLic(w, 2)

    await dlg.find('select.el-select').setValue('platform')
    const nums = dlg.findAll('input.el-input-number')
    await nums[0].setValue('8')
    await nums[1].setValue('500')
    await dlg.find('input.el-date-picker').setValue('2027-01-31')
    await dlg.find('input.el-input').setValue('mp_release') // 功能开关（整弹窗唯一的普通 input）
    mocks.listCompanies.mockClear()
    await dlg.findAll('.el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(mocks.saveCompanyLicense).toHaveBeenCalledWith(2, {
      edition: 'platform',
      seats: 8,
      expiresAt: '2027-01-31',
      features: 'mp_release',
    })
    expect(mocks.saveStorageQuota).toHaveBeenCalledWith(2, 500)
    expect(mocks.saveCompanyLicense.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.saveStorageQuota.mock.invocationCallOrder[0]
    )
    expect(ElMessage.success).toHaveBeenCalledWith('授权与配额已保存')
    expect(mocks.listCompanies).toHaveBeenCalled()
  })

  it('到期日填在过去：二次确认里说清会立刻降级只读；取消则一个请求都不发', async () => {
    vi.mocked(ElMessageBox.confirm).mockImplementationOnce(async () => {
      throw new Error('cancel')
    })
    const w = await setup()
    const dlg = await openLic(w, 1)
    await dlg.find('input.el-date-picker').setValue('2020-01-01')
    await dlg.findAll('.el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(ElMessageBox.confirm).toHaveBeenCalled()
    const msg = String(vi.mocked(ElMessageBox.confirm).mock.calls[0][0])
    expect(msg).toContain('2020-01-01')
    expect(msg).toContain('只读')
    expect(mocks.saveCompanyLicense).not.toHaveBeenCalled()
    expect(mocks.saveStorageQuota).not.toHaveBeenCalled()
  })

  it('到期日在未来：不弹确认，直接保存', async () => {
    const w = await setup()
    const dlg = await openLic(w, 1)
    await dlg.find('input.el-date-picker').setValue('2030-01-01')
    await dlg.findAll('.el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(ElMessageBox.confirm).not.toHaveBeenCalled()
    expect(mocks.saveCompanyLicense).toHaveBeenCalled()
  })

  it('清空到期日 = 不过期（空串原样提交，不是"没填"）', async () => {
    const w = await setup()
    const dlg = await openLic(w, 2)
    await dlg.find('input.el-date-picker').setValue('')
    await dlg.findAll('.el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(mocks.saveCompanyLicense).toHaveBeenCalledWith(2, expect.objectContaining({ expiresAt: '' }))
  })

  it('独立版锁定：能点开看，但保存被拒且不发请求', async () => {
    localStorage.setItem('admin_independent_lock', '1')
    const w = await setup()
    // 查看授权不算写操作，锁定下仍要能看（否则运营没法回答"客户什么时候到期"）
    const dlg = await openLic(w, 1)
    expect(dlg.exists()).toBe(true)
    // 编辑按钮被锁，授权按钮仍可点
    expect(btnIn(rowOf(w, 1), '授权').attributes('disabled')).toBeUndefined()

    await dlg.findAll('.el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()
    expect(ElMessage.warning).toHaveBeenCalledWith('已开启独立版企业锁定，当前为只读')
    expect(mocks.saveCompanyLicense).not.toHaveBeenCalled()
    localStorage.removeItem('admin_independent_lock')
  })

  it('配额接口失败时授权也不该白丢：保存请求仍按顺序发出（幂等可重试）', async () => {
    mocks.saveStorageQuota.mockImplementationOnce(async () => {
      throw new Error('boom')
    })
    const w = await setup()
    const dlg = await openLic(w, 1)
    await dlg.findAll('.el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(mocks.saveCompanyLicense).toHaveBeenCalled()
    expect(mocks.saveStorageQuota).toHaveBeenCalled()
    // 失败就别报成功，也别关弹窗——用户要能原地重试
    expect(ElMessage.success).not.toHaveBeenCalledWith('授权与配额已保存')
  })

  // 用量没拉到时 licForm.quotaMb 还是初值 0。若照旧提交，等于把客户已设的上限
  // 悄悄改回「跟随全局」——一次接口抖动造成的行为变更，事后根本无从解释。
  it('用量接口失败时只保存授权，绝不把配额悄悄清零', async () => {
    mocks.getStorageUsage.mockImplementationOnce(async () => {
      throw new Error('boom')
    })
    const w = await setup()
    const dlg = await openLic(w, 2)
    await dlg.findAll('.el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(mocks.saveCompanyLicense).toHaveBeenCalled()
    expect(mocks.saveStorageQuota).not.toHaveBeenCalled()
    // 而且要说清为什么没改，不能让运营以为配额也一起保存了
    expect(ElMessage.warning).toHaveBeenCalledWith(expect.stringContaining('存储配额未改动'))
    expect(ElMessage.success).toHaveBeenCalledWith('授权已保存')
  })

  // 展示侧把「存储上限」禁用还不够：保存时若照旧 PUT，会覆盖 quotaMb 并留一条审计，
  // 与界面「此项不可设置」自相矛盾。这条测的是「别提交」，上面那条测的是「框灰了没」——
  // 只测后者会让本缺陷在全绿的情况下长期存在。
  it('自有桶企业保存授权时不提交配额（不写库、不留审计）', async () => {
    mocks.getStorageUsage.mockImplementation(async () => ({
      code: 0,
      data: {
        companyId: 2, bytes: 629145, files: 3, quotaBytes: 0, quotaMb: 0,
        percent: 0, humanBytes: '0.6 MB', humanQuota: '0.0 MB', unlimited: true, quotaGlobal: 0,
        platformQuotaApplies: false,
      },
    }))
    const w = await setup()
    const dlg = await openLic(w, 2)
    await dlg.findAll('.el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(mocks.saveCompanyLicense).toHaveBeenCalled()
    expect(mocks.saveStorageQuota).not.toHaveBeenCalled()
    // 配额根本没改，报「授权与配额已保存」会让运营以为改动落库了
    expect(ElMessage.success).toHaveBeenCalledWith('授权已保存')
    expect(ElMessage.success).not.toHaveBeenCalledWith('授权与配额已保存')
    // 自有桶是正常状态，不是用量拉取失败
    expect(ElMessage.warning).not.toHaveBeenCalledWith(expect.stringContaining('存储配额未改动'))
  })
})

// 登录页白标码（login_code）。
//
// 失败模式：客户多了以后，登录页「微传名片 · 管理后台」对所有企业一模一样，
// 客户分不清是不是自己的后台入口；且运营在列表里看不出哪家配了白标码。
// 钉住三件事：列表能看出谁配了（白标码本身，不带斜杠）、开通时能填并随请求提交、
// 编辑时能回填并带新值提交。
describe('企业管理 · 登录页白标码', () => {
  beforeEach(resetAll)

  it('列表白标码列：已配置显示白标码本身（不带斜杠），未配置显示「未配置」', async () => {
    const w = await setup()
    expect(rowOf(w, 1).find('.login-code-cell').text()).toBe('jiufang')
    expect(rowOf(w, 2).find('.muted').text()).toBe('未配置')
    // 未配置的行没有可点的白标码（别让运营点到空码）
    expect(rowOf(w, 2).find('.login-code-cell').exists()).toBe(false)
  })

  it('手机宽度下白标码列仍显示，可点击复制完整登录链接', async () => {
    isPhoneRef.value = true
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    mocks.listCompanies.mockImplementation(async () =>
      paged([{ ...companies[0], id: 1, loginCode: 'jiufang' }])
    )
    const w = await setup()
    await vi.waitFor(() => expect(rowOf(w, 1)).toBeTruthy())
    const cell = rowOf(w, 1).find('.login-code-cell')
    expect(cell.exists()).toBe(true)
    await cell.trigger('click')
    await flush()
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/jiufang`)
  })

  it('点白标码文字即一键复制完整登录链接（当前域名 + /码），不另设按钮', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const w = await setup()
    // 不额外占一列宽度：行里没有「复制链接」按钮
    expect(rowOf(w, 1).text()).not.toContain('复制链接')
    const cell = rowOf(w, 1).find('.login-code-cell')
    expect(cell.exists(), '已配置白标码的行应有可点的白标码文字').toBe(true)
    await cell.trigger('click')
    await flush()
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/jiufang`)
    expect(ElMessage.success).toHaveBeenCalledWith('登录链接已复制')
  })

  it('开通企业：填写白标码后随创建请求一起提交', async () => {
    const w = await setup()
    await w.findAll('button.el-button').find((b: any) => b.text().includes('开通企业'))!.trigger('click')
    await flush()
    const dlg = w.find('.el-dialog')
    expect(dlg.exists()).toBe(true)
    // 开通弹窗输入顺序：企业名称 / 企业简称 / 登录白标码 / 管理员用户名 / 管理员密码
    const inputs = dlg.findAll('input.el-input')
    await inputs[0].setValue('新公司') // name 必填
    await inputs[1].setValue('新简称')
    await inputs[2].setValue('newcode') // 登录白标码
    await dlg.findAll('.el-button').find((b: any) => b.text().includes('开通'))!.trigger('click')
    await flush()

    expect(mocks.createCompany).toHaveBeenCalledWith(
      expect.objectContaining({ name: '新公司', loginCode: 'newcode' })
    )
  })

  it('编辑企业：回填空白标码，保存时带新值提交（允许清空）', async () => {
    const w = await setup()
    await btnIn(rowOf(w, 1), '编辑').trigger('click')
    await flush()
    const dlg = w.find('.el-dialog')
    // 编辑弹窗输入顺序：企业名称 / 企业简称 / 登录白标码
    expect((dlg.findAll('input.el-input')[2].element as HTMLInputElement).value).toBe('jiufang')
    await dlg.findAll('input.el-input')[2].setValue('jiufang2')
    await dlg.findAll('.el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()

    expect(mocks.updateCompany).toHaveBeenCalledWith(1, expect.objectContaining({ loginCode: 'jiufang2' }))
  })

  // 本地镜像按租户开关：默认关闭，平台超管逐家打开；保存必须把 false/true
  // 原样带上去。只改前端展示不改 payload 会让开关变成摆设。
  it('编辑企业：备份存储开关回填并随保存提交', async () => {
    mocks.listCompanies.mockImplementation(async () =>
      paged(companies.map((c) => (c.id === 1 ? { ...c, localMirrorEnabled: true } : c)))
    )
    const w = await setup()
    await btnIn(rowOf(w, 1), '编辑').trigger('click')
    await flush()
    const dlg = w.find('.el-dialog')
    expect(dlg.text()).toContain('备份存储（本企业）')
    // 企业开关单独打开并不会备份：总闸没开时的静默失败要在控件旁边说清，
    // 否则管理员以为已备份、真出事才发现没有副本。
    expect(dlg.text()).toContain('总闸同时开启才会真正生效')
    const sw = dlg.find('.el-switch.mirror-switch')
    expect(sw.exists()).toBe(true)
    expect(sw.attributes('data-checked')).toBe('true')
    await sw.trigger('click')
    await flush()
    await dlg.findAll('.el-button').find((b: any) => b.text() === '保存')!.trigger('click')
    await flush()
    expect(mocks.updateCompany).toHaveBeenCalledWith(1, expect.objectContaining({ localMirrorEnabled: false }))
  })
})

// 开通企业时自动复制业绩分类模板（经典业绩 8 类）。
// 失败模式：零数据版新企业一个分类都没有 → 企业管理员登录后业绩页空白、小程序业绩 Tab
// 渲染不出来，得先自建分类才能录案例。但这件事必须**可取消**：客户行业完全对不上时，
// 与其建完再一条条删，不如开的时候就不要。
describe('企业管理 · 开通企业复制分类模板', () => {
  beforeEach(resetAll)

  async function openCreate() {
    const w = await setup()
    await w.findAll('button.el-button').find((b: any) => b.text().includes('开通企业'))!.trigger('click')
    await flush()
    return w
  }

  it('默认勾选，开通时显式提交 seedCategories=true', async () => {
    const w = await openCreate()
    const dlg = w.find('.el-dialog')
    const box = dlg.find('.el-checkbox')
    expect(box.exists()).toBe(true)
    expect(box.attributes('data-checked')).toBe('true')

    await dlg.findAll('input.el-input')[0].setValue('新公司')
    await dlg.findAll('.el-button').find((b: any) => b.text().includes('开通'))!.trigger('click')
    await flush()

    expect(mocks.createCompany).toHaveBeenCalledWith(
      expect.objectContaining({ name: '新公司', seedCategories: true })
    )
  })

  it('取消勾选后开通：提交 seedCategories=false（明确不要，不是"没填"）', async () => {
    const w = await openCreate()
    const dlg = w.find('.el-dialog')
    await dlg.find('.el-checkbox').trigger('click')
    await flush()
    expect(dlg.find('.el-checkbox').attributes('data-checked')).toBe('false')

    await dlg.findAll('input.el-input')[0].setValue('新公司')
    await dlg.findAll('.el-button').find((b: any) => b.text().includes('开通'))!.trigger('click')
    await flush()

    // 必须是 false 而不是 undefined：后端用指针区分「没传」与「传了 false」，
    // 传 undefined 会被当成没表态 → 照样复制模板，用户取消了个寂寞。
    expect(mocks.createCompany).toHaveBeenCalledWith(
      expect.objectContaining({ name: '新公司', seedCategories: false })
    )
  })

  it('面板关闭后重新打开：勾选态回到默认（不继承上一次的取消）', async () => {
    const w = await openCreate()
    await w.find('.el-dialog .el-checkbox').trigger('click')
    await flush()
    expect(w.find('.el-dialog .el-checkbox').attributes('data-checked')).toBe('false')

    // 取消按钮关闭弹窗 → @closed 触发 resetCreate
    await w.find('.el-dialog').findAll('.el-button').find((b: any) => b.text() === '取消')!.trigger('click')
    await flush()
    await w.findAll('button.el-button').find((b: any) => b.text().includes('开通企业'))!.trigger('click')
    await flush()

    expect(w.find('.el-dialog .el-checkbox').attributes('data-checked')).toBe('true')
  })
})

// 列表的「行业包」列：进页面就要把包清单拉下来，否则 packName 只能回落显示 code。
describe('企业管理 · 列表行业包中文名', () => {
  beforeEach(resetAll)

  it('进页面即加载包清单：行业包列显示中文名，tooltip 带编码与版本', async () => {
    mocks.listCompanies.mockImplementation(async () =>
      paged([
        { ...companies[0], industryPackCode: 'engineering-electrical', industryPackVersion: '1.0.0' },
      ])
    )
    const w = mount(Companies, mountOpts)
    await vi.waitFor(() => expect(mocks.listCompanies).toHaveBeenCalled())
    await vi.waitFor(() => expect(rowOf(w, 1).text()).toContain('工程机电'))

    const tip = rowOf(w, 1)
      .findAll('.el-tooltip')
      .find((t: any) => String(t.attributes('data-content') || '').includes('engineering-electrical'))
    expect(tip, '行业包列应带编码+版本的 tooltip').toBeTruthy()
    expect(tip!.text()).toBe('工程机电')
    expect(tip!.attributes('data-content')).toContain('工程机电')
    expect(tip!.attributes('data-content')).toContain('1.0.0')
  })
})

// 行业包首次绑定与换包：列表入口、弹窗预览与规则说明、调用参数与成功文案。
// 两个动作都只改客户没动过的项；换包明确不删除已有分类与案例。
describe('企业管理 · 行业包绑定与换包', () => {
  beforeEach(() => {
    resetAll()
    vi.mocked(bindCompanyIndustryPack).mockReset()
    vi.mocked(switchCompanyIndustryPack).mockReset()
  })

  it('未绑定行显示「绑定行业包」，已绑定行显示「换包」；退役包不进可选清单', async () => {
    mocks.listCompanies.mockImplementation(async () =>
      paged([
        { ...companies[0], id: 1, industryPackCode: 'engineering-electrical', industryPackVersion: '1.0.0' },
        { ...companies[1], id: 2, industryPackCode: '', industryPackVersion: '' },
      ])
    )
    const w = await setup()
    await vi.waitFor(() => expect(rowOf(w, 2)).toBeTruthy())
    expect(rowOf(w, 1).text()).toContain('换包')
    expect(rowOf(w, 1).text()).not.toContain('绑定行业包')
    expect(rowOf(w, 2).text()).toContain('绑定行业包')

    // 打开换包弹窗：只列 stable 且排除当前包（工程机电），退役包不出现
    await rowOf(w, 1).findAll('button').find((b: any) => b.text().includes('换包'))!.trigger('click')
    await flush()
    const dlg = dialogByTitle(w, '更换行业包')!
    expect(dlg).toBeTruthy()
    const values = dlg.findAll('option').map((o: any) => o.attributes('value'))
    expect(values).toEqual(['manufacturing-dealer'])
    expect(dlg.text()).toContain('制造业经销商')
  })

  it('首次绑定：弹窗预览目标包并调 bind，成功文案带计数并刷新列表', async () => {
    mocks.listCompanies.mockImplementation(async () =>
      paged([{ ...companies[1], id: 2, industryPackCode: '', industryPackVersion: '' }])
    )
    vi.mocked(bindCompanyIndustryPack).mockResolvedValue({
      code: 0,
      data: {
        fromVersion: '',
        toVersion: '1.0.0',
        applied: [
          { field: 'achievementTitle', label: '业绩标题', from: '默认名（端上回落）', to: '工程业绩' },
          { field: 'serviceTitle', label: '服务标题', from: '默认名（端上回落）', to: '业务范围' },
        ],
        kept: [{ field: 'introTitle', label: '简介标题', from: '客户简介', to: '企业简介' }],
        addedCategories: ['政务办公', '医院、学校', '私人办公'],
        keptCategories: [],
        disabledCategories: [],
        filledCategoryIcons: [],
        appliedAt: '2026-12-15T10:00:00Z',
      },
    })
    const w = await setup()
    const btn = rowOf(w, 2).findAll('button').find((b: any) => b.text().includes('绑定行业包'))!
    await btn.trigger('click')
    await flush()
    const dlg = dialogByTitle(w, '绑定行业包')!
    expect(dlg.text()).toContain('不覆盖客户改过的项')
    expect(dlg.text()).toContain('不删除、不改名')

    await dlg.find('select.el-select').setValue('engineering-electrical')
    await flush()
    // 预览：包内容与流程、分类名都要可见，避免运营盲选
    expect(dlg.text()).toContain('工程业绩')
    expect(dlg.text()).toContain('承诺联系：3 天内')
    expect(dlg.text()).toContain('居住住宅')
    // 外观口径与开通弹窗一致：中文名 + 色块 + 浓度，无收费死标签
    expect(dlg.text()).toContain('紧凑信息')
    expect(dlg.text()).toContain('靛蓝')
    expect(dlg.text()).toContain('100%')
    expect(dlg.text()).not.toContain('需要高级版授权')
    expect(dlg.find('.pack-preview .color-swatch').exists()).toBe(true)

    await dlg.findAll('button').find((b: any) => b.text().trim() === '绑定')!.trigger('click')
    await vi.waitFor(() => expect(bindCompanyIndustryPack).toHaveBeenCalledWith(2, 'engineering-electrical'))
    await flush()

    const successMsg = String(vi.mocked(ElMessage.success).mock.calls.at(-1)?.[0] || '')
    expect(successMsg).toContain('行业包已绑定为「工程机电」v1.0.0')
    expect(successMsg).toContain('更新 2 项')
    expect(successMsg).toContain('新增分类 3 个')
    expect(successMsg).toContain('保留客户已改 1 项')
    await vi.waitFor(() => expect(mocks.listCompanies).toHaveBeenCalled())
  })

  // 绑包弹窗选包后同样展开长预览，必须和开通弹窗一样限高滚动、可折叠。
  it('绑定/换包弹窗挂 resp-dialog 限高钩子，预览默认展开可收起', async () => {
    const w = await setup()
    const btn = rowOf(w, 2).findAll('button').find((b: any) => b.text().includes('绑定行业包'))!
    await btn.trigger('click')
    await flush()
    const dlg = dialogByTitle(w, '绑定行业包')!
    expect(dlg.classes()).toContain('resp-dialog')

    await dlg.find('select.el-select').setValue('engineering-electrical')
    await flush()
    expect((dlg.find('.preview-detail').attributes('style') || '').includes('display: none'), '绑包选包后默认展开').toBe(false)
    await dlg.find('.preview-toggle').trigger('click')
    await flush()
    expect((dlg.find('.preview-detail').attributes('style') || '').includes('display: none'), '绑包预览可收起').toBe(true)
  })

  it('换包：弹窗说明不删旧分类与案例，调 switch 并按计数提示', async () => {
    mocks.listCompanies.mockImplementation(async () =>
      paged([
        { ...companies[0], id: 1, industryPackCode: 'engineering-electrical', industryPackVersion: '1.0.0' },
      ])
    )
    vi.mocked(switchCompanyIndustryPack).mockResolvedValue({
      code: 0,
      data: {
        fromVersion: '1.0.0',
        toVersion: '1.0.0',
        applied: [{ field: 'achievementTitle', label: '业绩标题', from: '工程业绩', to: '交付案例' }],
        kept: [{ field: 'introTitle', label: '简介标题', from: '客户简介', to: '企业简介' }],
        addedCategories: ['经销商', '工程项目', '售后网点', '设备维保'],
        keptCategories: ['私人住宅'],
        disabledCategories: ['居住住宅', '政务办公'],
        filledCategoryIcons: [],
        appliedAt: '2026-12-15T10:00:00Z',
      },
    })
    const w = await setup()
    await rowOf(w, 1).findAll('button').find((b: any) => b.text().includes('换包'))!.trigger('click')
    await flush()
    const dlg = dialogByTitle(w, '更换行业包')!
    expect(dlg.text()).toContain('不删除已有分类与案例')
    expect(dlg.text()).toContain('旧分类与案例全部保留')
    expect(dlg.text()).toContain('默认停用旧包独有分类')
    expect(dlg.text()).toContain('当前：工程机电（engineering-electrical，1.0.0）')
    // 停用旧分类勾选默认开；专属选项只在换包出现
    const disableBox = dlg.find('.el-checkbox')
    expect(disableBox.exists()).toBe(true)
    expect(disableBox.attributes('data-checked')).toBe('true')

    await dlg.find('select.el-select').setValue('manufacturing-dealer')
    await flush()
    expect(dlg.text()).toContain('交付案例')
    expect(dlg.text()).toContain('经销商')

    await dlg.findAll('button').find((b: any) => b.text().includes('确认更换'))!.trigger('click')
    await vi.waitFor(() =>
      expect(switchCompanyIndustryPack).toHaveBeenCalledWith(1, 'manufacturing-dealer', true, [])
    )
    await flush()

    const successMsg = String(vi.mocked(ElMessage.success).mock.calls.at(-1)?.[0] || '')
    expect(successMsg).toContain('行业包已更换为「制造业经销商」v1.0.0')
    expect(successMsg).toContain('更新 1 项')
    expect(successMsg).toContain('新增分类 4 个')
    expect(successMsg).toContain('保留客户已改 1 项')
    expect(successMsg).toContain('保留客户删改分类 1 个')
    expect(successMsg).toContain('停用旧分类 2 个')
    await vi.waitFor(() => expect(mocks.listCompanies).toHaveBeenCalled())
  })

  it('换包：取消勾选「停用旧包独有分类」时传 false，文案不提示停用', async () => {
    mocks.listCompanies.mockImplementation(async () =>
      paged([
        { ...companies[0], id: 1, industryPackCode: 'engineering-electrical', industryPackVersion: '1.0.0' },
      ])
    )
    vi.mocked(switchCompanyIndustryPack).mockResolvedValue({
      code: 0,
      data: {
        fromVersion: '1.0.0',
        toVersion: '1.0.0',
        applied: [],
        kept: [],
        addedCategories: ['经销商'],
        keptCategories: [],
        disabledCategories: [],
        filledCategoryIcons: [],
        appliedAt: '2026-12-15T10:00:00Z',
      },
    })
    const w = await setup()
    await rowOf(w, 1).findAll('button').find((b: any) => b.text().includes('换包'))!.trigger('click')
    await flush()
    const dlg = dialogByTitle(w, '更换行业包')!
    await dlg.find('.el-checkbox').trigger('click')
    expect(dlg.find('.el-checkbox').attributes('data-checked')).toBe('false')
    await dlg.find('select.el-select').setValue('manufacturing-dealer')
    await flush()
    await dlg.findAll('button').find((b: any) => b.text().includes('确认更换'))!.trigger('click')
    await vi.waitFor(() =>
      expect(switchCompanyIndustryPack).toHaveBeenCalledWith(1, 'manufacturing-dealer', false, [])
    )
    await flush()
    const successMsg = String(vi.mocked(ElMessage.success).mock.calls.at(-1)?.[0] || '')
    expect(successMsg).toContain('行业包已更换为「制造业经销商」v1.0.0')
    expect(successMsg).not.toContain('停用旧分类')
  })

  it('未选择目标包直接点确认：不调用接口', async () => {
    mocks.listCompanies.mockImplementation(async () =>
      paged([{ ...companies[1], id: 2, industryPackCode: '', industryPackVersion: '' }])
    )
    const w = await setup()
    await rowOf(w, 2).findAll('button').find((b: any) => b.text().includes('绑定行业包'))!.trigger('click')
    await flush()
    const dlg = dialogByTitle(w, '绑定行业包')!
    await dlg.findAll('button').find((b: any) => b.text().trim() === '绑定')!.trigger('click')
    await flush()
    expect(bindCompanyIndustryPack).not.toHaveBeenCalled()
  })
  it('手机宽度下行业包列仍可见：未绑定可绑包、已绑定可换包', async () => {
    isPhoneRef.value = true
    mocks.listCompanies.mockImplementation(async () =>
      paged([
        { ...companies[0], id: 1, industryPackCode: 'engineering-electrical', industryPackVersion: '1.0.0' },
        { ...companies[1], id: 2, industryPackCode: '', industryPackVersion: '' },
      ])
    )
    const w = await setup()
    await vi.waitFor(() => expect(rowOf(w, 2)).toBeTruthy())
    expect(w.text()).toContain('行业包')
    expect(rowOf(w, 1).text()).toContain('换包')
    expect(rowOf(w, 2).text()).toContain('绑定行业包')
    // 入口可点：手机宽度也能打开换包弹窗
    await btnIn(rowOf(w, 1), '换包').trigger('click')
    await flush()
    expect(dialogByTitle(w, '更换行业包')).toBeTruthy()
  })
})

// 换包逐项冲突选择：目标包由下拉给出，选完先拉只读预览（switch-preview），把客户
// 改过的冲突项逐项摆出来、默认保留；确认时只把选了「采用新包」的字段作为 adoptFields
// 提交。钉住三件事：选包真拉预览、默认全保留、adopt 只带选中字段（后端还会再校验一次）。
describe('企业管理 · 换包冲突项逐项选择', () => {
  beforeEach(() => {
    resetAll()
    vi.mocked(previewCompanyPackSwitch).mockReset()
    vi.mocked(previewCompanyPackSwitch).mockResolvedValue({ code: 0, data: switchPreviewData() })
    vi.mocked(switchCompanyIndustryPack).mockReset()
    vi.mocked(switchCompanyIndustryPack).mockResolvedValue({ code: 0, data: applyResult() })
  })

  function switchPreviewData(extra: Record<string, any> = {}) {
    return {
      fromVersion: '1.0.0',
      toVersion: '1.0.0',
      applied: [{ field: 'achievementTitle', label: '业绩标题', from: '工程业绩', to: '交付案例' }],
      kept: [
        { field: 'introTitle', label: '简介标题', from: '客户自订简介', to: '企业简介' },
        { field: 'serviceTitle', label: '服务标题', from: '客户自订服务', to: '产品与代理' },
      ],
      addedCategories: ['经销商', '工程项目'],
      keptCategories: ['私人住宅'],
      filledCategoryIcons: [],
      ...extra,
    }
  }

  function applyResult(extra: Record<string, any> = {}) {
    return {
      fromVersion: '1.0.0',
      toVersion: '1.0.0',
      applied: [],
      kept: [],
      addedCategories: ['经销商'],
      keptCategories: [],
      disabledCategories: [],
      filledCategoryIcons: [],
      appliedAt: '2026-12-15T10:00:00Z',
      ...extra,
    }
  }

  async function openSwitchWithPreview() {
    mocks.listCompanies.mockImplementation(async () =>
      paged([{ ...companies[0], id: 1, industryPackCode: 'engineering-electrical', industryPackVersion: '1.0.0' }])
    )
    const w = await setup()
    await rowOf(w, 1).findAll('button').find((b: any) => b.text().includes('换包'))!.trigger('click')
    await flush()
    const dlg = dialogByTitle(w, '更换行业包')!
    await dlg.find('select.el-select').setValue('manufacturing-dealer')
    await vi.waitFor(() => expect(previewCompanyPackSwitch).toHaveBeenCalledWith(1, 'manufacturing-dealer'))
    await flush()
    return { w, dlg }
  }

  it('选目标包后拉只读预览：将更新 / 冲突项 / 新增分类都可见，此时不写库', async () => {
    const { dlg } = await openSwitchWithPreview()
    expect(switchCompanyIndustryPack).not.toHaveBeenCalled()
    const text = dlg.text()
    expect(text).toContain('从 v1.0.0 换到 v1.0.0 的影响')
    expect(text).toContain('将更新（客户没改过，采用新包默认）')
    expect(text).toContain('交付案例')
    expect(text).toContain('冲突项（客户已改，默认保留；可逐项采用新包）')
    expect(text).toContain('当前值「客户自订简介」')
    expect(text).toContain('新包默认「企业简介」')
    expect(text).toContain('新增分类（将补进企业分类）')
    expect(text).toContain('经销商')
    // 本次没有空封面分类要补，不占一行
    expect(text).not.toContain('补默认封面')
    // 两条冲突项各两个单选，默认全部「保留当前值」
    const radios = dlg.findAll('.el-radio')
    expect(radios.map((r: any) => r.attributes('data-value'))).toEqual(['keep', 'adopt', 'keep', 'adopt'])
    expect(radios[0].attributes('data-checked')).toBe('true')
    expect(radios[1].attributes('data-checked')).toBe('false')
    expect(radios[2].attributes('data-checked')).toBe('true')
    expect(radios[3].attributes('data-checked')).toBe('false')
  })

  it('已有空封面分类：预览展示将补默认封面，确认后成功文案按数提示', async () => {
    vi.mocked(previewCompanyPackSwitch).mockResolvedValue({
      code: 0,
      data: switchPreviewData({ filledCategoryIcons: ['门店'] }),
    })
    vi.mocked(switchCompanyIndustryPack).mockResolvedValue({
      code: 0,
      data: applyResult({ filledCategoryIcons: ['门店'] }),
    })
    const { dlg } = await openSwitchWithPreview()
    const text = dlg.text()
    expect(text).toContain('补默认封面（原封面为空的已有分类，客户已设图不覆盖）')
    expect(text).toContain('门店')

    await dlg.findAll('button').find((b: any) => b.text().includes('确认更换'))!.trigger('click')
    await vi.waitFor(() =>
      expect(switchCompanyIndustryPack).toHaveBeenCalledWith(1, 'manufacturing-dealer', true, [])
    )
    await flush()
    const successMsg = String(vi.mocked(ElMessage.success).mock.calls.at(-1)?.[0] || '')
    expect(successMsg).toContain('补默认封面 1 个')
  })

  it('默认全保留：确认换包时 adoptFields 为空，服务端保留全部冲突项', async () => {
    const { dlg } = await openSwitchWithPreview()
    await dlg.findAll('button').find((b: any) => b.text().includes('确认更换'))!.trigger('click')
    await vi.waitFor(() =>
      expect(switchCompanyIndustryPack).toHaveBeenCalledWith(1, 'manufacturing-dealer', true, [])
    )
  })

  it('冲突项逐项选「采用新包」：只把选中的字段作为 adoptFields 提交', async () => {
    const { dlg } = await openSwitchWithPreview()
    // 点第二条冲突项的「采用新包」，第一条保持保留
    const adopts = () => dlg.findAll('.el-radio').filter((r: any) => r.attributes('data-value') === 'adopt')
    await adopts()[1].trigger('click')
    await flush()
    expect(adopts()[1].attributes('data-checked')).toBe('true')
    expect(adopts()[0].attributes('data-checked')).toBe('false')

    await dlg.findAll('button').find((b: any) => b.text().includes('确认更换'))!.trigger('click')
    await vi.waitFor(() =>
      expect(switchCompanyIndustryPack).toHaveBeenCalledWith(1, 'manufacturing-dealer', true, ['serviceTitle'])
    )
  })

  it('关闭弹窗再换包：冲突项选择复位，不残留上一次的 adopt', async () => {
    const { w } = await openSwitchWithPreview()
    const firstAdopt = () =>
      dialogByTitle(w, '更换行业包')!
        .findAll('.el-radio')
        .filter((r: any) => r.attributes('data-value') === 'adopt')[0]
    await firstAdopt().trigger('click')
    await flush()
    expect(firstAdopt().attributes('data-checked')).toBe('true')

    await dialogByTitle(w, '更换行业包')!
      .findAll('.el-button')
      .find((b: any) => b.text() === '取消')!
      .trigger('click')
    await flush()
    expect(dialogByTitle(w, '更换行业包')).toBeFalsy()

    await rowOf(w, 1).findAll('button').find((b: any) => b.text().includes('换包'))!.trigger('click')
    await flush()
    const dlg2 = dialogByTitle(w, '更换行业包')!
    await dlg2.find('select.el-select').setValue('manufacturing-dealer')
    await vi.waitFor(() => expect(previewCompanyPackSwitch).toHaveBeenCalledTimes(2))
    await flush()
    const radios2 = dlg2.findAll('.el-radio')
    expect(radios2[0].attributes('data-checked')).toBe('true')
    expect(radios2[1].attributes('data-checked')).toBe('false')
    expect(switchCompanyIndustryPack).not.toHaveBeenCalled()
  })

  it('预览失败：不渲染冲突区块（后端已提示原因），不误导运营以为没有差异', async () => {
    vi.mocked(previewCompanyPackSwitch).mockRejectedValueOnce(new Error('目标包缺基线快照'))
    const { dlg } = await openSwitchWithPreview()
    expect(dlg.find('.switch-conflicts').exists()).toBe(false)
    expect(dlg.text()).not.toContain('冲突项（客户已改')
  })
})

// 行业包版本升级：列表标出 outdated；点「可升级」先拉只读预览弹窗（将更新 / 冲突项 /
// 新增分类），冲突项默认保留客户当前值、可逐项选择「采用新版本」；确认后才真正调
// 升级接口并把选中的字段作为 adoptFields 提交。不做的两件危险事：不确认就直接改
// 客户配置、以及默认不勾选时把「保留客户改项」当没发生。
describe('企业管理 · 行业包版本升级', () => {
  beforeEach(() => {
    resetAll()
    vi.mocked(previewCompanyIndustryPack).mockReset()
    vi.mocked(upgradeCompanyIndustryPack).mockReset()
    vi.mocked(previewCompanyIndustryPack).mockResolvedValue({ code: 0, data: previewData() })
  })

  function previewData(extra: Record<string, any> = {}) {
    return {
      fromVersion: '0.9.0',
      toVersion: '1.0.0',
      applied: [{ field: 'introTitle', label: '简介标题', from: '旧简介', to: '企业简介' }],
      kept: [{ field: 'achievementTitle', label: '业绩标题', from: '客户自订业绩', to: '工程业绩' }],
      addedCategories: ['私人住宅'],
      keptCategories: ['仓储物流'],
      filledCategoryIcons: [],
      ...extra,
    }
  }

  function outdatedRow(id = 1, extra: Record<string, any> = {}) {
    return {
      ...companies[0],
      id,
      industryPackCode: 'engineering-electrical',
      industryPackVersion: '0.9.0',
      industryPackOutdated: true,
      ...extra,
    }
  }

  async function openUpgradeDialog() {
    mocks.listCompanies.mockImplementation(async () => paged([outdatedRow(1)]))
    const w = await setup()
    const btn = rowOf(w, 1).findAll('button').find((b: any) => b.text().includes('可升级'))
    expect(btn, '过时行应有「可升级」入口').toBeTruthy()
    await btn!.trigger('click')
    await vi.waitFor(() => expect(previewCompanyIndustryPack).toHaveBeenCalledWith(1))
    await flush()
    return w
  }

  it('过时企业标出「可升级」，最新版本不显示', async () => {
    mocks.listCompanies.mockImplementation(async () =>
      paged([
        outdatedRow(1),
        {
          ...companies[1], id: 2,
          industryPackCode: 'engineering-electrical', industryPackVersion: '1.0.0', industryPackOutdated: false,
        },
      ])
    )
    const w = await setup()
    await vi.waitFor(() => expect(rowOf(w, 2)).toBeTruthy())
    expect(rowOf(w, 1).text()).toContain('可升级')
    expect(rowOf(w, 2).text()).not.toContain('可升级')
  })

  it('点可升级先拉预览弹窗：展示将更新 / 冲突项 / 新增分类 / 不复活分类，此时不调升级接口', async () => {
    const w = await openUpgradeDialog()
    // 只是预览：还没写库
    expect(upgradeCompanyIndustryPack).not.toHaveBeenCalled()

    const dlg = dialogByTitle(w, '升级行业包')
    expect(dlg, '应打开「升级行业包」预览弹窗').toBeTruthy()
    const text = dlg.text()
    expect(text).toContain('将把「甲方公司」的行业包从 v0.9.0 升级到 v1.0.0')
    // 将更新
    expect(text).toContain('将更新（采用新版本默认值）')
    expect(text).toContain('简介标题')
    expect(text).toContain('旧简介')
    expect(text).toContain('企业简介')
    // 冲突项：展示客户当前值与新版本默认值，默认选中「保留当前值」，可逐项切到「采用新版本」
    expect(text).toContain('冲突项（客户已改，默认保留当前值；可逐项选择）')
    expect(text).toContain('业绩标题')
    expect(text).toContain('当前值「客户自订业绩」')
    expect(text).toContain('新版本默认「工程业绩」')
    const radios = dlg.findAll('.el-radio')
    expect(radios.map((r: any) => r.attributes('data-value'))).toEqual(['keep', 'adopt'])
    expect(radios[0].attributes('data-checked')).toBe('true')
    expect(radios[1].attributes('data-checked')).toBe('false')
    // 分类
    expect(text).toContain('新增分类（将补进企业分类）')
    expect(text).toContain('私人住宅')
    expect(text).toContain('客户删改的分类（不复活）')
    expect(text).toContain('仓储物流')
    // 风险提示
    expect(text).toContain('不删除、不改名')
    expect(text).toContain('整体回滚')
    expect(text).toContain('冲突项不选时保留客户当前值')
  })

  it('弹窗点确认升级：调升级接口，提示结果、关闭弹窗并刷新列表', async () => {
    vi.mocked(upgradeCompanyIndustryPack).mockResolvedValue({
      code: 0,
      data: {
        fromVersion: '0.9.0',
        toVersion: '1.0.0',
        applied: [{ field: 'introTitle', label: '简介标题', from: '旧简介', to: '企业简介' }],
        kept: [{ field: 'achievementTitle', label: '业绩标题', from: '客户自订业绩', to: '工程业绩' }],
        addedCategories: ['私人住宅'],
        keptCategories: ['仓储物流'],
        disabledCategories: [],
        filledCategoryIcons: [],
        appliedAt: '2026-12-15T10:00:00Z',
      },
    })
    const w = await openUpgradeDialog()
    const dlg = dialogByTitle(w, '升级行业包')
    expect(dlg).toBeTruthy()

    ;(mocks.listCompanies as any).mockClear()
    await dlg.findAll('button.el-button').find((b: any) => b.text() === '确认升级')!.trigger('click')
    // 默认不动任何冲突项：不提交 adoptFields（空数组），服务端全部保留客户值
    await vi.waitFor(() => expect(upgradeCompanyIndustryPack).toHaveBeenCalledWith(1, []))
    await flush()

    const successMsg = String(vi.mocked(ElMessage.success).mock.calls.at(-1)?.[0] || '')
    expect(successMsg).toContain('v1.0.0')
    expect(successMsg).toContain('更新 1 项')
    expect(successMsg).toContain('保留客户已改 1 项')
    expect(successMsg).toContain('保留客户删改分类 1 个')

    // 成功后关闭弹窗并重新拉列表（让 outdated 标记消失）
    expect(dialogByTitle(w, '升级行业包')).toBeFalsy()
    await vi.waitFor(() => expect(mocks.listCompanies).toHaveBeenCalled())
  })

  it('补默认封面：升级预览展示待补分类，成功文案按数提示', async () => {
    vi.mocked(previewCompanyIndustryPack).mockResolvedValue({
      code: 0,
      data: previewData({ filledCategoryIcons: ['政务办公'] }),
    })
    vi.mocked(upgradeCompanyIndustryPack).mockResolvedValue({
      code: 0,
      data: {
        fromVersion: '0.9.0',
        toVersion: '1.0.0',
        applied: [],
        kept: [],
        addedCategories: ['私人住宅'],
        keptCategories: [],
        disabledCategories: [],
        filledCategoryIcons: ['政务办公'],
        appliedAt: '2026-12-15T10:00:00Z',
      },
    })
    const w = await openUpgradeDialog()
    const dlg = dialogByTitle(w, '升级行业包')!
    const text = dlg.text()
    expect(text).toContain('补默认封面（原封面为空的已有分类，客户已设图不覆盖）')
    expect(text).toContain('政务办公')

    await dlg.findAll('button.el-button').find((b: any) => b.text() === '确认升级')!.trigger('click')
    await vi.waitFor(() => expect(upgradeCompanyIndustryPack).toHaveBeenCalledWith(1, []))
    await flush()
    const successMsg = String(vi.mocked(ElMessage.success).mock.calls.at(-1)?.[0] || '')
    expect(successMsg).toContain('补默认封面 1 个')
  })

  it('弹窗点取消：不调用升级接口', async () => {
    const w = await openUpgradeDialog()
    const dlg = dialogByTitle(w, '升级行业包')
    await dlg.findAll('button.el-button').find((b: any) => b.text() === '取消')!.trigger('click')
    await flush()
    expect(dialogByTitle(w, '升级行业包')).toBeFalsy()
    expect(upgradeCompanyIndustryPack).not.toHaveBeenCalled()
  })

  it('预览失败：不打开升级弹窗，也不调用升级接口', async () => {
    vi.mocked(previewCompanyIndustryPack).mockRejectedValueOnce(new Error('该企业缺少上次应用行业包的基线快照'))
    mocks.listCompanies.mockImplementation(async () => paged([outdatedRow(1)]))
    const w = await setup()
    const btn = rowOf(w, 1).findAll('button').find((b: any) => b.text().includes('可升级'))!
    await btn.trigger('click')
    await flush()
    expect(previewCompanyIndustryPack).toHaveBeenCalledWith(1)
    expect(dialogByTitle(w, '升级行业包')).toBeFalsy()
    expect(upgradeCompanyIndustryPack).not.toHaveBeenCalled()
  })

  it('预览没有变更时明确显示空态，不残留上一家企业的预览', async () => {
    vi.mocked(previewCompanyIndustryPack).mockResolvedValue({
      code: 0,
      data: previewData({ applied: [], kept: [], addedCategories: [], keptCategories: [] }),
    })
    const w = await openUpgradeDialog()
    const dlg = dialogByTitle(w, '升级行业包')
    expect(dlg.text()).toContain('没有需要更新的项')
    expect(dlg.text()).toContain('没有冲突项')
    expect(dlg.text()).toContain('没有新增分类')
    // keptCategories 为空时整段不渲染（没有可说的信息就不占一行）
    expect(dlg.text()).not.toContain('客户删改的分类（不复活）')
  })

  it('冲突项选「采用新版本」：确认升级时把该字段作为 adoptFields 提交', async () => {
    vi.mocked(upgradeCompanyIndustryPack).mockResolvedValue({
      code: 0,
      data: {
        fromVersion: '0.9.0',
        toVersion: '1.0.0',
        applied: [
          { field: 'introTitle', label: '简介标题', from: '旧简介', to: '企业简介' },
          { field: 'achievementTitle', label: '业绩标题', from: '客户自订业绩', to: '工程业绩' },
        ],
        kept: [],
        addedCategories: ['私人住宅'],
        keptCategories: ['仓储物流'],
        disabledCategories: [],
        filledCategoryIcons: [],
        appliedAt: '2026-12-15T10:00:00Z',
      },
    })
    const w = await openUpgradeDialog()
    const radioOf = (value: string) =>
      dialogByTitle(w, '升级行业包')
        .findAll('.el-radio')
        .find((r: any) => r.attributes('data-value') === value)!
    await radioOf('adopt').trigger('click')
    await flush()
    expect(radioOf('adopt').attributes('data-checked')).toBe('true')
    await dialogByTitle(w, '升级行业包')
      .findAll('button.el-button')
      .find((b: any) => b.text() === '确认升级')!
      .trigger('click')
    await vi.waitFor(() => expect(upgradeCompanyIndustryPack).toHaveBeenCalledWith(1, ['achievementTitle']))
    await flush()
    const successMsg = String(vi.mocked(ElMessage.success).mock.calls.at(-1)?.[0] || '')
    expect(successMsg).toContain('更新 2 项')
    expect(successMsg).not.toContain('保留客户已改')
  })

  it('关闭弹窗再打开：冲突项选择复位为「保留当前值」', async () => {
    const w = await openUpgradeDialog()
    const radioOf = (value: string) =>
      dialogByTitle(w, '升级行业包')
        .findAll('.el-radio')
        .find((r: any) => r.attributes('data-value') === value)!
    await radioOf('adopt').trigger('click')
    await flush()
    expect(radioOf('adopt').attributes('data-checked')).toBe('true')

    await dialogByTitle(w, '升级行业包')
      .findAll('button.el-button')
      .find((b: any) => b.text() === '取消')!
      .trigger('click')
    await flush()
    expect(dialogByTitle(w, '升级行业包')).toBeFalsy()

    // 再次点「可升级」重新打开同一家：上一轮的选择不能残留
    await rowOf(w, 1).findAll('button').find((b: any) => b.text().includes('可升级'))!.trigger('click')
    await vi.waitFor(() => expect(previewCompanyIndustryPack).toHaveBeenCalledTimes(2))
    await flush()
    expect(radioOf('keep').attributes('data-checked')).toBe('true')
    expect(radioOf('adopt').attributes('data-checked')).toBe('false')
    expect(upgradeCompanyIndustryPack).not.toHaveBeenCalled()
  })
})

// 开通企业 · 行业包（P0）。
//
// 这里钉的是「界面上提交了什么」，不是后端怎么套包（那是 handler 包的用例）。
// 三件事一旦错就会静默出问题：
//   ① 选了包却仍把 seedCategories 传上去——后端会忽略它，但界面会同时显示两个
//      互相矛盾的分类选项，运营以为自己在选，其实没生效；
//   ② 退役包还能被选中——后端会拒绝，运营却要在提交后才知道；
//   ③ 不选包时把空串当包传上去——老后端不认识该字段，可能直接 400。
describe('企业管理 · 开通企业选行业包', () => {
  beforeEach(resetAll)

  async function openCreate() {
    const w = await setup()
    await w.findAll('button.el-button').find((b: any) => b.text().includes('开通企业'))!.trigger('click')
    await flush()
    return w
  }

  it('选了包：分类复选框收起（包自带分类），提交带 industryPackCode', async () => {
    const w = await openCreate()
    const dlg = w.find('.el-dialog')
    // 默认不选包：走内置八类模板，复选框在
    expect(dlg.find('.el-checkbox').exists()).toBe(true)

    const select = dlg.find('select.el-select')
    expect(select.exists(), '开通弹窗应有行业包选择器').toBe(true)
    await select.setValue('engineering-electrical')
    await flush()

    // 包路径下分类由包决定：留一个「勾了但没用」的控件比不显示更糟
    expect(dlg.find('.el-checkbox').exists()).toBe(false)
    // 预览要能看出包里的分类（数组顺序 = 小程序 Tab 顺序）
    expect(dlg.text()).toContain('居住住宅')
    expect(dlg.text()).toContain('医院、学校')
    // 预览要能看清包改了什么：板块标题 / 留资承诺 / 推荐图标（与行业包页同一份清单）
    expect(dlg.text()).toContain('工程业绩')
    expect(dlg.text()).toContain('获取工程报价')
    expect(dlg.text()).toContain('承诺联系：3 天内')
    expect(dlg.text()).toContain('配电')

    await dlg.findAll('input.el-input')[0].setValue('新公司')
    await dlg.findAll('.el-button').find((b: any) => b.text().includes('开通'))!.trigger('click')
    await flush()

    expect(mocks.createCompany).toHaveBeenCalledWith(
      expect.objectContaining({ name: '新公司', industryPackCode: 'engineering-electrical' })
    )
  })

  it('退役包不可选：选项上是 disabled，避免提交后才被后端拒绝', async () => {
    const w = await openCreate()
    const dlg = w.find('.el-dialog')
    const opts = dlg.findAll('option')
    const retired = opts.find((o: any) => o.text().includes('已退役包'))
    expect(retired, '退役包仍要列出来（运营要能看出它还在，只是不能选）').toBeTruthy()
    expect(retired!.attributes('disabled')).toBeDefined()
  })

  it('不选包：不把空串当包传上去，仍提交 seedCategories', async () => {
    const w = await openCreate()
    const dlg = w.find('.el-dialog')
    await dlg.findAll('input.el-input')[0].setValue('新公司')
    await dlg.findAll('.el-button').find((b: any) => b.text().includes('开通'))!.trigger('click')
    await flush()

    const payload = (mocks.createCompany as any).mock.calls.at(-1)[0]
    expect(payload.industryPackCode).toBeUndefined()
    expect(payload.seedCategories).toBe(true)
  })

  it('关掉弹窗再打开：包选择回到「不选」', async () => {
    const w = await openCreate()
    await w.find('.el-dialog select.el-select').setValue('engineering-electrical')
    await flush()
    await w.find('.el-dialog').findAll('.el-button').find((b: any) => b.text() === '取消')!.trigger('click')
    await flush()
    await w.findAll('button.el-button').find((b: any) => b.text().includes('开通企业'))!.trigger('click')
    await flush()

    expect((w.find('.el-dialog select.el-select').element as HTMLSelectElement).value).toBe('')
    expect(w.find('.el-dialog .el-checkbox').exists()).toBe(true)
  })

  // 选包后预览可折叠：默认展开让人看清改了什么，点一下收起，换包/重开复位。
  it('开通预览默认展开，可收起再展开，换包与重开都复位', async () => {
    const w = await openCreate()
    const dlg = dialogByTitle(w, '开通企业')!
    await dlg.find('select.el-select').setValue('engineering-electrical')
    await flush()

    const toggle = () => dlg.find('.preview-toggle')
    const detail = () => dlg.find('.preview-detail')
    // v-show 折叠的信号是 inline style；VTU 对 detached 节点的 isVisible() 判定不可靠
    const collapsed = () => (detail().attributes('style') || '').includes('display: none')
    expect(detail().exists(), '预览详情区应存在').toBe(true)
    expect(collapsed(), '选包后默认展开').toBe(false)
    expect(toggle().attributes('aria-expanded')).toBe('true')
    expect(toggle().text()).toContain('收起')

    await toggle().trigger('click')
    await flush()
    expect(collapsed(), '点一下应收起').toBe(true)
    expect(toggle().attributes('aria-expanded')).toBe('false')
    expect(toggle().text()).toContain('展开')

    await toggle().trigger('click')
    await flush()
    expect(collapsed()).toBe(false)

    // 收起后换包：新包默认展开，不能沿用上一包的收起态
    await toggle().trigger('click')
    await flush()
    expect(collapsed()).toBe(true)
    await dlg.find('select.el-select').setValue('manufacturing-dealer')
    await flush()
    expect(collapsed(), '换包后应恢复展开').toBe(false)

    // 收起后关窗重开：复位为展开
    await toggle().trigger('click')
    await flush()
    await dlg.findAll('.el-button').find((b: any) => b.text() === '取消')!.trigger('click')
    await flush()
    await w.findAll('button.el-button').find((b: any) => b.text().includes('开通企业'))!.trigger('click')
    await flush()
    await w.find('.el-dialog select.el-select').setValue('engineering-electrical')
    await flush()
    expect((dialogByTitle(w, '开通企业')!.find('.preview-detail').attributes('style') || '').includes('display: none'), '重开后应展开').toBe(false)
  })

  // 选包后预览展开会把弹窗顶出屏幕，底部「取消/开通」被裁掉。
  // resp-dialog 是全局已验证的限高+body滚动方案，开通弹窗必须挂上。
  it('开通弹窗挂 resp-dialog 限高钩子，底部按钮不被长内容挤出屏幕', async () => {
    const w = await openCreate()
    const dlg = dialogByTitle(w, '开通企业')!
    expect(dlg.classes()).toContain('resp-dialog')

    // 选包展开预览后仍是同一个挂了钩子的弹窗（不是换了节点）
    await dlg.find('select.el-select').setValue('engineering-electrical')
    await flush()
    expect(dialogByTitle(w, '开通企业')!.classes()).toContain('resp-dialog')
  })

  // 开通弹窗说明文案：条件句里塞动态数字会读出「选了包=0条分类」的反义。
  // 未选包 / 选包两种情况都不能出现这个误导数字。
  it('行业包说明不出现「0条分类骨架」的误导文案', async () => {
    const w = await openCreate()
    const dlg = w.find('.el-dialog')
    expect(dlg.text()).not.toContain('0条分类骨架')
    expect(dlg.text()).not.toContain('0 条分类骨架')
    expect(dlg.text()).toContain('一次性套上')

    await dlg.find('select.el-select').setValue('engineering-electrical')
    await flush()
    expect(dlg.text()).not.toContain('0条分类骨架')
    expect(dlg.text()).not.toContain('0 条分类骨架')
  })

  it('选包预览显示中文风格名/配色名/色块/浓度，不再有「需要高级版授权」死标签', async () => {
    const w = await openCreate()
    const dlg = w.find('.el-dialog')
    await dlg.find('select.el-select').setValue('engineering-electrical')
    await flush()

    expect(dlg.text()).toContain('紧凑信息')
    expect(dlg.text()).toContain('靛蓝')
    expect(dlg.text()).toContain('100%')
    expect(dlg.text()).not.toContain('brand-indigo') // 裸配色 id 不再直接示人
    expect(dlg.text()).not.toContain('需要高级版授权')
    const swatch = dlg.find('.pack-preview .color-swatch')
    expect(swatch.exists(), '预览外观行应有主色色块').toBe(true)
    expect((swatch.element as HTMLElement).style.backgroundColor).toBe('rgb(56, 66, 156)')
  })

  // 「内置八类分类」与「经典业绩 8 类」一名两称；且「不选=用内置八类」并非恒成立
  // （取消勾选后不选包就是 0 类）。下拉 placeholder 应只说不套包，不承诺分类。
  it('行业包下拉不再用「内置八类分类」，placeholder 不承诺分类', async () => {
    const w = await openCreate()
    const dlg = w.find('.el-dialog')
    const select = dlg.find('select.el-select')
    expect(select.attributes('placeholder')).toBe('不选 = 不套用行业包')
    expect(dlg.text()).not.toContain('内置八类分类')
  })

  // 480px 弹窗里企业简称/白标码的旧 placeholder 被截断，精简到能完整显示。
  it('企业简称与登录白标码 placeholder 已精简', async () => {
    const w = await openCreate()
    const inputs = w.find('.el-dialog').findAll('input.el-input')
    const shortName = inputs[1]
    const loginCode = inputs[2]
    expect(shortName.attributes('placeholder')).toBe('侧边栏品牌名，留空默认微传名片')
    expect(loginCode.attributes('placeholder')).toBe('选填，如 /langhui')
  })
})

describe('企业管理 · 平台超管重置企业管理员密码', () => {
  beforeEach(resetAll)

  // 企业管理员忘了密码时唯一的救济入口就是平台超管代重置（自己改密要原密码，
  // 库里只存哈希谁也读不回来）。这个动作的代价是**把对方当前会话全踢下线**，
  // 所以测试重点不是"接口调了没"，而是"确认框弹了没、新密码回显了没"。
  // 两个管理员：一个绑了微信、一个没绑。后台此前连「绑没绑」都看不见，
  // 企业管理员能不能用小程序免密审批全靠这两行的状态标签区分。
  const admins = [
    { id: 11, username: 'entadmin', createdAt: '2026-10-01T10:00:00', wechatBound: true, wxOpenidMasked: 'o****d-a' },
    { id: 12, username: 'unbound', createdAt: '2026-10-02T10:00:00', wechatBound: false, wxOpenidMasked: '' },
  ]

  async function openAdminsDialog(w: any) {
    mocks.listCompanyAdmins.mockImplementation(async () => ({ code: 0, data: admins }))
    await btnIn(rowOf(w, 1), '管理员').trigger('click')
    await flush()
    return dialogByTitle(w, '管理员管理')
  }

  it('管理员管理弹窗能看出谁绑了微信（窄表只露状态，掩码不进 DOM）', async () => {
    const w = await setup()
    const dlg = await openAdminsDialog(w)
    const cells = dlg!.findAll('.wx-bind-cell')
    expect(cells).toHaveLength(2)
    expect(cells[0].attributes('data-bound')).toBe('true')
    expect(cells[0].text()).toContain('已绑定')
    expect(cells[1].attributes('data-bound')).toBe('false')
    expect(cells[1].text()).toContain('未绑定')
    // 弹窗用 compact：掩码不渲染，避免 680px 弹窗里的表格被撑出横向滚动
    expect(cells[0].find('.wx-bind-mask').exists()).toBe(false)
    expect(dlg!.text()).not.toContain('o****d-a')
  })

  it('确认后调接口，回显新初始密码，并自动复制企业名/账号/密码/白标后台地址', async () => {
    mocks.resetCompanyAdminPassword.mockImplementation(async () => 'k7m2p9xq')
    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const w = await setup()

    const dlg = await openAdminsDialog(w)
    expect(mocks.listCompanyAdmins).toHaveBeenCalledWith(1)
    expect(dlg.text()).toContain('entadmin')

    await btnIn(rowOf(w, 11), '重置密码').trigger('click')
    await flush()

    // 会把对方踢下线，点之前必须确认过
    expect(ElMessageBox.confirm).toHaveBeenCalled()
    expect(mocks.resetCompanyAdminPassword).toHaveBeenCalledWith(1, 11)

    // 新密码只在这一次响应里出现，必须当场回显——关掉就看不到了
    const pwdDlg = dialogByTitle(w, '密码已重置')
    expect(pwdDlg).toBeTruthy()
    expect(pwdDlg!.text()).toContain('k7m2p9xq')
    expect(pwdDlg!.text()).toContain('entadmin')

    // 一次性密码的价值全在「当场能转交」：弹窗打开就自动复制整段交接信息
    expect(writeText).toHaveBeenCalledTimes(1)
    const copied = String(writeText.mock.calls[0][0])
    expect(copied).toContain('企业名称：甲方公司')
    expect(copied).toContain('管理员账号：entadmin')
    expect(copied).toContain('管理员密码：k7m2p9xq')
    // 客户管理员拿到密码还要知道从哪进：必须是带白标码的完整地址，别让人自己拼域名
    expect(copied).toContain(`后台地址：${window.location.origin}/jiufang`)
    // 顺序：企业名 → 后台地址 → 账号 → 密码，转交时一眼看清是谁、从哪进、用什么登
    expect(copied.indexOf('企业名称：')).toBeLessThan(copied.indexOf('后台地址：'))
    expect(copied.indexOf('后台地址：')).toBeLessThan(copied.indexOf('管理员账号：'))
    expect(pwdDlg!.text()).toContain('后台地址')
  })

  it('白标码未配置时交接文本回落到默认登录地址，不拼出空码链接', async () => {
    mocks.resetCompanyAdminPassword.mockImplementation(async () => 'p4b2n8wx')
    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    mocks.listCompanies.mockImplementation(async () =>
      paged([{ ...companies[0], id: 1, loginCode: '' }])
    )
    const w = await setup()
    await openAdminsDialog(w)

    await btnIn(rowOf(w, 11), '重置密码').trigger('click')
    await flush()

    expect(writeText).toHaveBeenCalledTimes(1)
    const copied = String(writeText.mock.calls[0][0])
    expect(copied).toContain(`后台地址：${window.location.origin}/login`)
    expect(copied).not.toContain('/jiufang')
    expect(copied).not.toContain(`${window.location.origin}//`)
  })

  it('剪贴板不可用时展示完整交接文本供手动复制，并提供重新复制按钮', async () => {
    mocks.resetCompanyAdminPassword.mockImplementation(async () => 'p4ssw0rd')
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    const w = await setup()
    await openAdminsDialog(w)

    await btnIn(rowOf(w, 11), '重置密码').trigger('click')
    await flush()

    const pwdDlg = dialogByTitle(w, '密码已重置')
    expect(pwdDlg!.text()).toContain('企业名称：甲方公司')
    expect(pwdDlg!.text()).toContain('管理员账号：entadmin')
    expect(pwdDlg!.text()).toContain('管理员密码：p4ssw0rd')
    expect(pwdDlg!.text()).toContain('请手动复制')

    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await btnIn(pwdDlg!, '重新复制').trigger('click')
    await flush()
    expect(writeText).toHaveBeenCalledTimes(1)
  })

  it('确认框点取消则不调接口（避免误点把人踢下线）', async () => {
    const w = await setup()
    await openAdminsDialog(w)

    // Element Plus 的 confirm 在用户取消时是 reject，捕获后应静默返回
    vi.mocked(ElMessageBox.confirm).mockImplementationOnce(async () => {
      throw new Error('cancel')
    })
    await btnIn(rowOf(w, 11), '重置密码').trigger('click')
    await flush()

    expect(mocks.resetCompanyAdminPassword).not.toHaveBeenCalled()
    expect(dialogByTitle(w, '密码已重置')).toBeUndefined()
  })
})

// 小程序接入方式（迁移 0087）：平台统一版企业不该长出凭据/版本按钮。
describe('企业管理 · 小程序接入方式', () => {
  beforeEach(resetAll)

  it('平台版：接入方式显示平台统一版，凭据/文件存储/版本收进更多', async () => {
    mocks.listCompanies.mockImplementation(async () =>
      paged([{ ...companies[0], id: 9, mpMode: 'platform', loginCode: '' }]),
    )
    const w = await setup()
    await vi.waitFor(() => expect(rowOf(w, 9)).toBeTruthy())
    const row = rowOf(w, 9)
    expect(row.text()).toContain('平台统一版')
    expect(btnIn(row, '凭据')).toBeUndefined()
    expect(btnIn(row, '文件存储')).toBeUndefined()
    expect(btnIn(row, '版本')).toBeUndefined()
    expect(btnIn(row, '更多')).toBeTruthy()
  })

  it('独立版：保留凭据/文件存储/版本直达入口，接入方式显示独立小程序', async () => {
    const w = await setup()
    await vi.waitFor(() => expect(rowOf(w, 1)).toBeTruthy())
    const row = rowOf(w, 1)
    expect(row.text()).toContain('独立小程序')
    expect(btnIn(row, '凭据')).toBeTruthy()
    expect(btnIn(row, '文件存储')).toBeTruthy()
    expect(btnIn(row, '版本')).toBeTruthy()
  })

  it('平台版「更多 → 升级为独立小程序」：显式切模式后打开凭据配置', async () => {
    mocks.listCompanies.mockImplementation(async () =>
      paged([{ ...companies[0], id: 9, mpMode: 'platform', loginCode: '' }]),
    )
    const w = await setup()
    await vi.waitFor(() => expect(rowOf(w, 9)).toBeTruthy())
    const row = rowOf(w, 9)
    const item = row.find('[data-command="upgrade"]')
    expect(item.exists()).toBe(true)
    await item.trigger('click')
    await flush()
    expect(mocks.setCompanyMPMode).toHaveBeenCalledWith(9, 'independent')
    expect(dialogByTitle(w, '小程序凭据')).toBeTruthy()
  })
})

describe('企业管理 · 状态筛选（服务端分页）', () => {
  it('选择「已停用」把 status 带进列表请求，切换只发一次；清空后回到全部', async () => {
    const w = await setup()
    mocks.listCompanies.mockClear()

    await w.find('select.el-select').setValue('disabled')
    await vi.waitFor(() =>
      expect(mocks.listCompanies).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'disabled', page: 1 })
      )
    )
    expect(mocks.listCompanies).toHaveBeenCalledTimes(1)
    await w.find('select.el-select').setValue('enabled')
    await vi.waitFor(() =>
      expect(mocks.listCompanies).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'enabled', page: 1 })
      )
    )
    expect(mocks.listCompanies).toHaveBeenCalledTimes(2)
  })
})

describe('企业管理 · 复合筛选（服务端分页）', () => {
  it('接入方式 / 授权 / 微信凭据 / 行业包各自带进请求且只发一次', async () => {
    const w = await setup()
    mocks.listCompanies.mockClear()
    const selects = () => w.findAll('.filter-bar select.filter-item')
    expect(selects(), '筛选栏应有 5 个下拉').toHaveLength(5)

    // 顺序：状态、接入方式、授权、微信凭据、行业包
    const cases: Array<[number, string, string]> = [
      [1, 'independent', 'mpMode'],
      [2, 'trial', 'license'],
      [3, 'false', 'wxConfigured'],
      [4, 'outdated', 'pack'],
    ]
    for (const [idx, value, key] of cases) {
      mocks.listCompanies.mockClear()
      await selects()[idx].setValue(value)
      await nextTick()
      expect(mocks.listCompanies, `${key} 应只触发一次请求`).toHaveBeenCalledTimes(1)
      expect(mocks.listCompanies).toHaveBeenCalledWith(
        expect.objectContaining({ [key]: value, page: 1 })
      )
    }
  })

  it('多个复合筛选可组合，清空后只去掉对应参数', async () => {
    const w = await setup()
    mocks.listCompanies.mockClear()
    const selects = () => w.findAll('.filter-bar select.filter-item')
    await selects()[1].setValue('independent')
    await nextTick()
    await selects()[2].setValue('active')
    await nextTick()
    await selects()[3].setValue('true')
    await nextTick()
    await selects()[4].setValue('bound')
    await nextTick()
    mocks.listCompanies.mockClear()
    await selects()[3].setValue('')
    await nextTick()
    const arg = mocks.listCompanies.mock.calls[0][0]
    expect(arg).toMatchObject({ mpMode: 'independent', license: 'active', pack: 'bound', page: 1 })
    expect(arg.wxConfigured).toBeUndefined()
  })

  it('筛选选项与列表列口径一致', async () => {
    const w = await setup()
    const selects = w.findAll('.filter-bar select.filter-item')
    const labels = (idx: number) => selects[idx].findAll('option').map((o: any) => o.text())
    expect(labels(1)).toContain('独立版')
    expect(labels(2)).toEqual(['未配置', '已过期', '试用中', '有效授权'])
    expect(labels(3)).toEqual(['已配齐', '未配齐'])
    expect(labels(4)).toEqual(['已绑定', '未绑定', '可升级'])
  })
})

describe('企业管理 · 文件存储恢复继承', () => {
  beforeEach(resetAll)

  it('恢复继承须先确认（说清会删绑定与回滚游标），取消不发请求，确认才调用接口', async () => {
    vi.mocked(bindingApi.listStorageBindings).mockResolvedValue({
      global: {}, companies: [{ tenantId: 1, storageProfileId: 5, deliveryProfileId: 0 }],
    } as any)
    const w = await setup()
    await vi.waitFor(() => expect(rowOf(w, 1)).toBeTruthy())
    await btnIn(rowOf(w, 1), '文件存储')!.trigger('click')
    await flush()
    const dlg = dialogByTitle(w, '文件存储')!
    const resetBtn = dlg.findAll('button').find((b: any) => b.text() === '恢复继承')!

    vi.mocked(ElMessageBox.confirm).mockRejectedValueOnce(new Error('cancel'))
    await resetBtn.trigger('click')
    await flush()
    expect(ElMessageBox.confirm).toHaveBeenCalledWith(
      expect.stringContaining('回滚游标会被删除'), '确认恢复继承',
      expect.objectContaining({ type: 'warning' }),
    )
    expect(bindingApi.resetCompanyBinding).not.toHaveBeenCalled()

    vi.mocked(ElMessageBox.confirm).mockResolvedValueOnce('confirm' as any)
    await resetBtn.trigger('click')
    await flush()
    expect(bindingApi.resetCompanyBinding).toHaveBeenCalledWith(1)
  })
})

describe('企业管理 · 管理员账号与密码规则前置校验', () => {
  async function openCreate() {
    const w = await setup()
    await w.findAll('button.el-button').find((b: any) => b.text().includes('开通企业'))!.trigger('click')
    await flush()
    return w.find('.el-dialog')
  }

  it('管理员账号与密码只填一个：端上拦住并提示，不发创建请求', async () => {
    const dlg = await openCreate()
    const inputs = dlg.findAll('input.el-input')
    await inputs[0].setValue('新公司')
    await inputs[3].setValue('entadmin')
    await dlg.findAll('.el-button').find((b: any) => b.text().includes('开通'))!.trigger('click')
    await flush()
    expect(ElMessage.warning).toHaveBeenCalledWith('管理员账号与密码需同时填写')
    expect(mocks.createCompany).not.toHaveBeenCalled()

    await inputs[3].setValue('')
    await inputs[4].setValue('Pass1234')
    await dlg.findAll('.el-button').find((b: any) => b.text().includes('开通'))!.trigger('click')
    await flush()
    expect(ElMessage.warning).toHaveBeenCalledWith('管理员账号与密码需同时填写')
    expect(mocks.createCompany).not.toHaveBeenCalled()
  })

  it('管理员密码超过 bcrypt 72 字节上限：端上拦住并提示', async () => {
    const dlg = await openCreate()
    const inputs = dlg.findAll('input.el-input')
    await inputs[0].setValue('新公司')
    await inputs[3].setValue('entadmin')
    // 25 个中文 = 75 字节，字符数却不到 72
    await inputs[4].setValue('密'.repeat(25))
    await dlg.findAll('.el-button').find((b: any) => b.text().includes('开通'))!.trigger('click')
    await flush()
    expect(ElMessage.warning).toHaveBeenCalledWith('管理员密码过长（最多 72 字节），请缩短')
    expect(mocks.createCompany).not.toHaveBeenCalled()

    await inputs[4].setValue('P'.repeat(72))
    await dlg.findAll('.el-button').find((b: any) => b.text().includes('开通'))!.trigger('click')
    await flush()
    expect(mocks.createCompany).toHaveBeenCalledWith(expect.objectContaining({
      name: '新公司', adminUsername: 'entadmin', adminPassword: 'P'.repeat(72),
    }))
  })
})
