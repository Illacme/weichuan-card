import { request, apiBaseUrl, assetUrl } from '../../../utils/request'
import { ensurePrivacy } from '../../../utils/privacy'
import { onImgFail } from '../../../utils/thumb'
import { loadAuditTemplate, requestAuditSubscribe } from '../../../utils/subscribe'

Page({
  data: {
    form: { avatar: '', name: '', title: '', phone: '', phone2: '', landline: '', email: '' },
    // 载入时的原值快照：提交前据此 diff，没改任何东西就不许提交——
    // 全量 PUT 会原样打包所有字段，旧实现会生成一条「看起来什么都变了」
    // 的申请（快照里头像还是当前头像，审核端显示「已更换」实际没换），
    // 给管理员添噪音单。
    orig: null as any,
    // 头像预览加载失败的地址：WXML 用 `form.avatar && avatarFail !== form.avatar` 判断，
    // 失败时占位文案改成「加载失败」而不是「未设置」（见 utils/thumb.ts onImgFail）。
    // 记 URL 而不是布尔标记：重新选一张图后地址变了，预览自动恢复。
    avatarFail: '',
    // 备用手机号输入框是否展开：回填到已有 phone2 时自动展开（见 loadMe），
    // 之后由「手机」行右侧「+ 备用手机号」按钮切换
    showPhone2: false,
    loading: true,
    // 有待审修改申请时为 true：页面展示「审核中」标签（需求 B9）。
    // 审核期对外仍显示旧信息——后端仅在超管 approve 时写回。
    pendingModify: false,
    // 微信隐私授权弹窗是否显示（由 ensurePrivacy 控制）
    privacyVisible: false,
  },
  onLoad() {
    this.loadMe()
    // 预取「审核结果通知」模板 ID：点击提交时要在同步栈里调
    // wx.requestSubscribeMessage，来不及现取（详见 utils/subscribe.ts）
    loadAuditTemplate()
  },
  async loadMe() {
    const r = await request('GET', '/api/employee/me')
    if (r.code === 401) {
      wx.redirectTo({ url: '/pages/employee/login/login' })
      return
    }
    if (r.data) {
      // 头像为后端相对路径，端上拼绝对——<image src> 不认相对路径，
      // 直接绑会是裂图（「我的」页一直是这么处理的，本页曾漏）
      const data = r.data as any
      data.avatar = assetUrl(data.avatar)
      this.setData({
        form: data,
        orig: JSON.parse(JSON.stringify(data)),
        loading: false,
        pendingModify: !!r.pendingModify,
        // 已有备用号就展开，避免「存了值却看不到输入框」的困惑
        showPhone2: !!data.phone2,
      })
    } else {
      this.setData({ loading: false })
    }
  },
  // 「+ 备用手机号」/「×」：展开或收起第二个手机号输入框。
  // 收起时顺手清空已填内容——否则用户会以为「没显示就是没提交」，留下暗数据
  togglePhone2() {
    const show = !this.data.showPhone2
    const form = this.data.form as any
    if (!show) form.phone2 = ''
    this.setData({ showPhone2: show, form })
  },
  // 头像预览加载失败：记下失败的地址，WXML 据此换成「加载失败」占位（见 utils/thumb.ts）
  onImgFail,
  onInput(e: any) {
    const field = e.currentTarget.dataset.field
    const form = this.data.form as any
    form[field] = e.detail.value
    this.setData({ form })
  },
  // 选图并上传头像（沿用 PC 端 UploadField 思路：调后端上传接口拿回 URL）
  //
  // chooseMedia 是微信隐私接口：调用前须取得用户对隐私政策的同意，
  // 未同意则不打开选图器（用户不同意就不能采集照片，直接放弃本次操作）。
  async chooseAvatar() {
    if (!(await ensurePrivacy(this))) {
      wx.showToast({ title: '需同意隐私政策才能使用', icon: 'none' })
      return
    }
    const that = this
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      success(res: any) {
        const filePath = res.tempFiles[0].tempFilePath
        wx.showLoading({ title: '上传中' })
        wx.uploadFile({
          url: apiBaseUrl() + '/api/employee/upload',
          filePath,
          name: 'file',
          header: { Authorization: 'Bearer ' + (wx.getStorageSync('empToken') || '') },
          success(r: any) {
            wx.hideLoading()
            let body: any = {}
            try {
              body = JSON.parse(r.data)
            } catch {
              // 网关 502 / 反代返回 HTML 时响应体不是 JSON：先兜住再提示。
              // 让 JSON.parse 的异常冒泡出 success 回调，用户只会看到卡住的
              // 「上传中」——不知道发生了什么，也不知道能不能重试
              wx.showToast({ title: '上传失败', icon: 'none' })
              return
            }
            if (body.code === 0 && body.data && body.data.urls && body.data.urls.length) {
              const form = that.data.form as any
              form.avatar = assetUrl(body.data.urls[0])
              that.setData({ form })
              wx.showToast({ title: '上传成功' })
            } else {
              wx.showToast({ title: body.msg || '上传失败', icon: 'none' })
            }
          },
          fail() {
            wx.hideLoading()
            wx.showToast({ title: '上传失败', icon: 'none' })
          },
        })
      },
    })
  },
  async onSubmit() {
    // 没改任何东西就不发请求：后端也会兜底拒绝（快照只收真正变更的字段），
    // 但让用户在本地就看到「没有修改」，比提交后再弹错误提示体验好。
    // orig 是 loadMe 时的原值；avatar 两边都经 assetUrl 拼过，字符串可比。
    const orig = (this.data.orig || {}) as any
    const form = this.data.form as any
    const FIELDS = ['avatar', 'name', 'title', 'phone', 'phone2', 'landline', 'email']
    const changed = FIELDS.some((f) => (form[f] || '') !== (orig[f] || ''))
    if (!changed) {
      wx.showToast({ title: '没有修改任何内容', icon: 'none' })
      return
    }
    // 订阅「审核结果通知」：审核在 PC 后台做，员工当时不在小程序里，
    // 不订阅就永远不知道自己通过没通过。必须在第一个 await 之前调
    //（微信要求由用户手势同步触发）；不同意也不影响提交。
    requestAuditSubscribe()
    const r = await request('PUT', '/api/employee/me', form)
    if (r.code === 0) {
      // 本地立即置位：后端此时只落待审申请，再次进入本页时由 loadMe 回读同样为 true
      this.setData({ pendingModify: true })
      wx.showToast({ title: '已提交，等待审核' })
    } else {
      wx.showToast({ title: r.msg || '提交失败', icon: 'none' })
    }
  },
})
