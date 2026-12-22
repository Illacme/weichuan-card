// 编辑页未保存离开确认（P0）：编辑态改了字段后按返回胶囊 / 物理返回 / 侧滑，
// 微信原生弹窗拦一下，避免辛苦填的内容直接丢失；保存、取消、无改动时绝不误拦。
//
// 三个管理员编辑页都要接入：名片内容、企业信息、页面样式；线索跟进弹层也复用同一开关。
import { describe, it, expect, beforeEach, vi } from 'vitest'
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
  adminUploadFile: vi.fn(async (_fp: string, _name?: string): Promise<any> => ({ code: 1 })),
}))

vi.mock('../utils/adminRequest', () => ({
  adminRequest: mocks.adminRequest,
  hasAdminToken: mocks.hasAdminToken,
  adminUploadFile: mocks.adminUploadFile,
}))
vi.mock('../utils/adminImage', () => ({ pickAdminImages: mocks.pickAdminImages }))
vi.mock('../utils/adminEntry', () => ({ LOGIN_PAGE: '/pages/admin/login/login' }))
vi.mock('../utils/request', () => ({
  assetUrl: (s: string) =>
    !s || /^https?:\/\//i.test(s)
      ? s
      : 'https://api.test' + (s.charAt(0) === '/' ? '' : '/') + s,
}))

let wxStub: any

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  wxStub = installWx().wx
  wxStub.enableAlertBeforeUnload = vi.fn()
  wxStub.disableAlertBeforeUnload = vi.fn()
  installApp({ myStaffId: 0 })
  mocks.adminRequest.mockReset()
  mocks.adminRequest.mockResolvedValue({ code: 0 })
  mocks.hasAdminToken.mockReset()
  mocks.hasAdminToken.mockReturnValue(true)
  mocks.pickAdminImages.mockReset()
  mocks.pickAdminImages.mockResolvedValue({ ok: false, canceled: true, urls: [] })
  mocks.adminUploadFile.mockReset()
  mocks.adminUploadFile.mockResolvedValue({ code: 1, msg: '未选择文件' })
})

describe('未保存离开开关工具', () => {
  it('有改动才开启原生返回确认，重复调用不叠加，清除后关闭', async () => {
    const { syncUnsavedAlert, clearUnsavedAlert } = await import('../utils/unsavedGuard')
    syncUnsavedAlert(true)
    syncUnsavedAlert(true)
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalledTimes(1)
    expect(wxStub.enableAlertBeforeUnload.mock.calls[0][0].message).toContain('未保存')
    expect(wxStub.disableAlertBeforeUnload).not.toHaveBeenCalled()

    syncUnsavedAlert(false)
    syncUnsavedAlert(false)
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalledTimes(1)
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalledTimes(1)

    clearUnsavedAlert()
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalledTimes(1)
  })

  it('老版本基础库没有 enableAlertBeforeUnload 时静默降级，不抛错', async () => {
    delete wxStub.enableAlertBeforeUnload
    delete wxStub.disableAlertBeforeUnload
    const { syncUnsavedAlert, clearUnsavedAlert } = await import('../utils/unsavedGuard')
    expect(() => syncUnsavedAlert(true)).not.toThrow()
    expect(() => clearUnsavedAlert()).not.toThrow()
  })
})

async function loadContent() {
  await import('../pages/admin/content/content')
  return makeInstance(capturedPage())
}

