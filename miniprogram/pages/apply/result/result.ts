// 审核结果落地页：订阅消息点开后进的免登录结果页。
//
// 背景：申请人在提交时还没有账号，驳回通知若甩到 login 页，他没账号可登、只会更困惑；
// 且一次性订阅不保证送达，所以「点开卡片自查」和成功页的进度查询是同一条兜底路。
// 本页只凭提交时服务端签发的进度凭证查状态与驳回理由——凭证不含任何 PII，
// 接口也只回 status / statusText / rejectReason（见后端 /api/apply/progress）。
//
// 两类申请各有独立凭证与接口，kind 由通知 page 的 query 决定：
//   open             → applyProgressToken          → /api/apply/progress
//   company-register → companyRegisterProgressToken → /api/company-register/progress
// 缺省按 open 处理，兼容不带 kind 的历史通知。
import { request } from '../../../utils/request'
import { entryLandingUrl } from '../../../utils/entry'

const KIND_CONFIG: Record<string, { storageKey: string; path: string }> = {
  open: { storageKey: 'applyProgressToken', path: '/api/apply/progress' },
  'company-register': {
    storageKey: 'companyRegisterProgressToken',
    path: '/api/company-register/progress',
  },
}

Page({
  data: {
    kind: 'open',
    status: '',
    statusText: '',
    rejectReason: '',
    error: '',
    loading: true,
  },

  onLoad(options: any) {
    const kind = options && options.kind
    this.setData({ kind: kind === 'company-register' ? kind : 'open' })
  },

  // 进页面就查，不让申请人再点一次「查询」——他是被通知引来的，就想立刻看到结果。
  onShow() {
    this.query()
  },

  onPullDownRefresh() {
    this.query().finally(() => wx.stopPullDownRefresh())
  },

  async query() {
    const cfg = KIND_CONFIG[this.data.kind] || KIND_CONFIG.open
    const token = wx.getStorageSync(cfg.storageKey) || ''
    if (!token) {
      // 凭证在提交时那台设备的 Storage 里；换设备 / 清过缓存就会没有。
      // 给明确指引，不要留一个空页面让人以为是bug。
      this.setData({
        loading: false,
        status: '',
        statusText: '',
        rejectReason: '',
        error: '未在本机找到查询凭证，请在提交申请的设备上打开，或联系管理员查询审核结果。',
      })
      return
    }
    this.setData({ loading: true, error: '' })
    try {
      const r: any = await request('GET', cfg.path, { token })
      if (r.code === 0 && r.data) {
        this.setData({
          status: r.data.status || '',
          statusText: r.data.statusText || '',
          rejectReason: r.data.status === 'rejected' ? (r.data.rejectReason || '') : '',
          loading: false,
        })
      } else {
        this.setData({ statusText: '', rejectReason: '', error: r.msg || '查询失败，请稍后重试', loading: false })
      }
    } catch (err) {
      this.setData({ statusText: '', rejectReason: '', error: '网络异常，请稍后重试', loading: false })
    }
  },

  onRetry() {
    void this.query()
  },

  backMe() {
    // 裸启动落点：独立版 → 企业门户页；平台版 → 门户企业列表（见 utils/entry.ts）
    wx.reLaunch({ url: entryLandingUrl() })
  },
})
