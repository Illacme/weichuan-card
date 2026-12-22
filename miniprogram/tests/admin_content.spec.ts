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
  adminUploadFile: vi.fn(async (_fp: string, _name?: string): Promise<any> => ({ code: 1 })),
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  hasAdminToken: mocks.hasAdminToken,
  adminUploadFile: mocks.adminUploadFile,
}))
vi.mock('../utils/adminEntry', () => ({ LOGIN_PAGE: '/pages/admin/login/login' }))
vi.mock('../utils/request', () => ({
  assetUrl: (s: string) => (!s || /^https?:\/\//i.test(s) ? s : 'https://api.test' + (s.charAt(0) === '/' ? '' : '/') + s),
}))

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
  mocks.adminUploadFile.mockReset()
  mocks.adminUploadFile.mockResolvedValue({ code: 0, data: { urls: ['/uploads/t/1/new.png'] } })
  wxStub.chooseMedia = vi.fn((o: any) => o.success({ tempFiles: [{ tempFilePath: '/tmp/picked.png' }] }))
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
    expect(wxml).toContain('bindtap="onMoreTap"')
    expect(wxml).toContain('bindtap="onEditorSave"')
    expect(wxml).toContain('bindtap="onEditorCancel"')
    expect(wxml).toContain('bindchange="onCategoryPick"')
    expect(wxml).toContain('还没有')
    // 「请到电脑后台」只允许出现在富文本只读提示里（案例、服务各一处），
    // 不能回到旧的整页甩锅文案；每处前面 200 字内必须能看到 ac-rich-note。
    const notes = wxml.match(/请到电脑后台/g) || []
    expect(notes.length).toBe((wxml.match(/ac-rich-note/g) || []).length)
    expect(notes.length).toBeGreaterThan(0)
    for (const m of wxml.matchAll(/请到电脑后台/g)) {
      expect(wxml.slice(Math.max(0, m.index - 200), m.index)).toContain('ac-rich-note')
    }
  })
})

describe('图片上传（分类/服务图标与案例封面图集）', () => {
  it('分类图标：选图上传后写入 editor.icon，移除后保存提交空串', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onEditTap({ currentTarget: { dataset: { kind: 'categories', id: 11 } } })
    p.onChooseIcon()
    await flush()
    expect(p.data.editor.icon).toBe('/uploads/t/1/new.png')

    await p.onEditorSave()
    let put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')[0]
    expect(put[2].icon).toBe('/uploads/t/1/new.png')

    p.onEditTap({ currentTarget: { dataset: { kind: 'categories', id: 11 } } })
    p.onRemoveIcon()
    await p.onEditorSave()
    put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')[1]
    expect(put[2].icon).toBe('')
  })

  it('案例封面与图集：选图追加、按下标移除，保存时整组回传', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onSectionChange({ currentTarget: { dataset: { section: 'projects' } } })
    p.onEditTap({ currentTarget: { dataset: { kind: 'projects', id: 21 } } })
    p.onChooseCover()
    await flush()
    expect(p.data.editor.cover).toBe('/uploads/t/1/new.png')
    p.onChooseAlbum()
    await flush()
    expect(p.data.editor.album).toEqual(['/uploads/t/1/a.png', '/uploads/t/1/new.png'])
    p.onRemoveAlbum({ currentTarget: { dataset: { idx: 0 } } })
    expect(p.data.editor.album).toEqual(['/uploads/t/1/new.png'])

    await p.onEditorSave()
    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')[0]
    expect(put[2].cover).toBe('/uploads/t/1/new.png')
    expect(put[2].album).toEqual(['/uploads/t/1/new.png'])
  })

  it('预览地址过 assetUrl 拼基址，存库仍用原始相对键', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onEditTap({ currentTarget: { dataset: { kind: 'categories', id: 11 } } })
    expect(p.data.iconPreview).toBe('https://api.test/uploads/t/1/cat.png')
    p.onChooseIcon()
    await flush()
    expect(p.data.editor.icon).toBe('/uploads/t/1/new.png')
    expect(p.data.iconPreview).toBe('https://api.test/uploads/t/1/new.png')
    await p.onEditorSave()
    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')[0]
    expect(put[2].icon).toBe('/uploads/t/1/new.png')
    expect(put[2].icon).not.toContain('https://api.test')
  })

  it('服务图标上传后随服务一起保存', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onSectionChange({ currentTarget: { dataset: { section: 'services' } } })
    p.onEditTap({ currentTarget: { dataset: { kind: 'services', id: 31 } } })
    p.onChooseIcon()
    await flush()
    await p.onEditorSave()
    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')[0]
    expect(put[2].icon).toBe('/uploads/t/1/new.png')
  })

  it('上传 401 跳登录页，不把失败地址写进编辑器', async () => {
    mocks.adminUploadFile.mockResolvedValue({ code: 401, msg: '登录失效' })
    const p = await load()
    p.onShow()
    await flush()
    p.onAddTap()
    p.onChooseIcon()
    await flush()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
    expect(p.data.editor.icon).toBe('')
  })
})

