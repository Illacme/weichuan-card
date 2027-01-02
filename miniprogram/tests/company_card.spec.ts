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
    expect(wxml).toMatch(/<view class="cc-profile" wx:if="\{\{portalFace\.showIntro && \(showVideo \|\| company\.introText\)\}\}">/)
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
  it('渲染精选案例与业务服务两块门面内容，图片挂 binderror，且不塞搜索框', () => {
    const wxml = read('pages/company-card/company-card.wxml')
    expect(wxml).toContain('精选案例')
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
    expect(ts).toContain("'/pages/project/list/list?categoryId=' + catId + '&from=company'")
    expect(ts).toMatch(/onProjectTap[\s\S]*&from=company/)
    expect(ts).toMatch(/onServiceTap[\s\S]*&from=company/)
  })

  it('0122：资质荣誉独立证书墙——走 /api/honors，与业绩分类 / 项目案例彻底解耦', () => {
    const wxml = read('pages/company-card/company-card.wxml')
    const wxss = read('pages/company-card/company-card.wxss')
    const ts = read('pages/company-card/company-card.ts')
    const types = read('utils/types.ts')
    // 独立接口并行加载，失败静默降级；摘要卡不再纳入 honors
    expect(ts).toContain("softGet('/api/honors', sig)")
    expect(ts).toContain('const [r, ach, svc, hon] = batch')
    expect(ts).toContain('certificateThumb: thumbnailURL(certificate)')
    expect(ts).toContain('honors: [],')
    expect(wxml).toContain('wx:if="{{portalFace.showProjects && (featured.length || (portalFace.showProjectCategories && portalCategories.length))}}"')
    expect(wxml).toContain('wx:if="{{portalFace.showServices && services.length}}"')
    // 证书墙是独立区块，位于精选案例白卡之前；横滑证书卡 + 徽章兜底
    expect(wxml).toContain('class="cc-honors" wx:if="{{portalFace.showHonors && honors.length}}"')
    expect(wxml).toMatch(/scroll-view class="cc-honor-scroll" scroll-x/)
    expect(wxml).toMatch(/wx:for="\{\{honors\}\}"[^>]*bindtap="onHonorTap"/)
    expect(wxml).toContain('data-fail="honorImgsFail"')
    expect(wxml).toContain('class="cc-honor-badge" wx:else')
    expect(wxml).toContain('{{item.issuer}}{{item.issuer && item.issuedAt ? \' · \' : \'\'}}{{item.issuedAt}}')
    expect(wxml.indexOf('class="cc-honors"')).toBeLessThan(wxml.indexOf('class="cc-projects"'))
    // 专属呈现样式，不复用项目行 .cc-project
    expect(wxss).toMatch(/\.cc-honor-frame\s*\{[^}]*border: 2rpx solid/)
    expect(wxss).toMatch(/\.cc-honor-badge-mark\s*\{[^}]*border-radius: 50%/)
    expect(wxss).toContain('.cc-honor-scroll')
    expect(wxml).not.toContain('data-arr="honors"')
    expect(wxml).not.toContain('goHonorList')
    // 点击证书全屏看大图，而不是跳项目详情
    expect(ts).toMatch(/onHonorTap\(e: any\) \{[\s\S]*wx\.previewImage\(\{ current:[\s\S]*urls \}\)/)
    // 0120/0121 分类复用彻底下线
    expect(ts).not.toContain('loadHonors')
    expect(ts).not.toContain('portalHonorCategoryID')
    expect(ts).not.toContain('/资质|荣誉/')
    expect(types).toMatch(/export interface Honor \{[\s\S]*certificate: string/)
    expect(types).not.toContain('portalHonorCategoryID')
  })

  it('0124：门户页留资改为内容流末尾底部卡片，支持发给管理员或指定员工', () => {
    const ts = read('pages/company-card/company-card.ts')
    const wxml = read('pages/company-card/company-card.wxml')
    const wxss = read('pages/company-card/company-card.wxss')
    const go = readFileSync(resolve(repoRoot, 'backend/internal/handler/handler.go'), 'utf8')
    // 后端按企业门面配置的承接方下发 leadEntry；admin 不带任何员工信息，
    // staff 只在指定员工在职时下发；既无员工也不误派给其他人。
    expect(go).toMatch(/"leadEntry":\s+leadEntry/)
    expect(go).toContain('portal_lead_target, portal_lead_staff_id')
    expect(go).toContain('"target": portalLeadTarget')
    expect(go).toContain('"entryTitle": leadEntryTitle')
    expect(go).toContain('"staff_id = ? AND company_id = ? AND status = ?"')
    expect(go).not.toContain('Order("staff_id asc")')
    // 不多发一趟请求，从主体响应透传并校验承接方
    expect(ts).toContain('leadEntry: null as any')
    expect(ts).toContain("r.leadEntry && (r.leadEntry.target === 'admin' || Number(r.leadEntry.staffId) > 0)")
    expect(ts).toContain('leadEntry:')
    // admin 只带 target=admin + companyId；staff 带 staffId / owner / title / promise
    const tap = /onLeadTap\(\) \{([\s\S]*?)\n  \}/.exec(ts)
    expect(tap, 'company-card.ts 里找不到 onLeadTap').toBeTruthy()
    expect(tap![1]).toContain("le.target === 'admin'")
    expect(tap![1]).toContain("q.push('target=admin', 'companyId=' + cid)")
    expect(tap![1]).toContain("'staffId=' + le.staffId")
    expect(tap![1]).toContain('owner=')
    expect(tap![1]).toContain("'promise=' + le.promiseDays")
    expect(tap![1]).toContain("'/pages/lead/lead?'")
    // 入口在内容流末尾的独立底部卡片，与员工页 .mp-lead-entry 同款，
    // 不再塞进企业身份卡的电话/地址联系行；关闭入口或员工停用时整块收起。
    expect(wxml).toContain('<view class="cc-contact" wx:if="{{(portalFace.showTel && company.tel) || (portalFace.showAddress && company.address)}}">')
    expect(wxml).not.toContain('cc-icon-lead')
    expect(wxml).not.toContain('cc-act-arrow')
    expect(wxml).toMatch(/wx:if="\{\{leadEntry\}\}" class="cc-lead-entry" bindtap="onLeadTap"/)
    expect(wxml).toContain('class="cc-lead-entry-chip"')
    expect(wxml).toContain("{{leadEntry.entryTitle || '留下联系方式'}}")
    expect(wxml.indexOf('cc-lead-entry')).toBeGreaterThan(wxml.indexOf('查看全部 {{total}} 位同事'))
    // 副标题逐字沿用员工名片页的完整邀请话术（不许简化成「我们会尽快与您联系」），
    // 仍保持单行，不堆第二行承接人把卡片撑高；承接方在进入留资页后与提交结果里告知。
    expect(wxml).toContain('class="cc-lead-entry-sub">{{leadEntrySub}}</view>')
    const cardTs = read('pages/company-card/company-card.ts')
    const empTs = readFileSync(resolve(miniRoot, 'pages/index/index.ts'), 'utf8')
    for (const phrase of [
      '想进一步了解？留个电话，我会尽快联系您',
      '想进一步了解？留个电话，我会在 ${leadPromiseDays} 天内联系您',
    ]) {
      expect(empTs, `员工页含原话术：${phrase}`).toContain(phrase)
    }
    expect(cardTs).toContain('想进一步了解？留个电话，我会尽快联系您')
    expect(cardTs).toContain('想进一步了解？留个电话，我会在 ${leadPromiseDays} 天内联系您')
    expect(cardTs).not.toContain('我们会尽快与您联系')
    expect(wxml).not.toContain('receiverText')
    expect(wxml).not.toContain('cc-lead-entry-promise')
    expect(wxss).toContain('.cc-lead-entry {')
    expect(wxss).not.toContain('.cc-lead-entry-promise')
    expect(wxss).toContain('var(--wc-primary)')
    expect(wxss).not.toContain('.cc-icon-lead')
    // 配置入口已迁到「企业门面」页签下的「访客留资」，并带承接方选择
    const portal = readFileSync(resolve(repoRoot, 'frontend/src/views/content/PortalVisitorConfig.vue'), 'utf8')
    expect(portal).toContain('发给管理员')
    expect(portal).toContain('指定员工')
    expect(portal).toContain('portalLeadTarget')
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

  it('0125：企业门户页专属门面（头图 + 遮罩、一句话介绍、四项内容显隐），留空零突变', () => {
    const ts = read('pages/company-card/company-card.ts')
    const wxml = read('pages/company-card/company-card.wxml')
    const wxss = read('pages/company-card/company-card.wxss')
    const go = readFileSync(resolve(repoRoot, 'backend/internal/handler/handler.go'), 'utf8')
    const face = readFileSync(resolve(repoRoot, 'backend/internal/model/portal_face.go'), 'utf8')

    // 后端随 /api/team 一并下发 portalFace；无布局行时给与升级前完全一致的五项 true + 空头图标语
    expect(go).toMatch(/"portalFace":\s+portalFace/)
    expect(go).toContain('portal_hero, portal_hero_mask, portal_headline, portal_show_contact, portal_show_tel, portal_show_address, portal_show_intro, portal_show_honors, portal_show_honors_title, portal_honors_title, portal_show_projects, portal_show_projects_title, portal_projects_title, portal_show_services, portal_show_services_title, portal_services_title, portal_show_staff_title, portal_staff_title, portal_show_project_categories, portal_show_categories, portal_show_categories_title, portal_categories_title, portal_show_showcase, portal_order')
    expect(go).toContain('model.DefaultPortalFace()')
    expect(face).toContain('DefaultPortalHeroMask    = 40')
    expect(face).toContain('MaxPortalHeroMask        = 80')

    // 端上映射：遮罩 0~80 夹取并转 0.xx 字符串；资源引用经 assetUrl 归一
    expect(ts).toContain('const pf = r.portalFace || {}')
    expect(ts).toContain('Math.min(80, Math.max(0, Math.round(rawMask)))')
    expect(ts).toContain('maskRatio: (heroMask / 100).toFixed(2)')
    expect(ts).toContain('hero: assetUrl(pf.hero)')
    expect(ts).toContain('portalFace,')

    // 头图 + 遮罩只作顶部品牌横幅；身份卡企业全称与一句话介绍始终保留，
    // 不因头图隐藏、也不在横幅上用简称覆盖，缺省逐字同升级前
    expect(wxml).toMatch(/<view class="cc-face-banner" wx:if="\{\{portalFace\.hero\}\}">/)
    expect(wxml).toContain('style="background: rgba(0, 0, 0, {{portalFace.maskRatio}})"')
    expect(wxml).toContain(`<view class="cc-fullname">{{company.fullName || company.shortName || ''}}</view>`)
    expect(wxml).toContain('class="cc-headline" wx:if="{{portalFace.headline}}"')
    expect(wxml).not.toContain('!portalFace.hero')
    expect(wxml).not.toContain('cc-face-banner-name')
    expect(wxml).not.toContain('cc-face-banner-headline')
    expect(wxss).toContain('.cc-face-banner {')
    expect(wxss).toContain('.cc-headline {')

    // 展示内容各自独立开关，均缺省 true；联系方式拆成电话 / 地址两颗；
    // 员工名片墙与留资入口不受它们控制
    expect(wxml).toMatch(/<view class="cc-contact" wx:if="\{\{\(portalFace\.showTel && company\.tel\) \|\| \(portalFace\.showAddress && company\.address\)\}\}">/)
    expect(wxml).toMatch(/<view class="cc-profile" wx:if="\{\{portalFace\.showIntro &&/)
    expect(wxml).toMatch(/<view class="cc-honors" wx:if="\{\{portalFace\.showHonors &&/)
    expect(wxml).toMatch(/<view class="cc-projects" wx:if="\{\{portalFace\.showProjects &&/)
    expect(wxml).toMatch(/<view class="cc-services" wx:if="\{\{portalFace\.showServices &&/)
    expect(wxml).not.toContain('portalFace.showShowcase')
    expect(wxml).toMatch(/<view class="cc-staff" wx:if="\{\{showTeamWall\}\}">/)
    expect(wxml).toMatch(/wx:if="\{\{leadEntry\}\}" class="cc-lead-entry"/)

    // 后台配置入口与企业门户页形象同在「企业门户页」页签，且提交只含本页十九项
    const panel = readFileSync(resolve(repoRoot, 'frontend/src/views/content/PortalFaceConfig.vue'), 'utf8')
    expect(panel).toContain('这里的所有设置只作用于企业门户页，不改变员工名片页')
    expect(panel).toContain('portalHeroMask')
    expect(panel).toContain('portalShowTel')
    expect(panel).toContain('portalShowAddress')
    expect(panel).toContain('portalShowHonorsTitle')
    expect(panel).toContain('portalShowStaffTitle')
    expect(panel).toContain('portalShowProjects')
    expect(panel).toContain('portalShowServices')
    expect(panel).toContain('portalOrder')
  })

  it('0126 / 0127 / 0130：中间六块按 portalFace.blocks 顺序渲染，身份卡与留资卡片固定在循环外', () => {
    const ts = read('pages/company-card/company-card.ts')
    const wxml = read('pages/company-card/company-card.wxml')
    const wxss = read('pages/company-card/company-card.wxss')
    const blocks = readFileSync(resolve(miniRoot, 'utils/portalBlocks.ts'), 'utf8')
    const go = readFileSync(resolve(repoRoot, 'backend/internal/model/portal_order.go'), 'utf8')

    // 端上默认顺序与后端逐项对账
    expect(blocks).toContain("['intro', 'honors', 'projects', 'services', 'staff', 'categories']")
    expect(blocks).toContain('export function normalizePortalBlocks')
    for (const k of ['intro', 'honors', 'projects', 'services', 'staff', 'categories']) {
      expect(go).toContain(`PortalBlock${k[0].toUpperCase()}${k.slice(1)}`)
    }
    expect(ts).toContain("import { DEFAULT_PORTAL_BLOCKS, normalizePortalBlocks } from '../../utils/portalBlocks'")
    expect(ts).toContain('blocks: DEFAULT_PORTAL_BLOCKS.slice()')
    expect(ts).toContain('blocks: normalizePortalBlocks(pf.blocks)')

    // 六块抽成模板，主模板按序调用；不靠 flex order
    for (const k of ['intro', 'honors', 'projects', 'services', 'staff', 'categories']) {
      expect(wxml).toContain(`<template name="cc-block-${k}">`)
    }
    expect(wxml).not.toContain('<template name="cc-block-showcase">')
    expect(wxml).toContain('<block wx:for="{{portalFace.blocks}}" wx:key="*this">')
    expect(wxml).toContain('<template is="cc-block-{{item}}"')
    expect(wxml).not.toContain('order:')

    // 精选案例与业务服务各自一张独立白卡、各自独立显隐，样式间距与原 cc-showcase 等价
    expect(wxml).toContain('<view class="cc-projects" wx:if="{{portalFace.showProjects && (featured.length || (portalFace.showProjectCategories && portalCategories.length))}}">')
    expect(wxml).toContain('<view class="cc-services" wx:if="{{portalFace.showServices && services.length}}">')
    expect(wxss).toMatch(/\.cc-projects,\s*\.cc-services,\s*\.cc-categories\s*\{\s*margin-top: 20rpx;/)
    expect(ts).toContain('showProjects: pf.showProjects !== undefined ? pf.showProjects !== false : pf.showShowcase !== false')
    expect(ts).toContain('showServices: pf.showServices !== undefined ? pf.showServices !== false : pf.showShowcase !== false')

    // 顺序循环夹在身份卡之后、底部留资卡片之前
    const heroIdx = wxml.indexOf('<view class="cc-hero">')
    const loopIdx = wxml.indexOf('<block wx:for="{{portalFace.blocks}}" wx:key="*this">')
    const leadIdx = wxml.indexOf('class="cc-lead-entry"')
    expect(heroIdx).toBeGreaterThan(0)
    expect(loopIdx).toBeGreaterThan(heroIdx)
    expect(leadIdx).toBeGreaterThan(loopIdx)

    // 后台预览与真机同序同口径：两颗独立开关 + 六块标签
    const panel = readFileSync(resolve(repoRoot, 'frontend/src/views/content/PortalFaceConfig.vue'), 'utf8')
    expect(panel).toContain('v-for="(key, idx) in form.portalOrder"')
    expect(panel).toContain('portalOrder: [...form.portalOrder]')
    expect(panel).toContain('showProjects: form.portalShowProjects')
    expect(panel).toContain('showServices: form.portalShowServices')
    expect(panel).not.toContain('showcase: form.portalShowShowcase')
  })

  it('0127 / 0130：兼容 0126 四键与 0127 五键旧顺序，末尾补 categories', () => {
    const blocks = readFileSync(resolve(miniRoot, 'utils/portalBlocks.ts'), 'utf8')
    const go = readFileSync(resolve(repoRoot, 'backend/internal/model/portal_order.go'), 'utf8')
    expect(blocks).toContain("arr.indexOf('showcase')")
    expect(blocks).toContain("out.push('projects', 'services')")
    expect(blocks).toContain("[...arr, 'categories']")
    expect(go).toContain('if k == "showcase"')
    expect(go).toContain('out = append(out, PortalBlockProjects, PortalBlockServices)')
    expect(go).toContain('append(append([]string(nil), arr...), PortalBlockCategories)')
  })

  it('0128：联系电话与企业地址独立显隐，四块标题可隐藏或改名，预览与真机同口径', () => {
    const ts = read('pages/company-card/company-card.ts')
    const wxml = read('pages/company-card/company-card.wxml')
    const preview = readFileSync(resolve(repoRoot, 'frontend/src/utils/portalLivePreview.ts'), 'utf8')
    const panel = readFileSync(resolve(repoRoot, 'frontend/src/views/content/PortalFaceConfig.vue'), 'utf8')

    // 端上缺省态与旧 showContact 兼容回落
    expect(ts).toContain('showTel: true,')
    expect(ts).toContain('showAddress: true,')
    expect(ts).toContain('const showTel = pf.showTel !== undefined ? pf.showTel !== false : contactCompat')
    expect(ts).toContain('const showAddress = pf.showAddress !== undefined ? pf.showAddress !== false : contactCompat')
    expect(ts).toContain('function resolvePortalTitle(')
    expect(ts).toContain("Array.from(String(custom || '').trim()).slice(0, 32).join('')")
    for (const [visible, custom, fallback] of [
      ['showHonorsTitle', 'honorsTitle', '资质荣誉'],
      ['showProjectsTitle', 'projectsTitle', '精选案例'],
      ['showServicesTitle', 'servicesTitle', '业务服务'],
      ['showStaffTitle', 'staffTitle', '员工名片墙'],
    ]) {
      expect(ts).toContain(`resolvePortalTitle(pf.${visible}, pf.${custom}, '${fallback}')`)
    }

    // 两条联系行分别受 showTel / showAddress 控制；四块标题均走动态标题字段
    expect(wxml).toContain('wx:if="{{portalFace.showTel && company.tel}}" bindtap="onCall"')
    expect(wxml).toContain('wx:if="{{portalFace.showAddress && company.address}}" bindtap="onCopyAddress"')
    expect(wxml).toContain('<view class="cc-block-head" wx:if="{{portalFace.honorsTitle}}">')
    expect(wxml).toContain('wx:if="{{portalFace.projectsTitle}}">{{portalFace.projectsTitle}}</view>')
    expect(wxml).toContain('<view class="cc-block-head" wx:if="{{portalFace.servicesTitle}}">')
    expect(wxml).toContain('wx:if="{{portalFace.staffTitle}}">{{portalFace.staffTitle}}</view>')
    expect(wxml).not.toContain('精选项目')

    // 后台预览与真机同一套判定：隐藏标题时 honors / services 头节点一起收起
    expect(preview).toContain("function headHtml(")
    expect(preview).toContain("return inner ? `<div class=\"cc-block-head\">${inner}</div>` : ''")
    expect(preview).toContain("honors: '资质荣誉'")
    expect(preview).toContain("projects: '精选案例'")
    expect(preview).toContain("services: '业务服务'")
    expect(preview).toContain("staff: '员工名片墙'")
    expect(preview).not.toContain('精选项目')
    expect(panel).toContain('portalShowTel')
    expect(panel).toContain('portalShowAddress')
    expect(panel).toContain('portalHonorsTitle')
    expect(panel).toContain('portalProjectsTitle')
    expect(panel).toContain('portalServicesTitle')
    expect(panel).toContain('portalStaffTitle')
  })

  it('0130：方案 1 精选案例分类胶囊与方案 2 独立业绩分类导航，默认关闭、独立开关与同源预览', () => {
    const ts = read('pages/company-card/company-card.ts')
    const wxml = read('pages/company-card/company-card.wxml')
    const wxss = read('pages/company-card/company-card.wxss')
    const preview = readFileSync(resolve(repoRoot, 'frontend/src/utils/portalLivePreview.ts'), 'utf8')
    const panel = readFileSync(resolve(repoRoot, 'frontend/src/views/content/PortalFaceConfig.vue'), 'utf8')
    const api = readFileSync(resolve(repoRoot, 'frontend/src/api/content.ts'), 'utf8')

    // 端上缺省与字段映射：两项默认关闭、导航标题默认显示且默认名「业绩分类」
    expect(ts).toContain('showProjectCategories: false,')
    expect(ts).toContain('showCategories: false,')
    expect(ts).toContain("categoriesTitle: '业绩分类',")
    expect(ts).toContain('showProjectCategories: pf.showProjectCategories === true')
    expect(ts).toContain('showCategories: pf.showCategories === true')
    expect(ts).toContain('showCategoriesTitle: pf.showCategoriesTitle !== false')
    expect(ts).toContain("resolvePortalTitle(pf.showCategoriesTitle, pf.categoriesTitle, '业绩分类')")
    // 分类数据复用 /api/achievements.categories；方案 1 按需查 /api/projects 并保留「全部」缓存
    expect(ts).toContain("softGet('/api/achievements', sig)")
    expect(ts).toContain('ach && ach.categories')
    expect(ts).toContain("request('GET', '/api/projects', { categoryId: catId }, sig)")
    expect(ts).toContain('featuredCategoryId: 0,')
    expect(ts).toContain('onProjectCategoryTap(')
    expect(ts).toContain('onCategoryNavTap(')
    expect(ts).toContain("'/pages/project/list/list?categoryId=' + catId + '&from=company'")

    // 模板：胶囊行与独立六块之一，均默认关闭；隐藏标题连头节点收起
    expect(wxml).toContain('wx:if="{{portalFace.showProjectCategories && portalCategories.length}}"')
    expect(wxml).toContain('bindtap="onProjectCategoryTap"')
    expect(wxml).toContain('该分类下暂无精选案例')
    expect(wxml).toContain('<template name="cc-block-categories">')
    expect(wxml).toContain('wx:if="{{portalFace.showCategories && portalCategories.length}}"')
    expect(wxml).toContain('<view class="cc-block-head" wx:if="{{portalFace.categoriesTitle}}">')
    expect(wxml).toContain('bindtap="onCategoryNavTap"')
    expect(wxml).toContain('featuredCategoryId: featuredCategoryId, portalCategories: portalCategories')
    expect(wxss).toContain('.cc-cat-chips {')
    expect(wxss).toContain('.cc-cat-grid {')

    // 后台预览与真机同口径：两项独立开关、六块标题与 23 项精确 payload
    expect(preview).toContain("categories: '业绩分类'")
    expect(preview).toContain('face.showProjectCategories')
    expect(preview).toContain('face.showCategories')
    expect(panel).toContain('portalShowProjectCategories')
    expect(panel).toContain('portalShowCategories')
    expect(panel).toContain('portalShowCategoriesTitle')
    expect(panel).toContain('portalCategoriesTitle')
    expect(api).toContain('portalShowProjectCategories: boolean')
    expect(api).toContain('portalShowCategories: boolean')
  })

  it('视觉归属：企业门户页只沿用企业统一主题，不读取员工自选风格', () => {
    const ts = read('pages/company-card/company-card.ts')
    const indexTs = read('pages/index/index.ts')
    for (const kw of ['staffStyle', 'staffCardBg', 'styleOverride', 'StaffStyleOverride']) {
      expect(ts, `门户页不应读取员工自选样式 ${kw}`).not.toContain(kw)
    }
    // 员工名片页才按 /api/card 下发的自选覆盖套用主题
    expect(indexTs).toContain('cs.styleId')
    expect(indexTs).toContain('normalizeStyle(cs.styleId)')
  })
})
