// 访客留资页（pages/lead/lead）：访客主动留下联系方式，企业跟进的入口。
//
// 两条隐私底线：
// 1. consent 必须来自访客对「用于联系」的单独明示勾选（agree），不能用隐私政策的
//    概括同意替代；未勾选时连请求都不发。
// 2. 提交成功下发的 revokeToken 是本机唯一的撤回凭据：只写 Storage，不回显到界面、
//    不塞进埋点；撤回成功立刻清掉，失败则保留以便重试。
import { request } from '../../utils/request'
import { anonymousVisitorId, SESSION_ID, currentSource } from '../../utils/track'

const REVOKE_KEY = 'wc_lead_revoke_token'
const PHONE_RE = /^1[3-9]\d{9}$/
// 与后端 statSourceTypes 一致：端上推导可能返回空串，留资必须带合法来源，
// 识别不了就归 unknown，避免整条线索被后端归一逻辑悄悄改写。
const SOURCE_WHITELIST = ['scan', 'share_card', 'search', 'poster', 'unknown', 'other']

Page({
  data: {
    staffId: 0,
    name: '',
    phone: '',
    need: '',
    company: '',
    agreed: false,
    submitting: false,
    done: false,
    token: '',
    error: '',
    revoking: false,
  },

  onLoad(options: any) {
    const staffId = Number(options && options.staffId)
    if (!Number.isFinite(staffId) || staffId <= 0) {
      wx.showToast({ title: '名片信息有误，请从名片进入', icon: 'none' })
      return
    }
    // 本机已有撤回凭据时直接可读：提交成功页与重新进入本页都能撤回。
    let token = ''
    try {
      token = String(wx.getStorageSync(REVOKE_KEY) || '')
    } catch {}
    this.setData({ staffId, token })
  },

  onInput(e: any) {
    const field = e.currentTarget.dataset.field
    if (!field) return
    this.setData({ [field]: e.detail.value })
  },

  // 独立的同意勾选：与隐私政策的「概括同意」分开，驱动两态视觉。
  toggleAgree() {
    this.setData({ agreed: !this.data.agreed })
  },

  goPrivacy() {
    wx.navigateTo({ url: '/pages/privacy/privacy' })
  },

  async onSubmit() {
    if (this.data.submitting || this.data.done) return
    if (!this.data.staffId) {
      wx.showToast({ title: '名片信息有误，请从名片进入', icon: 'none' })
      return
    }
    const name = (this.data.name || '').trim()
    const phone = (this.data.phone || '').trim()
    const need = (this.data.need || '').trim()
    const company = (this.data.company || '').trim()

    if (!name || !phone || !need) {
      wx.showToast({ title: '请填写姓名、手机号和想了解的内容', icon: 'none' })
      return
    }
    if (!PHONE_RE.test(phone)) {
      wx.showToast({ title: '手机号格式不正确', icon: 'none' })
      return
    }
    if (!this.data.agreed) {
      wx.showToast({ title: '请先同意将信息用于联系', icon: 'none' })
      return
    }

    this.setData({ submitting: true, error: '' })
    const src = currentSource()
    const source = SOURCE_WHITELIST.indexOf(src) >= 0 ? src : 'unknown'
    try {
      const r: any = await request('POST', '/api/lead', {
        staffId: this.data.staffId,
        name,
        phone,
        need,
        company,
        source,
        visitor: anonymousVisitorId(),
        sessionId: SESSION_ID,
        consent: true,
      })
      if (r && r.code === 0 && r.data && r.data.revokeToken) {
        const token = String(r.data.revokeToken)
        try {
          wx.setStorageSync(REVOKE_KEY, token)
        } catch {}
        this.setData({ submitting: false, done: true, token })
      } else {
        const msg = (r && r.msg) || '提交失败，请稍后再试'
        this.setData({ submitting: false, error: msg })
        wx.showToast({ title: msg, icon: 'none' })
      }
    } catch {
      this.setData({ submitting: false, error: '网络异常，请稍后再试' })
      wx.showToast({ title: '网络异常，请稍后再试', icon: 'none' })
    }
  },

  async onRevoke() {
    if (this.data.revoking) return
    const token = this.data.token
    if (!token) {
      wx.showToast({ title: '没有可撤回的留资', icon: 'none' })
      return
    }
    wx.showModal({
      title: '撤回留资',
      content: '撤回后立即删除你留下的姓名、手机号、来访单位与需求描述，此操作不可恢复。',
      confirmText: '确认撤回',
      cancelText: '暂不撤回',
      success: async (res: any) => {
        if (!res.confirm || this.data.revoking) return
        this.setData({ revoking: true })
        try {
          const r: any = await request('DELETE', '/api/lead', { token })
          if (r && r.code === 0) {
            try {
              wx.removeStorageSync(REVOKE_KEY)
            } catch {}
            this.setData({
              revoking: false,
              done: false,
              token: '',
              name: '',
              phone: '',
              need: '',
              company: '',
              agreed: false,
              error: '',
            })
            wx.showToast({ title: '留资信息已删除', icon: 'none' })
          } else {
            this.setData({ revoking: false }) // 失败保留 token，可重试
            wx.showToast({ title: (r && r.msg) || '撤回失败，请稍后再试', icon: 'none' })
          }
        } catch {
          this.setData({ revoking: false })
          wx.showToast({ title: '网络异常，请稍后再试', icon: 'none' })
        }
      },
    })
  },

  backCard() {
    wx.navigateBack({
      fail: () => wx.reLaunch({ url: '/pages/team/team' }),
    })
  },
})
