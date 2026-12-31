import { clearPosterFontCache, diagnosePosterFonts } from './posterFont'

// 版本诊断弹窗用：在页面里挂一个不可见的 2D canvas，用与海报页完全相同的
// Canvas 2D 引擎跑一遍六档字体探针，返回可直接塞进 diagGroups 的行。
// 任何一步失败都只返回一行说明，绝不阻断诊断弹窗本身。
export function probePosterFontsOnPage(selector = '#font-diag-canvas'): Promise<Array<{ k: string; v: string }>> {
  return new Promise((resolve) => {
    const fail = (reason: string) => resolve([{ k: '探测状态', v: `画布不可用（${reason}）` }])
    if (typeof wx === 'undefined' || typeof wx.createSelectorQuery !== 'function') {
      fail('无查询接口')
      return
    }
    try {
      wx.createSelectorQuery()
        .select(selector)
        .fields({ node: true, size: true })
        .exec((res: any[]) => {
          try {
            const node = res && res[0] && res[0].node
            const ctx = node && typeof node.getContext === 'function' ? node.getContext('2d') : null
            if (!ctx || typeof ctx.measureText !== 'function') {
              fail('无 2D 上下文')
              return
            }
            // 中文衬线像素采样需要至少 48×28 的画布区域
            if (typeof node.width === 'number' && node.width < 48) node.width = 48
            if (typeof node.height === 'number' && node.height < 28) node.height = 28
            clearPosterFontCache()
            const rows = diagnosePosterFonts(ctx)
            let system = ''
            try {
              system = String((wx.getSystemInfoSync() as any).system || '')
            } catch (e) {
              // 系统信息取不到不影响字族探测
            }
            if (system) rows.splice(1, 0, { k: '系统', v: system })
            resolve(rows)
          } catch (e) {
            fail('探针异常')
          }
        })
    } catch (e) {
      fail('查询异常')
    }
  })
}
