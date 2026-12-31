// 海报楷体 / 仿宋动态 WOFF 子集加载器测试。
// 守门要点：按海报实际文字请求子集、loadFontFace 的 native 作用域、
// 加载成功后 Canvas 真正切到自托管字族、失败平滑回落、相同字符集缓存复用。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installWx, installApp } from './helpers/harness'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
  assetUrl: (u: string) => (u ? (/^https?:\/\//i.test(u) ? u : `https://cdn.test${u.startsWith('/') ? '' : '/'}${u}`) : ''),
  apiBaseUrl: () => 'https://api.test',
}))
vi.mock('../utils/request', () => mocks)

const CARD = {
  employee: { name: '张伟', title: '销售经理', phone: '13800138000', landline: '010-8888', email: 'zw@demo.cn' },
  company: { fullName: '朗汇科技有限公司', address: '北京市朝阳区' },
}
const LAYOUT = { customText: '诚信服务' }

let wxStub: any
beforeEach(() => {
  vi.resetModules()
  const installed = installWx()
  wxStub = installed.wx
  wxStub.loadFontFace = vi.fn((o: any) => o && o.success && o.success({ status: 'loaded' }))
  installApp({ myStaffId: 0 })
  mocks.request.mockReset()
  mocks.request.mockImplementation(async () => ({}))
})

