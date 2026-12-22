// 小程序端「企业管理 → 页面样式」高级设置守门（2026-12-22 用户反馈）。
//
// 用户明确指出：「首页背景图」不应混在「企业信息」里，要在管理员菜单中单开
// 「页面样式」承载这类高级展示项。本页是后续高级样式的扩展位，首版只放
// 「首页背景图 + 背景压暗」。
//
// 关键契约：PUT /api/admin/home-layout 是全字段指针覆盖，端上只改背景时
// 必须只提交 {bgImage, bgMask}，绝不能顺手带出 order / styleId /
// companyNameScale / introFontScale 等 PC 样式设置，否则手机改个背景就把
// 客户电脑端配好的整套风格冲掉。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  installPageCapture,
  capturedPage,
  makeInstance,
  installWx,
  installApp,
  flush,
} from './helpers/harness'

const mocks = vi.hoisted(() => ({
  adminRequest: vi.fn(async (_m: string, _p: string, _d?: any, _s?: any): Promise<any> => ({})),
  hasAdminToken: vi.fn(() => true),
  pickAdminImages: vi.fn(async (): Promise<any> => ({ ok: false, canceled: true, urls: [] })),
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  hasAdminToken: mocks.hasAdminToken,
}))
vi.mock('../utils/adminImage', () => ({ pickAdminImages: mocks.pickAdminImages }))
vi.mock('../utils/adminEntry', () => ({ LOGIN_PAGE: '/pages/admin/login/login' }))
vi.mock('../utils/request', () => ({
  assetUrl: (s: string) =>
    !s || /^https?:\/\//i.test(s)
      ? s
      : 'https://api.test' + (s.charAt(0) === '/' ? '' : '/') + s,
}))

const HERE = dirname(fileURLToPath(import.meta.url))
let wxStub: any

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  wxStub = installWx().wx
  installApp({ myStaffId: 0 })
  mocks.adminRequest.mockReset()
  mocks.adminRequest.mockResolvedValue({ code: 0 })
  mocks.hasAdminToken.mockReset()
  mocks.hasAdminToken.mockReturnValue(true)
  mocks.pickAdminImages.mockReset()
  mocks.pickAdminImages.mockResolvedValue({ ok: false, canceled: true, urls: [] })
})

async function load() {
  await import('../pages/admin/style/style')
  return makeInstance(capturedPage())
}

const FULL_LAYOUT = {
  bgImage: '/uploads/t/1/bg.jpg',
  bgMask: 20,
  order: ['intro', 'cases'],
  styleId: 'ocean',
  companyNameScale: 'small',
  introFontScale: 'large',
}

