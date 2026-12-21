// 接口失败的可截图诊断信息。
//
// 背景（2026-12-11）：小程序审核驳回只回一句「网络异常，加载失败」，无法判读是
// 网关 502、HTML 兜底页、DNS/证书失败，还是上传了旧前端包。让错误态页面本身
// 显示这些事实，审核驳回截图一到手即可定位，不必再来回猜。
//
// 为什么独立成模块、不塞进 request.ts：页面测试普遍把 utils/request 整个 vi.mock
// 掉（只给 request/assetUrl/apiBaseUrl），诊断函数若从那里导出，mock 缺导出会直接炸。
// 本模块只依赖 buildInfo/config 两个纯逻辑模块，页面可安全 import。
//
// ApiError 判定刻意用 name 而非 instanceof：测试 resetModules 后跨模块实例失效
// （与 utils/latest.ts 的 SupersededError 同口径）。
import { BUILD_HASH, BUILD_TIME } from './buildInfo'
import { wxEnvVersion } from './config'

export type ApiFailKind = 'http' | 'envelope' | 'network'

export interface ApiFailInfo {
  kind: ApiFailKind
  /** 请求路径（不含 query，避免把搜索词等用户输入带到诊断行上）。 */
  path: string
  /** HTTP 状态码；网络层失败时为 0。 */
  status: number
  /** 往返耗时毫秒；用于区分「卡了 8 秒的拥塞」与「秒失败的配置错误」。 */
  elapsedMs: number
  /** 原始错误描述，保留兼容既有测试的文案。 */
  detail: string
}

export class ApiError extends Error {
  readonly info: ApiFailInfo
  constructor(info: ApiFailInfo) {
    super(info.detail)
    this.name = 'ApiError'
    this.info = info
  }
}

export function apiFailInfo(err: unknown): ApiFailInfo | null {
  if (err && (err as { name?: string }).name === 'ApiError') {
    const info = (err as { info?: ApiFailInfo }).info
    if (info && typeof info.kind === 'string') return info
  }
  return null
}

const KIND_LABEL: Record<ApiFailKind, string> = {
  http: 'HTTP 错误（网关 / 反代层）',
  envelope: '响应非接口数据（HTML 兜底页）',
  network: '网络失败（超时 / DNS / 证书 / 域名）',
}

function globalVal(key: string): unknown {
  try {
    const app = getApp() as any
    return app && app.globalData ? app.globalData[key] : undefined
  } catch {
    // 非小程序环境（单测桩未注入 getApp）：保持缺省值
    return undefined
  }
}

/**
 * 防御性脱敏：诊断行会进审核截图，绝不能带 PII。
 * request.ts 已在抛出前剥过 query（第一道），这里作为独立函数再兜一层，
 * 不假设调用方传进来的 path/detail 一定干净。
 */
export function scrub(s: string): string {
  return s
    .split('?')[0] // query 里常见 keyword / token / 手机号
    .replace(/Bearer\s+\S+/gi, 'Bearer [已隐藏]')
    .replace(/1\d{10}/g, '[手机号]')
    .replace(/eyJ[A-Za-z0-9._-]{10,}/g, '[token已隐藏]')
}

/**
 * 把一次失败转成可展示、可截图的诊断行。
 * 只输出非敏感事实（接口路径 / 状态码 / 耗时 / 包 hash / 环境 / 后端 / 缓存版本），
 * 绝不带 token、手机号、搜索词等 PII。
 */
export function apiDiagLines(err: unknown, pathHint?: string): string[] {
  const info = apiFailInfo(err)
  const path = scrub((info && info.path) || pathHint || '(未标注)')
  const lines: string[] = [`失败接口：${path}`]

  if (info) {
    lines.push(`失败类型：${KIND_LABEL[info.kind]}`)
    if (info.status > 0) lines.push(`HTTP 状态：${info.status}`)
    if (info.elapsedMs > 0) lines.push(`耗时：${info.elapsedMs}ms`)
    if (info.detail) lines.push(`错误：${scrub(info.detail)}`)
  } else {
    // 测试桩抛的普通 Error，或未来新增的非 ApiError 失败：仍给出可判读的一行
    const msg = err && typeof (err as { message?: unknown }).message === 'string'
      ? (err as { message: string }).message
      : String(err || '未知错误')
    lines.push(`失败类型：未分类异常`)
    lines.push(`错误：${scrub(msg)}`)
  }

  const hash = String(BUILD_HASH || 'dev')
  const stamp = BUILD_TIME ? ` ${BUILD_TIME}` : ''
  const unstamped = hash === 'dev' ? ' [未盖章]' : ''
  lines.push(`前端包：${hash}${stamp}${unstamped}`)
  lines.push(`环境：${wxEnvVersion()}`)

  let base = globalVal('baseUrl')
  lines.push(`后端：${typeof base === 'string' && base ? base : '(未初始化)'}`)
  const cv = globalVal('publicCacheVersion')
  lines.push(`缓存版本：${typeof cv === 'number' && cv > 0 ? cv : 1}`)

  return lines
}
