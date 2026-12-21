// app.ts onLaunch 的基址应用逻辑（2026-12-11 审核驳回根因的第二半）。
//
// 根因有两半：config.resolveBaseUrl 把真机 develop 当开发者工具（已单测覆盖），
// 以及 app.ts 的 devMode 也会因此拒绝应用后台下发的生产 baseUrl。两个都修，
// 审核版才会真正走生产域名。这里钉住第二半：
//   - 真机 develop（platform=android）→ devMode=false → 应用后台下发的生产基址；
//   - 开发者工具 develop（platform=devtools）→ devMode=true → 不应用，保留本机地址。
// 通过捕获 App(config) 的 config 并观察 globalData.baseUrl 的副作用来验证。
import { describe, it, expect, beforeEach, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchPublicSettings: vi.fn(),
  prefetchTheme: vi.fn(),
  isDevtools: vi.fn(),
  wxEnvVersion: vi.fn(),
  cachedSettings: vi.fn(),
  cacheSettings: vi.fn(),
  bindCompanyFromScene: vi.fn(),
  resolveBaseUrl: vi.fn(),
  initGlobalErrorReport: vi.fn(),
  initUpdateManager: vi.fn(),
}))

vi.mock('../utils/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/config')>()
  return {
    ...actual,
    fetchPublicSettings: mocks.fetchPublicSettings,
    isDevtools: mocks.isDevtools,
    wxEnvVersion: mocks.wxEnvVersion,
    cachedSettings: mocks.cachedSettings,
    cacheSettings: mocks.cacheSettings,
    resolveBaseUrl: mocks.resolveBaseUrl,
  }
})
vi.mock('../utils/themeBootstrap', () => ({ prefetchTheme: mocks.prefetchTheme }))
vi.mock('../utils/errorReport', () => ({ initGlobalErrorReport: mocks.initGlobalErrorReport }))
vi.mock('../utils/updateManager', () => ({ initUpdateManager: mocks.initUpdateManager }))
vi.mock('../utils/tenant', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/tenant')>()
  return { ...actual, bindCompanyFromScene: mocks.bindCompanyFromScene }
})

let AppConfig: any

beforeEach(() => {
  vi.resetModules()
  Object.values(mocks).forEach((m) => m.mockClear())
  ;(globalThis as any).App = (cfg: any) => { AppConfig = cfg }
  ;(globalThis as any).getApp = () => undefined
  ;(globalThis as any).wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getSystemInfoSync: () => ({ platform: 'android' }),
    getStorageSync: () => '',
    setStorageSync: () => {},
  }
  mocks.cachedSettings.mockReturnValue(null)
  mocks.fetchPublicSettings.mockResolvedValue(null)
  // 默认模拟 config 层已算出生产基址（真机 develop / trial / release 都走这个）
  mocks.resolveBaseUrl.mockReturnValue('https://weichuan.ziyuanxingqiu.cn')
})

async function launch() {
  await import('../app')
  AppConfig.onLaunch({})
  // 等 fetchPublicSettings().then 的微任务落地
  await new Promise((r) => setTimeout(r, 0))
  return AppConfig.globalData
}

describe('app.onLaunch · 真机 develop 的基址应用', () => {
  it('真机 develop（审核版）：devMode=false，应用后台下发的生产基址与缓存版本', async () => {
    mocks.wxEnvVersion.mockReturnValue('develop')
    mocks.isDevtools.mockReturnValue(false)
    mocks.fetchPublicSettings.mockResolvedValue({
      miniprogram_base_url: 'https://new.example.com',
      public_cache_version: '27',
      pinned_company_id: '0',
    })

    const gd = await launch()

    // devMode=false → 后台下发的基址覆盖生效（这正是审核版能连上生产的关键）
    expect(gd.baseUrl).toBe('https://new.example.com')
    expect(gd.publicCacheVersion).toBe(27)
  })

  it('开发者工具 develop：devMode=true，不应用后台下发的生产基址（保留本机测试地址）', async () => {
    mocks.wxEnvVersion.mockReturnValue('develop')
    mocks.isDevtools.mockReturnValue(true)
    mocks.resolveBaseUrl.mockReturnValue('http://127.0.0.1:8080')
    mocks.fetchPublicSettings.mockResolvedValue({
      miniprogram_base_url: 'https://new.example.com',
      public_cache_version: '27',
    })

    const gd = await launch()

    // devMode=true → 后台下发的生产基址不覆盖，保留 resolveBaseUrl 给出的本机地址
    expect(gd.baseUrl).toBe('http://127.0.0.1:8080')
    // 缓存版本与基址无关，develop 也照常应用
    expect(gd.publicCacheVersion).toBe(27)
  })

  it('onLaunch 注册全局错误上报与版本更新检查', async () => {
    await launch()

    expect(mocks.initGlobalErrorReport).toHaveBeenCalledTimes(1)
    expect(mocks.initUpdateManager).toHaveBeenCalledTimes(1)
  })

  it('后台全局 pinned_company_id 不覆盖源码编译期锁定的租户值', async () => {
    mocks.wxEnvVersion.mockReturnValue('release')
    mocks.isDevtools.mockReturnValue(false)
    mocks.fetchPublicSettings.mockResolvedValue({
      miniprogram_base_url: 'https://new.example.com',
      pinned_company_id: '999',
    })

    await launch()

    // 真源码是平台基线（0），企业包由构建脚本注入企业 id；两种情况后台全局值都必须被忽略。
    const tenant = await import('../utils/tenant')
    const source = await import('../utils/sourceConfig')
    expect(tenant.tenantConfig.pinnedCompanyId).toBe(source.SOURCE_COMPANY_ID)
    expect(tenant.tenantConfig.pinnedCompanyId).toBe(0)
  })
})