describe('上下移排序', () => {
  it('上移分类后按新顺序提交全部 sort 到 /sort，不接 signal', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onMoveTap({ currentTarget: { dataset: { kind: 'categories', id: 12, dir: -1 } } })
    await flush()
    const call = mocks.adminRequest.mock.calls.filter((c: any[]) => c[1] === '/api/admin/categories/sort')[0]
    expect(call[0]).toBe('PUT')
    expect(call[2]).toEqual([{ id: 12, sort: 1 }, { id: 11, sort: 2 }])
    expect(call[3]).toBeUndefined()
  })

  it('下移服务：只有一行时不发无意义排序请求', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onSectionChange({ currentTarget: { dataset: { section: 'services' } } })
    p.onMoveTap({ currentTarget: { dataset: { kind: 'services', id: 31, dir: 1 } } })
    await flush()
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[1] === '/api/admin/services/sort')).toBe(false)
  })

  it('越界移动不改顺序、不发请求', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onMoveTap({ currentTarget: { dataset: { kind: 'categories', id: 11, dir: -1 } } })
    await flush()
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[1].endsWith('/sort'))).toBe(false)
  })
})

describe('富文本只读保护', () => {
  const RICH = {
    id: 22, categoryId: 11, name: '富文本案例', summary: '', detail: '<p>交付</p><wx-video feed-id="feed_1"></wx-video>',
    cover: '', album: [], isHomeFeatured: false, enabled: true, sort: 2,
  }

  it('案例详情含 HTML/视频块时锁只读，保存原样回传，不被纯文本冲掉', async () => {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/projects') return { code: 0, data: [RICH] }
      if (m === 'GET' && path === '/api/admin/categories') return { code: 0, data: CATS }
      if (m === 'GET' && path === '/api/admin/services') return { code: 0, data: [] }
      return { code: 0 }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onSectionChange({ currentTarget: { dataset: { section: 'projects' } } })
    p.onEditTap({ currentTarget: { dataset: { kind: 'projects', id: 22 } } })
    expect(p.data.editor.richLocked).toBe(true)
    p.onEditorInput({ currentTarget: { dataset: { field: 'detail' } }, detail: { value: '手打的纯文本' } })
    await p.onEditorSave()
    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')[0]
    expect(put[2].detail).toBe(RICH.detail)
    expect(put[2].detail).not.toBe('手打的纯文本')
  })

  it('纯文本详情仍可编辑保存', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onSectionChange({ currentTarget: { dataset: { section: 'projects' } } })
    p.onEditTap({ currentTarget: { dataset: { kind: 'projects', id: 21 } } })
    expect(p.data.editor.richLocked).toBe(false)
    p.onEditorInput({ currentTarget: { dataset: { field: 'detail' } }, detail: { value: '新详情' } })
    await p.onEditorSave()
    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')[0]
    expect(put[2].detail).toBe('新详情')
  })

  it('服务说明是富文本时同样锁只读并原样回传', async () => {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/services') return {
        code: 0, data: [{ id: 32, title: '富文本服务', icon: '', content: '<p>含<br/>标签</p>', sort: 1 }],
      }
      return { code: 0, data: [] }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onSectionChange({ currentTarget: { dataset: { section: 'services' } } })
    p.onEditTap({ currentTarget: { dataset: { kind: 'services', id: 32 } } })
    expect(p.data.editor.richLocked).toBe(true)
    await p.onEditorSave()
    const put = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'PUT')[0]
    expect(put[2].content).toBe('<p>含<br/>标签</p>')
  })

  it('WXML：图片控件、排序按钮、富文本只读提示齐备，图片都挂 binderror', () => {
    const wxml = readFileSync(PAGE + '.wxml', 'utf-8')
    expect(wxml).toContain('bindtap="onChooseIcon"')
    expect(wxml).toContain('bindtap="onRemoveIcon"')
    expect(wxml).toContain('bindtap="onChooseCover"')
    expect(wxml).toContain('bindtap="onChooseAlbum"')
    expect(wxml).toContain('bindtap="onRemoveAlbum"')
    expect(wxml).toContain('bindtap="onMoveTap"')
    expect(wxml).toContain('richLocked')
    expect(wxml).toContain('电脑后台')
    const images = wxml.match(/<image\b[^>]*>/g) || []
    expect(images.length).toBeGreaterThanOrEqual(3)
    for (const tag of images) expect(tag, `预览图缺 binderror：${tag}`).toContain('binderror=')
  })
})

