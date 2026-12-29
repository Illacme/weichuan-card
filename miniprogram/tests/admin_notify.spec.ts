// 小程序端「企业管理 → 消息通知」：通道状态只读 + 定向提醒成员映射 + 测试发送。
//
// 守门重点：
//   ① 状态口径与 PC 同源（未配置 / 已停用 / 上次失败 / 正常 / 待发送），一块失败不阻断其余；
//   ② 保存映射只提交变更的成员、只传 provider，绝不带任何凭据字段（否则手机端会覆盖电脑端配置）；
//   ③ 发送测试只刷新配置状态，不重置正在编辑的映射；
//   ④ 未配置凭据时保存映射与发送测试都被拦下，并引导去电脑端配置。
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

const HEALTH = {
  code: 0,
  data: {
    companyId: 101,
    channels: [
      { channel: 'bot', label: '群机器人', configured: true, enabled: true, lastOkAt: '2026-12-29T02:00:00Z', lastError: '', lastErrorAt: null, failCount: 0, lastSubject: '' },
      { channel: 'directed_app', label: '定向提醒', configured: true, enabled: true, lastOkAt: null, lastError: '网络异常，请稍后重试', lastErrorAt: '2026-12-29T03:00:00Z', failCount: 3, lastSubject: '新访客线索' },
      { channel: 'wx_subscribe', label: '微信订阅消息', configured: false, enabled: false, lastOkAt: null, lastError: '', lastErrorAt: null, failCount: 0, lastSubject: '' },
    ],
  },
}

const BOT = {
  code: 0,
  data: { configured: true, enabled: true, provider: 'feishu', webhookMasked: 'http***abcd', lastOkAt: '2026-12-29T02:00:00Z', lastError: '', lastErrorAt: null, companyId: 101 },
}

const APP_FEISHU = {
  code: 0,
  data: {
    configured: true, enabled: true, provider: 'feishu',
    corpId: 'cli_a1b2c3d4e5f6g7h8', agentId: '', secretMasked: 'feis****3456',
    lastOkAt: null, lastError: '', lastErrorAt: null, companyId: 101,
    admins: [
      { id: 1, name: '周老板', wecomUserid: 'zw', dingtalkUserid: 'dz', feishuUserid: 'fs.admin', directedNotify: true },
    ],
    employees: [
      { id: 12, name: '张三', wecomUserid: 'zs', dingtalkUserid: 'dzz', feishuUserid: 'fs.staff', directedNotify: true },
      { id: 13, name: '李四', wecomUserid: '', dingtalkUserid: '', feishuUserid: '', directedNotify: true },
    ],
  },
}

function appWith(employees: any[]) {
  return { ...APP_FEISHU, data: { ...APP_FEISHU.data, employees } }
}

function mockOk(overrides: { [k: string]: any } = {}) {
  mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
    if (m === 'GET' && path === '/api/admin/notify/health') return overrides.health ?? HEALTH
    if (m === 'GET' && path === '/api/admin/wecom-bot') return overrides.bot ?? BOT
    if (m === 'GET' && path === '/api/admin/wecom-app') return overrides.app ?? APP_FEISHU
    if (m === 'PUT' && path === '/api/admin/wecom-app') {
      return overrides.put ?? appWith([
        { ...APP_FEISHU.data.employees[0], feishuUserid: 'fs.zhang' },
        APP_FEISHU.data.employees[1],
      ])
    }
    if (m === 'POST' && path === '/api/admin/wecom-app/test') {
      return overrides.testApp ?? { code: 0, data: { ...APP_FEISHU.data, lastOkAt: '2026-12-29T04:00:00Z' } }
    }
    if (m === 'POST' && path === '/api/admin/wecom-bot/test') {
      return overrides.testBot ?? { code: 0, data: { ...BOT.data, lastOkAt: '2026-12-29T04:00:00Z' } }
    }
    return { code: 0 }
  })
}

