// 企业自助注册审核页（平台超管，小程序端）。
//
// 用途：平台超管收到「企业注册待审核 / 企业已自助开通」待办卡片后点进来，
// 或从企业管理 → 平台管理入口进入，在手机上就地查看并处理注册申请。
//
// 身份：adminToken（utils/adminRequest）。后端三条接口挂 PlatformAdminMiddleware，
// 企业管理员调用会 403/401，本页只做同步令牌校验，无令牌立即回登录页。
//
// 与 PC 端「企业注册审核」页（views/platform/CompanyRegisterApply.vue）同一份数据：
//   GET  /api/admin/company-registers?status=&keyword=&page=&size=
//   POST /api/admin/company-registers/:id/approve
//   POST /api/admin/company-registers/:id/reject  { reason }
import { adminRequest, hasAdminToken, clearAdminAuth } from '../../../utils/adminRequest'
import { LOGIN_PAGE, endAdminSession } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'

const STATUS_TEXT: Record<string, string> = {
  pending: '待审核',
  approved: '已通过',
  rejected: '已驳回',
}

// 驳回理由快捷模板：与小程序端开通审核页同一口径（对申请人说的话，所以写完整句子）。
export const REGISTER_REJECT_TEMPLATES: Array<{ label: string; text: string }> = [
  { label: '资料不完整', text: '您提交的资料不完整，请补充后重新提交。' },
  { label: '信息有误', text: '您提交的信息有误，请核对后重新提交。' },
  { label: '重复申请', text: '检测到重复申请，请勿重复提交。' },
  { label: '其他', text: '' },
]

function pad2(n: number): string {
  return n < 10 ? '0' + n : '' + n
}

export function fmtTime(raw?: string): string {
  if (!raw) return ''
  const d = new Date(raw)
  if (isNaN(d.getTime())) return raw
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  )
}

// decorateRegister 把一条注册申请压成卡片模型：企业名 + 联系人/手机 + 管理员账号。
// 联系人 / 手机可能是密文出参失败时的空串，逐项兜底不留 undefined。
export function decorateRegister(row: any): any {
  const lines: string[] = []
  if (row.contactName) lines.push('联系人：' + row.contactName)
  if (row.phone) lines.push('手机：' + row.phone)
  if (row.adminUsername) lines.push('管理员账号：' + row.adminUsername)
  return {
    id: row.id,
    time: fmtTime(row.createdAt),
    name: row.companyName || '（未填企业名）',
    lines,
    status: row.status,
    statusText: STATUS_TEXT[row.status] || row.status,
    pending: row.status === 'pending',
    rejectReason: row.rejectReason || '',
  }
}

const guard = latestGuard()

