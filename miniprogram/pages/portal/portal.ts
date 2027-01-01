// 平台版小程序门户首页（方向 2 + 3）。
//
// 这份页面只服务平台包（SOURCE_COMPANY_ID=0）：企业自有小程序在源码里锁死企业 id，
// 首屏仍由构建注入指向名片墙，永远走不到这里。
//
// 为什么需要它：平台包裸启动没有 companyId，请求落到后端缺省租户（正式站 101=朗汇），
// 访客直接看到朗汇的内容——对「一个平台服务多家企业」的产品形态是错的。门户把落点
// 换成「平台介绍 + 企业入口」：访客自己选企业，或从扫码进入。
//
// 三条边界：
//  1. 企业列表**完全信任后端白名单接口**（/api/public/portal-companies），页面不做
//     任何按 ID 范围的过滤——那是第二套白名单，日后必与后台漂移；
//  2. 本次扫码 / 分享带 companyId（query）时直达企业名片页，不在门户多停一帧；
//     门户内选企业 / 继续访问 / 扫码均用 navigateTo 进企业名片页，保留门户在栈中可返回；
//     历史粘滞（本机上次访问的企业）不自动跳，只在顶部给「继续访问」入口——
//     否则用户一旦扫过某家企业就再也回不到门户，等于没解决默认落错企业的问题；
//  3. 租户绑定复用 utils/tenant 的 bindCompanyFromScene，页面里不另写 scene 解析。
import { apiBaseUrl } from '../../utils/request'
import { fetchPublicSettings, wxEnvVersion } from '../../utils/config'
import { fetchPortalCompaniesPage, portalLogoLines, PORTAL_PAGE_SIZE, type PortalCompany } from '../../utils/portalCompanies'
import { bindCompanyFromScene, getCompanyId, resetCompanyBinding } from '../../utils/tenant'
import { bindTheme } from '../../utils/theme'
import { startupBrandName } from '../../utils/brand'
import { onImgFail } from '../../utils/thumb'
import { latestGuard, isSuperseded } from '../../utils/latest'
import { BUILD_HASH, BUILD_TIME } from '../../utils/buildInfo'
import { probePosterFontsOnPage } from '../../utils/posterFontDiag'

// 后台没配介绍文案时的端上兜底。不写空串：门户第一屏需要一句话说明「这是什么」。
const DEFAULT_INTRO = '汇聚好企业，连接新机遇'

// 企业列表项的视图形态：logoLines 是展示期派生的简称分行，不进缓存
type PortalCompanyView = PortalCompany & { logoLines: string[] }

// 输入防抖：避免中文输入法每敲一个字就发一次服务端搜索
const SEARCH_DEBOUNCE_MS = 180
let searchTimer: any = null

