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
const HERE = dirname(fileURLToPath(import.meta.url))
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
  it('编辑线索先取详情再整表提交，备注与负责人原样回传', async () => {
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
      if (m === 'GET' && path === '/api/admin/lead-owners') {
        return { code: 0, data: [{ id: 2, username: '王管理' }] }
      }
      if (m === 'PUT') saved = true
      return { code: 0 }
    })

    const p = await load()
    p.onShow()
    await flush()
    p.onFollowEdit({ currentTarget: { dataset: { id: 7 } } })
    await flush()
    p.onFollowStatus({ currentTarget: { dataset: { status: 'following' } } })
    await p.onFollowSave()
    await flush()

    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')
    expect(put).toHaveLength(1)
    expect(put[0][1]).toBe('/api/admin/leads/7/follow')
    expect(put[0][2]).toEqual({
      status: 'following', ownerAdminId: 2, note: '已加微信，等报价',
    })
    // 回源后列表与计数同步到服务端口径。
    expect(p.data.follow).toBeNull()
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

  it('WXML 提供编辑弹层、记跟进与时间线入口，不再让用户回电脑后台', () => {
    const wxml = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../pages/admin/leads/leads.wxml'), 'utf8'
    )
    for (const binding of [
      'bindtap="onFollowEdit"', 'bindtap="onFollowStatus"', 'bindtap="onFollowOwner"',
      'bindinput="onFollowNote"', 'bindtap="onFollowSave"', 'bindtap="onFollowCancel"',
      'bindtap="onDueToggle"', 'bindtap="onFollowOpen"', 'bindtap="onRecordSubmit"',
      'bindtap="onRecordHistory"', 'bindtap="onFollowHistoryOpen"', 'bindtap="onHistoryClose"',
    ]) {
      expect(wxml, `缺少 ${binding}`).toContain(binding)
    }
    expect(wxml).toContain('item.ownerName')
    expect(wxml).toContain('item.note')
    expect(wxml).toContain('item.lastFollowText')
    expect(wxml).toContain('item.nextFollowText')
    expect(wxml).toContain('item.dueNow')
    expect(wxml).not.toContain('请在电脑后台')
  })
})

