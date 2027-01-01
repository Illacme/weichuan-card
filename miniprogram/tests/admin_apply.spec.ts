// 小程序端「企业审核」页：身份兜底、列表、通过/驳回、错误态。
//
// 这条链路的价值是「管理员在手机上两下点完」，所以测试要钉住的是那些会让管理员
// 「看到空列表以为没活」「点了没反应」「通过后拿不到初始密码」的分支。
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
  adminRequest: vi.fn(async (_m: string, _p: string, _d?: any): Promise<any> => ({})),
  saveAdminAuth: vi.fn(() => true),
  hasAdminToken: vi.fn(() => false),
  clearAdminAuth: vi.fn(),
  wxLoginCode: vi.fn(async () => 'code-1'),
  companyId: 7,
  endAdminSession: vi.fn(),
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  saveAdminAuth: mocks.saveAdminAuth,
  hasAdminToken: mocks.hasAdminToken,
  clearAdminAuth: mocks.clearAdminAuth,
}))
vi.mock('../utils/wechat', () => ({ wxLoginCode: mocks.wxLoginCode }))
vi.mock('../utils/tenant', () => ({ getCompanyId: () => mocks.companyId }))
vi.mock('../utils/adminEntry', () => ({
  LOGIN_PAGE: '/pages/admin/login/login',
  endAdminSession: mocks.endAdminSession,
}))

// 列表 GET 现在传第 4 参 signal（写操作仍不传）。signal 是运行时对象，
// 只钉形状，不钉具体实例。
const SIGNAL = expect.objectContaining({ aborted: expect.any(Boolean) })

const HERE = dirname(fileURLToPath(import.meta.url))

let wxStub: any
let storage: Map<string, any>

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  const installed = installWx()
  wxStub = installed.wx
  storage = installed.storage
  installApp({ myStaffId: 0 })
  // showModal 默认按「用户点了确定」应答；需要验证取消的用例自行覆写
  wxStub.showModal = vi.fn((o: any) => o && o.success && o.success({ confirm: true }))
  mocks.adminRequest.mockClear()
  mocks.adminRequest.mockResolvedValue({ code: 0, data: [], total: 0, page: 1, size: 20 })
  mocks.saveAdminAuth.mockClear()
  mocks.saveAdminAuth.mockReturnValue(true)
  mocks.hasAdminToken.mockReset()
  mocks.hasAdminToken.mockReturnValue(false)
  mocks.clearAdminAuth.mockClear()
  mocks.endAdminSession.mockClear()
  mocks.wxLoginCode.mockClear()
  mocks.wxLoginCode.mockResolvedValue('code-1')
  mocks.companyId = 7
})

async function page() {
  await import('../pages/admin/apply/apply')
  return makeInstance(capturedPage())
}

