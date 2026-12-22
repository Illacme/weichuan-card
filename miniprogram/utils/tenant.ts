// 多租户（第二期：小程序按企业分发）。
//
// 同一个后台服务两类小程序，租户身份由**编译期锁定值**决定：
//  1. 企业自有小程序（SOURCE_COMPANY_ID > 0）：
//     值写死为该企业 id——内容 / 申请 / 分享都不读任何外部 companyId 来源
//     （包括扫码 scene 与后台全局设置），不存在切换多租户的行为。
//  2. 平台级小程序（SOURCE_COMPANY_ID = 0）：
//     一份小程序服务所有企业：访客扫企业小程序码 / 点员工分享链进入时
//     scene、query 携带 companyId=N，绑定一次写入 Storage 粘滞，后续都落该企业。
//     不同企业员工各自登录自己企业并分享自己的名片，互不干扰。
//
// 本目录是唯一真源码（去客户化的平台基线），SOURCE_COMPANY_ID 默认是 0。
// 客户差异由 `scripts/build_mp_package.py` 按 config/mp-profiles.json 注入到产物：
// 平台包保持 0，企业包改成对应企业 id。不要在真源码里手改客户值。
//
// 后台「系统设置 → 小程序 → pinned_company_id」是旧版遗留项，新源码不再让它
// 覆盖编译期锁定值（见 app.ts）。否则一个全局值会把平台级小程序整站锁死。
//
// 注意：员工登录态与名片内容始终按员工归属企业走（token / staffId 维度），
// 本模块只决定「企业内容（业绩/服务/布局）与自助申请」落在哪个租户。

import { SOURCE_COMPANY_ID } from './sourceConfig'

// 企业包写死企业 id；平台包为 0（走扫码 / 分享粘滞）。
// 运行期不再接受后台全局 pinned_company_id 覆盖，防止平台包被锁成单租户。
export const tenantConfig = {
  pinnedCompanyId: SOURCE_COMPANY_ID,
}

// 平台模式下粘滞的租户（扫码 scene 绑定一次，之后本机所有入口都用它）
const STORAGE_KEY = 'bizCompanyId'

// 从 scene / query 字符串里解析 companyId。
// 兼容两种形态：小程序码 scene（"companyId=2&staffId=5"，可能整体 URL-encoded）
// 与页面 query（{ companyId: '2' }）。解析不到 / 非法返回 0。
export function parseCompanyId(raw: string | undefined | null): number {
  if (!raw) return 0
  let text = String(raw)
  try {
    text = decodeURIComponent(text)
  } catch {
    // 非法的 % 转义：按原串继续试
  }
  const m = /(?:^|[?&])companyId=(\d+)/.exec(text)
  if (!m) return 0
  const id = parseInt(m[1], 10)
  return id > 0 ? id : 0
}

// 是否企业独立版（锁定单租户，无切换）
export function isPinned(): boolean {
  return tenantConfig.pinnedCompanyId > 0
}

// 当前生效的租户；0 表示「不传，走后端缺省租户」（正式站由 DEFAULT_COMPANY_ID 配置）。
// 企业包恒为 SOURCE_COMPANY_ID；平台包取 Storage 粘滞值。
export function getCompanyId(): number {
  if (isPinned()) return tenantConfig.pinnedCompanyId
  const v = wx.getStorageSync(STORAGE_KEY)
  const id = parseInt(v || '0', 10)
  return id > 0 ? id : 0
}

// 把扫码 / 分享场景里的 companyId 绑定到本机（平台模式，幂等）。
// scene 为小程序码场景串（"companyId=2&staffId=5"，可能整体 URL-encoded）；
// queryCompanyId 为页面 query 的裸值（如 "2" 或 2）。两者都没有则不绑定。
// 独立模式直接忽略——锁定租户不接受任何外部改写。
export function bindCompanyFromScene(scene: string | undefined | null, queryCompanyId?: string | number): void {
  if (isPinned()) return
  const fromScene = parseCompanyId(scene)
  let fromQuery = 0
  if (queryCompanyId !== undefined && queryCompanyId !== null && queryCompanyId !== '') {
    const n = parseInt(String(queryCompanyId), 10)
    if (n > 0) fromQuery = n
  }
  const cid = fromScene || fromQuery
  if (cid > 0) wx.setStorageSync(STORAGE_KEY, String(cid))
}

// 平台模式下由用户在「所属企业」选择器里主动切换 / 门户选企业时写入粘滞。
// 独立模式直接忽略——锁定租户不接受任何外部改写。
// 传 0 / 非正整数表示清空粘滞，回到「走后端缺省租户」。
export function setCompanyId(id: number): void {
  if (isPinned()) return
  const n = Number(id)
  if (!Number.isInteger(n) || n < 0) return
  if (n === 0) {
    wx.removeStorageSync(STORAGE_KEY)
    return
  }
  wx.setStorageSync(STORAGE_KEY, String(n))
}

// 清掉粘滞绑定（联调 / 测试用：恢复「走后端缺省租户」行为）。
// 独立模式下无意义（不存在绑定），但仍允许清 Storage 残留。
export function resetCompanyBinding(): void {
  wx.removeStorageSync(STORAGE_KEY)
}
