// CSV 导出下载的公共实现（统计 / 线索共用）。
//
// 两个坑必须由同一处挡，否则每个调用方都要各写一遍、各漏一次：
//  ① 业务失败走 HTTP 200 + {code,msg} 信封，在 responseType:'blob' 下会变成
//     装着 JSON 的 Blob——不拦就会把错误信封当 CSV 下载给用户（打开是一串 JSON，
//     还以 .csv 命名）；
//  ② 平台超管要自己补 companyId：这个实例绕开了 request.ts 的租户拦截器，
//     缺了它会在「看着 B 企业」的页面上导出全平台数据（静默串号）。
import axios from 'axios'
import { getCompanyScope } from '@/store/companyScope'

// 导出走独立 axios 实例（无业务拦截器）：拦截器按 {code,msg} 信封解析，
// 而 CSV 响应体不是 JSON——走拦截器会被误判成「业务失败」弹红条并 reject。
// withCredentials 照旧带上（超管是 httpOnly Cookie 鉴权）。
const rawHttp = axios.create({
  baseURL: import.meta.env.VITE_API_BASE || '/api',
  withCredentials: true,
})

/**
 * 请求一个 CSV 接口并触发浏览器下载。
 *
 * @param path 后端路径（不带 /api 前缀，baseURL 已含）
 * @param params 查询参数；companyId 由本函数按当前作用域补，调用方不要自己加
 * @param fallbackName 响应头解析不出文件名时的兜底名
 */
export async function downloadCsv(
  path: string,
  params: Record<string, string>,
  fallbackName: string
): Promise<void> {
  const { companyId, active } = getCompanyScope()
  // 复制一份再补 companyId：调用方可能复用同一个查询对象，不能悄悄给它塞入租户参数。
  const reqParams = { ...params }
  if (active) reqParams.companyId = String(companyId)
  const resp = await rawHttp.get(path, { params: reqParams, responseType: 'blob' })
  const ct = String(resp.headers['content-type'] || '')
  if (ct.includes('json')) {
    const text = await (resp.data as Blob).text()
    let msg = '导出失败'
    try {
      msg = JSON.parse(text).msg || msg
    } catch {
      /* 非标准信封：用兜底文案 */
    }
    throw new Error(msg)
  }
  const filename = parseCsvFilename(resp.headers['content-disposition'], fallbackName)
  const url = URL.createObjectURL(new Blob([resp.data], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // 立即 revoke 在部分浏览器会取消尚未开始的下载，故延后一拍再回收
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * 从 Content-Disposition 解析下载文件名。
 * 优先 filename*（RFC 5987，服务端中文名走这里，百分号编码），
 * 回落 filename，再兜底 fallback。解析失败不抛——下载本身已成功，
 * 文件名只是个体验问题，抛错反而会让调用方以为导出失败。
 */
export function parseCsvFilename(
  disposition: string | undefined | null,
  fallback = 'stats.csv'
): string {
  if (!disposition) return fallback
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition)
  if (star) {
    try {
      return decodeURIComponent(star[1])
    } catch {
      return fallback
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(disposition)
  return plain ? plain[1] : fallback
}
