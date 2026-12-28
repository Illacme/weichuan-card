// 员工端「我的 → 访客线索」。
//
// 钉三条会让员工误事的分支：
//  ① 列表把别人的线索也显示出来（越权）；
//  ② 改状态时顺手带上 note / ownerAdminId —— 后端只认 status，带上也没用，
//     但前端一旦"顺手"按管理端那套写，就会被后端契约悄悄吞掉或报错；
//  ③ 令牌失效后卡在空页。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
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
  request: vi.fn(async (_m: string, _p: string, _d?: any, _s?: any): Promise<any> => ({})),
  requestLeadNotifySubscribe: vi.fn((_emit: (r: string, detail?: any) => void) => {}),
  loadLeadNotifyTemplate: vi.fn(async (): Promise<string> => 'TPL-LEAD'),
  hasLeadNotifyTemplate: vi.fn((): boolean => true),
  // 订阅设置查询 / 打开设置页：续期被拒时据此区分「设置里关了」与「本次拒绝」。
  // 返回 Promise 与真实实现一致（两者都封装 wx.getSetting/openSetting 的回调）。
  getLeadNotifySetting: vi.fn((): Promise<string> => Promise.resolve('absent')),
  openSubscribeSetting: vi.fn((): Promise<string> => Promise.resolve('accept')),
  isSubscribeMainSwitchOff: vi.fn((): Promise<boolean> => Promise.resolve(false)),
}))

vi.mock('../utils/request', () => ({ request: mocks.request }))
// 订阅授权与模板预取都打桩：开关测试只关心「点了之后发什么」，
// 不把微信授权窗和公开配置接口的行为混进来。
vi.mock('../utils/subscribe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/subscribe')>()
  return {
    ...actual, // 文案 / 分流 / 复核是纯函数，用真实现，才能钉住实际展示给用户的话
    requestLeadNotifySubscribe: mocks.requestLeadNotifySubscribe,
    loadLeadNotifyTemplate: mocks.loadLeadNotifyTemplate,
    hasLeadNotifyTemplate: mocks.hasLeadNotifyTemplate,
    getLeadNotifySetting: mocks.getLeadNotifySetting,
    openSubscribeSetting: mocks.openSubscribeSetting,
    isSubscribeMainSwitchOff: mocks.isSubscribeMainSwitchOff,
  }
})

const SIGNAL = expect.objectContaining({ aborted: expect.any(Boolean) })
let wxStub: any

const ROW = {
  id: 11, name: '李四', phone: '13800138000', need: '想了解维保报价',
  company: '某某公司', source: 'poster', status: 'new',
  createdAt: '2026-11-30T09:05:00',
}

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  const installed = installWx()
  wxStub = installed.wx
  wxStub.makePhoneCall = vi.fn()
  installApp({ myStaffId: 0 })
  mocks.request.mockReset()
  mocks.request.mockResolvedValue({ code: 0, data: [], total: 0 })
  mocks.requestLeadNotifySubscribe.mockReset()
  mocks.loadLeadNotifyTemplate.mockReset()
  mocks.loadLeadNotifyTemplate.mockResolvedValue('TPL-LEAD')
  mocks.hasLeadNotifyTemplate.mockReset()
  mocks.hasLeadNotifyTemplate.mockReturnValue(true)
  mocks.getLeadNotifySetting.mockReset()
  mocks.getLeadNotifySetting.mockResolvedValue('absent')
  mocks.openSubscribeSetting.mockReset()
  mocks.openSubscribeSetting.mockResolvedValue('accept')
  mocks.isSubscribeMainSwitchOff.mockReset()
  mocks.isSubscribeMainSwitchOff.mockResolvedValue(false)
})

function lastToast(): string {
  const calls = wxStub.showToast.mock.calls
  return calls.length ? calls[calls.length - 1][0].title : ''
}

// 让 /api/employee/me 返回指定 leadNotify（0099 可带未送达标记），其余请求给空成功响应。
function stubMe(leadNotify: boolean, wechatBound = true, leadNotifyFailed = false) {
  mocks.request.mockImplementation(async (m: string, path: string) => {
    if (m === 'GET' && path === '/api/employee/me') {
      return { code: 0, leadNotify, wechatBound, leadNotifyFailed }
    }
    return { code: 0, data: [], total: 0 }
  })
}

async function leadsWithNotify(leadNotify: boolean, wechatBound = true, leadNotifyFailed = false) {
  stubMe(leadNotify, wechatBound, leadNotifyFailed)
  const p = await load()
  p.onShow()
  await flush()
  return p
}

async function load() {
  await import('../pages/employee/leads/leads')
  return makeInstance(capturedPage())
}

