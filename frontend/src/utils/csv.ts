// 浏览器端 CSV 导出统一口径，与后端 internal/handler/stat.go 的 csvCell 一致。
// 不能只做逗号/引号转义：objectKey、错误信息都是自由文本，以 = + - @
// 或制表符/回车开头时 Excel / WPS 会当公式执行，加 ' 前缀挡下。

/** 单元格内容防公式注入。 */
export function csvCell(value: unknown): string {
  const s = value == null ? '' : String(value)
  if (!s) return s
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
}

/** 按 RFC 4180 包裹含逗号 / 引号 / 换行的单元格。 */
export function csvField(value: unknown): string {
  const s = csvCell(value)
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** 拼出带 UTF-8 BOM 的 CSV 文本（Excel 打开中文不乱码）。 */
export function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(csvField).join(','), ...rows.map((row) => row.map(csvField).join(','))]
  return `\ufeff${lines.join('\r\n')}`
}

/** 下载前端生成的 CSV 文本。服务端导出仍走 api/csv.ts 的 downloadCsv。 */
export function downloadCsvText(filename: string, headers: string[], rows: unknown[][]): void {
  const blob = new Blob([toCsv(headers, rows)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
