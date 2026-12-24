// 独立企业名片页（企业码的线下落地页）。
//
// 与员工名片码的边界：
//   · 员工名片码（staffId=N）落 pages/index/index，展示「某个人是谁 + 他的联系方式」；
//   · 企业码（companyId=N&from=company）落本页，展示「这家企业是谁 + 简介/电话/地址」，
//     再由访客自己选择某位员工的名片。两张码在微信里扫出来必须是两种截然不同的画面，
//     不能都落到默认员工名片或名片墙——那样线下分发的意义就没了。
//
// 数据只打一趟 /api/team：后端在同一响应里下发 company（含 tel/address/introText）
// 与首屏员工名单，一次往返画完，不多发一个请求。刻意不读 entry.mode：
// 企业后台配了「默认进入某位员工名片」只影响小程序裸启动（名片墙），
// 不影响企业码落点，否则企业码又会被改道成员工名片。
//
// 来源归因：进入员工名片 / 查看全部时一路透传 from=company，
// 让访客后续在任一员工名片上的 visit 仍归入「企业码」渠道。
import { request, assetUrl } from '../../utils/request'
import { thumbnailURL, onThumbError, onImgFail } from '../../utils/thumb'
import { FALLBACK_BRAND, applyBrandTitle, startupBrandName } from '../../utils/brand'
import { mapTeamList, teamParams } from '../../utils/team'
import { setCompanyId } from '../../utils/tenant'
import { bindTheme } from '../../utils/theme'
import { latestGuard, isSuperseded } from '../../utils/latest'
import { apiDiagLines } from '../../utils/diag'

function setNavTitle(title: string) {
  try {
    wx.setNavigationBarTitle({ title })
  } catch {
    // 标题是装饰，失败不能影响主流程
  }
}

function stackLength(): number {
  try {
    if (typeof getCurrentPages !== 'function') return 1
    const pages = getCurrentPages()
    return Array.isArray(pages) ? pages.length : 1
  } catch {
    return 1
  }
}

