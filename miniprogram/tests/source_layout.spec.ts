// 单源码 + profile 注入模型的守门。
//
// miniprogram/ 是唯一真源码（去客户化平台基线），客户差异只写在
// config/mp-profiles.json，由 scripts/build_mp_package.py 注入五个配置点。
// 这里防止：真源码被手改回客户值、profile 被改串、生成器守门空转。
// 例外：project.config.json 的 AppID 取 config/mp-devtools.json 里的本地预览值，
// 让开发者工具能直接打开真源码预览（插件要求合法 AppID）；产物仍按 profile 注入。
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '../..')

function read(rel: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
}

function sourceCompanyId(root: string): number {
  const m = /export const SOURCE_COMPANY_ID\s*=\s*(\d+)/.exec(read(`${root}/utils/sourceConfig.ts`))
  expect(m, `${root}/utils/sourceConfig.ts 应有编译期 SOURCE_COMPANY_ID`).toBeTruthy()
  return Number(m![1])
}

function appTitle(root: string): string {
  return JSON.parse(read(`${root}/app.json`)).window.navigationBarTitleText as string
}

function configuredAppName(root: string): string {
  const m = /export const CONFIGURED_APP_NAME\s*=\s*['"]([^'"]+)['"]/.exec(read(`${root}/utils/brand.ts`))
  expect(m, `${root}/utils/brand.ts 应有 CONFIGURED_APP_NAME`).toBeTruthy()
  return m![1]
}

describe('小程序单源码与配置注入', () => {
  it('真源码保持去客户化平台基线', () => {
    expect(sourceCompanyId('miniprogram')).toBe(0)
    expect(appTitle('miniprogram')).toBe('微传名片')
    expect(configuredAppName('miniprogram')).toBe('微传名片')
    const devtools = JSON.parse(read('config/mp-devtools.json'))
    expect(JSON.parse(read('miniprogram/project.config.json')).appid).toBe(devtools.appid)
  })

  it('profile 声明了平台包、朗汇企业包与测试站包的身份', () => {
    const profiles = JSON.parse(read('config/mp-profiles.json'))
    expect(profiles.platform.companyId).toBe(0)
    expect(profiles.langhui.companyId).toBe(101)
    expect(profiles.langhui.name).toBe('朗汇机电')
    expect(profiles.langhui.appid).toBe('wx272fb6d6c900d3f1')
    // 测试站专用包：锁定测试站租户 1，注入 weichuan 基址（不靠运行时覆盖，杜绝串站）
    expect(profiles['weichuan-test'].companyId).toBe(1)
    expect(profiles['weichuan-test'].baseUrl).toBe('https://weichuan.ziyuanxingqiu.cn')
    expect(profiles.langhui.baseUrl).toBe('https://wecard.ziyuanxingqiu.cn')
  })

  it('租户锁定只来自 sourceConfig，不被后台全局设置覆盖', () => {
    const tenant = read('miniprogram/utils/tenant.ts')
    expect(tenant).toContain("from './sourceConfig'")
    expect(tenant).toContain('pinnedCompanyId: SOURCE_COMPANY_ID')
    const app = read('miniprogram/app.ts')
    expect(app).not.toContain('tenantConfig.pinnedCompanyId =')
    expect(tenant).not.toContain('pinned_company_id')
    expect(app).not.toContain('pinned_company_id')
  })

  it(
    '生成器自检与全量校验通过（坏 profile 判红，五个配置点可正确注入）',
    () => {
      expect(fs.existsSync(path.join(REPO_ROOT, 'scripts/build_mp_package.py'))).toBe(true)
      const self = execFileSync('python3', ['scripts/build_mp_package.py', '--selftest'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 60000,
      })
      expect(self).toContain('自检通过')
      const check = execFileSync('python3', ['scripts/build_mp_package.py', '--check'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 60000,
      })
      expect(check).toContain('全部 3 个 profile 校验通过')
    },
    120000
  )
})