Page({
  // 搜索重置与触底加载会连发同一接口：换关键词时若上一轮（尤其是加载更多）
  // 的响应后回来，会把新关键词的列表覆盖成旧企业。用序号守门丢弃旧响应。
  guard: null as any,
  data: {
    // 页脚版权年份取系统时钟，不写死：跨年不用重发小程序。
    // onLoad 里再刷新一次，避免小程序进程跨年未重启时停留在旧年份。
    year: String(new Date().getFullYear()),
    // 自定义标题栏状态栏避让（navigationStyle=custom）
    statusBarHeight: 20,
    intro: DEFAULT_INTRO,
    brand: startupBrandName(),
    // 品牌区首字跟随 brand：app.json 换白标名时不会留下写死的「微」字
    brandMark: startupBrandName().slice(0, 1) || '微',
    companies: [] as PortalCompanyView[],
    keyword: '',
    // 0118：行业胶囊筛选。industries 来自接口顶层（当前范围出现过的行业标签），
    // activeIndustry 空串 = 全部；与 keyword 可叠加（搜索在所选行业里继续筛）。
    industries: [] as string[],
    activeIndustry: '',
    page: 1,
    total: 0,
    hasMore: false,
    loadingMore: false,
    // 搜索在途只亮局部状态，保留旧列表，不闪全屏 spinner
    searching: false,
    // 按位记下加载失败的企业 LOGO（数组形态，见 utils/thumb.onImgFail）：
    // 坏图隐藏后露出同位置的简称占位，不留裂图；换一批企业时地址变了自愈。
    logoFail: [] as string[],
    loading: true,
    error: false,
    // 本机上次访问的企业（仅用于展示「继续访问」入口，绝不自动跳转）
    stickyId: 0,
    stickyName: '',
    // 版本诊断：门户页没有「我的」tab，真机排查「改了没生效」只能在这里长按页脚。
    // 弹窗样式复用全局 .diag-*（与「我的」页同款），内容贴合门户自己。
    diagVisible: false,
    diagGroups: [] as Array<{ label: string; rows: Array<{ k: string; v: string }> }>,
    diagText: '',
    diagCopied: false,
  },

  onLoad(query: any) {
    // 自定义标题栏：按设备状态栏高度避让，避免「我的」胶囊被刘海/状态栏压住
    let sb = 20
    try {
      const info = wx.getSystemInfoSync()
      if (info && info.statusBarHeight) sb = info.statusBarHeight
    } catch {}
    this.setData({ statusBarHeight: sb })

    // 本次扫码 / 分享明确指定了企业：app.ts 的 onLaunch 已经把它写进粘滞，
    // 这里直接送进企业名片页，不渲染门户（避免一帧企业列表闪过）。
    const fromQuery = Number((query && query.companyId) || 0)
    if (fromQuery > 0) {
      wx.reLaunch({ url: '/pages/company-card/company-card?companyId=' + fromQuery })
      return
    }

    bindTheme(this)
    // 每次进页面都取一次系统年份：小程序进程可能跨年未重启，
    // data 初始化只在模块加载时算一次，这里兜住跨年那一夜。
    this.setData({
      year: String(new Date().getFullYear()),
      brandMark: (this.data.brand || '').slice(0, 1) || '微',
    })
    const sticky = getCompanyId()
    if (sticky > 0) {
      // stickyName 存企业全称（缺失时回退简称），「上次访问的企业」标签与兜底文案由 WXML 负责，
      // 卡片主标题显示全称更饱满，超长由 WXML 省略号收口。
      this.setData({ stickyId: sticky, stickyName: '' })
      void this.resolveStickyName(sticky)
    }
    this.load()
  },

  // 按企业 ID 反查门户可见企业全称（缺失回退简称），让「上次访问的企业」卡明确告诉用户会进哪家；
  // 命中共享缓存（q=id, size=1），不在门户范围或请求失败时保留通用文案，不阻断首屏。
  async resolveStickyName(id: number) {
    try {
      const res = await fetchPortalCompaniesPage({ q: String(id), page: 1, size: 1 })
      const first = res.list[0]
      const name = first && (first.name || first.shortName)
      if (name) this.setData({ stickyName: name })
    } catch {
      // 静默：通用文案兜底
    }
  },

  // 介绍文案走公开设置：后台改了立即生效，不用重发小程序。
  // 失败静默：门户是入口页，文案拿不到也要把企业列表画出来。
  // silent=true 供搜索使用：保留旧列表与局部 searching，不闪全屏 spinner。
  load(force = false, silent = false) {
    fetchPublicSettings().then((settings) => {
      const intro = settings && String(settings.portal_intro_desc || '').trim()
      if (intro) this.setData({ intro })
    })
    if (silent) {
      this.setData({ page: 1, total: 0, hasMore: false, logoFail: [], searching: true })
    } else {
      this.setData({ companies: [], page: 1, total: 0, hasMore: false, logoFail: [] })
    }
    void this.fetchPage(1, true, force, silent)
  },
  // 服务端分页：首屏只拉一页（PORTAL_PAGE_SIZE），触底再拉下一页；
  // 相同 (cv, q, page, size) 直接命中共享缓存，零网络。
  async fetchPage(page: number, reset: boolean, force = false, silent = false) {
    // 加载更多在途时不允许再追加；但搜索重置必须能打断它，
    // 否则「上滑到一半换关键词」会被静默吞掉，列表停在旧关键词上。
    if (!reset && this.data.loadingMore) return
    if (!this.guard) this.guard = latestGuard()
    const guard = this.guard
    const sig = guard.next()
    if (reset) {
      this.setData(silent
        ? { searching: true, error: false, loadingMore: false }
        : { loading: true, error: false, loadingMore: false })
    } else {
      this.setData({ loadingMore: true })
    }
    try {
      const res = await fetchPortalCompaniesPage({
        q: this.data.keyword,
        industry: this.data.activeIndustry,
        page,
        size: PORTAL_PAGE_SIZE,
        force,
      })
      if (!guard.isCurrent(sig)) return
      const list = (reset ? res.list : (this.data.companies || []).concat(res.list))
        .map((c) => ({ ...c, logoLines: portalLogoLines(c.shortName || c.name) }))
      this.setData({
        companies: list,
        page: res.page,
        total: res.total,
        hasMore: res.hasMore,
        // 胶囊数据源随响应刷新（范围 / 后台改行业后下拉刷新即可同步）；老后端返回空数组时不渲染胶囊
        industries: res.industries || [],
        loading: false,
        loadingMore: false,
        searching: false,
        error: false,
      })
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      this.setData({ loading: false, loadingMore: false, searching: false, error: reset && !silent })
      if (!reset) wx.showToast({ title: '加载更多失败，请上滑重试', icon: 'none' })
      else if (silent) wx.showToast({ title: '搜索失败，请重试', icon: 'none' })
    }
  },
  onSearchInput(e: any) {
    const raw = String((e && e.detail && e.detail.value) || '')
    this.setData({ keyword: raw })
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      searchTimer = null
      this.load(false, true)
    }, SEARCH_DEBOUNCE_MS)
  },
  onSearchConfirm() {
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    this.load(false, true)
  },
  onClearSearch() {
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    this.setData({ keyword: '' })
    this.load(false, true)
  },
  // 0118：点行业胶囊。空串 = 「全部」；重复点已选中的胶囊不重拉。
  // 走 silent 模式保留旧列表、只亮局部状态，不在搜索/切换时闪全屏 spinner；
  // 若刚输入关键词还在防抖计时里，先取消它，避免旧关键词的定时刷新盖掉本次切换。
  onTapIndustry(e: any) {
    const raw = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.industry) || '')
    const next = raw.trim()
    if (next === this.data.activeIndustry) return
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    this.setData({ activeIndustry: next })
    this.load(false, true)
  },
  // 空态里的「清空搜索 / 清除行业筛选」：搜索词与行业一起清掉，回到全部企业。
  // 行业胶囊由响应下发，不需要另外清 industries。
  onClearFilters() {
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    this.setData({ keyword: '', activeIndustry: '' })
    this.load(false, true)
  },
  // 触底加载更多（仅在有下一页且未在途时触发）
  onReachBottom() {
    if (this.data.hasMore && !this.data.loading && !this.data.loadingMore) {
      void this.fetchPage(this.data.page + 1, false)
    }
  },
  onUnload() {
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    this.guard?.cancel()
  },
  onRetry() {
    this.load(true)
  },

  // 从企业列表进入：写粘滞（幂等），再进企业名片页。
  // 先让访客看清「这家公司是谁」（LOGO/简介/影像/项目/服务），再由员工宫格与
  // 「查看全部同事」进名片墙找人；navigateTo 保留门户在栈中，左上角可返回继续挑企业。
  tapCompany(e: any) {
    const id = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id)
    if (!(id > 0)) return
    bindCompanyFromScene(null, id)
    wx.navigateTo({ url: '/pages/company-card/company-card?companyId=' + id })
  },

  // 继续访问上次企业：不重新绑定，直接进企业名片页（同样可返回门户）。
  tapSticky() {
    const id = this.data.stickyId
    if (!(id > 0)) return
    wx.navigateTo({ url: '/pages/company-card/company-card?companyId=' + id })
  },

  // 扫码进入：小程序码 scene 带 companyId，复用 app.ts 同一套绑定函数。
  // 不在页面里解析 scene——两套解析迟早漂移。
  scan() {
    wx.scanCode({
      success: (res: any) => {
        const scene = res && (res.scene || res.result)
        bindCompanyFromScene(scene)
        const id = getCompanyId()
        if (id > 0) {
          wx.navigateTo({ url: '/pages/company-card/company-card?companyId=' + id })
        } else {
          wx.showToast({ title: '未识别到企业二维码', icon: 'none' })
        }
      },
      fail: (err: any) => {
        const msg = String((err && err.errMsg) || '')
        if (msg.indexOf('cancel') >= 0) return
        wx.showToast({ title: '扫码失败，请重试', icon: 'none' })
      },
    })
  },

  // 门户页没有 tabBar：必须给「我的」入口，否则平台版访客无法员工登录 /
  // 申请开通 / 自助注册企业名片（这些页面与 mp_register_enabled 都已就绪）。
  goMe() {
    wx.navigateTo({ url: '/pages/employee/me/me' })
  },

  // 清除本机粘滞：只改粘滞态，不重拉门户企业列表。
  resetSticky() {
    resetCompanyBinding()
    this.setData({ stickyId: 0, stickyName: '' })
  },

  // 下拉刷新：门户内容随时可能变（后台改白名单 / 文案）
  onPullDownRefresh() {
    this.load(true)
    wx.stopPullDownRefresh()
  },

  // 长按页脚版权行弹版本诊断：区分「前端包旧（Hash 对不上盖章）」与
  // 「后端配置旧（缓存版本没刷新）」。门户不读名片页的 /api/home-layout，
  // 只读自己用到的公开设置 + 白名单，失败不阻断弹窗（诊断本身要永远能开）。
  async onDiagnoseLongPress() {
    const app = getApp() as any
    const cv = (app && app.globalData && app.globalData.publicCacheVersion) || 1
    const groups: Array<{ label: string; rows: Array<{ k: string; v: string }> }> = [
      {
        label: '前端包',
        rows: [
          { k: 'Hash', v: `${BUILD_HASH}${BUILD_HASH === 'dev' ? '（未盖章）' : ''}` },
          { k: '盖章日期', v: BUILD_TIME || '—' },
        ],
      },
      {
        label: '运行环境',
        rows: [
          { k: '环境', v: wxEnvVersion() },
          { k: '后端', v: apiBaseUrl() },
          { k: '缓存版本', v: String(cv) },
        ],
      },
    ]
    try {
      const settings = await fetchPublicSettings()
      groups.push({
        label: '门户配置',
        rows: [
          { k: '介绍文案', v: settings && settings.portal_intro_desc ? settings.portal_intro_desc : '(空)' },
          { k: '可见企业', v: String(this.data.companies.length) },
        ],
      })
    } catch {
      groups.push({ label: '门户配置', rows: [{ k: '读取结果', v: '请求失败' }] })
    }
    groups.push({ label: '海报字体探测', rows: await probePosterFontsOnPage() })
    const text = groups
      .map((g) => `[${g.label}]\n${g.rows.map((row) => `  ${row.k}: ${row.v}`).join('\n')}`)
      .join('\n\n')
    this.setData({ diagVisible: true, diagGroups: groups, diagText: text, diagCopied: false })
  },
  closeDiagnose() {
    this.setData({ diagVisible: false })
  },
  copyDiagnose() {
    const text = this.data.diagText
    if (!text) return
    wx.setClipboardData({
      data: text,
      success: () => this.setData({ diagCopied: true }),
    })
  },
})