describe('身份兜底', () => {
  it('已有 adminToken：置 ready 后直接拉列表，不再走微信登录', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: [{ id: 1, name: '张三', status: 'pending', createdAt: '2026-11-06T10:00:00+08:00' }], total: 1 })
    const p = await page()
    p.onShow()
    await flush()

    expect(p.data.ready).toBe(true)
    expect(mocks.wxLoginCode).not.toHaveBeenCalled()
    expect(mocks.adminRequest).toHaveBeenCalledWith('GET', '/api/admin/apply/open', { page: 1, size: 20, status: 'pending' }, SIGNAL)
    expect(p.data.list).toHaveLength(1)
  })

  it('工作台「修改审核」入口带 tab=modify：首屏直接进名片修改队列', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    const p = await page()
    p.onLoad({ tab: 'modify' })
    p.onShow()
    await flush()

    expect(p.data.tab).toBe('modify')
    expect(mocks.adminRequest).toHaveBeenCalledWith(
      'GET', '/api/admin/apply/modify', { page: 1, size: 20, status: 'pending' }, SIGNAL
    )
    expect(mocks.adminRequest).not.toHaveBeenCalledWith(
      'GET', '/api/admin/apply/open', expect.anything(), expect.anything()
    )
  })

  it('工作台「审核管理」入口带 tab=open：首屏仍是开通队列', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    const p = await page()
    p.onLoad({ tab: 'open' })
    p.onShow()
    await flush()

    expect(p.data.tab).toBe('open')
    expect(mocks.adminRequest).toHaveBeenCalledWith(
      'GET', '/api/admin/apply/open', { page: 1, size: 20, status: 'pending' }, SIGNAL
    )
  })

  it('无令牌：当帧就回登录页，零请求、ready 保持 false（不再先闪一下待处理列表）', async () => {
    const p = await page()
    p.onShow()
    await flush()

    expect(p.data.ready).toBe(false)
    expect(p.data.list).toHaveLength(0)
    expect(mocks.adminRequest).not.toHaveBeenCalled()
    expect(mocks.wxLoginCode).not.toHaveBeenCalled()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })

  it('审核页绝不消费微信登录响应：静默免密只在入口 adminEntry 发生', async () => {
    // 即便把后端响应改成「登录成功」，本页也不该发登录请求、不该存令牌
    mocks.adminRequest.mockResolvedValue({ code: 0, token: 'tk-1', refreshToken: 'rt-1' })
    const p = await page()
    p.onShow()
    await flush()

    expect(mocks.adminRequest).not.toHaveBeenCalled()
    expect(mocks.saveAdminAuth).not.toHaveBeenCalled()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })

  it('退出管理员登录走 endAdminSession（连绑定标记一起清），不是只清令牌', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    const p = await page()
    p.onShow()
    await flush()

    await p.onLogout()
    expect(mocks.endAdminSession).toHaveBeenCalled()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })

  it('列表返回 401：清令牌并跳登录页，而不是停在空列表', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockResolvedValue({ code: 401, msg: '登录失效' })
    const p = await page()
    p.onShow()
    await flush()

    expect(mocks.clearAdminAuth).toHaveBeenCalled()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })
})

