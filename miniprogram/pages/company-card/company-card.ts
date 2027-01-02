// 独立企业名片页（企业码的线下落地页）。
//
// 与员工名片码的边界：
//   · 员工名片码（staffId=N）落 pages/index/index，展示「某个人是谁 + 他的联系方式」；
//   · 企业码（companyId=N&from=company）落本页，展示「这家企业是谁 + 简介/电话/地址」，
//     再由访客自己选择某位员工的名片。两张码在微信里扫出来必须是两种截然不同的画面，
//     不能都落到默认员工名片或名片墙——那样线下分发的意义就没了。
//
// 数据只打一趟 /api/team：后端在同一响应里下发 company（含 tel/address/introText/video）
// 与首屏员工名单，一次往返画完，不多发一个请求。视频与封面占位复用 <company-video>，
// 播放埋点走企业维度（staffId=0 + companyId），不借默认员工的账。
//
// 裸启动（0114 语义收口）：独立版小程序入口也落本页（entryPagePath）。**只有**
// 裸启动（无 query.companyId、无 scene、非 from=company）才按后台「访客先看到谁」
// 决定要不要改道去指定员工名片；企业码（scene 带 companyId）与门户点企业进来
// 都必须留在本页，否则企业码会被改道成员工名片，线下分发的意义就没了。
// 门户底部是否展示员工宫格由「门户员工名片墙」开关（showTeamWall）单独决定。
//
// 来源归因：进入员工名片 / 查看全部时一路透传 from=company，
// 让访客后续在任一员工名片上的 visit 仍归入「企业码」渠道。
import { request, assetUrl } from '../../utils/request'
import { thumbnailURL, onThumbError, onImgFail } from '../../utils/thumb'
import { FALLBACK_BRAND, applyBrandTitle, startupBrandName } from '../../utils/brand'
// 0116：企业级转发标题模板（门户页没有员工上下文，模板只替换企业名）
import { fillShareTitleTemplate, shareCompanyName } from '../../utils/share'
import { mapTeamList, teamParams } from '../../utils/team'
import { getCompanyId, isPinned, setCompanyId } from '../../utils/tenant'
import { clearEntryStaff, entryLandingUrl, readEntryStaff, writeEntryStaff } from '../../utils/entry'
import { bindTheme } from '../../utils/theme'
import { latestGuard, isSuperseded, type RequestSignal } from '../../utils/latest'
import { apiDiagLines } from '../../utils/diag'
import { logoPlaceholderLines } from '../../utils/logoLines'
import { DEFAULT_PORTAL_BLOCKS, normalizePortalBlocks } from '../../utils/portalBlocks'
import type { Honor } from '../../utils/types'

// 企业门面的补充内容（精选项目 / 业务服务）复用首页两条公开接口，
// 但它们只是「锦上添花」：网络抖动或接口异常时静默降级成空数组，
// 绝不能把已经拿到的企业主体信息一起打成错误页。
// 被守门取消（SupersededError）必须向上抛，交给 load 的 guard 统一退场。
async function softGet(path: string, sig?: RequestSignal): Promise<any> {
  try {
    const r = await request('GET', path, undefined, sig)
    return r && r.code === 0 ? r : null
  } catch (e) {
    if (isSuperseded(e)) throw e
    return null
  }
}

/** 精选案例行统一映射（方案 1 分类切换与首屏共用同一口径） */
function mapFeatured(raw: any[]): any[] {
  return (Array.isArray(raw) ? raw : []).slice(0, 3).map((p: any) => {
    const cover = assetUrl(p && p.cover)
    return {
      id: Number(p && p.id) || 0,
      name: (p && p.name) || '',
      summary: (p && p.summary) || '',
      cover,
      coverThumb: thumbnailURL(cover),
    }
  }).filter((p: any) => p.id > 0 && p.name)
}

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

