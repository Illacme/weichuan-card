// 版本诊断里的海报字体探测：真机核对十档到底命中了哪个系统字族、哪些档位回了兜底。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installPageCapture, capturedPage, makeInstance, installWx, installApp } from './helpers/harness'
import { diagnosePosterFonts, clearPosterFontCache, setPosterCustomFont, clearPosterCustomFonts } from '../utils/posterFont'
import { probePosterFontsOnPage } from '../utils/posterFontDiag'

const mocks = vi.hoisted(() => ({ request: vi.fn(async (..._args: any[]): Promise<any> => ({})) }))
vi.mock('../utils/request', () => ({
  request: mocks.request,
  assetUrl: (u: string) =>
    u ? (/^https?:\/\//i.test(u) ? u : `https://cdn.test${u.startsWith('/') ? '' : '/'}${u}`) : '',
  apiBaseUrl: () => 'https://api.test',
}))
vi.mock('../utils/adminEntry', () => ({ goAdminArea: vi.fn(async () => {}) }))

// 模拟 iOS 字库：宋体/楷体/仿宋只有 Kaiti SC / STFangsong 可单独命中，
// 其余字族宽度与 sans-serif 或通用 serif 相同 → 被判为回退。
function iosCtx(): any {
  return {
    font: '',
    measureText() {
      const f = this.font.replace(/^\d+px /, '')
      const w =
        f === 'sans-serif' ? 100 : f === 'serif' ? 108 : f === 'Kaiti SC' ? 115 : f === 'STFangsong' ? 120 : 100
      return { width: w }
    },
    clearRect() {},
    fillText() {},
    getImageData(_x: number, _y: number, w: number, h: number) {
      const data = new Uint8ClampedArray(w * h * 4)
      const isSerif = this.font.indexOf('serif') >= 0 && this.font.indexOf('sans-serif') < 0
      for (let i = 0; i < data.length; i += 4) {
        data[i] = isSerif ? 200 : 0
        data[i + 3] = 255
      }
      return { data }
    },
  }
}

let wxStub: any
beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  const installed = installWx()
  wxStub = installed.wx
  installApp({ myStaffId: 0 })
  mocks.request.mockReset()
  mocks.request.mockImplementation(async () => ({}))
  clearPosterFontCache()
  clearPosterCustomFonts()
})

function stubDiagCanvas(ctx: any) {
  wxStub.createSelectorQuery = vi.fn(() => ({
    select: vi.fn((sel: string) => ({
      sel,
      fields: vi.fn((opts: any) => ({
        opts,
        exec: vi.fn((cb: any) => cb([{ node: { getContext: () => ctx }, width: 2, height: 2 }])),
      })),
    })),
  }))
  wxStub.getSystemInfoSync = vi.fn(() => ({ platform: 'ios', system: 'iOS 17.0' }))
}

