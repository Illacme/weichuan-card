// 小程序端「企业管理 → 企业信息」关键字段快改。
//
// 露出：企业 LOGO（选图 + 管理员鉴权上传）、全称 / 简称 / 电话 / 地址，以及公司简介与封面。
// 首页背景图与压暗已迁到「页面样式」页；视频、展示档位等高输入或归属于别的设置页的配置留 PC。
//
// 后端两个 PUT 都是**全字段覆盖**：
//   - company-info：logo 走本页上传/移除，未改动时必须原样回传，否则改个电话就把 LOGO 清空；
//     companyNameScale 归「小程序设置 → 名片页面样式」管，后端只在显式提交时写，
//     这里绝不补默认值，否则会把客户选好的展示档位静默冲掉。
//   - company-profile：11 个视频 / 封面字段同样不露出但必须原样回传，
//     否则改一句简介就把客户配好的视频号、封面、自动播放全清空；
//     introFontScale 归样式页管，同样绝不提交。
// 所以流程固定为「GET 全量 → 露出关键字段 → 其余原样回传」。
import { adminRequest, hasAdminToken } from '../../../utils/adminRequest'
import { pickAdminImages } from '../../../utils/adminImage'
import { LOGIN_PAGE } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'
import { assetUrl } from '../../../utils/request'
import { onImgFail } from '../../../utils/thumb'
import { clearUnsavedAlert, syncUnsavedAlert } from '../../../utils/unsavedGuard'

const EDITABLE = ['fullName', 'shortName', 'tel', 'address']
const FORM_COMPARE = EDITABLE.concat(['logo'])
const PROFILE_COMPARE = ['introText', 'cover']
// 简介页不露出，但 PUT 会覆盖的字段：原样回传，一个都不能漏。
// cover 已在页面露出（首页封面 / 占位图），但仍在本清单里，保证不漏传。
const PROFILE_PASSTHROUGH = [
  'videoSource', 'videoChannelId', 'videoChannelPlayMode', 'videoFeedId',
  'videoFeedToken', 'videoVid', 'videoUrl', 'videoFallbackUrl',
  'videoBackupUrl', 'videoAutoplay', 'cover',
]
const BOOL_FIELDS = ['videoFallbackUrl', 'videoAutoplay']
const INTRO_MAX = 500

function blankForm(): any {
  return { fullName: '', shortName: '', tel: '', address: '', logo: '' }
}

function blankProfile(): any {
  const p: any = { introText: '' }
  PROFILE_PASSTHROUGH.forEach((k) => {
    p[k] = BOOL_FIELDS.indexOf(k) >= 0 ? false : ''
  })
  return p
}

const guard = latestGuard()

// 从后端拉回的初值快照：只比对本页露出的可编辑字段，改回原值自动解除返回拦截。
let formInitial = ''
let profileInitial = ''

function snapshot(obj: any, fields: string[]): string {
  const out: any = {}
  fields.forEach((k) => {
    out[k] = obj && obj[k] != null ? obj[k] : ''
  })
  return JSON.stringify(out)
}

