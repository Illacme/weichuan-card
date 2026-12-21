// 小程序全局错误上报：崩溃 / 未捕获 Promise 拒绝要能出声，但不能把 PII 一起送走。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { installWx, installApp, installPageStack, flush } from './helpers/harness'

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
}))

beforeEach(() => {
  vi.resetModules()
  installApp({ baseUrl: 'https://api.test', publicCacheVersion: 7 })
  installPageStack(['pages/team/team'])
  mocks.request.mockReset()
  mocks.request.mockImplementation((o: any) => o && o.success && o.success({ statusCode: 200, data: { code: 0 } }))
})

async function load() {
  return import('../utils/errorReport')
}

describe('utils/errorReport 脱敏与上报', () => {
  it('上报走 /api/client-error，带页面、环境、包 hash 与后端基址', async () => {
    const { wx } = installWx({
      request: mocks.request,
      getAccountInfoSync: () => ({ miniProgram: { envVersion: 'trial' } }),
      getSystemInfoSync: () => ({ platform: 'android', system: 'Android 14' }),
    })
    const { reportClientError } = await load()

    reportClientError({ level: 'error', message: 'boom', stack: 'at page', route: 'pages/team/team' })
    await flush()

    expect(mocks.request).toHaveBeenCalledTimes(1)
    const opt = mocks.request.mock.calls[0][0]
    expect(opt.url).toBe('https://api.test/api/client-error')
    expect(opt.method).toBe('POST')
    expect(opt.data).toMatchObject({
      message: 'boom',
      stack: 'at page',
      url: 'pages/team/team',
      level: 'error',
      env: 'trial',
    })
    expect(opt.data.extra).toContain('"build"') // 包 hash（盖章或未盖章都带上）
    expect(opt.data.extra).toContain('https://api.test')
    expect(wx.showToast).not.toHaveBeenCalled()
  })

  it('手机号 / JWT / Bearer 令牌不得进上报载荷', async () => {
    installWx({
      request: mocks.request,
      getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release' } }),
      getSystemInfoSync: () => ({ platform: 'android' }),
    })
    const { scrubReportText, reportClientError } = await load()

    const raw = '打给 13800138000，Bearer abc.def-123，token=eyJhbGciOiJIUzI1NiJ9.abcdefghij'
    const clean = scrubReportText(raw)
    expect(clean).not.toContain('13800138000')
    expect(clean).not.toContain('abc.def-123')
    expect(clean).not.toContain('eyJhbGciOiJIUzI1NiJ9')

    reportClientError({ level: 'error', message: raw, stack: raw })
    await flush()

    const body = JSON.stringify(mocks.request.mock.calls[0][0].data)
    expect(body).not.toContain('13800138000')
    expect(body).not.toContain('eyJhbGciOiJIUzI1NiJ9')
  })

  it('同一错误短时间内只报一次，避免页面崩成循环刷日志', async () => {
    installWx({
      request: mocks.request,
      getAccountInfoSync: () => ({ miniProgram: { envVersion: 'trial' } }),
      getSystemInfoSync: () => ({ platform: 'android' }),
    })
    const { reportClientError } = await load()

    reportClientError({ level: 'error', message: '同一处崩', route: 'pages/team/team' })
    reportClientError({ level: 'error', message: '同一处崩', route: 'pages/team/team' })
    reportClientError({ level: 'error', message: '另一处崩', route: 'pages/team/team' })
    await flush()

    expect(mocks.request).toHaveBeenCalledTimes(2)
  })

  it('一次会话最多上报 20 条，超出的静默丢弃', async () => {
    installWx({
      request: mocks.request,
      getAccountInfoSync: () => ({ miniProgram: { envVersion: 'trial' } }),
      getSystemInfoSync: () => ({ platform: 'android' }),
    })
    const { reportClientError } = await load()

    for (let i = 0; i < 25; i++) {
      reportClientError({ level: 'error', message: `crash-${i}`, route: 'pages/team/team' })
    }
    await flush()

    expect(mocks.request).toHaveBeenCalledTimes(20)
  })

  it('没有 wx.request 的桩环境不抛错（不能让上报反过来弄崩页面）', async () => {
    installWx({
      request: undefined,
      getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
      getSystemInfoSync: () => ({ platform: 'devtools' }),
    })
    const { reportClientError } = await load()
    expect(() => reportClientError({ level: 'error', message: 'boom' })).not.toThrow()
  })
})

describe('app 全局错误监听', () => {
  it('onError / onUnhandledRejection 注册后会把异常送出', async () => {
    const onError = vi.fn()
    const onUnhandledRejection = vi.fn()
    installWx({
      request: mocks.request,
      onError,
      onUnhandledRejection,
      getAccountInfoSync: () => ({ miniProgram: { envVersion: 'trial' } }),
      getSystemInfoSync: () => ({ platform: 'android' }),
    })
    const { initGlobalErrorReport } = await load()
    const wx = (globalThis as any).wx

    initGlobalErrorReport()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onUnhandledRejection).toHaveBeenCalledTimes(1)

    onError.mock.calls[0][0]('脚本错误', 'at app.ts:10')
    onUnhandledRejection.mock.calls[0][0]({ reason: new Error('未处理的拒绝') })
    await flush()

    expect(mocks.request).toHaveBeenCalledTimes(2)
    const levels = mocks.request.mock.calls.map((c: any[]) => c[0].data.level)
    expect(levels).toEqual(['error', 'unhandledrejection'])
    // 回调注册不能依赖 wx 上存在 getCurrentPages：报告器自己兜底
    expect(wx).toBeTruthy()
  })
})
