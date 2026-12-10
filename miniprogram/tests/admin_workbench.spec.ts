// 小程序「企业管理」工作台与 P1 四个模块页。
//
// 这些页面共用 adminToken 通道，测试钉的是三类会让管理员误判的分支：
// ① 未登录时先闪一下数据；② 旧响应盖掉新筛选；③ 写操作没真正发出去。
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
  endAdminSession: vi.fn(),
  loadAdminTodoTemplate: vi.fn(async (): Promise<string> => 'TPL-TODO'),
  hasAdminTodoTemplate: vi.fn(() => true),
  requestAdminTodoSubscribe: vi.fn((_emit: any) => {}),
  wxLoginCode: vi.fn(async (): Promise<string> => 'login-code-1'),
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  hasAdminToken: mocks.hasAdminToken,
}))
vi.mock('../utils/adminEntry', () => ({
  HOME_PAGE: '/pages/admin/home/home',
  LOGIN_PAGE: '/pages/admin/login/login',
  REVIEW_PAGE: '/pages/admin/apply/apply',
  endAdminSession: mocks.endAdminSession,
}))
// 这里刻意不写恒等函数：恒等 mock 会让「页面忘了调 assetUrl」也全绿。
// C1 真实实现由 public_origin_asset_url.spec.ts 用未 mock 的模块单独钉住，
// 这里只负责确认页面确实把列表里的资源 URL 过了一遍这一层。
vi.mock('../utils/subscribe', () => ({
  loadAdminTodoTemplate: mocks.loadAdminTodoTemplate,
  hasAdminTodoTemplate: mocks.hasAdminTodoTemplate,
  requestAdminTodoSubscribe: mocks.requestAdminTodoSubscribe,
}))
vi.mock('../utils/wechat', () => ({ wxLoginCode: mocks.wxLoginCode }))
vi.mock('../utils/request', () => ({
  assetUrl: (s: string) =>
    !s || /^https?:\/\//i.test(s)
      ? s
      : 'https://api.test' + (s.charAt(0) === '/' ? '' : '/') + s,
}))

const SIGNAL = expect.objectContaining({ aborted: expect.any(Boolean) })
const HERE = dirname(fileURLToPath(import.meta.url))
let wxStub: any

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  const installed = installWx()
  wxStub = installed.wx
  installApp({ myStaffId: 0 })
  wxStub.showModal = vi.fn((o: any) => o && o.success && o.success({ confirm: true }))
  mocks.adminRequest.mockReset()
  mocks.adminRequest.mockResolvedValue({ code: 0, data: [], total: 0 })
  mocks.hasAdminToken.mockReset()
  mocks.hasAdminToken.mockReturnValue(true)
  mocks.endAdminSession.mockClear()
  mocks.loadAdminTodoTemplate.mockReset()
  mocks.loadAdminTodoTemplate.mockResolvedValue('TPL-TODO')
  mocks.hasAdminTodoTemplate.mockReset()
  mocks.hasAdminTodoTemplate.mockReturnValue(true)
  mocks.requestAdminTodoSubscribe.mockReset()
  mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) => emit('accept'))
  mocks.wxLoginCode.mockReset()
  mocks.wxLoginCode.mockResolvedValue('login-code-1')
})

async function load(path: string) {
  await import(path)
  return makeInstance(capturedPage())
}

