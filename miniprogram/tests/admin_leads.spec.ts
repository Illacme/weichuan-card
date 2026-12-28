// 小程序「企业管理 → 访客线索」。
//
// 钉三类会让管理员丢单的分支：
// ① 未登录先闪数据；② 切筛选时旧响应盖新列表；③ 改状态时把备注写成空串
// （PUT /follow 是全字段覆盖，列表 DTO 不带备注原文，必须先取详情再提交）。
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
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  hasAdminToken: mocks.hasAdminToken,
}))
vi.mock('../utils/adminEntry', () => ({
  HOME_PAGE: '/pages/admin/home/home',
  LOGIN_PAGE: '/pages/admin/login/login',
  endAdminSession: mocks.endAdminSession,
}))

const SIGNAL = expect.objectContaining({ aborted: expect.any(Boolean) })
let wxStub: any

// 时间刻意不带时区偏移：断言的是「按本机时区格式化」这一层，
// 写死 +08:00 会让 CI（UTC runner）与本地（东八区）得出不同小时数。
const ROW = {
  id: 7, companyId: 1, staffId: 3, staffName: '张三', source: 'poster',
  status: 'new', ownerAdminId: 2, ownerName: '王管理',
  name: '李四', phone: '13800138000', need: '想了解维保报价',
  createdAt: '2026-11-30T09:05:00',
}

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  const installed = installWx()
  wxStub = installed.wx
  installApp({ myStaffId: 0 })
  // harness 不预置拨号：这里补一个记录器，断言「用的是列表行号码」。
  wxStub.makePhoneCall = vi.fn()
  wxStub.enableAlertBeforeUnload = vi.fn()
  wxStub.disableAlertBeforeUnload = vi.fn()
  mocks.adminRequest.mockReset()
  mocks.adminRequest.mockResolvedValue({ code: 0, data: [], total: 0 })
  mocks.hasAdminToken.mockReset()
  mocks.hasAdminToken.mockReturnValue(true)
  mocks.endAdminSession.mockClear()
})

async function load() {
  await import('../pages/admin/leads/leads')
  return makeInstance(capturedPage())
}