describe('海报字体探测（版本诊断）', () => {
  it('十档逐档给出实际字族与命中 / 回退结论', () => {
    const rows = diagnosePosterFonts(iosCtx(), 'ios')
    expect(rows.length).toBe(12)
    expect(rows[0]).toEqual({ k: '平台', v: 'ios' })
    const byName = Object.fromEntries(rows.map((r) => [r.k, r.v]))
    expect(byName['系统']).toBe('sans-serif · 系统默认')
    expect(byName['宋体']).toBe('serif · 通用衬线（本机中文衬线字库，可用）')
    expect(byName['黑体']).toBe('sans-serif · 通用无衬线（同系统默认）')
    expect(byName['雅黑']).toBe('sans-serif · 通用无衬线（同系统默认）')
    expect(byName['楷体']).toBe('Kaiti SC · 命中 楷体字族')
    expect(byName['仿宋']).toBe('STFangsong · 命中 仿宋字族')
    expect(byName['得意黑']).toBe('sans-serif · 本机无得意黑字库，动态子集未加载（暂按无衬线渲染）')
    expect(byName['圆体']).toBe('sans-serif · 本机无圆体字库，动态子集未加载（暂按无衬线渲染）')
    expect(byName['毛笔楷']).toBe('sans-serif · 本机无毛笔楷字库，动态子集未加载（暂按无衬线渲染）')
    expect(byName['行书']).toBe('sans-serif · 本机无行书字库，动态子集未加载（暂按无衬线渲染）')
    expect(byName['中文衬线差异']).toContain('像素不同，衬线档确实换字形')
  })

  it('页面上探测走隐藏 canvas，并补上系统版本；查询节点 id 与海报页一致', async () => {
    stubDiagCanvas(iosCtx())
    const rows = await probePosterFontsOnPage()
    expect(wxStub.createSelectorQuery).toHaveBeenCalledTimes(1)
    const sel = wxStub.createSelectorQuery.mock.results[0].value.select
    expect(sel).toHaveBeenCalledWith('#font-diag-canvas')
    expect(rows[0]).toEqual({ k: '平台', v: 'ios' })
    expect(rows[1]).toEqual({ k: '系统', v: 'iOS 17.0' })
    expect(rows.find((r) => r.k === '楷体')!.v).toBe('Kaiti SC · 命中 楷体字族')
  })

  it('画布不可用时只给一行提示，诊断弹窗照常能打开', async () => {
    delete wxStub.createSelectorQuery
    const rows = await probePosterFontsOnPage()
    expect(rows).toEqual([{ k: '探测状态', v: '画布不可用（无查询接口）' }])
  })

  it('「我的」页长按版本戳：诊断分组与可复制文本都含海报字体探测结果', async () => {
    stubDiagCanvas(iosCtx())
    mocks.request.mockImplementation(async (_m: string, path: string) =>
      path === '/api/home-layout' ? { code: 0, featDotColor: 'theme' } : {}
    )
    await import('../pages/employee/me/me')
    const p = makeInstance(capturedPage())
    await p.onDiagnoseLongPress()
    expect(p.data.diagVisible).toBe(true)
    const g = p.data.diagGroups.find((x: any) => x.label === '海报字体探测')
    expect(g).toBeTruthy()
    expect(g.rows.find((r: any) => r.k === '系统').v).toBe('iOS 17.0')
    expect(g.rows.find((r: any) => r.k === '楷体').v).toBe('Kaiti SC · 命中 楷体字族')
    expect(p.data.diagText).toContain('[海报字体探测]')
    expect(p.data.diagText).toContain('Kaiti SC · 命中 楷体字族')
    expect(p.data.diagText).toContain('中文衬线差异')
  })

  it('自托管七款开源子集已加载时，诊断明确标注 Canvas 生效而不误报回退', () => {
    setPosterCustomFont('kai', 'WcPosterKai_abcd1234')
    setPosterCustomFont('fangsong', 'WcPosterFangSong_eeff5678')
    setPosterCustomFont('yahei', 'WcPosterYaHei_99aa1122')
    setPosterCustomFont('smiley', 'WcPosterSmiley_5566aabb')
    setPosterCustomFont('round', 'WcPosterRound_7788ccdd')
    setPosterCustomFont('mashan', 'WcPosterMaShan_aabb3344')
    setPosterCustomFont('zhimang', 'WcPosterZhiMang_ccdd5566')
    const rows = diagnosePosterFonts(iosCtx(), 'ios')
    const byName = Object.fromEntries(rows.map((r) => [r.k, r.v]))
    expect(byName['楷体']).toBe('WcPosterKai_abcd1234 · 自托管楷体子集已加载（Canvas 生效）')
    expect(byName['仿宋']).toBe('WcPosterFangSong_eeff5678 · 自托管仿宋子集已加载（Canvas 生效）')
    expect(byName['雅黑']).toBe('WcPosterYaHei_99aa1122 · 自托管雅黑子集已加载（Canvas 生效）')
    expect(byName['得意黑']).toBe('WcPosterSmiley_5566aabb · 自托管得意黑子集已加载（Canvas 生效）')
    expect(byName['圆体']).toBe('WcPosterRound_7788ccdd · 自托管圆体子集已加载（Canvas 生效）')
    expect(byName['毛笔楷']).toBe('WcPosterMaShan_aabb3344 · 自托管毛笔楷子集已加载（Canvas 生效）')
    expect(byName['行书']).toBe('WcPosterZhiMang_ccdd5566 · 自托管行书子集已加载（Canvas 生效）')
    expect(byName['宋体']).toBe('serif · 通用衬线（本机中文衬线字库，可用）')
  })

  it('源码守门：两个诊断页都挂了隐藏 2D 画布并调用探测工具', () => {
    const base = resolve(dirname(fileURLToPath(import.meta.url)), '..')
    const meWxml = readFileSync(resolve(base, 'pages/employee/me/me.wxml'), 'utf8')
    const portalWxml = readFileSync(resolve(base, 'pages/portal/portal.wxml'), 'utf8')
    const appWxss = readFileSync(resolve(base, 'app.wxss'), 'utf8')
    const meTs = readFileSync(resolve(base, 'pages/employee/me/me.ts'), 'utf8')
    const portalTs = readFileSync(resolve(base, 'pages/portal/portal.ts'), 'utf8')
    for (const wxml of [meWxml, portalWxml]) {
      expect(wxml).toContain('<canvas type="2d" id="font-diag-canvas" class="diag-font-canvas" />')
    }
    expect(appWxss).toContain('.diag-font-canvas')
    expect(meTs).toContain("label: '海报字体探测', rows: await probePosterFontsOnPage()")
    expect(portalTs).toContain("label: '海报字体探测', rows: await probePosterFontsOnPage()")
  })
})