describe('工作台首页', () => {
  it('未登录当帧跳登录页，零请求', async () => {
    mocks.hasAdminToken.mockReturnValue(false)
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.ready).toBe(false)
    expect(mocks.adminRequest).not.toHaveBeenCalled()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })

  it('并行拉七个计数与授权/身份状态，401 之外的单项失败不拖垮整页', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/apply/open') return { code: 0, total: 3 }
      if (path === '/api/admin/apply/modify') return { code: 0, total: 2 }
      if (path === '/api/admin/media-checks/config') return { code: 0, data: { risky: 4 } }
      if (path === '/api/admin/employees') return { code: 0, total: 9 }
      if (path === '/api/admin/stats') return { code: 0, data: { summary: { visit: 17 } } }
      if (path === '/api/admin/leads') return { code: 0, data: [], total: 0, summary: { new: 6, following: 1, won: 0, lost: 0 } }
      if (path === '/api/admin/license') return {
        code: 0,
        data: { self: { level: 'warn', title: '授权 2026-12-20 到期，还剩 21 天', edition: '专业版', seatsUsed: 3, seats: 10, renewHint: '请联系服务商续费', consequence: '到期后后台只读' } },
      }
      if (path === '/api/admin/me') return { code: 0, data: { todoSubscribed: true } }
      return { code: 1 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    // 待联系数只取 summary.new：跟进中 / 已成交不该被算成待办。
    expect(p.data.counts).toEqual({ pending: 3, modify: 2, sec: 4, employees: 9, leads: 6, visit: 17 })
    expect(p.data.reminderOn).toBe(true)
    // 八个 GET 全带 signal：onShow / 下拉并发时旧计数不能盖新计数。
    expect(mocks.adminRequest).toHaveBeenCalledTimes(8)
    for (const c of mocks.adminRequest.mock.calls) {
      expect(c[3]).toEqual(SIGNAL)
    }
  })

  // 订阅授权必须在手势里同步发起；拿到 code 与上报后端都放在微信回调里，
  // 否则微信会因「不在用户手势栈里」直接拒绝弹窗。
  it('开启待办提醒：先发授权请求，同意后用新 code 绑定并上报', async () => {
    const order: string[] = []
    mocks.adminRequest.mockImplementation(async (m: string, path: string, data?: any) => {
      if (path === '/api/admin/me') return { code: 0, data: { todoSubscribed: false } }
      if (path === '/api/admin/wechat/subscribe') {
        order.push('report')
        return { code: 0 }
      }
      return { code: 0, total: 0 }
    })
    mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) => {
      order.push('subscribe')
      emit('accept')
    })
    mocks.wxLoginCode.mockImplementation(async () => {
      order.push('login')
      return 'login-code-1'
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.reminderReady).toBe(true)
    expect(p.data.reminderOn).toBe(false)

    p.onToggleReminder()
    await flush()

    expect(order).toEqual(['subscribe', 'login', 'report'])
    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/wechat/subscribe', {
      code: 'login-code-1', accepted: true,
    })
    expect(p.data.reminderOn).toBe(true)
  })

  it('拒绝授权：关闭开关，但不再打 wx.login（用户已经拒绝，别再多问一次）', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me' ? { code: 0, data: { todoSubscribed: true } } : { code: 0 }
    )
    mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) => emit('reject'))
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    p.onToggleReminder()
    await flush()

    expect(mocks.wxLoginCode).not.toHaveBeenCalled()
    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/wechat/subscribe', {
      code: '', accepted: false,
    })
    expect(p.data.reminderOn).toBe(false)
  })

  it('未配置模板：不弹授权窗、不写后端，只提示联系平台管理员', async () => {
    mocks.hasAdminTodoTemplate.mockReturnValue(false)
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    p.onToggleReminder()
    await flush()

    expect(p.data.reminderReady).toBe(false)
    expect(mocks.requestAdminTodoSubscribe).not.toHaveBeenCalled()
    expect(mocks.adminRequest).not.toHaveBeenCalledWith('POST', '/api/admin/wechat/subscribe', expect.anything())
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('尚未配置提醒模板') }))
  })

  it('授权未完成：不把开关误写为关闭', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/api/admin/me' ? { code: 0, data: { todoSubscribed: true } } : { code: 0 }
    )
    mocks.requestAdminTodoSubscribe.mockImplementation((emit: any) => emit('unavailable'))
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()

    p.onToggleReminder()
    await flush()

    expect(mocks.adminRequest).not.toHaveBeenCalledWith('POST', '/api/admin/wechat/subscribe', expect.anything())
    expect(p.data.reminderOn).toBe(true)
  })

  it('待办清单按四支队列直达对应页签，0 条也保留入口', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/apply/open') return { code: 0, total: 5 }
      if (path === '/api/admin/apply/modify') return { code: 0, total: 0 }
      if (path === '/api/admin/media-checks/config') return { code: 0, data: { risky: 2 } }
      if (path === '/api/admin/leads') return { code: 0, data: [], total: 0, summary: { new: 1 } }
      return { code: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.todos.map((t: any) => [t.key, t.count, t.url])).toEqual([
      ['lead', 1, '/pages/admin/leads/leads'],
      ['open', 5, '/pages/admin/apply/apply?tab=open'],
      ['modify', 0, '/pages/admin/apply/apply?tab=modify'],
      ['sec', 2, '/pages/admin/sec/sec'],
    ])
    p.onCardTap({ currentTarget: { dataset: { url: '/pages/admin/apply/apply?tab=modify' } } })
    expect(wxStub.navigateTo).toHaveBeenCalledWith({ url: '/pages/admin/apply/apply?tab=modify' })
  })

  it('授权卡只读：显示本企业档位，点开只说后果与续费路径', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/license') return {
        code: 0,
        data: { self: { level: 'expired', title: '授权已于 2026-11-01 到期', edition: '专业版', seatsUsed: 3, seats: 0, renewHint: '请联系服务商续费', consequence: '到期后后台只读' } },
      }
      return { code: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.license).toEqual(expect.objectContaining({
      level: 'expired', badge: '已到期', seatsText: '3/不限',
    }))
    p.onLicenseTap()
    expect(wxStub.showModal).toHaveBeenCalledWith(expect.objectContaining({
      title: '授权已于 2026-11-01 到期',
      content: expect.stringContaining('请联系服务商续费'),
      showCancel: false,
    }))
  })

  it('授权 level=none 时不显示空卡', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/license') return { code: 0, data: { self: { level: 'none', title: '授权不过期' } } }
      return { code: 0 }
    })
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    expect(p.data.license).toBeNull()
    p.onLicenseTap()
    expect(wxStub.showModal).not.toHaveBeenCalled()
  })

  it('卡片按 data-url 跳转，退出走 endAdminSession', async () => {
    const p = await load('../pages/admin/home/home')
    p.onShow()
    await flush()
    p.onCardTap({ currentTarget: { dataset: { url: '/pages/admin/stat/stat' } } })
    expect(wxStub.navigateTo).toHaveBeenCalledWith({ url: '/pages/admin/stat/stat' })
    await p.onLogout()
    expect(mocks.endAdminSession).toHaveBeenCalled()
  })
})

