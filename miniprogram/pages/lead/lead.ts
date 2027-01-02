// 访客留资页（pages/lead/lead）：访客主动留下联系方式，企业跟进的入口。
//
// 两条隐私底线：
// 1. consent 必须来自访客对「用于联系」的单独明示勾选（agree），不能用隐私政策的
//    概括同意替代；未勾选时连请求都不发。
// 2. 提交成功下发的 revokeToken 是本机唯一的撤回凭据：只写 Storage，不回显到界面、
//    不塞进埋点；撤回成功立刻清掉，失败则保留以便重试。
import { request } from '../../utils/request'
import { anonymousVisitorId, SESSION_ID, currentSource } from '../../utils/track'
import { entryLandingUrl } from '../../utils/entry'

const REVOKE_KEY = 'wc_lead_revoke_token'
// 撤回凭据必须同时记住「留给了谁」：访客可能给另一位员工或企业管理员留资，
// 那时把旧的成功态摆出来会让他以为留错了人。值形如 staff:7 / admin:101；
// 老版本存的是纯数字员工编号，读取时按 staff:<n> 归一。
const REVOKE_STAFF_KEY = 'wc_lead_revoke_staff'
const PHONE_RE = /^1[3-9]\d{9}$/
// 与后端 internal/handler/lead.go 的 leadMaxName / leadMaxCompany / leadMaxNeed 一致：
// 端上先拦，别让访客填一大段才在提交时被后端拒。
const NAME_MAX = 40
const COMPANY_MAX = 80
const NEED_MAX = 500
// 与后端 statSourceTypes 一致：端上推导可能返回空串，留资必须带合法来源，
// 识别不了就归 unknown，避免整条线索被后端归一逻辑悄悄改写。
const SOURCE_WHITELIST = ['scan', 'share_card', 'search', 'poster', 'company', 'unknown', 'other']

function readRevoke(): { token: string; ownerKey: string } {
  let token = ''
  let ownerKey = ''
  try {
    token = String(wx.getStorageSync(REVOKE_KEY) || '')
    const raw = String(wx.getStorageSync(REVOKE_STAFF_KEY) || '').trim()
    ownerKey = /^\d+$/.test(raw) ? 'staff:' + raw : raw
  } catch {
    // 存储读不了（隐私模式 / 客户端异常）时按「本机没有留资」处理：
    // 这里连 token 都拿不到，本来就给不出撤回入口；不能让留资页因此白屏。
  }
  return { token, ownerKey }
}

// 撤回凭据**必须落盘**：隐私政策承诺「本机保留撤回入口」，只放内存里，
// 访客关掉小程序就再也删不掉自己留下的手机号。
// 写失败时留资本身已经提交成功，不能回头说「提交失败」诱使访客重复提交；
// 但也不能装作已保存——必须让访客当场知道这个入口会丢。
function saveRevoke(token: string, ownerKey: string): boolean {
  try {
    wx.setStorageSync(REVOKE_KEY, token)
    wx.setStorageSync(REVOKE_STAFF_KEY, ownerKey)
    return true
  } catch {
    // 两把写入不是原子的：第一把成功、第二把失败会留下「有 token 无承接方」
    // 的半写入，而 readRevoke 把空承接方当「任意对象」，下一位访客
    // 会被误顶成「你已留过联系方式」。清掉再报失败。
    clearRevoke()
    return false
  }
}

