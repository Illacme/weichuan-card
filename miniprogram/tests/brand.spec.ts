import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CONFIGURED_APP_NAME,
  FALLBACK_BRAND,
  applyBrandTitle,
  cachedBrandName,
  resolveBrandTitle,
  startupBrandName,
} from '../utils/brand'

// 品牌名解析 + 真源码去客户化守门。
//
// 现在只有一份真源码（miniprogram/），客户名 / 客户 AppID 由
// `scripts/build_mp_package.py` 按 config/mp-profiles.json 注入到生成产物。
// 真源码必须保持平台基线，否则生成器会判红，且客户信息会随代码扩散。
//
// 这里守住两件事：
//   1. app.json 标题 = brand.ts 镜像常量（首帧与数据加载后显示同一名字）；
//   2. 真源码里不出现任何客户 AppID（wx + 16 位十六进制）。
//      唯一例外：project.config.json 的 AppID 用 config/mp-devtools.json 的本地预览值，
//      否则开发者工具直接打开真源码时插件会因 touristappid 报「AppID 不合法」。
//      产物注入时仍按 profile 覆盖，不影响上传。
// 企业名不出现在真源码则由 source_layout.spec.ts 对 profile 逐条核对。

// 真源码的平台基线品牌名（= app.json 标题 = CONFIGURED_APP_NAME）。
const BRAND_NAME: string = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../app.json'), 'utf8')
).window.navigationBarTitleText

const HERE = dirname(fileURLToPath(import.meta.url)) // miniprogram/tests
const MP_ROOT = join(HERE, '..')
const REPO_ROOT = join(HERE, '../..')
const DEVTOOLS_APPID: string = JSON.parse(
  readFileSync(join(REPO_ROOT, 'config/mp-devtools.json'), 'utf8')
).appid

// 递归收集小程序源码文件（排除 tests 自身：那里用客户名当测试数据是合理的）
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'tests' || name === 'node_modules' || name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sourceFiles(p, out)
    else if (/\.(ts|js|json|wxml|wxss)$/.test(name)) out.push(p)
  }
  return out
}

function stubWx(overrides: Record<string, any> = {}) {
  const stub = { setNavigationBarTitle: vi.fn(), ...overrides }
  vi.stubGlobal('wx', stub)
  return stub
}