describe('名片内容页未保存离开确认', () => {
  function mockLists() {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/categories') {
        return { code: 0, data: [{ id: 1, name: '维保', sort: 1, icon: '', isLocked: false, enabled: true }] }
      }
      if (m === 'GET' && path === '/api/admin/projects') return { code: 0, data: [] }
      if (m === 'GET' && path === '/api/admin/services') return { code: 0, data: [] }
      return { code: 0 }
    })
  }

  it('打开编辑器未改动不拦返回；改了字段即开启，取消后关闭', async () => {
    mockLists()
    const p = await loadContent()
    p.onShow()
    await flush()
    p.onAddTap()
    expect(wxStub.enableAlertBeforeUnload).not.toHaveBeenCalled()

    p.onEditorInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '新分类' } })
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalledTimes(1)

    p.onEditorCancel()
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()
  })

  it('编辑已有项改开关 / 选图也会开启，保存成功后关闭，onUnload 兜底关闭', async () => {
    mockLists()
    const p = await loadContent()
    p.onShow()
    await flush()
    p.onEditTap({ currentTarget: { dataset: { kind: 'categories', id: 1 } } })
    expect(wxStub.enableAlertBeforeUnload).not.toHaveBeenCalled()

    p.onEditorToggle({ currentTarget: { dataset: { field: 'isLocked' } }, detail: { value: true } })
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalledTimes(1)

    await p.onEditorSave()
    await flush()
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()

    wxStub.disableAlertBeforeUnload.mockClear()
    p.onAddTap()
    p.onEditorInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '又改了' } })
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalled()
    p.onUnload()
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()
  })

  it('切换页签丢弃编辑器时关闭返回确认', async () => {
    mockLists()
    const p = await loadContent()
    p.onShow()
    await flush()
    p.onAddTap()
    p.onEditorInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '草稿' } })
    wxStub.disableAlertBeforeUnload.mockClear()
    p.onSectionChange({ currentTarget: { dataset: { section: 'projects' } } })
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()
  })
})

async function loadCompany() {
  await import('../pages/admin/company/company')
  return makeInstance(capturedPage())
}

const COMPANY_INFO = {
  fullName: '朗汇机电', shortName: '朗汇', tel: '021-12345678',
  address: '上海市松江区', logo: 'uploads/t/1/logo.png',
}
const COMPANY_PROFILE = { introText: '旧简介', cover: 'uploads/t/1/cover.png' }

describe('企业信息页未保存离开确认', () => {
  function mockAll() {
    mocks.adminRequest.mockImplementation(async (m: string, path: string) => {
      if (m === 'GET' && path === '/api/admin/company-info') return { code: 0, data: COMPANY_INFO }
      if (m === 'GET' && path === '/api/admin/company-profile') return { code: 0, data: COMPANY_PROFILE }
      return { code: 0 }
    })
  }

  it('输入基础字段后开启，保存成功后关闭', async () => {
    mockAll()
    const p = await loadCompany()
    p.onShow()
    await flush()
    expect(wxStub.enableAlertBeforeUnload).not.toHaveBeenCalled()

    p.onInput({ currentTarget: { dataset: { field: 'tel' } }, detail: { value: '021-99998888' } })
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalledTimes(1)

    await p.onSave()
    await flush()
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()
  })

  it('改回原值自动解除拦截，简介与 LOGO 改动同样纳入', async () => {
    mockAll()
    const p = await loadCompany()
    p.onShow()
    await flush()
    p.onInput({ currentTarget: { dataset: { field: 'tel' } }, detail: { value: '021-99998888' } })
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalledTimes(1)
    wxStub.disableAlertBeforeUnload.mockClear()
    p.onInput({ currentTarget: { dataset: { field: 'tel' } }, detail: { value: COMPANY_INFO.tel } })
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()

    p.onIntroInput({ detail: { value: '新简介' } })
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalledTimes(2)
    wxStub.disableAlertBeforeUnload.mockClear()
    await p.onIntroSave()
    await flush()
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()

    p.onClearLogo()
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalledTimes(3)
    p.onUnload()
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()
  })
})

async function loadStyle() {
  await import('../pages/admin/style/style')
  return makeInstance(capturedPage())
}

describe('页面样式页未保存离开确认', () => {
  it('改遮罩 / 换背景 / 移除背景开启，保存成功与 onUnload 关闭', async () => {
    mocks.adminRequest.mockResolvedValueOnce({
      code: 0, data: { bgImage: '/uploads/t/1/bg.jpg', bgMask: 20 },
    })
    const p = await loadStyle()
    p.onShow()
    await flush()
    expect(wxStub.enableAlertBeforeUnload).not.toHaveBeenCalled()

    p.onBgMaskChange({ detail: { value: 45 } })
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalledTimes(1)

    p.onBgMaskChange({ detail: { value: 20 } })
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()

    mocks.adminRequest.mockResolvedValueOnce({ code: 0 })
    mocks.adminRequest.mockResolvedValueOnce({ code: 0, data: { bgImage: '/uploads/t/1/bg.jpg', bgMask: 20 } })
    await p.onSave()
    await flush()
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()

    p.onClearBg()
    expect(wxStub.enableAlertBeforeUnload).toHaveBeenCalledTimes(2)
    p.onUnload()
    expect(wxStub.disableAlertBeforeUnload).toHaveBeenCalled()
  })
})
