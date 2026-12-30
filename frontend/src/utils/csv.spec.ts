import { describe, it, expect, vi, afterEach } from 'vitest'
import { csvCell, csvField, toCsv, downloadCsvText } from './csv'

describe('前端 CSV 文本导出', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('防公式注入：= + - @ 与制表符 / 回车开头都补单引号，与后端 csvCell 同口径', () => {
    expect(csvCell('=cmd|...')).toBe("'=cmd|...")
    expect(csvCell('+1+1')).toBe("'+1+1")
    expect(csvCell('-2+3')).toBe("'-2+3")
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvCell('\tfoo')).toBe("'\tfoo")
    expect(csvCell('\rfoo')).toBe("'\rfoo")
    expect(csvCell('t/101/a.png')).toBe('t/101/a.png')
    expect(csvCell('')).toBe('')
    expect(csvCell(null)).toBe('')
    expect(csvCell(undefined)).toBe('')
    expect(csvCell(0)).toBe('0')
  })

  it('逗号 / 引号 / 换行按 RFC 4180 转义，与公式注入防护叠加不互相破坏', () => {
    expect(csvField('a,b')).toBe('"a,b"')
    expect(csvField('a"b')).toBe('"a""b"')
    expect(csvField('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"')
    expect(csvField('line1\nline2')).toBe('"line1\nline2"')
  })

  it('toCsv 带 UTF-8 BOM 并用 CRLF 分行', () => {
    const text = toCsv(['objectKey', 'error'], [['t/1/a.png', 'timeout'], ['=1+1', 'a,b']])
    expect(text.charCodeAt(0)).toBe(0xfeff)
    expect(text).toBe('\ufeffobjectKey,error\r\nt/1/a.png,timeout\r\n\'=1+1,"a,b"')
  })

  it('downloadCsvText 生成 Blob 与中文安全文件名并释放 ObjectURL', () => {
    const create = vi.fn(() => 'blob:mock')
    const revoke = vi.fn()
    ;(URL as any).createObjectURL = create
    ;(URL as any).revokeObjectURL = revoke
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const blob = vi.fn()
    vi.stubGlobal('Blob', blob)

    downloadCsvText('storage-migration-errors.csv', ['objectKey', 'error'], [['k', '=bad']])

    expect(blob).toHaveBeenCalledWith([toCsv(['objectKey', 'error'], [['k', '=bad']])], { type: 'text/csv;charset=utf-8' })
    expect(create).toHaveBeenCalledTimes(1)
    expect(click).toHaveBeenCalledTimes(1)
    expect(revoke).toHaveBeenCalledWith('blob:mock')
    vi.unstubAllGlobals()
  })
})
