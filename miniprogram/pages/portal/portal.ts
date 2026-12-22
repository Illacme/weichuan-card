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
//  2. 本次扫码 / 分享带 companyId（query）时直达名片墙，不在门户多停一帧；
//     历史粘滞（本机上次访问的企业）不自动跳，只在顶部给「继续访问」入口——
//     否则用户一旦扫过某家企业就再也回不到门户，等于没解决默认落错企业的问题；
//  3. 租户绑定复用 utils/tenant 的 bindCompanyFromScene，页面里不另写 scene 解析。
import { apiBaseUrl } from '../../utils/request'
import { fetchPublicSettings, wxEnvVersion } from '../../utils/config'
import { cachedPortalCompanies, fetchPortalCompanies, type PortalCompany } from '../../utils/portalCompanies'
import { bindCompanyFromScene, getCompanyId, resetCompanyBinding } from '../../utils/tenant'
import { bindTheme } from '../../utils/theme'
import { startupBrandName } from '../../utils/brand'
import { onImgFail } from '../../utils/thumb'
import { BUILD_HASH, BUILD_TIME } from '../../utils/buildInfo'

// 后台没配介绍文案时的端上兜底。不写空串：门户第一屏需要一句话说明「这是什么」。
const DEFAULT_INTRO = '选择企业，查看他们的名片与服务'

// 一次 setData 最多推进 100 条：企业多时先让首屏可见，再分批补齐，
// 避免单帧把上百条节点一次性压进渲染层造成卡顿。
const BATCH_SIZE = 100

Page({
  data: {
    // 页脚版权年份取系统时钟，不写死：跨年不用重发小程序。
    // onLoad 里再刷新一次，避免小程序进程跨年未重启时停留在旧年份。
    year: String(new Date().getFullYear()),
    intro: DEFAULT_INTRO,
    brand: startupBrandName(),
    companies: [] as PortalCompany[],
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
    // 本次扫码 / 分享明确指定了企业：app.ts 的 onLaunch 已经把它写进粘滞，
    // 这里直接送进名片墙，不渲染门户（避免一帧企业列表闪过）。
    const fromQuery = Number((query && query.companyId) || 0)
    if (fromQuery > 0) {
      wx.reLaunch({ url: '/pages/team/team?companyId=' + fromQuery })
      return
    }

    bindTheme(this)
    // 每次进页面都取一次系统年份：小程序进程可能跨年未重启，
    // data 初始化只在模块加载时算一次，这里兜住跨年那一夜。
    this.setData({ year: String(new Date().getFullYear()) })
    const sticky = getCompanyId()
    if (sticky > 0) {
      this.setData({ stickyId: sticky, stickyName: '继续访问上次企业' })
    }
    this.load()
  },

  // 介绍文案走公开设置：后台改了立即生效，不用重发小程序。
  // 失败静默：门户是入口页，文案拿不到也要把企业列表画出来。
  load(force = false) {
    fetchPublicSettings().then((settings) => {
      const intro = settings && String(settings.portal_intro_desc || '').trim()
      if (intro) this.setData({ intro })
    })
    const cached = cachedPortalCompanies()
    if (!force && cached !== null) {
      this.renderCompanies(cached)
      return
    }
    fetchPortalCompanies(force)
      .then((companies) => this.renderCompanies(companies))
      .catch(() => this.setData({ loading: false, error: true }))
  },
  // 分批推进列表：先画首屏 100 条，再让出事件循环逐批补齐，
  // 企业多时不会把全部 WXML 节点挤在同一帧渲染。
  renderCompanies(companies: PortalCompany[]) {
    this.setData({ companies: companies.slice(0, BATCH_SIZE), loading: false, error: false })
    let offset = BATCH_SIZE
    const next = () => {
      if (offset >= companies.length) return
      offset = Math.min(offset + BATCH_SIZE, companies.length)
      this.setData({ companies: companies.slice(0, offset) })
      if (offset < companies.length) setTimeout(next, 0)
    }
    if (companies.length > BATCH_SIZE) setTimeout(next, 0)
  },
  onRetry() {
    this.load(true)
  },

  // 从企业列表进入：写粘滞（幂等），再进名片墙。
  // 带 companyId 参数是为了让名片墙首屏就用对租户，不等请求层注入。
  tapCompany(e: any) {
    const id = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id)
    if (!(id > 0)) return
    bindCompanyFromScene(null, id)
    wx.reLaunch({ url: '/pages/team/team?companyId=' + id })
  },

  // 继续访问上次企业：不重新绑定，直接进。
  tapSticky() {
    const id = this.data.stickyId
    if (!(id > 0)) return
    wx.reLaunch({ url: '/pages/team/team?companyId=' + id })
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
          wx.reLaunch({ url: '/pages/team/team?companyId=' + id })
        }
      },
    })
  },

  // 清除本机粘滞并刷新：让用户能从「上次企业」回到门户重新选。
  resetSticky() {
    resetCompanyBinding()
    this.setData({ stickyId: 0, stickyName: '' })
    this.load()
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