describe('列表与筛选', () => {
  it('开通申请卡片：时间被格式化，联系方式进 lines', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0,
      total: 1,
      data: [{ id: 9, name: '李四', phone: '13800000000', email: 'l@a.com', title: '销售', status: 'pending', createdAt: '2026-11-06T09:05:00' }],
    })
    const p = await page()
    p.onShow()
    await flush()

    const row = p.data.list[0]
    expect(row.name).toBe('李四')
    expect(row.time).toBe('2026-11-06 09:05')
    expect(row.lines).toEqual(['手机：13800000000', '邮箱：l@a.com', '职位：销售'])
    expect(row.statusText).toBe('待审核')
    expect(row.pending).toBe(true)
  })

  // 上一条刻意用「不带时区偏移」的 ISO：解析与渲染都走设备本地时间，本机与 CI 一致。
  // 写成 2026-11-06T09:05:00+08:00 时，同一时刻在 UTC 的 runner 上会渲染成 01:05
  //（fmtTime 用 getHours 等本地方法，这是对的——手机本来就是 +08:00），
  // 断言写死钟点就等于要求 CI 也运行在 +08:00。
  it('带时区偏移的时间只保证格式正确，不把原始 ISO 原样透出', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0,
      total: 1,
      data: [{ id: 10, name: '赵六', status: 'pending', createdAt: '2026-11-06T09:05:00+08:00' }],
    })
    const p = await page()
    p.onShow()
    await flush()

    // 具体钟点取决于运行时区，所以只钉格式：这段代码的价值是「ISO 进、YYYY-MM-DD HH:mm 出」，
    // 而不是某个时区下的特定数字。
    expect(p.data.list[0].time).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  })

  it('修改申请卡片：snapshot 解析成可读行，头像不摊开对象键', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    const p = await page()
    p.setData({ tab: 'modify' })
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0,
      total: 1,
      data: [{
        id: 3, staffId: 12, status: 'pending', createdAt: '2026-11-06T08:00:00+08:00',
        snapshot: JSON.stringify({ name: '王五', phone: '', avatar: 'uploads/a.jpg' }),
      }],
    })
    p.onShow()
    await flush()

    const row = p.data.list[0]
    expect(row.name).toBe('员工编号 12')
    expect(row.lines).toContain('姓名：王五')
    expect(row.lines).toContain('手机：（清空）')
    // 后端没给 avatarChanged（旧响应 / 引用非法）→ 按未更换显示，不渲染预览图
    expect(row.lines).toContain('头像：未更换')
    expect(row.avatarUrl).toBe('')
    expect(row.avatarChanged).toBe(false)
  })

  it('切页签 / 切筛选都会重置到第一页并带对参数', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockResolvedValue({ code: 0, data: [], total: 0 })
    const p = await page()

    p.onTabChange({ currentTarget: { dataset: { tab: 'modify' } } })
    await flush()
    expect(mocks.adminRequest).toHaveBeenLastCalledWith('GET', '/api/admin/apply/modify', { page: 1, size: 20, status: 'pending' }, SIGNAL)

    p.onStatusChange({ currentTarget: { dataset: { status: 'all' } } })
    await flush()
    expect(mocks.adminRequest).toHaveBeenLastCalledWith('GET', '/api/admin/apply/modify', { page: 1, size: 20 }, SIGNAL)
  })

  it('加载更多按 total 判定是否还有下一页', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, total: 3, data: [{ id: 1, status: 'pending' }, { id: 2, status: 'pending' }] })
    const p = await page()
    p.onShow()
    await flush()
    expect(p.data.hasMore).toBe(true)

    mocks.adminRequest.mockResolvedValueOnce({ code: 0, total: 3, data: [{ id: 3, status: 'pending' }] })
    p.onReachBottom()
    await flush()
    expect(p.data.list).toHaveLength(3)
    expect(p.data.hasMore).toBe(false)
  })

  it('快速切筛选时旧响应后回来，也不盖掉新结果（真正测竞态承诺）', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    let resolveOld: (v: any) => void = () => {}
    const oldResp = new Promise<any>((r) => { resolveOld = r })
    mocks.adminRequest
      .mockReturnValueOnce(oldResp as any)
      .mockResolvedValueOnce({ code: 0, total: 1, data: [{ id: 2, name: '新结果·王', status: 'pending' }] })

    const p = await page()
    p.onShow()
    await flush()
    p.onStatusChange({ currentTarget: { dataset: { status: 'all' } } })
    await flush()
    expect(p.data.list[0].name).toBe('新结果·王')

    // 第一轮慢响应此刻才回来：没有 guard 会把新结果盖成「旧结果·李」。
    resolveOld({ code: 0, total: 1, data: [{ id: 1, name: '旧结果·李', status: 'pending' }] })
    await flush()
    expect(p.data.list).toHaveLength(1)
    expect(p.data.list[0].name).toBe('新结果·王')
    expect(p.data.error).toBe('')
    expect(p.data.loading).toBe(false)
  })

  it('接口失败落到可重试的错误态，而不是空列表', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockResolvedValueOnce({ code: 1, msg: '加载失败' })
    const p = await page()
    p.onShow()
    await flush()
    expect(p.data.error).toBe('加载失败')
    expect(p.data.list).toHaveLength(0)

    mocks.adminRequest.mockResolvedValueOnce({ code: 0, total: 1, data: [{ id: 1, status: 'pending' }] })
    p.onRetry()
    await flush()
    expect(p.data.error).toBe('')
    expect(p.data.list).toHaveLength(1)
  })
})