Page({
  data: {
    ready: false,
    section: 'info', // info | intro：两个标签互斥呈现，同屏只有一个保存动作
    form: blankForm(),
    profile: blankProfile(),
    logoUrl: '',
    logoFail: '',
    logoUploading: false,
    coverUrl: '',
    coverFail: '',
    coverUploading: false,
    introMax: INTRO_MAX,
    loading: true,
    saving: false,
    introSaving: false,
    error: '',
  },

  onImgFail,

  onShow() {
    if (!hasAdminToken()) {
      wx.redirectTo({ url: LOGIN_PAGE })
      return
    }
    this.setData({ ready: true })
    void this.load()
  },

  onUnload() {
    clearUnsavedAlert()
    guard.cancel()
  },

  syncLeaveAlert() {
    const dirty =
      snapshot(this.data.form, FORM_COMPARE) !== formInitial ||
      snapshot(this.data.profile, PROFILE_COMPARE) !== profileInitial
    syncUnsavedAlert(dirty)
  },

  onPullDownRefresh() {
    void this.load().finally(() => wx.stopPullDownRefresh())
  },

  onRetry() {
    void this.load()
  },

  async load() {
    const sig = guard.next()
    this.setData({ loading: true, error: '' })
    try {
      const r = await adminRequest('GET', '/api/admin/company-info', undefined, sig)
      if (!guard.isCurrent(sig)) return
      if (r.code === 401) {
        clearUnsavedAlert()
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        this.setData({ error: r.msg || '加载失败' })
        return
      }
      const d = (r as any).data || {}
      const form = blankForm()
      Object.keys(form).forEach((k) => {
        form[k] = d[k] == null ? '' : d[k]
      })
      const logoUrl = assetUrl(form.logo)

      const pr = await adminRequest('GET', '/api/admin/company-profile', undefined, sig)
      if (!guard.isCurrent(sig)) return
      if (pr.code === 401) {
        clearUnsavedAlert()
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (pr.code !== 0) {
        this.setData({ error: pr.msg || '加载简介失败', form })
        return
      }
      const pd = (pr as any).data || {}
      const profile = blankProfile()
      profile.introText = pd.introText == null ? '' : pd.introText
      PROFILE_PASSTHROUGH.forEach((k) => {
        if (pd[k] != null) profile[k] = pd[k]
      })
      this.setData({
        form, profile, logoUrl, logoFail: '',
        coverUrl: assetUrl(profile.cover), coverFail: '',
      })
      formInitial = snapshot(form, FORM_COMPARE)
      profileInitial = snapshot(profile, PROFILE_COMPARE)
      this.syncLeaveAlert()
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      this.setData({ error: '网络异常，请下拉刷新重试' })
    } finally {
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false })
    }
  },

  onSectionChange(e: any) {
    const section = e.currentTarget.dataset.section
    if (section !== 'info' && section !== 'intro') return
    this.setData({ section })
  },

  onInput(e: any) {
    const field = e.currentTarget.dataset.field
    if (EDITABLE.indexOf(field) < 0) return
    this.setData({ form: { ...this.data.form, [field]: e.detail.value } })
    this.syncLeaveAlert()
  },

  onIntroInput(e: any) {
    const value = String(e.detail.value || '')
    const introText = value.length > INTRO_MAX ? value.slice(0, INTRO_MAX) : value
    this.setData({ profile: { ...this.data.profile, introText } })
    this.syncLeaveAlert()
  },

  async onIntroSave() {
    if (this.data.introSaving || this.data.loading) return
    const current = this.data.profile
    const body: any = { introText: String(current.introText || '').slice(0, INTRO_MAX) }
    PROFILE_PASSTHROUGH.forEach((k) => {
      const v = current[k]
      if (BOOL_FIELDS.indexOf(k) >= 0) body[k] = v === true
      else body[k] = v == null ? '' : String(v)
    })
    this.setData({ introSaving: true })
    try {
      // 写操作不接 signal：取消点击不等于撤销后端动作。
      const r = await adminRequest('PUT', '/api/admin/company-profile', body)
      if (r.code === 401) {
        clearUnsavedAlert()
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '保存失败', icon: 'none' })
        return
      }
      clearUnsavedAlert()
      wx.showToast({ title: '已保存', icon: 'success' })
      void this.load()
    } catch {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    } finally {
      this.setData({ introSaving: false })
    }
  },

  onChooseLogo() {
    void this.pickImage('logo')
  },

  onChooseCover() {
    void this.pickImage('cover')
  },

  async pickImage(kind: 'logo' | 'cover') {
    const flag = kind === 'logo' ? 'logoUploading' : 'coverUploading'
    if (this.data[flag]) return
    this.setData({ [flag]: true })
    try {
      const r = await pickAdminImages(1)
      if (r.canceled) return
      if (r.loginExpired) {
        clearUnsavedAlert()
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (!r.ok) {
        wx.showToast({ title: r.msg || '上传失败', icon: 'none' })
        return
      }
      const url = r.urls[0]
      if (kind === 'logo') {
        this.setData({
          form: { ...this.data.form, logo: url },
          logoUrl: assetUrl(url), logoFail: '',
        })
        wx.showToast({ title: '已选择 LOGO，点保存生效', icon: 'none' })
      } else {
        this.setData({
          profile: { ...this.data.profile, cover: url },
          coverUrl: assetUrl(url), coverFail: '',
        })
        wx.showToast({ title: '已选择封面图，点保存简介生效', icon: 'none' })
      }
      this.syncLeaveAlert()
    } finally {
      this.setData({ [flag]: false })
    }
  },

  onClearLogo() {
    this.setData({
      form: { ...this.data.form, logo: '' },
      logoUrl: '',
      logoFail: '',
    })
    this.syncLeaveAlert()
    wx.showToast({ title: '已移除 LOGO，点保存生效', icon: 'none' })
  },

  async onSave() {
    if (this.data.saving || this.data.loading) return
    const form = this.data.form
    if (!String(form.fullName || '').trim()) {
      wx.showToast({ title: '公司全称不能为空', icon: 'none' })
      return
    }
    this.setData({ saving: true })
    try {
      // 写操作不接 signal：取消点击不等于撤销后端动作。
      const r = await adminRequest('PUT', '/api/admin/company-info', {
        fullName: String(form.fullName).trim(),
        shortName: String(form.shortName || ''),
        tel: String(form.tel || ''),
        address: String(form.address || ''),
        logo: String(form.logo || ''),
      })
      if (r.code === 401) {
        clearUnsavedAlert()
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '保存失败', icon: 'none' })
        return
      }
      clearUnsavedAlert()
      wx.showToast({ title: '已保存', icon: 'success' })
      void this.load()
    } catch {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    } finally {
      this.setData({ saving: false })
    }
  },
})
