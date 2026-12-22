// 小程序端请求封装纯逻辑测试（401 静默刷新重试 + 单飞锁）。
// 说明：
//  1. request.ts 在模块顶层调用 getApp()、运行时依赖 wx.* 全局，因此每个用例都先
//     vi.stubGlobal 打桩，再 resetModules + 动态 import，保证拿到「带桩环境的新模块实例」
//     （refreshing 单飞锁状态也随之重置）。
//  2. 刷新链跨多轮微任务（401 → 刷新 → 重试），用「定时器脚本应答」容易因设置时机
//     错拍而丢应答。故 wx.request 桩改为「同步挂起 + respond() 显式应答」：
//     调用发生即按 index 挂起，测试在合适的链路节点用 respond(index, data) 精确投递，
//     之后用 tick()（等一个 macrotask，附带排空微任务）推进到下一节点。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { latestGuard, isSuperseded } from '../utils/latest'

interface WxRequestOpts {
  url: string
  method: string
  data?: any
  header: Record<string, string>
  success: (res: { data: any; statusCode?: number }) => void
  fail: (err: any) => void
}

// 等一个 macrotask：排空期间产生的微任务链（刷新 → 重试的推进全靠它）
const tick = () => new Promise((r) => setTimeout(r, 0))

// 安装 wx / getApp 桩。respond(i, v)：应答第 i 个 wx.request——
// 对象 → success({data:v})；'fail' → fail。调用未发生时会 recorded，发生时立即补投。
function installWx() {
  const store: Record<string, string> = {}
  const calls: WxRequestOpts[] = []
  // 真 wx.request 返回 RequestTask；桩也返回一个，供「取消会 abort 在途请求」的用例断言
  const taskAbort = vi.fn()
  const script = new Map<number, { v: any | 'fail'; statusCode?: number }>()
  const waiting = new Map<number, WxRequestOpts>()

  const deliver = (idx: number, opts: WxRequestOpts) => {
    const s = script.get(idx)
    if (s === undefined) {
      waiting.set(idx, opts) // 尚未预设应答：挂起等 respond
      return
    }
    waiting.delete(idx)
    if (s.v === 'fail') opts.fail(new Error('network'))
    else opts.success({ data: s.v, statusCode: s.statusCode })
  }

  vi.stubGlobal('getApp', () => ({ globalData: { baseUrl: 'http://test' } }))
  vi.stubGlobal('wx', {
    request: vi.fn((opts: WxRequestOpts) => {
      const idx = calls.length
      calls.push(opts)
      deliver(idx, opts)
      return { abort: taskAbort }
    }),
    getStorageSync: (k: string) => (k in store ? store[k] : ''),
    setStorageSync: (k: string, v: string) => {
      store[k] = v
    },
    removeStorageSync: (k: string) => {
      delete store[k]
    },
  })

  // respond(i, v, statusCode?)：应答第 i 个请求。statusCode 缺省不投递（视同 200），
  // 与既有用例「桩不传 statusCode」的形态保持兼容。
  const respond = (idx: number, v: any | 'fail', statusCode?: number) => {
    script.set(idx, { v, statusCode })
    const opts = waiting.get(idx)
    if (opts) deliver(idx, opts)
  }

  return { store, calls, respond, taskAbort }
}

async function loadRequest() {
  vi.resetModules()
  return import('../utils/request')
}

// 注入一个带指定缓存版本号的 getApp 桩（用于 ?cv=N 注入用例）。
function installWxWithCacheVersion(version: number) {
  const ctx = installWx()
  vi.stubGlobal('getApp', () => ({ globalData: { baseUrl: 'http://test', publicCacheVersion: version } }))
  return ctx
}

beforeEach(() => {
  vi.unstubAllGlobals()
})