// 第一百七十八轮：管理员手机端补齐「记跟进 → 看时间线 → 到点筛选」闭环，
// 与 PC 的「记一条跟进」和员工端同一口径；记跟进只追加时间线，不覆盖备注与负责人。
describe('管理员线索页：到点筛选、记跟进与时间线', () => {
  function mockList(rows: any[]) {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/leads') {
        return { code: 0, data: rows, total: rows.length, summary: { new: 1, following: 1 } }
      }
      if (m === 'GET' && path === '/api/admin/lead-owners') return { code: 0, data: [] }
      return { code: 0 }
    })
  }

  it('「已到点待跟进」带 due=1 且与状态筛选正交，再点取消', async () => {
    mockList([ROW])
    const p = await load()
    p.onShow()
    await flush()

    mocks.adminRequest.mockClear()
    p.onDueToggle()
    await flush()
    expect(p.data.due).toBe(1)
    let call = mocks.adminRequest.mock.calls.find((c: any[]) => c[1] === '/api/admin/leads')
    expect(call[2]).toEqual(expect.objectContaining({ page: 1, due: 1 }))
    expect(call[2].status).toBeUndefined()

    mocks.adminRequest.mockClear()
    p.onStatusChange({ currentTarget: { dataset: { status: 'following' } } })
    await flush()
    call = mocks.adminRequest.mock.calls.find((c: any[]) => c[1] === '/api/admin/leads')
    expect(call[2]).toEqual(expect.objectContaining({ status: 'following', due: 1 }))

    mocks.adminRequest.mockClear()
    p.onDueToggle()
    await flush()
    expect(p.data.due).toBe(0)
    call = mocks.adminRequest.mock.calls.find((c: any[]) => c[1] === '/api/admin/leads')
    expect(call[2].due).toBeUndefined()
  })

  it('卡片摘要映射最近/下次跟进；未终结且已到点才标已到点，已成交不标', async () => {
    const past = '2020-01-01T09:00:00'
    const future = '2099-01-01T09:00:00'
    mockList([
      { ...ROW, id: 1, status: 'following', lastFollowAt: '2026-12-01T10:00:00', nextFollowAt: past },
      { ...ROW, id: 2, status: 'won', lastFollowAt: '2026-12-01T10:00:00', nextFollowAt: past },
      { ...ROW, id: 3, status: 'new', nextFollowAt: future, nextFollowNotifiedAt: '2026-12-28T09:00:00' },
    ])
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.list[0].lastFollowText).toBe('2026-12-01 10:00')
    expect(p.data.list[0].nextFollowText).toBe('2020-01-01 09:00')
    expect(p.data.list[0].dueNow).toBe(true)
    expect(p.data.list[1].dueNow).toBe(false)
    expect(p.data.list[2].dueNow).toBe(false)
    expect(p.data.list[2].nextNotified).toBe(true)
    expect(p.data.list[2].lastFollowText).toBe('')
  })

  it('记跟进弹层默认渠道电话、不改状态；空内容不提交', async () => {
    mockList([ROW])
    const p = await load()
    p.onShow()
    await flush()
    p.onFollowOpen({ currentTarget: { dataset: { id: 7 } } })
    expect(p.data.recordOpen).toBe(true)
    expect(p.data.recordChannel).toBe('phone')
    expect(p.data.recordStatus).toBe('')
    expect(p.data.recordNextDate).toBe('')
    expect(p.data.recordNextTime).toBe('09:00')

    mocks.adminRequest.mockClear()
    await p.onRecordSubmit()
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '请填写跟进内容' }))
    expect(mocks.adminRequest.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/admin/leads/7/follows')).toHaveLength(0)
  })

  it('记跟进提交渠道/状态/下次跟进（本地分钟转 ISO），成功后关闭并就地更新摘要', async () => {
    mockList([ROW])
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/leads') {
        return { code: 0, data: [ROW], total: 1, summary: { new: 1 } }
      }
      if (m === 'GET' && path === '/api/admin/lead-owners') return { code: 0, data: [] }
      if (m === 'POST' && path === '/api/admin/leads/7/follows') {
        return {
          code: 0,
          data: {
            id: 99, actorName: '王管理', actorType: 'admin', channel: 'wechat',
            statusAfter: 'following', content: '已加微信', createdAt: '2026-12-29T15:20:00',
            nextFollowAt: '2026-12-30T14:30:00',
          },
        }
      }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onFollowOpen({ currentTarget: { dataset: { id: 7 } } })
    p.onRecordChannel({ currentTarget: { dataset: { channel: 'wechat' } } })
    p.onRecordStatusPick({ currentTarget: { dataset: { status: 'following' } } })
    p.onRecordNextDate({ detail: { value: '2026-12-30' } })
    p.onRecordNextTime({ detail: { value: '14:30' } })
    p.onRecordContent({ detail: { value: '  已加微信，约明天下午再聊  ' } })
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalled()

    await p.onRecordSubmit()
    await flush()

    const post = mocks.adminRequest.mock.calls.filter(
      (c: any[]) => c[0] === 'POST' && c[1] === '/api/admin/leads/7/follows')
    expect(post).toHaveLength(1)
    expect(post[0][2]).toEqual({
      content: '已加微信，约明天下午再聊',
      channel: 'wechat',
      status: 'following',
      nextFollowAt: new Date(2026, 11, 30, 14, 30).toISOString(),
    })
    expect(p.data.recordOpen).toBe(false)
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '已记录跟进' }))
  })

  it('记跟进被后端拒绝时提示原因、不关弹层且保留已填内容', async () => {
    mockList([ROW])
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/leads') {
        return { code: 0, data: [ROW], total: 1, summary: { new: 1 } }
      }
      if (m === 'GET' && path === '/api/admin/lead-owners') return { code: 0, data: [] }
      if (m === 'POST' && path === '/api/admin/leads/7/follows') {
        return { code: 1, msg: '请填写跟进内容（最多 500 字）' }
      }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onFollowOpen({ currentTarget: { dataset: { id: 7 } } })
    p.onRecordContent({ detail: { value: '补记一条' } })
    await p.onRecordSubmit()
    expect(p.data.recordOpen).toBe(true)
    expect(p.data.recordContent).toBe('补记一条')
    expect(wxStub.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: '请填写跟进内容（最多 500 字）' })
    )
  })

  it('跟进时间线按管理员/员工、渠道、状态、下次跟进映射；失败可重试', async () => {
    mockList([ROW])
    let failOnce = true
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/leads') {
        return { code: 0, data: [ROW], total: 1, summary: { new: 1 } }
      }
      if (m === 'GET' && path === '/api/admin/lead-owners') return { code: 0, data: [] }
      if (m === 'GET' && path === '/api/admin/leads/7/follows') {
        if (failOnce) {
          failOnce = false
          return { code: 1, msg: '查询失败' }
        }
        return {
          code: 0,
          data: [
            {
              id: 2, actorType: 'admin', actorName: '王管理', channel: 'phone',
              statusAfter: 'following', content: '电话沟通，明天到店', createdAt: '2026-12-29T11:05:00',
              nextFollowAt: '2026-12-30T09:00:00',
            },
            {
              id: 1, actorType: 'employee', actorName: '张三', channel: 'wechat',
              statusAfter: 'new', content: '微信已加', createdAt: '2026-12-28T08:00:00',
              nextFollowAt: null,
            },
          ],
        }
      }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onFollowHistoryOpen({ currentTarget: { dataset: { id: 7, name: '李四' } } })
    await flush()
    expect(p.data.historyOpen).toBe(true)
    expect(p.data.historyError).toBe('查询失败')
    expect(p.data.historyList).toEqual([])

    p.onHistoryRetry()
    await flush()
    expect(p.data.historyError).toBe('')
    expect(p.data.historyList).toHaveLength(2)
    expect(p.data.historyList[0]).toEqual(expect.objectContaining({
      actorName: '王管理', actorLabel: '管理员', channelLabel: '电话',
      statusLabel: '跟进中', content: '电话沟通，明天到店',
      timeText: '2026-12-29 11:05', nextText: '2026-12-30 09:00',
    }))
    expect(p.data.historyList[1]).toEqual(expect.objectContaining({
      actorName: '张三', actorLabel: '员工', channelLabel: '微信', nextText: '',
    }))
    p.onHistoryClose()
    expect(p.data.historyOpen).toBe(false)
  })

  it('记跟进面板点「历史」叠开时间线，关掉历史后草稿仍在', async () => {
    mockList([ROW])
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/leads') {
        return { code: 0, data: [ROW], total: 1, summary: { new: 1 } }
      }
      if (m === 'GET' && path === '/api/admin/lead-owners') return { code: 0, data: [] }
      if (m === 'GET' && path === '/api/admin/leads/7/follows') return { code: 0, data: [] }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onFollowOpen({ currentTarget: { dataset: { id: 7 } } })
    p.onRecordContent({ detail: { value: '写到一半' } })
    p.onRecordHistory()
    await flush()
    expect(p.data.historyOpen).toBe(true)
    expect(p.data.historyList).toEqual([])
    p.onHistoryClose()
    expect(p.data.historyOpen).toBe(false)
    expect(p.data.recordOpen).toBe(true)
    expect(p.data.recordContent).toBe('写到一半')
  })
})

