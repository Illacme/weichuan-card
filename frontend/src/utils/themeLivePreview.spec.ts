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
})
