// 海报导出主色跟随两轴主题（P1）：
//
// Canvas 2D 读不到 WXSS 的 CSS 变量，所以端上维护一份与 app.wxss --wc-primary
// 对齐的镜像色板。本文件双向钉死两件事：
//   ① 镜像与 app.wxss 逐款一致（改了配色忘同步就红）；
//   ② poster.ts 的 drawContent 真的用当前主题色画分隔线与强调文字，
//      而不是把默认蓝 #1a8cff / #9ad0ff 写死在绘制代码里。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const MP = resolve(HERE, '..')

function read(rel: string): string {
  return readFileSync(resolve(MP, rel), 'utf8')
}

function wxssPrimaryBlocks(): Record<string, string> {
  const src = read('app.wxss')
  const out: Record<string, string> = {}
  const pageBlock = src.match(/page\s*\{([\s\S]*?)\}/)
  if (pageBlock) {
    const m = pageBlock[1].match(/--wc-primary:\s*(#[0-9a-fA-F]{6})/)
    if (m) out.default = m[1].toLowerCase()
  }
  for (const m of src.matchAll(/\.(wc-style-[\w-]+|wc-brand-[\w-]+)\s*\{([\s\S]*?)\}/g)) {
    const p = m[2].match(/--wc-primary:\s*(#[0-9a-fA-F]{6})/)
    if (!p) continue
    const key = m[1].replace(/^wc-style-/, '').replace(/^wc-brand-/, 'brand-')
    out[key] = p[1].toLowerCase()
  }
  return out
}

let captured: any = null
const wxStub: any = {
  getStorageSync: vi.fn(() => ''),
  setStorageSync: vi.fn(),
}

beforeEach(() => {
  vi.resetModules()
  captured = null
  vi.stubGlobal('Page', (opts: any) => { captured = opts })
  vi.stubGlobal('getApp', () => ({ globalData: {} }))
  vi.stubGlobal('wx', wxStub)
  wxStub.getStorageSync.mockReset()
  wxStub.getStorageSync.mockReturnValue('')
})

async function loadPoster() {
  await import('../pages/poster/poster')
  if (!captured) throw new Error('poster 页面未注册')
  const inst: any = {
    data: JSON.parse(JSON.stringify(captured.data || {})),
    setData(patch: any) { Object.assign(this.data, patch) },
  }
  for (const k of Object.keys(captured)) {
    if (typeof captured[k] === 'function') inst[k] = captured[k].bind(inst)
  }
  return inst
}

function fakeCtx() {
  const strokes: string[] = []
  return {
    strokes,
    fillStyle: '',
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetY: 0,
    font: '',
    textAlign: '',
    fillRect() { strokes.push(this.fillStyle) },
    fillText() { strokes.push(this.fillStyle) },
  }
}

function geo(light = false): any {
  return {
    light,
    card: null,
    rule: { x: 0, y: 10, w: 100, h: 2 },
    items: [
      { text: '强调文案', accent: true, x: 0, y: 50, size: 20 },
      { text: '普通文案', x: 0, y: 80, size: 14 },
    ],
  }
}

describe('海报主色镜像与 app.wxss 对账', () => {
  it('TS 色板与 app.wxss 的 4 风格 + 10 品牌色 --wc-primary 逐项相等', async () => {
    const { STYLE_PRIMARY, BRAND_PRIMARY } = await import('../utils/themePalette')
    const actual = wxssPrimaryBlocks()
    const mirror: Record<string, string> = {}
    Object.entries(STYLE_PRIMARY).forEach(([k, v]) => { mirror[k] = v.toLowerCase() })
    Object.entries(BRAND_PRIMARY).forEach(([k, v]) => { mirror[k] = v.toLowerCase() })
    expect(Object.keys(actual).sort()).toEqual([
      'brand-amber', 'brand-coral', 'brand-crimson', 'brand-forest',
      'brand-indigo', 'brand-magenta', 'brand-ocean', 'brand-royal',
      'brand-scarlet', 'brand-violet', 'default', 'ink', 'teal', 'warm',
    ])
    expect(mirror).toEqual(actual)
  })

  it('两轴解析：品牌色覆盖风格默认色，未知 id 回落 default', async () => {
    const { posterPalette } = await import('../utils/themePalette')
    expect(posterPalette('wc-style-default').primary).toBe('#1a8cff')
    expect(posterPalette('wc-style-ink').primary).toBe('#3d4b5c')
    expect(posterPalette('wc-style-teal').primary).toBe('#0f766e')
    expect(posterPalette('wc-style-warm').primary).toBe('#8f6320')
    expect(posterPalette('wc-style-ink wc-brand-crimson').primary).toBe('#a01f2e')
    expect(posterPalette('wc-style-teal wc-brand-ocean').primary).toBe('#0b5585')
    expect(posterPalette('wc-style-neon wc-brand-nope').primary).toBe('#1a8cff')
  })

  it('深色背景强调色由主色提亮得到，默认色系下与原有 #9ad0ff 视觉一致', async () => {
    const { posterPalette, lightenHex } = await import('../utils/themePalette')
    expect(lightenHex('#1a8cff')).toMatch(/^#[0-9a-f]{6}$/)
    const original = [0x9a, 0xd0, 0xff]
    const got = posterPalette('wc-style-default').accentOnDark
    for (let i = 0; i < 3; i++) {
      const v = parseInt(got.slice(1 + i * 2, 3 + i * 2), 16)
      expect(Math.abs(v - original[i]), `通道 ${i} 偏离原强调色过多`).toBeLessThanOrEqual(8)
    }
    // 换色系后深底强调色也跟着变，且与浅底主色不同
    expect(posterPalette('wc-style-ink wc-brand-crimson').accentOnDark)
      .not.toBe(posterPalette('wc-style-default').accentOnDark)
  })
})

describe('海报绘制使用当前主题色', () => {
  it('默认主题：分隔线与浅底强调字沿用原蓝色，零视觉突变', async () => {
    const page = await loadPoster()
    const ctx = fakeCtx()
    page.drawContent(ctx, 320, 460, geo(false))
    // strokes: 分隔线、强调字、普通字
    expect(ctx.strokes[0]).toBe('#1a8cff')
    expect(ctx.strokes[1]).toBe('#1a8cff')
    expect(ctx.strokes[2]).toBe('#222222')
  })

  it('缓存了品牌配色后：分隔线与强调字换成该品牌主色，深底强调字同步提亮', async () => {
    wxStub.getStorageSync.mockImplementation((k: string) =>
      k.startsWith('wc_theme_id:') ? 'wc2:ink|brand-crimson' : ''
    )
    const page = await loadPoster()
    const ctx = fakeCtx()
    page.drawContent(ctx, 320, 460, geo(false))
    expect(ctx.strokes[0]).toBe('#a01f2e')
    expect(ctx.strokes[1]).toBe('#a01f2e')

    const dark = fakeCtx()
    page.drawContent(dark, 320, 460, geo(true))
    expect(dark.strokes[0]).toBe('rgba(255,255,255,0.78)')
    const { posterPalette } = await import('../utils/themePalette')
    expect(dark.strokes[1]).toBe(posterPalette('wc-style-ink wc-brand-crimson').accentOnDark)
  })

  it('poster.ts 绘制区不再残留默认主色硬编码', () => {
    const src = read('pages/poster/poster.ts')
      .split('\n')
      .filter((l) => !/^\s*\/\//.test(l))
      .join('\n')
    expect(src).not.toContain('#1a8cff')
    expect(src).not.toContain('#9ad0ff')
  })
})
