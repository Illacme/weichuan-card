// 当前小程序包锁定的租户身份（编译期固化，不随后台设置变化）。
//
// 值由 config/mp-profiles.json 经 scripts/build_mp_package.py 注入：
//   - 平台包 = 0，靠分享 / 扫码的 companyId 支持任意企业互不干扰；
//   - 企业包 = 该企业 id，忽略一切外部 companyId。
//
// 真源码这里是去客户化平台基线（0），客户值只在产物里，不手改。
//
// 为什么不放后台配置：后台 pinned_company_id 是全局的，同一套后台同时服务
// 平台级小程序与多个企业自有小程序，全局下发会把平台级整站锁成一家企业。
export const SOURCE_COMPANY_ID = 0