// 真机两张截图反馈：① 右侧竖排「↑↓编辑删除」把卡片撑高、操作层级平铺；
// ② 业务服务列表把富文本 HTML 源码原样摊开，十几行把按钮挤歪。
// 重设计原则：列表只做「识别 + 进入」，正文摘要化，高危删除收进二级动作，
// 高频新增常驻可达。
describe('内容管理移动端信息架构', () => {
  const LONG_RICH =
    '<p> &nbsp; &nbsp; 廊坊市朗汇机电设备有限公司与华升富士达电梯、迅达电梯、西子电梯合作多年</p>' +
    '<p style="text-align:center;"><img src="/uploads/t/101/2850677d84d3cc1d3d00b2629d8f2q3.jpg" style="width:265.19px;height:353.69px;"></p>'

  it('列表视图模型把富文本摘要化，绝不把裸 HTML 与图片地址带进卡片', async () => {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/services') {
        return { code: 0, data: [{ id: 33, title: '电梯销售', icon: '', content: LONG_RICH, sort: 1 }] }
      }
      return { code: 0, data: [] }
    })
    const p = await load()
    p.onShow()
    await flush()
    p.onSectionChange({ currentTarget: { dataset: { section: 'services' } } })
    expect(p.data.viewRows).toHaveLength(1)
    const row = p.data.viewRows[0]
    expect(row.richText).toBe(true)
    expect(row.previewText).toContain('廊坊市朗汇机电设备有限公司')
    expect(row.previewText).toContain('[图片]')
    expect(row.previewText).not.toContain('<p')
    expect(row.previewText).not.toContain('<img')
    expect(row.previewText).not.toContain('/uploads/')
    // 原始数据不被加工结果改写，编辑/保存仍拿到完整正文
    expect(p.data.services[0].content).toBe(LONG_RICH)
    expect(row.canUp).toBe(false)
    expect(row.canDown).toBe(false)
  })

  it('分类状态用序号与胶囊表达，锁定分类不给删除入口，首尾排序态随索引计算', async () => {
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.viewRows.map((r: any) => [r.orderNo, r.canUp, r.canDown])).toEqual([
      [1, false, true],
      [2, true, false],
    ])
    expect(p.data.viewRows[0].lockedDelete).toBe(true)
    expect(p.data.viewRows[0].badges).toContain('已锁定')
    expect(p.data.viewRows[1].lockedDelete).toBe(false)
  })

  it('案例摘要优先一句话简介，详情为富文本时降级为纯文本摘要并标注', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onSectionChange({ currentTarget: { dataset: { section: 'projects' } } })
    expect(p.data.viewRows[0].previewText).toBe('节拍 45s')
    expect(p.data.viewRows[0].badges).toContain('首页精选')
    expect(p.data.viewRows[0].richText).toBe(false)

    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/projects') {
        return { code: 0, data: [{ ...PROJECTS[0], summary: '', detail: LONG_RICH }] }
      }
      return { code: 0, data: [] }
    })
    p.onPullDownRefresh()
    await flush()
    expect(p.data.viewRows[0].richText).toBe(true)
    expect(p.data.viewRows[0].previewText).toContain('廊坊市朗汇机电设备有限公司')
    expect(p.data.viewRows[0].previewText).not.toContain('<img')
  })

  it('排序后 viewRows 顺序与首尾禁用态同步更新', async () => {
    const p = await load()
    p.onShow()
    await flush()
    p.onMoveTap({ currentTarget: { dataset: { kind: 'categories', id: 12, dir: -1 } } })
    await flush()
    expect(p.data.viewRows.map((r: any) => r.id)).toEqual([12, 11])
    expect(p.data.viewRows[0].canUp).toBe(false)
    expect(p.data.viewRows[0].canDown).toBe(true)
  })

  it('删除收进「更多」action sheet，选中后才走二次确认与 DELETE', async () => {
    const p = await load()
    p.onShow()
    await flush()
    wxStub.showActionSheet = vi.fn((o: any) => o.success({ tapIndex: 0 }))
    p.onMoreTap({ currentTarget: { dataset: { kind: 'categories', id: 12, name: '配件加工' } } })
    expect(wxStub.showActionSheet).toHaveBeenCalledWith(expect.objectContaining({ itemList: ['删除'] }))
    expect(wxStub.showModal).toHaveBeenCalledWith(expect.objectContaining({
      title: '删除业绩分类', content: expect.stringContaining('配件加工'),
    }))
    const del = mocks.adminRequest.mock.calls.filter((c: any[]) => c[0] === 'DELETE')[0]
    expect(del[1]).toBe('/api/admin/categories/12')
  })

  it('取消 action sheet 不弹删除确认、不发 DELETE', async () => {
    const p = await load()
    p.onShow()
    await flush()
    wxStub.showActionSheet = vi.fn()
    p.onMoreTap({ currentTarget: { dataset: { kind: 'categories', id: 12, name: '配件加工' } } })
    expect(wxStub.showModal).not.toHaveBeenCalled()
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[0] === 'DELETE')).toBe(false)
  })

  it('WXML 列表只用摘要与序号徽标，动作条分层、删除不直接平铺，新增按钮常驻可达', () => {
    const wxml = readFileSync(PAGE + '.wxml', 'utf-8')
    expect(wxml).toContain('wx:for="{{viewRows}}"')
    expect(wxml).toContain('{{item.previewText}}')
    expect(wxml).not.toContain('{{item.content}}')
    expect(wxml).not.toContain('{{item.detail}}')
    expect(wxml).toContain('ac-order')
    expect(wxml).not.toContain('排序 {{item.sort}}')
    expect(wxml).not.toContain('bindtap="onDeleteTap"')
    expect(wxml).toContain('bindtap="onMoreTap"')
    expect(wxml).toContain('ac-row-bar')
    expect(wxml).toContain('item.canUp')
    expect(wxml).toContain('item.canDown')
    expect(wxml).toContain('class="ac-fab"')
    const css = readFileSync(PAGE + '.wxss', 'utf-8')
    expect(css).toMatch(/\.ac-fab\s*\{[^}]*position:\s*fixed/)
  })
})