function clearRevoke() {
  try {
    wx.removeStorageSync(REVOKE_KEY)
    wx.removeStorageSync(REVOKE_STAFF_KEY)
  } catch {
    // 后端已经删掉了 PII，本地清不掉不能回滚成「撤回失败」让访客重复删。
    // 残留 token 下次进页面仍会恢复成功态，但那一轮撤回会拿到「链接无效」提示。
  }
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
    // 0124：承接方 staff = 某位员工名片；admin = 企业门户页只发给管理员。
    // 老链接不带 target，按 staff 处理，行为逐字不变。
    target: 'staff',
    staffId: 0,
    companyId: 0,
    // 本机撤回凭据对应的承接方，形如 staff:7 / admin:101，用于换对象时隔离成功态。
    ownerKey: '',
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
    // 0072：对外承诺天数翻成的那句话（「我会尽快联系您」/「我会在 N 天内联系您」）。
    // 表单副标题与成功态标题共用它，避免同一件事在两处写成两种口径。
    promiseText: '我会尽快联系您',
    error: '',
    revoking: false,
  },

  onLoad(options: any) {
    const opts = options || {}
    const target = opts.target === 'admin' ? 'admin' : 'staff'
    const staffId = Number(opts.staffId) || 0
    const companyId = Number(opts.companyId) || 0
    // 两条入口都必须有明确归属，绝不让访客提交一条无主线索：
    //   - admin 凭 companyId 落企业管理员待办（staffId 必须为 0）；
    //   - staff 凭 staffId 落该员工（老链接口径）。
    if (target === 'admin' ? !(companyId > 0 && staffId === 0) : !(staffId > 0)) {
      wx.showToast({ title: '名片信息有误，请从名片进入', icon: 'none' })
      return
    }
    const ownerKey = target === 'admin' ? 'admin:' + companyId : 'staff:' + staffId
    // 承诺天数由名片页透传（留资页只有 staffId，拿不到 home-layout）。
    // 缺失 / 非法 / 越界一律当 0 = 不承诺：宁可只说「尽快」，也不能因为一个
    // 展示参数异常就替企业在访客面前许下一个它没答应的时限。
    const days = Math.floor(Number(opts.promise) || 0)
    const promiseDays = days > 0 ? Math.min(30, days) : 0
    const promiseText = promiseDays > 0 ? `我会在 ${promiseDays} 天内联系您` : '我会尽快联系您'
    // 本机还有未撤回的凭据时直接进成功态：撤回入口必须始终可达。
    // 之前只把 token 读进内存、不切状态，访客关掉小程序再进来看到的是空表单，
    // 撤回按钮不存在——隐私政策却写着「本机保留的撤回入口」，等于承诺没兑现。
    // 只在同一位承接方时这么做：换员工 / 换企业留资要能正常填表。
    const saved = readRevoke()
    const owner = target === 'admin'
      ? { ownerName: '企业管理员', ownerTitle: '' }
      : { ownerName: safeDecode(opts.owner), ownerTitle: safeDecode(opts.title) }
    if (saved.token && (!saved.ownerKey || saved.ownerKey === ownerKey)) {
      this.setData({ target, staffId, companyId, ownerKey, ...owner, promiseText, token: saved.token, done: true, restored: true })
      return
    }
    this.setData({ target, staffId, companyId, ownerKey, ...owner, promiseText })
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
    if (this.data.target === 'admin' ? !(this.data.companyId > 0) : !(this.data.staffId > 0)) {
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
    if (name.length > NAME_MAX) {
      wx.showToast({ title: `姓名最多 ${NAME_MAX} 字`, icon: 'none' })
      return
    }
    if (company.length > COMPANY_MAX) {
      wx.showToast({ title: `来访单位最多 ${COMPANY_MAX} 字`, icon: 'none' })
      return
    }
    if (need.length > NEED_MAX) {
      wx.showToast({ title: `想了解的内容最多 ${NEED_MAX} 字`, icon: 'none' })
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
      const payload: any = this.data.target === 'admin'
        ? { target: 'admin', companyId: this.data.companyId }
        : { target: 'staff', staffId: this.data.staffId }
      const r: any = await request('POST', '/api/lead', {
        ...payload,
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
        const saved = saveRevoke(token, this.data.ownerKey)
        // 留资已成功：成功态照常给，本次会话 token 还在内存，撤回按钮可用。
        // 写盘失败只影响「关掉小程序后还能不能自助删除」，必须当场明说。
        this.setData({ submitting: false, done: true, restored: false, token })
        if (!saved) {
          wx.showModal({
            title: '留资已提交',
            content: '本机未能保存撤回入口。现在仍可点「撤回留资并删除信息」删除；关闭小程序后该入口可能消失，如需删除请联系企业。',
            confirmText: '我知道了',
            showCancel: false,
          })
        }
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
      // 兜底回裸启动落点（独立版企业门户页 / 平台版门户企业列表）：
      // 名片墙已降级为员工内部页，不能再把人送去那里
      fail: () => wx.reLaunch({ url: entryLandingUrl() }),
    })
  },
})