describe('审批动作', () => {
  it('通过开通申请：确认后调 approve，并把员工编号与初始密码弹给管理员', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (path === '/api/admin/apply/open/9/approve') {
        return { code: 0, staffId: 1024, initialPassword: 'pwd-888' }
      }
      return { code: 0, data: [], total: 0 }
    })
    const p = await page()
    p.onShow()
    await flush()
    wxStub.showModal.mockClear()

    await p.onApprove({ currentTarget: { dataset: { id: 9 } } })
    await flush()

    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/apply/open/9/approve')
    const created = wxStub.showModal.mock.calls.find((c: any[]) => String(c[0].title).indexOf('已通过') === 0)
    expect(created, '必须把初始密码展示出来，否则审核人没法把账号交给员工').toBeTruthy()
    expect(String(created[0].content)).toContain('1024')
    expect(String(created[0].content)).toContain('pwd-888')
  })

  // 通过后产生的账号信息是一次性凭据：管理员要在手机上直接转交给员工，
  // 不能靠逐字抄。复用员工管理页「重置密码」的口径：自动复制整段 + 失败降级弹窗。
  it('通过开通申请：自动复制编号/姓名/登录账号/初始密码，弹窗说明已复制', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (path === '/api/admin/apply/open') {
        return { code: 0, total: 1, data: [{ id: 9, name: '张三', phone: '13800000001', status: 'pending' }] }
      }
      if (path === '/api/admin/apply/open/9/approve') return { code: 0, staffId: 1024, initialPassword: 'pwd-888' }
      return { code: 0, data: [], total: 0 }
    })
    const p = await page()
    p.onShow()
    await flush()
    wxStub.setClipboardData = vi.fn((o: any) => o && o.success && o.success({}))
    wxStub.showModal.mockClear()

    await p.onApprove({ currentTarget: { dataset: { id: 9 } } })
    await flush()

    expect(wxStub.setClipboardData).toHaveBeenCalledTimes(1)
    const copied = wxStub.setClipboardData.mock.calls[0][0].data as string
    expect(copied).toContain('员工编号：1024')
    expect(copied).toContain('姓名：张三')
    expect(copied).toContain('登录账号：13800000001')
    expect(copied).toContain('初始密码：pwd-888')
    expect(copied).toContain('首次登录后请修改密码')
    expect(copied.split('\n').length).toBeGreaterThan(4)
    const created = wxStub.showModal.mock.calls.find((c: any[]) => String(c[0].title).indexOf('已通过') === 0)
    expect(created, '结果弹窗必须还在').toBeTruthy()
    expect(String(created[0].content)).toContain('已复制')
    expect(String(created[0].content)).toContain('pwd-888')
  })

  it('剪贴板被拒：仍弹窗展示完整账号信息，不让管理员丢掉一次性密码', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (path === '/api/admin/apply/open') {
        return { code: 0, total: 1, data: [{ id: 9, name: '张三', phone: '13800000001', status: 'pending' }] }
      }
      if (path === '/api/admin/apply/open/9/approve') return { code: 0, staffId: 1024, initialPassword: 'pwd-888' }
      return { code: 0, data: [], total: 0 }
    })
    const p = await page()
    p.onShow()
    await flush()
    // 隐私接口被拒：fail 回调必须仍能拿到密码
    wxStub.setClipboardData = vi.fn((o: any) => o && o.fail && o.fail({}))
    wxStub.showModal.mockClear()

    await p.onApprove({ currentTarget: { dataset: { id: 9 } } })
    await flush()

    const created = wxStub.showModal.mock.calls.find((c: any[]) => String(c[0].title).indexOf('已通过') === 0)
    expect(created, '复制失败也不能没有结果弹窗').toBeTruthy()
    expect(String(created[0].content)).toContain('员工编号：1024')
    expect(String(created[0].content)).toContain('初始密码：pwd-888')
    expect(String(created[0].content)).not.toContain('已复制到剪贴板')
  })

  it('申请人没填手机时不复制出 undefined 账号', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (path === '/api/admin/apply/open') {
        return { code: 0, total: 1, data: [{ id: 9, name: '张三', status: 'pending' }] }
      }
      if (path === '/api/admin/apply/open/9/approve') return { code: 0, staffId: 1024, initialPassword: 'pwd-888' }
      return { code: 0, data: [], total: 0 }
    })
    const p = await page()
    p.onShow()
    await flush()
    wxStub.setClipboardData = vi.fn((o: any) => o && o.success && o.success({}))

    await p.onApprove({ currentTarget: { dataset: { id: 9 } } })
    await flush()

    const copied = wxStub.setClipboardData.mock.calls[0][0].data as string
    expect(copied).not.toContain('undefined')
    expect(copied).not.toContain('登录账号：')
    expect(copied).toContain('初始密码：pwd-888')
  })

  it('名片修改申请通过不复制账号信息（没有新账号）', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (path === '/api/admin/apply/modify') return { code: 0, data: [], total: 0 }
      if (path === '/api/admin/apply/modify/9/approve') return { code: 0 }
      return { code: 0, data: [], total: 0 }
    })
    const p = await page()
    p.onLoad({ tab: 'modify' })
    p.onShow()
    await flush()
    wxStub.setClipboardData = vi.fn()

    await p.onApprove({ currentTarget: { dataset: { id: 9 } } })
    await flush()

    expect(wxStub.setClipboardData).not.toHaveBeenCalled()
  })

  it('取消确认就不发请求（通过是不可逆动作）', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    const p = await page()
    p.onShow()
    await flush()
    mocks.adminRequest.mockClear()
    wxStub.showModal = vi.fn((o: any) => o && o.success && o.success({ confirm: false }))

    await p.onApprove({ currentTarget: { dataset: { id: 9 } } })
    await flush()
    expect(mocks.adminRequest).not.toHaveBeenCalled()
  })

  it('驳回带理由：理由原样进请求体，成功后关弹窗并刷新', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockResolvedValue({ code: 0, data: [], total: 0 })
    const p = await page()
    p.onShow()
    await flush()

    p.onRejectTap({ currentTarget: { dataset: { id: 5 } } })
    expect(p.data.rejectVisible).toBe(true)
    p.onRejectInput({ detail: { value: '  照片不符合要求  ' } })
    await p.onRejectConfirm()
    await flush()

    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/apply/open/5/reject', { reason: '照片不符合要求' })
    expect(p.data.rejectVisible).toBe(false)
  })

  it('驳回失败时保留弹窗与理由，管理员不用重新输入', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    const p = await page()
    p.setData({ tab: 'modify' })
    p.onShow()
    await flush()

    p.onRejectTap({ currentTarget: { dataset: { id: 7 } } })
    p.onRejectInput({ detail: { value: '资料与工牌不符' } })
    mocks.adminRequest.mockResolvedValueOnce({ code: 1, msg: '未找到或已处理' })
    await p.onRejectConfirm()
    await flush()

    expect(p.data.rejectVisible).toBe(true)
    expect(p.data.rejectReason).toBe('资料与工牌不符')
  })
})

