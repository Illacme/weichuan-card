// utils/track：埋点统一入口的载荷与边界纪律。
// 这些是「静默约定」——写错不报错，只会在后台统计里表现为对不上账，
// 所以用测试钉住。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
  store: {} as Record<string, unknown>,
}))
vi.mock('../utils/request', () => ({ request: mocks.request }))

beforeEach(() => {
  vi.resetModules()
  mocks.request.mockClear()
  for (const k of Object.keys(mocks.store)) delete mocks.store[k]
  vi.stubGlobal('wx', {
    getStorageSync: (k: string) => mocks.store[k],
    setStorageSync: (k: string, v: unknown) => { mocks.store[k] = v },
  })
})
afterEach(() => { vi.unstubAllGlobals() })

async function loadTrack() {
  return await import('../utils/track')
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// 载荷形状守门：必填的匿名维度之外不许冒出多余字段。
function lastPayload(extra: Record<string, unknown> = {}) {
  const args = mocks.request.mock.calls[mocks.request.mock.calls.length - 1]
  expect(args[0]).toBe('POST')
  expect(args[1]).toBe('/api/stat/track')
  const payload = args[2]
  expect(payload.visitor).toMatch(UUID_RE)
  expect(payload.sessionId).toMatch(UUID_RE)
  expect(Object.keys(payload).sort()).toEqual(
    Object.keys({ staffId: 1, eventType: 'visit', ...extra, visitor: 1, sessionId: 1 }).sort()
  )
  return payload
}

describe('utils/track', () => {
  it('targetId>0 时带上该字段（TOP 榜聚合的依据）', async () => {
    const { track } = await loadTrack()

    track('project_view', 42, 7)

    expect(lastPayload({ targetId: 7 })).toMatchObject({
      staffId: 42,
      eventType: 'project_view',
      targetId: 7,
    })
  })

  // targetId=0 表示事件没有关联对象，按协议省略，后端缺省按 0 处理
  it('targetId 为 0 时省略该字段', async () => {
    const { track } = await loadTrack()

    track('visit', 42)

    expect(lastPayload()).toMatchObject({ staffId: 42, eventType: 'visit' })
  })

  // 统计按员工聚合：staffId=0 的事件没有归属，进了后台只是对不上账的噪声
  it('staffId 为 0：丢弃不发请求', async () => {
    const { track } = await loadTrack()

    track('visit', 0)

    expect(mocks.request).not.toHaveBeenCalled()
  })

  // 后端白名单是权威，端上就近拦掉：少一次注定被拒的无用请求
  it('白名单外事件类型：就近丢弃', async () => {
    const { track } = await loadTrack()

    track('hack' as any, 42)

    expect(mocks.request).not.toHaveBeenCalled()
  })

  // 纪律 1：失败静默——不 throw，rejection 也被吃掉（不会变成
  // unhandledrejection 在真机上刷错误日志）
  it('上报失败：静默吞掉，不向调用方抛', async () => {
    mocks.request.mockRejectedValueOnce(new Error('offline'))
    const { track } = await loadTrack()

    expect(() => track('visit', 42)).not.toThrow()
    await new Promise((r) => setTimeout(r, 0)) // 放行微任务，确认没有未决 rejection
  })
})

// 流量来源（source）：端上推导的语义轻易写错——写错不报错，只表现为后台
// 来源分布悄悄失真（比如把扫码全算成转发、海报渠道永远统计不到），故用测试钉住。
describe('utils/track 来源推导', () => {
  it('转发卡片场景 → share_card（裂变榜的数据来源）', async () => {
    const { sceneToSource } = await loadTrack()
    expect(sceneToSource(1007)).toBe('share_card')
    expect(sceneToSource(1008)).toBe('share_card')
    expect(sceneToSource(1036)).toBe('share_card')
  })

  it('扫码场景 → scan；搜索入口 → search', async () => {
    const { sceneToSource } = await loadTrack()
    expect(sceneToSource(1011)).toBe('scan')
    expect(sceneToSource(1047)).toBe('scan')
    expect(sceneToSource(1001)).toBe('search')
  })

  // 识别不了必须回落空串（而不是 'unknown'）：空串让 track() 省略该字段，
  // 后端对空串归一为 unknown，统计口径一致。
  it('识别不了的场景 → 空串（不携带 source，后端归一为 unknown）', async () => {
    const { sceneToSource } = await loadTrack()
    expect(sceneToSource(0)).toBe('')
    expect(sceneToSource(9999)).toBe('')
  })

  // 海报标记优先于 scene：扫海报码与扫普通码的 scene 同在扫码区间，
  // 只有 from=poster 能区分（标记由后端埋进小程序码的 scene 串）。
  it('deriveSource 优先认海报标记（query.from / query.scene 里的 from=poster）', async () => {
    const { deriveSource } = await loadTrack()
    expect(deriveSource(1011, { from: 'poster' })).toBe('poster')
    expect(deriveSource(1011, { scene: encodeURIComponent('staffId=42&from=poster') })).toBe('poster')
    // 同是扫码场景、无标记 → 就是普通扫码
    expect(deriveSource(1011, { scene: encodeURIComponent('staffId=42') })).toBe('scan')
    expect(deriveSource(1011)).toBe('scan')
  })

  it('确实有来源时才带 source 字段；空串省略', async () => {
    const { track } = await loadTrack()

    track('visit', 42, 0, 'share_card')
    expect(lastPayload({ source: 'share_card' })).toMatchObject({
      staffId: 42,
      eventType: 'visit',
      source: 'share_card',
    })

    track('visit', 42, 0, '')
    expect(lastPayload()).toMatchObject({ staffId: 42, eventType: 'visit' })
  })
})

// 企业维度埋点（0091 A 口径）：独立企业名片页无员工归属，按 companyId 落 video_play。
describe('utils/track 企业维度埋点', () => {
  it('trackCompanyVideo 上报 staffId=0 + companyId + video_play + source', async () => {
    const { trackCompanyVideo } = await loadTrack()
    trackCompanyVideo(101, 'company')
    expect(lastPayload({ companyId: 1, source: 1 })).toMatchObject({
      staffId: 0,
      companyId: 101,
      eventType: 'video_play',
      source: 'company',
    })
  })

  it('缺省 source 时沿用最近一次访问来源，无访问记录则回落 company', async () => {
    const { track, trackCompanyVideo } = await loadTrack()
    track('visit', 42, 0, 'share_card')
    trackCompanyVideo(101)
    expect(lastPayload({ companyId: 1, source: 1 })).toMatchObject({
      staffId: 0,
      companyId: 101,
      source: 'share_card',
    })
    vi.resetModules()
    const { trackCompanyVideo: fresh } = await loadTrack()
    fresh(101)
    expect(lastPayload({ companyId: 1, source: 1 })).toMatchObject({ source: 'company' })
  })

  it('companyId 非法时静默丢弃，不发无效请求', async () => {
    const { trackCompanyVideo } = await loadTrack()
    trackCompanyVideo(0)
    trackCompanyVideo(-1)
    expect(mocks.request).not.toHaveBeenCalled()
  })
})

// 匿名标识：访客 ID 跨冷启动复用（独立访客 / 回访的分母），会话 ID 每次冷启动换号。
describe('utils/track 匿名访客与会话', () => {
  it('visitor 首次生成后写 Storage，重载模块仍复用同一 ID', async () => {
    const { track: first } = await loadTrack()
    first('visit', 42)
    const visitor = lastPayload().visitor
    expect(mocks.store['wc_anon_visitor_id']).toBe(visitor)

    vi.resetModules()
    const { track: second } = await loadTrack()
    second('visit', 42)
    expect(lastPayload().visitor).toBe(visitor)
    expect(mocks.store['wc_anon_visitor_id']).toBe(visitor)
  })

  it('Storage 里是非 UUID 的脏值时重新生成（后端会拒绝整条埋点，不能带脏值）', async () => {
    mocks.store['wc_anon_visitor_id'] = 'dirty-not-a-uuid'
    const { track } = await loadTrack()
    track('visit', 42)
    const visitor = lastPayload().visitor
    expect(visitor).toMatch(UUID_RE)
    expect(visitor).not.toBe('dirty-not-a-uuid')
    expect(mocks.store['wc_anon_visitor_id']).toBe(visitor)
  })

  it('sessionId 同一次冷启动内稳定，重新加载模块（模拟冷启动）后换号', async () => {
    const { track: first } = await loadTrack()
    first('visit', 42)
    const session = lastPayload().sessionId

    first('call', 42)
    expect(lastPayload().sessionId).toBe(session)

    vi.resetModules()
    const { track: second } = await loadTrack()
    second('visit', 42)
    expect(lastPayload().sessionId).not.toBe(session)
    // 访客 ID 不随冷启动变化——否则回头客会被算成新客
    expect(lastPayload().visitor).toBe(mocks.store['wc_anon_visitor_id'])
  })

  it('Storage 读写抛错时静默降级，埋点照常发出', async () => {
    vi.stubGlobal('wx', {
      getStorageSync: () => { throw new Error('storage disabled') },
      setStorageSync: () => { throw new Error('storage disabled') },
    })
    const { track } = await loadTrack()
    expect(() => track('visit', 42)).not.toThrow()
    expect(lastPayload().visitor).toMatch(UUID_RE)
  })
})