// 真机反馈：① 顺序调整除上移/下移外还应支持按住拖动；
// ② 进入编辑页后顶部页签仍可点，一点就退出编辑丢掉未保存内容；
// ③ 「上移下移编辑更多」按钮太高，文字在按钮里偏上。
describe('长按拖拽排序与编辑态隔离', () => {
  function dragEvent(clientY: number, idx = 0) {
    return { currentTarget: { dataset: { idx } }, touches: [{ clientY }] }
  }

  it('长按手柄激活拖拽态并给触觉反馈，单行列表不进入拖拽', async () => {
    const p = await load()
    p.onShow()
    await flush()
    wxStub.vibrateShort = vi.fn()
    p.onDragStart(dragEvent(100, 1))
    expect(p.data.dragActive).toBe(true)
    expect(p.data.dragId).toBe(12)
    expect(wxStub.vibrateShort).toHaveBeenCalled()

    p.onDragEnd()
    expect(p.data.dragActive).toBe(false)
    expect(p.data.dragId).toBe(0)

    p.onSectionChange({ currentTarget: { dataset: { section: 'services' } } })
    p.onDragStart(dragEvent(100, 0))
    expect(p.data.dragActive).toBe(false)
    expect(wxStub.vibrateShort).toHaveBeenCalledTimes(1)
  })

  it('拖动跨行实时重排 viewRows，序号与首尾禁用态同步，松手才提交全量 sort', async () => {
    const p = await load()
    p.onShow()
    await flush()
    mocks.adminRequest.mockClear()
    p.onDragStart(dragEvent(100, 1))
    // 默认行高 160px，向上拖 180px 跨过一行
    p.onDragMove(dragEvent(-80, 1))
    expect(p.data.viewRows.map((r: any) => r.id)).toEqual([12, 11])
    expect(p.data.viewRows[0].orderNo).toBe(1)
    expect(p.data.viewRows[0].canUp).toBe(false)
    expect(p.data.viewRows[0].canDown).toBe(true)
    expect(p.data.viewRows[0].dragging).toBe(true)
    expect(mocks.adminRequest).not.toHaveBeenCalled()

    p.onDragEnd()
    await flush()
    const call = mocks.adminRequest.mock.calls.filter((c: any[]) => c[1] === '/api/admin/categories/sort')[0]
    expect(call[0]).toBe('PUT')
    expect(call[2]).toEqual([{ id: 12, sort: 1 }, { id: 11, sort: 2 }])
    expect(call[3]).toBeUndefined()
    expect(p.data.dragActive).toBe(false)
  })

  it('按住后没换位就松手，不发无意义排序请求', async () => {
    const p = await load()
    p.onShow()
    await flush()
    mocks.adminRequest.mockClear()
    p.onDragStart(dragEvent(100, 0))
    p.onDragMove(dragEvent(120, 0))
    p.onDragEnd()
    await flush()
    expect(mocks.adminRequest.mock.calls.some((c: any[]) => c[1].endsWith('/sort'))).toBe(false)
  })

  it('拖拽排序失败回滚到拖拽前顺序并重新加载', async () => {
    const p = await load()
    p.onShow()
    await flush()
    mocks.adminRequest.mockClear()
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'PUT' && path === '/api/admin/categories/sort') return { code: 1, msg: '排序保存失败' }
      if (m === 'GET' && path === '/api/admin/categories') return { code: 0, data: CATS }
      return { code: 0, data: [] }
    })
    p.onDragStart(dragEvent(100, 1))
    p.onDragMove(dragEvent(-80, 1))
    p.onDragEnd()
    await flush()
    expect(p.data.viewRows.map((r: any) => r.id)).toEqual([11, 12])
    expect(wxStub.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '排序保存失败' }))
  })

  it('拖拽排序 401 跳登录页', async () => {
    const p = await load()
    p.onShow()
    await flush()
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'PUT' && path === '/api/admin/categories/sort') return { code: 401, msg: '登录失效' }
      if (m === 'GET' && path === '/api/admin/categories') return { code: 0, data: CATS }
      return { code: 0, data: [] }
    })
    p.onDragStart(dragEvent(100, 1))
    p.onDragMove(dragEvent(-80, 1))
    p.onDragEnd()
    await flush()
    expect(wxStub.redirectTo).toHaveBeenCalledWith({ url: '/pages/admin/login/login' })
  })

  it('编辑态隐藏顶部页签，取消编辑后页签恢复；动作按钮垂直居中且高度收紧', () => {
    const wxml = readFileSync(PAGE + '.wxml', 'utf-8')
    const css = readFileSync(PAGE + '.wxss', 'utf-8')
    expect(wxml).toContain('class="ac-tabs" wx:if="{{!editor}}"')
    expect(wxml).toContain('bindlongpress="onDragStart"')
    expect(wxml).toContain('catchtouchmove="onDragMove"')
    expect(wxml).toContain('bindtouchend="onDragEnd"')
    expect(wxml).toContain('bindtouchcancel="onDragEnd"')
    expect(wxml).toContain('按住')
    expect(css).toMatch(/\.ac-bar-btn\s*\{[^}]*display:\s*inline-flex/)
    expect(css).toMatch(/\.ac-bar-btn\s*\{[^}]*align-items:\s*center/)
    expect(css).toMatch(/\.ac-bar-btn\s*\{[^}]*justify-content:\s*center/)
    const btn = css.match(/\.ac-bar-btn\s*\{([^}]*)\}/)
    expect(btn).toBeTruthy()
    const height = btn![1].match(/(?:min-)?height:\s*(\d+)rpx/)
    expect(height).toBeTruthy()
    expect(Number(height![1])).toBeLessThanOrEqual(52)
    // 不再用 padding 撑高按钮导致文字偏上
    expect(btn![1]).not.toMatch(/padding:\s*\d+rpx\s+\d+rpx/)
  })
})