describe('驳回理由快捷模板', () => {
  it('常用理由常量存在：4 条短标签 + 长文案，「其他」为空让用户自填', async () => {
    const mod: any = await import('../pages/admin/apply/apply')
    const templates = mod.REJECT_TEMPLATES
    expect(Array.isArray(templates)).toBe(true)
    expect(templates).toHaveLength(4)
    expect(templates.map((t: any) => t.label)).toEqual(['资料不完整', '信息有误', '重复申请', '其他'])
    expect(templates[0].text).toContain('资料不完整')
    expect(templates[1].text).toContain('信息有误')
    expect(templates[2].text).toContain('重复申请')
    expect(templates[3].text).toBe('')
  })

  it('点选模板把长文案填入理由输入框', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    const p = await page()
    p.onShow()
    await flush()
    p.onRejectTap({ currentTarget: { dataset: { id: 5 } } })

    p.onRejectTemplateTap({ currentTarget: { dataset: { index: 0 } } })
    expect(p.data.rejectReason).toContain('资料不完整')
  })

  it('点「其他」清空理由，避免把「其他」两字发给申请人', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    const p = await page()
    p.onShow()
    await flush()
    p.onRejectTap({ currentTarget: { dataset: { id: 5 } } })
    p.onRejectInput({ detail: { value: '先写一段' } })

    p.onRejectTemplateTap({ currentTarget: { dataset: { index: 3 } } })
    expect(p.data.rejectReason).toBe('')
  })

  it('模板填入后仍可手动覆盖编辑', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    const p = await page()
    p.onShow()
    await flush()
    p.onRejectTap({ currentTarget: { dataset: { id: 5 } } })
    p.onRejectTemplateTap({ currentTarget: { dataset: { index: 0 } } })

    p.onRejectInput({ detail: { value: '我手动改的文案' } })
    expect(p.data.rejectReason).toBe('我手动改的文案')
  })

  it('越界 index 不写入理由', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    const p = await page()
    p.onShow()
    await flush()
    p.onRejectTap({ currentTarget: { dataset: { id: 5 } } })

    p.onRejectTemplateTap({ currentTarget: { dataset: { index: 99 } } })
    expect(p.data.rejectReason).toBe('')
  })

  it('模板填入后确认驳回：文案仍只走 reason 字段，不多发字段', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: [], total: 0 })
    const p = await page()
    p.onShow()
    await flush()
    mocks.adminRequest.mockClear()

    p.onRejectTap({ currentTarget: { dataset: { id: 5 } } })
    p.onRejectTemplateTap({ currentTarget: { dataset: { index: 1 } } })
    await p.onRejectConfirm()
    await flush()

    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/apply/open/5/reject', {
      reason: expect.stringContaining('信息有误'),
    })
  })
})

