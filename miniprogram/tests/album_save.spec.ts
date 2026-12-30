import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { saveImageToAlbum } from '../utils/albumSave'

const MP = resolve(__dirname, '..')

let wxStub: any
let toast: any
let modal: any
let openSetting: any

beforeEach(() => {
  vi.resetModules()
  toast = vi.fn()
  modal = vi.fn((o: any) => o && o.success && o.success({ confirm: true }))
  openSetting = vi.fn((o: any) =>
    o && o.success && o.success({ authSetting: { 'scope.writePhotosAlbum': true } })
  )
  wxStub = {
    showToast: toast,
    showModal: modal,
    openSetting,
    saveImageToPhotosAlbum: vi.fn((o: any) => o.success({})),
  }
  vi.stubGlobal('wx', wxStub)
})

describe('saveImageToAlbum（相册权限友好引导）', () => {
  it('一次保存成功：onSaved 只调一次并提示已保存', () => {
    const onSaved = vi.fn()
    saveImageToAlbum('wxfile://tmp.png', onSaved)
    expect(wxStub.saveImageToPhotosAlbum).toHaveBeenCalledTimes(1)
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith({ title: '已保存到相册' })
  })

  it('权限被拒：提示写清「保存到相册」权限名，点「去设置」直接打开设置页并自动续传', () => {
    const onSaved = vi.fn()
    wxStub.saveImageToPhotosAlbum
      .mockImplementationOnce((o: any) => o.fail({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' }))
      .mockImplementationOnce((o: any) => o.success({}))

    saveImageToAlbum('wxfile://tmp.png', onSaved)

    expect(modal).toHaveBeenCalledTimes(1)
    const m = modal.mock.calls[0][0]
    expect(m.title).toContain('相册权限')
    expect(m.content).toContain('保存到相册')
    expect(m.content).toContain('不允许')
    expect(m.confirmText).toBe('去设置')
    expect(m.cancelText).toBe('暂不')
    expect(openSetting).toHaveBeenCalledTimes(1)
    // 设置页开了权限后自动保存，用户不必退回再点一次
    expect(wxStub.saveImageToPhotosAlbum).toHaveBeenCalledTimes(2)
    expect(wxStub.saveImageToPhotosAlbum.mock.calls[1][0].filePath).toBe('wxfile://tmp.png')
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith({ title: '已保存到相册' })
  })

  it('点「暂不」：不打开设置页，不多事', () => {
    modal.mockImplementation((o: any) => o && o.success && o.success({ confirm: false }))
    wxStub.saveImageToPhotosAlbum.mockImplementationOnce((o: any) =>
      o.fail({ errMsg: 'saveImageToPhotosAlbum:fail authorize no response' })
    )
    saveImageToAlbum('wxfile://tmp.png')
    expect(openSetting).not.toHaveBeenCalled()
    expect(wxStub.saveImageToPhotosAlbum).toHaveBeenCalledTimes(1)
  })

  it('设置页里没开权限：明确告知未保存，不盲目重试', () => {
    openSetting.mockImplementation((o: any) =>
      o && o.success && o.success({ authSetting: { 'scope.writePhotosAlbum': false } })
    )
    wxStub.saveImageToPhotosAlbum.mockImplementationOnce((o: any) =>
      o.fail({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' })
    )
    saveImageToAlbum('wxfile://tmp.png')
    expect(wxStub.saveImageToPhotosAlbum).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith({ title: '尚未开启相册权限，图片未保存', icon: 'none' })
  })

  it('开权限后重试仍失败：只重试一次，不死循环', () => {
    wxStub.saveImageToPhotosAlbum.mockImplementation((o: any) =>
      o.fail({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' })
    )
    saveImageToAlbum('wxfile://tmp.png')
    expect(wxStub.saveImageToPhotosAlbum).toHaveBeenCalledTimes(2)
    expect(toast).toHaveBeenCalledWith({ title: '仍未保存成功，请重试', icon: 'none' })
  })

  it('旧基础库没有 openSetting：给手动开启路径，不静默吞掉点击', () => {
    wxStub.openSetting = undefined
    wxStub.saveImageToPhotosAlbum.mockImplementationOnce((o: any) =>
      o.fail({ errMsg: 'saveImageToPhotosAlbum:fail auth deny' })
    )
    saveImageToAlbum('wxfile://tmp.png')
    expect(toast).toHaveBeenCalledWith({
      title: '请在微信设置中允许「保存到相册」后重试',
      icon: 'none',
    })
  })

  it('隐私协议未声明 / 普通写入失败：不误导向设置页', () => {
    for (const errMsg of [
      'saveImageToPhotosAlbum:fail api scope is not declared in the privacy agreement',
      'saveImageToPhotosAlbum:fail:internal error',
    ]) {
      wxStub.saveImageToPhotosAlbum.mockImplementationOnce((o: any) => o.fail({ errMsg }))
      saveImageToAlbum('wxfile://tmp.png')
      expect(modal, errMsg).not.toHaveBeenCalled()
      expect(openSetting, errMsg).not.toHaveBeenCalled()
      expect(toast).toHaveBeenCalledWith({ title: '保存失败，请重试', icon: 'none' })
    }
  })

  it('三处保存入口统一走共用助手，不再散落旧「请在设置中开启」文案', () => {
    for (const rel of [
      'pages/poster/poster.ts',
      'pages/index/index.ts',
      'pages/admin/home/home.ts',
    ]) {
      const src = readFileSync(resolve(MP, rel), 'utf-8')
      expect(src, rel).toContain('saveImageToAlbum(')
      expect(src, rel).not.toContain('需要相册权限，请在设置中开启')
    }
  })
})
