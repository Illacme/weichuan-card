// 小程序管理员「名片内容」自助维护守门（2026-12-22 用户选定首版「第一层 + LOGO」）。
//
// 第一层=业绩分类 / 案例 / 服务的增删改，纯文本。后端 /api/admin/{categories,projects,services}
// 早已挂 admin JWT 与 targetCompanyID 租户隔离，端上只补管理员身份入口与交互。
//
// 守门盯三类会让客户数据出事的分支：
//   ① 编辑时把后端全字段覆盖的隐藏字段（icon / isLocked / cover / album / isHomeFeatured）清空；
//   ② 删除没有二次确认、或写操作误接 latestGuard 的 signal；
//   ③ 401 不跳登录页，管理员以为「保存没生效」反复重试。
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
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  hasAdminToken: mocks.hasAdminToken,
}))
vi.mock('../utils/adminEntry', () => ({ LOGIN_PAGE: '/pages/admin/login/login' }))

const HERE = dirname(fileURLToPath(import.meta.url))
const PAGE = resolve(HERE, '../pages/admin/content/content')
let wxStub: any

const CATS = [
  { id: 11, name: '自动化产线', icon: '/uploads/t/1/cat.png', sort: 1, isLocked: true, enabled: true },
  { id: 12, name: '配件加工', icon: '', sort: 2, isLocked: false, enabled: true },
]
const PROJECTS = [
  {
    id: 21, categoryId: 11, name: '汽车焊装线', summary: '节拍 45s', detail: '整线交付',
    cover: '/uploads/t/1/cover.png', album: ['/uploads/t/1/a.png'], isHomeFeatured: true, enabled: true, sort: 1,
  },
]
const SERVICES = [
  { id: 31, title: '非标设计', icon: '/uploads/t/1/svc.png', content: '按图定制', sort: 1 },
]

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  wxStub = installWx().wx
  installApp({ myStaffId: 0 })
  wxStub.showModal = vi.fn((o: any) => o && o.success && o.success({ confirm: true }))
  mocks.adminRequest.mockReset()
  mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
    if (m === 'GET' && path === '/api/admin/categories') return { code: 0, data: CATS }
    if (m === 'GET' && path === '/api/admin/projects') return { code: 0, data: PROJECTS }
    if (m === 'GET' && path === '/api/admin/services') return { code: 0, data: SERVICES }
    return { code: 0, data: [] }
  })
  mocks.hasAdminToken.mockReset()
  mocks.hasAdminToken.mockReturnValue(true)
})

async function load() {
  await import('../pages/admin/content/content')
  return makeInstance(capturedPage())
}

describe('名片内容：三份列表与身份', () => {
  it('未登录当帧跳登录页，零请求', async () => {
    mocks.hasAdminToken.mockReturnValue(false)
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.ready).toBe(false)
    expect(mocks.adminRequest).not.toHaveBeenCalled()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })

  it('一次拉齐分类/案例/服务，并给案例补上分类名映射', async () => {
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.categories).toEqual(CATS)
    expect(p.data.projects).toEqual(PROJECTS)
    expect(p.data.services).toEqual(SERVICES)
    expect(p.data.categoryNames['11']).toBe('自动化产线')
    for (const sig of mocks.adminRequest.mock.calls) {
      expect(sig[3]).toEqual(expect.objectContaining({ aborted: expect.any(Boolean) }))
    }
  })

  it('GET 401 跳登录页，不把空列表渲染成「还没有内容」', async () => {
    mocks.adminRequest.mockResolvedValue({ code: 401, msg: '登录失效' })
    const p = await load()
    p.onShow()
    await flush()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })

  it('三个页签互斥呈现：切页签关闭编辑器且不发请求', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onAddTap()
    expect(p.data.editor).toBeTruthy()
    mocks.adminRequest.mockClear()
    p.onSectionChange({ currentTarget: { dataset: { section: 'services' } } })
    expect(p.data.section).toBe('services')
    expect(p.data.editor).toBeNull()
    expect(mocks.adminRequest).not.toHaveBeenCalled()
  })
})

describe('业绩分类 CRUD', () => {
  it('新增分类：POST 携带 name/sort/enabled，留空名称只提示不发请求', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onAddTap()
    await p.onEditorSave()
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '分类名称不能为空' }))
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[0] === 'POST')).toBe(false)

    p.onEditorInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '新分类' } })
    p.onEditorInput({ currentTarget: { dataset: { field: 'sort' } }, detail: { value: '9' } })
    await p.onEditorSave()

    const post = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'POST')[0]
    expect(post[1]).toBe('/api/admin/categories')
    expect(post[2]).toEqual({
      name: '新分类', sort: 9, icon: '', isLocked: false, enabled: true,
    })
    expect(post[3]).toBeUndefined()
  })

  it('编辑分类：icon / isLocked 原样回传，enabled 开关能真正停用', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onEditTap({ currentTarget: { dataset: { kind: 'categories', id: 11 } } })
    expect(p.data.editor.name).toBe('自动化产线')
    p.onEditorToggle({ currentTarget: { dataset: { field: 'enabled' } }, detail: { value: false } })
    await p.onEditorSave()

    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')[0]
    expect(put[1]).toBe('/api/admin/categories/11')
    expect(put[2]).toEqual({
      name: '自动化产线', sort: 1, icon: CATS[0].icon, isLocked: true, enabled: false,
    })
    expect(put[3]).toBeUndefined()
  })

  it('删除分类要二次确认，确认后 DELETE 且不接 signal', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onDeleteTap({ currentTarget: { dataset: { kind: 'categories', id: 12, name: '配件加工' } } })
    expect(wxStub.showModal).toHaveBeenCalledWith(expect.objectContaining({
      title: '删除业绩分类',
      content: expect.stringContaining('配件加工'),
    }))
    const del = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'DELETE')[0]
    expect(del[1]).toBe('/api/admin/categories/12')
    expect(del[3]).toBeUndefined()
  })
})

