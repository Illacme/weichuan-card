import { request } from '../../../utils/request'
import { getOpenid } from '../../../utils/wechat'
import {
  loadAuditTemplate,
  requestAuditSubscribe,
  getSubscribeSnapshot,
  classifySubscribeFailure,
  subscribeGuideContent,
  openAuditTemplateSetting,
  restoredTitle,
  type AdminTodoSubscribeResult,
  type SubscribeFailDetail,
} from '../../../utils/subscribe'

// 访客自助注册企业名片（仅平台级小程序可达；入口由后台 mp_register_enabled 控制）。
//
// 与 apply/open（申请加入已有企业）严格分开：这里创建的是一家全新企业，
// 不归属任何现有租户——所以提交请求刻意**不带 companyId**（request 层的租户白名单
// 也不含本路径），后端不按粘滞租户归属。
//
// 提交后两种结果（访客侧文案不解释规则来源，只说结果与下一步）：
//   - 自动开通：直接建企业 + 管理员（申请人自设账号密码）+ 试用授权，autoApproved=true，
//     申请人立即可用自己设的账号密码登录后台定制名片；
//   - 人工审核：落 pending 队列，autoApproved=false，等平台超管审核。
//
// 隐私合规：表单采集企业联系人姓名 / 手机属个人信息，必须主动勾选同意才提交（PIPL
// 告知—同意）。提交时预取「审核结果通知」模板并在手势栈里请求订阅，开通/驳回后能收到通知。
//
// 页面顶部权益卡：读公开配置 /api/company-register/config 的 autoApprove——
// 当前为自动开通时向访客展示「免审资格 + 三个月门户推荐权益」；读取失败 / 非自动开通
// 按普通注册页展示，不向访客解释规则来自哪里，也不打断填写。

interface RegisterResult {
  code: number
  msg?: string
  companyId?: number
  autoApproved?: boolean
}

// 后端 auth.HashPassword 走 bcrypt，上限 72 字节（不是 72 个字符：中文一个字占 3 字节）。
// 小程序不保证有 TextEncoder，按 UTF-8 码点逐字累加最稳。
function utf8Bytes(s: string): number {
  let n = 0
  for (const ch of s) {
    const c = ch.codePointAt(0) || 0
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4
  }
  return n
}

