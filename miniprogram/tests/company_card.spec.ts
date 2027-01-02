// 守门：企业码落独立「企业名片页」而不是名片墙 / 默认员工名片。
//
// 这条契约钉死四件事：
//  1. 后端企业码的 page 指向 pages/company-card/company-card，且 app.json 已注册；
//  2. 企业名片页一次 /api/team 往返即画完企业 LOGO / 全称 / 简介 / 电话 / 地址，
//     无 LOGO 时用企业简称兜底，所有 <image> 都挂 binderror；
//  3. 从企业名片页点员工 / 查看全部同事时透传 from=company，
//     保证「企业码」来源归因不在跳转链上静默丢成 unknown；
//  4. 页面不自动改道到默认员工名片——企业码与员工名片码必须是两种清晰区分的线下分享对象。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const miniRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(miniRoot, '..')
const read = (p: string) => readFileSync(resolve(miniRoot, p), 'utf8')

describe('企业码 → 独立企业名片页契约', () => {
  it('后端企业码 page 指向独立企业名片页，且 app.json 已注册该页面', () => {
    const go = readFileSync(resolve(repoRoot, 'backend/internal/handler/wechat.go'), 'utf8')
    expect(go).toContain('page = "pages/company-card/company-card"')
    const app = JSON.parse(read('app.json'))
    expect(app.pages).toContain('pages/company-card/company-card')
    // 0114：独立版裸启动落点就是本页（企业门户页）
    expect(app.entryPagePath).toBe('pages/company-card/company-card')
  })

  it('页面渲染企业 LOGO（含简称兜底）/ 全称 / 简介 / 电话 / 地址，并挂 binderror', () => {
    const wxml = read('pages/company-card/company-card.wxml')
    expect(wxml).toMatch(/\{\{company\.fullName/)
    expect(wxml).toContain('{{company.introText}}')
    expect(wxml).toContain('{{company.tel}}')
    expect(wxml).toContain('{{company.address}}')
    // 无 LOGO 时按统一分行规则渲染企业简称占位（company.logoLines 派生自 shortName）
    expect(wxml).toContain('wx:for="{{company.logoLines}}"')
    expect(read('pages/company-card/company-card.ts')).toContain('logoPlaceholderLines(comp.shortName')
    expect(wxml).toMatch(/class="cc-logo"[^>]*binderror="onImgFail"/)
    const avatars = wxml.match(/<image\b[^>]*class="cc-avatar"[^>]*>/g) || []
    expect(avatars.length, '员工头像必须挂缩略图回退').toBeGreaterThan(0)
    for (const tag of avatars) expect(tag).toContain('binderror="onThumbError"')
  })

  it('企业电话 / 地址提供可点动作，且不引入地图服务', () => {
    const ts = read('pages/company-card/company-card.ts')
    expect(ts).toContain('wx.makePhoneCall')
    expect(ts).toContain('wx.setClipboardData')
    expect(ts).not.toContain('wx.openLocation')
  })

  it('联系行左右均为图标形态：左侧线性图标，右侧主题色圆形动作图标', () => {
    const wxml = read('pages/company-card/company-card.wxml')
    const wxss = read('pages/company-card/company-card.wxss')
    expect(wxml).toContain('class="cc-contact-icon cc-icon-tel"')
    expect(wxml).toContain('class="cc-contact-icon cc-icon-addr"')
    expect(wxml).toContain('class="cc-contact-act cc-act-call"')
    expect(wxml).toContain('class="cc-contact-act cc-act-copy"')
    expect(wxml, '不再用「电/址」文字块与「拨打/复制」文字按钮').not.toContain('>电<')
    expect(wxml).not.toContain('>址<')
    expect(wxml).not.toContain('>拨打<')
    expect(wxml).not.toContain('>复制<')
    expect(wxml).toContain('aria-label="拨打联系电话"')
    expect(wxml).toContain('aria-label="复制企业地址"')
    for (const cls of ['cc-icon-tel', 'cc-icon-addr', 'cc-act-call', 'cc-act-copy']) {
      expect(wxss, `${cls} 须使用内联 SVG data URI`).toMatch(
        new RegExp(`\\.${cls}\\s*\\{[^}]*background-image:\\s*url\\("data:image/svg\\+xml;base64,`)
      )
    }
    expect(wxss).toMatch(/\.cc-contact-icon\s*\{[^}]*background-color:\s*var\(--wc-primary-tint\)/)
    expect(wxss).toMatch(/\.cc-contact-act\s*\{[^}]*background-color:\s*var\(--wc-primary\)/)
    expect(wxss).toMatch(/\.cc-contact-act\s*\{[^}]*border-radius:\s*50%/)
    const iconSvg = (cls: string) => {
      const uri = new RegExp(`\\.${cls}\\s*\\{[^}]*background-image:\\s*url\\("data:image/svg\\+xml;base64,([^"]+)"`).exec(wxss)?.[1] || ''
      return Buffer.from(uri, 'base64').toString('utf8')
    }
    const deskPhone = iconSvg('cc-icon-tel')
    const callPhone = iconSvg('cc-act-call')
    expect(deskPhone).toContain('M4.6 3.6h14.8', '左侧联系电话须用实心座机（听筒+机身）图标')
    expect(deskPhone).toContain('M6.6 9.8h10.8l1.5 7.6')
    expect(deskPhone).toContain('r="3.1" fill="#fff"', '须有白色转盘拨号盘镂空以保证 26rpx 下可辨')
    expect(deskPhone, '座机图标不得与右侧手机听筒图标重复').not.toBe(callPhone)
    expect(callPhone).toContain('M22 16.92v3a2 2 0 0 1-2.18 2')
  })

  it('门户员工名片墙开关（0094）：关闭态收起员工宫格整块，企业主体照常展示', () => {
    const wxml = read('pages/company-card/company-card.wxml')
    const ts = read('pages/company-card/company-card.ts')
    expect(wxml).toMatch(/<view class="cc-staff" wx:if="\{\{showTeamWall\}\}">/)
    expect(ts).toContain('showTeamWall: true,')
    expect(ts).toContain('showTeamWall: r.showTeamWall !== false,')
    // 企业主体与实力摘要块不受员工名片墙开关影响
    expect(wxml).toMatch(/<view class="cc-hero">/)
    expect(wxml).toMatch(/<view class="cc-profile" wx:if="\{\{showVideo \|\| company\.introText\}\}">/)
  })

  it('员工入口与查看全部都透传 from=company；改道只在裸启动 + 独立版发生', () => {
    const ts = read('pages/company-card/company-card.ts')
    expect(ts).toContain("'/pages/index/index?staffId='")
    expect(ts).toContain('&from=company')
    expect(ts).toContain("'/pages/team/all?companyId='")
    const code = ts.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    // 0114：裸启动（无 companyId / 无 scene / 非 from=company）+ 独立版，才按后台
    // 「访客先看到谁」改道去指定员工名片；企业码、门户点企业一律留在本页
    expect(code).toContain(
      "const bareStart = cid <= 0 && !rawScene && !(query && query.from === 'company') && isPinned()"
    )
    expect(code).toContain('if ((this as any)._bareStart) {')
    // entry.mode 只能在 _bareStart 分支里被读——企业码落点不能被改道成员工名片
    const bareAt = code.lastIndexOf('if ((this as any)._bareStart) {')
    expect(bareAt).toBeGreaterThan(0)
    expect(code.indexOf('entry.mode')).toBeGreaterThan(bareAt)
    const teamAll = read('pages/team/all.ts')
    expect(teamAll, '查看全部页点员工时也要保留 from=company').toContain('&from=company')
    const team = read('pages/team/team.ts')
    expect(team, '团队成员页点员工时也要保留 from=company').toContain('&from=company')
  })

  it('一次请求拉企业信息 + 员工列表，绑定主题与租户，诊断可见', () => {
    const ts = read('pages/company-card/company-card.ts')
    expect(ts).toContain("request('GET', '/api/team'")
    expect(ts).toContain('bindTheme(this)')
    expect(ts).toContain('setCompanyId')
    expect(ts).toContain('apiDiagLines')
    expect(ts).toContain("themeClass: ''")
    const json = JSON.parse(read('pages/company-card/company-card.json'))
    expect(json.navigationStyle).toBe('custom')
  })
})

describe('企业名片页 P1：企业服务 / 项目精选摘要卡', () => {
  it('渲染精选项目与业务服务两块门面内容，图片挂 binderror，且不塞搜索框', () => {
    const wxml = read('pages/company-card/company-card.wxml')
    expect(wxml).toContain('精选项目')
    expect(wxml).toContain('业务服务')
    expect(wxml).toMatch(/class="cc-project-cover"[^>]*binderror="onThumbError"/)
    expect(wxml).toMatch(/class="cc-service-icon"[^>]*binderror="onImgFail"/)
    expect(wxml).not.toContain('team-search')
    expect(wxml).not.toContain('搜索姓名或职位')
  })

  it('并行复用首页已有接口，单项失败静默降级不挡企业主体', () => {
    const ts = read('pages/company-card/company-card.ts')
    expect(ts).toContain('Promise.all')
    expect(ts).toContain("'/api/achievements'")
    expect(ts).toContain("'/api/services'")
    expect(ts).toContain('isSuperseded')
    expect(ts).toContain('coverThumb: thumbnailURL(cover)')
    expect(ts).toContain('assetUrl(p && p.cover)')
  })

  it('点击项目 / 服务进对应详情页并透传 from=company，查看全部进项目列表', () => {
    const ts = read('pages/company-card/company-card.ts')
    expect(ts).toContain("'/pages/project/detail/detail?id='")
    expect(ts).toContain("'/pages/service/detail/detail?id='")
    expect(ts).toContain("'/pages/project/list/list?categoryId=0&from=company'")
    expect(ts).toMatch(/onProjectTap[\s\S]*&from=company/)
    expect(ts).toMatch(/onServiceTap[\s\S]*&from=company/)
  })

  it('0120：资质荣誉区块——按分类名关键词懒加载、行样式同精选项目、查看全部带分类直达', () => {
    const wxml = read('pages/company-card/company-card.wxml')
    const ts = read('pages/company-card/company-card.ts')
    // 摘要卡 wx:if 纳入 honors；区块标题与「查看全部」入口
    expect(wxml).toContain('wx:if="{{featured.length || honors.length || services.length}}"')
    expect(wxml).toContain('资质荣誉')
    expect(wxml).toMatch(/class="cc-block-more"[^>]*bindtap="goHonorList"/)
    // 荣誉行与精选项目同款结构：封面 binderror 兜底 + 占位 + 简介 + 详情跳转
    expect(wxml).toMatch(/data-arr="honors" data-idx="\{\{index\}\}" data-key="coverThumb" data-full="\{\{item\.cover\}\}"/)
    expect(wxml).toMatch(/wx:for="\{\{honors\}\}"[^>]*bindtap="onProjectTap"/)
    // 识别规则：分类名含「资质」或「荣誉」（通用模板第 5 类即「资质荣誉」）
    expect(ts).toMatch(/\/资质\|荣誉\/\.test\(String\(\(c && c\.name\) \|\| ''\)\)/)
    expect(ts).toContain('loadHonors(ach, sig, guard')
    // 懒加载：命中分类后走 /api/projects?categoryId=，取前 3 条，空列表不落数据
    expect(ts).toContain("{ categoryId: String(catId) }")
    expect(ts).toContain('.slice(0, 3)')
    expect(ts).toContain('honorsCategoryId: catId')
    // 失败静默降级：loadHonors 自带 catch，不把主体打成错误页
    expect(ts).toMatch(/async loadHonors\(ach: any, sig: number, guard: any, configuredId: number\) \{[\s\S]*\} catch \{/)
    // 查看全部：带 honorsCategoryId 直达项目列表，未加载成功时兜底全部分类
    expect(ts).toMatch(/goHonorList\(\) \{[\s\S]*categoryId=' \+ \(id > 0 \? id : 0\) \+ '&from=company/)
  })

  it('0121：资质荣誉分类由企业显式配置——-1 关闭 / >0 指定分类 / 0 自动识别兜底，老后端零回归', () => {
    const ts = read('pages/company-card/company-card.ts')
    const types = read('utils/types.ts')
    // 配置随 /api/team.company 下发（后端 handler.go），端上读取并传给 loadHonors
    expect(ts).toContain('Number(comp.portalHonorCategoryID) || 0')
    // 三档语义：-1 显式关闭整块不出现；>0 直接用指定分类；0 走关键词自动识别
    expect(ts).toContain('if (configuredId < 0) return')
    expect(ts).toMatch(/if \(configuredId > 0\) \{\s*\n\s*catId = configuredId/)
    expect(types).toMatch(/portalHonorCategoryID: number/)
    // 老后端不下发该字段时 Number(undefined)→NaN→0，仍走自动识别
    expect(ts).toMatch(/老后端不下发该字段时 Number\(undefined\)→NaN→0/)
  })
})

describe('企业名片页：企业视频与封面占位（0091 A 口径）', () => {
  it('复用 <company-video> 渲染企业视频/封面占位，不叠「公司简介」标题', () => {
    const wxml = read('pages/company-card/company-card.wxml')
    expect(wxml).toContain('<company-video')
    expect(wxml).toContain('videoSource="{{video.videoSource}}"')
    expect(wxml).toContain('cover="{{video.cover}}"')
    expect(wxml).toContain('companyId="{{companyId}}"')
    expect(wxml).toContain('showTitle="{{false}}"')
    expect(wxml).toContain('wx:if="{{showVideo}}"')
    const json = JSON.parse(read('pages/company-card/company-card.json'))
    expect(json.usingComponents['company-video']).toBe('/components/company-video/index')
  })

  it('影像与简介独立成第二张卡，仍在企业身份/联系方式卡之后且视频在简介之上', () => {
    const wxml = read('pages/company-card/company-card.wxml')
    const fullname = wxml.indexOf('{{company.fullName || company.shortName')
    const contact = wxml.indexOf('class="cc-contact"')
    const profile = wxml.indexOf('class="cc-profile"')
    const video = wxml.indexOf('<view class="cc-video"')
    const intro = wxml.indexOf('{{company.introText}}')
    const showcase = wxml.indexOf('<!-- 企业实力摘要卡')
    expect(fullname, '企业全称必须在第一张卡').toBeGreaterThan(-1)
    expect(contact, '联系方式必须在第一张卡').toBeGreaterThan(fullname)
    expect(profile, '视频/简介必须独立成第二张卡').toBeGreaterThan(contact)
    expect(video, '视频必须在简介之上').toBeGreaterThan(profile)
    expect(intro, '企业简介必须在视频之后').toBeGreaterThan(video)
    expect(video, '视频必须收在第二张卡内').toBeLessThan(showcase)

    const wxss = read('pages/company-card/company-card.wxss')
    expect(wxss).toMatch(/\.cc-profile\s*\{[^}]*overflow:\s*hidden/)
    expect(wxss).toMatch(/\.cc-video\s*\{[^}]*width:\s*100%/)
    expect(wxss).toMatch(/\.cc-profile \.company-video \.cv[^{]*\{[^}]*border-radius:\s*0/)
  })

  it('视频字段取自 /api/team.company.video 并统一过 assetUrl 绝对化', () => {
    const ts = read('pages/company-card/company-card.ts')
    expect(ts).toContain('const v = comp.video || {}')
    expect(ts).toContain('assetUrl(v.cover)')
    expect(ts).toContain('assetUrl(v.videoUrl)')
    expect(ts).toContain('assetUrl(v.backupUrl)')
    expect(ts, '视频源或封面皆空时不渲染占位').toContain(
      "const showVideo = video.videoSource !== 'none' || !!video.cover"
    )
  })

  it('企业维度播放埋点不借员工账，后端 /api/team 与统计均支持 companyId', () => {
    const comp = read('components/company-video/index.ts')
    expect(comp).toContain('companyId: Number')
    expect(comp).toContain('trackCompanyVideo(companyId)')
    const track = read('utils/track.ts')
    expect(track).toContain('export function trackCompanyVideo')
    expect(track).toContain('staffId: 0')
    const go = readFileSync(resolve(repoRoot, 'backend/internal/handler/handler.go'), 'utf8')
    expect(go).toContain('"video": gin.H{')
    expect(go).toContain('req.CompanyID > 0')
  })
})

describe('企业名片页：高端品牌头、克制头像兜底与播放键收窄', () => {
  it('顶部导航与员工名片页同构：透明融入主题渐变、白色标题、滚动后渐显白遮罩', () => {
    const ts = read('pages/company-card/company-card.ts')
    const wxml = read('pages/company-card/company-card.wxml')
    const wxss = read('pages/company-card/company-card.wxss')
    expect(ts).toContain('navMask: 0')
    expect(ts).toContain('onPageScroll(')
    expect(wxml).toContain('class="cc-nav-mask" style="opacity: {{navMask}}"')
    expect(wxml).toMatch(/class="cc-nav-title \{\{canBack \? 'has-back' : ''\}\} \{\{navMask >= 0\.5 \? 'scrolled' : ''\}\}"[^>]*wx:if="\{\{!booting && navTitle\}\}"/)
    expect(wxss).toMatch(/\.cc-custom-nav\s*\{[^}]*background:\s*transparent/)
    expect(wxss).toMatch(/\.cc-nav-mask\s*\{[^}]*rgba\(255,255,255,0\.98\)/)
    expect(wxss).toMatch(/\.cc-nav-title\s*\{[^}]*color:\s*#fff/)
    expect(wxss).toMatch(/\.cc-nav-title\.scrolled\s*\{[^}]*color:\s*#333/)
  })

  it('首卡与员工名片页 .emp-card 同距、同白底、同内边距、同 LOGO 尺寸，且不出现冗余徽标', () => {
    const wxml = read('pages/company-card/company-card.wxml')
    const wxss = read('pages/company-card/company-card.wxss')
    const app = read('app.wxss')
    const hero = /\.cc-hero\s*\{([^}]*)\}/.exec(wxss)?.[1] || ''
    const empCard = /(?:^|\n)\.emp-card\s*\{([^}]*)\}/.exec(app)?.[1] || ''
    expect(hero).toContain('margin: 16rpx 20rpx 0')
    expect(empCard).toContain('margin: 16rpx 20rpx 0')
    expect(hero).toContain('padding: 24rpx 20rpx 20rpx')
    expect(empCard).toContain('padding: 24rpx 20rpx 20rpx')
    expect(hero).toContain('background: #fff')
    expect(hero).not.toContain('border-top:')
    expect(wxss).toMatch(/\.cc-logo-wrap\s*\{[^}]*width:\s*112rpx/)
    expect(wxss).toMatch(/\.cc-logo\s*\{[^}]*height:\s*112rpx/)
    expect(app).toMatch(/\.emp-card \.ec-avatar\s*\{[^}]*width:\s*112rpx/)
    expect(wxml, '品牌头不出现「企业名片」类型冗余标签').not.toContain('class="cc-badge"')
    expect(wxss).not.toContain('.cc-badge')
  })

  it('整页背景与员工名片页逐字同源：顶部主色原色 → 浅蓝 → 浅灰，不露灰底', () => {
    const wxml = read('pages/company-card/company-card.wxml')
    const wxss = read('pages/company-card/company-card.wxss')
    const home = read('pages/index/index.wxss')
    expect(wxml).toContain('<view class="cc-shell wc-theme {{themeClass}}">')
    const shell = /\.cc-shell\s*\{([^}]*)\}/.exec(wxss)?.[1] || ''
    expect(shell).toContain('rgba(var(--wc-primary-rgb), 1) 0')
    expect(shell).toContain('rgba(var(--wc-primary-rgb), 0.9) 12%')
    expect(shell).toContain('var(--wc-primary-soft) 48%')
    expect(shell).toContain('var(--wc-primary-tint)')
    expect(home).toContain('rgba(var(--wc-primary-rgb), var(--top-alpha, 1)) 0')
    expect(wxss).toMatch(/\.cc-nav-spacer\s*\{[^}]*background:\s*transparent/)
  })

  it('左上角「我的」始终展示；从平台门户进来时返回箭头与它并排、「我的」收窄为圆形图标钮，标题对称避让', () => {
    const wxml = read('pages/company-card/company-card.wxml')
    const wxss = read('pages/company-card/company-card.wxss')
    const ts = read('pages/company-card/company-card.ts')
    // 返回箭头仍只在栈里有上一页时出现（扫码落地页不出现无意义返回）
    expect(wxml).toMatch(/class="cc-nav-back[^"]*"[^>]*wx:if="\{\{canBack\}\}"/)
    // 「我的」胶囊本身不再受 canBack 约束（文字节点的 wx:if 是图标收窄逻辑，不算）
    expect(wxml).not.toMatch(/class="cc-nav-me(?: \{\{|")[^"]*"[^>]*wx:if/)
    expect(wxml).toMatch(/class="cc-nav-me \{\{canBack \? 'cc-nav-me-compact' : ''\}\}"[^>]*bindtap="goMe"/)
    expect(wxml).toContain('wc-user-icon')
    // 文字只在无返回箭头的落地页渲染；并排时收窄为圆形图标钮（渐进式披露）
    expect(wxml).toMatch(/class="cc-nav-me-text" wx:if="\{\{!canBack\}\}"/)
    expect(wxml).toContain('>我的<')
    // 顺序：返回箭头 → 我的 → 标题（我的紧随箭头右侧，标题绝对居中不参与 flex 挤压）
    const backIdx = wxml.indexOf('class="cc-nav-back')
    const meIdx = wxml.indexOf('class="cc-nav-me')
    const titleIdx = wxml.indexOf('class="cc-nav-title')
    expect(backIdx).toBeGreaterThan(-1)
    expect(meIdx).toBeGreaterThan(backIdx)
    expect(titleIdx).toBeGreaterThan(meIdx)
    const navMe = /\.cc-nav-me\s*\{([^}]*)\}/.exec(wxss)?.[1] || ''
    expect(navMe).toContain('transform: translateY(8rpx)')
    expect(navMe).toContain('border: 1rpx solid rgba(var(--wc-primary-rgb), 0.45)')
    // 胶囊必须走内容高度的 flex 项居中，不能被 absolute top/bottom 拉满整条 44px 导航条
    expect(navMe).not.toContain('position: absolute')
    expect(navMe).not.toContain('top: 0')
    // 并排时的圆形图标钮：正圆 + 白色半透明底，图标不再带右侧间距
    const compact = /\.cc-nav-me\.cc-nav-me-compact\s*\{([^}]*)\}/.exec(wxss)?.[1] || ''
    expect(compact).toContain('padding: 10rpx')
    expect(compact).toContain('border-radius: 50%')
    expect(wxss).toContain('.cc-nav-me.cc-nav-me-compact .wc-user-icon { margin-right: 0; }')
    // 箭头与胶囊并排时同步下移 8rpx，两者垂直中心对齐右侧微信胶囊
    const navBack = /\.cc-nav-back\s*\{([^}]*)\}/.exec(wxss)?.[1] || ''
    expect(navBack).toContain('transform: translateY(8rpx)')
    // 有返回箭头时标题左右对称加大留白（240rpx），保持屏幕绝对居中并给左侧双控件让位
    expect(wxml).toContain("{{canBack ? 'has-back' : ''}}")
    const hasBack = /\.cc-nav-title\.has-back\s*\{([^}]*)\}/.exec(wxss)?.[1] || ''
    expect(hasBack).toMatch(/padding:\s*0\s+240rpx/)
    expect(wxss).toMatch(/\.cc-nav-title\s*\{[^}]*transform:\s*translateY\(8rpx\)/)
    expect(ts).toContain("goMe() {")
    expect(ts).toContain("'/pages/employee/me/me'")
  })

  it('P1：无头像员工用克制的姓名尾字占位，不再整段大字塞满圆形', () => {
    const ts = read('pages/company-card/company-card.ts')
    const wxml = read('pages/company-card/company-card.wxml')
    const wxss = read('pages/company-card/company-card.wxss')
    expect(ts).toContain('avatarText')
    expect(ts).toContain('avatarInitial')
    expect(wxml).toContain('{{item.avatarText}}')
    const block = /\.cc-avatar-ph\s*\{([^}]*)\}/.exec(wxss)?.[1] || ''
    expect(block).toMatch(/font-size:\s*(2[0-9]|30)rpx/)
    expect(block).toMatch(/font-weight:\s*500/)
  })

  it('P2：腾讯视频档播放键与暗遮罩收窄，不遮挡封面主标题', () => {
    const app = read('app.wxss')
    const btn = /\.company-video \.cv-tapstart-btn\s*\{([^}]*)\}/.exec(app)?.[1] || ''
    const mask = /\.company-video \.cv-tapstart\s*\{([^}]*)\}/.exec(app)?.[1] || ''
    const btnSize = /width:\s*(\d+)rpx/.exec(btn)
    expect(btnSize, '播放键应缩到 88rpx 以内').toBeTruthy()
    expect(Number(btnSize![1])).toBeLessThanOrEqual(88)
    const maskAlpha = /rgba\(0,\s*0,\s*0,\s*([\d.]+)\)/.exec(mask)
    expect(maskAlpha, '启动遮罩应轻于 0.15').toBeTruthy()
    expect(Number(maskAlpha![1])).toBeLessThanOrEqual(0.15)
  })
})
