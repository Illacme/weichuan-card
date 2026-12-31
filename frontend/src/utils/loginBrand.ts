// 登录白标码（登录页根路径 /<白标码>，如 /langhui）的浏览器记忆与路径校验。
//
// 登录页命中某企业白标码后记住它：退出登录 / 会话过期被踢回登录页时回到
// /<白标码>，登录页标题才会保持该企业简称，而不是退回总品牌。
//
// 只存「已命中的 code」，只用于登录页品牌与跳转路径，不参与认证、不改权限、
// 不切租户。刻意放成零依赖叶子模块：router、布局、settings store 都会引用它，
// 若挂在 store/settings 里会让 router → store → api/request 形成循环依赖。
const KEY = 'admin_login_company'

// 白标码属于 URL 根路径第一段，不能与后台页面或服务前缀同名（否则链接会被
// 静态路由 / nginx 先接走）。与 backend/internal/handler/companies.go 的
// reservedLoginCodes 保持同一份清单。
const RESERVED_LOGIN_CODES = new Set([
  // SPA 顶级路径段（含只有子路由的前缀）
  'login',
  'apply',
  'employees',
  'wechat-bindings',
  'content-sec',
  'stats',
  'leads',
  'lead-funnel',
  'content',
  'companies',
  'platform',
  // nginx 直接处理的前缀（到不了 SPA）
  'api',
  'uploads',
  'assets',
  'theme-previews',
  'healthz',
])

// 与后端 validLoginCode 同一口径：非空，仅小写字母 / 数字 / 连字符。
const LOGIN_CODE_RE = /^[a-z0-9-]+$/

/** 是否可作为白标登录链接的路径段：格式合法且不与保留路径同名。 */
export function isValidWhitelabelCode(code: string): boolean {
  return LOGIN_CODE_RE.test(code) && !RESERVED_LOGIN_CODES.has(code)
}

/** 记住已命中的白标码（空串忽略，避免把记忆清成无效值）。 */
export function rememberLoginCompany(code: string) {
  if (!code) return
  localStorage.setItem(KEY, code)
}

/** 取上次命中的白标码；没有返回空串。 */
export function savedLoginCompany(): string {
  return localStorage.getItem(KEY) || ''
}

/** 清掉记忆：白标码失配 / 企业停用或清空后自愈，别一直带着旧码。 */
export function clearLoginCompany() {
  localStorage.removeItem(KEY)
}
