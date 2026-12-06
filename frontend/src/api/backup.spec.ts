// 备份状态读取的失败语义：接口失败必须显式带 loadError，
// 不能退化成 EMPTY_STATUS——那会把「读不到」伪装成「确实没备份」。
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))

vi.mock('./request', () => ({
  default: { get: mocks.get, post: mocks.post },
}))

import { getBackupStatus } from './backup'

describe('api/backup getBackupStatus', () => {
  beforeEach(() => {
    mocks.get.mockReset()
    mocks.post.mockReset()
  })

  it('成功响应补齐缺省字段，且 loadError 恒为空', async () => {
    mocks.get.mockResolvedValueOnce({
      data: { dir: '/app/backups', driver: 'sqlite', canRun: true, items: [] },
    })
    const s = await getBackupStatus()
    expect(mocks.get).toHaveBeenCalledWith('/admin/backup/status')
    expect(s.loadError).toBe('')
    expect(s.canRun).toBe(true)
    // EMPTY_STATUS 的缺省值仍要补齐
    expect(s.freshHours).toBe(26)
    expect(s.items).toEqual([])
  })

  it('后端意外下发同名键也不能把成功状态标成失败', async () => {
    mocks.get.mockResolvedValueOnce({ data: { loadError: '不该出现的键', items: [] } })
    const s = await getBackupStatus()
    expect(s.loadError).toBe('')
  })

  it('接口失败带 loadError 返回，不伪装成「没有备份」', async () => {
    mocks.get.mockRejectedValueOnce(new Error('boom'))
    const s = await getBackupStatus()
    expect(s.loadError).toContain('备份状态读取失败')
    expect(s.items).toEqual([])
    expect(s.canRun).toBe(false)
    expect(s.notes).toEqual([])
  })
})