// 无头像员工的克制兜底：只取姓名末 1–2 字，不用整段姓名把圆形撑满。
// 两字姓名原样（「张荣」→「张荣」），三字及以上取后两字（「高立新」→「立新」），
// 单字直接回退「同」；最大 2 字，保证 28rpx 下永远不折行。
function avatarInitial(name: string): string {
  const s = String(name || '').trim()
  if (!s) return '同'
  const chars = Array.from(s)
  return chars.length <= 2 ? s : chars.slice(-2).join('')
}

// 0128：门户页板块标题最终显示串。visible=false 返回空串（隐藏只收标题、内容照常显示）；
// 自定义名 trim + 最多 32 字（按 Unicode 字符），留空回落默认名。与后台预览同口径。
function resolvePortalTitle(visible: unknown, custom: unknown, fallback: string): string {
  if (visible === false) return ''
  const s = Array.from(String(custom || '').trim()).slice(0, 32).join('')
  return s || fallback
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
      logoLines: [] as string[],
    },
    logo: '',
    logoFail: '',
    // 企业维度视频与封面（/api/team.company.video）：有视频源或封面才渲染视觉区，
    // 两者都空时不摆一块无意义占位；播放埋点按 companyId 落企业账上。
    video: {
      videoSource: 'none',
      cover: '',
      videoUrl: '',
      backupUrl: '',
      fallback: false,
      autoplay: false,
      feedId: '',
      feedToken: '',
      channelId: '',
      playMode: 'embed',
      vid: '',
    },
    showVideo: false,
    // 企业实力摘要卡：精选项目最多 3 条、业务服务最多 6 条，
    // 空数组时整块不渲染，企业名片主体保持干净。
    featured: [],
    featuredHasMore: false,
    // 0130：方案 1 精选案例卡内分类胶囊（0 = 全部）与方案 2 独立分类导航数据源
    featuredCategoryId: 0,
    portalCategories: [],
    // 0122：资质荣誉证书墙——来自独立接口 /api/honors，与业绩分类 / 项目案例
    // 彻底解耦（不会在经典业绩里重复）。空数组整块收起，加载失败静默降级。
    honors: [],
    honorImgsFail: '',
    // 0125 / 0127：企业门户页专属门面（来自 /api/team.portalFace）——头图 + 遮罩、
    // 一句话介绍与五项内容显隐；精选案例与业务服务各自独立，留空 / 缺省与升级前一致。
    heroFail: '',
    portalFace: {
      hero: '',
      heroMask: 40,
      maskRatio: '0.40',
      headline: '',
      showContact: true,
      showTel: true,
      showAddress: true,
      showIntro: true,
      showHonors: true,
      showProjects: true,
      showServices: true,
      showShowcase: true,
      honorsTitle: '资质荣誉',
      projectsTitle: '精选案例',
      servicesTitle: '业务服务',
      staffTitle: '员工名片墙',
      showProjectCategories: false,
      showCategories: false,
      showCategoriesTitle: true,
      categoriesTitle: '业绩分类',
      blocks: DEFAULT_PORTAL_BLOCKS.slice(),
    },
    // 0124：企业门户页留资入口与承接方（来自 /api/team.leadEntry）。
    // admin = 线索只进管理员待办；staff = 派给指定员工。空时不渲染底部卡片。
    leadEntry: null as any,
    // 与员工名片页 leadEntrySub 逐字同口径的整句邀请话术，不做缩短改写。
    leadEntrySub: '',
    services: [],
    serviceIconsFail: '',
    list: [],
    total: 0,
    hasMore: false,
    // 0094：门户员工名片墙开关，缺省 true；仅后端显式 false 时收起员工宫格整块。
    showTeamWall: true,
    // 0116：企业级转发标题模板（空串 = 未配置，转发标题保持「企业简称 || 全称 || 企业名片」）。
    shareTitleTemplate: '',
    companyId: 0,
    loading: true,
    booting: true,
    bootTitle: startupBrandName(),
    bootVisible: true,
    bootFade: false,
    statusBarHeight: 20,
    navHeight: 64,
    navTitle: startupBrandName(),
    // 与首页同款：顶部遮罩透明度 0→1 随 scrollTop 连续渐显，滚过 navHeight 恰好为 1
    navMask: 0,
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
  // 与首页 onPageScroll 逐字同口径：把 scrollTop 映射到顶部遮罩透明度，
  // 滚过顶栏下沿（navHeight）时恰好浮现；带 0.01 死区避免高频无效渲染。
  onPageScroll(e: { scrollTop: number }) {
    const navH = this.data.navHeight || 64
    let o = e.scrollTop / navH
    if (o < 0) o = 0
    if (o > 1) o = 1
    if (Math.abs(o - this.data._lastMask) >= 0.01) {
      this.setData({ navMask: o })
      this.data._lastMask = o
    }
  },
  noop() {},

  goBack() {
    wx.navigateBack({
      delta: 1,
      // 兜底：栈里其实没有上一页（极少数与渲染时机错位的场景）→ 回裸启动落点。
      // 不再回名片墙（pages/team/team 已降级为员工内部页，匿名访客进去会被送回门户）。
      fail: () => wx.reLaunch({ url: entryLandingUrl() }),
    })
  },

  goMe() {
    wx.navigateTo({ url: '/pages/employee/me/me' })
  },

  onLoad(query: any) {
    // 扫码参数可能在 query.companyId，也可能整体编码在 query.scene 里
    const rawScene = String((query && query.scene) || '')
    const scene = decodeScene(rawScene)
    const m = /(?:^|[?&])companyId=(\d+)/.exec(scene)
    const cid = parseInt((query && query.companyId) || (m && m[1]) || '0', 10)
    // 平台模式下把扫码企业写粘滞，后续「我的」登录 / 申请都落这家企业；
    // 独立版内部忽略，不受影响（见 utils/tenant.ts）。
    if (cid > 0) setCompanyId(cid)
    ;(this as any)._cid = cid

    // 裸启动判据：微信按 entryPagePath 打开、不带任何参数。企业码（scene 里带
    // companyId&from=company）、门户点企业（query.companyId）、分享卡片（from=company）
    // 全部不算裸启动——那些路径必须老老实实停在企业门户页。
    // 平台版 entryPagePath 是门户企业列表，本页只是它的下级页，不参与裸启动决策。
    const bareStart = cid <= 0 && !rawScene && !(query && query.from === 'company') && isPinned()
    ;(this as any)._bareStart = bareStart

    // 上次结果还在有效期内（后台配了「指定员工名片页」）：直接改道，一次请求都不发。
    // 必须排在量状态栏 / 绑主题之前：本页注定要被 reLaunch 掉，那些都是白花钱。
    const entryKey = getCompanyId()
    if (bareStart && entryKey > 0) {
      const cached = readEntryStaff(entryKey)
      if (cached > 0) {
        this.setData({ loading: false })
        wx.reLaunch({
          url:
            '/pages/index/index?staffId=' +
            cached +
            '&companyId=' +
            entryKey +
            // 告诉名片页这次是凭缓存跳的：员工已失效时由它清缓存并把人送回来
            '&fromEntryCache=1',
        })
        return
      }
    }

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
    // 企业主体与员工名单是主查询；精选项目 / 业务服务 / 资质荣誉并行取，
    // 后三者任一失败静默降级，绝不能把已拿到的主体信息打成错误页。
    const fetchAll = () =>
      Promise.all([
        request('GET', '/api/team', teamParams(1, ''), sig),
        softGet('/api/achievements', sig),
        softGet('/api/services', sig),
        softGet('/api/honors', sig),
      ])
    try {
      let batch: any[]
      try {
        batch = await fetchAll()
      } catch (firstErr) {
        // 与名片墙同一套有界重试：网关偶发抖动不该让线下扫码第一屏直接报错
        if (isSuperseded(firstErr) || !guard.isCurrent(sig)) return
        await new Promise((resolve) => setTimeout(resolve, 500))
        if (!guard.isCurrent(sig)) return
        batch = await fetchAll()
      }
      const [r, ach, svc, hon] = batch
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
        // 无 LOGO 简称占位：112rpx 盒 / 26rpx 字号，一行最多 3 字，与门户同一分行规则
        logoLines: logoPlaceholderLines(comp.shortName || '企业', 3),
      }
      const v = comp.video || {}
      const video = {
        videoSource: v.videoSource || 'none',
        cover: assetUrl(v.cover),
        videoUrl: assetUrl(v.videoUrl),
        backupUrl: assetUrl(v.backupUrl),
        fallback: !!v.fallback,
        autoplay: !!v.autoplay,
        feedId: v.feedId || '',
        feedToken: v.feedToken || '',
        channelId: v.channelId || '',
        playMode: v.playMode || 'embed',
        vid: v.vid || '',
      }
      const showVideo = video.videoSource !== 'none' || !!video.cover
      const rawFeatured = Array.isArray(ach && ach.featured) ? ach.featured : []
      const featured = mapFeatured(rawFeatured)
      // 0130：/api/achievements 已返回的 categories 此时一并落库，两个方案共用，
      // 不多发一趟请求；空数组时胶囊行 / 分类导航白卡自然收起。
      const portalCategories = (Array.isArray(ach && ach.categories) ? ach.categories : [])
        .slice(0, 12)
        .map((c: any) => ({
          id: Number(c && c.id) || 0,
          name: (c && c.name) || '',
        }))
        .filter((c: any) => c.id > 0 && c.name)
      ;(this as any)._defaultFeatured = featured
      const services = (Array.isArray(svc && svc.data) ? svc.data : [])
        .slice(0, 6)
        .map((s: any) => ({
          id: Number(s && s.id) || 0,
          title: (s && s.title) || '',
          icon: assetUrl(s && s.icon),
        }))
        .filter((s: any) => s.id > 0 && s.title)
      // 0122：资质荣誉独立证书墙数据（id / name / issuer / issuedAt / certificate）
      const honors = (Array.isArray(hon && hon.data) ? hon.data : [])
        .slice(0, 12)
        .map((h: any) => {
          const certificate = assetUrl(h && h.certificate)
          return {
            id: Number(h && h.id) || 0,
            name: (h && h.name) || '',
            issuer: (h && h.issuer) || '',
            issuedAt: (h && h.issuedAt) || '',
            certificate,
            certificateThumb: thumbnailURL(certificate),
          }
        })
        .filter((h: any) => h.id > 0 && h.name)
      // 0125：门户页专属门面：头图经 assetUrl 兼容相对 / 绝对资源引用；
      // 遮罩 0~80 夹取并以 0.xx 字符串交给 WXML inline style（微信不支持复杂表达式）。
      const pf = r.portalFace || {}
      const rawMask = Number(pf.heroMask)
      const heroMask = Number.isFinite(rawMask)
        ? Math.min(80, Math.max(0, Math.round(rawMask)))
        : 40
      const contactCompat = pf.showContact !== false
      const showTel = pf.showTel !== undefined ? pf.showTel !== false : contactCompat
      const showAddress = pf.showAddress !== undefined ? pf.showAddress !== false : contactCompat
      const portalFace = {
        hero: assetUrl(pf.hero),
        heroMask,
        maskRatio: (heroMask / 100).toFixed(2),
        headline: String(pf.headline || ''),
        showContact: showTel && showAddress,
        showTel,
        showAddress,
        showIntro: pf.showIntro !== false,
        showHonors: pf.showHonors !== false,
        showProjects: pf.showProjects !== undefined ? pf.showProjects !== false : pf.showShowcase !== false,
        showServices: pf.showServices !== undefined ? pf.showServices !== false : pf.showShowcase !== false,
        showShowcase: pf.showShowcase !== false,
        honorsTitle: resolvePortalTitle(pf.showHonorsTitle, pf.honorsTitle, '资质荣誉'),
        projectsTitle: resolvePortalTitle(pf.showProjectsTitle, pf.projectsTitle, '精选案例'),
        servicesTitle: resolvePortalTitle(pf.showServicesTitle, pf.servicesTitle, '业务服务'),
        staffTitle: resolvePortalTitle(pf.showStaffTitle, pf.staffTitle, '员工名片墙'),
        showProjectCategories: pf.showProjectCategories === true,
        showCategories: pf.showCategories === true,
        showCategoriesTitle: pf.showCategoriesTitle !== false,
        categoriesTitle: resolvePortalTitle(pf.showCategoriesTitle, pf.categoriesTitle, '业绩分类'),
        blocks: normalizePortalBlocks(pf.blocks),
      }
      const title = company.shortName || company.fullName || FALLBACK_BRAND
      // 裸启动才按后台「访客先看到谁」决定要不要改道去指定员工名片（见文件头注释）。
      // 指定员工停用 / 删除时后端已回落 portal，端上再兜一层 staffId > 0。
      if ((this as any)._bareStart) {
        const entry = r.entry || {}
        const entryStaff = Number(entry.staffId) || 0
        const key = getCompanyId() || company.id
        if (entry.mode === 'staff' && entryStaff > 0) {
          // 记住这次结果：下次裸启动直接进名片页，不必再等这一趟往返
          if (key > 0) writeEntryStaff(key, entryStaff)
          // 保持启动遮罩不淡出：改道前不能露出企业门户页的任何一段
          wx.reLaunch({
            url:
              '/pages/index/index?staffId=' +
              entryStaff +
              (company.id > 0 ? '&companyId=' + company.id : ''),
          })
          return
        }
        // 没配指定员工（或后端回落成门户页）：清掉可能残留的旧缓存，
        // 否则管理员取消配置后访客还会一直被默默改道。
        if (key > 0) clearEntryStaff(key)
      }
      // 与员工名片页同口径：对外承诺天数只在 0~30 内生效，拼出的邀请话术也与员工页逐字一致。
      const leadPromiseDays = Math.max(0, Math.min(30, Math.floor(Number(r.leadEntry?.promiseDays) || 0)))
      this.setData({
        booting: false,
        bootFade: true,
        company,
        logo: company.logo,
        logoFail: '',
        video,
        showVideo,
        featured,
        featuredHasMore: featured.length > 0,
        featuredCategoryId: 0,
        portalCategories,
        honors,
        honorImgsFail: '',
        heroFail: '',
        portalFace,
        leadEntrySub:
          leadPromiseDays > 0
            ? `想进一步了解？留个电话，我会在 ${leadPromiseDays} 天内联系您`
            : '想进一步了解？留个电话，我会尽快联系您',
        leadEntry:
          r.leadEntry && (r.leadEntry.target === 'admin' || Number(r.leadEntry.staffId) > 0)
            ? {
                target: r.leadEntry.target === 'admin' ? 'admin' : 'staff',
                staffId: Number(r.leadEntry.staffId) || 0,
                name: String(r.leadEntry.name || ''),
                title: String(r.leadEntry.title || ''),
                promiseDays: leadPromiseDays,
                entryTitle: String(r.leadEntry.entryTitle || ''),
              }
            : null,
        services,
        serviceIconsFail: '',
        navTitle: title,
        companyId: company.id,
        list: mapTeamList(r.data).map((m: any) => ({
          ...m,
          avatarText: avatarInitial(m.name),
        })),
        total: Number(r.total) || 0,
        hasMore: !!r.hasMore,
        showTeamWall: r.showTeamWall !== false,
        // 0116：企业级转发标题模板随 /api/team.company 一并下发（空串 = 未配置）
        shareTitleTemplate: String(comp.shareTitleTemplate || ''),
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

  async   onPullDownRefresh() {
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

  onProjectTap(e: any) {
    const id = parseInt(e.currentTarget.dataset.id, 10) || 0
    if (id <= 0) return
    wx.navigateTo({ url: '/pages/project/detail/detail?id=' + id + '&from=company' })
  },

  // 0122：点证书全屏看大图（与项目详情完全分开——证书是凭证，不是案例）
  onHonorTap(e: any) {
    const idx = parseInt(e.currentTarget.dataset.idx, 10) || 0
    const list: Honor[] = this.data.honors || []
    const urls = list.map((h: any) => h.certificate).filter(Boolean)
    if (!urls.length) return
    const cur = list[idx]
    wx.previewImage({ current: (cur && cur.certificate) || urls[0], urls })
  },

  // 0124：企业门户页留资。承接方由管理员在「企业门面」配置：
  //   - admin：只带 target=admin + companyId，线索进管理员待办，不派给员工；
  //   - staff：带 staffId / owner / title，与员工名片页口径一致。
  // 承诺天数、明示同意、撤回凭据与既有线索闭环全部原样生效。
  onLeadTap() {
    const le: any = this.data.leadEntry
    if (!le) return
    const q: string[] = []
    if (le.target === 'admin') {
      const cid = Number(this.data.companyId)
      if (!cid) return
      q.push('target=admin', 'companyId=' + cid)
    } else {
      if (!le.staffId) return
      q.push('staffId=' + le.staffId)
      if (le.name) q.push('owner=' + encodeURIComponent(le.name))
      if (le.title) q.push('title=' + encodeURIComponent(le.title))
    }
    if (le.promiseDays > 0) q.push('promise=' + le.promiseDays)
    wx.navigateTo({ url: '/pages/lead/lead?' + q.join('&') })
  },

  onServiceTap(e: any) {
    const id = parseInt(e.currentTarget.dataset.id, 10) || 0
    if (id <= 0) return
    wx.navigateTo({ url: '/pages/service/detail/detail?id=' + id + '&from=company' })
  },

  // 0130 方案 1：精选案例卡内点分类胶囊，按分类切换本卡前 3 条，不离开门户页；
  // 点「全部」直接回到首屏 /api/achievements 的精选案例，不多发请求。
  async onProjectCategoryTap(e: any) {
    const catId = parseInt(e.currentTarget.dataset.id, 10) || 0
    if (catId === Number(this.data.featuredCategoryId) || !this.data.portalFace.showProjectCategories) return
    if (catId === 0) {
      this.setData({ featuredCategoryId: 0, featured: (this as any)._defaultFeatured || [] })
      return
    }
    if (!this.guard) this.guard = latestGuard()
    const sig = this.guard.next()
    this.setData({ featuredCategoryId: catId })
    try {
      const r = await request('GET', '/api/projects', { categoryId: catId }, sig)
      if (!this.guard.isCurrent(sig)) return
      if (r && r.code === 0) {
        this.setData({ featured: mapFeatured(r.data || []) })
      }
    } catch (err) {
      if (isSuperseded(err) || !this.guard.isCurrent(sig)) return
      // 查询失败静默保持当前卡片内容，不把门户主体打成错误页
    }
  },

  // 0130 方案 2：点独立业绩分类导航，进入带分类切换的全部案例列表
  onCategoryNavTap(e: any) {
    const catId = parseInt(e.currentTarget.dataset.id, 10) || 0
    wx.navigateTo({ url: '/pages/project/list/list?categoryId=' + catId + '&from=company' })
  },

  goProjectList() {
    const catId = Number(this.data.featuredCategoryId) || 0
    wx.navigateTo({ url: '/pages/project/list/list?categoryId=' + catId + '&from=company' })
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
    // 0116：企业配置了转发标题模板就套用（门户页没有员工上下文，{{name}}/{{title}} 为空
    // 会被收敛掉，只留企业名等可用字段）；没配或模板渲染为空时保持原行为：企业简称/全称。
    const fallback = c.shortName || c.fullName || '企业名片'
    const custom = String(this.data.shareTitleTemplate || '').trim()
    const title = (custom && fillShareTitleTemplate(custom, { company: shareCompanyName(c) })) || fallback
    return {
      title,
      path:
        '/pages/company-card/company-card' +
        (cid > 0 ? '?companyId=' + cid + '&from=company' : ''),
    }
  },

  onImgErr: onThumbError,
  onImgFail,
})
