// 小程序全局错误上报：把脚本异常 / 未捕获 Promise 拒绝对接到后端已有的
// POST /api/client-error（与 PC 前端同一端点，服务端按 [CLIENT-ERROR] 写日志）。
//
// 为什么不用 utils/request.ts：上报本身可能发生在请求层崩溃之后，再走同一封装
// 会递归；这里用裸 wx.request，不带任何 token / companyId，也避开刷新令牌链。
//
// 为什么是「日志」而不是落库：端上错误是排查线索，不是业务数据；后端端点已经
// 有每 IP 限流、64KB 体积上限和字段裁剪，端上再做 PII 脱敏与会话配额，双重兜底。
import { BUILD_HASH, BUILD_TIME } from './buildInfo'
import { DEFAULT_BASE_URL, wxEnvVersion } from './config'
import { scrub } from './diag'

export type ClientErrorLevel = 'error' | 'unhandledrejection'

export interface ClientErrorInput {
  level: ClientErrorLevel
  message: string
  stack?: string
  route?: string
}

const DEDUPE_WINDOW_MS = 10 * 1000
const MAX_REPORTS_PER_SESSION = 20

let sent = 0
let lastKey = ''
let lastAt = 0

/** 与诊断弹窗共用的脱敏规则：手机号、Bearer、JWT 一律不进上报载荷。 */
export function scrubReportText(s: string): string {
  return scrub(s)
}

function apiBase(): string {
  try {
    const app = getApp() as any
    const base = app && app.globalData && app.globalData.baseUrl
    if (typeof base === 'string' && base) return base
  } catch {
    // 单测 / 早期启动还没有 getApp：用编译期引导种子
  }
  return DEFAULT_BASE_URL
}

function currentRoute(): string {
  try {
    const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
    const last = pages && pages[pages.length - 1]
    return (last && (last as any).route) || ''
  } catch {
    return ''
  }
}

function extraText(base: string): string {
  let platform = ''
  let system = ''
  try {
    const info = wx.getSystemInfoSync ? wx.getSystemInfoSync() : null
    platform = (info && info.platform) || ''
    system = (info && info.system) || ''
  } catch {
    // 设备信息纯属辅助，取不到不阻断上报
  }
  const cache = ((): number => {
    try {
      const app = getApp() as any
      const v = app && app.globalData && app.globalData.publicCacheVersion
      return typeof v === 'number' && v > 0 ? v : 1
    } catch {
      return 1
    }
  })()
  return JSON.stringify({
    build: BUILD_HASH || 'dev',
    buildTime: BUILD_TIME || '',
    base,
    cacheVersion: cache,
    platform,
    system,
  })
}

/**
 * 上报一次端上异常。所有失败都静默：诊断通道绝不能反过来弄崩页面。
 * 去重按「级别 + 文案 + 页面」，10 秒内同因只报一次；整会话最多 20 条。
 */
export function reportClientError(input: ClientErrorInput): void {
  if (typeof wx.request !== 'function' || sent >= MAX_REPORTS_PER_SESSION) return
  const message = scrubReportText(String(input.message || ''))
  const stack = scrubReportText(String(input.stack || ''))
  if (!message && !stack) return
  const route = scrubReportText(input.route || currentRoute())
  const key = `${input.level}|${message}|${route}`
  const now = Date.now()
  if (key === lastKey && now - lastAt < DEDUPE_WINDOW_MS) return
  lastKey = key
  lastAt = now
  sent += 1

  const base = apiBase()
  try {
    wx.request({
      url: base + '/api/client-error',
      method: 'POST',
      data: {
        message: message.slice(0, 2000),
        stack: stack.slice(0, 4000),
        url: route.slice(0, 1000),
        line: 0,
        column: 0,
        level: input.level,
        env: wxEnvVersion(),
        requestId: '',
        userAgent: '',
        extra: extraText(base).slice(0, 1024),
      },
      fail() {},
    })
  } catch {
    // 上报失败不影响业务
  }
}

/** 在 App.onLaunch 注册全局监听；老基础库缺任一 API 时静默跳过。 */
export function initGlobalErrorReport(): void {
  if (typeof wx.onError === 'function') {
    wx.onError((message: string, stack?: string) => {
      reportClientError({ level: 'error', message: String(message || ''), stack: String(stack || '') })
    })
  }
  if (typeof wx.onUnhandledRejection === 'function') {
    wx.onUnhandledRejection((res: any) => {
      const reason = res && res.reason !== undefined ? res.reason : res
      const message = reason && reason.message ? String(reason.message) : String(reason || '')
      const stack = reason && reason.stack ? String(reason.stack) : ''
      reportClientError({ level: 'unhandledrejection', message, stack })
    })
  }
}