describe('管理员线索页：从线索转化看板下钻', () => {
  it('onLoad 带来源/员工/日期时随首屏请求下发，并展示可清除的筛选说明', async () => {
    const p = await load()
    p.onLoad({ source: 'scan', staffId: '10', from: '2026-12-25', to: '2026-12-31' })
    p.onShow()
    await flush()
    expect(p.data.drillActive).toBe(true)
    expect(p.data.drillLabel).toBe('来源 扫码 · 员工 #10 · 2026-12-25 至 2026-12-31')
    const call = mocks.adminRequest.mock.calls.filter((c: any[]) => c[1] === '/api/admin/leads')[0]
    expect(call[2]).toEqual(expect.objectContaining({
      page: 1, size: 20, source: 'scan', staffId: 10, from: '2026-12-25', to: '2026-12-31',
    }))
  })

  it('单日下钻（从趋势当天跳来）说明只显示一天；清除后重查不再带下钻参数', async () => {
    const p = await load()
    p.onLoad({ from: '2026-12-29', to: '2026-12-29' })
    p.onShow()
    await flush()
    expect(p.data.drillLabel).toBe('2026-12-29')
    mocks.adminRequest.mockClear()
    p.onDrillClear()
    await flush()
    expect(p.data.drillActive).toBe(false)
    expect(p.data.drillLabel).toBe('')
    const call = mocks.adminRequest.mock.calls.filter((c: any[]) => c[1] === '/api/admin/leads')[0]
    expect(call[2].source).toBeUndefined()
    expect(call[2].staffId).toBeUndefined()
    expect(call[2].from).toBeUndefined()
    expect(call[2].to).toBeUndefined()
  })

  it('非法参数忽略：非数字员工 / 坏日期 / 可疑来源 / 单边日期都不生效', async () => {
    const p = await load()
    p.onLoad({ source: '<script>', staffId: 'abc', from: '2026-13-99', to: '2026-12-31' })
    expect(p.data.drillActive).toBe(false)
    p.onLoad({ from: 'bad', to: '2026-12-31' })
    expect(p.data.drillActive).toBe(false)
    p.onShow()
    await flush()
    const call = mocks.adminRequest.mock.calls.filter((c: any[]) => c[1] === '/api/admin/leads')[0]
    expect(call[2].source).toBeUndefined()
    expect(call[2].staffId).toBeUndefined()
    expect(call[2].from).toBeUndefined()
    expect(call[2].to).toBeUndefined()
  })

  it('无参数入口不显示下钻筛选条；WXML 有筛选条与清除入口、空态文案区分', async () => {
    const p = await load()
    p.onLoad({})
    p.onShow()
    await flush()
    expect(p.data.drillActive).toBe(false)
    const wxml = readFileSync(resolve(HERE, '../pages/admin/leads/leads.wxml'), 'utf-8')
    for (const needle of ['wx:if="{{drillActive}}"', 'bindtap="onDrillClear"', 'drillLabel', '当前筛选下没有线索']) {
      expect(wxml, needle).toContain(needle)
    }
    const css = readFileSync(resolve(HERE, '../pages/admin/leads/leads.wxss'), 'utf-8')
    expect(css).toContain('.ale-drill')
    expect(css).toContain('.ale-drill-clear')
  })
})
