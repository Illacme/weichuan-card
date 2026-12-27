import { describe, it, expect, vi, beforeEach } from 'vitest'
import { exportEmployees } from './employees'

const fetchMock = vi.fn()
const createObjectURL = vi.fn(() => 'blob:employees')
const revokeObjectURL = vi.fn()

// 捕获 <a download> 触发时的文件名，不真的发起下载
let downloadedName = ''
const origCreateElement = document.createElement.bind(document)

vi.stubGlobal('fetch', fetchMock)
Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true })
Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true })

describe('exportEmployees 文件名与筛选口径', () => {
  beforeEach(() => {
    downloadedName = ''
    // vitest.config.ts 开了 restoreMocks：每个用例都要重新挂 createElement 桩
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = origCreateElement(tag)
      if (tag === 'a') {
        Object.defineProperty(el, 'download', {
          set(v: string) { downloadedName = v },
          get() { return downloadedName },
          configurable: true,
        })
        el.click = () => {}
      }
      return el
    })
    fetchMock.mockReset()
    createObjectURL.mockClear()
    revokeObjectURL.mockClear()
    fetchMock.mockResolvedValue({
      ok: true,
      headers: new Headers({ 'Content-Type': 'text/csv; charset=utf-8' }),
      blob: async () => new Blob(['id,name\n'], { type: 'text/csv' }),
    })
  })

  it('无筛选时回落「员工数据_全部.csv」', async () => {
    await exportEmployees()
    expect(downloadedName).toBe('员工数据_全部.csv')
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/employees/export')
  })

  it('带状态与关键词时回落文件名随筛选变化，并透传查询参数', async () => {
    await exportEmployees({ status: 'disabled', keyword: '李' })
    expect(downloadedName).toBe('员工数据_已停用_搜索结果.csv')
    const url = new URL(fetchMock.mock.calls[0][0], 'http://localhost')
    expect(url.pathname).toBe('/api/admin/employees/export')
    expect(url.searchParams.get('status')).toBe('disabled')
    expect(url.searchParams.get('keyword')).toBe('李')
  })

  it('响应头带 filename* 时优先使用服务端给的文件名', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      headers: new Headers({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="employees.csv"; filename*=UTF-8''${encodeURIComponent('员工数据_正常.csv')}`,
      }),
      blob: async () => new Blob(['id,name\n'], { type: 'text/csv' }),
    })
    await exportEmployees({ status: 'enabled' })
    expect(downloadedName).toBe('员工数据_正常.csv')
  })
})