Page({
  data: {
    form: {
      companyName: '',
      shortName: '',
      contactName: '',
      phone: '',
      adminUsername: '',
      adminPassword: '',
    },
    agreed: false,
    saving: false,
    submitted: false,
    // 当前是否为自动开通：只用于决定是否向访客展示免审 + 三个月门户推荐权益卡
    autoApprove: false,
    // 自动开通 or 待审核，决定成功页文案
    autoApproved: false,
    companyId: 0,
    // 提交时服务端签发的进度查询凭证：审核结果是一次性订阅，没同意 / 没额度 /
    // 关了通知都可能收不到。这是不依赖通知的第二条路。
    // Storage key 刻意与「申请加入已有企业」（applyProgressToken）分开：
    // 同一台设备可能既申请加入又自助注册，共用会被后提交的凭证覆盖，
    // 用户点「查进度」查到的是另一条链路的状态。
    progressToken: '',
    progressText: '',
    progressReason: '',
    progressError: '',
    progressLoading: false,
  },
  onLoad() {
    // 审核结果通知模板：提交时要在同步栈里调 requestSubscribeMessage，来不及现取。
    loadAuditTemplate(0)
    // 上次提交留下的凭证：退出再进来仍能查进度，不必重新填一遍表单
    this.setData({ progressToken: wx.getStorageSync('companyRegisterProgressToken') || '' })
    void this.loadRegisterConfig()
  },
  // 读公开配置决定是否展示权益卡（自动开通状态）。no-store 端点，每次进入页面取真实值；
  // 失败静默保持不展示——权益卡只是加分项，缺失不影响注册主流程，也不提示错误。
  async loadRegisterConfig() {
    try {
      const r = await request<{ code?: number; autoApprove?: boolean }>('GET', '/api/company-register/config')
      if (r && r.code === 0) {
        this.setData({ autoApprove: r.autoApprove === true })
      }
    } catch {
      // 静默：按普通注册页展示
    }
  },
  onInput(e: any) {
    const field = e.currentTarget.dataset.field
    const form = this.data.form as any
    form[field] = e.detail.value
    this.setData({ form })
  },
  toggleAgree() {
    this.setData({ agreed: !this.data.agreed })
  },
  goPrivacy() {
    wx.navigateTo({ url: '/pages/privacy/privacy' })
  },
  async onSubmit() {
    const f = this.data.form
    // 必填校验：企业名 / 联系人 / 手机 / 管理员账号 / 密码。
    // 指明第一个缺失字段，别用「请填完整必填项」逼用户逐格找。
    const missing = !f.companyName.trim() ? '企业名称'
      : !f.contactName.trim() ? '联系人'
      : !f.phone.trim() ? '手机号'
      : !f.adminUsername.trim() ? '管理员账号'
      : !f.adminPassword ? '管理员密码'
      : ''
    if (missing) {
      wx.showToast({ title: `请填写必填项：${missing}`, icon: 'none' })
      return
    }
    // 管理员账号格式与后端一致（字母数字下划线连字符），端上先拦一道省一次往返。
    if (!/^[A-Za-z0-9_-]{3,32}$/.test(f.adminUsername.trim())) {
      wx.showToast({ title: '管理员账号需 3-32 位字母数字下划线连字符', icon: 'none' })
      return
    }
    if (utf8Bytes(f.adminPassword) > 72) {
      wx.showToast({ title: '管理员密码过长（最多 72 字节），请缩短', icon: 'none' })
      return
    }
    // 表单级明示同意：后端拿不到「用户是否真的勾了」，必须在端上拦。
    if (!this.data.agreed) {
      wx.showToast({ title: '请先阅读并同意隐私政策', icon: 'none' })
      return
    }
    this.setData({ saving: true })
    // 订阅审核结果：必须在第一个 await 之前（微信要求由用户手势同步触发）；
    // 不同意也不影响提交。回调先记下来，提交成功后才决定是否引导——
    // 订阅结果可能比提交响应先到，直接在这里弹窗会把用户正在填的流程打断。
    const subHolder: { current: { result: AdminTodoSubscribeResult; detail?: SubscribeFailDetail } | null } = { current: null }
    requestAuditSubscribe((result, detail) => { subHolder.current = { result, detail } }, 0)
    const openid = await getOpenid().catch(() => '')
    try {
      const r = await request<RegisterResult>('POST', '/api/company-register/apply', {
        companyName: f.companyName.trim(),
        shortName: f.shortName.trim(),
        contactName: f.contactName.trim(),
        phone: f.phone.trim(),
        adminUsername: f.adminUsername.trim(),
        adminPassword: f.adminPassword,
        openid,
        agreed: true,
      })
      if (r.code === 0) {
        const token = (r as any).queryToken || ''
        if (token) wx.setStorageSync('companyRegisterProgressToken', token)
        this.setData({
          submitted: true,
          autoApproved: r.autoApproved === true,
          companyId: r.companyId || 0,
          progressToken: token,
          progressError: '',
        })
        // 自动开通当场就知道结果，不需要订阅引导；只有进审核队列才需要兜底
        if (r.autoApproved !== true && subHolder.current) {
          void this.guideAuditSubscribe(subHolder.current.result, subHolder.current.detail)
        }
      } else {
        wx.showToast({ title: r.msg || '提交失败', icon: 'none' })
      }
    } catch {
      // 网络异常 / 网关不可达时 request 会 reject：不兜住就是按钮空转、用户以为没点上
      wx.showToast({ title: '网络异常，请稍后重试', icon: 'none' })
    } finally {
      this.setData({ saving: false })
    }
  },
  // 订阅没攒到额度时不能让用户回家干等：企业没配模板就说"用进度查询"，
  // 微信里关了总开关 / 模板长期不接收，就复用统一诊断与设置页引导。
  async guideAuditSubscribe(
    result: AdminTodoSubscribeResult,
    detail?: SubscribeFailDetail
  ) {
    if (result === 'accept') return
    const detailWithReason = detail || (result === 'unavailable' ? { reason: 'failed' as const } : undefined)
    if (detailWithReason?.reason === 'no-template') {
      wx.showToast({ title: '未开通结果通知，可点下方查询进度', icon: 'none' })
      return
    }
    const snapshot = await getSubscribeSnapshot('audit', 0)
    const failure = classifySubscribeFailure(detailWithReason, snapshot)
    if (failure !== 'main-off' && failure !== 'template-off') return
    const cause = failure === 'main-off' ? 'main' : 'template'
    wx.showModal({
      title: '审核结果通知收不到',
      content: subscribeGuideContent('audit', '重新接收', cause),
      confirmText: '去设置',
      success: (res: any) => {
        if (!res.confirm) return
        void openAuditTemplateSetting(0).then(async () => {
          const after = await getSubscribeSnapshot('audit', 0)
          wx.showToast({ title: restoredTitle('audit', '重新接收', after), icon: 'none' })
        })
      },
    })
  },
  // 成功页主动查进度：一次性订阅可能没同意 / 没额度 / 被系统折叠，
  // 没有这条兜底，申请人提交后除了干等没有任何确认手段。
  async onQueryProgress() {
    const token = this.data.progressToken
    if (!token) {
      wx.showToast({ title: '查询凭证已失效，请重新提交申请', icon: 'none' })
      return
    }
    this.setData({ progressLoading: true, progressError: '' })
    try {
      const r: any = await request('GET', '/api/company-register/progress', { token })
      if (r.code === 0 && r.data) {
        this.setData({
          progressText: r.data.statusText || '',
          progressReason: r.data.status === 'rejected' ? (r.data.rejectReason || '') : '',
        })
      } else {
        this.setData({ progressText: '', progressReason: '', progressError: r.msg || '查询失败，请稍后重试' })
      }
    } catch {
      this.setData({ progressText: '', progressReason: '', progressError: '网络异常，请稍后重试' })
    } finally {
      this.setData({ progressLoading: false })
    }
  },
  backMe() {
    wx.navigateBack({
      delta: 1,
      fail: () => wx.reLaunch({ url: '/pages/employee/me/me' }),
    })
  },
  // 自动开通：去管理员登录页，用自己设的账号密码登录；人工审核：回「我的」等通知。
  goLogin() {
    wx.navigateTo({ url: '/pages/admin/login/login' })
  },
})
