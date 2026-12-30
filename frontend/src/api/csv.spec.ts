const mocks = vi.hoisted(() => ({
  rawGet: vi.fn(async () => ({
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': '' },
    data: new Blob(['a,b\n1,2'], { type: 'text/csv' }),
  })),
}))
vi.mock('axios', () => ({ default: { create: () => ({ get: mocks.rawGet }) } }))
vi.mock('@/store/companyScope', () => ({
  getCompanyScope: vi.fn(() => ({ companyId: 101, active: true })),
}))

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { downloadCsv, parseCsvFilename } from './csv'

describe('csv 导出边界', () => {
  beforeEach(() => {
    mocks.rawGet.mockReset()
    mocks.rawGet.mockImplementation(async () => ({
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': '' },
      data: new Blob(['a,b\n1,2'], { type: 'text/csv' }),
    }))
    ;(URL as any).createObjectURL = vi.fn(() => 'blob:mock')
    ;(URL as any).revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  })

  it('补 companyId 时不修改调用方传入的 params 对象（防止复用对象被污染）', async () => {
    const params: Record<string, string> = { status: 'new' }
    await downloadCsv('/admin/leads/export', params, '线索.csv')
    expect(params).toEqual({ status: 'new' })
    expect(params.companyId).toBeUndefined()
    expect(mocks.rawGet).toHaveBeenCalledWith(
      '/admin/leads/export',
      expect.objectContaining({ params: { status: 'new', companyId: '101' }, responseType: 'blob' })
    )
  })

  it('响应是 JSON 错误信封时抛出 msg，不把 JSON 当 CSV 下载', async () => {
    mocks.rawGet.mockResolvedValueOnce({
      headers: { 'content-type': 'application/json', 'content-disposition': '' },
      data: { text: async () => JSON.stringify({ code: 1, msg: '所选范围内暂无数据' }) },
    } as any)
    await expect(downloadCsv('/admin/leads/export', {}, '线索.csv')).rejects.toThrow('所选范围内暂无数据')
  })

  it('文件名优先 RFC 5987 中文名，解析失败回落兜底名', () => {
    expect(parseCsvFilename("attachment; filename*=UTF-8''%E5%90%8D%E7%89%87%E7%BB%9F%E8%AE%A1.csv")).toBe('名片统计.csv')
    expect(parseCsvFilename('attachment; filename="fallback.csv"', '兜底.csv')).toBe('fallback.csv')
    expect(parseCsvFilename("filename*=UTF-8''%E0%A4%A", '兜底.csv')).toBe('兜底.csv')
    expect(parseCsvFilename(undefined, '兜底.csv')).toBe('兜底.csv')
  })
})
