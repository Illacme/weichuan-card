import { describe, it, expect } from 'vitest'
import {
  rpxToPx,
  comboId,
  variantClassFor,
  tokenCss,
  variantCssFor,
  buildLivePreviewHtml,
  liveCanvasHeight,
} from './themeLivePreview'
import livePreview from '@/assets/theme-previews/live-preview.json'
import previewManifest from '@/assets/theme-previews/manifest.json'

describe('themeLivePreview（模块变体实时预览纯函数）', () => {
  it('rpxToPx 与出图脚本 to_css_value 同规则：1rpx=0.5px，色值不动', () => {
    expect(rpxToPx('0 6rpx 18rpx rgba(30, 90, 160, 0.08)')).toBe('0 3px 9px rgba(30, 90, 160, 0.08)')
    expect(rpxToPx('20rpx 18rpx 16rpx')).toBe('10px 9px 8px')
    expect(rpxToPx('#1a8cff')).toBe('#1a8cff')
    expect(rpxToPx('2.5rpx')).toBe('1.25px')
  })

  it('comboId 两轴组合键，缺省色系落 default', () => {
    expect(comboId('default', null)).toBe('default--default')
    expect(comboId('ink', 'brand-ocean')).toBe('ink--brand-ocean')
  })

  it('variantClassFor：只挂非 default 且导出物里有 .mv-* 规则的变体', () => {
    expect(variantClassFor(null)).toBe('')
    expect(variantClassFor({})).toBe('')
    expect(variantClassFor({ hero: 'default' })).toBe('')
    expect(variantClassFor({ hero: 'bogus' })).toBe('') // 无规则，挂了也是摆设
    expect(variantClassFor({ ghost: 'sidebar' } as any)).toBe('')
    expect(variantClassFor({ hero: 'badge' })).toBe('mv-hero--badge')
    expect(variantClassFor({ services: 'cards', hero: 'sidebar' })).toBe(
      'mv-hero--sidebar mv-services--cards'
    )
  })

  it('tokenCss / variantCssFor：token 转 px、变体规则按 class 拼', () => {
    const tok = tokenCss('default--default')
    expect(tok).toContain('--wc-primary: #1a8cff')
    expect(tok).not.toContain('rpx')
    expect(variantCssFor('mv-hero--badge')).toContain('.mv-hero--badge .emp-card')
    expect(variantCssFor('')).toBe('')
  })

  it('buildLivePreviewHtml：装了变体 → 根节点 class + 对应规则 + px token，无残留标记', () => {
    const html = buildLivePreviewHtml({
      styleId: 'default',
      brandColorId: null,
      variants: { hero: 'badge', services: 'cards' },
      baseUrl: '/',
    })
    expect(html).toContain('class="phone mv-hero--badge mv-services--cards"')
    expect(html).toContain('.mv-hero--badge .emp-card')
    expect(html).toContain('.mv-services--cards')
    expect(html).toContain('--wc-primary: #1a8cff')
    // 注入的 token 声明块里 7 个含 rpx 值必须全转 px（模板注释里的「2rpx→1px」说明文字不算）
    expect(tokenCss('default--default')).not.toContain('rpx')
    expect(variantCssFor('mv-hero--badge mv-services--cards')).not.toContain('rpx')
    // 六个哨兵全部替换干净（残留即半截预览，静默失败）
    for (const mark of ['__WC_TOKENS__', '__WC_HEIGHT__', '__WC_LAYOUT__', '__WC_VARIANTS__', '__WC_ROOT_CLASS__', '__WC_ASSET__']) {
      expect(html, `残留标记 ${mark}`).not.toContain(mark)
    }
  })

  it('buildLivePreviewHtml：空变体 → 根节点无 class、无 .mv-* 规则（视觉零突变）', () => {
    const html = buildLivePreviewHtml({ styleId: 'ink', brandColorId: 'brand-ocean', variants: {} })
    expect(html).toContain('class="phone "')
    expect(html).not.toContain('.mv-')
    expect(html).toContain((previewManifest.comboTokens as any)['ink--brand-ocean']['--wc-primary'])
  })

  it('素材 URL 按 baseUrl 拼接（子路径部署不误打站点根）', () => {
    const root = buildLivePreviewHtml({ styleId: 'default', brandColorId: null, baseUrl: '/' })
    expect(root).toContain('src="/theme-previews/assets/cover-company.jpg"')
    const sub = buildLivePreviewHtml({ styleId: 'default', brandColorId: null, baseUrl: '/card/' })
    expect(sub).toContain('src="/card/theme-previews/assets/cover-company.jpg"')
  })

  it('画布高度按 styleId 从 manifest 收口，与静态出图同源', () => {
    for (const sid of ['default', 'ink', 'warm', 'teal']) {
      expect(liveCanvasHeight(sid)).toBe((previewManifest.canvasByStyle as any)[sid])
    }
  })

  it('导出物本身结构完整（12 变体 + 15 素材 + 全标记）', () => {
    expect(Object.keys(livePreview.variantCss).length).toBeGreaterThanOrEqual(12)
    expect(livePreview.assets.length).toBe(15)
    expect(livePreview.template).toContain('__WC_ROOT_CLASS__')
  })

  // ===== 0095：名片卡背景 + 展示信息显隐 =====
  it('无背景/全显示时不注入任何额外 CSS（存量默认零突变）', () => {
    const html = buildLivePreviewHtml({ styleId: 'default', brandColorId: null, baseUrl: '/' })
    expect(html).toContain('class="card emp-card"')
    expect(html).not.toContain('has-bg')
    expect(html).not.toContain('.card.emp-card .ec-')
  })

  it('名片卡背景：加 has-bg 与 background-image，注入遮罩与反白 CSS；相对路径按 baseUrl 补全', () => {
    const html = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null, baseUrl: '/card/',
      cardBgImage: '/api/assets/file/cardbgs/cbg-noir-gold.jpg',
      cardBgMask: 55,
    })
    expect(html).toContain(`class="card emp-card has-bg" style="background-image:url('/card/api/assets/file/cardbgs/cbg-noir-gold.jpg')"`)
    expect(html).toContain('background-size:cover')
    expect(html).toContain('background:rgba(0,0,0,0.55)')
    expect(html).toContain('.card.emp-card.has-bg .ec-name,.card.emp-card.has-bg .ec-cname,.card.emp-card.has-bg .ec-val{color:#fff;}')
    expect(html).toContain('.card.emp-card.has-bg .case-btn{')
    // 绝对 URL 原样使用，不拼 baseUrl
    const abs = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null, baseUrl: '/card/',
      cardBgImage: 'https://cdn.example.com/a.jpg',
    })
    expect(abs).toContain(`background-image:url('https://cdn.example.com/a.jpg')`)
    // 遮罩钳在 0~100
    const hi = buildLivePreviewHtml({ styleId: 'default', brandColorId: null, cardBgImage: '/a.jpg', cardBgMask: 999 })
    expect(hi).toContain('rgba(0,0,0,1)')
  })

  it('展示信息显隐：按字段生成隐藏 CSS，隐藏的是节点本身而不是留空', () => {
    const html = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      fields: {
        showCompanyNameOnCard: false, showCaseButton: true,
        showContactPhone: false, showContactLandline: false,
        showContactEmail: true, showContactAddress: false,
      },
    })
    expect(html).toContain('.card.emp-card .ec-contact .ec-col:not(.ec-col-r){display:none;}')
    expect(html).toContain('.card.emp-card .ec-contact .ec-col-r .ec-line:first-child{display:none;}')
    expect(html).not.toContain('.ec-line:last-child{display:none;}')
    expect(html).toContain('.card.emp-card .ec-cname{display:none;}')
    expect(html).toContain('.card.emp-card .ec-line3{justify-content:flex-end;}')
    expect(html).toContain('.card.emp-card .ec-addr{display:none;}')
    expect(html).not.toContain('.ec-rows{display:none;}')
    // 全关联系列 → 整块联系表收起
    const allOff = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      fields: { showContactPhone: false, showContactLandline: false, showContactEmail: false },
    })
    expect(allOff).toContain('.card.emp-card .ec-rows{display:none;}')
    // 公司名与案例按钮全关 → 整行收起，不再画「贴右」
    const line3Off = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      fields: { showCompanyNameOnCard: false, showCaseButton: false },
    })
    expect(line3Off).toContain('.card.emp-card .ec-line3{display:none;}')
    expect(line3Off).not.toContain('justify-content:flex-end')
  })

  // ===== 「内容与展示」页版式注入（layout）=====
  it('layout 缺省不注入任何版式 CSS / 结构（外观风格页预览零突变）', () => {
    const html = buildLivePreviewHtml({ styleId: 'default', brandColorId: null, baseUrl: '/' })
    expect(html).not.toContain('cv-title')
    expect(html).not.toContain('.phone .mp-profile')
  })

  it('0108 海报入口卡片：模板含节点（紧跟名片卡、在公司简介前），showPosterCard=false 时才隐藏', () => {
    const html = buildLivePreviewHtml({ styleId: 'default', brandColorId: null, baseUrl: '/' })
    const card = html.indexOf('<div class="card emp-card"')
    const poster = html.indexOf('<div class="section mp-poster-entry"')
    const profile = html.indexOf('<div class="section mp-profile"')
    expect(card).toBeGreaterThan(-1)
    expect(poster).toBeGreaterThan(card)
    expect(profile).toBeGreaterThan(poster)
    expect(html).toContain('生成名片海报')
    expect(html).toContain('去生成')
    expect(html).not.toContain('.phone .mp-poster-entry{display:none;}')

    const off = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: { showPosterCard: false },
    })
    expect(off).toContain('.phone .mp-poster-entry{display:none;}')
    const on = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: { showPosterCard: true },
    })
    expect(on).not.toContain('.phone .mp-poster-entry{display:none;}')
  })

  it('LOGO 档位：hidden 整块隐藏；其余按大小给 slot 尺寸并在 slot 内对齐', () => {
    const hidden = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: { logoAlign: 'hidden', logoSize: 'large' },
    })
    expect(hidden).toContain('.card.emp-card .logo-ph{display:none;}')
    expect(hidden).not.toContain('.logo-ph{width:')

    const left = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: { logoAlign: 'left', logoSize: 'small' },
    })
    expect(left).toContain(
      '.card.emp-card .logo-ph{width:55px;height:18px;padding:0 4px;justify-content:flex-start;}'
    )

    const right = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: { logoAlign: 'right', logoSize: 'large' },
    })
    expect(right).toContain('width:95px;height:26px')
    expect(right).toContain('justify-content:flex-end;')
  })

  it('公司名 / 简介字号按档位注入（default 与 ink 基线不同），hidden 隐藏节点', () => {
    const big = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: { companyNameScale: 'large', introFontScale: 'large' },
    })
    expect(big).toContain('.phone .mp-profile .pf-text .company-name{font-size:18px;}')
    expect(big).toContain('.phone .mp-profile .pf-text .intro{font-size:15px;}')

    const inkMid = buildLivePreviewHtml({
      styleId: 'ink', brandColorId: null,
      layout: { companyNameScale: 'medium', introFontScale: 'small' },
    })
    expect(inkMid).toContain('.phone .mp-profile .pf-text .company-name{font-size:13px;}')
    expect(inkMid).toContain('.phone .mp-profile .pf-text .intro{font-size:11px;}')

    const off = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: { companyNameScale: 'hidden', introFontScale: 'hidden', introClamp: 3 },
    })
    expect(off).toContain(
      '.phone .mp-profile .pf-text .company-name,.phone .mp-profile .pf-text .company-name-line{display:none;}'
    )
    expect(off).toContain('.phone .mp-profile .pf-text .intro{display:none;}')
    // 简介关闭时不再叠加行数折叠（避免两条规则互相打架）
    expect(off).not.toContain('-webkit-line-clamp')
  })

  it('简介行数上限用 -webkit-line-clamp 折叠，0 不注入', () => {
    const clamped = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: { introFontScale: 'large', introClamp: 5 },
    })
    expect(clamped).toContain('-webkit-line-clamp:5;')
    expect(clamped).toContain('-webkit-box-orient:vertical;')
    const zero = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: { introClamp: 0 },
    })
    expect(zero).not.toContain('-webkit-line-clamp')
  })

  it('板块整块显隐 / 更多案例 / 标题隐藏与改名 / 换序', () => {
    const html = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: {
        showProfileBlock: false,
        showServiceBlock: false,
        showMoreCases: false,
        showAchievementTitle: false,
        showServiceTitle: false,
        achievementTitle: '核心<业绩>',
        serviceTitle: '服务 & 方案',
        order: ['service', 'achievement'],
      },
    })
    expect(html).toContain('.phone .mp-profile{display:none;}')
    expect(html).toContain('.phone .mp-services{display:none;}')
    expect(html).toContain('.phone .mp-achievements .sec-more{display:none;}')
    expect(html).toContain(
      '.phone .mp-achievements .sec-title,.phone .mp-achievements .sec-line{display:none;}'
    )
    expect(html).toContain(
      '.phone .mp-services .sec-title,.phone .mp-services .sec-line{display:none;}'
    )
    // 自定义标题必须转义后进 HTML
    expect(html).toContain('<span class="sec-title">核心&lt;业绩&gt;</span>')
    expect(html).toContain('<span class="sec-title">服务 &amp; 方案</span>')
    // 业务服务在前：源码里 mp-services 出现在 mp-achievements 之前，且两块都还在
    const svcIdx = html.indexOf('<div class="section mp-services"')
    const achIdx = html.indexOf('<div class="section mp-achievements"')
    expect(svcIdx).toBeGreaterThan(-1)
    expect(achIdx).toBeGreaterThan(-1)
    expect(svcIdx).toBeLessThan(achIdx)
    expect(html.indexOf('<span class="music">')).toBeGreaterThan(achIdx)
  })

  it('业绩分类数量 / 精选数量 / 裁切比例：按数量隐藏多余占位，按比例改裁切', () => {
    const few = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: { categoryLimit: 3, featuredCount: 1, featuredRatio: '16:9' },
    })
    expect(few).toContain('.phone .mp-achievements .cat-grid .cat-item:nth-child(n+4){display:none;}')
    expect(few).toContain('.phone .mp-achievements .featured .feat-item:nth-child(n+2){display:none;}')
    expect(few).toContain(
      '.phone .mp-achievements .feat-cover{height:auto;aspect-ratio:16 / 9;object-fit:cover;}'
    )

    const none = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: { categoryLimit: 0, featuredCount: 0, featuredRatio: 'none' },
    })
    expect(none).toContain('.phone .mp-achievements .cat-grid{display:none;}')
    expect(none).toContain('.phone .mp-achievements .featured{display:none;}')
    expect(none).not.toContain('aspect-ratio')
  })

  it('公司简介标题：显示时注入封面左上角（可改名），隐藏时不注入节点也不注入样式', () => {
    const shown = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: { showIntroTitle: true },
    })
    expect(shown).toContain('<div class="cv-title">公司简介</div>')
    expect(shown).toContain('.phone .mp-profile .cv-title{')
    const renamed = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: { showIntroTitle: true, introTitle: '关于我们' },
    })
    expect(renamed).toContain('<div class="cv-title">关于我们</div>')
    const hidden = buildLivePreviewHtml({
      styleId: 'default', brandColorId: null,
      layout: { showIntroTitle: false, introTitle: '关于我们' },
    })
    expect(hidden).not.toContain('cv-title')
  })
})
