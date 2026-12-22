// 员工管理 / 绑定管理两个子页的手机端防误点布局守门（2026-12-22 用户反馈）。
//
// 用户的痛点很具体：卡片底部按钮全平铺、视觉权重相同，破坏性操作（停用、重置密码、
// 解绑）和高频低危操作挤在一起，375px 屏上极易误点。设计原则延续首页重构：
//   ① 高频低危操作直接露出、触控区放大；
//   ② 高危低频操作收进二级入口，必须多一步明确选择 + 二次确认；
//   ③ 确认信息要带身份核对（类型 / 企业 / 掩码 openid），不能只给一个名字。
//
// 关键兼容：既有 admin_workbench.spec.ts 直接调 onToggle / onReset / onUnbind，
// 所以本次只改「触发入口 + 视觉分层」，保留这些方法名和 bindtap="onUnbind"。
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

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  wxStub = installWx().wx
  installApp({ myStaffId: 0 })
  mocks.adminRequest.mockReset()
  mocks.adminRequest.mockResolvedValue({ code: 0, data: [], total: 0 })
  mocks.hasAdminToken.mockReset()
  mocks.hasAdminToken.mockReturnValue(true)
})

async function loadEmployees() {
  await import('../pages/admin/employees/employees')
  return makeInstance(capturedPage())
}

async function loadBindings() {
  await import('../pages/admin/bindings/bindings')
  return makeInstance(capturedPage())
}

describe('员工管理：操作分层，高危收口', () => {
  it('卡片主操作区只放改资料 / 功能授权，停用与重置不再平铺', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/employees/employees.wxml'), 'utf-8')
    const start = wxml.indexOf('class="aem-actions aem-actions-primary"')
    const end = wxml.indexOf('class="aem-actions aem-actions-sub"')
    expect(start, '找不到主操作区 aem-actions-primary').toBeGreaterThan(-1)
    expect(end, '找不到二级入口区 aem-actions-sub').toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const primary = wxml.slice(start, end)
    expect(primary).toContain('bindtap="onEditTap"')
    expect(primary).toContain('bindtap="onEntriesTap"')
    // 这两个高危动作必须离开卡片首屏，收进「账号操作」
    expect(primary).not.toContain('bindtap="onToggle"')
    expect(primary).not.toContain('bindtap="onReset"')
  })

  it('账号操作用 action sheet，选中后仍走原二次确认方法', async () => {
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0, data: [{ staffId: 12, name: '张三', status: 'enabled' }], total: 1,
    })
    const p = await loadEmployees()
    p.onShow()
    await flush()

    const toggle = vi.fn()
    const reset = vi.fn()
    p.onToggle = toggle
    p.onReset = reset
    const evt = { currentTarget: { dataset: { id: 12 } } }

    wxStub.showActionSheet = vi.fn((o: any) => o.success({ tapIndex: 0 }))
    p.onMoreTap(evt)
    expect(wxStub.showActionSheet).toHaveBeenCalledWith(expect.objectContaining({
      itemList: expect.arrayContaining(['停用员工', '重置密码']),
    }))
    expect(toggle).toHaveBeenCalledWith(evt)

    wxStub.showActionSheet = vi.fn((o: any) => o.success({ tapIndex: 1 }))
    p.onMoreTap(evt)
    expect(reset).toHaveBeenCalledWith(evt)
  })

  it('主操作等宽放大、二级入口与主操作之间有分隔线', () => {
    const css = readFileSync(resolve(HERE, '../pages/admin/employees/employees.wxss'), 'utf-8')
    const primary = css.match(/\.aem-actions-primary \.aem-btn\s*\{([^}]*)\}/)
    expect(primary, '主操作按钮规则不见了').toBeTruthy()
    expect(primary![1]).toContain('flex: 1')
    expect(primary![1]).toContain('font-size: 26rpx')
    const sub = css.match(/\.aem-actions-sub\s*\{([^}]*)\}/)
    expect(sub, '二级入口规则不见了').toBeTruthy()
    expect(sub![1]).toContain('border-top')
  })
})

