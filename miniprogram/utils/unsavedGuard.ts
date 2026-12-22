// 编辑页「未保存离开」确认。
//
// 微信原生提供 wx.enableAlertBeforeUnload / wx.disableAlertBeforeUnload，
// 在左上角返回胶囊、Android 物理返回、iOS 侧滑返回时弹系统确认框。
// 只有「确有未保存改动」才开启，避免用户只是打开看一眼就被拦。
//
// 各页面负责算脏值（快照比对，改回原值自动解除），本工具只管幂等开关，
// 并兼容基础库较老、没有这两个 API 的环境（静默降级，不抛错）。
const UNSAVED_MESSAGE = '有未保存的改动，确定离开吗？'

let active = false

export function syncUnsavedAlert(dirty: boolean, message = UNSAVED_MESSAGE): void {
  if (dirty === active) return
  active = dirty
  try {
    if (dirty) {
      if (typeof wx !== 'undefined' && typeof wx.enableAlertBeforeUnload === 'function') {
        wx.enableAlertBeforeUnload({ message })
      }
    } else if (typeof wx !== 'undefined' && typeof wx.disableAlertBeforeUnload === 'function') {
      wx.disableAlertBeforeUnload()
    }
  } catch {
    // 页面已销毁或基础库不支持时不影响主流程
  }
}

export function clearUnsavedAlert(): void {
  syncUnsavedAlert(false)
}