function decodeScene(raw: any): string {
  const s = String(raw || '')
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

Page({
  data: {
    themeClass: '',
    company: {
      id: 0,
      fullName: '',
      shortName: '',
      logo: '',
      tel: '',
      address: '',
      introText: '',
    },
    logo: '',
    logoFail: '',
    list: [],
    total: 0,
    hasMore: false,
    companyId: 0,
    loading: true,
    booting: true,
    bootTitle: startupBrandName(),
    bootVisible: true,
    bootFade: false,
    statusBarHeight: 20,
    navHeight: 64,
    navTitle: startupBrandName(),
    canBack: false,
    error: false,
    errorDiag: [] as string[],
    unavailable: false,
  },

  guard: null as any,

  onUnload() {
    this.guard?.cancel()
  },

  onBootFadeEnd() {
    if (!this.data.booting && this.data.bootFade) {
      this.setData({ bootVisible: false, bootFade: false })
    }
  },
  noop() {},

  goBack() {
    wx.navigateBack({
      delta: 1,
      fail: () => wx.reLaunch({ url: '/pages/team/team' }),
    })
  },

  onLoad(query: any) {
    // 扫码参数可能在 query.companyId，也可能整体编码在 query.scene 里
    const scene = decodeScene(query && query.scene)
    const m = /(?:^|[?&])companyId=(\d+)/.exec(scene)
    const cid = parseInt((query && query.companyId) || (m && m[1]) || '0', 10)
    // 平台模式下把扫码企业写粘滞，后续「我的」登录 / 申请都落这家企业；
    // 独立版内部忽略，不受影响（见 utils/tenant.ts）。
    if (cid > 0) setCompanyId(cid)
    ;(this as any)._cid = cid

    bindTheme(this)
    setNavTitle('')
    let sb = 20
    try {
      const info = wx.getSystemInfoSync()
      if (info && info.statusBarHeight) sb = info.statusBarHeight
    } catch {}
    const bootTitle = startupBrandName()
    this.setData({
      bootTitle,
      statusBarHeight: sb,
      navHeight: sb + 44,
      canBack: stackLength() > 1,
      ...(cid > 0 ? { companyId: cid } : {}),
    })
    this.load()
  },

  async load(opts?: { silent?: boolean }) {
    if (!this.guard) this.guard = latestGuard()
    const guard = this.guard
    const sig = guard.next()
    const patch: Record<string, unknown> = { error: false, unavailable: false }
    if (!opts || !opts.silent) patch.loading = true
    this.setData(patch)
    try {
      let r: any
      try {
        r = await request('GET', '/api/team', teamParams(1, ''), sig)
      } catch (firstErr) {
        // 与名片墙同一套有界重试：网关偶发抖动不该让线下扫码第一屏直接报错
        if (isSuperseded(firstErr) || !guard.isCurrent(sig)) return
        await new Promise((resolve) => setTimeout(resolve, 500))
        if (!guard.isCurrent(sig)) return
        r = await request('GET', '/api/team', teamParams(1, ''), sig)
      }
      if (!guard.isCurrent(sig)) return
      if (r.code !== 0) {
        setNavTitle('企业名片')
        this.setData({
          booting: false,
          bootFade: true,
          loading: false,
          unavailable: true,
          navTitle: '企业名片',
        })
        return
      }
      const comp = r.company || {}
      const company = {
        id: Number(comp.id) || this.data.companyId || (this as any)._cid || 0,
        fullName: comp.fullName || '',
        shortName: comp.shortName || '',
        logo: assetUrl(comp.logo),
        tel: comp.tel || '',
        address: comp.address || '',
        introText: comp.introText || '',
      }
      const title = company.shortName || company.fullName || FALLBACK_BRAND
      this.setData({
        booting: false,
        bootFade: true,
        company,
        logo: company.logo,
        logoFail: '',
        navTitle: title,
        companyId: company.id,
        list: mapTeamList(r.data),
        total: Number(r.total) || 0,
        hasMore: !!r.hasMore,
        loading: false,
      })
      applyBrandTitle({ shortName: company.shortName, fullName: company.fullName })
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      setNavTitle('企业名片')
      this.setData({
        booting: false,
        bootFade: true,
        loading: false,
        error: true,
        navTitle: '企业名片',
        errorDiag: apiDiagLines(e, '企业名片 /api/team'),
      })
    }
  },

  async onPullDownRefresh() {
    try {
      await this.load({ silent: true })
    } catch {
      // 错误态由 load 自己落
    } finally {
      wx.stopPullDownRefresh()
    }
  },

  onCall() {
    const tel = (this.data.company && this.data.company.tel) || ''
    if (!tel) return
    wx.makePhoneCall({ phoneNumber: tel }).catch(() => {
      // 用户取消拨号，不打扰
    })
  },

  onCopyAddress() {
    const address = (this.data.company && this.data.company.address) || ''
    if (!address) return
    wx.setClipboardData({
      data: address,
      success: () => wx.showToast({ title: '地址已复制', icon: 'none' }),
      fail: () => wx.showToast({ title: '复制失败，请长按复制', icon: 'none' }),
    })
  },

  onTap(e: any) {
    const staffId = parseInt(e.currentTarget.dataset.id, 10) || 0
    if (staffId <= 0) return
    const cid = this.data.companyId
    wx.navigateTo({
      url:
        '/pages/index/index?staffId=' +
        staffId +
        (cid > 0 ? '&companyId=' + cid : '') +
        '&from=company',
    })
  },

  goAll() {
    const cid = this.data.companyId
    wx.navigateTo({
      url: '/pages/team/all?companyId=' + cid + '&from=company',
    })
  },

  onShareAppMessage() {
    const c = this.data.company || {}
    const cid = this.data.companyId
    return {
      title: c.shortName || c.fullName || '企业名片',
      path:
        '/pages/company-card/company-card' +
        (cid > 0 ? '?companyId=' + cid + '&from=company' : ''),
    }
  },

  onImgErr: onThumbError,
  onImgFail,
})
