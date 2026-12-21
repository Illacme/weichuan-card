// 小程序版本更新提示：微信不会自动把新包切到正在跑的会话上，
// 必须 applyUpdate + 重启才生效。没有提示时，用户以为「我没更新，功能怎么没变」，
// 我们则以为「发了包，用户没反馈」，双方都拿不到事实。
//
// 不在 onCheckForUpdate 里直接弹窗：那时新包还没下载完，点了也更新不了。
// 只在 onUpdateReady（下载完成）时确认，确认后才 applyUpdate。
export function initUpdateManager(): void {
  if (typeof wx.getUpdateManager !== 'function') return
  let manager: any
  try {
    manager = wx.getUpdateManager()
  } catch {
    return
  }
  if (!manager) return

  let prompted = false
  if (typeof manager.onCheckForUpdate === 'function') {
    manager.onCheckForUpdate(() => {
      // 有更新只记一个事实，真正的用户确认放在 onUpdateReady。
      // 这里刻意不弹窗：下载未完成就 applyUpdate 会失败，用户更迷惑。
    })
  }
  if (typeof manager.onUpdateReady === 'function') {
    manager.onUpdateReady(() => {
      if (prompted) return
      prompted = true
      wx.showModal({
        title: '发现新版本',
        content: '新版本已下载完成，重启后生效。是否立即更新？',
        confirmText: '立即更新',
        cancelText: '稍后',
        success: (res: any) => {
          if (res && res.confirm && typeof manager.applyUpdate === 'function') {
            manager.applyUpdate()
          }
        },
      })
    })
  }
  if (typeof manager.onUpdateFailed === 'function') {
    manager.onUpdateFailed(() => {
      wx.showToast({ title: '更新失败，请稍后重试', icon: 'none' })
    })
  }
}
