// 团队成员：员工内部页（从「我的 → 团队成员」进入；员工级授权 ShowTeamEntry 控制入口）。
//
// 0114 语义收口后的边界（别改回去）：
//  1. 本页**不再是**裸启动落地页——独立版 entryPagePath 是企业门户页
//     （pages/company-card），平台版是门户企业列表（pages/portal/portal）。
//     裸启动落点与「指定员工名片页」改道都由门户页负责。
//  2. 本页只服务**本企业在职员工**：进页先本地看有没有员工令牌，后端再按
//     /api/team 回包的 viewerIsStaff 复核（令牌过期 / 停用 / 跨租户都会被降级）；
//     只要不是员工口径就 reLaunch 回裸启动落点，不停在员工内部页上。
//  3. 名单**不受**「门户员工名片墙」开关（showTeamWall）影响：那个开关只管企业
//     门户页是否对匿名访客露出员工名单；有「团队成员」菜单的员工始终能看到全员。
//  4. 只画公开字段（姓名/职位/头像/编号）——后端也做了白名单，两边都不能松；
//     跳名片页要带上 companyId（平台模式不传会落到 1 号企业）。
//  5. 员工内部页，不提供转发（onShareAppMessage 已移除 + hideShareMenu）：
//     转发出去的落点必须是企业门户页，而不是一份员工名单。
//
// 分页与搜索（2026-10-30）：
//   - 原来这一页一次拉全员（后端上限 300），500 人以上的企业只能看到前 300 位，
//     而且没有任何入口看到剩下的人——等于不能用。现在改成**首屏一页 60** +
//     「查看全部 N 位同事」进 pages/team/all 做滚动加载；
//   - 搜索框就地搜索（同一个接口带 keyword），只拉第一页；想看全部匹配结果
//     同样走「查看全部」并带上关键字。
//   - 首屏只拉 60 而不是 300：大企业首屏不必等 300 条 JSON 解析完才出画面。
import { request, assetUrl } from '../../utils/request'
import { thumbnailURL, onThumbError, onImgFail } from '../../utils/thumb'
import { FALLBACK_BRAND, applyBrandTitle, startupBrandName } from '../../utils/brand'
import { mapTeamList, teamParams, hasMoreOf } from '../../utils/team'
import { entryLandingUrl } from '../../utils/entry'
import { getCompanyId, setCompanyId } from '../../utils/tenant'
import { SOURCE_COMPANY_ID } from '../../utils/sourceConfig'
import { bindTheme } from '../../utils/theme'
import { latestGuard, isSuperseded } from '../../utils/latest'
import { apiDiagLines } from '../../utils/diag'

// 系统导航栏兜底清理（team.json 已改 custom 导航，正常情况用不到）。
// 保留这里的 setNavigationBarTitle 是为了老基础库 / 调试器里万一仍画出
// 系统栏时不闪「团队成员」；真正的首帧保证来自 team.json 不再写静态标题。
function setNavTitle(title: string) {
  try {
    wx.setNavigationBarTitle({ title })
  } catch {
    // 标题是装饰，失败不能影响主流程
  }
}

// 当前页面栈长度。包一层是因为 getCurrentPages 不是所有运行时都有
// （单元测试 / 早期调试环境里直接 undefined），拿不到时按 1 处理——
// 等价于「没有上一页」，不显示返回按钮，比抛错让整页白屏安全得多。
function stackLength(): number {
  try {
    if (typeof getCurrentPages !== 'function') return 1
    const pages = getCurrentPages()
    return Array.isArray(pages) ? pages.length : 1
  } catch {
    return 1
  }
}

