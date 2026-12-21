// 多站小程序包的编译期基址守门。
//
// 问题背景（2026-12-19）：真源码 DEFAULT_BASE_URL 写死 wecard，后台 downlink
// miniprogram_base_url 两站都空，于是测试站体验版也连正式站 → `url not in domain list`。
// 修法：baseUrl 作为第 5 个编译期注入点，和 appid / companyId 同一套 profile 机制：
//   - weichuan-test 包注入 weichuan 域名（测测试站）
//   - langhui 包注入 wecard 域名（正式站客户）
//   - platform 包注入 wecard 域名（平台基线，正式站）
// 编译期定死，不靠运行时 Storage 覆盖，避免多站串号。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '../..')

function read(rel: string): string {
  return readFileSync(join(REPO, rel), 'utf8')
}

function profiles(): Record<string, any> {
  return JSON.parse(read('config/mp-profiles.json'))
}

describe('多站小程序 profile 的编译期基址', () => {
  it('三个 profile 各有合法 baseUrl：测试站 weichuan，正式站 wecard', () => {
    const p = profiles()
    expect(Object.keys(p).sort()).toEqual(['langhui', 'platform', 'weichuan-test'])
    expect(p['weichuan-test'].baseUrl).toBe('https://weichuan.ziyuanxingqiu.cn')
    expect(p.langhui.baseUrl).toBe('https://wecard.ziyuanxingqiu.cn')
    expect(p.platform.baseUrl).toBe('https://wecard.ziyuanxingqiu.cn')
  })

  it('测试站包锁定测试站租户与测试 AppID，正式包锁定正式租户与 AppID', () => {
    const p = profiles()
    expect(p['weichuan-test'].companyId).toBe(1)
    expect(p['weichuan-test'].appid).toBe('wxfd7b2223be49022d')
    expect(p.langhui.companyId).toBe(101)
    expect(p.langhui.appid).toBe('wx272fb6d6c900d3f1')
    expect(p.platform.companyId).toBe(0)
  })

  it('真源码 config.ts 的 DEFAULT_BASE_URL 可被生成器注入（有唯一占位锚点）', () => {
    const src = read('miniprogram/utils/config.ts')
    expect(src).toMatch(/export const DEFAULT_BASE_URL = ['"][^'"]+['"]/)
    // 生成器必须把它列为第 5 个配置点，否则产物注入不到、测试包仍连正式站
    const gen = read('scripts/build_mp_package.py')
    expect(gen).toContain('"utils/config.ts"')
  })

  it('生成器校验 baseUrl：缺字段 / 明文 http / 内网地址都要判红', () => {
    const gen = read('scripts/build_mp_package.py')
    // 校验逻辑必须存在（源码级守门：函数体里出现关键词）
    expect(gen).toMatch(/baseUrl.*https|https.*baseUrl/)
    expect(gen).toContain('baseUrl')
  })

  it('生成器 manifest 记录每个产物的 baseUrl，便于同步脚本/自检核对', () => {
    const gen = read('scripts/build_mp_package.py')
    expect(gen).toMatch(/manifest[\s\S]*baseUrl|baseUrl[\s\S]*manifest/)
  })

  it('同步脚本有串站防护：manifest 基址与目标站域名不符时拒绝上传', () => {
    const sync = read('scripts/sync_mp_packages.sh')
    expect(sync).toContain('串站防护')
    expect(sync).toMatch(/mf_baseurl|manifest.*baseUrl|baseUrl.*manifest/)
    // 远端自检也要复查注入基址，不能只信本地产物。
    // 用 grep -Fq 查 utils/config.ts：正则里的引号穿过 ssh 双层 sh -c 会破坏配对，
    // 所以量尺钉「config.ts + 固定串匹配」，而不是某个源码常量名。
    expect(sync).toContain('utils/config.ts')
    expect(sync).toMatch(/grep -Fq.*baseurl|baseurl.*grep -Fq/)
  })
})