// 真机体验建议：列表页带主图缩略图，识别速度明显快于纯文字。
// 三类主图字段不同（案例 cover / 分类与服务 icon），统一走左文右图，
// 有图才显示，缩略图失败回退原图、原图再失败才隐藏，不留白块。
describe('内容列表主图缩略图', () => {
  it('三类内容按字段取主图：案例封面优先、缺封面回退图集首图，分类/服务取图标', async () => {
    const p = await load()
    p.onShow()
    await flush()
    expect(p.data.viewRows.map((r: any) => r.thumb)).toEqual([
      'https://api.test/uploads/t/1/cat_thumb.png',
      '',
    ])
    expect(p.data.viewRows[0].thumbFull).toBe('https://api.test/uploads/t/1/cat.png')

    p.onSectionChange({ currentTarget: { dataset: { section: 'projects' } } })
    expect(p.data.viewRows[0].thumb).toBe('https://api.test/uploads/t/1/cover_thumb.png')
    expect(p.data.viewRows[0].thumbFull).toBe('https://api.test/uploads/t/1/cover.png')

    p.onSectionChange({ currentTarget: { dataset: { section: 'services' } } })
    expect(p.data.viewRows[0].thumb).toBe('https://api.test/uploads/t/1/svc_thumb.png')

    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/projects') {
        return { code: 0, data: [{ ...PROJECTS[0], cover: '', album: ['/uploads/t/1/a.png'] }] }
      }
      return { code: 0, data: [] }
    })
    p.onPullDownRefresh()
    await flush()
    p.onSectionChange({ currentTarget: { dataset: { section: 'projects' } } })
    expect(p.data.viewRows[0].thumb).toBe('https://api.test/uploads/t/1/a_thumb.png')
    expect(p.data.viewRows[0].thumbFull).toBe('https://api.test/uploads/t/1/a.png')
  })

  it('缩略图加载失败先回退原图，原图也失败才记入 thumbFail 隐藏', async () => {
    const p = await load()
    p.onShow()
    await flush()
    const e = (src: string, full: string, thumb: string) => ({
      currentTarget: { dataset: { fail: 'thumbFail', idx: 0, src, full, thumb } },
    })
    p.onListThumbError(e(
      'https://api.test/uploads/t/1/cat_thumb.png',
      'https://api.test/uploads/t/1/cat.png',
      'https://api.test/uploads/t/1/cat_thumb.png',
    ))
    expect(p.data.viewRows[0].thumb).toBe('https://api.test/uploads/t/1/cat.png')
    expect(p.data.thumbFail).toEqual([])

    p.onListThumbError(e(
      'https://api.test/uploads/t/1/cat.png',
      'https://api.test/uploads/t/1/cat.png',
      'https://api.test/uploads/t/1/cat_thumb.png',
    ))
    expect(p.data.thumbFail).toEqual(['https://api.test/uploads/t/1/cat.png'])
  })

  it('WXML 左文右图且带兜底，CSS 有缩略图尺寸，不把裸字段摊到列表', () => {
    const wxml = readFileSync(PAGE + '.wxml', 'utf-8')
    const css = readFileSync(PAGE + '.wxss', 'utf-8')
    expect(wxml).toContain('ac-row-body')
    expect(wxml).toContain('ac-row-thumb')
    expect(wxml).toContain('item.thumb')
    expect(wxml).toContain('thumbFail[index]')
    expect(wxml).toContain('binderror="onListThumbError"')
    expect(wxml).toContain('data-fail="thumbFail"')
    const tags = wxml.match(/<image\b[^>]*>/g) || []
    const thumbTag = tags.filter((t) => t.includes('onListThumbError'))[0]
    expect(thumbTag).toContain('data-src=')
    expect(thumbTag).toContain('mode="aspectFill"')
    expect(css).toMatch(/\.ac-row-main\s*\{[^}]*display:\s*flex/)
    expect(css).toMatch(/\.ac-row-thumb\s*\{[^}]*width:\s*\d+rpx/)
  })
})