describe('brand', () => {
  beforeEach(() => {
    // getStorageSync 返回空 → cachedSettings() 为 null，即「后台配置还没拿到」
    vi.stubGlobal('wx', {
      setNavigationBarTitle: vi.fn(),
      getStorageSync: () => '',
    })
  })

  describe('resolveBrandTitle', () => {
    it('优先用当前企业简称', () => {
      expect(resolveBrandTitle({ shortName: '甲公司', fullName: '甲科技有限公司' })).toBe('甲公司')
    })

    it('没有简称时用全称', () => {
      expect(resolveBrandTitle({ fullName: '甲科技有限公司' })).toBe('甲科技有限公司')
    })

    it('企业信息为空串 / 纯空白时继续往下回落', () => {
      expect(resolveBrandTitle({ shortName: '   ', fullName: '' })).toBe(FALLBACK_BRAND)
      expect(resolveBrandTitle(null)).toBe(FALLBACK_BRAND)
      expect(resolveBrandTitle(undefined)).toBe(FALLBACK_BRAND)
    })

    it('没有企业信息时用后台下发的 brand_name', () => {
      vi.stubGlobal('wx', {
        setNavigationBarTitle: vi.fn(),
        getStorageSync: () => JSON.stringify({ brand_name: '部署方品牌' }),
      })
      expect(resolveBrandTitle(null)).toBe('部署方品牌')
    })

    it('企业信息优先于 brand_name（海报是替企业做的物料，不能顶平台名）', () => {
      vi.stubGlobal('wx', {
        setNavigationBarTitle: vi.fn(),
        getStorageSync: () => JSON.stringify({ brand_name: '部署方品牌' }),
      })
      expect(resolveBrandTitle({ shortName: '甲公司' })).toBe('甲公司')
    })
  })

  describe('cachedBrandName', () => {
    it('只读后台已配置的 brand_name，不套产品名兜底', () => {
      vi.stubGlobal('wx', {
        setNavigationBarTitle: vi.fn(),
        getStorageSync: () => JSON.stringify({ brand_name: '朗汇机电' }),
      })
      expect(cachedBrandName()).toBe('朗汇机电')
    })

    it('没配置 / 纯空白时返回空串，首屏才能留白给中性提示', () => {
      vi.stubGlobal('wx', {
        setNavigationBarTitle: vi.fn(),
        getStorageSync: () => JSON.stringify({ brand_name: '   ' }),
      })
      expect(cachedBrandName()).toBe('')

      vi.stubGlobal('wx', {
        setNavigationBarTitle: vi.fn(),
        getStorageSync: () => '',
      })
      expect(cachedBrandName()).toBe('')
    })
  })

  describe('startupBrandName', () => {
    it('配置文件名称优先于后台 brand_name（企业独立发布时显示自己的标题）', () => {
      // 诱饵：后台下发的是平台品牌。启动首帧绝不能被它盖掉。
      vi.stubGlobal('wx', {
        setNavigationBarTitle: vi.fn(),
        getStorageSync: () => JSON.stringify({ brand_name: '部署方品牌' }),
      })
      expect(startupBrandName()).toBe(CONFIGURED_APP_NAME)
      expect(startupBrandName()).not.toBe('部署方品牌')
    })

    it('配置名与 app.json 的 navigationBarTitleText 逐字一致', () => {
      const app = JSON.parse(readFileSync(join(MP_ROOT, 'app.json'), 'utf8'))
      expect(CONFIGURED_APP_NAME).toBe(app.window.navigationBarTitleText)
      // 产品名兜底与配置名同源：企业改标题时不需要维护第二个字面量。
      expect(FALLBACK_BRAND).toBe(CONFIGURED_APP_NAME)
    })

    it('两页首帧都必须调用启动标题解析，不能退回读 brand_name', () => {
      // 这是「配置名最高优先级」真正生效的接线守门：函数本身对没用，
      // 页面若仍用 cachedBrandName() 首帧就还是平台名，且不会有任何报错。
      for (const rel of ['pages/team/team.ts', 'pages/index/index.ts']) {
        const src = readFileSync(join(MP_ROOT, rel), 'utf8')
        expect(src).toContain('startupBrandName()')
        expect(src).not.toMatch(/bootTitle:\s*cachedBrandName\(\)/)
      }
      // team 自绘导航首屏与遮罩同源，淡出时不闪第二帧标题。
      const team = readFileSync(join(MP_ROOT, 'pages/team/team.ts'), 'utf8')
      expect(team).toMatch(/navTitle:\s*startupBrandName\(\)/)
    })
  })

  describe('applyBrandTitle', () => {
    it('把解析结果写进导航栏标题', () => {
      const wx = stubWx()
      applyBrandTitle({ shortName: '甲公司' })
      expect(wx.setNavigationBarTitle).toHaveBeenCalledWith({ title: '甲公司' })
    })

    it('setNavigationBarTitle 抛错时不冒泡（标题属装饰，不能带崩页面）', () => {
      vi.stubGlobal('wx', {
        setNavigationBarTitle: () => {
          throw new Error('page not ready')
        },
      })
      expect(() => applyBrandTitle({ shortName: '甲公司' })).not.toThrow()
    })
  })

  // ───── 守门：品牌名只在单一来源，不散落到页面 ─────
  describe('源码守门', () => {
    // 客户专属小程序：app.json 全局标题就是这个客户的名字，进入时显示它。
    // 关键不是「是不是客户名」，而是它和 brand.ts 的镜像逐字一致——不一致时
    // 首帧（app.json）和数据加载后（startupBrandName）会显示两个不同的名字。
    it('app.json 的全局标题是本客户名，且与 brand.ts 单一来源逐字一致', () => {
      const app = JSON.parse(readFileSync(join(MP_ROOT, 'app.json'), 'utf8'))
      expect(app.window.navigationBarTitleText).toBe(BRAND_NAME)
      expect(app.window.navigationBarTitleText).toBe(CONFIGURED_APP_NAME)
      expect(app.window.navigationBarTitleText).toBe(FALLBACK_BRAND)
    })

    it(
      '真源码不得出现客户 AppID（本地预览 AppID 仅允许在 project.config.json）',
      () => {
        // app.json 里的插件 provider 是微信官方插件 AppID（如腾讯视频），不是客户 AppID，跳过。
        // project.config.json 允许放 config/mp-devtools.json 指定的本地预览 AppID；
        // 必须是那一个值，换成别的客户 AppID 仍要判红。
        const stray = sourceFiles(MP_ROOT)
          .filter((f) => !f.endsWith('app.json'))
          .filter((f) => {
            if (f !== join(MP_ROOT, 'project.config.json')) return true
            return JSON.parse(readFileSync(f, 'utf8')).appid !== DEVTOOLS_APPID
          })
          .filter((f) => /wx[0-9a-f]{16}/i.test(readFileSync(f, 'utf8')))
        // 报出具体文件，别只丢一句「匹配失败」——这类断言失败时必须一眼知道改哪
        expect(stray).toEqual([])
      },
      // 要遍历并读取整个小程序目录，实测约 4.5s——贴着 vitest 默认 5s 上限，
      // 机器一忙就被判超时（表现为与被测代码无关的偶发红）。给一个宽裕的上限。
      30000
    )
  })
})