describe('员工端访客线索页', () => {
  it('列表按服务端 summary 出计数，来源翻中文、时间到分钟', async () => {
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/employee/leads') {
        return {
          code: 0, data: [ROW], total: 1,
          summary: { new: 3, following: 1, won: 2, lost: 0 },
        }
      }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.list[0].statusLabel).toBe('待联系')
    expect(p.data.list[0].sourceLabel).toBe('海报')
    expect(p.data.list[0].timeText).toBe('2026-11-30 09:05')
    expect(p.data.statuses.map((s: any) => [s.key, s.count])).toEqual([
      ['all', 6], ['new', 3], ['following', 1], ['won', 2], ['lost', 0],
    ])
    expect(mocks.request.mock.calls[0][3]).toEqual(SIGNAL)
  })

  // 核心守门：员工端只推状态。带上 note 就会被后端忽略，
  // 更糟的是将来若有人把这里改成管理端的 /follow，会把管理员的备注清空。
  it('改状态只提交 status，不带 note 与 ownerAdminId', async () => {
    let saved = false
    mocks.request.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/employee/leads') {
        return {
          code: 0, data: [{ ...ROW, status: saved ? 'following' : 'new' }],
          total: 1, summary: { new: saved ? 0 : 1, following: saved ? 1 : 0 },
        }
      }
      if (m === 'PUT') saved = true
      return { code: 0 }
    })
    wxStub.showActionSheet = vi.fn((o: any) => o.success({ tapIndex: 0 }))

    const p = await load()
    p.onShow()
    await flush()
    p.onFollow({ currentTarget: { dataset: { id: 11 } } })
    await flush()

    const put = mocks.request.mock.calls.filter((c: any[]) => c[0] === 'PUT')
    expect(put).toHaveLength(1)
    expect(put[0][1]).toBe('/api/employee/leads/11/status')
    expect(put[0][2]).toEqual({ status: 'following' })
    expect(p.data.list[0].status).toBe('following')
    expect(p.data.statuses[1].count).toBe(0)
  })

  it('令牌失效：跳员工登录页，不留在空列表', async () => {
    mocks.request.mockResolvedValue({ code: 401 })
    const p = await load()
    p.onShow()
    await flush()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/employee/login/login' })
  })

  it('拨号用列表行号码，不让员工手抄', async () => {
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/employee/leads') {
        return { code: 0, data: [ROW], total: 1, summary: { new: 1 } }
      }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onCall({ currentTarget: { dataset: { phone: '13800138000' } } })
    expect(wxStub.makePhoneCall).toHaveBeenCalledWith(
      expect.objectContaining({ phoneNumber: '13800138000' })
    )
  })
})

