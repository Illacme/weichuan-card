// 平台版小程序门户首页（方向 2 + 3）的守门：
//  - 平台包裸启动进门户，企业包仍进名片墙（构建期 entryPagePath 分流）；
//  - 门户只列白名单企业，点击写粘滞再跳名片墙；
//  - 扫码入口复用既有绑定函数，不另造一套租户解析；
//  - 介绍文案从公开设置读，空串有端上兜底，不把后台的空值直接显示给访客。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../..')
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8')

describe('门户首页：页面与构建注入', () => {
  it('真源码含 portal 页面四件套且 entryPagePath 仍是名片墙（客户化在产物里）', () => {
    for (const ext of ['ts', 'wxml', 'wxss', 'json']) {
      expect(() => read(`miniprogram/pages/portal/portal.${ext}`), `缺 portal.${ext}`).not.toThrow()
    }
    const app = JSON.parse(read('miniprogram/app.json'))
    expect(app.entryPagePath).toBe('pages/team/team')
    expect(app.pages).toContain('pages/portal/portal')
  })

  it('构建脚本注入 entryPagePath 且 profile 分流正确', () => {
    const script = read('scripts/build_mp_package.py')
    expect(script).toContain('entryPagePath')
    // 回读校验也要有，否则注入了但写错值没人知道
    expect(script).toMatch(/entryPagePath[^\n]*未注入|entryPagePath[^\n]*校验/)

    const profiles = JSON.parse(read('config/mp-profiles.json'))
    expect(profiles.platform.entryPagePath).toBe('pages/portal/portal')
    expect(profiles.langhui.entryPagePath).toBe('pages/team/team')
    expect(profiles['weichuan-test'].entryPagePath).toBe('pages/team/team')
  })

  it('门户页读白名单接口、写粘滞、再跳名片墙', () => {
    const ts = read('miniprogram/pages/portal/portal.ts')
    expect(ts).toContain('/api/public/portal-companies')
    expect(ts).toContain('bindCompanyFromScene')
    expect(ts).toContain('reLaunch')
    expect(ts).toContain('/pages/team/team')
    // 扫码入口复用同一套绑定：不许在页面里另写正则解析 scene
    expect(ts).toContain('wx.scanCode')
    expect(ts).not.toMatch(/parseCompanyId\s*\(/)
  })

  it('门户介绍文案读公开设置，空串有端上兜底', () => {
    const ts = read('miniprogram/pages/portal/portal.ts')
    expect(ts).toContain('portal_intro_desc')
    expect(ts).toMatch(/DEFAULT_INTRO|内置|兜底/)
  })

  it('门户不展示无关企业：页面自己不做过滤，信任后端白名单接口', () => {
    const ts = read('miniprogram/pages/portal/portal.ts')
    // 页面若自己按 companyId 范围过滤，就是第二套白名单，日后必然与后端漂移
    expect(ts).not.toMatch(/filter\([^)]*companyId/)
  })
})