describe('绑定管理：解绑按钮不刺眼、确认带身份核对', () => {
  it('确认弹窗带类型 / 企业 / 掩码 openid，不只显示一个名字', async () => {
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0,
      data: [{ kind: 'admin', id: 1, name: '周老板', companyName: '朗汇', wxOpenidMasked: 'oX***abcd', wechatBound: true }],
      total: 1,
    })
    const p = await loadBindings()
    p.onShow()
    await flush()
    wxStub.showModal = vi.fn((o: any) => o && o.success && o.success({ confirm: false }))
    p.onUnbind({
      currentTarget: {
        dataset: { kind: 'admin', id: 1, name: '周老板', company: '朗汇', masked: 'oX***abcd' },
      },
    })
    expect(wxStub.showModal).toHaveBeenCalled()
    const content = wxStub.showModal.mock.calls[0][0].content as string
    expect(content).toContain('周老板')
    expect(content).toContain('管理员')
    expect(content).toContain('朗汇')
    expect(content).toContain('oX***abcd')
    // 身份逐行列，别再糊成一整段；后果另起一段，核对时一眼看清
    expect(content).toContain('即将解绑以下微信：\n')
    expect(content).toContain('姓名：周老板')
    expect(content).toContain('类型：管理员')
    expect(content).toContain('企业：朗汇')
    expect(content).toContain('微信标识：oX***abcd')
    expect(content).toContain('\n\n解绑后需用账号密码重新登录并绑定微信。')
  })

  it('按钮文案明确，dataset 带核对字段；既有 onUnbind 绑定不变', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/bindings/bindings.wxml'), 'utf-8')
    expect(wxml).toContain('bindtap="onUnbind"')
    expect(wxml).toContain('wx:if="{{item.wechatBound}}"')
    expect(wxml).toContain('解绑此微信')
    expect(wxml).toContain('data-company="{{item.companyName}}"')
    expect(wxml).toContain('data-masked="{{item.wxOpenidMasked}}"')
  })

  it('解绑按钮用柔和危险色、触控区放大，且与上方信息有分隔线', () => {
    const css = readFileSync(resolve(HERE, '../pages/admin/bindings/bindings.wxss'), 'utf-8')
    const btn = css.match(/\.abd-btn\s*\{([^}]*)\}/)
    expect(btn, '解绑按钮规则不见了').toBeTruthy()
    expect(btn![1]).not.toContain('#c0392b')
    expect(btn![1]).not.toContain('#e6b0aa')
    expect(btn![1]).toContain('font-size: 26rpx')
    expect(btn![1]).toMatch(/min-width:\s*200rpx/)
    const actions = css.match(/\.abd-actions\s*\{([^}]*)\}/)
    expect(actions).toBeTruthy()
    expect(actions![1]).toContain('border-top')
  })
})

describe('员工管理：高危入口要看得见，重置密码一键转交', () => {
  it('二级入口是明确可辨的按钮，文案直说里面有什么', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/employees/employees.wxml'), 'utf-8')
    expect(wxml, '二级入口还是一行淡字，用户发现不了').not.toContain('aem-more-link')
    expect(wxml).toContain('class="aem-btn aem-btn-sub"')
    expect(wxml).toContain('bindtap="onMoreTap"')
    const sub = wxml.slice(wxml.indexOf('class="aem-actions aem-actions-sub"'))
    expect(sub).toContain('停用')
    expect(sub).toContain('重置密码')
    const css = readFileSync(resolve(HERE, '../pages/admin/employees/employees.wxss'), 'utf-8')
    const btn = css.match(/\.aem-btn-sub\s*\{([^}]*)\}/)
    expect(btn, '二级按钮样式不见了').toBeTruthy()
    expect(btn![1]).toContain('border: 2rpx')
    expect(btn![1]).toContain('font-size: 26rpx')
    expect(btn![1]).toMatch(/min-width:\s*240rpx/)
  })

  it('重置密码后自动复制登录账号与初始密码，弹窗提示可直接粘贴转交', async () => {
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0, data: [{ staffId: 12, name: '张三', phone: '13900000001', status: 'enabled' }], total: 1,
    })
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, initialPassword: 'Abc12345' })
    const p = await loadEmployees()
    p.onShow()
    await flush()
    await p.resetPassword(12)

    expect(wxStub.setClipboardData).toHaveBeenCalled()
    const copied = wxStub.setClipboardData.mock.calls[0][0].data as string
    expect(copied).toContain('员工编号：12')
    expect(copied).toContain('登录账号：13900000001')
    expect(copied).toContain('初始密码：Abc12345')
    // 统一交接口径会补上姓名与改密提示，但三项关键字段顺序不变：
    // 编号 → 登录账号 → 初始密码（姓名插在编号之后，是给员工看的上下文）。
    expect(copied).toMatch(/员工编号：12\n(?:[^\n]*\n)*登录账号：13900000001\n初始密码：Abc12345/)
    expect(copied).toContain('姓名：张三')
    // 「已复制」是给管理员的操作提示，不该跟着剪贴板一起发给员工
    expect(copied).not.toContain('已复制到剪贴板')
    const modal = wxStub.showModal.mock.calls[0][0]
    expect(modal.title).toContain('已复制')
    expect(modal.content).toContain('Abc12345')
    expect(modal.content).toContain('\n\n已复制到剪贴板')
    expect((modal.content as string).split('\n').length).toBeGreaterThan(4)
  })

  it('剪贴板被拒时仍弹窗展示密码，不能让管理员拿不到密码', async () => {
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0, data: [{ staffId: 12, name: '张三', status: 'enabled' }], total: 1,
    })
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, initialPassword: 'Abc12345' })
    wxStub.setClipboardData = vi.fn((o: any) => o && o.fail && o.fail({}))
    const p = await loadEmployees()
    p.onShow()
    await flush()
    await p.resetPassword(12)

    expect(wxStub.showModal).toHaveBeenCalled()
    const modal = wxStub.showModal.mock.calls[0][0]
    expect(modal.content).toContain('Abc12345')
    expect(modal.content).toContain('员工编号：12\n')
    expect(modal.content).not.toContain('已复制到剪贴板')
    expect(modal.title).not.toContain('已复制')
  })
})