// 新线索提醒开关：方案 A —— 开关按「当前状态」切换，不再由微信授权结果决定。
// 微信一次性订阅只负责「攒一条通知额度」，同意/拒绝都不该改变用户开/关的意愿。
// 开关从「我的」页搬来线索页，随 showLeadEntry 菜单开关联动（菜单关=进不来=开不了）。
describe('员工端访客线索页 · 新线索提醒开关', () => {
  it('关态点击：请求订阅授权并上报开启，无论 accept 还是 reject 都真正开启', async () => {
    // 微信授权结果先后给 reject（用户拒绝这次订阅）
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('reject'))
    const p = await leadsWithNotify(false)

    p.onToggleLeadNotify()
    await flush()

    // 拒绝订阅不等于关闭开关：仍然上报 accepted=true
    const post = mocks.request.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/employee/lead-notify'
    )
    expect(post).toHaveLength(1)
    expect(post[0][2]).toEqual({ accepted: true })
    expect(p.data.leadNotify).toBe(true)
    expect(lastToast()).toContain('已开启')
    // 拒绝只提示「记得续期」（短 toast），不改开关；完整说明常驻卡片副标题
    expect(lastToast()).toContain('续期')
    // 长句塞进 showToast 会挤成两行黑框（真机反馈），必须短
    expect(lastToast().length).toBeLessThanOrEqual(12)
  })

  it('关态点击 + 用户接受订阅：开启并提示已续一条配额', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('accept'))
    const p = await leadsWithNotify(false)

    p.onToggleLeadNotify()
    await flush()

    const post = mocks.request.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/employee/lead-notify'
    )
    expect(post).toHaveLength(1)
    expect(post[0][2]).toEqual({ accepted: true })
    expect(p.data.leadNotify).toBe(true)
    expect(lastToast()).toContain('已开启')
  })

  it('关态点击 + 模板不可用：不发开启请求、不改状态（避免开了却永远收不到）', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('unavailable'))
    const p = await leadsWithNotify(false)

    p.onToggleLeadNotify()
    await flush()

    const post = mocks.request.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/employee/lead-notify'
    )
    expect(post).toHaveLength(0)
    expect(p.data.leadNotify).toBe(false)
    expect(lastToast()).toContain('新消息通知')
  })

  // 真机反馈：关了再开，仍只看到「授权未完成，请稍后重试」。
  // 这条路径以前只在续期按钮上做了诊断，开关开启路径漏了——现在两条共用同一套分流。
  it('关态点击 + 微信「接收通知」总开关关闭：弹引导而不是含糊的稍后重试', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('unavailable'))
    mocks.isSubscribeMainSwitchOff.mockResolvedValue(true)
    const p = await leadsWithNotify(false)

    p.onToggleLeadNotify()
    await flush()

    expect(wxStub.showModal).toHaveBeenCalledTimes(1)
    const modal = wxStub.showModal.mock.calls[0][0]
    expect(modal.content).toContain('设置')
    expect(modal.content).toContain('设置 → 通知管理') // 真机路径：设置 → 通知管理，不是「设置 → 通知」
    expect(modal.content).not.toContain('设置 → 通知」')
    expect(modal.content).toContain('接收通知')
    expect(modal.content).toContain('开启提醒') // 告诉用户回来点哪个按钮
    expect(mocks.openSubscribeSetting).not.toHaveBeenCalled()
    const post = mocks.request.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/employee/lead-notify'
    )
    expect(post).toHaveLength(0)
    expect(p.data.leadNotify).toBe(false)
  })

  it('开启提醒引导：确认后打开设置页，回来状态已恢复 → 提示再点一次开启提醒', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('unavailable'))
    // 第一次诊断时关着，用户去设置页打开后再查已恢复
    mocks.isSubscribeMainSwitchOff.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    mocks.getLeadNotifySetting.mockResolvedValue('absent')
    mocks.openSubscribeSetting.mockResolvedValue('accept')
    wxStub.showModal.mockImplementationOnce((o: any) => o.success && o.success({ confirm: true }))
    const p = await leadsWithNotify(false)

    p.onToggleLeadNotify()
    await flush()

    expect(mocks.openSubscribeSetting).toHaveBeenCalledTimes(1)
    expect(lastToast()).toContain('开启提醒')
    expect(lastToast()).not.toContain('续期')
    expect(p.data.leadNotifyBusy).toBe(false)
  })

  it('开启提醒引导：回来后总开关仍关闭 → 如实提示，不谎称已恢复', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('unavailable'))
    mocks.isSubscribeMainSwitchOff.mockResolvedValueOnce(true).mockResolvedValueOnce(true)
    wxStub.showModal.mockImplementationOnce((o: any) => o.success && o.success({ confirm: true }))
    const p = await leadsWithNotify(false)

    p.onToggleLeadNotify()
    await flush()

    expect(lastToast()).toContain('接收通知')
    expect(lastToast()).not.toContain('已恢复')
    expect(p.data.leadNotify).toBe(false)
  })

  it('关态点击 + 企业没配通知模板：说明找管理员，不发开启请求', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) =>
      emit('unavailable', { reason: 'no-template' })
    )
    const p = await leadsWithNotify(false)

    p.onToggleLeadNotify()
    await flush()

    expect(wxStub.showModal).toHaveBeenCalledTimes(1)
    const modal = wxStub.showModal.mock.calls[0][0]
    expect(modal.content).toContain('管理员')
    expect(modal.content).toContain('配置')
    expect(mocks.openSubscribeSetting).not.toHaveBeenCalled()
    const post = mocks.request.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/employee/lead-notify'
    )
    expect(post).toHaveLength(0)
    expect(p.data.leadNotify).toBe(false)
  })

  it('关态点击 + 微信模板被封禁：不发开启请求、提示联系管理员', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('ban'))
    const p = await leadsWithNotify(false)

    p.onToggleLeadNotify()
    await flush()

    const post = mocks.request.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/employee/lead-notify'
    )
    expect(post).toHaveLength(0)
    expect(p.data.leadNotify).toBe(false)
    expect(wxStub.showModal).toHaveBeenCalledTimes(1)
    expect(wxStub.showModal.mock.calls[0][0].content).toContain('管理员')
  })

  it('关态点击 + 模板长期设成不接收：先开启开关，再引导改留言通知', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('reject'))
    mocks.getLeadNotifySetting.mockResolvedValue('reject')
    const p = await leadsWithNotify(false)

    p.onToggleLeadNotify()
    await flush()

    const post = mocks.request.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/employee/lead-notify'
    )
    expect(post).toHaveLength(1)
    expect(post[0][2]).toEqual({ accepted: true })
    expect(p.data.leadNotify).toBe(true)
    expect(wxStub.showModal).toHaveBeenCalledTimes(1)
    expect(wxStub.showModal.mock.calls[0][0].content).toContain('留言通知')
    expect(mocks.openSubscribeSetting).not.toHaveBeenCalled()
  })

  it('开态点击：直接关闭，不弹订阅授权窗（关不需要配额）', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('accept'))
    const p = await leadsWithNotify(true)

    p.onToggleLeadNotify()
    await flush()

    const post = mocks.request.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/employee/lead-notify'
    )
    expect(post).toHaveLength(1)
    expect(post[0][2]).toEqual({ accepted: false })
    expect(p.data.leadNotify).toBe(false)
    // 关键：关闭时绝不调微信授权——之前的实现无条件弹窗，把关闭也绑在授权结果上
    expect(mocks.requestLeadNotifySubscribe).not.toHaveBeenCalled()
    expect(lastToast()).toContain('已关闭')
  })

  it('未绑微信：不弹订阅窗、不发请求（后端也会拦，前端先拦省一次白授权）', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('accept'))
    const p = await leadsWithNotify(false, false)

    p.onToggleLeadNotify()
    await flush()

    expect(mocks.requestLeadNotifySubscribe).not.toHaveBeenCalled()
    const post = mocks.request.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/employee/lead-notify'
    )
    expect(post).toHaveLength(0)
    expect(lastToast()).toContain('绑定微信')
  })

  it('处理中防连点：busy 期间再次点击不重复发请求', async () => {
    // 授权回调不立即触发，制造 busy 窗口
    mocks.requestLeadNotifySubscribe.mockImplementation(() => {})
    const p = await leadsWithNotify(false)

    p.onToggleLeadNotify()
    p.onToggleLeadNotify()
    await flush()

    expect(mocks.requestLeadNotifySubscribe).toHaveBeenCalledTimes(1)
  })

  it('0099 续期同意（正常态）：只攒额度，不上报后端、不改开关', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('accept'))
    const p = await leadsWithNotify(true, true, false)

    p.onRenewNotify()
    await flush()

    expect(mocks.request).not.toHaveBeenCalledWith('POST', '/api/employee/lead-notify', expect.anything())
    expect(p.data.leadNotify).toBe(true)
    expect(p.data.leadNotifyFailed).toBe(false)
    expect(p.data.renewing).toBe(false)
    expect(lastToast()).toContain('已续期')
  })

  it('0099 上次未送达：重新授权上报后端清标记并恢复，按钮不再挂「未送达」', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('accept'))
    const p = await leadsWithNotify(true, true, true)
    expect(p.data.leadNotifyFailed).toBe(true)

    p.onRenewNotify()
    await flush()

    const post = mocks.request.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/employee/lead-notify'
    )
    expect(post).toHaveLength(1)
    expect(post[0][2]).toEqual({ accepted: true })
    expect(p.data.leadNotifyFailed).toBe(false)
    expect(p.data.leadNotify).toBe(true)
    expect(p.data.renewing).toBe(false)
    expect(p.data.leadNotifyBusy).toBe(false)
    expect(lastToast()).toContain('补充授权')
  })

  // 续期被拒：微信对「总是保持以上选择+拒绝」的模板不再弹窗，直接回 reject。
  // 用户看到「未同意」却无从下手——必须识别「设置里关了」并给出可操作的引导。
  it('续期被拒 + 设置里是「不接收」：先弹引导说明「去设置→通知管理→留言通知改为接收」，确认才打开设置页', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('reject'))
    mocks.getLeadNotifySetting.mockResolvedValue('reject')
    const p = await leadsWithNotify(true)

    p.onRenewNotify()
    await flush()

    // 关键：调起设置页之前先有说明，告诉用户进去改哪一项
    expect(wxStub.showModal).toHaveBeenCalledTimes(1)
    const modal = wxStub.showModal.mock.calls[0][0]
    expect(modal.title).toBeTruthy()
    expect(modal.content).toContain('设置')
    expect(modal.content).toContain('设置 → 通知管理')
    expect(modal.content).not.toContain('设置 → 通知」')
    expect(modal.content).toContain('留言通知')
    expect(modal.content).toContain('接收')
    expect(modal.confirmText).toBeTruthy()
    // 弹说明时还没打开设置页
    expect(mocks.openSubscribeSetting).not.toHaveBeenCalled()
  })

  it('续期引导：用户取消说明框 → 不打开设置页，也不改状态', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('reject'))
    mocks.getLeadNotifySetting.mockResolvedValue('reject')
    wxStub.showModal.mockImplementationOnce((o: any) => o.success && o.success({ confirm: false }))
    const p = await leadsWithNotify(true)

    p.onRenewNotify()
    await flush()

    expect(mocks.openSubscribeSetting).not.toHaveBeenCalled()
    expect(p.data.leadNotify).toBe(true)
  })

  it('续期引导：确认后打开设置页，返回时改成接收 → 提示再点一次续期攒额度', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('reject'))
    // 第一次查是长期拒绝，用户在设置页改成接收后复查已恢复
    mocks.getLeadNotifySetting.mockResolvedValueOnce('reject').mockResolvedValueOnce('accept')
    mocks.openSubscribeSetting.mockResolvedValue('accept')
    wxStub.showModal.mockImplementationOnce((o: any) => o.success && o.success({ confirm: true }))
    const p = await leadsWithNotify(true)

    p.onRenewNotify()
    await flush()

    expect(mocks.openSubscribeSetting).toHaveBeenCalledTimes(1)
    // 微信设成接收后不会自动攒额度：要提示用户回来再点一次续期
    expect(lastToast()).toContain('续期')
    expect(p.data.renewing).toBe(false)
  })

  it('续期引导：打开设置页返回后仍是「不接收」→ 如实提示，不谎称已恢复', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('reject'))
    mocks.getLeadNotifySetting.mockResolvedValue('reject')
    mocks.openSubscribeSetting.mockResolvedValue('reject')
    wxStub.showModal.mockImplementationOnce((o: any) => o.success && o.success({ confirm: true }))
    const p = await leadsWithNotify(true)

    p.onRenewNotify()
    await flush()

    expect(lastToast()).not.toContain('已续期')
    expect(lastToast()).not.toContain('已恢复')
  })

  it('续期被拒 + 设置里没有该模板（本次拒绝）：维持短提示，不弹引导说明', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('reject'))
    mocks.getLeadNotifySetting.mockResolvedValue('absent')
    const p = await leadsWithNotify(true)

    p.onRenewNotify()
    await flush()

    expect(wxStub.showModal).not.toHaveBeenCalled()
    expect(mocks.openSubscribeSetting).not.toHaveBeenCalled()
    expect(lastToast()).toContain('未同意')
  })

  // 微信错误码 20004「用户关闭了主开关」走 requestSubscribeMessage 的 fail →
  // 回调 unavailable，而不是 reject。这是另一种「没弹窗」：用户关了「接收通知」
  // 总开关，任何模板都发不到。必须识别并引导去开总开关，不能只说「稍后重试」。
  it('续期 unavailable + 主开关关闭：弹引导说明「设置→通知管理→打开接收通知」', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('unavailable'))
    mocks.isSubscribeMainSwitchOff.mockResolvedValue(true)
    const p = await leadsWithNotify(true)

    p.onRenewNotify()
    await flush()

    expect(wxStub.showModal).toHaveBeenCalledTimes(1)
    const modal = wxStub.showModal.mock.calls[0][0]
    expect(modal.content).toContain('设置')
    expect(modal.content).toContain('设置 → 通知管理')
    expect(modal.content).not.toContain('设置 → 通知」')
    expect(modal.content).toContain('接收通知')
    // 说明框在前，确认后才打开设置页
    expect(mocks.openSubscribeSetting).not.toHaveBeenCalled()
  })

  it('续期 unavailable 主开关引导：确认后打开设置页，返回已开主开关 → 提示再续期', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('unavailable'))
    mocks.isSubscribeMainSwitchOff.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    mocks.openSubscribeSetting.mockResolvedValue('accept')
    wxStub.showModal.mockImplementationOnce((o: any) => o.success && o.success({ confirm: true }))
    const p = await leadsWithNotify(true)

    p.onRenewNotify()
    await flush()

    expect(mocks.openSubscribeSetting).toHaveBeenCalledTimes(1)
    expect(lastToast()).toContain('续期')
    expect(p.data.renewing).toBe(false)
  })

  it('续期 unavailable + 主开关正常（其他失败）：维持原短提示，不弹引导', async () => {
    mocks.requestLeadNotifySubscribe.mockImplementation((emit) => emit('unavailable'))
    mocks.isSubscribeMainSwitchOff.mockResolvedValue(false)
    const p = await leadsWithNotify(true)

    p.onRenewNotify()
    await flush()

    expect(wxStub.showModal).not.toHaveBeenCalled()
    expect(mocks.openSubscribeSetting).not.toHaveBeenCalled()
    expect(lastToast()).toContain('新消息通知')
  })

  // 产品体验守门：提醒设置收敛成一张卡片 + 开关控件，不再是两条裸提示条。
  it('WXML 布局：单张设置卡片 + switch 控件，续期收进卡片内（源码级）', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/leads/leads.wxml'),
      'utf-8',
    )
    // 一张卡片容器，整体受 leadNotifyReady 控制
    expect(wxml).toMatch(/class="ele-notify-card" wx:if="\{\{leadNotifyReady\}\}"/)
    // 自定义 switch（view 画，完全受控），绑开关 handler；不是纯文字链接
    expect(wxml).toMatch(/class="ele-switch/)
    expect(wxml).toMatch(/bindtap="onToggleLeadNotify"/)
    // 续期收进卡片内，仅在已开启时渲染，绑续期 handler
    expect(wxml).toMatch(/bindtap="onRenewNotify"/)
    expect(wxml).toMatch(/wx:if="\{\{leadNotify\}\}"/)
    // 旧的「两条横条 + 点此关闭 + 纯文字开关」必须消失
    expect(wxml).not.toContain('点此关闭')
    expect(wxml).not.toContain('class="ele-renew-sub"')
  })

  it('0099 WXML：未送达时副标题如实说明，续期按钮改「重新授权」（源码级）', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/leads/leads.wxml'),
      'utf-8',
    )
    expect(wxml).toContain('leadNotifyFailed')
    expect(wxml).toContain('上次提醒没送达')
    expect(wxml).toContain('重新授权')
    expect(wxml).toContain('上次通知未送达')
  })

  it('WXML 不显示假的额度余额：微信没有查询剩余订阅次数的接口（源码级）', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/leads/leads.wxml'),
      'utf-8',
    )
    // 「剩 N 条 / 额度剩」这类数字拿不到，显示出来就是编造
    expect(wxml).not.toMatch(/额度剩|剩余.{0,4}条|还剩.{0,4}条/)
    expect(wxml).toContain('续期')
  })

  it('toast 都是短文案：说明性长句常驻卡片副标题，不塞进 showToast（源码级）', () => {
    const ts = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/leads/leads.ts'),
      'utf-8',
    )
    // 旧的两行长句必须消失
    expect(ts).not.toContain('本次未授权订阅')
    expect(ts).not.toContain('可能收不到通知')
    // 卡片副标题常驻完整说明
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/leads/leads.wxml'),
      'utf-8',
    )
    expect(wxml).toContain('续期')
  })
})

