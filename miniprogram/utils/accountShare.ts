// 一次性账号交接文本：新增员工 / 开通审核 / 重置密码统一口径。
//
// 初始密码只在创建响应里出现一次，库里只存哈希。管理员必须能一键把整段发给员工，
// 所以字段逐行、空行分段；剪贴板被拒时由调用方降级弹窗展示，绝不能把密码吞掉。
export function accountShareText(staffId: any, name: any, phone: any, password: any): string {
  const lines = [`员工编号：${staffId}`]
  if (name && name !== '（未填姓名）') lines.push(`姓名：${name}`)
  if (phone) lines.push(`登录账号：${phone}`)
  lines.push(`初始密码：${password || '（未生成）'}`)
  return `${lines.join('\n')}\n\n首次登录后请修改密码。`
}

/** 复制成功 / 失败都弹窗：成功说明可粘贴转交，失败仍完整展示凭据。 */
export function copyAccountShare(text: string, successTitle: string, failTitle: string): void {
  wx.setClipboardData({
    data: text,
    success: () => {
      wx.showModal({
        title: successTitle,
        content: `${text}\n\n已复制到剪贴板，可直接粘贴发给员工。`,
        showCancel: false,
      })
    },
    fail: () => {
      wx.showModal({
        title: failTitle,
        content: `${text}\n\n复制失败，请手动记下上面的信息。`,
        showCancel: false,
      })
    },
  })
}
