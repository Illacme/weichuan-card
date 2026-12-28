import { describe, it, expect, vi, beforeEach } from 'vitest'

// 企业微信通知 API 封装（0100）：
//   - GET 读 data；写操作一律带 __silent（失败原因由页面行内展示，不叠全局红条）；
//   - 测试发送走 POST /admin/wecom-bot/test。
const http = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  post: vi.fn(),
}))
vi.mock('./request', () => ({ default: http }))

import { getWecomBot, saveWecomBot, deleteWecomBot, testWecomBot } from './wecom'

const DATA = {
  configured: true, enabled: true, webhookMasked: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcd****7890',
  lastOkAt: null, lastError: '', lastErrorAt: null, companyId: 1,
}

beforeEach(() => {
  Object.values(http).forEach((fn) => fn.mockReset())
})

describe('api/wecom', () => {
  it('GET /admin/wecom-bot 取 data，缺省回未配置', async () => {
    http.get.mockResolvedValueOnce({ code: 0, data: DATA })
    const d = await getWecomBot()
    expect(http.get).toHaveBeenCalledWith('/admin/wecom-bot', undefined)
    expect(d.configured).toBe(true)

    http.get.mockResolvedValueOnce({ code: 0 })
    const empty = await getWecomBot()
    expect(empty.configured).toBe(false)
    expect(empty.webhookMasked).toBe('')
  })

  it('PUT 保存带 __silent，只提交传入的字段', async () => {
    http.put.mockResolvedValueOnce({ code: 0, data: DATA })
    const d = await saveWecomBot({ enabled: false })
    expect(http.put).toHaveBeenCalledWith(
      '/admin/wecom-bot',
      { enabled: false },
      expect.objectContaining({ __silent: true })
    )
    expect(d.configured).toBe(true)
  })

  it('DELETE 与 POST /test 都带 __silent，测试走 POST 空 body', async () => {
    http.delete.mockResolvedValueOnce({ code: 0, data: { ...DATA, configured: false } })
    const after = await deleteWecomBot()
    expect(http.delete).toHaveBeenCalledWith('/admin/wecom-bot', expect.objectContaining({ __silent: true }))
    expect(after.configured).toBe(false)

    http.post.mockResolvedValueOnce({ code: 0, data: DATA })
    await testWecomBot()
    expect(http.post).toHaveBeenCalledWith('/admin/wecom-bot/test', {}, expect.objectContaining({ __silent: true }))
  })
})