describe('管理员统计页', () => {
  it('切范围重查并把 insight 三个漏斗字段落到 view', async () => {
    mocks.adminRequest.mockResolvedValue({
      code: 0,
      data: {
        summary: { visit: 8, call: 2, save: 1 },
        insight: {
          uniqueVisitors: 5, returnVisitors: 1,
          funnel: { visitSessions: 6, contentSessions: 4, actionSessions: 2 },
        },
        topProjects: [{ targetId: 3, name: '案例 A', count: 3 }],
        topServices: [],
      },
    })
    const p = await load('../pages/admin/stat/stat')
    p.onShow()
    await flush()
    expect(p.data.summary.visit).toBe(8)
    expect(p.data.insight.funnel.contentSessions).toBe(4)
    expect(p.data.topProjects).toHaveLength(1)

    p.onRangeChange({ currentTarget: { dataset: { key: 'month' } } })
    await flush()
    const last = mocks.adminRequest.mock.calls[mocks.adminRequest.mock.calls.length - 1]
    expect(last[0]).toBe('GET')
    expect(last[1]).toBe('/api/admin/stats')
    expect(last[2].from).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(last[2].to).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(last[2].to >= last[2].from).toBe(true)
  })
})

describe('员工快捷管理', () => {
  it('停用走二次确认 + POST，不接 signal', async () => {
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: [{ staffId: 12, name: '张三', status: 'enabled' }], total: 1 })
    mocks.adminRequest.mockResolvedValueOnce({ code: 0 })
    const p = await load('../pages/admin/employees/employees')
    p.onShow()
    await flush()
    p.onToggle({ currentTarget: { dataset: { id: 12 } } })
    await flush()
    expect(wxStub.showModal).toHaveBeenCalledWith(expect.objectContaining({ title: '停用员工' }))
    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/employees/12/disable')
  })

  it('改资料打开时带出整行字段，保存时隐藏字段原样回传不被清空', async () => {
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0,
      data: [{
        staffId: 12, name: '张三', phone: '13900000001', title: '工程师',
        landline: '021-8888', phone2: '13900000002', email: 'z@example.com',
        avatar: '/uploads/t/1/a.png',
      }],
      total: 1,
    })
    mocks.adminRequest.mockResolvedValueOnce({ code: 0 })
    const p = await load('../pages/admin/employees/employees')
    p.onShow()
    await flush()
    p.onEditTap({ currentTarget: { dataset: { id: 12 } } })
    expect(p.data.editForm).toEqual({
      name: '张三', phone: '13900000001', title: '工程师', landline: '021-8888',
      phone2: '13900000002', email: 'z@example.com', avatar: '/uploads/t/1/a.png',
    })
    p.onEditInput({ currentTarget: { dataset: { field: 'title' } }, detail: { value: '主管' } })
    await p.onEditSave()
    expect(mocks.adminRequest).toHaveBeenCalledWith('PUT', '/api/admin/employees/12',
      expect.objectContaining({
        title: '主管', phone2: '13900000002', email: 'z@example.com', avatar: '/uploads/t/1/a.png',
      }))
    // 写操作不接 signal
    const put = mocks.adminRequest.mock.calls.filter((c) => c[0] === 'PUT')[0]
    expect(put[3]).toBeUndefined()
  })

  it('改资料缺姓名或手机时只提示、不发 PUT', async () => {
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0, data: [{ staffId: 12, name: '张三', phone: '13900000001' }], total: 1,
    })
    const p = await load('../pages/admin/employees/employees')
    p.onShow()
    await flush()
    p.onEditTap({ currentTarget: { dataset: { id: 12 } } })
    p.onEditInput({ currentTarget: { dataset: { field: 'phone' } }, detail: { value: '' } })
    await p.onEditSave()
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '姓名与手机不能为空' }))
    expect(mocks.adminRequest.mock.calls.some((c) => c[0] === 'PUT')).toBe(false)
  })

  it('功能授权保存五个布尔值，缺一不可', async () => {
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0,
      data: [{ staffId: 12, name: '张三', status: 'enabled', showPosterEntry: true }],
      total: 1,
    })
    mocks.adminRequest.mockResolvedValueOnce({ code: 0 })
    const p = await load('../pages/admin/employees/employees')
    p.onShow()
    await flush()
    p.onEntriesTap({ currentTarget: { dataset: { id: 12 } } })
    expect(p.data.entries).toEqual({
      showPosterEntry: true, showTeamEntry: false, showStatEntry: false, showAdminEntry: false,
      showLeadEntry: false,
    })
    p.onEntrySwitch({ currentTarget: { dataset: { key: 'showAdminEntry' } }, detail: { value: true } })
    await p.onEntriesSave()
    expect(mocks.adminRequest).toHaveBeenCalledWith('PUT', '/api/admin/employees/12/entries',
      expect.objectContaining({ showPosterEntry: true, showAdminEntry: true, showLeadEntry: false }))
  })

  // 0077：管理端弹窗也要有「访客线索」开关，且排在「数据统计」上方——
  // 与 PC 后台弹窗顺序一致，管理员在两端看到的选项不能错位。
  it('管理端功能授权弹窗五项开关齐全，访客线索在数据统计上方', () => {
    const base = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/admin/employees/employees')
    const wxml = readFileSync(base + '.wxml', 'utf-8')
    const ts = readFileSync(base + '.ts', 'utf-8')
    const keys = ['showPosterEntry', 'showTeamEntry', 'showLeadEntry', 'showStatEntry', 'showAdminEntry']
    let pos = 0
    for (const key of keys) {
      const at = wxml.indexOf(`data-key="${key}"`, pos)
      expect(at, `弹窗缺少或顺序错乱：${key}`).toBeGreaterThan(-1)
      pos = at
    }
    expect(ts).toContain("'showLeadEntry'")
    expect(ts).toMatch(/showLeadEntry:\s*false/)
  })
})

