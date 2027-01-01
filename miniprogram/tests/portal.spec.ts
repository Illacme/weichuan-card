// 平台版小程序门户首页（方向 2 + 3）的守门：
//  - 平台包裸启动进门户，企业包进企业门户页（构建期 entryPagePath 分流）；
//  - 门户只列白名单企业，点击写粘滞再跳名片墙；
//  - 扫码入口复用既有绑定函数，不另造一套租户解析；
//  - 介绍文案从公开设置读，空串有端上兜底，不把后台的空值直接显示给访客。
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// portalCompanies.ts 依赖 request.ts（模块加载期调 getApp），这里只取纯函数，
// 用最小桩隔开微信运行时，保证分行规则可直接按真实函数断言。
vi.mock('../utils/request', () => ({
  request: vi.fn(),
  assetUrl: (u: string) => u,
  apiBaseUrl: () => 'https://api.test',
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../..')
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8')

describe('门户首页：页面与构建注入', () => {
  it('真源码含 portal 页面四件套且 entryPagePath 是企业门户页（客户化在产物里）', () => {
    for (const ext of ['ts', 'wxml', 'wxss', 'json']) {
      expect(() => read(`miniprogram/pages/portal/portal.${ext}`), `缺 portal.${ext}`).not.toThrow()
    }
    const app = JSON.parse(read('miniprogram/app.json'))
    expect(app.entryPagePath).toBe('pages/company-card/company-card')
    expect(app.pages).toContain('pages/portal/portal')
  })

  it('构建脚本注入 entryPagePath 且 profile 分流正确', () => {
    const script = read('scripts/build_mp_package.py')
    expect(script).toContain('entryPagePath')
    // 回读校验也要有，否则注入了但写错值没人知道
    expect(script).toMatch(/entryPagePath[^\n]*未注入|entryPagePath[^\n]*校验/)

    const profiles = JSON.parse(read('config/mp-profiles.json'))
    expect(profiles.platform.entryPagePath).toBe('pages/portal/portal')
    expect(profiles.langhui.entryPagePath).toBe('pages/company-card/company-card')
    expect(profiles['weichuan-test'].entryPagePath).toBe('pages/company-card/company-card')
  })

  it('门户页读共享白名单缓存、写粘滞、再跳企业名片页', () => {
    const ts = read('miniprogram/pages/portal/portal.ts')
    const shared = read('miniprogram/utils/portalCompanies.ts')
    expect(shared).toContain('/api/public/portal-companies')
    expect(ts).toContain('fetchPortalCompaniesPage')
    expect(ts).toContain('bindCompanyFromScene')
    expect(ts).toContain('reLaunch')
    expect(ts).toContain('/pages/company-card/company-card')
    // 扫码入口复用同一套绑定：不许在页面里另写正则解析 scene
    expect(ts).toContain('wx.scanCode')
    expect(ts).not.toMatch(/parseCompanyId\s*\(/)
  })

  it('服务端分页：搜索防抖、触底加载更多、懒加载 LOGO，不拉全量', () => {
    const ts = read('miniprogram/pages/portal/portal.ts')
    const wxml = read('miniprogram/pages/portal/portal.wxml')
    expect(ts).toContain('fetchPortalCompaniesPage')
    expect(ts).toContain('SEARCH_DEBOUNCE_MS = 180')
    expect(ts).toContain('onReachBottom')
    expect(ts).toContain('onSearchInput')
    expect(wxml).toContain('bindinput="onSearchInput"')
    expect(wxml).toContain('bindtap="onClearSearch"')
    expect(wxml).toContain('上滑加载更多')
    expect(wxml).toMatch(/<image[^>]*lazy-load[^>]*>/)
  })

  it('门户介绍文案读公开设置，空串有端上兜底且兜底与选定 slogan 一致', () => {
    const ts = read('miniprogram/pages/portal/portal.ts')
    expect(ts).toContain('portal_intro_desc')
    expect(ts).toMatch(/DEFAULT_INTRO|内置|兜底/)
    expect(ts).toContain("DEFAULT_INTRO = '汇聚好企业，连接新机遇'")
    expect(ts).not.toContain('选择企业，查看他们的名片与服务')
  })

  // app.json 无 tabBar，门户若不给出「我的」入口，平台版访客就无法员工登录 /
  // 申请开通 / 自助注册企业名片——即便这些页面与开关（mp_register_enabled）都已就绪。
  it('门户提供「我的」入口，员工登录 / 申请开通 / 企业自助注册可达', () => {
    const wxml = read('miniprogram/pages/portal/portal.wxml')
    const ts = read('miniprogram/pages/portal/portal.ts')
    expect(wxml).toMatch(/bindtap="goMe"/)
    expect(wxml).toContain('我的')
    expect(ts).toContain('goMe')
    expect(ts).toContain('/pages/employee/me/me')
  })

  it('门户不展示无关企业：页面自己不做过滤，信任后端白名单接口', () => {
    const ts = read('miniprogram/pages/portal/portal.ts')
    // 页面若自己按 companyId 范围过滤，就是第二套白名单，日后必然与后端漂移
    expect(ts).not.toMatch(/filter\([^)]*companyId/)
  })

  it('页脚年份取当前系统年份（不写死），整个品牌名统一用衬线体（大写 I 与小写 l 同族且可区分）', () => {
    const wxml = read('miniprogram/pages/portal/portal.wxml')
    const wxss = read('miniprogram/pages/portal/portal.wxss')
    const ts = read('miniprogram/pages/portal/portal.ts')
    // 旧文案必须彻底移除
    expect(wxml).not.toContain('提供服务')
    // 年份必须动态：WXML 里只能是插值，四位数字面量写死必然在跨年后失真；
    // 真正的年份计算在页面 TS 里，取系统时钟，不依赖后端、不缓存。
    expect(wxml).toMatch(/©\s*\{\{\s*year\s*\}\}/)
    expect(wxml).not.toMatch(/©\s*(19|20)\d{2}/)
    expect(ts).toMatch(/year\s*:\s*String\(new Date\(\)\.getFullYear\(\)\)/)
    // 整个 Illacme 在**同一个** text 节点里用衬线类，字体统一才协调；
    // 不能只给首字母 I 换字体、其余留 sans（两种字体混排看着不协调）。
    expect(wxml).toMatch(/class="portal-foot-brand">Illacme<\/text>/)
    expect(wxml).not.toContain('portal-foot-i')
    // 衬线字体族：大写 I 上下带横线，衬线体里与小写 l 形态仍可分
    const block = wxss.match(/\.portal-foot-brand\s*\{([^}]*)\}/)
    expect(block, '.portal-foot-brand 样式块应存在').not.toBeNull()
    expect(block![1]).toMatch(/font-family:[^;]*serif/)
    expect(wxss).not.toContain('.portal-foot-i')
  })

  // P1：续访卡显示具体企业简称，清除粘滞与进入企业收在同一张卡（catchtap 防止冒泡进入企业）
  it('续访卡展示企业简称，清除粘滞与进入企业收在同一张卡', () => {
    const ts = read('miniprogram/pages/portal/portal.ts')
    const wxml = read('miniprogram/pages/portal/portal.wxml')
    expect(ts).toContain('resolveStickyName')
    expect(ts).toContain('fetchPortalCompaniesPage')
    // 主区显示企业全称（全称缺失时才回退简称），比简称更饱满
    expect(ts).toMatch(/first\.name\s*\|\|\s*first\.shortName/)
    expect(wxml).toMatch(/class="portal-sticky"[\s\S]*?bindtap="tapSticky"/)
    expect(wxml).toMatch(/catchtap="resetSticky"/)
    expect(wxml).not.toContain('portal-action-ghost')
  })

  // 「我的」在自定义标题栏左侧（原生标题栏已关闭），与名片墙/名片页顶栏同一水平带，
  // 胶囊样式也与企业名片 .custom-nav .nav-me 一致：白底 + 主色用户图标 + 主色「我的」。
  it('「我的」在自定义标题栏左侧，样式与企业名片 .nav-me 胶囊保持一致', () => {
    const wxml = read('miniprogram/pages/portal/portal.wxml')
    const wxss = read('miniprogram/pages/portal/portal.wxss')
    const ts = read('miniprogram/pages/portal/portal.ts')
    const json = JSON.parse(read('miniprogram/pages/portal/portal.json'))
    const indexWxss = read('miniprogram/pages/index/index.wxss')
    expect(json.navigationStyle).toBe('custom')
    expect(ts).toContain('statusBarHeight')
    expect(wxml).toMatch(/class="portal-custom-nav"[\s\S]*?class="portal-nav-inner"[\s\S]*?class="portal-me"[\s\S]*?class="portal-nav-title"/)
    expect(wxml.indexOf('portal-custom-nav')).toBeLessThan(wxml.indexOf('class="portal-hero"'))
    expect(wxml).toMatch(/class="portal-me"[\s\S]*?portal-me-user-icon[\s\S]*?portal-me-text[\s\S]*?我的/)
    const me = wxss.match(/\.portal-me\s*\{([^}]*)\}/)
    expect(me, '门户 .portal-me 样式块应存在').not.toBeNull()
    const navMe = indexWxss.match(/\.custom-nav \.nav-me\s*\{([^}]*)\}/)
    expect(navMe, '企业名片 .nav-me 样式块应存在').not.toBeNull()
    for (const prop of ['rgba(255, 255, 255, 0.75)', 'border-radius: 28rpx', 'padding: 6rpx 20rpx']) {
      expect(me![1], `门户「我的」胶囊缺少与名片一致的 ${prop}`).toContain(prop)
      expect(navMe![1]).toContain(prop)
    }
    expect(wxss).toMatch(/\.portal-me-text\s*\{[^}]*color:\s*var\(--wc-primary\)/)
    // 「我的」胶囊与标题栏标题统一微下移，与微信右上角系统胶囊（关闭按钮）垂直居中对齐；
    // 企业名片页 .custom-nav 用完全相同的偏移值，两页切换不跳动。
    const offset = (css: string, selector: string) => {
      const block = css.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'))
      return (block && block[1].match(/transform:\s*translateY\(([^)]+)\)/) || [])[1] || ''
    }
    const portalOffset = offset(wxss, '.portal-me')
    const indexOffset = offset(indexWxss, '.custom-nav .nav-me')
    expect(portalOffset, '门户「我的」未设下移对齐').toBeTruthy()
    expect(indexOffset, '企业名片「我的」未设下移对齐').toBe(portalOffset)
    expect(offset(wxss, '.portal-nav-title')).toBe(portalOffset)
    expect(offset(indexWxss, '.custom-nav .nav-title')).toBe(portalOffset)
    // 用户图标抽到全局 .wc-user-icon 复用，门户与名片墙像素级一致、不重复内嵌 base64
    expect(read('miniprogram/pages/index/index.wxml')).toContain('class="nav-me-user-icon wc-user-icon"')
    expect(wxml).toContain('class="portal-me-user-icon wc-user-icon"')
    expect(read('miniprogram/app.wxss')).toMatch(/\.wc-user-icon\s*\{[^}]*data:image\/png;base64/)
  })

  // 续访卡的产品设计：这是「用户本机上次自己打开的企业」，不是系统/他人的推荐；
  // 主区标明「上次访问的企业」，卡内底部用直白的「清除访问记录」清除本机粘滞，
  // 避免「不是这家？」「最近访问」这类让人联想到推荐流的措辞。
  it('续访卡文案明确是本机上次访问，卡内底部用「清除访问记录」清除粘滞', () => {
    const wxml = read('miniprogram/pages/portal/portal.wxml')
    const wxss = read('miniprogram/pages/portal/portal.wxss')
    const card = wxml.match(/<view class="portal-sticky"[\s\S]*?<!-- 服务端搜索/)![0]
    expect(card).toMatch(/class="portal-sticky-main"[\s\S]*?bindtap="tapSticky"/)
    expect(card).toContain('上次访问的企业')
    expect(card).toContain("{{stickyName || '继续进入'}}")
    expect(card).toMatch(/class="portal-sticky-clear"[^>]*catchtap="resetSticky">清除访问记录<\/text>/)
    expect(card).not.toContain('不是这家')
    expect(card).not.toContain('换一家企业')
    expect(card).not.toContain('最近访问')
    // 清除操作条在主行动区之后、同属一张卡片
    expect(card.indexOf('portal-sticky-arrow')).toBeLessThan(card.indexOf('portal-sticky-bar'))
    expect(wxss).toMatch(/\.portal-sticky\s*\{[^}]*background:\s*#fff/)
    expect(wxss).toMatch(/\.portal-sticky-bar\s*\{[^}]*border-top:\s*1rpx solid/)
  })

  // P1：搜索不闪全屏 loading、回车即搜、空结果一键清空，扫码失败有反馈
  it('搜索保留旧列表 + 局部 searching，支持回车与清空关键词', () => {
    const ts = read('miniprogram/pages/portal/portal.ts')
    const wxml = read('miniprogram/pages/portal/portal.wxml')
    expect(ts).toMatch(/load\(force = false, silent = false\)/)
    expect(ts).toContain('onSearchConfirm')
    expect(wxml).toContain('bindconfirm="onSearchConfirm"')
    expect(wxml).toContain('searching')
    expect(wxml).toContain('清空搜索')
  })

  it('门户选企业 / 继续访问 / 扫码均 navigateTo 进企业名片页，保留门户可返回', () => {
    const ts = read('miniprogram/pages/portal/portal.ts')
    const entries = ['tapCompany(', 'tapSticky(', 'scan()']
    for (const fn of entries) {
      const idx = ts.indexOf(fn)
      expect(idx, `${fn} 必须存在`).toBeGreaterThan(-1)
      const body = ts.slice(idx, idx + 900)
      expect(body, `${fn} 须进企业名片页`).toContain("wx.navigateTo({ url: '/pages/company-card/company-card?companyId=' + id })")
      expect(body, `${fn} 不得再直进名片墙`).not.toContain('/pages/team/team?companyId=')
    }
    // 带 companyId 的分享/扫码直达也落企业名片页（此时门户未渲染，用 reLaunch 清栈）
    expect(ts).toContain("wx.reLaunch({ url: '/pages/company-card/company-card?companyId=' + fromQuery })")
    // 企业名片页按页面栈决定是否显示返回箭头，门户 navigateTo 进来时可回到列表
    const card = read('miniprogram/pages/company-card/company-card.ts')
    expect(card).toContain('canBack: stackLength() > 1')
    expect(card).toContain('wx.navigateBack({')
  })

  it('扫码失败与未识别企业码都给出提示，不静默', () => {
    const ts = read('miniprogram/pages/portal/portal.ts')
    expect(ts).toMatch(/wx\.scanCode\(\{[\s\S]*fail:/)
    expect(ts).toContain('扫码失败，请重试')
    expect(ts).toContain('未识别到企业二维码')
  })

  // P1：品牌首字跟随 brand；空态给出扫码/注册引导而非「联系管理员」
  it('品牌区首字跟随 brand，空态可扫码或注册企业名片', () => {
    const ts = read('miniprogram/pages/portal/portal.ts')
    const wxml = read('miniprogram/pages/portal/portal.wxml')
    expect(ts).toContain('brandMark')
    expect(wxml).toContain('{{brandMark}}')
    expect(wxml).not.toContain('portal-hero-mark">微<')
    expect(wxml).toContain('注册我的企业名片')
    expect(wxml).not.toContain('请联系平台管理员在后台配置门户可见企业')
  })

  // 门户页没有「我的」tab，版本诊断只能挂在页脚版权行长按：
  // 真机排查「改了没生效」时一眼区分前端包旧（Hash）/后端配置旧（缓存版本）。
  // 复用全局 .diag-* 样式，不另造一套弹窗；内容贴合门户自己（不读名片页的 /api/home-layout）。
  it('页脚版权行长按弹版本诊断：含前端包 Hash 与缓存版本，复用全局弹窗样式', () => {
    const wxml = read('miniprogram/pages/portal/portal.wxml')
    const ts = read('miniprogram/pages/portal/portal.ts')
    // 页脚那一行必须挂长按，且就挂在版权节点上（不是别处的隐藏入口）
    expect(wxml).toMatch(/class="portal-foot"[^>]*bindlongpress="onDiagnoseLongPress"/)
    // 弹窗节点复用全局 diag 类，与「我的」页同款，用户一眼认识
    expect(wxml).toContain('class="mask" wx:if="{{diagVisible}}"')
    expect(wxml).toContain('class="diag-dialog" wx:if="{{diagVisible}}"')
    expect(wxml).toContain('bindtap="closeDiagnose"')
    expect(wxml).toContain('bindtap="copyDiagnose"')
    // 诊断内容：前端包 Hash（核对是否新包）+ 缓存版本（核对后端配置）+ 一键复制
    expect(ts).toContain('BUILD_HASH')
    expect(ts).toMatch(/k:\s*'Hash'/)
    expect(ts).toMatch(/缓存版本/)
    expect(ts).toContain('onDiagnoseLongPress')
    expect(ts).toContain('copyDiagnose')
    expect(ts).toContain('wx.setClipboardData')
    // 门户诊断读自己的公开配置，绝不拉名片页的 /api/home-layout（禁调用，注释里提到不算）
    expect(ts).not.toMatch(/request\(\s*['"]GET['"]\s*,\s*['"]\/api\/home-layout['"]/)
  })

  // 无 LOGO 的企业简称占位：任意字数居中，折行时每行也各自居中
  it('无 LOGO 简称占位块水平居中，折行时每行也居中', () => {
    const wxml = read('miniprogram/pages/portal/portal.wxml')
    const wxss = read('miniprogram/pages/portal/portal.wxss')
    const ts = read('miniprogram/pages/portal/portal.ts')
    expect(wxml).toContain('class="portal-item-logo portal-item-logo-ph" wx:else>')
    expect(wxml).toContain('wx:for="{{item.logoLines}}"')
    expect(ts).toContain('portalLogoLines(c.shortName || c.name)')
    const block = wxss.match(/\.portal-item-logo-ph\s*\{([^}]*)\}/)
    expect(block, '.portal-item-logo-ph 样式块应存在').not.toBeNull()
    for (const prop of [
      'flex-direction: column',
      'align-items: center',
      'justify-content: center',
      'text-align: center',
      'word-break: break-all',
    ]) {
      expect(block![1], `简称占位块缺少 ${prop}`).toContain(prop)
    }
    expect(wxss).toContain('.portal-item-logo-line')
    expect(wxss).toMatch(/\.portal-item-logo-line\s*\{[^}]*white-space:\s*nowrap/)
    // 不加内边距：88rpx 盒宽下 3 字简称（26rpx × 3 = 78rpx）仍一行放下，不能被挤成两行
    expect(block![1]).not.toMatch(/padding\s*:/)
  })

  it('简称分行按统一规则覆盖所有字数：≤3 一行、≥4 两行均分、超长省略', async () => {
    vi.stubGlobal('getApp', () => ({ globalData: { publicCacheVersion: 1 } }))
    const { portalLogoLines } = await import('../utils/portalCompanies')
    expect(portalLogoLines('')).toEqual([])
    expect(portalLogoLines('朗')).toEqual(['朗'])
    expect(portalLogoLines('朗汇')).toEqual(['朗汇'])
    expect(portalLogoLines('朗汇机')).toEqual(['朗汇机'])
    // 4 字 2+2，不折成 3+1
    expect(portalLogoLines('锦耀科技')).toEqual(['锦耀', '科技'])
    expect(portalLogoLines('朗汇机电')).toEqual(['朗汇', '机电'])
    expect(portalLogoLines('微传名片')).toEqual(['微传', '名片'])
    // 5 字 3+2、6 字 3+3：两行尽量均分，每行不超过 3 字
    expect(portalLogoLines('锦耀科技园')).toEqual(['锦耀科', '技园'])
    expect(portalLogoLines('锦耀科技集团')).toEqual(['锦耀科', '技集团'])
    // >6 字：两行封顶，次行 2 字加省略号
    expect(portalLogoLines('锦耀科技有限公司')).toEqual(['锦耀科', '技有…'])
    expect(portalLogoLines('锦耀科技集团股份有限公司')).toEqual(['锦耀科', '技集…'])
    // 所有结果均满足「最多两行、每行 ≤3 字（省略号计入）」
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 12]) {
      const lines = portalLogoLines('甲乙丙丁戊己庚辛壬癸子丑'.slice(0, n))
      expect(lines.length, `${n} 字行数`).toBeLessThanOrEqual(2)
      for (const line of lines) expect(Array.from(line).length, `${n} 字单行长度`).toBeLessThanOrEqual(3)
    }
  })

  // 0118：门户首页行业胶囊筛选——数据来自接口顶层 industries，空串 = 全部，
  // 点击按行业重拉；搜索提示与空态支持清除筛选。
  it('行业胶囊横滑筛选：全部 + 各行业、选中态切换、空态可清除筛选', () => {
    const wxml = read('miniprogram/pages/portal/portal.wxml')
    const wxss = read('miniprogram/pages/portal/portal.wxss')
    const ts = read('miniprogram/pages/portal/portal.ts')
    const shared = read('miniprogram/utils/portalCompanies.ts')
    expect(wxml).toContain('class="portal-industry-bar" scroll-x')
    expect(wxml).toContain('bindtap="onTapIndustry" data-industry=""')
    expect(wxml).toContain('bindtap="onTapIndustry" data-industry="{{item}}"')
    expect(wxml).toContain('portal-industry-chip-active')
    expect(wxml).toContain('清除行业筛选')
    expect(wxml).toContain('该行业下暂无企业，换个行业试试')
    expect(ts).toContain('activeIndustry')
    expect(ts).toContain('onTapIndustry')
    expect(ts).toContain('industry: this.data.activeIndustry')
    expect(ts).toContain('onClearFilters')
    expect(shared).toContain("'&industry=' + encodeURIComponent(industry)")
    expect(shared).toContain('industries:')
    expect(wxss).toMatch(/\.portal-industry-chip\s*\{[^}]*border-radius:\s*999rpx/)
    expect(wxss).toMatch(/\.portal-industry-chip-active\s*\{[^}]*color:\s*#fff/)
  })

  // 0117：平台门户企业卡片展示企业自配的行业 / 一句话简介 / 区域地址，
  // 每项独立条件渲染（空串不画该节点，卡片退回「名称 + LOGO」原形态）；
  // 搜索框提示同步带上「行业」，与后端 q 可匹配行业标签一致。
  it('企业卡片展示行业标签 / 一句话简介 / 区域地址（空串不展示），搜索提示含行业', () => {
    const wxml = read('miniprogram/pages/portal/portal.wxml')
    const wxss = read('miniprogram/pages/portal/portal.wxss')
    const shared = read('miniprogram/utils/portalCompanies.ts')
    expect(wxml).toContain('class="portal-item-industry" wx:if="{{item.industry}}">{{item.industry}}')
    expect(wxml).toContain('class="portal-item-tagline" wx:if="{{item.tagline}}">{{item.tagline}}')
    expect(wxml).toContain('class="portal-item-address" wx:if="{{item.address}}">{{item.address}}')
    expect(wxml).toContain('搜索企业简称、名称、行业或 ID')
    expect(wxml).toContain('换个企业简称、名称、行业或 ID 试试')
    expect(shared).toMatch(/industry\?:\s*string/)
    expect(shared).toMatch(/tagline\?:\s*string/)
    expect(shared).toMatch(/address\?:\s*string/)
    expect(wxss).toMatch(/\.portal-item-head\s*\{[^}]*display:\s*flex/)
    expect(wxss).toMatch(/\.portal-item-industry\s*\{[^}]*white-space:\s*nowrap/)
    expect(wxss).toMatch(/\.portal-item-tagline\s*\{[^}]*text-overflow:\s*ellipsis/)
    expect(wxss).toMatch(/\.portal-item-address\s*\{[^}]*text-overflow:\s*ellipsis/)
  })
})