describe('名片修改头像预览', () => {
  const MOD_ROW = {
    id: 9,
    staffId: 4,
    status: 'pending',
    createdAt: '2027-01-01T07:38:00+08:00',
    snapshot: JSON.stringify({ avatar: 't/7/avatar/abc.jpg', name: '笑忘书' }),
    avatarUrl: '/uploads/t/7/avatar/abc.jpg',
    avatarChanged: true,
  }

  it('decorateModify 把后端解析出的 avatarUrl 拼成端上可访问的绝对 URL', async () => {
    const mod: any = await import('../pages/admin/apply/apply')
    const view = mod.decorateModify(MOD_ROW)
    expect(view.avatarUrl).toContain('/uploads/t/7/avatar/abc.jpg')
    expect(view.avatarUrl.startsWith('https://') || view.avatarUrl.startsWith('http://')).toBe(true)
    expect(view.lines).toContain('头像：更换为新头像')
    expect(view.avatarChanged).toBe(true)
    expect(view.lines.some((l: string) => l.includes('t/7/avatar'))).toBe(false,
      '裸键路径绝不摊进文字行')
  })

  it('avatarChanged=false（存量全量快照，头像没换）：显示「未更换」，不渲染预览图', async () => {
    const mod: any = await import('../pages/admin/apply/apply')
    const view = mod.decorateModify({ ...MOD_ROW, avatarChanged: false })
    expect(view.lines).toContain('头像：未更换')
    expect(view.avatarUrl).toBe('')
    expect(view.avatarChanged).toBe(false)
  })

  it('后端没给 avatarUrl（旧快照 / 引用非法）时退回纯文字，avatarUrl 为空串', async () => {
    const mod: any = await import('../pages/admin/apply/apply')
    const view = mod.decorateModify({ ...MOD_ROW, avatarUrl: '' })
    expect(view.avatarUrl).toBe('')
    expect(view.lines).toContain('头像：更换为新头像')
  })

  it('列表链路落到卡片：avatarUrl 拼成绝对 URL；点预览调 wx.previewImage；裂图清空该行', async () => {
    mocks.hasAdminToken.mockReturnValue(true)
    // 首次 onShow 走 open 队列，切到 modify 页签后本行经 decorateModify 生成卡片
    mocks.adminRequest.mockResolvedValue({ code: 0, data: [MOD_ROW], total: 1, page: 1, size: 20 })
    const p = await page()
    p.onShow()
    await flush()
    p.onTabChange({ currentTarget: { dataset: { tab: 'modify' } } })
    await flush()

    expect(p.data.list[0].avatarUrl).toContain('/uploads/t/7/avatar/abc.jpg')
    expect(p.data.list[0].avatarUrl.startsWith('https://')).toBe(true)

    wxStub.previewImage = vi.fn()
    p.onPreviewAvatar({ currentTarget: { dataset: { url: p.data.list[0].avatarUrl } } })
    expect(wxStub.previewImage).toHaveBeenCalledTimes(1)
    expect(wxStub.previewImage.mock.calls[0][0].urls[0]).toContain('/uploads/t/7/avatar/abc.jpg')

    // harness 的 setData 是 Object.assign 最小子集，不解析 'list[0].x' 路径键
    // （与 img_fallback.spec 同口径）：这里钉住路径更新调用本身
    const spy = vi.spyOn(p, 'setData')
    p.onAvatarErr({ currentTarget: { dataset: { idx: 0 } } })
    expect(spy).toHaveBeenCalledWith({ 'list[0].avatarUrl': '' })
  })
})