function callsOf(method: string, path: string) {
  return mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === method && c[1] === path)
}

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  wxStub = installWx().wx
  installApp({ myStaffId: 0 })
  mocks.adminRequest.mockReset()
  mockOk()
  mocks.hasAdminToken.mockReset()
  mocks.hasAdminToken.mockReturnValue(true)
})

async function load() {
  await import('../pages/admin/notify/notify')
  const p = makeInstance(capturedPage())
  p.onShow()
  await flush()
  return p
}

describe('消息通知：三通道状态与配置只读', () => {
  it('通道状态口径与 PC 一致：正常 / 上次失败 / 未配置，失败带主题与连续次数', async () => {
    const p = await load()
    const chs = p.data.channels
    expect(chs.map((c: any) => c.statusText)).toEqual(['正常', '上次失败', '未配置'])
    expect(chs.map((c: any) => c.statusClass)).toEqual(['ok', 'fail', 'muted'])
    expect(chs[1].lastSubject).toBe('新访客线索')
    expect(chs[1].failCount).toBe(3)
    expect(chs[1].lastError).toContain('网络异常')
    expect(chs[1].lastErrorText).toBeTruthy()
    expect(chs[1].lastOkText).toBe('')
    expect(chs[0].lastOkText).toBeTruthy()
    // 定向提醒按飞书口径展示：App ID / App Secret / user_id，不显示 AgentId 行
    expect(p.data.app.providerLabel).toBe('飞书自建应用')
    expect(p.data.app.corpLabel).toBe('App ID')
    expect(p.data.app.secretLabel).toBe('App Secret')
    expect(p.data.app.memberIdLabel).toBe('user_id')
    expect(p.data.app.secretMasked).toBe('feis****3456')
    // 成员映射取当前厂商列：飞书列而不是企微 / 钉钉列
    expect(p.data.admins[0].userid).toBe('fs.admin')
    expect(p.data.employees[0].userid).toBe('fs.staff')
    expect(p.data.employees[1].userid).toBe('')
    // 群机器人只读：掩码 webhook + 厂商
    expect(p.data.bot.configured).toBe(true)
    expect(p.data.bot.providerLabel).toBe('飞书群机器人')
    expect(p.data.bot.webhookMasked).toBe('http***abcd')
  })

  it('三块各自降级：投递状态失败不阻断配置查看，反之亦然', async () => {
    mockOk({ health: { code: 1, msg: '读取失败，请稍后重试' }, app: { code: 1, msg: '配置读取失败' } })
    const p = await load()
    expect(p.data.healthError).toContain('读取失败')
    expect(p.data.appError).toContain('配置读取失败')
    expect(p.data.appReady).toBe(false)
    expect(p.data.botReady).toBe(true)
    expect(p.data.bot.configured).toBe(true)
    expect(p.data.channels).toHaveLength(0)
  })

  it('401 统一跳管理员登录页', async () => {
    mockOk({ health: { code: 401, msg: '登录已失效' } })
    await load()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })
})

