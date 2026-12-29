import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), warning: vi.fn() },
}))
vi.mock('./accountShare', () => ({
  copyText: vi.fn(async () => true),
}))

import { ElMessage } from 'element-plus'
import { copyText } from './accountShare'
import { copyContact, MOBILE_RE, telHref } from './contactActions'

describe('contactActions · 复制与拨号口径', () => {
  beforeEach(() => vi.clearAllMocks())

  it('复制成功只提示结果，不把手机号回显进提示（PII 不落文案）', async () => {
    expect(await copyContact(' 13900001111 ')).toBe(true)
    expect(copyText).toHaveBeenCalledWith('13900001111')
    expect(ElMessage.success).toHaveBeenCalledWith('已复制手机号')
    expect(JSON.stringify((ElMessage.success as any).mock.calls)).not.toContain('13900001111')
  })

  it('剪贴板不可用时明确告知手动复制，不误报成功', async () => {
    ;(copyText as any).mockResolvedValueOnce(false)
    expect(await copyContact('13900001111', '备用手机号')).toBe(false)
    expect(ElMessage.warning).toHaveBeenCalledWith('复制失败，请手动选择备用手机号')
    expect(ElMessage.success).not.toHaveBeenCalled()
  })

  it('空号码直接返回 false，不碰剪贴板也不弹提示', async () => {
    expect(await copyContact('')).toBe(false)
    expect(copyText).not.toHaveBeenCalled()
    expect(ElMessage.success).not.toHaveBeenCalled()
  })

  it('tel: 只对合法 11 位手机号生成，脏数据不进拨号协议', () => {
    expect(MOBILE_RE.test('13900001111')).toBe(true)
    expect(telHref(' 13900001111 ')).toBe('tel:13900001111')
    for (const bad of ['', '12345', '1390000111a', 'tel:13900001111', '01900001111']) {
      expect(telHref(bad)).toBe('')
    }
  })
})
