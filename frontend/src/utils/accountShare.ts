// 一次性账号交接文本：新增员工 / 开通审核 / 重置密码统一口径。
// 初始密码只在创建响应里出现一次，库里只存哈希；运营必须能一键复制整段转交。
export function accountShareText(
  staffId: number | string,
  name?: string | null,
  phone?: string | null,
  password?: string | null
): string {
  const lines = [`员工编号：${staffId}`]
  if (name) lines.push(`姓名：${name}`)
  if (phone) lines.push(`登录账号：${phone}`)
  lines.push(`初始密码：${password || '（未生成）'}`)
  return `${lines.join('\n')}\n\n首次登录后请修改密码。`
}

/** 剪贴板不可用时返回 false：调用方仍要在弹窗里展示完整凭据供手动复制。 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 非安全上下文 / 拒绝授权 → 降级 */
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}