describe('消息通知：成员映射保存边界', () => {
  it('只提交变更的成员，payload 不含任何凭据字段', async () => {
    const p = await load()
    // 管理员 1 去掉前后空格改成 fs.new；员工 13 新增 fs.li；员工 12 不动
    p.onMappingInput({ currentTarget: { dataset: { kind: 'admin', id: 1 } }, detail: { value: ' fs.new ' } })
    p.onMappingInput({ currentTarget: { dataset: { kind: 'staff', id: 13 } }, detail: { value: 'fs.li' } })
    expect(p.data.mappingDirty).toBe(true)

    p.onSaveMapping()
    await flush()

    const puts = callsOf('PUT', '/api/admin/wecom-app')
    expect(puts).toHaveLength(1)
    const payload = puts[0][2]
    expect(Object.keys(payload).sort()).toEqual(['adminUserids', 'provider', 'staffUserids'])
    expect(payload).toEqual({
      provider: 'feishu',
      adminUserids: { '1': 'fs.new' },
      staffUserids: { '13': 'fs.li' },
    })
    // 保存成功后以服务端返回刷新：脏标记清掉、基准值更新
    expect(p.data.mappingDirty).toBe(false)
    expect(p.data.employees[0].orig).toBe('fs.zhang')
    expect(p.data.employees[0].userid).toBe('fs.zhang')
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '映射已保存' }))
  })

  it('改回原值自动解除脏标记，保存按钮不发请求', async () => {
    const p = await load()
    p.onMappingInput({ currentTarget: { dataset: { kind: 'staff', id: 12 } }, detail: { value: 'fs.changed' } })
    expect(p.data.mappingDirty).toBe(true)
    p.onMappingInput({ currentTarget: { dataset: { kind: 'staff', id: 12 } }, detail: { value: ' fs.staff ' } })
    expect(p.data.mappingDirty).toBe(false)

    p.onSaveMapping()
    await flush()
    expect(callsOf('PUT', '/api/admin/wecom-app')).toHaveLength(0)
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '没有改动' }))
  })

  it('清空映射提交空串（解绑该成员）', async () => {
    const p = await load()
    p.onMappingInput({ currentTarget: { dataset: { kind: 'staff', id: 12 } }, detail: { value: '' } })
    p.onSaveMapping()
    await flush()
    const payload = callsOf('PUT', '/api/admin/wecom-app')[0][2]
    expect(payload.staffUserids).toEqual({ '12': '' })
    expect(payload.adminUserids).toEqual({})
  })

  it('userid 非法直接拦下，不发 PUT', async () => {
    const p = await load()
    p.onMappingInput({ currentTarget: { dataset: { kind: 'staff', id: 12 } }, detail: { value: '张三@朗汇' } })
    p.onSaveMapping()
    await flush()
    expect(callsOf('PUT', '/api/admin/wecom-app')).toHaveLength(0)
    const toast = wxStub.showToast.mock.calls.map((c: any[]) => c[0].title).join('|')
    expect(toast).toContain('飞书 user_id 只能包含字母、数字、下划线、点或连字符')
  })

  it('后端拒绝时保留输入与脏标记，便于就地改', async () => {
    mockOk({ put: { code: 1, msg: '员工不属于当前企业' } })
    const p = await load()
    p.onMappingInput({ currentTarget: { dataset: { kind: 'staff', id: 12 } }, detail: { value: 'fs.zhang' } })
    p.onSaveMapping()
    await flush()
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '员工不属于当前企业' }))
    expect(p.data.mappingDirty).toBe(true)
    expect(p.data.employees[0].userid).toBe('fs.zhang')
  })

  it('未配置凭据时拦截保存映射与发送测试，并引导去电脑端配置', async () => {
    const unconfigured = {
      code: 0,
      data: { ...APP_FEISHU.data, configured: false, enabled: false, corpId: '', secretMasked: '', admins: [], employees: [] },
    }
    mockOk({ app: unconfigured })
    const p = await load()
    p.setData({
      employees: [{ id: 12, name: '张三', userid: 'fs.staff', orig: '' }],
      mappingDirty: true,
    })
    p.onSaveMapping()
    p.onTestApp()
    await flush()
    expect(callsOf('PUT', '/api/admin/wecom-app')).toHaveLength(0)
    expect(callsOf('POST', '/api/admin/wecom-app/test')).toHaveLength(0)
    const toasts = wxStub.showToast.mock.calls.map((c: any[]) => c[0].title).join('|')
    expect(toasts).toContain('请先在电脑端配置飞书应用凭据')
    expect(toasts).toContain('请先在电脑端配置并启用飞书定向提醒')
  })
})

