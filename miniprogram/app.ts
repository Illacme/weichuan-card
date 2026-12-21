import { bindCompanyFromScene, getCompanyId } from './utils/tenant'
import { prefetchTheme } from './utils/themeBootstrap'
import { initGlobalErrorReport } from './utils/errorReport'
import { initUpdateManager } from './utils/updateManager'
import {
  baseUrlOf,
  cacheSettings,
  cacheVersionOf,
  cachedSettings,
  fetchPublicSettings,
  hasBaseUrl,
  isDevtools,
  resolveBaseUrl,
  wxEnvVersion,
  type PublicSettings,
} from './utils/config'

// globalData 提到模块级：request.ts 在模块加载时就取过 getApp() 并持有同一对象引用，
// 这里直接改属性即可让后续所有请求用上新基址（不必等到下次冷启动）。
const globalData = {
  // 后端接口基址：冷启动按微信运行环境自动选（develop→测试地址，其余→生产种子），
  // 详见 utils/config.ts 的 resolveBaseUrl()。后台「系统设置 → 小程序 → miniprogram_base_url」
  // 的下发覆盖仅在非 develop 环境生效（避免把开发者工具的测试请求又指回生产）。
  baseUrl: resolveBaseUrl(),
  // 当前登录员工的 staffId：供「我的 → 我的名片」navigateBack 回名片页时回带。
  myStaffId: 0,
  // 公开接口缓存版本号：冷启动从后台下发的 public_cache_version 读取，
  // request.ts 给被缓存的 GET 注入 ?cv=N。后台点「立即刷新缓存」后此值变化，
  // 端上换缓存键绕过 CDN 旧副本。develop 环境同样应用（缓存键与后端 TTL 无关）。
  publicCacheVersion: 1,
}

// 应用后台下发的公开配置：只覆盖「已配置」的项，留空的项保持当前值。
// allowBackendOverride=false 时（develop 环境）不应用后台下发的 miniprogram_base_url，
// 以免把开发者工具的测试请求又指回生产（后台下发的是生产地址）。
// 手动 Storage 覆盖仍可在 develop / trial 下生效；release 会忽略它，避免残留调试地址劫持首连。
//
// 注意：后台下发的 pinned_company_id 是旧版全局设置，这里刻意**不应用**。
// 租户身份由源码 utils/sourceConfig.ts 的 SOURCE_COMPANY_ID 编译期决定：
// 企业自有源码写死本企业 id，平台级源码为 0（靠 scene / 分享 companyId 粘滞）。
// 若让一个全局值覆盖源码，平台级小程序会被整站锁成一家企业，多企业能力失效。
function applySettings(data: PublicSettings | null, allowBackendOverride: boolean) {
  if (!data) return
  const url = baseUrlOf(data)
  if (url && allowBackendOverride) globalData.baseUrl = url
  // 缓存版本号与基址无关，develop 也应用：它只决定 ?cv=N 缓存键，
  // 让开发者工具联调时也能验证「立即刷新」绕过旧缓存。
  globalData.publicCacheVersion = cacheVersionOf(data)
}

App({
  globalData,
  onLaunch(options: any) {
    // 全局兜底：崩溃 / 未捕获拒绝要能出声；新版本要有可见的重启提示。
    // 两者都只注册回调，不发起请求，绝不阻塞首屏。
    initGlobalErrorReport()
    initUpdateManager()

    // 只有「开发者工具里的 develop」才算调试模式：缓存 / 后台下发的生产基址
    // 不应把测试请求指回生产。真机上的 develop（审核版 platform=android/ios）
    // 不是调试模式，必须照常应用生产基址，否则首页连回环地址恒定失败。
    const devMode = wxEnvVersion() === 'develop' && isDevtools()
    // 冷启动引导：先用上次缓存的后台配置（同步），保证首屏请求就打到正确基址；
    // 再静默刷新一次，拿到最新值后覆盖并缓存——接口基址不再写死在代码里。
    // develop 环境下缓存里若带生产 miniprogram_base_url，不应用（保持测试地址）。
    applySettings(cachedSettings(), !devMode)
    // 基址为空 = 部署方还没填引导种子（源码默认状态）。
    // 此时不发请求：拼出 '/api/public/settings' 这种非法 URL 只会白等一个超时，
    // 而首屏那 5 秒白屏会让运维误判成「后端挂了」。preflight 第 3 节会拦住这种包。
    if (hasBaseUrl(globalData.baseUrl)) {
      fetchPublicSettings(globalData.baseUrl).then((data) => {
        if (!data) return
        cacheSettings(data)
        // develop 下不应用后台下发的基址覆盖（保持测试地址）；其余环境照旧。
        applySettings(data, !devMode)
      })
    }

    // 冷启动即尝试绑定租户（平台级源码）：访客扫企业小程序码 / 点员工分享链进来时，
    // scene / query 携带 companyId，写入 Storage 粘滞（见 utils/tenant.ts）。
    // 企业自有源码（SOURCE_COMPANY_ID > 0）在此函数内被忽略，全程锁定本企业。
    try {
      bindCompanyFromScene(
        options && (options.scene || (options.query && options.query.scene)),
        options && options.query && options.query.companyId
      )
    } catch {}

    // 冷启动预热整体风格：访客直接从分享链接 / 小程序码进二级页时，首页 loadAll
    // 根本不会执行，只靠 onLoad 读缓存会一直停在默认蓝。这里拉一次公开配置：
    // 写缓存供后续页面 bindTheme，同时广播给已入栈的页面。
    // 与首页 loadAll 会各拉一次很轻的公开 GET，换来任意入口页的主题一致；
    // 失败静默，纯展示配置绝不阻塞启动。必须在 bindCompanyFromScene 之后，
    // 否则平台模式会按缺省租户取错模板。
    if (hasBaseUrl(globalData.baseUrl)) {
      try {
        prefetchTheme(globalData.baseUrl, getCompanyId())
      } catch {}
    }
  },
})