describe('request 基础行为', () => {
  it('GET 的 data 拼成 query string，并剔除 undefined / 空串', async () => {
    const { calls } = installWx()
    const { request } = await loadRequest()

    request('GET', '/api/card', { staffId: 1, keyword: '', extra: undefined })
    expect(calls).toHaveLength(1)
    // cv 是缓存键版本号：默认 1，被 HTTP 缓存的公开 GET 都会带上它
    expect(calls[0].url).toBe('http://test/api/card?staffId=1&cv=1')
    expect(calls[0].method).toBe('GET')
    expect(calls[0].data).toBeUndefined()
  })

  it('带上 empToken 时注入 Bearer 头', async () => {
    const { store, calls } = installWx()
    store.empToken = 't-123'
    const { request } = await loadRequest()

    request('GET', '/api/employee/me')
    expect(calls[0].header.Authorization).toBe('Bearer t-123')
  })

  it('wx.request fail → Promise reject', async () => {
    const { respond } = installWx()
    const { request } = await loadRequest()

    const p = request('POST', '/api/stat/track', { a: 1 })
    respond(0, 'fail')
    await expect(p).rejects.toThrow('network')
  })
})

// 公开接口缓存键注入（第一百一十四轮）：六条被缓存的 GET 带 ?cv=N，
// 后台「立即刷新缓存」递增 N → 端上换缓存键绕过 CDN 旧副本。
// 探针 / 详情 / 后台接口一律不带，否则版本检测被污染或无谓浪费回源。
describe('公开接口缓存版本号 ?cv=N 注入', () => {
  it('六条被缓存的 GET 都注入 cv，值来自 globalData.publicCacheVersion', async () => {
    const { calls } = installWxWithCacheVersion(7)
    const { request } = await loadRequest()

    for (const p of [
      '/api/card?staffId=1',
      '/api/achievements',
      '/api/projects',
      '/api/services',
      '/api/home-layout',
      '/api/public/portal-companies',
    ]) {
      request('GET', p)
    }
    expect(calls).toHaveLength(6)
    for (const c of calls) {
      expect(c.url, `${c.url} 应带 cv=7`).toContain('cv=7')
    }
  })

  it('版本探针 / 详情 / 后台接口 / 非 GET 都不带 cv', async () => {
    const { calls } = installWxWithCacheVersion(7)
    const { request } = await loadRequest()

    request('GET', '/api/home-layout/version') // 0067 探针（no-store）
    request('GET', '/api/projects/12')        // 详情（无缓存头）
    request('GET', '/api/services/12')
    request('GET', '/api/team')               // 名片墙（刻意不缓存）
    request('GET', '/api/company')            // 企业公开信息（无缓存头）
    request('GET', '/api/employee/me')        // 登录态接口
    request('POST', '/api/card', { a: 1 })    // 非 GET

    expect(calls).toHaveLength(7)
    for (const c of calls) {
      expect(c.url, `${c.url} 不应带 cv`).not.toContain('cv=')
    }
  })

  it('与 companyId / 已有 query 共存：cv 追加在 & 之后，不破坏原参数', async () => {
    const { calls } = installWxWithCacheVersion(3)
    const { request } = await loadRequest()

    request('GET', '/api/card?staffId=1', { keyword: 'x' })
    const url = calls[0].url
    expect(url).toContain('staffId=1')
    expect(url).toContain('keyword=x')
    expect(url).toContain('cv=3')
    expect(url).toMatch(/^http:\/\/test\/api\/card\?[^?]*$/)
  })

  it('未注入版本号（旧 app / 单测桩）回落 1，缓存键稳定', async () => {
    const { calls } = installWx() // getApp 只有 baseUrl，没有 publicCacheVersion
    const { request } = await loadRequest()

    request('GET', '/api/home-layout')
    expect(calls[0].url).toContain('cv=1')
  })
})

