import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { mount } from '@vue/test-utils'
import { mountOpts, flush, paged, rowOf, btnIn, dlgOf } from '@/test/elStubs'
import CompanyRegisterApply from './CompanyRegisterApply.vue'

// 企业注册审核页守门。
//
// 失败模式：
//   1. 「通过」会建企业 + 管理员 + 试用授权，成功后必须弹窗告知管理员账号（申请人
//      用自设密码登录，运营要把账号告诉他）。弹窗没弹 = 运营不知道开通结果。
//   2. 通过 / 驳回后必须就地刷新列表，否则按钮还在，能重复点第二下。
//   3. 驳回原因必填，空 / 纯空格不能提交。
//   4. 状态筛选要下沉到后端（status 参数），不能前端假装筛。

const mocks = vi.hoisted(() => ({
  listCompanyRegisters: vi.fn(),
  approveCompanyRegister: vi.fn(),
  rejectCompanyRegister: vi.fn(),
}))

vi.mock('@/api/companyRegister', () => mocks)
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('@element-plus/icons-vue', () => ({
  Refresh: { render: () => null },
  Search: { render: () => null },
}))
const isPhoneRef = vi.hoisted(() => ({ value: false }))
vi.mock('@/composables/useBreakpoint', async () => {
  const { ref } = await import('vue')
  return { useBreakpoint: () => ({ isPhone: ref(isPhoneRef.value) }) }
})

function rows() {
  return [
    {
      id: 11, companyName: '新星机电', shortName: '新星', contactName: '王五',
      phone: '13811110001', adminUsername: 'newstar', status: 'pending',
      rejectReason: '', createdAt: '2026-12-19T09:00:00+08:00',
    },
    {
      id: 12, companyName: '已通过企业', shortName: '已过', contactName: '赵六',
      phone: '13811110002', adminUsername: 'passed', status: 'approved',
      rejectReason: '', createdAt: '2026-12-18T09:00:00+08:00',
    },
  ]
}

const extraStubs = {
  ElSelect: {
    props: ['modelValue'],
    emits: ['update:modelValue', 'change'],
    template: '<select :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value); $emit(\'change\')"><slot /></select>',
  },
  ElOption: {
    props: ['value'],
    template: '<option :value="value"><slot /></option>',
  },
}

async function mountPage() {
  mocks.listCompanyRegisters.mockResolvedValue(paged(rows()))
  const w = mount(CompanyRegisterApply, {
    ...mountOpts,
    global: { ...(mountOpts as any).global, stubs: { ...((mountOpts as any).global?.stubs || {}), ...extraStubs } },
  })
  await flush()
  return w
}

describe('企业注册审核页', () => {
  beforeEach(() => {
    isPhoneRef.value = false
    vi.clearAllMocks()
    mocks.listCompanyRegisters.mockResolvedValue(paged(rows()))
    mocks.approveCompanyRegister.mockResolvedValue({ companyId: 101 })
    mocks.rejectCompanyRegister.mockResolvedValue({})
  })

  it('挂载即拉列表，通过走建企业接口并弹出管理员账号', async () => {
    const w = await mountPage()
    expect(mocks.listCompanyRegisters).toHaveBeenCalled()
    const row = rowOf(w as any, 11)
    expect(row).toBeTruthy()
    const btn = btnIn(row, '通过')
    expect(btn).toBeTruthy()

    await btn.trigger('click')
    await flush()
    expect(mocks.approveCompanyRegister).toHaveBeenCalledWith(11)
    const dlg = dlgOf(w as any, '已通过并开通')
    expect(dlg).toBeTruthy()
    expect(dlg!.text()).toContain('newstar')
    // 通过后就地刷新
    expect(mocks.listCompanyRegisters).toHaveBeenCalledTimes(2)
  })

  it('已处理行只显示已处理，没有通过/驳回按钮', async () => {
    const w = await mountPage()
    const row = rowOf(w as any, 12)
    expect(row).toBeTruthy()
    expect(btnIn(row, '通过')).toBeFalsy()
    expect(btnIn(row, '驳回')).toBeFalsy()
  })

  it('驳回必填：空理由不调接口', async () => {
    const w = await mountPage()
    const row = rowOf(w as any, 11)
    await btnIn(row, '驳回').trigger('click')
    await flush()
    const dlg = dlgOf(w as any, '驳回注册申请')
    expect(dlg).toBeTruthy()
    const confirm = dlg!.findAll('button').find((b: any) => b.text().includes('确定驳回'))
    expect(confirm).toBeTruthy()
    expect((confirm!.element as HTMLButtonElement).disabled).toBe(true)
    expect(mocks.rejectCompanyRegister).not.toHaveBeenCalled()
  })

  it('状态筛选下沉到后端 status 参数', async () => {
    const w = await mountPage()
    const sel = w.find('select')
    expect(sel.exists()).toBe(true)
    await sel.setValue('pending')
    await sel.trigger('change')
    await flush()
    const lastCall = mocks.listCompanyRegisters.mock.calls.at(-1)?.[0]
    expect(lastCall?.status).toBe('pending')
  })

  it('手机端收掉次要列，只留企业名称/手机号/状态/操作，审核动作不被挤出屏幕', async () => {
    const desk = await mountPage()
    expect(desk.findAll('.el-table-row')[0].findAll('.el-table-column')).toHaveLength(9)

    isPhoneRef.value = true
    const phone = await mountPage()
    const cells = phone.findAll('.el-table-row')[0].findAll('.el-table-column')
    expect(cells.map((c) => c.attributes('data-prop'))).toEqual([
      'companyName', 'phone', undefined, undefined,
    ])
    expect(cells[2].text()).toContain('待审核')
    expect(cells[3].text()).toContain('通过')
  })

  it('源码守门：五个次要列必须按 isPhone 收，不许写死全量', () => {
    const src = readFileSync('src/views/platform/CompanyRegisterApply.vue', 'utf8')
    expect(src).toContain("import { useBreakpoint } from '@/composables/useBreakpoint'")
    for (const label of ['提交时间', '简称', '联系人', '管理员账号', '驳回原因']) {
      expect(src, `${label} 列在手机上没收掉`).toMatch(
        new RegExp(`<el-table-column[^>]*label="${label}"[^>]*v-if="!isPhone"`),
      )
    }
  })
})