describe('访客线索页', () => {
  it('未登录当帧跳登录页，零请求', async () => {
    mocks.hasAdminToken.mockReturnValue(false)
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.ready).toBe(false)
    expect(mocks.adminRequest).not.toHaveBeenCalled()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })

  it('列表按服务端 summary 出计数，来源翻中文、时间到分钟', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/leads') {
        return {
          code: 0, data: [ROW], total: 1, page: 1, size: 20,
          summary: { new: 4, following: 2, won: 1, lost: 3 },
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
    // 全部 = 四档之和；切筛选时这些数字不跟着变，否则「待联系 0」会误导。
    expect(p.data.statuses.map((s: any) => [s.key, s.count])).toEqual([
      ['all', 10], ['new', 4], ['following', 2], ['won', 1], ['lost', 3],
    ])
    expect(mocks.adminRequest.mock.calls[0][3]).toEqual(SIGNAL)
  })

  it('首次成功加载后上报已读（POST /api/admin/leads/seen），切筛选不重复', async () => {
    const p = await load()
    p.onShow()
    await flush()
    const seen = () => mocks.adminRequest.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/admin/leads/seen')
    expect(seen()).toHaveLength(1)
    p.onStatusChange({ currentTarget: { dataset: { status: 'won' } } })
    await flush()
    expect(seen(), '切筛选/翻页不重复上报已读').toHaveLength(1)
  })

  it('上报已读失败不阻断列表，重新进入会再上报一次', async () => {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (path === '/api/admin/leads') {
        return { code: 0, data: [ROW], total: 1, summary: { new: 1 } }
      }
      if (m === 'POST' && path === '/api/admin/leads/seen') throw new Error('net')
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.error).toBe('')
    expect(p.data.list).toHaveLength(1)
    const seenCount = () => mocks.adminRequest.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/admin/leads/seen').length
    expect(seenCount()).toBe(1)
    p.onShow()
    await flush()
    expect(seenCount()).toBe(2)
  })

  it('切状态筛选带 status 参数并清空旧列表', async () => {
    const p = await load()
    p.onShow()
    await flush()
    mocks.adminRequest.mockClear()
    p.onStatusChange({ currentTarget: { dataset: { status: 'won' } } })
    await flush()
    expect(p.data.list).toEqual([])
    const call = mocks.adminRequest.mock.calls[0]
    expect(call[0]).toBe('GET')
    expect(call[1]).toBe('/api/admin/leads')
    expect(call[2]).toEqual(expect.objectContaining({ status: 'won', page: 1 }))
  })

  // 核心守门：列表 DTO 不带备注原文，直接拿列表行提交会把管理员在 PC 上写的
  // 跟进备注清成空串——这种丢数据不报错，最难被发现。
  it('改状态先取详情再整表提交，备注与负责人原样回传', async () => {
    // 服务端保存后再回源：真实环境列表会带新状态，这里用标志模拟同一件事。
    let saved = false
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/leads') {
        return {
          code: 0, data: [{ ...ROW, status: saved ? 'following' : 'new' }],
          total: 1, summary: { new: saved ? 0 : 1, following: saved ? 1 : 0 },
        }
      }
      if (m === 'GET' && path === '/api/admin/leads/7') {
        return { code: 0, data: { ...ROW, note: '已加微信，等报价', ownerAdminId: 2 } }
      }
      if (m === 'PUT') saved = true
      return { code: 0 }
    })
    wxStub.showActionSheet = vi.fn((o: any) => o.success({ tapIndex: 0 }))

    const p = await load()
    p.onShow()
    await flush()
    p.onFollow({ currentTarget: { dataset: { id: 7 } } })
    await flush()

    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')
    expect(put).toHaveLength(1)
    expect(put[0][1]).toBe('/api/admin/leads/7/follow')
    expect(put[0][2]).toEqual({
      status: 'following', ownerAdminId: 2, note: '已加微信，等报价',
    })
    // 回源后列表与计数同步到服务端口径。
    expect(p.data.list[0].status).toBe('following')
    expect(p.data.statuses[1].count).toBe(0)
  })

  it('拨号用列表行号码，不让管理员手抄', async () => {
    mocks.adminRequest.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/admin/leads') {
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

// P0：访客线索闭环下沉小程序——管理员在手机上就能指派负责人、写跟进备注，
// 不必再回电脑后台。PUT /follow 是全字段覆盖，任何一次提交都必须带齐
// status / ownerAdminId / note，否则会把别人写的备注冲掉。
describe('访客线索跟进弹层（备注 + 负责人指派）', () => {
  const DETAIL = { ...ROW, status: 'new', ownerAdminId: 2, ownerName: '王管理', note: '已加微信，等报价' }
  const OWNERS = [{ id: 2, username: '王管理' }, { id: 5, username: '李管理' }]

  function mockFollowEnv() {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/leads') {
        return { code: 0, data: [{ ...ROW, note: DETAIL.note }], total: 1, summary: { new: 1 } }
      }
      if (m === 'GET' && path === '/api/admin/leads/7') return { code: 0, data: DETAIL }
      if (m === 'GET' && path === '/api/admin/lead-owners') return { code: 0, data: OWNERS }
      return { code: 0 }
    })
  }

  it('进入跟进弹层先取详情与负责人列表，回显状态、负责人和备注原文', async () => {
    mockFollowEnv()
    const p = await load()
    p.onShow()
    await flush()
    p.onFollowEdit({ currentTarget: { dataset: { id: 7 } } })
    await flush()
    expect(p.data.follow).toEqual(expect.objectContaining({
      id: 7, status: 'new', ownerAdminId: 2, note: '已加微信，等报价',
    }))
    expect(p.data.owners).toEqual(OWNERS)
    expect(wxStub.enableAlertBeforeUnload).not.toHaveBeenCalled()
  })

  it('改状态、改负责人、写备注后整表提交，成功后关闭弹层并刷新列表', async () => {
    mockFollowEnv()
    const saved = { status: 'following', ownerAdminId: 5, note: '已电话确认，下周到访' }
    mocks.adminRequest.mockImplementation(async (m: string, path: string, body?: any) => {
      if (m === 'GET' && path === '/api/admin/leads') {
        return { code: 0, data: [{ ...ROW, ...saved }], total: 1, summary: { following: 1 } }
      }
      if (m === 'GET' && path === '/api/admin/leads/7') return { code: 0, data: DETAIL }
      if (m === 'GET' && path === '/api/admin/lead-owners') return { code: 0, data: OWNERS }
      if (m === 'PUT' && path === '/api/admin/leads/7/follow') return { code: 0 }
      return { code: 0, data: [] }
    })
    wxStub.showActionSheet = vi.fn((o: any) => o.success({ tapIndex: 2 })) // 未分配 / 王管理 / 李管理

    const p = await load()
    p.onShow()
    await flush()
    p.onFollowEdit({ currentTarget: { dataset: { id: 7 } } })
    await flush()

    p.onFollowStatus({ currentTarget: { dataset: { status: 'following' } } })
    p.onFollowOwner()
    expect(wxStub.showActionSheet.mock.calls[0][0].itemList).toEqual(['未分配', '王管理', '李管理'])
    p.onFollowNote({ detail: { value: saved.note } })
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalledTimes(1)

    await p.onFollowSave()
    await flush()
    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')
    expect(put).toHaveLength(1)
    expect(put[0][1]).toBe('/api/admin/leads/7/follow')
    expect(put[0][2]).toEqual(saved)
    expect(p.data.follow).toBeNull()
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()
    expect(p.data.list[0].status).toBe('following')
  })

  it('备注超过 500 字截断；取消跟进弹层丢弃改动并关闭离开确认', async () => {
    mockFollowEnv()
    const p = await load()
    p.onShow()
    await flush()
    p.onFollowEdit({ currentTarget: { dataset: { id: 7 } } })
    await flush()
    p.onFollowNote({ detail: { value: '字'.repeat(520) } })
    expect(p.data.follow.note.length).toBe(500)
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalled()
    wxStub.disableAlertBeforeUnload.mockClear()
    p.onFollowCancel()
    expect(p.data.follow).toBeNull()
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()
  })

  it('WXML 提供跟进弹层与卡片负责人/备注展示，不再让用户回电脑后台', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../pages/admin/leads/leads.wxml'), 'utf8'
    )
    expect(wxml).toContain('bindtap="onFollowEdit"')
    expect(wxml).toContain('bindtap="onFollowStatus"')
    expect(wxml).toContain('bindtap="onFollowOwner"')
    expect(wxml).toContain('bindinput="onFollowNote"')
    expect(wxml).toContain('bindtap="onFollowSave"')
    expect(wxml).toContain('bindtap="onFollowCancel"')
    expect(wxml).toContain('item.ownerName')
    expect(wxml).toContain('item.note')
    expect(wxml).not.toContain('请在电脑后台')
  })
})
