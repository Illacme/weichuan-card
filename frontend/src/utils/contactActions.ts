// 管理员高频动作：从线索 / 员工列表一键复制手机号，手机浏览器上直接拨号。
//
// 两条口径：
//  1. 反馈只说「已复制 / 复制失败」，绝不把号码回显到提示或日志里（手机号是 PII）；
//  2. tel: 链接只对合法 11 位手机号生成，避免把含空格 / 脏字符的字段拼进拨号协议。
import { ElMessage } from 'element-plus'
import { copyText } from './accountShare'

export const MOBILE_RE = /^1[3-9]\d{9}$/

export async function copyContact(phone: string, label = '手机号'): Promise<boolean> {
  const value = (phone || '').trim()
  if (!value) return false
  const ok = await copyText(value)
  if (ok) ElMessage.success(`已复制${label}`)
  else ElMessage.warning(`复制失败，请手动选择${label}`)
  return ok
}

export function telHref(phone: string): string {
  const value = (phone || '').trim()
  return MOBILE_RE.test(value) ? `tel:${value}` : ''
}