describe('内容安全与绑定管理', () => {
  it('待处置页只拉未下架的违规图片，下架要二次确认', async () => {
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0,
      data: [
        { id: 7, url: 'https://img.cust.com/uploads/t/7/a.png', status: 'risky' },
        { id: 8, url: 'uploads/t/8/b.png', status: 'risky' },
      ],
      total: 2,
    })
    mocks.adminRequest.mockResolvedValueOnce({ code: 0 })
    const p = await load('../pages/admin/sec/sec')
    p.onShow()
    await flush()
    expect(mocks.adminRequest.mock.calls[0][2]).toEqual(
      expect.objectContaining({ status: 'risky', onlyTakedownable: 1 })
    )
    // 客户绝对域名不被二次拼接；裸相对对象键才拼平台入口。
    expect(p.data.list.map((row: any) => row.url)).toEqual([
      'https://img.cust.com/uploads/t/7/a.png',
      'https://api.test/uploads/t/8/b.png',
    ])
    p.onTakedown({ currentTarget: { dataset: { id: 7 } } })
    await flush()
    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/media-checks/7/takedown')
  })

  it('解绑按 kind + id 提交，不做 openid 反查', async () => {
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0, data: [{ kind: 'employee', id: 5, name: '李四', companyName: 'A', wxOpenidMasked: 'o***' }], total: 1,
    })
    mocks.adminRequest.mockResolvedValueOnce({ code: 0 })
    const p = await load('../pages/admin/bindings/bindings')
    p.onShow()
    await flush()
    p.onUnbind({ currentTarget: { dataset: { kind: 'employee', id: 5, name: '李四' } } })
    await flush()
    expect(mocks.adminRequest).toHaveBeenCalledWith('POST', '/api/admin/wechat/unbind', { kind: 'employee', id: 5 })
  })
})