Page({
  data: {
    themeClass: '',
    list: [],
    total: 0,
    // 还有更多人（后端 hasMore）：底部据此显示「查看全部 N 位同事」。
    // 不能用 total > list.length 推——搜索时 total 是匹配总数，list 只有第一页，
    // 两者相减得到的是「没加载的匹配数」，不是「还有更多人」这个布尔语义。
    hasMore: false,
    // 搜索关键字（input 的 value 双向绑定）
    keyword: '',
    // 已提交给接口的关键字：与 keyword 分开，避免用户边打字边发请求
    // （输入框里正在输入的字符还没确认，不该触发网络请求）
    activeKeyword: '',
    // 企业抬头：**初始为空，等接口回来再填**。
    //
    // 这里原来写的是 FALLBACK_BRAND（产品名「微传名片」）。问题在于：企业配了
    // 「默认进某位员工名片」时，这一页只是个中转站，弱网下会停 1~3 秒，
    // 访客看到的就是「微传名片 + 加载中」——自家公司的小程序顶着平台名，
    // 既莫名其妙，也像是没配置好（2026-11-04 反馈）。
    // 空串时 WXML 整块不渲染（见 team.wxml 的 wx:if），加载期只剩一个干净的加载提示。
    // 真拿不到企业名时的兜底仍然保留，在 load() 里——那时至少是「加载完了但没有名字」，
    // 和「还没加载完」是两回事。
    title: '',
    logo: '',
    // LOGO 加载失败的地址：WXML 用 `logo && logoFail !== logo` 判断是否还画它
    // （见 utils/thumb.ts onImgFail——记 URL 而不是布尔标记，换 LOGO 自动重试）
    logoFail: '',
    companyId: 0,
    loading: true,
    // 启动遮罩：首帧标题在模块求值阶段同步解析，不等 onLoad 再 setData。
    // 最高优先级是 app.json 里的小程序名称——企业单独发布时改的就是那里；
    // 后台 brand_name 是平台品牌，不能盖过它（见 utils/brand.ts startupBrandName）。
    bootTitle: startupBrandName(),
    bootVisible: true,
    bootFade: false,
    // 自定义导航（team.json navigationStyle=custom）：状态栏高度与整体高度。
    // 系统导航栏在页面脚本执行前就会按 json 画出来，onLoad 里 setNavigationBarTitle
    // 已经来不及——真机仍会闪一帧静态「团队成员」。改成自绘后，标题完全由页面控制。
    statusBarHeight: 20,
    navHeight: 64,
    // 自绘导航标题：与启动遮罩同源，首屏取 app.json 的小程序名称，
    // 确认停在本页后换成企业简称，错误态换成中性标题。
    // 保证遮罩淡出那一刻标题不会从空跳到有，中间不闪第二帧。
    navTitle: startupBrandName(),
    // 首屏决策态：还不知道这是不是员工本人（要不要停在本页）。
    // 初始必须为 true——决策出来前不能露出任何企业内容（导航栏、搜索框、
    // LOGO、宫格都不行），否则弱网下会一段段冒出来，最后再整页跳走。
    // 只有确认「停在本页」或「出错」时才落 false；送客回门户态保持 true 直到页面卸载。
    booting: true,
    // 正在把非员工访客送回裸启动落点（门户页）：整页不渲染任何内容，
    // 否则会先闪一下员工名单（甚至闪一句「还没有可展示的名片」）再跳走。
    redirecting: false,
    error: false,
    // 失败诊断行：错误态页面直接渲染，审核驳回截图即可判读是哪一类失败。
    errorDiag: [] as string[],
    // 企业不存在 / 已停用（后端 code=1），与「公司暂时没有员工」区分开
    unavailable: false,
    // 是否显示导航栏返回按钮：只有「页面栈里真有上一页」时才显示。
    // 裸启动（扫码 / 直接打开）与 reLaunch 进来时栈里没有可返回的页面，
    // 画一个点了没反应的返回比不画更糟。见 onLoad 里怎么判定。
    canBack: false,
    // 空态「返回企业列表」出口：只在平台包显示。企业包源码锁死一家企业、
    // 根本没有「企业列表」可回，给这个键等于死键。
    // 判据用编译期 SOURCE_COMPANY_ID，不用运行时 companyId（平台包裸启动是 0，
    // 但一旦粘滞过某企业就 >0，用它判断会让出口时有时无）。
    emptyExit: SOURCE_COMPANY_ID === 0,
  },

  // 搜索 / 清空 / 下拉刷新共用一个守门：连续换关键字时，旧关键字的响应晚回
  // 会把列表填回旧结果（用户点中的人反而不在列表里），且不报错、不打日志。
  guard: null as any,

  onUnload() {
    this.guard?.cancel()
  },

  // 遮罩淡出结束后才撤节点。没有定时器：transitionend 没触发时它只是
  // opacity:0 + pointer-events:none 的空壳，不会再挡住任何点击。
  onBootFadeEnd() {
    if (!this.data.booting && this.data.bootFade) {
      this.setData({ bootVisible: false, bootFade: false })
    }
  },
  // catchtouchmove 需要在页面里有对应处理函数，否则控制台会报 noop is not a function。
  noop() {},

  // 返回上一页（从「我的 → 团队成员」进来的场景）。
  // 兜底：栈顶其实没有上一页时（极端情况下 getCurrentPages 与渲染时机错位）
  // 走 reLaunch 回名片页，而不是让按钮点了毫无反应。
  goBack() {
    wx.navigateBack({
      delta: 1,
      fail: () => wx.reLaunch({ url: '/pages/index/index' }),
    })
  },

  // 空态出口：平台包从门户点进一家空企业时，栈里只有本页（门户是 reLaunch 进来的），
  // navigateBack 无处可退。直接 reLaunch 回门户，让访客重新选一家企业。
  onEmptyExit() {
    if (!this.data.emptyExit) return
    wx.reLaunch({ url: '/pages/portal/portal' })
  },

  onLoad(query: any) {
    // 先算租户与搜索态：缓存命中时不需要量状态栏 / 绑主题 / 建请求守门。
    // 这几步加起来在弱机上正好是一帧，而这一页注定要被 reLaunch 掉。
    const cid = parseInt((query && query.companyId) || '0', 10)
    // 0090：扫企业码进来时 scene / 参数带 from=company；改道到默认员工名片时
    // 必须把来源一路透传下去，否则企业码流量在来源分布里会静默归成 unknown。
    const rawScene = String((query && query.scene) || '')
    let sceneStr = rawScene
    try { sceneStr = decodeURIComponent(rawScene) } catch {}
    ;(this as any)._fromCompany = (query && query.from === 'company') || /from=company/.test(sceneStr)
    // 门户选企业 / 扫码进入团队页即写粘滞：用户不必再点开某位员工名片才绑定租户，
    // 直接去「我的」登录或申请也能落到刚选的企业（独立版内部忽略，不受影响）。
    if (cid > 0) setCompanyId(cid)
    const kw = ((query && query.keyword) || '').trim()

    // 首帧标题已在 data 里同步解析好；只有运行时配置与模块求值那一刻不同才补一次。
    const bootTitle = startupBrandName()
    if (bootTitle !== this.data.bootTitle) this.setData({ bootTitle })

    // 兼容旧基础库 / 调试器：自定义导航被忽略时先抹掉静态标题。
    // 真正的首帧保证来自 team.json 不再写死标题。
    setNavTitle('')

    // 员工内部页：关掉转发菜单（旧版本分享出去的 /pages/team/team 链接落到这里
    // 也会被下面的员工口径送回门户页）。
    try { wx.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] }) } catch {}

    // 没有员工令牌：不用等接口，直接送回裸启动落点（门户页 / 门户企业列表）。
    // 令牌存在但已过期 / 员工已停用的情况由 /api/team 的 viewerIsStaff 复核兜住。
    if (!wx.getStorageSync('empToken')) {
      this.leaveToPortal()
      return
    }

    // 到这里才确认本页可能真的要留下：主题、状态栏、请求守门都属于墙态成本。
    bindTheme(this)
    // 自定义导航先量状态栏：避免在刘海屏上把标题顶到状态栏里。
    // 失败时用 20/64 的保守值，与 wxml 初值一致。
    let sb = 20
    try {
      const info = wx.getSystemInfoSync()
      if (info && info.statusBarHeight) sb = info.statusBarHeight
    } catch {}
    this.setData({
      statusBarHeight: sb,
      navHeight: sb + 44,
      // 启动标题取 app.json 配置名；墙态拿到企业名后会被 load() 覆盖。
      navTitle: bootTitle,
      // 返回按钮只在「栈里真有上一页」时出现（从「我的」navigateTo 进来）。
      //
      // 为什么用 getCurrentPages 而不是自己传一个 from 参数：上一页可能是「我的」，
      // 也可能是任何 navigateTo 过来的页面（比如以后加的入口），栈长度是唯一不需要
      // 逐个入口维护的判据。裸启动 / 扫码 / reLaunch 改道进来的栈长度恒为 1，
      // 正好都不会误显示一个返回不了的箭头。
      canBack: stackLength() > 1,
    })
    if (!this.guard) this.guard = latestGuard()

    // 平台模式下企业可能由扫码 scene 带进来；query 里的 companyId 只用于
    // 兜底展示，实际请求的 companyId 由 utils/request 按租户语义统一注入。
    const patch: Record<string, unknown> = {}
    if (cid > 0) patch.companyId = cid
    // 从「查看全部」返回时把关键字带回来，否则用户会以为自己搜的东西丢了
    if (kw) patch.keyword = patch.activeKeyword = kw
    if (Object.keys(patch).length) this.setData(patch)

    this.load()
  },

  // 员工内部页对非员工不可见：送回裸启动落点。
  // 独立版 → 企业门户页（pages/company-card）；平台版 → 门户企业列表。
  // 保持 redirecting 态（整页不渲染、启动遮罩不淡出），避免先闪一下名单再跳走。
  leaveToPortal() {
    this.setData({ redirecting: true, loading: false })
    wx.reLaunch({ url: entryLandingUrl(this.data.companyId || getCompanyId()) })
  },

  // 下拉刷新走 silent：不把整页切成「加载中」，否则内容会闪一下再回来。
  async load(opts?: { silent?: boolean }) {
    if (!this.guard) this.guard = latestGuard()
    const guard = this.guard
    const sig = guard.next()
    const patch: Record<string, unknown> = { error: false, unavailable: false }
    if (!opts || !opts.silent) patch.loading = true
    this.setData(patch)
    try {
      const params = teamParams(1, this.data.activeKeyword)
      let r: any
      try {
        r = await request('GET', '/api/team', params, sig)
      } catch (firstErr) {
        // 首次网络失败自动重试一次，再失败才落 error 态。
        // 裸启动（审核员直接打开 / 扫体验版码）没有扫码参数，第一屏全靠这一趟请求；
        // 网关层偶发 5xx / 回源抖动（本项目域名走 CF，国内线路有记录的不稳定）
        // 会让它直接显示「网络异常，加载失败」，审核据此判「首页无法加载」。
        // 一次有界重试足以吸收这类瞬时抖动；仍失败由外层 catch 落既有错误态，
        // 不改业务语义（code!=0 依旧是「该企业暂不可用」，不重试）。
        if (isSuperseded(firstErr) || !guard.isCurrent(sig)) return
        await new Promise((resolve) => setTimeout(resolve, 500))
        if (!guard.isCurrent(sig)) return
        r = await request('GET', '/api/team', params, sig)
      }
      // 旧轮响应（或已被取消后仍回来的）一律不写回：包括下面的员工身份判定——
      // 否则用旧关键字发起的请求会把正在搜人的访客送出本页。
      if (!guard.isCurrent(sig)) return
      if (r.code !== 0) {
        // 企业不存在 / 停用：这不是网络问题，重试也没用，给明确说法
        // 决策已结束（落在错误态），booting 必须收掉，否则错误页也被启动遮罩挡住。
        setNavTitle('团队成员')
        this.setData({
          booting: false,
          bootFade: true,
          loading: false,
          unavailable: true,
          navTitle: '团队成员',
        })
        return
      }
      const comp = r.company || {}
      // 后端复核员工身份：令牌过期 / 员工已停用 / 平台版跨租户都会把
      // viewerIsStaff 置 false。这时把访客送回门户页，不停在员工内部页上。
      // 只有后端明确 false 才拦（旧后端没有这个字段时保持原行为，不至于把员工挡在外面）。
      if (r.viewerIsStaff === false) {
        this.leaveToPortal()
        return
      }
      const list = mapTeamList(r.data)
      const total = Number(r.total) || 0
      const title = comp.shortName || comp.fullName || FALLBACK_BRAND
      this.setData({
        // 到这里才确认「本页就是最终落点」：一次性放出企业抬头、搜索框与宫格。
        // 图片仍会异步到达，但至少不再出现「先标题、再搜索、再 LOGO、再列表」的
        // 分帧拼装感——结构同一帧出现，只有图片本身渐进解码。
        booting: false,
        bootFade: true,
        navTitle: title,
        list,
        total,
        hasMore: hasMoreOf(r),
        title,
        logo: assetUrl(comp.logo),
        // 抬头里的 id 比 query 更权威（后端按实际生效租户回传）
        companyId: Number(comp.id) || this.data.companyId,
        loading: false,
      })
      // 导航栏标题与页面抬头一致；企业信息为空时回落品牌名
      applyBrandTitle({ shortName: comp.shortName, fullName: comp.fullName })
    } catch (e) {
      // 被取消 / 已被新轮取代：不是故障，别把整页打成错误态，也别清掉新轮的 loading
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      setNavTitle('团队成员')
      this.setData({
        booting: false,
        bootFade: true,
        loading: false,
        error: true,
        navTitle: '团队成员',
        errorDiag: apiDiagLines(e, '团队成员 /api/team'),
      })
    }
  },

  // 下拉刷新：静默重拉，无论成败都收掉顶部指示器（不收会一直挂着转）。
  async onPullDownRefresh() {
    try {
      await this.load({ silent: true })
    } catch {
      // 错误态由 load 自己落（error 标记）；这里只兜网络异常，
      // 避免 onPullDownRefresh 抛出未捕获的 Promise rejection
    } finally {
      wx.stopPullDownRefresh()
    }
  },

  // ---- 搜索 ----
  //
  // 输入时不发请求（每敲一个字就打一次接口，既费流量又会让宫格闪烁）；
  // 只在键盘「搜索」键 / 点搜索按钮时提交。
  onKeywordInput(e: any) {
    this.setData({ keyword: (e && e.detail && e.detail.value) || '' })
  },

  onSearch() {
    const kw = (this.data.keyword || '').trim()
    if (kw === this.data.activeKeyword) return
    this.setData({ activeKeyword: kw })
    this.load()
  },

  onClearSearch() {
    if (!this.data.activeKeyword && !this.data.keyword) return
    this.setData({ keyword: '', activeKeyword: '' })
    this.load()
  },

  // 进「查看全部」：带上当前企业与已提交的关键字，让全部页接着搜同一个词
  goAll() {
    const cid = this.data.companyId
    const kw = this.data.activeKeyword
    const qs =
      (cid > 0 ? 'companyId=' + cid : '') +
      (kw ? (cid > 0 ? '&' : '') + 'keyword=' + encodeURIComponent(kw) : '')
    wx.navigateTo({ url: '/pages/team/all' + (qs ? '?' + qs : '') })
  },

  onTap(e: any) {
    const staffId = parseInt(e.currentTarget.dataset.id, 10) || 0
    if (staffId <= 0) return
    // 带上 companyId：不传的话平台模式下后端会兜到 1 号企业，
    // 点进去看到的是别家公司的人（见 utils/request.ts 的租户注入约定）
    const cid = this.data.companyId
    wx.navigateTo({
      url:
        '/pages/index/index?staffId=' +
        staffId +
        (cid > 0 ? '&companyId=' + cid : '') +
        ((this as any)._fromCompany ? '&from=company' : ''),
    })
  },

  onImgErr: onThumbError,
  onImgFail,
})