describe('静态守门', () => {
  const appJSON = JSON.parse(readFileSync(resolve(HERE, '../app.json'), 'utf8'))
  const applyTS = code(readFileSync(resolve(HERE, '../pages/admin/apply/apply.ts'), 'utf8'))
  const applyWXML = readFileSync(resolve(HERE, '../pages/admin/apply/apply.wxml'), 'utf8').replace(/<!--[\s\S]*?-->/g, '')
  const loginTS = code(readFileSync(resolve(HERE, '../pages/admin/login/login.ts'), 'utf8'))
  const meWXML = readFileSync(resolve(HERE, '../pages/employee/me/me.wxml'), 'utf8')

  // 源码守门先剥注释：注释里留有「旧版曾经在这里 POST xxx」的追溯说明，
  // 不剥就会把解释性文字误判成现存实现。
  function code(src: string): string {
    return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  }

  it('两个新页面已注册，且默认入口没被改动', () => {
    expect(appJSON.pages).toContain('pages/admin/login/login')
    expect(appJSON.pages).toContain('pages/admin/apply/apply')
    // 0114 语义收口：独立版裸启动落点是企业门户页（原名片墙已降级为员工内部页）
    expect(appJSON.entryPagePath).toBe('pages/company-card/company-card')
  })

  it('审核页用管理员通道，绝不混用员工 request（否则带的是 empToken，每条都 403）', () => {
    expect(applyTS).toContain("from '../../../utils/adminRequest'")
    // 员工 request 模块只允许取 assetUrl（纯 URL 拼接，不发请求，与 admin/home、
    // admin/content 同模式）；request() 调用本身绝不能出现。
    expect(applyTS).not.toMatch(/import\s*\{[^}]*\brequest\b[^}]*\}\s*from '\.\.\/\.\.\/\.\.\/utils\/request'/)
    expect(applyTS).toContain("import { assetUrl } from '../../../utils/request'")
    expect(applyTS).not.toMatch(/\brequest\s*[<(]/)
    expect(applyTS).toContain("'/api/admin/apply/'")
    // 自动微信免密是限流误伤的根因，只能存在于 utils/adminEntry.ts
    expect(applyTS).not.toContain('/api/admin/login/wechat')
    expect(applyTS).not.toContain('wxLoginCode')
  })

  it('连续重查接竞态守门，写操作仍不接（取消提交会造成假失败）', () => {
    expect(applyTS).toContain('latestGuard')
    expect(applyTS).toContain('isCurrent(')
    expect(applyTS).toContain('isSuperseded(')
    expect(applyTS).toContain("'GET', '/api/admin/apply/' + kind, query, sig")
    // 审批 / 驳回不得传 signal：后端可能已执行，前端却把错误吞掉
    expect(applyTS).not.toMatch(/adminRequest\(\s*'POST'[^)]*,\s*sig/)
    expect(applyTS).toContain('guard.cancel()')
  })

  it('驳回理由用页内 textarea，不用 wx.showModal 的 editable（低版本会吞输入）', () => {
    expect(applyWXML).toContain('<textarea')
    expect(applyWXML).toContain('onRejectInput')
    expect(applyTS).not.toContain('editable: true')
  })

  it('名片修改卡片渲染头像预览：只在真更换（avatarChanged）时给图，bindtap 放大 + binderror 收图', () => {
    expect(applyWXML).toContain('apv-avatar')
    expect(applyWXML).toContain('wx:if="{{item.avatarUrl && item.avatarChanged}}"')
    expect(applyWXML).toContain('mode="aspectFill"')
    expect(applyWXML).toContain('bindtap="onPreviewAvatar"')
    expect(applyWXML).toContain('binderror="onAvatarErr"')
    expect(applyTS).toContain('onPreviewAvatar')
    expect(applyTS).toContain('onAvatarErr')
  })

  it('常用理由 chip 用短标签展示、dataset 传索引；填入的仍是长文案', () => {
    expect(applyWXML).toContain('onRejectTemplateTap')
    expect(applyWXML).toContain('data-index')
    expect(applyWXML).toContain('{{item.label}}')
    // chip 只是把常量的长文案填进 rejectReason，绝不新增提交字段
    expect(applyTS).toContain('onRejectTemplateTap')
    expect(applyTS).toContain('REJECT_TEMPLATES')
    expect(applyTS).toContain('label:')
    expect(applyTS).toContain('text:')
    expect(applyTS).toContain('rejectReason: tpl.text')
  })

  it('登录页走移动端登录端点，且不把密码写进日志/Storage', () => {
    expect(loginTS).toContain("'/api/admin/login/mobile'")
    expect(loginTS).toContain('saveAdminAuth')
    expect(loginTS).not.toContain('console.log')
    expect(loginTS).not.toContain('setStorageSync(\'adminPassword\'')
  })

  it('「我的」页有审核入口，且挂在登录态判断之外', () => {
    expect(meWXML).toContain('bindtap="goAdminApply"')
    const guestStart = meWXML.indexOf('wx:if="{{!me}}"')
    const entry = meWXML.indexOf('goAdminApply')
    const blockEnd = meWXML.indexOf('</block>')
    expect(guestStart).toBeGreaterThan(-1)
    expect(entry).toBeGreaterThan(blockEnd)
  })
})