// 真机反馈：① 页签与新增按钮叫「项目案例」，与 PC 后台统一；
// ② 拖拽手柄应和上移/下移放一起，去掉「上移/下移」文字，三个图标成套呈现；
// ③ 业绩分类名称下方留白偏大，把锁定/停用状态挪到下方一行占位。
describe('文案统一、排序图标组与分类状态行', () => {
  it('页签、新增按钮、编辑器标题与空态统一为「项目案例」', () => {
    const wxml = readFileSync(PAGE + '.wxml', 'utf-8')
    expect(wxml).toContain('>项目案例</view>')
    expect(wxml).toContain('新增项目案例')
    expect(wxml).toContain("'项目案例' : '业务服务'")
    expect(wxml).not.toContain("'案例' : '业务服务'")
  })

  it('排序三图标同处一组：拖拽手柄 + 上移 + 下移，去掉上下移文字', () => {
    const wxml = readFileSync(PAGE + '.wxml', 'utf-8')
    const css = readFileSync(PAGE + '.wxss', 'utf-8')
    const sort = wxml.match(/<view class="ac-bar-sort">([\s\S]*?)<\/view>\s*<view class="ac-bar-ops">/)
    expect(sort).toBeTruthy()
    const group = sort![1]
    expect(group).toContain('bindlongpress="onDragStart"')
    expect(group).toContain('catchtouchmove="onDragMove"')
    expect(group).toContain('data-dir="-1"')
    expect(group).toContain('data-dir="1"')
    expect(group.match(/bindtap="onMoveTap"/g) || []).toHaveLength(2)
    expect(group).not.toContain('上移')
    expect(group).not.toContain('下移')
    expect(group).toContain('ac-bar-sep')
    // 手柄已从标题行移入动作条排序组
    const hd = wxml.match(/<view class="ac-row-hd">([\s\S]*?)<\/view>\s*<view class="ac-row-meta"/)
    expect(hd).toBeTruthy()
    expect(hd![1]).not.toContain('onDragStart')
    expect(css).toMatch(/\.ac-bar-sep\s*\{[^}]*width:\s*1rpx/)
  })

  it('业绩分类徽标移到名称下方独立状态行，空状态补「显示中」占位', () => {
    const wxml = readFileSync(PAGE + '.wxml', 'utf-8')
    const css = readFileSync(PAGE + '.wxss', 'utf-8')
    expect(wxml).toContain('class="ac-row-meta" wx:if="{{section === \'categories\'}}"')
    expect(wxml).toContain('显示中')
    expect(wxml).toContain('ac-badge-lock')
    // 标题行的徽标仅服务案例与服务，不再挤占分类名
    const hd = wxml.match(/<view class="ac-row-hd">([\s\S]*?)<\/view>\s*<view class="ac-row-meta"/)
    expect(hd).toBeTruthy()
    expect(hd![1]).toContain("wx:if=\"{{section !== 'categories'}}\"")
    expect(css).toMatch(/\.ac-row-meta\s*\{[^}]*margin-top:/)
  })
})