// 网关兜底页（nginx 404/502 的 HTML）不是接口信封。真实事故（2026-10-27）：
// 生产 nginx 没配 /api/ 反代，wx.request 对 HTTP 404 仍走 success 且 data 是 HTML
// 字符串，旧实现 resolve 出去 → 首页把「服务不可达」误判成业务态，提示
// 「员工不存在，请检查编号」——用户照着改编号永远改不好。钉死：非信封 / >=400
// 一律 reject（页面走「网络异常，加载失败」错误态）。
describe('网关兜底页不冒充接口信封', () => {
  it('success 交付 HTML 字符串（无 statusCode，wx.request 对 404 HTML 的实际形态）→ reject', async () => {
    const { respond } = installWx()
    const { request } = await loadRequest()

    const p = request('GET', '/api/card?staffId=1')
    respond(0, '<html><body>404 Not Found</body></html>')
    await expect(p).rejects.toThrow('接口不可用')
  })

  it('statusCode 502 + HTML → reject（后端挂掉时网关的典型返回）', async () => {
    const { respond } = installWx()
    const { request } = await loadRequest()

    const p = request('GET', '/api/card?staffId=1')
    respond(0, '<html>502 Bad Gateway</html>', 502)
    await expect(p).rejects.toThrow('接口不可用')
  })

  it('statusCode >= 400 即使响应体是 JSON 信封也 reject（防代理层劫持被当业务结果）', async () => {
    const { respond } = installWx()
    const { request } = await loadRequest()

    const p = request('GET', '/api/card?staffId=1')
    respond(0, { code: 0, employee: { name: 'x' } }, 404)
    await expect(p).rejects.toThrow('接口不可用')
  })

  it('无 statusCode 的正常信封（单测桩形态）视同 200 → resolve 不受影响', async () => {
    const { respond } = installWx()
    const { request } = await loadRequest()

    const p = request('GET', '/api/card?staffId=1')
    respond(0, { code: 0, employee: { name: 'x' } })
    const r = await p
    expect(r.code).toBe(0)
  })
})

describe('401 静默刷新与重试', () => {
  it('401 → 刷新成功 → 用新 token 重试原请求一次', async () => {
    const { store, calls, respond } = installWx()
    store.empToken = 'old'
    store.empRefreshToken = 'r-1'
    const { request } = await loadRequest()

    const p = request('GET', '/api/employee/me')
    respond(0, { code: 401, msg: '登录失效' }) // 401 → 同步触发刷新
    expect(calls).toHaveLength(2)
    expect(calls[1].url).toBe('http://test/api/refresh')

    respond(1, { code: 0, token: 'new' }) // 刷新成功 → 微任务链推进到重试
    await tick()
    expect(calls).toHaveLength(3)
    expect(calls[2].header.Authorization).toBe('Bearer new')

    respond(2, { code: 0, data: { name: 'x' } })
    const r = await p

    expect(store.empToken).toBe('new') // 新 access 已落库
    expect(r.code).toBe(0)
  })

  it('无 refreshToken 时不发起刷新、直接清理并返回 401 结果', async () => {
    const { store, calls, respond } = installWx()
    store.empToken = 'old'
    const { request } = await loadRequest()

    const p = request('GET', '/api/employee/me')
    respond(0, { code: 401 })
    const r = await p

    expect(calls).toHaveLength(1) // 没有发起刷新
    expect(store.empToken).toBeUndefined() // 已清理
    expect(r.code).toBe(401)
  })

  it('刷新失败（网络错误）→ 清理登录态并返回原 401 结果', async () => {
    const { store, calls, respond } = installWx()
    store.empToken = 'old'
    store.empRefreshToken = 'r-1'
    const { request } = await loadRequest()

    const p = request('GET', '/api/employee/me')
    respond(0, { code: 401 })
    respond(1, 'fail')
    const r = await p

    expect(calls).toHaveLength(2)
    expect(store.empToken).toBeUndefined()
    expect(store.empRefreshToken).toBeUndefined()
    expect(r.code).toBe(401)
  })

  it('刷新返回非 0 → 同样清理', async () => {
    const { store, respond } = installWx()
    store.empToken = 'old'
    store.empRefreshToken = 'r-1'
    const { request } = await loadRequest()

    const p = request('GET', '/api/employee/me')
    respond(0, { code: 401 })
    respond(1, { code: 401 })
    const r = await p

    expect(store.empToken).toBeUndefined()
    expect(r.code).toBe(401)
  })

  it('重试后仍 401 → 彻底清理并返回 401', async () => {
    const { store, calls, respond } = installWx()
    store.empToken = 'old'
    store.empRefreshToken = 'r-1'
    const { request } = await loadRequest()

    const p = request('GET', '/api/employee/me')
    respond(0, { code: 401 })
    respond(1, { code: 0, token: 'new2' })
    await tick() // 重试发起
    expect(calls).toHaveLength(3)
    respond(2, { code: 401 })
    const r = await p

    expect(store.empToken).toBeUndefined() // retried 后仍失败 → 清理
    expect(r.code).toBe(401)
  })

  it('并发 401 只触发一次刷新（单飞锁），两个请求都用新 token 重试', async () => {
    const { store, calls, respond } = installWx()
    store.empToken = 'old'
    store.empRefreshToken = 'r-1'
    const { request } = await loadRequest()

    const p1 = request('GET', '/api/employee/me')
    const p2 = request('GET', '/api/employee/me/stat')
    respond(0, { code: 401 })
    respond(1, { code: 401 }) // 两个 401 都到达；只发起一次刷新
    expect(calls).toHaveLength(3)
    expect(calls.filter((c) => c.url === 'http://test/api/refresh')).toHaveLength(1)

    respond(2, { code: 0, token: 'shared' })
    await tick() // 两个请求各自重试
    expect(calls).toHaveLength(5)
    expect(calls[3].header.Authorization).toBe('Bearer shared')
    expect(calls[4].header.Authorization).toBe('Bearer shared')

    respond(3, { code: 0, data: 1 })
    respond(4, { code: 0, data: 2 })
    const [r1, r2] = await Promise.all([p1, p2])

    expect(r1.code).toBe(0)
    expect(r2.code).toBe(0)
    expect(store.empToken).toBe('shared')
  })
})