describe('海报动态字体子集加载器', () => {
  it('按海报实际文字收集请求文本，并调用 wx.loadFontFace(native) 注册自托管字族', async () => {
    const loader = await import('../utils/posterFontLoader')
    const fontMod = await import('../utils/posterFont')
    const text = loader.collectPosterText(CARD, LAYOUT, '12月31日 星期四')
    expect(text).toContain('张伟')
    expect(text).toContain('朗汇科技有限公司')
    expect(text).toContain('诚信服务')
    expect(text).toContain('12月31日 星期四')
    expect(text).toContain('长按识别名片')

    expect(loader.isPosterFontReady('kai', text)).toBe(false)
    mocks.request.mockResolvedValue({ code: 0, data: { family: 'WcPosterKai', path: '/poster-fonts/a1b2c3d4e5f6.woff' } })
    const family = await loader.ensurePosterFont('kai', text)
    expect(family).toBe('WcPosterKai_a1b2c3d4')
    expect(mocks.request).toHaveBeenCalledTimes(1)
    expect(mocks.request.mock.calls[0][0]).toBe('GET')
    expect(mocks.request.mock.calls[0][1]).toBe('/api/public/poster-font-subset')
    expect(mocks.request.mock.calls[0][2]).toEqual({ family: 'kai', text })
    expect(wxStub.loadFontFace).toHaveBeenCalledTimes(1)
    expect(wxStub.loadFontFace.mock.calls[0][0]).toEqual({
      family: 'WcPosterKai_a1b2c3d4',
      source: 'url("https://cdn.test/poster-fonts/a1b2c3d4e5f6.woff")',
      scopes: ['native', 'webview'],
      global: true,
      success: expect.any(Function),
      fail: expect.any(Function),
    })
    expect(loader.isPosterFontReady('kai', text)).toBe(true)
    // Canvas 真正用上该字族，且诊断页能看出是自托管子集生效
    expect(fontMod.resolvePosterCanvasFont('kai')).toBe('WcPosterKai_a1b2c3d4')
    expect(fontMod.posterFontDecl(20, 'bold', 'kai')).toBe('bold 20px WcPosterKai_a1b2c3d4')
    expect(fontMod.diagnosePosterFonts().find((r) => r.k === '楷体')!.v).toContain('自托管楷体子集已加载')
    expect(fontMod.diagnosePosterFonts().find((r) => r.k === '仿宋')!.v).not.toContain('自托管仿宋子集已加载')
  })

  it('仿宋档走 WcPosterFangSong，非动态档位不发子集请求', async () => {
    const loader = await import('../utils/posterFontLoader')
    const fontMod = await import('../utils/posterFont')
    const text = loader.collectPosterText(CARD, LAYOUT)
    mocks.request.mockResolvedValue({ code: 0, data: { family: 'WcPosterFangSong', path: '/poster-fonts/f00d12345678.woff' } })
    expect(await loader.ensurePosterFont('serif', text)).toBeNull()
    expect(mocks.request).not.toHaveBeenCalled()
    expect(await loader.ensurePosterFont('fangsong', text)).toBe('WcPosterFangSong_f00d1234')
    expect(mocks.request.mock.calls[0][2].family).toBe('fangsong')
    expect(fontMod.resolvePosterCanvasFont('fangsong')).toBe('WcPosterFangSong_f00d1234')
    expect(fontMod.diagnosePosterFonts().find((r) => r.k === '仿宋')!.v).toContain('自托管仿宋子集已加载')
  })

  it('雅黑档走开源 Droid Sans Fallback 子集 WcPosterYaHei，与黑体 / 系统默认区分', async () => {
    const loader = await import('../utils/posterFontLoader')
    const fontMod = await import('../utils/posterFont')
    const text = loader.collectPosterText(CARD, LAYOUT)
    mocks.request.mockResolvedValue({ code: 0, data: { family: 'WcPosterYaHei', path: '/poster-fonts/99aa1122.woff' } })
    expect(await loader.ensurePosterFont('yahei', text)).toBe('WcPosterYaHei_99aa1122')
    expect(mocks.request.mock.calls[0][2].family).toBe('yahei')
    expect(fontMod.resolvePosterCanvasFont('yahei')).toBe('WcPosterYaHei_99aa1122')
    expect(fontMod.diagnosePosterFonts().find((r) => r.k === '雅黑')!.v).toContain('自托管雅黑子集已加载')
    expect(fontMod.resolvePosterCanvasFont('sans')).not.toContain('WcPosterYaHei')
  })

  it('得意黑 / 圆体走 WcPosterSmiley / WcPosterRound 子集，与系统无衬线区分', async () => {
    const loader = await import('../utils/posterFontLoader')
    const fontMod = await import('../utils/posterFont')
    const text = loader.collectPosterText(CARD, LAYOUT)
    for (const tc of [
      { key: 'smiley', family: 'WcPosterSmiley', path: '/poster-fonts/11223344.woff', label: '得意黑' },
      { key: 'round', family: 'WcPosterRound', path: '/poster-fonts/55667788.woff', label: '圆体' },
    ]) {
      mocks.request.mockResolvedValueOnce({ code: 0, data: { family: tc.family, path: tc.path } })
      const alias = await loader.ensurePosterFont(tc.key, text)
      expect(alias).toBe(tc.family + '_' + tc.path.split('/').pop()!.slice(0, 8))
      expect(mocks.request.mock.calls[mocks.request.mock.calls.length - 1][2].family).toBe(tc.key)
      expect(fontMod.resolvePosterCanvasFont(tc.key)).toBe(alias)
      expect(fontMod.diagnosePosterFonts().find((r) => r.k === tc.label)!.v).toContain('自托管' + tc.label + '子集已加载')
    }
    expect(fontMod.resolvePosterCanvasFont('sans')).not.toContain('WcPosterSmiley')
    expect(fontMod.resolvePosterCanvasFont('sans')).not.toContain('WcPosterRound')
  })

  it('毛笔楷 / 行书走 WcPosterMaShan / WcPosterZhiMang 子集，与系统无衬线区分', async () => {
    const loader = await import('../utils/posterFontLoader')
    const fontMod = await import('../utils/posterFont')
    const text = loader.collectPosterText(CARD, LAYOUT)
    for (const tc of [
      { key: 'mashan', family: 'WcPosterMaShan', path: '/poster-fonts/aabb3344.woff', label: '毛笔楷' },
      { key: 'zhimang', family: 'WcPosterZhiMang', path: '/poster-fonts/ccdd5566.woff', label: '行书' },
    ]) {
      mocks.request.mockResolvedValueOnce({ code: 0, data: { family: tc.family, path: tc.path } })
      const alias = await loader.ensurePosterFont(tc.key, text)
      expect(alias).toBe(tc.family + '_' + tc.path.split('/').pop()!.slice(0, 8))
      expect(mocks.request.mock.calls[mocks.request.mock.calls.length - 1][2].family).toBe(tc.key)
      expect(fontMod.resolvePosterCanvasFont(tc.key)).toBe(alias)
      expect(fontMod.diagnosePosterFonts().find((r) => r.k === tc.label)!.v).toContain('自托管' + tc.label + '子集已加载')
    }
    expect(fontMod.resolvePosterCanvasFont('sans')).not.toContain('WcPosterMaShan')
    expect(fontMod.resolvePosterCanvasFont('sans')).not.toContain('WcPosterZhiMang')
  })

  it('相同字符集（顺序不同）复用同一份子集，不重复请求也不重复 loadFontFace', async () => {
    const loader = await import('../utils/posterFontLoader')
    expect(loader.posterTextKey('张伟ABC')).toBe(loader.posterTextKey('伟张CBA'))
    mocks.request.mockResolvedValue({ code: 0, data: { family: 'WcPosterKai', path: '/poster-fonts/12345678abcd.woff' } })
    const a = await loader.ensurePosterFont('kai', '张伟ABC')
    const b = await loader.ensurePosterFont('kai', '伟张CBA')
    expect(a).toBe(b)
    expect(mocks.request).toHaveBeenCalledTimes(1)
    expect(wxStub.loadFontFace).toHaveBeenCalledTimes(1)
  })

  it('字符集合变化时重新切子集，切换新字族别名以避开旧字形残留', async () => {
    const loader = await import('../utils/posterFontLoader')
    mocks.request
      .mockResolvedValueOnce({ code: 0, data: { family: 'WcPosterKai', path: '/poster-fonts/aaaa1111.woff' } })
      .mockResolvedValueOnce({ code: 0, data: { family: 'WcPosterKai', path: '/poster-fonts/bbbb2222.woff' } })
    const first = await loader.ensurePosterFont('kai', '张伟')
    const second = await loader.ensurePosterFont('kai', '张伟李娜')
    expect(first).toBe('WcPosterKai_aaaa1111')
    expect(second).toBe('WcPosterKai_bbbb2222')
    expect(mocks.request).toHaveBeenCalledTimes(2)
    expect(wxStub.loadFontFace).toHaveBeenCalledTimes(2)
  })

  it('接口报错 / loadFontFace 失败 / 网络异常都不 reject，回落到系统单字族探针', async () => {
    const loader = await import('../utils/posterFontLoader')
    const fontMod = await import('../utils/posterFont')
    fontMod.clearPosterFontCache()
    mocks.request.mockResolvedValue({ code: 1, msg: '字体子集生成失败' })
    expect(await loader.ensurePosterFont('kai', '张伟')).toBeNull()
    expect(wxStub.loadFontFace).not.toHaveBeenCalled()
    expect(fontMod.resolvePosterCanvasFont('kai')).not.toContain('WcPosterKai')

    mocks.request.mockResolvedValue({ code: 0, data: { family: 'WcPosterKai', path: '/poster-fonts/aaaa1111.woff' } })
    wxStub.loadFontFace = vi.fn((o: any) => o && o.fail && o.fail({ errMsg: 'loadFontFace:fail' }))
    expect(await loader.ensurePosterFont('kai', '张伟')).toBeNull()
    expect(loader.isPosterFontReady('kai', '张伟')).toBe(false)

    mocks.request.mockRejectedValue(new Error('timeout'))
    expect(await loader.ensurePosterFont('fangsong', '张伟')).toBeNull()
  })

  it('请求文本超过上限时截断，避免后端 600 字符拒绝', async () => {
    const loader = await import('../utils/posterFontLoader')
    mocks.request.mockResolvedValue({ code: 0, data: { family: 'WcPosterKai', path: '/poster-fonts/aaaa1111.woff' } })
    const long = '汉'.repeat(900)
    await loader.ensurePosterFont('kai', long)
    expect(mocks.request.mock.calls[0][2].text.length).toBe(loader.POSTER_SUBSET_TEXT_MAX)
  })

  it('resetPosterFontLoader 清空缓存后可再次加载', async () => {
    const loader = await import('../utils/posterFontLoader')
    const fontMod = await import('../utils/posterFont')
    mocks.request.mockResolvedValue({ code: 0, data: { family: 'WcPosterKai', path: '/poster-fonts/aaaa1111.woff' } })
    await loader.ensurePosterFont('kai', '张伟')
    expect(loader.isPosterFontReady('kai', '张伟')).toBe(true)
    loader.resetPosterFontLoader()
    expect(loader.isPosterFontReady('kai', '张伟')).toBe(false)
    expect(fontMod.resolvePosterCanvasFont('kai')).not.toContain('WcPosterKai')
    await loader.ensurePosterFont('kai', '张伟')
    expect(mocks.request).toHaveBeenCalledTimes(2)
  })
})