describe('海报字体探测 · Android 12 无具名字族场景', () => {
  it('具名字族全未命中时，明确给出两档实际可用字形而不是笼统「全回退」', () => {
    clearPosterFontCache()
    const ctx: any = {
      font: '',
      measureText(t: string) {
        const fam = this.font.replace(/^\d+px /, '')
        return { width: (t || '').length * (fam === 'serif' ? 14 : 12) }
      },
      clearRect() {},
      fillText() {},
      getImageData(_x: number, _y: number, w: number, h: number) {
        const data = new Uint8ClampedArray(w * h * 4)
        const isSerif = this.font === '20px serif'
        for (let i = 0; i < data.length; i += 4) {
          data[i] = isSerif ? 180 : 0
          data[i + 3] = 255
        }
        return { data }
      },
    }
    const rows = diagnosePosterFonts(ctx, 'android')
    const byName = Object.fromEntries(rows.map((r) => [r.k, r.v]))
    expect(byName['系统']).toBe('sans-serif · 系统默认')
    expect(byName['宋体']).toBe('serif · 通用衬线（本机中文衬线字库，可用）')
    expect(byName['楷体']).toBe('serif · 本机无楷体字库，按衬线渲染（同宋体）')
    expect(byName['仿宋']).toBe('serif · 本机无仿宋字库，按衬线渲染（同宋体）')
    expect(byName['黑体']).toBe('sans-serif · 通用无衬线（同系统默认）')
    expect(byName['雅黑']).toBe('sans-serif · 通用无衬线（同系统默认）')
    expect(byName['得意黑']).toBe('sans-serif · 本机无得意黑字库，动态子集未加载（暂按无衬线渲染）')
    expect(byName['圆体']).toBe('sans-serif · 本机无圆体字库，动态子集未加载（暂按无衬线渲染）')
    expect(byName['毛笔楷']).toBe('sans-serif · 本机无毛笔楷字库，动态子集未加载（暂按无衬线渲染）')
    expect(byName['行书']).toBe('sans-serif · 本机无行书字库，动态子集未加载（暂按无衬线渲染）')
    expect(byName['中文衬线差异']).toContain('像素不同，衬线档确实换字形')
  })
})
