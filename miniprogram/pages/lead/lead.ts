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
// 撤回凭据必须同时记住「是谁的名片」：访客可能给另一位员工留资，
// 那时把旧的成功态摆出来会让他以为留错了人。
const REVOKE_STAFF_KEY = 'wc_lead_revoke_staff'
const PHONE_RE = /^1[3-9]\d{9}$/
// 与后端 statSourceTypes 一致：端上推导可能返回空串，留资必须带合法来源，
// 识别不了就归 unknown，避免整条线索被后端归一逻辑悄悄改写。
const SOURCE_WHITELIST = ['scan', 'share_card', 'search', 'poster', 'unknown', 'other']

function readRevoke(): { token: string; staffId: number } {
  let token = ''
  let staffId = 0
  try {
    token = String(wx.getStorageSync(REVOKE_KEY) || '')
    staffId = Number(wx.getStorageSync(REVOKE_STAFF_KEY)) || 0
  } catch {}
  return { token, staffId }
}

function saveRevoke(token: string, staffId: number) {
  try {
    wx.setStorageSync(REVOKE_KEY, token)
    wx.setStorageSync(REVOKE_STAFF_KEY, staffId)
  } catch {}
}

function clearRevoke() {
  try {
    wx.removeStorageSync(REVOKE_KEY)
    wx.removeStorageSync(REVOKE_STAFF_KEY)
  } catch {}
}

// 微信对 navigateTo 的 query 是否已解码，各端版本行为不完全一致；
// 这里统一再解一次，解不开就原样用——姓名里出现 % 是极端情况，
// 不该让整页因为一个展示字段崩掉。
function safeDecode(v: any): string {
  if (!v) return ''
  const s = String(v)
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

Page({
  data: {
    staffId: 0,
    // 名片主人姓名 / 职位：只用于「联系方式将发送给谁」这行提示。
    // 缺失时整行不渲染——不为一行展示文案多打一次接口。
    ownerName: '',
    ownerTitle: '',
    name: '',
    phone: '',
    need: '',
    company: '',
    agreed: false,
    submitting: false,
    done: false,
    token: '',
    // restored：成功态是从本机凭据恢复的（而非刚提交），标题据此换口径。
    restored: false,
    error: '',
    revoking: false,
  },

  onLoad(options: any) {
    const staffId = Number(options && options.staffId)
    if (!Number.isFinite(staffId) || staffId <= 0) {
      wx.showToast({ title: '名片信息有误，请从名片进入', icon: 'none' })
      return
    }
    // 本机还有未撤回的凭据时直接进成功态：撤回入口必须始终可达。
    // 之前只把 token 读进内存、不切状态，访客关掉小程序再进来看到的是空表单，
    // 撤回按钮不存在——隐私政策却写着「本机保留的撤回入口」，等于承诺没兑现。
    // 只在同一位名片主人时这么做：换人留资要能正常填表。
    const saved = readRevoke()
    const owner = {
      ownerName: safeDecode(options && options.owner),
      ownerTitle: safeDecode(options && options.title),
    }
    if (saved.token && (!saved.staffId || saved.staffId === staffId)) {
      this.setData({ staffId, ...owner, token: saved.token, done: true, restored: true })
      return
    }
    this.setData({ staffId, ...owner })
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
        saveRevoke(token, this.data.staffId)
        this.setData({ submitting: false, done: true, restored: false, token })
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
            clearRevoke()
            this.setData({
              revoking: false,
              done: false,
              restored: false,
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
