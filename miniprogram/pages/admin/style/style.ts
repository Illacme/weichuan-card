// 小程序端「企业管理 → 页面样式」高级展示设置扩展位。
//
// 首版承载「首页背景图 + 背景压暗」，从企业信息页迁出：企业信息只管身份与
// 简介，首页视觉底图归样式页，后续高级样式项也统一在这里扩展。
//
// 后端 PUT /api/admin/home-layout 是全字段指针覆盖：端上只改背景与遮罩时
// 必须只提交 {bgImage, bgMask}，绝不补 order / styleId / companyNameScale /
// introFontScale 等 PC 配置，否则手机换张背景就把电脑端调好的风格冲掉。
import { adminRequest, hasAdminToken } from '../../../utils/adminRequest'
import { pickAdminImages } from '../../../utils/adminImage'
import { LOGIN_PAGE } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'
import { assetUrl } from '../../../utils/request'
import { onImgFail } from '../../../utils/thumb'
import { clearUnsavedAlert, syncUnsavedAlert } from '../../../utils/unsavedGuard'

const guard = latestGuard()

Page({
  data: {
    ready: false,
    bgImage: '',
    bgUrl: '',
    bgFail: '',
    bgUploading: false,
    bgMask: 0,
    bgInitial: { image: '', mask: 0 },
    loading: true,
    saving: false,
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

  // 与 bgInitial 快照比对：改回原值自动解除拦截，不留「明明没改却拦返回」的误伤。
  syncLeaveAlert() {
    const init = this.data.bgInitial
    syncUnsavedAlert(this.data.bgImage !== init.image || this.data.bgMask !== init.mask)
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
      const r = await adminRequest('GET', '/api/admin/home-layout', undefined, sig)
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
      const bgImage = d.bgImage == null ? '' : d.bgImage
      const bgMask = Number(d.bgMask) || 0
      this.setData({
        bgImage,
        bgUrl: assetUrl(bgImage),
        bgFail: '',
        bgMask,
        bgInitial: { image: bgImage, mask: bgMask },
      })
      this.syncLeaveAlert()
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      this.setData({ error: '网络异常，请下拉刷新重试' })
    } finally {
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false })
    }
  },

  onChooseBg() {
    void this.pickBg()
  },

  async pickBg() {
    if (this.data.bgUploading) return
    this.setData({ bgUploading: true })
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
      this.setData({ bgImage: url, bgUrl: assetUrl(url), bgFail: '' })
      this.syncLeaveAlert()
      wx.showToast({ title: '已选择背景图，点保存生效', icon: 'none' })
    } finally {
      this.setData({ bgUploading: false })
    }
  },

  onClearBg() {
    this.setData({ bgImage: '', bgUrl: '', bgFail: '' })
    this.syncLeaveAlert()
    wx.showToast({ title: '已移除背景图，点保存生效', icon: 'none' })
  },

  onBgMaskChange(e: any) {
    this.setData({ bgMask: Number(e.detail && e.detail.value) || 0 })
    this.syncLeaveAlert()
  },

  async onSave() {
    if (this.data.saving || this.data.loading) return
    const init = this.data.bgInitial
    if (this.data.bgImage === init.image && this.data.bgMask === init.mask) {
      wx.showToast({ title: '没有需要保存的改动', icon: 'none' })
      return
    }
    this.setData({ saving: true })
    try {
      // 写操作不接 signal：取消点击不等于撤销后端动作。
      const r = await adminRequest('PUT', '/api/admin/home-layout', {
        bgImage: String(this.data.bgImage || ''),
        bgMask: Number(this.data.bgMask) || 0,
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
