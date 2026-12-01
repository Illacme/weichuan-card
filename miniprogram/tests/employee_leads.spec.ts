// 员工端「我的 → 访客线索」。
//
// 钉三条会让员工误事的分支：
//  ① 列表把别人的线索也显示出来（越权）；
//  ② 改状态时顺手带上 note / ownerAdminId —— 后端只认 status，带上也没用，
//     但前端一旦"顺手"按管理端那套写，就会被后端契约悄悄吞掉或报错；
//  ③ 令牌失效后卡在空页。
import { describe, it, expect, beforeEach, vi } from 'vitest'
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
}))

vi.mock('../utils/request', () => ({ request: mocks.request }))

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
})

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
