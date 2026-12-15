// 登录白标码（?company=）的浏览器记忆。
//
// 登录页命中某企业白标码后记住它：退出登录 / 会话过期被踢回登录页时把
// ?company= 带回去，登录页标题才会保持该企业简称，而不是退回总品牌。
//
// 只存「已命中的 code」，只用于登录页品牌与跳转 query，不参与认证、不改权限、
// 不切租户。刻意放成零依赖叶子模块：router、布局、settings store 都会引用它，
// 若挂在 store/settings 里会让 router → store → api/request 形成循环依赖。
const KEY = 'admin_login_company'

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