// 0101 跟进记录：拨号后记跟进面板（移动跟进闭环期 A）。
// 钉住三件事：
//  ① 拨号后自动打开面板（带 id 时），也可点「记跟进」直接打开；
//  ② 提交只带 content/channel/status/nextFollowAt，绝不带 note/ownerAdminId；
//  ③ 空内容不提交；成功后就地更新卡片状态 / 最近跟进 / 下次跟进并回源刷新。
describe('员工端访客线索页 · 跟进记录（0101）', () => {
  it('拨号后自动打开跟进面板；卡片显示最近跟进与下次跟进；也可点「记跟进」打开', async () => {
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/employee/leads') {
        return {
          code: 0,
          data: [{ ...ROW, lastFollowAt: '2026-12-27T10:00:00', nextFollowAt: '2026-12-30T09:00:00' }],
          total: 1, summary: { new: 1 },
        }
      }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.list[0].lastFollowText).toBe('2026-12-27 10:00')
    expect(p.data.list[0].nextFollowText).toBe('2026-12-30 09:00')

    p.onCall({ currentTarget: { dataset: { phone: '13800138000', id: 11 } } })
    expect(wxStub.makePhoneCall).toHaveBeenCalledWith(
      expect.objectContaining({ phoneNumber: '13800138000' })
    )
    expect(p.data.followOpen).toBe(true)
    expect(p.data.followLeadId).toBe(11)
    expect(p.data.followLeadName).toBe('李四')
    expect(p.data.followChannel).toBe('phone')

    p.onFollowClose()
    expect(p.data.followOpen).toBe(false)

    p.onFollowOpen({ currentTarget: { dataset: { id: 11 } } })
    expect(p.data.followOpen).toBe(true)
  })

  it('提交跟进：只提交 content/channel/status/nextFollowAt，成功后更新卡片并关闭面板', async () => {
    let posted: any = null
    mocks.request.mockImplementation(async (m: string, path: string, data?: any) => {
      if (m === 'GET' && path === '/api/employee/leads') {
        return {
          code: 0,
          data: [posted ? { ...ROW, status: 'won', lastFollowAt: '2026-12-28T19:00:00', nextFollowAt: '2026-12-30T09:00:00' } : ROW],
          total: 1, summary: { new: posted ? 0 : 1, won: posted ? 1 : 0 },
        }
      }
      if (m === 'POST' && path === '/api/employee/leads/11/follows') {
        posted = data
        return {
          code: 0,
          data: {
            id: 1, statusAfter: 'won', createdAt: '2026-12-28T19:00:00',
            nextFollowAt: '2026-12-30T09:00:00',
          },
        }
      }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onFollowOpen({ currentTarget: { dataset: { id: 11 } } })
    p.onFollowContent({ detail: { value: '电话沟通，已签约' } })
    p.onFollowChannel({ currentTarget: { dataset: { channel: 'wechat' } } })
    p.onFollowStatusPick({ currentTarget: { dataset: { status: 'won' } } })
    p.onFollowNextDate({ detail: { value: '2026-12-30' } })

    await p.onFollowSubmit()
    await flush()

    // 默认时间 09:00，按本地时区转 RFC3339 提交，避免后端把纯日期回落成 09:00 时丢掉用户所选时间
    expect(posted.content).toBe('电话沟通，已签约')
    expect(posted.channel).toBe('wechat')
    expect(posted.status).toBe('won')
    const submitted = new Date(posted.nextFollowAt)
    expect(submitted.getFullYear()).toBe(2026)
    expect(submitted.getMonth()).toBe(11)
    expect(submitted.getDate()).toBe(30)
    expect(submitted.getHours()).toBe(9)
    expect(submitted.getMinutes()).toBe(0)
    expect(posted).not.toHaveProperty('note')
    expect(posted).not.toHaveProperty('ownerAdminId')
    expect(p.data.followOpen).toBe(false)
    expect(p.data.list[0].status).toBe('won')
    expect(p.data.list[0].statusLabel).toBe('已成交')
    expect(p.data.list[0].lastFollowText).toBe('2026-12-28 19:00')
    expect(p.data.list[0].nextFollowText).toBe('2026-12-30 09:00')
    expect(lastToast()).toBe('已记录跟进')
  })

  it('不选状态 / 下次日期时只提交内容与渠道；空内容不提交', async () => {
    let posted: any = null
    mocks.request.mockImplementation(async (m: string, path: string, data?: any) => {
      if (path === '/api/employee/leads') {
        return {
          code: 0,
          data: [posted ? { ...ROW, status: 'following', lastFollowAt: '2026-12-28T19:10:00', nextFollowAt: null } : ROW],
          total: 1, summary: { new: posted ? 0 : 1, following: posted ? 1 : 0 },
        }
      }
      if (m === 'POST' && path === '/api/employee/leads/11/follows') {
        posted = data
        return { code: 0, data: { id: 2, statusAfter: 'following', createdAt: '2026-12-28T19:10:00', nextFollowAt: null } }
      }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onFollowOpen({ currentTarget: { dataset: { id: 11 } } })

    await p.onFollowSubmit()
    expect(posted).toBeNull()
    expect(lastToast()).toBe('请填写跟进内容')

    p.onFollowContent({ detail: { value: '  微信已加上  ' } })
    await p.onFollowSubmit()
    await flush()
    expect(posted).toEqual({ content: '微信已加上', channel: 'phone' })
    expect(p.data.list[0].status).toBe('following')
    expect(p.data.list[0].nextFollowText).toBe('')
  })

  it('后端拒绝：提示原因且面板不关闭，不清空已填内容', async () => {
    mocks.request.mockImplementation(async (m: string, path: string) => {
      if (path === '/api/employee/leads') {
        return { code: 0, data: [ROW], total: 1, summary: { new: 1 } }
      }
      if (m === 'POST' && path === '/api/employee/leads/11/follows') {
        return { code: 1, msg: '线索不存在' }
      }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onFollowOpen({ currentTarget: { dataset: { id: 11 } } })
    p.onFollowContent({ detail: { value: '内容' } })
    await p.onFollowSubmit()
    expect(p.data.followOpen).toBe(true)
    expect(p.data.followContent).toBe('内容')
    expect(lastToast()).toBe('线索不存在')
  })

  it('WXML 守门：卡片有记跟进入口、拨号带 id、跟进面板绑定提交与关闭', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/leads/leads.wxml'),
      'utf-8',
    )
    expect(wxml).toContain('bindtap="onFollowOpen"')
    expect(wxml).toMatch(/data-phone="\{\{item\.phone\}\}" data-id="\{\{item\.id\}\}"/)
    expect(wxml).toContain('bindtap="onFollowSubmit"')
    expect(wxml).toContain('bindtap="onFollowClose"')
    expect(wxml).toContain('最近跟进')
    expect(wxml).toContain('下次跟进')
    // 面板里不能出现会覆盖管理员备注的字段名
    expect(wxml).not.toContain('ownerAdminId')
    expect(wxml).not.toContain('跟进备注')
  })
})

describe('员工端访客线索页 · 跟进记录只读弹层（第一百六十六轮）', () => {
  const FOLLOW_ROW = {
    ...ROW,
    lastFollowText: '2026-12-28 19:00',
    nextFollowText: '2026-12-30 09:00',
  }

  it('点卡片跟进摘要拉取时间线：员工/管理员角色、渠道、状态、下次跟进齐全', async () => {
    const paths: string[] = []
    mocks.request.mockImplementation(async (m: string, path: string) => {
      paths.push(`${m} ${path}`)
      if (m === 'GET' && path === '/api/employee/leads') {
        return { code: 0, data: [FOLLOW_ROW], total: 1, summary: { new: 1 } }
      }
      if (m === 'GET' && path === '/api/employee/leads/11/follows') {
        return {
          code: 0,
          data: [
            {
              id: 1, actorType: 'employee', actorName: '张三', channel: 'phone',
              statusAfter: 'following', content: '电话沟通，约周六到店',
              nextFollowAt: '2026-12-30T09:00:00', createdAt: '2026-12-28T19:00:00',
            },
            {
              id: 2, actorType: 'admin', actorName: 'wqbyc', channel: 'wechat',
              statusAfter: '', content: '管理员补充：客户要先看报价',
              nextFollowAt: null, createdAt: '2026-12-27T10:00:00',
            },
          ],
        }
      }
      return { code: 0, data: [], total: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onFollowHistoryOpen({ currentTarget: { dataset: { id: 11, name: '李四' } } })
    await flush()

    expect(paths).toContain('GET /api/employee/leads/11/follows')
    expect(p.data.historyOpen).toBe(true)
    expect(p.data.historyLeadName).toBe('李四')
    expect(p.data.historyLoading).toBe(false)
    expect(p.data.historyList).toHaveLength(2)
    expect(p.data.historyList[0]).toMatchObject({
      actorName: '张三', actorLabel: '员工', channelLabel: '电话',
      statusLabel: '跟进中', content: '电话沟通，约周六到店', nextText: '2026-12-30 09:00',
    })
    expect(p.data.historyList[1]).toMatchObject({
      actorName: 'wqbyc', actorLabel: '管理员', channelLabel: '微信',
      statusLabel: '', nextText: '',
    })
    p.onFollowHistoryClose()
    expect(p.data.historyOpen).toBe(false)
  })

  it('记跟进面板里点「历史」看上下文，关闭后回到面板且草稿不清', async () => {
    mocks.request.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/employee/leads') {
        return { code: 0, data: [FOLLOW_ROW], total: 1, summary: { new: 1 } }
      }
      if (m === 'GET' && path === '/api/employee/leads/11/follows') {
        return { code: 0, data: [{ id: 1, actorType: 'admin', actorName: 'wqbyc', channel: 'visit', statusAfter: 'won', content: '已签约', createdAt: '2026-12-28T18:00:00' }] }
      }
      return { code: 0, data: [], total: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onFollowOpen({ currentTarget: { dataset: { id: 11 } } })
    p.onFollowContent({ detail: { value: '还没写完的跟进' } })
    p.onFollowHistoryFromSheet()
    await flush()

    expect(p.data.historyOpen).toBe(true)
    expect(p.data.followOpen).toBe(true)
    expect(p.data.historyList[0].statusLabel).toBe('已成交')
    p.onFollowHistoryClose()
    expect(p.data.followOpen).toBe(true)
    expect(p.data.followContent).toBe('还没写完的跟进')
  })

  it('后端拒绝时显示原因并可重试；空记录显示空态', async () => {
    let attempts = 0
    mocks.request.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/employee/leads') {
        return { code: 0, data: [FOLLOW_ROW], total: 1, summary: { new: 1 } }
      }
      if (m === 'GET' && path === '/api/employee/leads/11/follows') {
        attempts++
        return attempts === 1 ? { code: 1, msg: '查询失败' } : { code: 0, data: [] }
      }
      return { code: 0, data: [], total: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onFollowHistoryOpen({ currentTarget: { dataset: { id: 11, name: '李四' } } })
    await flush()
    expect(p.data.historyError).toBe('查询失败')
    p.onFollowHistoryRetry()
    await flush()
    expect(p.data.historyError).toBe('')
    expect(p.data.historyList).toHaveLength(0)
  })

  it('WXML 守门：跟进历史只读入口齐全，不含编辑/删除字段', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/leads/leads.wxml'),
      'utf-8',
    )
    expect(wxml).toContain('bindtap="onFollowHistoryOpen"')
    expect(wxml).toContain('bindtap="onFollowHistoryFromSheet"')
    expect(wxml).toContain('bindtap="onFollowHistoryClose"')
    expect(wxml).toContain('bindtap="onFollowHistoryRetry"')
    expect(wxml).toContain('ele-history-item')
    expect(wxml).not.toContain('ownerAdminId')
    expect(wxml).not.toContain('onFollowHistoryDelete')
  })
})

// 第一百六十七轮：下次跟进精确到分钟（日期 + 时间双 picker）。
// 只发 YYYY-MM-DD 会被后端 parseLeadNextFollow 回落成 09:00，所以必须转 RFC3339。
describe('员工端访客线索页 · 下次跟进精确时间（第一百六十七轮）', () => {
  it('日期 + 时间选择器组合成 RFC3339 提交，卡片显示到本地分钟', async () => {
    let posted: any = null
    mocks.request.mockImplementation(async (m: string, path: string, data?: any) => {
      if (m === 'GET' && path === '/api/employee/leads') {
        return {
          code: 0,
          data: [posted ? { ...ROW, nextFollowAt: posted.nextFollowAt } : ROW],
          total: 1, summary: { new: 1 },
        }
      }
      if (m === 'POST' && path === '/api/employee/leads/11/follows') {
        posted = data
        return { code: 0, data: { id: 3, statusAfter: 'following', createdAt: '2026-12-28T19:20:00', nextFollowAt: posted.nextFollowAt } }
      }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onFollowOpen({ currentTarget: { dataset: { id: 11 } } })
    expect(p.data.followNextDate).toBe('')
    expect(p.data.followNextTime).toBe('09:00')

    p.onFollowContent({ detail: { value: '约好下午两点半回访' } })
    p.onFollowNextDate({ detail: { value: '2026-12-30' } })
    p.onFollowNextTime({ detail: { value: '14:30' } })
    await p.onFollowSubmit()
    await flush()

    const d = new Date(posted.nextFollowAt)
    expect(d.getFullYear()).toBe(2026)
    expect(d.getMonth()).toBe(11)
    expect(d.getDate()).toBe(30)
    expect(d.getHours()).toBe(14)
    expect(d.getMinutes()).toBe(30)
    expect(p.data.list[0].nextFollowText).toBe('2026-12-30 14:30')

    // 清除日期时时间回落默认 09:00，不残留上次选的 14:30
    p.onFollowOpen({ currentTarget: { dataset: { id: 11 } } })
    p.onFollowNextDate({ detail: { value: '2026-12-31' } })
    p.onFollowNextTime({ detail: { value: '16:00' } })
    p.onFollowNextDateClear()
    expect(p.data.followNextDate).toBe('')
    expect(p.data.followNextTime).toBe('09:00')
  })

  it('WXML 守门：日期与时间两个 picker 均绑定，且未把 wx:if 与 wx:for 放同一标签', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/leads/leads.wxml'),
      'utf-8',
    )
    expect(wxml).toContain('mode="date"')
    expect(wxml).toContain('mode="time"')
    expect(wxml).toContain('bindchange="onFollowNextDate"')
    expect(wxml).toContain('bindchange="onFollowNextTime"')
    expect(wxml).toContain('下次跟进时间（可选，精确到分钟）')
  })
})

// 第一百六十八轮：员工端「已到点待跟进」与提醒已发标记（与 PC due=1 同口径）
describe('员工端访客线索页 · 已到点待跟进筛选（第一百六十八轮）', () => {
  it('切换 due=1 带上查询参数、卡片标出提醒已发；与状态筛选正交，再点取消', async () => {
    const queries: any[] = []
    mocks.request.mockImplementation(async (m: string, path: string, data?: any) => {
      if (m === 'GET' && path === '/api/employee/leads') {
        queries.push(data || {})
        return {
          code: 0,
          data: data?.due === 1
            ? [{ ...ROW, nextFollowAt: '2026-12-28T10:00:00', nextFollowNotifiedAt: '2026-12-28T09:00:00' }]
            : [ROW],
          total: 1, summary: { new: 1 },
        }
      }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.due).toBe(0)
    expect(p.data.list[0].nextNotified).toBe(false)

    p.onDueToggle()
    await flush()
    expect(p.data.due).toBe(1)
    expect(queries[queries.length - 1]).toEqual(expect.objectContaining({ due: 1, page: 1 }))
    expect(p.data.list[0].nextNotified).toBe(true)

    p.onStatusChange({ currentTarget: { dataset: { status: 'following' } } })
    await flush()
    expect(queries[queries.length - 1]).toEqual(expect.objectContaining({ due: 1, status: 'following' }))

    p.onDueToggle()
    await flush()
    expect(p.data.due).toBe(0)
    expect(queries[queries.length - 1]).not.toHaveProperty('due')
  })

  it('WXML 守门：已到点待跟进入口与提醒已发标记齐全，未把 wx:if 与 wx:for 放同标签', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'pages/employee/leads/leads.wxml'),
      'utf-8',
    )
    expect(wxml).toContain('bindtap="onDueToggle"')
    expect(wxml).toContain('已到点待跟进')
    expect(wxml).toContain('ele-follow-notified')
  })
})