describe('消息通知：发送测试', () => {
  it('定向提醒测试按厂商文案提示，且不重置正在编辑的映射', async () => {
    const p = await load()
    p.onMappingInput({ currentTarget: { dataset: { kind: 'staff', id: 12 } }, detail: { value: 'fs.editing' } })
    p.onTestApp()
    await flush()

    const posts = callsOf('POST', '/api/admin/wecom-app/test')
    expect(posts).toHaveLength(1)
    expect(posts[0][2]).toEqual({ userid: '' })
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '测试消息已发送，请查看飞书消息' }))
    // 只刷新配置状态：正在编辑的映射不能被一次测试点击清掉
    expect(p.data.employees[0].userid).toBe('fs.editing')
    expect(p.data.mappingDirty).toBe(true)
    expect(p.data.app.lastOkText).toBeTruthy()
  })

  it('定向提醒测试失败透出后端原因', async () => {
    mockOk({ testApp: { code: 1, msg: '请先绑定管理员或员工的飞书 user_id' } })
    const p = await load()
    p.onTestApp()
    await flush()
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '请先绑定管理员或员工的飞书 user_id' }))
  })

  it('群机器人：未配置不发请求；已配置发测试并刷新状态', async () => {
    mockOk({ bot: { code: 0, data: { configured: false, enabled: false, provider: '', webhookMasked: '', lastOkAt: null, lastError: '', lastErrorAt: null, companyId: 101 } } })
    let p = await load()
    p.onTestBot()
    await flush()
    expect(callsOf('POST', '/api/admin/wecom-bot/test')).toHaveLength(0)
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '请先在电脑端配置群机器人' }))

    vi.resetModules()
    installPageCapture()
    mockOk()
    p = await load()
    p.onTestBot()
    await flush()
    const posts = callsOf('POST', '/api/admin/wecom-bot/test')
    expect(posts).toHaveLength(1)
    expect(posts[0][2]).toEqual({})
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '测试消息已发送，请查看群消息' }))
    expect(p.data.bot.lastOkText).toBeTruthy()
  })
})

describe('消息通知：页面守门', () => {
  it('WXML：映射输入绑定当前厂商列、凭据只读、三块均有降级态', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/notify/notify.wxml'), 'utf-8')
    expect(wxml).toContain('bindinput="onMappingInput"')
    expect(wxml).toContain('bindtap="onSaveMapping"')
    expect(wxml).toContain('bindtap="onTestApp"')
    expect(wxml).toContain('bindtap="onTestBot"')
    expect(wxml).toContain('app.memberIdLabel')
    expect(wxml).toContain('app.secretMasked')
    expect(wxml).toContain('bot.webhookMasked')
    expect(wxml).toContain('needSubscribe')
    expect(wxml).toContain('healthError')
    expect(wxml).toContain('appError')
    expect(wxml).toContain('botError')
    // 未配置凭据时映射输入框禁用
    expect(wxml).toContain('disabled="{{!app.configured}}"')
    // 手机端不提供凭据编辑（secret / webhook 输入框不存在）
    expect(wxml).not.toContain('bindinput="onSecretInput"')
    expect(wxml).not.toContain('bindinput="onWebhookInput"')
  })

  it('JSON 标题为「消息通知」，app.json 已注册且四件套齐全，工作台有入口', () => {
    const json = JSON.parse(readFileSync(resolve(HERE, '../pages/admin/notify/notify.json'), 'utf-8'))
    expect(json.navigationBarTitleText).toBe('消息通知')
    expect(json.enablePullDownRefresh).toBe(true)

    const app = JSON.parse(readFileSync(resolve(HERE, '../app.json'), 'utf-8'))
    expect(app.pages).toContain('pages/admin/notify/notify')
    for (const ext of ['ts', 'wxml', 'wxss', 'json']) {
      expect(readFileSync(resolve(HERE, '../pages/admin/notify/notify.' + ext), 'utf-8').length).toBeGreaterThan(20)
    }

    const home = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    expect(home).toContain('data-url="/pages/admin/notify/notify"')
    expect(home).toContain('消息通知')
  })
})
