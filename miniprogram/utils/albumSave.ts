/**
 * 保存图片到手机相册的统一引导（0108 友好化）。
 *
 * 此前三处保存入口（海报页 / 名片首页小程序码 / 管理员端小程序码）在权限被拒时
 * 都弹「需要相册权限，请在设置中开启」+「确定」：既没说清要开哪一项权限，
 * 又不给跳转入口，用户只能自己去翻微信设置，实测等于把链路断在这里。
 *
 * 这里改为说明具体权限名 + 「去设置」直接拉起 wx.openSetting；用户在设置页
 * 打开「保存到相册」后自动续上同一次保存，不用再退回页面重新点一次。
 */

const PERM_TITLE = '需要相册权限'
const PERM_CONTENT =
  '微信需要「保存到相册」权限，才能把图片存进手机相册。点「去设置」开启后会自动继续保存；如果之前选了「不允许」，也可以在设置页里改为允许。'

/** 仅权限类错误才引导去设置；隐私协议未声明等错误去设置页也解决不了，别误导。 */
function isAlbumAuthError(errMsg: string): boolean {
  if (errMsg.includes('privacy') || errMsg.includes('scope is not declared')) return false
  return errMsg.includes('auth') || errMsg.includes('permission')
}

export function saveImageToAlbum(filePath: string, onSaved?: () => void): void {
  const done = () => {
    if (onSaved) onSaved()
    wx.showToast({ title: '已保存到相册' })
  }
  const attempt = (retried: boolean) => {
    wx.saveImageToPhotosAlbum({
      filePath,
      success: done,
      fail: (e: any) => {
        const msg = String((e && e.errMsg) || '')
        if (!isAlbumAuthError(msg)) {
          wx.showToast({ title: '保存失败，请重试', icon: 'none' })
          return
        }
        wx.showModal({
          title: PERM_TITLE,
          content: PERM_CONTENT,
          confirmText: '去设置',
          cancelText: '暂不',
          success: (r) => {
            if (!r.confirm) return
            if (typeof wx.openSetting !== 'function') {
              // 极旧基础库没有 openSetting：至少给一条明确路径，不能静默吞掉点击
              wx.showToast({ title: '请在微信设置中允许「保存到相册」后重试', icon: 'none' })
              return
            }
            wx.openSetting({
              success: (s: any) => {
                if (s && s.authSetting && s.authSetting['scope.writePhotosAlbum']) {
                  // 刚开了权限，自动续上这次保存；仍失败则只提示重试，避免死循环
                  if (!retried) attempt(true)
                  else wx.showToast({ title: '仍未保存成功，请重试', icon: 'none' })
                } else {
                  wx.showToast({ title: '尚未开启相册权限，图片未保存', icon: 'none' })
                }
              },
              fail: () => wx.showToast({ title: '打开设置失败，请手动开启相册权限', icon: 'none' }),
            })
          },
        })
      },
    })
  }
  attempt(false)
}