Page({
  data: {
    ready: false,
    status: 'pending', // pending | all | approved | rejected
    list: [] as any[],
    page: 1,
    size: 20,
    total: 0,
    hasMore: false,
    loading: false,
    loadingMore: false,
    error: '',
    moreError: '',
    acting: 0,
    rejectVisible: false,
    rejectReason: '',
    rejectId: 0,
    rejectTemplates: REGISTER_REJECT_TEMPLATES,
  },

  onLoad(options: any) {
    const status = options && options.status
    if (status === 'pending' || status === 'all' || status === 'approved' || status === 'rejected') {
      this.setData({ status })
    }
  },

  onShow() {
    this.ensureAuth()
  },

  onUnload() {
    guard.cancel()
  },

  ensureAuth() {
    if (!hasAdminToken()) {
      wx.redirectTo({ url: LOGIN_PAGE })
      return
    }
    this.setData({ ready: true })
    this.load(1, true)
  },

  async load(page: number, reset: boolean) {
    const sig = guard.next()
    if (reset) {
      this.setData({ loading: true, error: '', moreError: '' })
    } else {
      this.setData({ loadingMore: true, moreError: '' })
    }
    const query: any = { page, size: this.data.size }
    if (this.data.status !== 'all') query.status = this.data.status
    try {
      const r = await adminRequest('GET', '/api/admin/company-registers', query, sig)
      if (!guard.isCurrent(sig)) return
      if (r.code === 401) {
        clearAdminAuth()
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        const msg = r.msg || '加载失败'
        this.setData(reset ? { error: msg, list: [], total: 0 } : { moreError: msg })
        return
      }
      const rows = Array.isArray(r.data) ? (r.data as any[]) : []
      const view = rows.map(decorateRegister)
      const total = Number((r as any).total) || 0
      const merged = reset ? view : this.data.list.concat(view)
      this.setData({ list: merged, total, page, hasMore: merged.length < total })
    } catch (err) {
      if (isSuperseded(err) || !guard.isCurrent(sig)) return
      this.setData(reset ? { error: '网络异常，请下拉刷新重试' } : { moreError: '加载更多失败，点击重试' })
    } finally {
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false, loadingMore: false })
    }
  },

  onStatusChange(e: any) {
    const status = e.currentTarget.dataset.status
    if (status === this.data.status) return
    this.setData({ status, list: [], total: 0, error: '' })
    this.load(1, true)
  },

  onRetry() {
    this.load(1, true)
  },

  onRetryMore() {
    this.load(this.data.page + 1, false)
  },

  onPullDownRefresh() {
    this.load(1, true).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (!this.data.hasMore || this.data.loadingMore || this.data.loading) return
    this.load(this.data.page + 1, false)
  },

  async onApprove(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id || this.data.acting) return
    const row = this.data.list.filter((x: any) => Number(x.id) === id)[0]
    const confirmed = await new Promise<boolean>((resolve) => {
      wx.showModal({
        title: '确认通过',
        content: `将通过并开通「${row ? row.name : ''}」，管理员账号随之创建，申请人会收到开通通知。`,
        success: (res: any) => resolve(!!res.confirm),
        fail: () => resolve(false),
      })
    })
    if (!confirmed) return
    this.setData({ acting: id })
    try {
      const r = await adminRequest('POST', `/api/admin/company-registers/${id}/approve`)
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '操作失败', icon: 'none' })
        return
      }
      wx.showToast({ title: '已通过并开通', icon: 'success' })
      this.load(1, true)
    } catch (err) {
      wx.showToast({ title: '操作失败，请重试', icon: 'none' })
    } finally {
      this.setData({ acting: 0 })
    }
  },

  onRejectTap(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    this.setData({ rejectVisible: true, rejectId: id, rejectReason: '' })
  },

  onRejectInput(e: any) {
    this.setData({ rejectReason: e.detail.value })
  },

  onRejectTemplateTap(e: any) {
    const idx = Number(e.currentTarget.dataset.index)
    const tpl = REGISTER_REJECT_TEMPLATES[idx]
    if (!tpl) return
    this.setData({ rejectReason: tpl.text })
  },

  onRejectCancel() {
    this.setData({ rejectVisible: false, rejectId: 0, rejectReason: '' })
  },

  async onRejectConfirm() {
    const id = this.data.rejectId
    if (!id || this.data.acting) return
    this.setData({ acting: id })
    try {
      const r = await adminRequest('POST', `/api/admin/company-registers/${id}/reject`, {
        reason: (this.data.rejectReason || '').trim(),
      })
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '驳回失败', icon: 'none' })
        return
      }
      this.setData({ rejectVisible: false, rejectId: 0, rejectReason: '' })
      wx.showToast({ title: '已驳回', icon: 'success' })
      this.load(1, true)
    } catch (err) {
      wx.showToast({ title: '驳回失败，请重试', icon: 'none' })
    } finally {
      this.setData({ acting: 0 })
    }
  },

  onLogout() {
    wx.showModal({
      title: '退出管理员登录',
      content: '退出后需要重新输入后台账号密码',
      success: (res: any) => {
        if (!res.confirm) return
        endAdminSession()
        wx.redirectTo({ url: LOGIN_PAGE })
      },
    })
  },
})
