// 管理员图片选择与上传 helper：5 处图片上传（LOGO / 封面 / 分类图标 / 服务图标 / 背景图）
// 共用这一条链路，避免每个页面各写一份 wx.chooseMedia + adminUploadFile 而漏掉 401 分支。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { installWx } from './helpers/harness'

const mocks = vi.hoisted(() => ({
  adminUploadFile: vi.fn(async (_fp: string, _name?: string): Promise<any> => ({ code: 1 })),
}))
vi.mock('../utils/adminRequest', () => ({
  adminUploadFile: mocks.adminUploadFile,
}))
vi.mock('../utils/adminEntry', () => ({ LOGIN_PAGE: '/pages/admin/login/login' }))

let wxStub: any
beforeEach(() => {
  vi.resetModules()
  const installed = installWx()
  wxStub = installed.wx
  mocks.adminUploadFile.mockReset()
  mocks.adminUploadFile.mockResolvedValue({ code: 0, data: { urls: ['/uploads/t/1/a.png'] } })
})

describe('管理员图片选择上传', () => {
  it('选图后逐张上传，返回原始对象键（不做 assetUrl 拼接，存库要的是裸键）', async () => {
    wxStub.chooseMedia = vi.fn((o: any) => o.success({ tempFiles: [{ tempFilePath: '/tmp/1.png' }, { tempFilePath: '/tmp/2.png' }] }))
    mocks.adminUploadFile
      .mockResolvedValueOnce({ code: 0, data: { urls: ['/uploads/t/1/a.png'] } })
      .mockResolvedValueOnce({ code: 0, data: { urls: ['/uploads/t/1/b.png'] } })
    const { pickAdminImages } = await import('../utils/adminImage')
    const r = await pickAdminImages(2)
    expect(r.ok).toBe(true)
    expect(r.urls).toEqual(['/uploads/t/1/a.png', '/uploads/t/1/b.png'])
    expect(wxStub.chooseMedia).toHaveBeenCalledWith(expect.objectContaining({ count: 2, mediaType: ['image'] }))
    expect(mocks.adminUploadFile).toHaveBeenCalledTimes(2)
  })

  it('用户取消选择不打扰，不上传也不报错', async () => {
    wxStub.chooseMedia = vi.fn((o: any) => o.fail({ errMsg: 'chooseMedia:fail cancel' }))
    const { pickAdminImages } = await import('../utils/adminImage')
    const r = await pickAdminImages(1)
    expect(r.canceled).toBe(true)
    expect(r.ok).toBe(false)
    expect(mocks.adminUploadFile).not.toHaveBeenCalled()
  })

  it('上传 401 单独标记 loginExpired，页面据此跳登录页而不是报「上传失败」', async () => {
    wxStub.chooseMedia = vi.fn((o: any) => o.success({ tempFiles: [{ tempFilePath: '/tmp/a.png' }] }))
    mocks.adminUploadFile.mockResolvedValue({ code: 401, msg: '登录失效' })
    const { pickAdminImages } = await import('../utils/adminImage')
    const r = await pickAdminImages(1)
    expect(r.loginExpired).toBe(true)
    expect(r.msg).toBe('')
  })

  it('上传失败带原因返回，部分成功的地址不半截写入', async () => {
    wxStub.chooseMedia = vi.fn((o: any) => o.success({ tempFiles: [{ tempFilePath: '/tmp/a.png' }, { tempFilePath: '/tmp/b.png' }] }))
    mocks.adminUploadFile
      .mockResolvedValueOnce({ code: 0, data: { urls: ['/uploads/t/1/a.png'] } })
      .mockResolvedValueOnce({ code: 1, msg: '空间不足' })
    const { pickAdminImages } = await import('../utils/adminImage')
    const r = await pickAdminImages(2)
    expect(r.ok).toBe(false)
    expect(r.urls).toEqual([])
    expect(r.msg).toBe('空间不足')
  })
})
