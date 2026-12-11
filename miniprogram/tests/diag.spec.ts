// 失败诊断行（utils/diag.ts）：审核驳回只回「网络异常」，必须让错误态页面
// 自带可截图判读的事实——失败接口、HTTP 状态、耗时、包 hash、环境、后端、缓存版本。
// 这些用例钉住三件事：
//  1. ApiError 三类（http/envelope/network）各自的分类文案与字段；
//  2. 诊断行绝不泄漏 PII（token / 手机号 / 搜索词都不许出现）；
//  3. 未盖章包显示 [未盖章]、耗时区分慢响应与秒失败——正是排查审核驳回的两个关键。
import { describe, it, expect, beforeEach, vi } from 'vitest'

let wxStub: Record<string, any>
let appData: Record<string, any>

beforeEach(() => {
  vi.resetModules()
  wxStub = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'trial' } }),
  }
  appData = {
    baseUrl: 'https://weichuan.ziyuanxingqiu.cn',
    publicCacheVersion: 27,
  }
  ;(globalThis as any).wx = wxStub
  ;(globalThis as any).getApp = () => ({ globalData: appData })
})

async function diag() {
  return await import('../utils/diag')
}

describe('失败诊断 · ApiError 分类', () => {
  it('HTTP 5xx（网关层）：分类为 HTTP 错误，带状态码与耗时', async () => {
    const { ApiError, apiDiagLines } = await diag()
    const err = new ApiError({ kind: 'http', path: '/api/team', status: 502, elapsedMs: 3820, detail: '接口不可用（HTTP 502）' })
    const lines = apiDiagLines(err)

    expect(lines.join('\n')).toContain('HTTP 错误（网关 / 反代层）')
    expect(lines.join('\n')).toContain('HTTP 状态：502')
    expect(lines.join('\n')).toContain('耗时：3820ms')
    expect(lines.join('\n')).toContain('失败接口：/api/team')
  })

  it('HTML 兜底页（无 statusCode）：分类为响应非接口数据', async () => {
    const { ApiError, apiDiagLines } = await diag()
    const err = new ApiError({ kind: 'envelope', path: '/api/card', status: 0, elapsedMs: 12, detail: '接口不可用（HTTP -）' })
    const lines = apiDiagLines(err)

    expect(lines.join('\n')).toContain('响应非接口数据（HTML 兜底页）')
    // status=0 时不输出误导读者的「HTTP 状态：0」
    expect(lines.join('\n')).not.toContain('HTTP 状态：0')
  })

  it('网络层失败（超时/DNS/证书）：分类为网络失败，保留原始 errMsg', async () => {
    const { ApiError, apiDiagLines } = await diag()
    const err = new ApiError({ kind: 'network', path: '/api/team', status: 0, elapsedMs: 8000, detail: 'request:fail ssl hand shake error' })
    const lines = apiDiagLines(err)

    expect(lines.join('\n')).toContain('网络失败（超时 / DNS / 证书 / 域名）')
    expect(lines.join('\n')).toContain('ssl hand shake error')
    expect(lines.join('\n')).toContain('耗时：8000ms')
  })

  it('普通 Error（测试桩/未分类失败）：不崩，给出未分类行', async () => {
    const { apiDiagLines } = await diag()
    const lines = apiDiagLines(new Error('boom'))

    expect(lines.join('\n')).toContain('未分类异常')
    expect(lines.join('\n')).toContain('boom')
  })
})

describe('失败诊断 · 可截图判读的上下文字段', () => {
  it('未盖章包（BUILD_HASH=dev）显示 [未盖章]，提醒重新上传', async () => {
    vi.resetModules()
    vi.doMock('../utils/buildInfo', () => ({ BUILD_HASH: 'dev', BUILD_TIME: '' }))
    const { ApiError, apiDiagLines } = await diag()
    const text = apiDiagLines(new ApiError({ kind: 'network', path: '/api/team', status: 0, elapsedMs: 7, detail: 'x' })).join('\n')

    expect(text).toContain('前端包：dev [未盖章]')
    vi.doUnmock('../utils/buildInfo')
  })

  it('带出前端包 hash / 环境 / 后端 / 缓存版本', async () => {
    const { ApiError, apiDiagLines } = await diag()
    const err = new ApiError({ kind: 'http', path: '/api/home-layout', status: 504, elapsedMs: 100, detail: '接口不可用（HTTP 504）' })
    const lines = apiDiagLines(err)
    const text = lines.join('\n')

    expect(text).toContain('前端包：')
    // 不硬编码 hash 具体值：上传前会盖章（当前是 b614626），CI 里可能仍是 dev。
    // 两种都合法，只要这一行带出 hash 即可。
    expect(text).toMatch(/前端包：\S+/)
    expect(text).toContain('环境：trial')
    expect(text).toContain('后端：https://weichuan.ziyuanxingqiu.cn')
    expect(text).toContain('缓存版本：27')
  })

  it('后端未初始化时不输出误导值', async () => {
    appData.baseUrl = ''
    appData.publicCacheVersion = undefined
    const { apiDiagLines } = await diag()
    const text = apiDiagLines(new Error('x')).join('\n')

    expect(text).toContain('后端：(未初始化)')
    expect(text).toContain('缓存版本：1')
  })

  it('诊断行绝不携带 token / 手机号 / 搜索词等 PII', async () => {
    const { ApiError, apiDiagLines } = await diag()
    // 即便 detail / path 里混入了敏感串，规范化后也不能出现在诊断行
    const err = new ApiError({
      kind: 'http',
      path: '/api/team?keyword=张三&token=SECRET123',
      status: 502,
      elapsedMs: 5,
      detail: 'Bearer abc.def.ghi 13800138000',
    })
    const text = apiDiagLines(err, 'pathHint-手机13800138000').join('\n')

    expect(text).not.toContain('SECRET123')
    expect(text).not.toContain('13800138000')
    expect(text).not.toContain('abc.def.ghi')
    expect(text).not.toContain('张三')
  })

  it('ApiError 的 message 保留原 detail（既有测试 toThrow 文案不破）', async () => {
    const { ApiError } = await diag()
    const err = new ApiError({ kind: 'network', path: '/api/team', status: 0, elapsedMs: 1, detail: 'network' })
    expect(err.message).toBe('network')
    expect(err.name).toBe('ApiError')
  })
})
