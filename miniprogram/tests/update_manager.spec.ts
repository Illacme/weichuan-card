// 小程序版本更新：检测到新版本不能只是静默生效，必须让用户确认后重启，
// 否则「我已更新」和「真机跑的还是旧包」会再次变成一场猜谜。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { installWx } from './helpers/harness'

function managerStub() {
  return {
    onCheckForUpdate: vi.fn(),
    onUpdateReady: vi.fn(),
    onUpdateFailed: vi.fn(),
    applyUpdate: vi.fn(),
  }
}

beforeEach(() => {
  vi.resetModules()
})

async function load() {
  return import('../utils/updateManager')
}

describe('utils/updateManager', () => {
  it('注册三个回调；没有新版本时什么都不做', async () => {
    const m = managerStub()
    installWx({ getUpdateManager: vi.fn(() => m) })
    const { initUpdateManager } = await load()

    initUpdateManager()
    expect(m.onCheckForUpdate).toHaveBeenCalledTimes(1)
    expect(m.onUpdateReady).toHaveBeenCalledTimes(1)
    expect(m.onUpdateFailed).toHaveBeenCalledTimes(1)

    const wx = (globalThis as any).wx
    m.onCheckForUpdate.mock.calls[0][0]({ hasUpdate: false })
    expect(wx.showModal).not.toHaveBeenCalled()
  })

  it('新包下载完成：确认后 applyUpdate，取消则不动', async () => {
    const m = managerStub()
    const { wx } = installWx({ getUpdateManager: vi.fn(() => m) })
    const { initUpdateManager } = await load()
    initUpdateManager()

    m.onCheckForUpdate.mock.calls[0][0]({ hasUpdate: true })
    m.onUpdateReady.mock.calls[0][0]()
    expect(wx.showModal).toHaveBeenCalledTimes(1)
    const modal = wx.showModal.mock.calls[0][0]
    expect(modal.content).toContain('重启')
    expect(modal.confirmText).toBe('立即更新')

    modal.success({ confirm: false })
    expect(m.applyUpdate).not.toHaveBeenCalled()
    modal.success({ confirm: true })
    expect(m.applyUpdate).toHaveBeenCalledTimes(1)
  })

  it('更新失败：明确提示，不假装已经更新', async () => {
    const m = managerStub()
    const { wx } = installWx({ getUpdateManager: vi.fn(() => m) })
    const { initUpdateManager } = await load()
    initUpdateManager()

    m.onUpdateFailed.mock.calls[0][0]()
    expect(wx.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('更新失败') }))
  })

  it('旧基础库没有 getUpdateManager：静默跳过，不阻断启动', async () => {
    installWx({ getUpdateManager: undefined })
    const { initUpdateManager } = await load()
    expect(() => initUpdateManager()).not.toThrow()
  })
})