describe('页面样式：首页背景图与压暗', () => {
  it('加载 home-layout 把背景图过 assetUrl 预览，并回显压暗浓度', async () => {
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: FULL_LAYOUT })
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.bgImage).toBe(FULL_LAYOUT.bgImage)
    expect(p.data.bgUrl).toBe('https://api.test/uploads/t/1/bg.jpg')
    expect(p.data.bgMask).toBe(20)
    expect(p.data.bgInitial).toEqual({ image: FULL_LAYOUT.bgImage, mask: 20 })
  })

  it('换背景图 + 改遮罩后保存，只提交 bgImage/bgMask，不冲掉 PC 样式', async () => {
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: FULL_LAYOUT })
    mocks.adminRequest.mockResolvedValueOnce({ code: 0 })
    mocks.pickAdminImages.mockResolvedValue({
      ok: true, canceled: false, loginExpired: false,
      urls: ['/uploads/t/1/newbg.png'], msg: '',
    })
    const p = await load()
    p.onShow()
    await flush()

    p.onChooseBg()
    await flush()
    expect(p.data.bgImage).toBe('/uploads/t/1/newbg.png')
    expect(p.data.bgUrl).toBe('https://api.test/uploads/t/1/newbg.png')
    p.onBgMaskChange({ detail: { value: 45 } })
    await p.onSave()

    const put = mocks.adminRequest.mock.calls.filter(
      (c: any[]) => c[0] === 'PUT' && c[1] === '/api/admin/home-layout'
    )[0]
    expect(put, '没有提交 home-layout').toBeTruthy()
    expect(put[2]).toEqual({ bgImage: '/uploads/t/1/newbg.png', bgMask: 45 })
    expect(put[2]).not.toHaveProperty('order')
    expect(put[2]).not.toHaveProperty('styleId')
    expect(put[2]).not.toHaveProperty('companyNameScale')
    expect(put[2]).not.toHaveProperty('introFontScale')
  })

  it('没有任何改动时不发 PUT，避免多余写入', async () => {
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: FULL_LAYOUT })
    const p = await load()
    p.onShow()
    await flush()
    await p.onSave()
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[1] === '/api/admin/home-layout')).toBe(true) // GET
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[0] === 'PUT' && c[1] === '/api/admin/home-layout')).toBe(false)
  })

  it('移除背景图后保存提交空 bgImage，不保留旧值', async () => {
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: FULL_LAYOUT })
    mocks.adminRequest.mockResolvedValueOnce({ code: 0 })
    const p = await load()
    p.onShow()
    await flush()
    p.onClearBg()
    expect(p.data.bgImage).toBe('')
    expect(p.data.bgUrl).toBe('')
    await p.onSave()
    const put = mocks.adminRequest.mock.calls.filter(
      (c: any[]) => c[0] === 'PUT' && c[1] === '/api/admin/home-layout'
    )[0]
    expect(put[2]).toEqual({ bgImage: '', bgMask: 20 })
  })

  it('上传失败时不改 bgImage，避免旧背景被静默清空', async () => {
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: FULL_LAYOUT })
    mocks.pickAdminImages.mockResolvedValue({
      ok: false, canceled: false, loginExpired: false, urls: [], msg: '上传失败',
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onChooseBg()
    await flush()
    expect(p.data.bgImage).toBe(FULL_LAYOUT.bgImage)
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '上传失败' }))
  })

  it('管理员身份过期时跳登录页', async () => {
    mocks.adminRequest.mockResolvedValueOnce({ code: 401, msg: '登录已过期' })
    const p = await load()
    p.onShow()
    await flush()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })

  it('WXML 露出背景图预览/选图/移除与压暗滑杆，预览图挂 binderror', () => {
    const wxml = readFileSync(resolve(HERE, '../pages/admin/style/style.wxml'), 'utf-8')
    expect(wxml).toContain('bindtap="onChooseBg"')
    expect(wxml).toContain('bindtap="onClearBg"')
    expect(wxml).toContain('bindchange="onBgMaskChange"')
    expect(wxml).toContain('bindtap="onSave"')
    expect(wxml).toContain('首页背景图')
    expect(wxml).toContain('背景压暗')
    const images = wxml.match(/<image\b[^>]*>/g) || []
    expect(images.length).toBeGreaterThanOrEqual(1)
    for (const tag of images) {
      expect(tag, `预览图缺 binderror：${tag}`).toContain('binderror=')
      expect(tag, `预览图缺 data-fail：${tag}`).toContain('data-fail=')
    }
  })

  it('页面已注册且四件套齐全，标题为「页面样式」，管理员首页有入口', () => {
    const app = JSON.parse(readFileSync(resolve(HERE, '../app.json'), 'utf-8'))
    expect(app.pages).toContain('pages/admin/style/style')
    for (const ext of ['ts', 'wxml', 'wxss', 'json']) {
      expect(readFileSync(resolve(HERE, '../pages/admin/style/style.' + ext), 'utf8').length).toBeGreaterThan(20)
    }
    const json = JSON.parse(readFileSync(resolve(HERE, '../pages/admin/style/style.json'), 'utf-8'))
    expect(json.navigationBarTitleText).toBe('页面样式')
    expect(json.enablePullDownRefresh).toBe(true)
    const home = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    expect(home).toContain('/pages/admin/style/style')
    expect(home).toContain('页面样式')
  })
})
