import { request, assetUrl, apiBaseUrl } from '../../../utils/request'
import { onImgFail } from '../../../utils/thumb'
import { wxLoginCode } from '../../../utils/wechat'
import { goAdminArea } from '../../../utils/adminEntry'
import { adminRequest, hasAdminToken } from '../../../utils/adminRequest'
import { wxEnvVersion } from '../../../utils/config'
import { SOURCE_COMPANY_ID } from '../../../utils/sourceConfig'
import { BUILD_HASH, BUILD_TIME } from '../../../utils/buildInfo'
import { probePosterFontsOnPage } from '../../../utils/posterFontDiag'

// 独立版企业门面副标题缺省文案（0113，与后端 model.DefaultMPOrgTagline 同文案）：
// 后台未配置或老后端未下发 orgTagline 时用这一句，升级零视觉突变。
const DEFAULT_ORG_SUBTITLE = '企业专属数字名片 · 连接每一次商务相遇'

// 员工「我的」页（tabBar）：未登录给登录 / 申请开通入口，已登录给名片与账号操作。
// 数据在 onShow 拉取而非 onLoad——从登录页 / 编辑页返回时需要刷新登录态与资料。
Page({
  data: {
    me: null as any,
    // 前端包版本戳（buildInfo 盖章值），底部小字显示 + 长按弹诊断窗
    buildStamp: BUILD_HASH,
    // 版本诊断自定义弹窗：结构化分组展示 + 一键复制。
    // 不用 wx.showModal——它把多行文本挤成一坨、无法对齐、也没有复制按钮。
    diagVisible: false,
    // [{ label: '前端包', rows: [{ k, v }...] }, ...]
    diagGroups: [] as Array<{ label: string; rows: Array<{ k: string; v: string }> }>,
    diagText: '',
    diagCopied: false,
    // 有待审名片修改时为 true：「编辑名片」单元格显示「审核中」
    pendingModify: false,
    // 是否已绑定微信：由 /api/employee/me 根级下发，「微信一键登录」单元格据此显示状态。
    // 不用 me.openid 是否为空来判断——那是后端的承载字段，产品语义不该由前端猜。
    wechatBound: false,
    // 小程序「我的」页五项菜单授权：由 /api/employee/me 根级下发，按员工逐个授权。
    // 默认两组相反——海报/统计开（本职功能），团队/管理员登录/访客线索关（额外能力）。
    // 用 showXxxEntry 而不是塞进 me：授权是根级配置，不动 Employee 契约。
    showPosterEntry: true,
    // 「每日换一张」提醒（第二百零九轮）：/api/employee/me 根级 posterRemind，
    // 当天尚未保存海报时为 true，「生成海报」单元格旁显示「今日新」。
    posterRemind: false,
    showTeamEntry: false,
    showStatEntry: true,
    showAdminEntry: false,
    showLeadEntry: false,
    // 0096：企业是否开放员工自选整体风格 / 名片卡背景（/api/employee/me 根级下发）。
    // 两个都为 false 时「名片样式」入口不出现——企业已统一配置，不给员工一个点进去
    // 全是灰的页面。缺省 false（旧后端不下发时入口自然隐藏）。
    staffStyleEnabled: false,
    staffCardBgEnabled: false,
    // 绑定请求在途：防连点（连点会连发两个 code，后一个必然失效并报错）
    bindingWechat: false,
    pwdVisible: false,
    pwdSaving: false,
    pwd: { oldPwd: '', newPwd: '', confirmPwd: '' },
    // 头像加载失败的地址：WXML 用 `me.avatar && avatarFail !== me.avatar` 判断
    // （见 utils/thumb.ts onImgFail——记 URL 而不是布尔标记，换头像自动重试）
    avatarFail: '',
    // 企业管理员入口的文案按这个状态切换。只认 adminToken，绝不拿 me（员工登录态）
    // 或 empToken 推——两套身份通道严格分离，「我在『我的』里登过员工」不能证明是管理员。
    adminLoggedIn: false,
    // 待联系线索数：只用于「数据」分组里那行角标。
    // 单独记 leadCountFailed：请求抛错 / code!=0 / 后端没下发 summary 都算「没读到」，
    // 不能把 leadNew 的初始 0 当真实值——那会让有线索的员工以为没人找过自己。
    // 「我的」页主职是名片与账号，所以不弹窗打断，只在角标处显式提示读取失败。
    leadNew: 0,
    leadCountFailed: false,
    // 新线索提醒开关已搬到访客线索页（随 showLeadEntry 菜单联动），
    // 本页只保留 leadNew 角标，不再持有开关态。
    // 「注册我的企业名片」入口：仅平台级小程序（SOURCE_COMPANY_ID=0）且后台开放时显示。
    // 企业自有小程序写死企业，不该出现「注册别家企业」的入口。
    showCompanyRegister: false,
    // 独立版（SOURCE_COMPANY_ID !== 0）未登录首屏的企业身份锚点。
    // 独立版不走 company-switch，由本页读一次 /api/company 取本企业简称与 LOGO 作卡头；
    // 平台版由企业切换条承担身份选择，不读这一份（避免与用户粘滞选择打架）。
    isStandalone: SOURCE_COMPANY_ID !== 0,
    orgName: '',
    // 企业门面副标题（0113）：/api/company.orgTagline，空回落默认一行文案。
    orgSubtitle: DEFAULT_ORG_SUBTITLE,
    orgLogo: '',
    orgInitial: '',
    // LOGO 加载失败记 URL（见 utils/thumb.ts onImgFail），失败退到首字占位
    orgLogoFail: '',
    // 平台版未登录态品牌引导文案，读后台「门户介绍文案」，留空回退内置 slogan
    portalIntro: '',
    // 企业管理入口的待办角标：与工作台同口径（开通申请 / 名片修改 / 线索 / 违规图片），
    // 四支来源全部成功才置 adminTodoReady，避免把「没查到」误报成「0 项待办」。
    adminTodoTotal: 0,
    adminTodoReady: false,
  },
  onShow() {
    // 每次显示都重读：管理员登录 / 退出 / 401 清令牌都发生在别的页面，返回本页时
    // 文案必须跟着变，只在 onLoad 算一次会出现「已退出仍显示旧入口」。
    this.setData({ adminLoggedIn: hasAdminToken() })
    this.loadMe()
    this.loadRegisterConfig()
    void this.loadOrgIdentity()
    void this.loadAdminTodoBadge()
  },
  // 读公开配置决定注册入口是否显示、品牌引导文案是否跟随后台。
  // no-store 端点，每次 onShow 读真实值，运营在后台开关后重新进「我的」即生效。
  // 只在平台包读，企业包恒不显示。
  async loadRegisterConfig() {
    if (SOURCE_COMPANY_ID !== 0) {
      this.setData({ showCompanyRegister: false, portalIntro: '' })
      return
    }
    void this.loadPortalIntro()
    try {
      const r = await request('GET', '/api/company-register/config')
      this.setData({ showCompanyRegister: r && r.code === 0 && r.enabled === true })
    } catch {
      this.setData({ showCompanyRegister: false })
    }
  },
  // 独立版未登录首屏的企业身份行：仅编译期锁死单企业时读本企业公开信息。
  // 成功一次即缓存到实例（企业身份编进包里不会变，onShow 反复触发不必重拉）；
  // 读不到（接口失败 / 无企业名）静默不渲染整行——它只是归属锚点，不阻塞登录 / 申请。
  async loadOrgIdentity() {
    if (SOURCE_COMPANY_ID === 0) return
    if ((this as any)._orgLoaded) return
    try {
      const r: any = await request('GET', '/api/company')
      const d = (r && r.code === 0 && r.data) || {}
      const name = String(d.shortName || d.name || '').trim()
      if (!name) return
      ;(this as any)._orgLoaded = true
      this.setData({
        orgName: name,
        orgSubtitle: String(d.orgTagline || '').trim() || DEFAULT_ORG_SUBTITLE,
        orgLogo: d.logo ? assetUrl(d.logo) : '',
        orgInitial: name.slice(0, 1),
        orgLogoFail: '',
      })
    } catch {
      // 静默：企业身份行缺失时仍保留登录 / 申请主链路
    }
  },
  // 平台版切换所属企业：组件自身已更新当前企业名与粘滞，这里只刷新与租户相关的
  // 公开配置（注册开关 / 门户介绍文案），保证返回企业名片墙时也落同一租户。
  onCompanyChange() {
    void this.loadRegisterConfig()
  },
  async loadPortalIntro() {
    try {
      const r = await request('GET', '/api/public/settings')
      this.setData({ portalIntro: r && typeof r.portal_intro_desc === 'string' ? r.portal_intro_desc : '' })
    } catch {
      this.setData({ portalIntro: '' })
    }
  },
  // 企业管理入口待办角标：仅 adminToken 存在时才查，口径与 pages/admin/home/home.ts 一致。
  // 用 adminRequest（adminToken 通道），绝不碰员工 empToken；任一来源失败就不显示数字，
  // 避免「读取失败」被说成「没有待办」。
  async loadAdminTodoBadge() {
    if (!hasAdminToken()) {
      this.setData({ adminTodoTotal: 0, adminTodoReady: false })
      return
    }
    const one = (path: string, query?: any) =>
      adminRequest('GET', path, query).catch(() => ({ code: -1 }))
    const [open, modify, sec, leads] = await Promise.all([
      one('/api/admin/apply/open', { page: 1, size: 1, status: 'pending' }),
      one('/api/admin/apply/modify', { page: 1, size: 1, status: 'pending' }),
      one('/api/admin/media-checks/config'),
      one('/api/admin/leads', { page: 1, size: 1 }),
    ])
    const secOff = sec.code === 0 && (sec as any).data && (sec as any).data.enabled === false
    const ready = open.code === 0 && modify.code === 0 && leads.code === 0 &&
      (secOff || sec.code === 0)
    const num = (v: any) => Number(v) || 0
    const total = ready
      ? num((open as any).total) + num((modify as any).total)
        + (secOff ? 0 : num((sec as any).data && (sec as any).data.risky))
        + ((leads as any).summary ? num((leads as any).summary.new) : 0)
      : 0
    this.setData({ adminTodoTotal: total, adminTodoReady: ready })
  },
  async loadMe() {
    const token = wx.getStorageSync('empToken')
    if (!token) {
      this.setData({
        me: null, pendingModify: false, wechatBound: false, leadNew: 0, leadCountFailed: false,
        showPosterEntry: true, posterRemind: false, showTeamEntry: false, showStatEntry: true, showAdminEntry: false, showLeadEntry: false,
        staffStyleEnabled: false, staffCardBgEnabled: false,
      })
      return
    }
    const r = await request('GET', '/api/employee/me')
    if (r.code === 0 && r.data) {
      // 记到 globalData：「我的名片」switchTab 回名片页时按这个编号取数
      const app = getApp() as any
      app.globalData.myStaffId = r.data.staffId
      // 头像为后端相对路径，端上拼绝对（小程序 <image src> 不认相对）
      r.data.avatar = assetUrl(r.data.avatar)
      this.setData({
        me: r.data,
        pendingModify: !!r.pendingModify,
        wechatBound: !!r.wechatBound,
        // 三态兜底：海报/统计「缺字段」回退 true（本职功能默认给），团队/管理员回退 false。
        // 用 === true 而不是 !!：字符串 'false' 在 !! 下是 true，会把没授权的人放进来。
        // 显式 false 一律尊重——关掉就是关掉，不因为"默认开"而被覆盖。
        showPosterEntry: r.showPosterEntry === undefined ? true : r.showPosterEntry === true,
        posterRemind: r.posterRemind === true,
        showTeamEntry: r.showTeamEntry === true,
        showStatEntry: r.showStatEntry === undefined ? true : r.showStatEntry === true,
        showAdminEntry: r.showAdminEntry === true,
        // 访客线索默认不显示：字段缺失一律 false（额外能力，0077）。
        showLeadEntry: r.showLeadEntry === true,
        // 0096：员工自助开关，字段缺失一律 false（企业未开放）。
        staffStyleEnabled: r.staffStyleEnabled === true,
        staffCardBgEnabled: r.staffCardBgEnabled === true,
      })
      // 线索计数与名片信息互不阻塞：分开拉，失败只在角标处显式提示，不拖垮整页。
      // 0077：菜单默认不显示，未授权时不发这个请求——菜单都没有，拉取纯属浪费。
      if (r.showLeadEntry === true) void this.loadLeadCount()
    } else {
      // token 失效（拦截器已清 storage）：回到未登录态
      this.setData({
        me: null, pendingModify: false, wechatBound: false, leadNew: 0, leadCountFailed: false,
        showPosterEntry: true, posterRemind: false, showTeamEntry: false, showStatEntry: true, showAdminEntry: false, showLeadEntry: false,
        staffStyleEnabled: false, staffCardBgEnabled: false,
      })
    }
  },

  // 待联系线索数：只取根级 summary.new，size=1 不为拿列表。
  // 三态必须分清：读到 N 条 / 读到 0 条 / 没读到。旧实现 catch 空且 code!=0 不处理，
  // 三者都会停在初始 leadNew=0，WXML 的 wx:if 不渲染——员工以为没人找过自己，
  // 商机就这么漏掉。失败只标 leadCountFailed，不弹窗：这一行本身可点进线索页看真实列表。
  async loadLeadCount() {
    try {
      const r = await request<any>('GET', '/api/employee/leads', { page: 1, size: 1 })
      if (r && r.code === 0 && r.summary) {
        this.setData({ leadNew: Number(r.summary.new) || 0, leadCountFailed: false })
        return
      }
      this.setData({ leadCountFailed: true })
    } catch {
      this.setData({ leadCountFailed: true })
    }
  },
  // 绑定微信：绑定后下次可直接「微信一键登录」，不用再记密码。
  //
  // 已绑定时不再重复绑定（重复绑定只是把同一个 openid 又写一遍，没有意义），
  // 改为说明「怎么换微信」——换微信的正确做法是用新微信登录 → 提示未绑定 →
  // 密码登录 → 在这里重新绑定，新 openid 覆盖旧的。所以不需要「解绑」按钮。
  async onBindWechat() {
    if (this.data.wechatBound) {
      wx.showModal({
        title: '已绑定微信',
        content: '当前微信已绑定本账号，下次登录可直接点「微信一键登录」。换微信时：用新微信进入本页重新绑定即可，旧微信会自动失效。',
        showCancel: false,
      })
      return
    }
    if (this.data.bindingWechat) return
    this.setData({ bindingWechat: true })
    try {
      const code = await wxLoginCode()
      if (!code) {
        wx.showToast({ title: '获取微信信息失败，请重试', icon: 'none' })
        return
      }
      const r = await request('POST', '/api/employee/wechat/bind', { code })
      if (r.code === 0) {
        this.setData({ wechatBound: true })
        wx.showToast({ title: '已绑定', icon: 'success' })
        return
      }
      // 用 modal 而不是 toast：绑定失败的原因（这个微信已绑了别的账号）需要完整说明，
      // toast 单行会被截断，用户只看到半句
      wx.showModal({ title: '绑定失败', content: r.msg || '请稍后重试', showCancel: false })
    } catch {
      wx.showToast({ title: '网络异常，请重试', icon: 'none' })
    } finally {
      this.setData({ bindingWechat: false })
    }
  },
  // 下拉刷新：重拉登录态与资料。loadMe 没有整页 loading 态（页内各块各自兜底），
  // 因此不需要 silent；无论成败都收掉顶部指示器。
  async onPullDownRefresh() {
    try {
      await this.loadMe()
    } catch {
      // loadMe 没有内部 try/catch，网络异常会抛到这里；兜住避免未捕获的
      // Promise rejection，错误提示沿用原 onShow 的静默口径
    } finally {
      wx.stopPullDownRefresh()
    }
  },
  // 头像加载失败：记下失败的地址，WXML 据此退到浅底占位（见 utils/thumb.ts）
  onImgFail,
  goLogin() {
    wx.navigateTo({ url: '/pages/employee/login/login' })
  },
  goApply() {
    wx.navigateTo({ url: '/pages/apply/open/open' })
  },
  // 注册自己的企业名片（平台级小程序专属；入口由后台开关控制）
  goCompanyRegister() {
    wx.navigateTo({ url: '/pages/apply/company/company' })
  },
  // 隐私政策页：微信审核要求用户可在应用内查阅隐私保护指引（未登录访客同样可达）
  goPrivacy() {
    wx.navigateTo({ url: '/pages/privacy/privacy' })
  },
  // 返回名片首页。已登录与未登录的语义完全不同，不能一律 navigateBack：
  //   - 未登录的访客：从哪张名片进「我的」就回哪张，navigateBack 复用页面实例即可；
  //   - 已登录的员工：进来时那张可能是后台配的「默认名片」（或别人分享的名片），
  //     他要的是**自己**那张。navigateBack 复用旧实例，staffId 还是那张名片，
  //     onLoad 不会重跑、onShow 又只刷头像不重取名片，于是点「我的名片」毫无反应。
  //     这里必须 reLaunch 重建页面、带上自己的编号，让 onLoad 按新 staffId 取数。
  //     不带 fromEntryCache：否则 index 的 reconcileEntry 会把他纠正回后台默认那位。
  goMyCard() {
    const app = getApp() as any
    const myStaffId = (app && app.globalData && app.globalData.myStaffId) || 0
    if (myStaffId > 0) {
      wx.reLaunch({ url: '/pages/index/index?staffId=' + myStaffId })
      return
    }
    wx.navigateBack({
      delta: 1,
      fail: () => wx.reLaunch({ url: '/pages/index/index' }),
    })
  },
  // 企业管理员审核入口：目标页由 adminEntry 在导航**之前**定好。
  // 旧实现无条件 navigateTo 审核页，让审核页自己 onShow 异步判身份再 redirectTo 登录页，
  // 真机上就是「先闪一下待处理列表」（2026-11-07 反馈）。本页也不发任何登录请求：
  // empToken 是员工身份，不能拿它证明管理员身份，两套令牌通道严格分离。
  async goAdminApply() {
    await goAdminArea()
  },
  // 生成海报（B9）：带本人编号进海报页，canvas 合成后存相册
  goPoster() {
    if (!this.data.me) return
    wx.navigateTo({ url: '/pages/poster/poster?staffId=' + this.data.me.staffId })
  },
  // 0096：名片样式（员工端有限自助）。只在企业开了任一开关时入口可见；
  // 页面内部再按各自开关分别置灰，避免「开了一个维度另一个维度也能改」。
  goStyle() {
    wx.navigateTo({ url: '/pages/employee/style/style' })
  },
  // 团队成员（员工内部页）：只在登录后的「我的」里提供，名片页（访客分享链路）不放这个入口。
  // 企业要让访客看的是**自己员工那张名片**，把「这家公司还有谁」摆在访客眼前等于替企业
  // 做导流决定——很多企业并不希望访客顺手看到别的销售。员工自己有需要时才进。
  //
  // 0114 起这页只服务在职员工（令牌由 utils/request 自动带上，后端据此放行全员名单），
  // 菜单显隐由员工级授权 ShowTeamEntry 控制，与「门户员工名片墙」开关无关；
  // 也不再需要 skipEntryCache 之类的「防默认入口改道」标记——改道逻辑只属于门户页裸启动。
  //
  // 平台版要显式带员工归属的 companyId：不带会落到后端缺省租户，员工令牌与租户对不上
  // 会被后端按匿名口径降级，然后被 team 页送回门户页（点进去像「点了没反应」）。
  goTeam() {
    const cid = Number(this.data.me && this.data.me.companyId) || 0
    wx.navigateTo({ url: '/pages/team/team' + (cid > 0 ? '?companyId=' + cid : '') })
  },
  goEdit() {
    wx.navigateTo({ url: '/pages/employee/edit/edit' })
  },
  goStat() {
    wx.navigateTo({ url: '/pages/employee/stat/stat' })
  },
  // 访客线索：名片主人看谁找过自己。放「数据」分组、排在统计之前——
  // 线索是要动手联系的待办，统计是事后回看，待办该先看到。
  goLeads() {
    wx.navigateTo({ url: '/pages/employee/leads/leads' })
  },
  // 个人信息（原「我的数据」）：查阅/复制本人个人信息（PIPL 查阅复制权）。
  // 改名的原因：原「我的数据」与「数据统计」名字几乎一样，用户分不清；此页实为合规查阅页，非分析报表。
  goMydata() {
    wx.navigateTo({ url: '/pages/mydata/mydata' })
  },
  // 长按底部版本号：真机排查「改了没生效」时一眼区分前端包旧 / 后端配置旧。
  // 前端包版本来自 buildInfo（上传前 stamp_mp_version.sh 盖章），后端侧现场拉一次
  // /api/home-layout 拿真实下发值 + 缓存版本号，避免拿本地猜。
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
      const r = await request('GET', '/api/home-layout')
      if (r && r.code === 0) {
        groups.push({
          label: '后台下发',
          rows: [
            { k: '指示条配色', v: `${r.featDotColor || '(空)'} / ${r.featDotStyle || '(空)'}` },
            { k: '板块标题', v: `${r.achievementTitle || '经典业绩'} / ${r.serviceTitle || '业务服务'}` },
          ],
        })
      } else {
        groups.push({ label: '后台下发', rows: [{ k: '读取结果', v: `失败${r && r.msg ? '：' + r.msg : ''}` }] })
      }
    } catch {
      groups.push({ label: '后台下发', rows: [{ k: '读取结果', v: '请求失败' }] })
    }

    // 本机 Canvas 2D 字体探针：六档实际命中 / 回退字族，真机核对字体切换效果的依据
    groups.push({ label: '海报字体探测', rows: await probePosterFontsOnPage() })

    // 纯文本（制表符对齐）供一键复制，粘到聊天工具即可排查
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
  openPwd() {
    this.setData({ pwdVisible: true, pwd: { oldPwd: '', newPwd: '', confirmPwd: '' } })
  },
  closePwd() {
    this.setData({ pwdVisible: false })
  },
  onPwdInput(e: any) {
    const field = e.currentTarget.dataset.field
    const pwd = this.data.pwd as any
    pwd[field] = e.detail.value
    this.setData({ pwd })
  },
  async submitPwd() {
    const { oldPwd, newPwd, confirmPwd } = this.data.pwd
    if (!oldPwd || !newPwd) {
      wx.showToast({ title: '请填写原密码与新密码', icon: 'none' })
      return
    }
    if (newPwd.length < 6) {
      wx.showToast({ title: '新密码至少 6 位', icon: 'none' })
      return
    }
    if (newPwd !== confirmPwd) {
      wx.showToast({ title: '两次输入的新密码不一致', icon: 'none' })
      return
    }
    this.setData({ pwdSaving: true })
    try {
      const r = await request('PUT', '/api/employee/password', { old: oldPwd, new: newPwd })
      if (r.code === 0) {
        wx.showToast({ title: '已修改，请重新登录' })
        this.setData({ pwdVisible: false })
        // 改密后安全戳自增，旧令牌已失效：直接清本地态回未登录
        setTimeout(() => this.logout(true), 800)
      } else {
        wx.showToast({ title: r.msg || '修改失败', icon: 'none' })
      }
    } finally {
      this.setData({ pwdSaving: false })
    }
  },
  // 「退出登录」按钮的 tap 入口：bindtap 会把事件对象作为首个实参传给 handler，
  // 若直接把按钮绑到 logout，silent 会被这个事件对象（truthy）顶成「静默」，
  // 成功提示就永远不弹。这里显式转成 logout(false)，把「用户主动退出」与「改密后的静默登出」区分干净。
  onLogoutTap() {
    this.logout(false)
  },
  // 退出登录：清令牌 + globalData.myStaffId，回到未登录态
  logout(silent = false) {
    const app = getApp() as any
    app.globalData.myStaffId = 0
    wx.removeStorageSync('empToken')
    wx.removeStorageSync('empRefreshToken')
    // 四项授权状态也要清：它们是「这个员工」的授权，退出后若残留，
    // 下一个在本机登录的人（可能是另一个员工）会看到不属于他的入口。
    this.setData({
      me: null, pendingModify: false, pwdVisible: false, leadNew: 0, leadCountFailed: false,
      showPosterEntry: true, posterRemind: false, showTeamEntry: false, showStatEntry: true, showAdminEntry: false, showLeadEntry: false,
        staffStyleEnabled: false, staffCardBgEnabled: false,
    })
    if (!silent) wx.showToast({ title: '已退出登录' })
  },
  // 注销账号（PIPL 删除权）：删除本人员工记录及关联 PII。
  //
  // 这是**不可恢复**的特权动作——一旦注销，名片与管理后台账号都没了。
  // 因此走两次强确认：第一次讲清后果，第二次用「确认注销」红字按钮再次确认，
  // 避免手滑误删（一次确认在微信里太容易直接点掉）。
  cancelAccount() {
    wx.showModal({
      title: '注销账号',
      content: '注销后你的电子名片、账号与全部个人信息将被永久删除，且不可恢复。确定要继续吗？',
      confirmText: '继续注销',
      confirmColor: '#e64340',
      success: (r1) => {
        if (!r1.confirm) return
        wx.showModal({
          title: '确认注销',
          content: '最后确认：此操作不可撤销，你的所有数据将被清除。',
          confirmText: '确认注销',
          confirmColor: '#e64340',
          success: async (r2) => {
            if (!r2.confirm) return
            const res = await request('POST', '/api/employee/me/cancel')
            if (res.code === 0) {
              // 注销成功：清本地登录态并回名片首页（未登录态）
              wx.removeStorageSync('empToken')
              wx.removeStorageSync('empRefreshToken')
              const app = getApp() as any
              if (app) app.globalData.myStaffId = 0
              wx.showToast({ title: '账号已注销', icon: 'success' })
              setTimeout(() => wx.reLaunch({ url: '/pages/index/index' }), 800)
            } else {
              wx.showToast({ title: res.msg || '注销失败', icon: 'none' })
            }
          },
        })
      },
    })
  },
})