// 真机反馈：内容列表较长时上滑后够不到页签，页签栏改为悬浮导航常驻顶部。
// 用 fixed 而非 sticky：默认导航栏下定位稳定，不依赖各端 sticky 兼容；
// 配套等高占位块避免首屏内容被遮，编辑态两者一并隐藏。
describe('页签悬浮导航', () => {
  it('页签栏与占位块都在编辑态隐藏，页签胶囊独立成组', () => {
    const wxml = readFileSync(PAGE + '.wxml', 'utf-8')
    expect(wxml).toContain('<view class="ac-tabs" wx:if="{{!editor}}">')
    expect(wxml).toContain('<view class="ac-tabs-inner">')
    expect(wxml).toContain('<view class="ac-tabs-holder" wx:if="{{!editor}}"></view>')
    const tabs = wxml.match(/<view class="ac-tabs" wx:if="\{\{!editor\}\}">([\s\S]*?)<\/view>\s*<view class="ac-tabs-holder"/)
    expect(tabs).toBeTruthy()
    for (const s of ['categories', 'projects', 'services']) {
      expect(tabs![1]).toContain(`data-section="${s}"`)
    }
    expect(wxml.indexOf('class="ac-tabs"')).toBeLessThan(wxml.indexOf('class="ac-tabs-holder"'))
  })

  it('页签栏固定顶部且层级高于列表与悬浮新增按钮，占位块有确定高度', () => {
    const css = readFileSync(PAGE + '.wxss', 'utf-8')
    const tabs = css.match(/\.ac-tabs\s*\{([^}]*)\}/)
    expect(tabs).toBeTruthy()
    expect(tabs![1]).toMatch(/position:\s*fixed/)
    expect(tabs![1]).toMatch(/top:\s*0/)
    const z = tabs![1].match(/z-index:\s*(\d+)/)
    expect(z).toBeTruthy()
    const fab = css.match(/\.ac-fab\s*\{[^}]*z-index:\s*(\d+)/)
    expect(fab).toBeTruthy()
    expect(Number(z![1])).toBeGreaterThan(Number(fab![1]))
    expect(css).toMatch(/\.ac-tabs-holder\s*\{[^}]*height:\s*\d+rpx/)
  })
})

