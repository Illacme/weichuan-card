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

  describe('备用手机号交互与申请开通页一致', () => {
    it('默认收起，点主手机号右侧「+ 备用手机号」展开后可填写并随创建提交', async () => {
      mocks.adminRequest.mockImplementation(async (m: string, path: string, body?: any) => {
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
      expect(p.data.showCreatePhone2).toBe(false)

      p.onToggleCreatePhone2()
      expect(p.data.showCreatePhone2).toBe(true)
      p.onCreateInput({ currentTarget: { dataset: { field: 'phone2' } }, detail: { value: '13900000009' } })
      fillCreate(p)
      await p.onCreateSave()
      await flush()

      const post = mocks.adminRequest.mock.calls.filter(
        (c: any[]) => c[0] === 'POST' && c[1] === '/api/admin/employees'
      )[0]
      expect(post[2].phone2).toBe('13900000009')
    })

    it('收起时清空已填备用号并同步解除离开确认，避免暗数据', async () => {
      const p = await load()
      p.onShow()
      await flush()
      p.onCreateTap()
      p.onToggleCreatePhone2()
      p.onCreateInput({ currentTarget: { dataset: { field: 'phone2' } }, detail: { value: '13900000009' } })
      expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalledTimes(1)

      p.onToggleCreatePhone2()
      expect(p.data.showCreatePhone2).toBe(false)
      expect(p.data.createForm.phone2).toBe('')
      expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()
    })

    it('取消与创建成功后复位展开态，下次新增仍是单手机号', async () => {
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
      p.onToggleCreatePhone2()
      p.onCreateCancel()
      expect(p.data.showCreatePhone2).toBe(false)

      p.onCreateTap()
      expect(p.data.showCreatePhone2).toBe(false)
      p.onToggleCreatePhone2()
      fillCreate(p)
      await p.onCreateSave()
      await flush()
      expect(p.data.showCreatePhone2).toBe(false)
    })

    it('WXML 用「+ 备用手机号」按钮与 × 收起行，不再常驻备用手机标签行', () => {
      const wxml = readFileSync(resolve(HERE, '../pages/admin/employees/employees.wxml'), 'utf-8')
      const open = readFileSync(resolve(HERE, '../pages/apply/open/open.wxml'), 'utf-8')
      const createAt = wxml.indexOf('<!-- 新增员工')
      const createBlock = wxml.slice(createAt, wxml.indexOf('<!-- 五项授权'))
      expect(createBlock).toContain('bindtap="onToggleCreatePhone2"')
      expect(createBlock).toContain('class="add-sub"')
      expect(createBlock).toContain('class="add-sub-plus"')
      expect(createBlock).toContain('class="add-sub-text">备用手机号')
      expect(createBlock).toMatch(/wx:if="\{\{showCreatePhone2\}\}"/)
      expect(createBlock).toMatch(/class="del-sub"[^>]*bindtap="onToggleCreatePhone2"/)
      expect(createBlock).toContain('class="del-sub-x">×')
      // 「+ 备用手机号」按钮出现在主手机号行内，而不是单独一行
      const phoneAt = createBlock.indexOf('data-field="phone"')
      const addAt = createBlock.indexOf('class="add-sub"')
      expect(addAt).toBeGreaterThan(phoneAt)
      expect(createBlock.slice(phoneAt, addAt)).not.toContain('</view>')
      // 常驻的「备用手机」标签行已移除；展开行与申请开通页同样用空 label 对齐
      expect(createBlock).not.toContain('>备用手机<')
      expect(createBlock).not.toContain('aem-edit-label">备用手机')
      for (const token of ['add-sub-plus', 'add-sub-text', 'del-sub-x', '备用手机号']) {
        expect(open, `申请开通页缺少 ${token}，说明两端口径不一致`).toContain(token)
      }
    })
  })

  describe('创建按钮文案与悬浮置顶工具栏', () => {
    it('创建按钮只写「创建账号」，自动复制仍在后台完成', () => {
      const wxml = readFileSync(resolve(HERE, '../pages/admin/employees/employees.wxml'), 'utf-8')
      expect(wxml).toContain('>创建账号<')
      expect(wxml).not.toContain('创建并复制账号')
    })

    it('顶部工具栏悬浮置顶且带等高占位，上滑时仍可点新增员工', () => {
      const wxml = readFileSync(resolve(HERE, '../pages/admin/employees/employees.wxml'), 'utf-8')
      const wxss = readFileSync(resolve(HERE, '../pages/admin/employees/employees.wxss'), 'utf-8')
      const tabs = wxss.match(/\.aem-tabs\s*\{([^}]*)\}/)
      expect(tabs, '缺少 .aem-tabs 样式').toBeTruthy()
      expect(tabs![1]).toMatch(/position:\s*fixed/)
      expect(tabs![1]).toMatch(/top:\s*0/)
      expect(tabs![1]).toMatch(/z-index:\s*\d+/)
      expect(tabs![1]).toMatch(/backdrop-filter:\s*blur/)
      expect(wxss).toMatch(/\.aem-tabs-holder\s*\{[^}]*height:\s*\d+rpx/)
      // 占位块紧跟工具栏，且新增按钮仍在工具栏中
      expect(wxml).toMatch(/class="aem-tabs"[\s\S]*?bindtap="onCreateTap"[\s\S]*?class="aem-tabs-holder"/)
      // 弹窗层级必须高于悬浮工具栏，否则工具栏会盖在遮罩与表单之上
      const maskZ = Number((wxss.match(/\.aem-mask\s*\{[^}]*z-index:\s*(\d+)/) || [])[1])
      const dialogZ = Number((wxss.match(/\.aem-dialog\s*\{[^}]*z-index:\s*(\d+)/) || [])[1])
      const tabsZ = Number((tabs![1].match(/z-index:\s*(\d+)/) || [])[1])
      expect(maskZ).toBeGreaterThan(tabsZ)
      expect(dialogZ).toBeGreaterThan(tabsZ)
    })
  })
})