describe('海报页接入动态子集', () => {
  it('切到楷体时按当前名片+标语请求子集，绘制层用加载成功的自托管字族', async () => {
    const loader = await import('../utils/posterFontLoader')
    loader.resetPosterFontLoader()
    mocks.request.mockImplementation(async (_m: string, path: string) => {
      if (path === '/api/public/poster-font-subset') {
        return { code: 0, data: { family: 'WcPosterKai', path: '/poster-fonts/abcd1234.woff' } }
      }
      return {}
    })
    installWx({
      loadFontFace: vi.fn((o: any) => o && o.success && o.success({ status: 'loaded' })),
      createSelectorQuery: () => ({ select: () => ({ fields: () => ({ exec: (cb: any) => cb([]) }) }) }),
      getSystemInfoSync: () => ({ pixelRatio: 2, platform: 'android' }),
      showToast: vi.fn(),
      showModal: vi.fn((o: any) => o && o.success && o.success({ confirm: true })),
      saveImageToPhotosAlbum: vi.fn((o: any) => o.success({})),
      canIUse: vi.fn(() => true),
      showShareImageMenu: vi.fn((o: any) => o.success({})),
      canvasToTempFilePath: vi.fn((o: any) => o.success({ tempFilePath: 'wxfile://tmp.png' })),
      getStorageSync: vi.fn(() => ''),
      setStorageSync: vi.fn(),
      removeStorageSync: vi.fn(),
      chooseMedia: vi.fn(),
      uploadFile: vi.fn(),
    })
    const { installPageCapture, capturedPage, makeInstance } = await import('./helpers/harness')
    installPageCapture()
    await import('../pages/poster/poster')
    const page = makeInstance(capturedPage())
    page.data.card = CARD
    page.data.layout = { ...page.data.layout, posterFont: 'kai', customText: '诚信服务' }
    page.data.dailyLabel = '12月31日'
    page.pickPosterFont({ currentTarget: { dataset: { font: 'kai' } } })
    await new Promise((r) => setTimeout(r, 20))
    const subsetCall = mocks.request.mock.calls.find((c) => c[1] === '/api/public/poster-font-subset')
    expect(subsetCall).toBeTruthy()
    expect(subsetCall![2].family).toBe('kai')
    expect(subsetCall![2].text).toContain('张伟')
    expect(subsetCall![2].text).toContain('诚信服务')
    expect(page.data.layout.posterFont).toBe('kai')
    loader.resetPosterFontLoader()
  })

  it('源码守门：海报页在绘制前确保字体子集，字体解析优先自托管别名', () => {
    const base = resolve(dirname(fileURLToPath(import.meta.url)), '..')
    const posterTs = readFileSync(resolve(base, 'pages/poster/poster.ts'), 'utf8')
    expect(posterTs).toContain("from '../../utils/posterFontLoader'")
    expect(posterTs).toContain('ensurePosterFont(fontKey, text)')
    expect(posterTs).toContain('isPosterFontReady(fontKey, text)')
    const fontTs = readFileSync(resolve(base, 'utils/posterFont.ts'), 'utf8')
    expect(fontTs).toContain('if (custom) return custom')
    expect(fontTs).toContain("{ key: 'yahei', name: '雅黑' }")
    expect(fontTs).toContain("{ key: 'smiley', name: '得意黑' }")
    expect(fontTs).toContain("{ key: 'round', name: '圆体' }")
    expect(fontTs).toContain("{ key: 'mashan', name: '毛笔楷' }")
    expect(fontTs).toContain("{ key: 'zhimang', name: '行书' }")
    expect(fontTs).not.toContain('微软雅黑')
  })
})