// 真机截图反馈：外层整条浅灰长方形背景没有意义，选中圆角胶囊加玻璃态半透明更轻盈高级。
describe('悬浮页签玻璃态', () => {
  it('去掉外层实心长条背景，悬浮栏与选中胶囊均为半透明毛玻璃', () => {
    const css = readFileSync(PAGE + '.wxss', 'utf-8')
    const inner = css.match(/\.ac-tabs-inner\s*\{([^}]*)\}/)
    expect(inner).toBeTruthy()
    expect(inner![1]).not.toMatch(/background:\s*#/)
    expect(inner![1]).not.toContain('e9edf3')

    const tabs = css.match(/\.ac-tabs\s*\{([^}]*)\}/)
    expect(tabs).toBeTruthy()
    expect(tabs![1]).toMatch(/background:\s*rgba\(/)
    expect(tabs![1]).toContain('backdrop-filter')

    const on = css.match(/\.ac-tab\.on\s*\{([^}]*)\}/)
    expect(on).toBeTruthy()
    expect(on![1]).toMatch(/background:\s*rgba\(255,\s*255,\s*255,\s*0\./)
    expect(on![1]).toContain('backdrop-filter')
    expect(on![1]).toMatch(/border:\s*1rpx\s*solid\s*rgba\(/)
  })
})

// 真机反馈：拖动图标用 ⋮⋮ 字符 + 负字距渲染异常，手机字体下容易糊成单列三点；
// 改用 CSS 绘制 2×3 六点把手，跨端一致；同时把兜底行高校到贴近真机卡片高度，
// 避免拖了很远才换位。
describe('拖拽六点把手与跟手行高', () => {
  it('WXML 手柄由 6 个圆点绘制，不依赖 ⋮⋮ 字形，提示文案也不依赖该字符', () => {
    const wxml = readFileSync(PAGE + '.wxml', 'utf-8')
    const handle = wxml.match(/bindtouchcancel="onDragEnd">([\s\S]*?)<\/view>\s*<view class="ac-bar-sep"/)
    expect(handle).toBeTruthy()
    expect((handle![1].match(/class="ac-drag-dot"/g) || [])).toHaveLength(6)
    expect(handle![1]).not.toContain('⋮')
    expect(wxml).not.toContain('⋮⋮')
    expect(wxml).toContain('按住左侧把手拖动')
  })

  it('CSS 六点把手排成 2×3 圆点，激活时随主色高亮；兜底行高贴合真机卡片', () => {
    const css = readFileSync(PAGE + '.wxss', 'utf-8')
    const handle = css.match(/\.ac-drag-handle\s*\{([^}]*)\}/)
    expect(handle).toBeTruthy()
    expect(handle![1]).toMatch(/flex-wrap:\s*wrap/)
    expect(handle![1]).not.toContain('letter-spacing')
    expect(css).toMatch(/\.ac-drag-dot\s*\{[^}]*border-radius:\s*50%/)
    expect(css).toMatch(/\.ac-drag-handle\.dragging \.ac-drag-dot\s*\{[^}]*var\(--wc-primary\)/)
    const ts = readFileSync(PAGE + '.ts', 'utf-8')
    const h = ts.match(/DEFAULT_ROW_HEIGHT\s*=\s*(\d+)/)
    expect(h).toBeTruthy()
    expect(Number(h![1])).toBeGreaterThanOrEqual(80)
    expect(Number(h![1])).toBeLessThanOrEqual(120)
  })
})
