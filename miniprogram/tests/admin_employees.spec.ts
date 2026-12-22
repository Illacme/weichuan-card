// 小程序管理员端「新增员工」与一次性账号交接（P1）。
//
// 后端 POST /api/admin/employees 已回 staffId + initialPassword；之前手机端刻意
// 把新增留给 PC，但管理员在现场给员工建号后没法把密码安全转交。本批补齐新增表单，
// 并把「编号 / 姓名 / 登录账号 / 初始密码 / 首次登录改密」统一成一次自动复制。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  installPageCapture,
  capturedPage,
  makeInstance,
  installWx,
  installApp,
  flush,
} from './helpers/harness'

const mocks = vi.hoisted(() => ({
  adminRequest: vi.fn(async (_m: string, _p: string, _d?: any, _s?: any): Promise<any> => ({})),
  hasAdminToken: vi.fn(() => true),
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  hasAdminToken: mocks.hasAdminToken,
}))
vi.mock('../utils/adminEntry', () => ({ LOGIN_PAGE: '/pages/admin/login/login' }))

const HERE = dirname(fileURLToPath(import.meta.url))
let wxStub: any

const ROW = {
  staffId: 7, name: '张三', phone: '13800000001', title: '工程师',
  landline: '021-11111111', phone2: '', email: '', avatar: '', status: 'enabled',
}

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  wxStub = installWx().wx
  wxStub.setClipboardData = vi.fn((o: any) => o && o.success && o.success({}))
  wxStub.enableAlertBeforeUnload = vi.fn()
  wxStub.disableAlertBeforeUnload = vi.fn()
  installApp({ myStaffId: 0 })
  mocks.adminRequest.mockReset()
  mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
    if (m === 'GET' && path === '/api/admin/employees') {
      return { code: 0, data: [ROW], total: 1 }
    }
    return { code: 0 }
  })
  mocks.hasAdminToken.mockReset()
  mocks.hasAdminToken.mockReturnValue(true)
})

async function load() {
  await import('../pages/admin/employees/employees')
  return makeInstance(capturedPage())
}

function fillCreate(p: any) {
  p.onCreateInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '赵六' } })
  p.onCreateInput({ currentTarget: { dataset: { field: 'phone' } }, detail: { value: '13600000004' } })
  p.onCreateInput({ currentTarget: { dataset: { field: 'title' } }, detail: { value: '售后' } })
}

describe('管理员端新增员工', () => {
  it('列表页有新增入口，点开表单先为空', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onCreateTap()
    expect(p.data.createVisible).toBe(true)
    expect(p.data.createForm).toEqual({
      name: '', phone: '', phone2: '', email: '', title: '', landline: '',
    })
  })

  it('姓名或手机为空只提示，不发 POST', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onCreateTap()
    await p.onCreateSave()
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '姓名与手机不能为空' }))
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[0] === 'POST' && c[1] === '/api/admin/employees')).toBe(false)

    p.onCreateInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '赵六' } })
    await p.onCreateSave()
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[0] === 'POST')).toBe(false)
  })

  it('创建成功后自动复制完整交接文本，并刷新列表', async () => {
    mocks.adminRequest.mockImplementation(async (m: string, path: string, body?: any) => {
      if (m === 'GET' && path === '/api/admin/employees') {
        return { code: 0, data: [ROW, { ...ROW, staffId: 99, name: '赵六', phone: '13600000004' }], total: 2 }
      }
      if (m === 'POST' && path === '/api/admin/employees') {
        return { code: 0, staffId: 99, initialPassword: 'init123' }
      }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onCreateTap()
    fillCreate(p)
    await p.onCreateSave()
    await flush()

    const post = mocks.adminRequest.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/admin/employees'
    )[0]
    expect(post, '没有发出创建请求').toBeTruthy()
    expect(post[2]).toEqual({
      name: '赵六', phone: '13600000004', phone2: '', email: '', title: '售后', landline: '', avatar: '',
    })
    expect(wxStub.setClipboardData).toHaveBeenCalledTimes(1)
    const copied = wxStub.setClipboardData.mock.calls[0][0].data as string
    expect(copied).toContain('员工编号：99')
    expect(copied).toContain('姓名：赵六')
    expect(copied).toContain('登录账号：13600000004')
    expect(copied).toContain('初始密码：init123')
    expect(copied).toContain('首次登录后请修改密码')
    expect(p.data.createVisible).toBe(false)
    expect(p.data.list).toHaveLength(2)
  })

  it('剪贴板被拒时弹窗仍展示完整账号信息，不让管理员丢掉一次性密码', async () => {
    wxStub.setClipboardData = vi.fn((o: any) => o && o.fail && o.fail({}))
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'POST' && path === '/api/admin/employees') {
        return { code: 0, staffId: 99, initialPassword: 'init123' }
      }
      if (m === 'GET' && path === '/api/admin/employees') return { code: 0, data: [ROW], total: 1 }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onCreateTap()
    fillCreate(p)
    await p.onCreateSave()
    await flush()

    const fallback = wxStub.showModal.mock.calls.find((c: any[]) => String(c[0].content || '').includes('init123'))
    expect(fallback, '失败降级弹窗必须带密码').toBeTruthy()
    expect(String(fallback[0].content)).toContain('姓名：赵六')
  })

  it('未登录、登录过期都跳登录页，401 时不留草稿', async () => {
    mocks.hasAdminToken.mockReturnValue(false)
    const p = await load()
    p.onShow()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })

    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'POST' && path === '/api/admin/employees') return { code: 401, msg: '登录已过期' }
      if (m === 'GET' && path === '/api/admin/employees') return { code: 0, data: [ROW], total: 1 }
      return { code: 0 }
    })
    const p2 = await load()
    p2.onShow()
    await flush()
    p2.onCreateTap()
    fillCreate(p2)
    await p2.onCreateSave()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
    expect(wxStub.setClipboardData).not.toHaveBeenCalled()
  })

  it('新增表单改动后启用离开确认，取消后关闭', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onCreateTap()
    expect(wxStub.enableAlertBeforeUnload).not.toHaveBeenCalled()
    fillCreate(p)
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalledTimes(1)
    wxStub.disableAlertBeforeUnload.mockClear()
    p.onCreateCancel()
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()
    expect(p.data.createVisible).toBe(false)
  })

  it('WXML 露出新增入口与六项字段，创建保存按钮存在', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/employees/employees.wxml'), 'utf-8')
    expect(wxml).toContain('bindtap="onCreateTap"')
    expect(wxml).toContain('bindtap="onCreateSave"')
    expect(wxml).toContain('bindtap="onCreateCancel"')
    for (const field of ['name', 'phone', 'phone2', 'email', 'title', 'landline']) {
      expect(wxml, `缺少字段 ${field}`).toContain(`data-field="${field}"`)
    }
  })
})