describe('案例与服务 CRUD', () => {
  it('新增案例带 categoryId 与默认值，名称为空不提交', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onSectionChange({ currentTarget: { dataset: { section: 'projects' } } })
    p.onAddTap()
    await p.onEditorSave()
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '案例名称不能为空' }))
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[0] === 'POST')).toBe(false)

    p.onEditorInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '新产线' } })
    p.onCategoryPick({ currentTarget: { dataset: { value: 12 } } })
    p.onEditorInput({ currentTarget: { dataset: { field: 'summary' } }, detail: { value: '简介' } })
    p.onEditorInput({ currentTarget: { dataset: { field: 'detail' } }, detail: { value: '详情' } })
    await p.onEditorSave()

    const post = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'POST')[0]
    expect(post[1]).toBe('/api/admin/projects')
    expect(post[2]).toEqual({
      categoryId: 12, name: '新产线', summary: '简介', detail: '详情',
      cover: '', album: [], isHomeFeatured: false, enabled: true, sort: 0,
    })
  })

  it('编辑案例：cover / album / isHomeFeatured 原样回传，不被纯文本表单清空', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onSectionChange({ currentTarget: { dataset: { section: 'projects' } } })
    p.onEditTap({ currentTarget: { dataset: { kind: 'projects', id: 21 } } })
    p.onEditorInput({ currentTarget: { dataset: { field: 'summary' } }, detail: { value: '节拍 40s' } })
    await p.onEditorSave()

    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')[0]
    expect(put[1]).toBe('/api/admin/projects/21')
    expect(put[2]).toEqual({
      categoryId: 11, name: '汽车焊装线', summary: '节拍 40s', detail: '整线交付',
      cover: PROJECTS[0].cover, album: PROJECTS[0].album,
      isHomeFeatured: true, enabled: true, sort: 1,
    })
  })

  it('服务新增/编辑/删除都走对应接口，编辑时 icon 原样回传', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onSectionChange({ currentTarget: { dataset: { section: 'services' } } })
    p.onAddTap()
    p.onEditorInput({ currentTarget: { dataset: { field: 'title' } }, detail: { value: '安装调试' } })
    p.onEditorInput({ currentTarget: { dataset: { field: 'content' } }, detail: { value: '现场服务' } })
    await p.onEditorSave()
    const post = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'POST')[0]
    expect(post[1]).toBe('/api/admin/services')
    expect(post[2]).toEqual({ title: '安装调试', icon: '', content: '现场服务', sort: 0 })

    p.onEditTap({ currentTarget: { dataset: { kind: 'services', id: 31 } } })
    await p.onEditorSave()
    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')[0]
    expect(put[1]).toBe('/api/admin/services/31')
    expect(put[2]).toEqual({ title: '非标设计', icon: SERVICES[0].icon, content: '按图定制', sort: 1 })

    p.onDeleteTap({ currentTarget: { dataset: { kind: 'services', id: 31, name: '非标设计' } } })
    const del = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'DELETE')[0]
    expect(del[1]).toBe('/api/admin/services/31')
  })

  it('写操作返回 401 跳登录页', async () => {
    const p = await load()
    p.onShow()
    await flush()
    mocks.adminRequest.mockImplementation(async () => ({ code: 401, msg: '登录失效' }))
    p.onAddTap()
    p.onEditorInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: 'X' } })
    await p.onEditorSave()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })
})

describe('名片内容页面接线与视觉结构', () => {
  it('app.json 已注册页面且四件套齐全，管理员首页有明确入口', () => {
    const app = JSON.parse(readFileSync(resolve(HERE, '../app.json'), 'utf-8'))
    expect(app.pages).toContain('pages/admin/content/content')
    for (const ext of ['ts', 'wxml', 'wxss', 'json']) {
      expect(readFileSync(PAGE + '.' + ext, 'utf-8').length).toBeGreaterThan(20)
    }
    const home = readFileSync(resolve(HERE, '../pages/admin/home/home.wxml'), 'utf-8')
    expect(home).toContain('/pages/admin/content/content')
    expect(home).toContain('业绩分类 · 案例 · 服务')
  })

  it('WXML 三个页签、三类列表、空态与编辑/删除入口齐备', () => {
    const wxml = readFileSync(PAGE + '.wxml', 'utf-8')
    for (const s of ['categories', 'projects', 'services']) {
      expect(wxml).toContain(`data-section="${s}"`)
    }
    expect(wxml).toContain('bindtap="onAddTap"')
    expect(wxml).toContain('bindtap="onEditTap"')
    expect(wxml).toContain('bindtap="onDeleteTap"')
    expect(wxml).toContain('bindtap="onEditorSave"')
    expect(wxml).toContain('bindtap="onEditorCancel"')
    expect(wxml).toContain('bindchange="onCategoryPick"')
    expect(wxml).toContain('还没有')
    expect(wxml).not.toContain('请到电脑后台')
  })
})