// 可选 signal：不传时上面 13 个用例已经钉住行为完全不变；
// 传了才启用取消，且取消必须 reject（不能悬挂 Promise，否则下拉指示器不收）。
describe('request 的取消信号', () => {
  it('被下一轮取消后，旧 success 响应不得交付调用方', async () => {
    const { respond } = installWx()
    const { request } = await loadRequest()
    const guard = latestGuard()
    const sig = guard.next()

    const p = request('GET', '/api/card', { staffId: 1 }, sig)
    // 立刻挂 catch：刷新链会跨 macrotask，晚挂会被 Node 判成 unhandledRejection
    const settled = p.catch((e) => e)
    guard.next() // 用户切了筛选，旧查询作废
    respond(0, { code: 0, data: { stale: true } })

    const err = await settled
    expect(isSuperseded(err)).toBe(true)
    expect((err as Error).message).toBe('superseded')
  })

  it('abort 触发的 fail 不能被当成网络错误', async () => {
    const { respond } = installWx()
    const { request } = await loadRequest()
    const guard = latestGuard()
    const sig = guard.next()

    const p = request('GET', '/api/card', undefined, sig)
    const settled = p.catch((e) => e)
    guard.next()
    // 真 wx.request 的 abort() 会以 fail("request:fail abort") 回来
    respond(0, 'fail')

    const err = await settled
    expect(isSuperseded(err)).toBe(true)
    expect((err as Error).message).not.toContain('network')
  })

  it('next() 会真的调用在途 RequestTask.abort()', async () => {
    const { taskAbort, respond } = installWx()
    const { request } = await loadRequest()
    const guard = latestGuard()
    const sig = guard.next()

    // 不预设应答 → 桩把请求挂起，task 已挂到 signal 上
    const p = request('GET', '/api/card', undefined, sig)
    const settled = p.catch((e) => e)
    guard.next()

    expect(taskAbort).toHaveBeenCalledTimes(1)
    // 补一个应答，确认旧请求以「被取消」收尾而不是永远悬挂
    respond(0, { code: 0, data: { stale: true } })
    const err = await settled
    expect(isSuperseded(err)).toBe(true)
  })

  it('401 刷新链期间被取消 → 不再为旧查询发重试请求', async () => {
    const { store, calls, respond } = installWx()
    store.empToken = 'old'
    store.empRefreshToken = 'r-1'
    const { request } = await loadRequest()
    const guard = latestGuard()
    const sig = guard.next()

    const p = request('GET', '/api/employee/me', undefined, sig)
    const settled = p.catch((e) => e)
    respond(0, { code: 401 }) // 触发全局刷新（第 2 个 wx.request）
    guard.next() // 刷新还没回来，页面已经切走
    respond(1, { code: 0, token: 'new' })
    await tick()

    const err = await settled
    expect(isSuperseded(err)).toBe(true)
    expect(calls).toHaveLength(2) // 只有原请求 + 刷新，没有第三次重试
  })
})
