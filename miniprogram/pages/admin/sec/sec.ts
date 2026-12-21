// 小程序端「企业管理 → 内容安全」。
//
// 只保留一个动作：把已判违规且尚未下架的图片下架。检测配置、Token/AESKey、
// 推送地址等平台侧信息仍留 PC——那是运维配置，不是手机上要做的决策。
import { adminRequest, hasAdminToken } from '../../../utils/adminRequest'
import { assetUrl } from '../../../utils/request'
import { LOGIN_PAGE } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'

const STATUS_LABEL: Record<string, string> = {
  pending: '待结论',
  pass: '通过',
  review: '复审',
  risky: '违规',
  failed: '检测失败',
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : '' + n
}

export function fmtTime(raw?: string): string {
  if (!raw) return ''
  const d = new Date(raw)
  if (isNaN(d.getTime())) return raw
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

const guard = latestGuard()

Page({
  data: {
    ready: false,
    tab: 'risky',
    list: [] as any[],
    page: 1,
    size: 20,
    total: 0,
    hasMore: false,
    loading: true,
    loadingMore: false,
    error: '',
    moreError: '',
    acting: 0,
  },

  async onShow() {
    if (!hasAdminToken()) {
      wx.redirectTo({ url: LOGIN_PAGE })
      return
    }
    // 总闸关掉后即使从链接/历史直接进入也不给空壳页：先问一次 config，
    // enabled 严格 === false 才拦截；老后端不回该字段、或请求失败都视为开（fail-open），
    // 避免升级过渡期把正常功能误关。
    try {
      const cfg = await adminRequest('GET', '/api/admin/media-checks/config', undefined, guard.next())
      if (cfg.code === 0 && cfg.data && (cfg.data as any).enabled === false) {
        wx.showToast({ title: '内容安全功能已关闭', icon: 'none' })
        wx.navigateBack()
        return
      }
    } catch {
      // 拉不到开关状态不拦页面，继续正常加载（fail-open）
    }
    this.setData({ ready: true })
    void this.load(1, true)
  },

  onUnload() {
    guard.cancel()
  },

  onPullDownRefresh() {
    void this.load(1, true).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (!this.data.hasMore || this.data.loadingMore || this.data.loading) return
    void this.load(this.data.page + 1, false)
  },

  onTabChange(e: any) {
    const tab = e.currentTarget.dataset.tab
    if (!tab || tab === this.data.tab) return
    this.setData({ tab, list: [], total: 0 })
    void this.load(1, true)
  },

  onRetry() {
    void this.load(1, true)
  },

  onRetryMore() {
    void this.load(this.data.page + 1, false)
  },

  // 图片加载失败只记一个空占位，不让裂图把卡片撑乱。
  onImgError() {},

  async load(page: number, reset: boolean) {
    const sig = guard.next()
    this.setData(reset ? { loading: true, error: '', moreError: '' } : { loadingMore: true, moreError: '' })
    const query: any = { page, size: this.data.size }
    if (this.data.tab === 'risky') {
      query.status = 'risky'
      query.onlyTakedownable = 1
    }
    try {
      const r = await adminRequest('GET', '/api/admin/media-checks', query, sig)
      if (!guard.isCurrent(sig)) return
      if (r.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        const msg = r.msg || '加载失败'
        this.setData(reset ? { error: msg, list: [], total: 0 } : { moreError: msg })
        return
      }
      const rows = Array.isArray(r.data) ? (r.data as any[]).map((row) => ({
        ...row,
        url: assetUrl(row.url || ''),
        statusText: STATUS_LABEL[row.status] || row.status,
        time: fmtTime(row.createdAt),
      })) : []
      const merged = reset ? rows : this.data.list.concat(rows)
      const total = Number((r as any).total) || 0
      this.setData({ list: merged, total, page, hasMore: merged.length < total })
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      this.setData(reset ? { error: '网络异常，请下拉刷新重试' } : { moreError: '加载更多失败，点击重试' })
    } finally {
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false, loadingMore: false })
    }
  },

  onTakedown(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id || this.data.acting) return
    wx.showModal({
      title: '确认下架',
      content: '下架后图片立即从展示中移除，操作会记入审计。',
      success: (res: any) => {
        if (res.confirm) void this.takedown(id)
      },
    })
  },

  async takedown(id: number) {
    this.setData({ acting: id })
    try {
      const r = await adminRequest('POST', `/api/admin/media-checks/${id}/takedown`)
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '下架失败', icon: 'none' })
        return
      }
      wx.showToast({ title: '已下架', icon: 'success' })
      void this.load(1, true)
    } catch {
      wx.showToast({ title: '下架失败，请重试', icon: 'none' })
    } finally {
      this.setData({ acting: 0 })
    }
  },
})