describe('页面注册守门', () => {
  it('员工快改只露出四个字段，隐藏字段仍随整对象回传', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/employees/employees.wxml'), 'utf8')
    const ts = readFileSync(resolve(HERE, '../pages/admin/employees/employees.ts'), 'utf8')
    expect(wxml).toContain('bindtap="onEditTap"')
    for (const f of ['name', 'phone', 'title', 'landline']) {
      expect(wxml).toContain(`data-field="${f}"`)
    }
    for (const f of ['phone2', 'email', 'avatar']) {
      expect(wxml).not.toContain(`data-field="${f}"`)
      expect(ts).toContain(f)
    }
    expect(ts).toContain("`/api/admin/employees/${id}`")
  })

  it('工作台有统一待办与授权只读入口，且授权卡没有改写接口', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf8')
    const ts = readFileSync(resolve(HERE, '../pages/admin/home/home.ts'), 'utf8')
    expect(wxml).toContain('待办清单')
    expect(wxml).toContain('wx:for="{{todos}}"')
    expect(wxml).toContain('授权状态')
    expect(wxml).toContain('bindtap="onLicenseTap"')
    expect(ts).toContain("one('/api/admin/license')")
    expect(ts).not.toMatch(/POST.*license|PUT.*license/)
  })

  it('审核管理与修改审核入口分别带 open / modify 参数，不能指向同一个首屏', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf8')
    expect(wxml).toContain('data-url="/pages/admin/apply/apply?tab=open"')
    expect(wxml).toContain('data-url="/pages/admin/apply/apply?tab=modify"')
    // 第一张卡只进开通队列，计数与文案就不能写「开通 / 修改」合并口径
    expect(wxml).toContain('<view class="adm-card-num">{{counts.pending}}</view>')
    expect(wxml).not.toContain('{{counts.pending + counts.modify}}')
    const applyTS = readFileSync(resolve(HERE, '../pages/admin/apply/apply.ts'), 'utf8')
    expect(applyTS).toContain('onLoad(options: any)')
    expect(applyTS).toContain("options.tab")
  })

  it('app.json 注册了全部企业管理员页面，且四件套齐全', () => {
    const app = JSON.parse(readFileSync(resolve(HERE, '../app.json'), 'utf8'))
    const pages = [
      'pages/admin/home/home', 'pages/admin/stat/stat', 'pages/admin/employees/employees',
      'pages/admin/sec/sec', 'pages/admin/bindings/bindings',
    ]
    for (const p of pages) {
      expect(app.pages, p).toContain(p)
      for (const ext of ['ts', 'wxml', 'wxss', 'json']) {
        expect(readFileSync(resolve(HERE, '..', p + '.' + ext), 'utf8').length, p + '.' + ext).toBeGreaterThan(20)
      }
    }
  })
})
