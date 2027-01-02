/**
 * 企业门户页后台实时预览（375px 手机画布，供 iframe srcdoc 使用）。
 *
 * 与真机 pages/company-card 同构的三条硬口径：
 *   1. 顺序由 portalFace.blocks 数据驱动，逐块生成 DOM，不用 CSS order；
 *   2. 头图只加不替：头图只是顶部品牌横幅，LOGO / 企业全称 / 一句话介绍始终在身份卡中；
 *   3. 显隐与标题与真机同字段：联系电话、企业地址各自独立；标题隐藏只收标题、内容照常显示。
 *
 * 视觉 token 复用员工页 theme-previews 的 comboTokens，保证同一家企业门户页与员工页
 * 共享企业统一的风格与品牌配色，不另立第二套皮肤。
 */
import { comboId, tokenCss } from './themeLivePreview'
import { normalizePortalOrder } from './portalBlocks'

export interface PortalPreviewTitle {
  /** false = 只收标题，内容照常显示（与真机 wx:if 同语义） */
  visible?: boolean
  /** 自定义标题，留空回默认名 */
  text?: string
}

export interface PortalPreviewFace {
  hero: string
  heroMask: number
  headline: string
  /** 0128：联系电话 / 企业地址各自独立；未给定时回落兼容列 showContact */
  showTel?: boolean
  showAddress?: boolean
  showContact?: boolean
  showIntro: boolean
  showHonors: boolean
  showProjects: boolean
  showServices: boolean
  /** 0130：方案 1 精选案例卡内分类胶囊；方案 2 独立业绩分类导航单元 */
  showProjectCategories?: boolean
  showCategories?: boolean
  blocks: string[]
  /** 0128 / 0130：五块标题的显示与改名 */
  titles?: Partial<Record<'honors' | 'projects' | 'services' | 'staff' | 'categories', PortalPreviewTitle>>
}

export interface PortalPreviewCompany {
  fullName: string
  shortName: string
  logo: string
  tel: string
  address: string
  introText?: string
}

export interface PortalPreviewInput {
  face: PortalPreviewFace
  company: PortalPreviewCompany
  styleId?: string
  brandColorId?: string | null
  showTeamWall?: boolean
  leadEntryVisible?: boolean
  leadEntryTitle?: string
  leadPromiseDays?: number
}

export const PORTAL_PREVIEW_DEFAULT_TITLES = {
  honors: '资质荣誉',
  projects: '精选案例',
  services: '业务服务',
  staff: '员工名片墙',
  categories: '业绩分类',
} as const

/** 预览里的分类名仅示意结构，真机以 /api/achievements.categories 为准 */
const PREVIEW_CATEGORY_NAMES = ['工程案例', '设备制造', '技术服务']

function escapeHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function safeUrl(s: unknown): string {
  const v = String(s ?? '').trim()
  return /^https?:\/\//i.test(v) || /^\//.test(v) ? escapeHtml(v) : ''
}

/** 标题最终显示串：visible=false 时为空串（隐藏只收标题、内容照常显示）；text 留空回落默认名 */
export function resolvePortalTitle(visible: boolean, text: string, defaultTitle: string): string {
  if (!visible) return ''
  const s = Array.from(String(text || '').trim()).slice(0, 32).join('')
  return s || defaultTitle
}

function titleHtml(
  key: keyof typeof PORTAL_PREVIEW_DEFAULT_TITLES,
  titles?: PortalPreviewInput['face']['titles']
): string {
  const cfg = titles?.[key]
  const resolved = resolvePortalTitle(cfg?.visible !== false, cfg?.text || '', PORTAL_PREVIEW_DEFAULT_TITLES[key])
  return resolved ? `<div class="cc-block-title">${escapeHtml(resolved)}</div>` : ''
}

/** 与真机一致：资质荣誉 / 业务服务隐藏标题时连头节点一起收起，不留空白。 */
function headHtml(
  key: 'honors' | 'services' | 'categories',
  titles?: PortalPreviewInput['face']['titles']
): string {
  const inner = titleHtml(key, titles)
  return inner ? `<div class="cc-block-head">${inner}</div>` : ''
}

function blockHtml(key: string, input: PortalPreviewInput): string {
  const { face, company } = input
  switch (key) {
    case 'intro': {
      if (!face.showIntro) return ''
      return `<div class="cc-profile">
        <div class="cc-video"><div class="cc-video-ph">企业视频</div></div>
        <div class="cc-intro">${escapeHtml((company.introText || '').trim() || '这里显示企业简介文字，可在「公司信息」中维护。')}</div>
      </div>`
    }
    case 'honors': {
      if (!face.showHonors) return ''
      return `<div class="cc-honors">
        ${headHtml('honors', face.titles)}
        <div class="cc-honor-scroll">
          <div class="cc-honor-card"><div class="cc-honor-frame"><div class="cc-honor-badge"><span>资质</span></div></div><div class="cc-honor-name">资质证书</div></div>
          <div class="cc-honor-card"><div class="cc-honor-frame"><div class="cc-honor-badge"><span>资质</span></div></div><div class="cc-honor-name">荣誉证书</div></div>
        </div>
      </div>`
    }
    case 'projects': {
      if (!face.showProjects) return ''
      const chips = face.showProjectCategories
        ? `<div class="cc-cat-chips"><span class="cc-cat-chip on">全部</span>${PREVIEW_CATEGORY_NAMES
            .map((n) => `<span class="cc-cat-chip">${escapeHtml(n)}</span>`).join('')}</div>`
        : ''
      return `<div class="cc-projects"><div class="cc-block">
        <div class="cc-block-head">${titleHtml('projects', face.titles)}<div class="cc-block-more">查看全部</div></div>
        ${chips}
        <div class="cc-project"><div class="cc-project-cover cc-project-cover-ph">精选案例</div><div class="cc-project-body"><div class="cc-project-name">项目案例</div><div class="cc-project-summary">这里显示企业精选案例摘要</div></div><div class="cc-project-arrow"></div></div>
      </div></div>`
    }
    case 'services': {
      if (!face.showServices) return ''
      return `<div class="cc-services"><div class="cc-block">
        ${headHtml('services', face.titles)}
        <div class="cc-service-grid">
          <div class="cc-service"><span class="cc-service-ph"></span><span class="cc-service-title">业务服务</span></div>
          <div class="cc-service"><span class="cc-service-ph"></span><span class="cc-service-title">业务服务</span></div>
        </div>
      </div></div>`
    }
    case 'staff': {
      if (input.showTeamWall === false) return ''
      return `<div class="cc-staff">
        <div class="cc-staff-head">${titleHtml('staff', face.titles)}<div class="cc-staff-sub">共 3 位同事</div></div>
        <div class="cc-grid">
          <div class="cc-cell"><div class="cc-avatar cc-avatar-ph">同事</div><div class="cc-cell-name">员工姓名</div></div>
          <div class="cc-cell"><div class="cc-avatar cc-avatar-ph">同事</div><div class="cc-cell-name">员工姓名</div></div>
          <div class="cc-cell"><div class="cc-avatar cc-avatar-ph">同事</div><div class="cc-cell-name">员工姓名</div></div>
        </div>
      </div>`
    }
    case 'categories': {
      if (!face.showCategories) return ''
      return `<div class="cc-categories"><div class="cc-block">
        ${headHtml('categories', face.titles)}
        <div class="cc-cat-grid">${PREVIEW_CATEGORY_NAMES
          .map((n) => `<div class="cc-cat-item"><span class="cc-cat-dot"></span><span class="cc-cat-name">${escapeHtml(n)}</span><span class="cc-cat-arrow"></span></div>`)
          .join('')}</div>
      </div></div>`
    }
    default:
      return ''
  }
}

function css(input: PortalPreviewInput): string {
  const combo = comboId(input.styleId || 'default', input.brandColorId ?? null)
  const tokens = tokenCss(combo)
  const mask = (Math.min(80, Math.max(0, Math.round(Number(input.face.heroMask) || 0))) / 100).toFixed(2)
  return `*{box-sizing:border-box;margin:0;padding:0}
html,body{width:375px;background:#eef2f6;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:#1b2a3a}
:root{
${tokens}
}
.cc-shell{min-height:100vh;background:linear-gradient(180deg,rgba(var(--wc-primary-rgb,26,140,255),.16),#f5f7fa 42%,#eef2f6)}
.cc-nav{height:76px;padding:28px 16px 0;display:flex;align-items:center;justify-content:flex-end}
.cc-nav-me{display:flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:999px;background:rgba(255,255,255,.86);color:#2b3745;font-size:12px;font-weight:600;box-shadow:0 2px 8px rgba(30,90,160,.08)}
.cc-nav-me i{width:12px;height:12px;border-radius:50%;border:2px solid var(--wc-primary)}
.cc-page{padding-bottom:24px}
.cc-face-banner{position:relative;height:180px;overflow:hidden;background:linear-gradient(135deg,#1d4b78,#2c6da8)}
.cc-face-banner img{width:100%;height:100%;object-fit:cover;display:block}
.cc-face-banner-mask{position:absolute;inset:0;background:rgba(0,0,0,${mask})}
.cc-hero{position:relative;margin:${input.face.hero ? '-12px 10px 0' : '4px 10px 0'};padding:20px 12px;background:#fff;border-radius:var(--wc-r-card,10px);box-shadow:var(--wc-card-shadow);text-align:center}
.cc-logo-wrap{width:56px;height:56px;margin:0 auto 10px;border-radius:12px;overflow:hidden;background:var(--wc-primary-soft,#f5faff);display:flex;align-items:center;justify-content:center}
.cc-logo{width:100%;height:100%;object-fit:contain;display:block}
.cc-logo-fallback{font-size:16px;font-weight:700;color:var(--wc-primary)}
.cc-fullname{font-size:17px;font-weight:700;color:#1b2a3a;line-height:1.4;word-break:break-all}
.cc-headline{margin-top:6px;font-size:12px;color:#7a8491;line-height:1.5}
.cc-contact{margin-top:14px;border-top:1px solid #eef2f6;padding-top:8px;text-align:left}
.cc-contact-row{display:flex;align-items:center;gap:10px;padding:9px 4px}
.cc-contact-icon{width:18px;height:18px;border-radius:50%;background:var(--wc-primary-chip,#e8f3ff);border:2px solid var(--wc-primary);flex:none}
.cc-contact-body{flex:1}
.cc-contact-label{font-size:10px;color:#8b98a6}
.cc-contact-value{margin-top:2px;font-size:13px;color:#2b3745}
.cc-contact-act{width:14px;height:14px;border-radius:50%;border:2px solid var(--wc-primary-border,#b3d9ff)}
.cc-profile{margin:20px 10px 0;background:#fff;border-radius:var(--wc-r-card,10px);box-shadow:var(--wc-card-shadow);overflow:hidden}
.cc-video-ph{height:150px;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,rgba(var(--wc-primary-rgb,26,140,255),.22),rgba(var(--wc-primary-rgb,26,140,255),.06));color:var(--wc-primary-deep,#1b66df);font-size:13px;font-weight:600}
.cc-intro{padding:14px 12px;font-size:12px;color:#5c6b7a;line-height:1.7}
.cc-honors{margin-top:20px}
.cc-honors .cc-block-head{padding:0 12px 10px}
.cc-block-head{display:flex;align-items:center;justify-content:space-between;padding-bottom:10px}
.cc-block-title{font-size:16px;font-weight:700;color:#1b2a3a;padding-left:8px;border-left:3px solid var(--wc-primary)}
.cc-block-more{font-size:11px;color:var(--wc-primary)}
.cc-honor-scroll{display:flex;gap:10px;overflow:hidden;padding:0 10px}
.cc-honor-card{width:112px;flex:none;background:#fff;border-radius:var(--wc-r-card,10px);box-shadow:var(--wc-card-shadow);padding:8px}
.cc-honor-frame{height:96px;border-radius:6px;border:1px solid #e5ebf2;display:flex;align-items:center;justify-content:center;background:#fafbfc}
.cc-honor-badge{width:42px;height:42px;border-radius:50%;background:var(--wc-primary-chip,#e8f3ff);display:flex;align-items:center;justify-content:center;font-size:11px;color:var(--wc-primary-deep,#1b66df);font-weight:700}
.cc-honor-name{margin-top:7px;font-size:11px;color:#2b3745;text-align:center;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.cc-projects,.cc-services{margin-top:20px}
.cc-block{margin:0 10px;background:#fff;border-radius:var(--wc-r-card,10px);box-shadow:var(--wc-card-shadow);padding:14px 12px 8px}
.cc-project{display:flex;align-items:center;gap:10px;padding:8px 0}
.cc-project-cover{width:64px;height:48px;border-radius:6px;flex:none;overflow:hidden}
.cc-project-cover-ph{display:flex;align-items:center;justify-content:center;background:var(--wc-primary-tint,#e8f1fb);color:var(--wc-primary-deep,#1b66df);font-size:10px}
.cc-project-body{flex:1;min-width:0}
.cc-project-name{font-size:13px;font-weight:600;color:#2b3745}
.cc-project-summary{margin-top:3px;font-size:11px;color:#8b98a6;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.cc-project-arrow{width:8px;height:8px;border-top:2px solid #c5ced8;border-right:2px solid #c5ced8;transform:rotate(45deg)}
.cc-service-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding-bottom:8px}
.cc-service{display:flex;align-items:center;gap:8px;background:#fafbfc;border-radius:8px;padding:10px 8px}
.cc-service-ph{width:20px;height:20px;border-radius:50%;flex:none;background:var(--wc-primary-chip,#e8f3ff)}
.cc-service-title{font-size:12px;color:#2b3745}
.cc-cat-chips{display:flex;gap:6px;overflow:hidden;padding:0 0 10px}
.cc-cat-chip{flex:none;padding:5px 10px;border-radius:999px;background:#f5f7fa;color:#5c6b7a;font-size:11px;border:1px solid #e8edf3}
.cc-cat-chip.on{background:var(--wc-primary-chip,#e8f3ff);color:var(--wc-primary-deep,#1b66df);border-color:var(--wc-primary-border,#b3d9ff);font-weight:600}
.cc-categories{margin-top:20px}
.cc-cat-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.cc-cat-item{display:flex;align-items:center;gap:8px;background:#fafbfc;border-radius:8px;padding:11px 10px}
.cc-cat-dot{width:18px;height:18px;border-radius:50%;flex:none;background:var(--wc-primary-chip,#e8f3ff);border:2px solid var(--wc-primary)}
.cc-cat-name{flex:1;font-size:12px;color:#2b3745;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.cc-cat-arrow{width:7px;height:7px;border-top:2px solid #c5ced8;border-right:2px solid #c5ced8;transform:rotate(45deg);flex:none}
.cc-staff{margin-top:20px;padding:0 10px}
.cc-staff-head{display:flex;align-items:baseline;justify-content:space-between;padding:0 2px 10px}
.cc-staff-title{font-size:16px;font-weight:700;color:#1b2a3a;padding-left:8px;border-left:3px solid var(--wc-primary)}
.cc-staff-sub{font-size:11px;color:#9aa7b4}
.cc-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.cc-cell{background:#fff;border-radius:var(--wc-r-card,10px);box-shadow:var(--wc-card-shadow);padding:12px 6px;text-align:center}
.cc-avatar{width:40px;height:40px;border-radius:50%;margin:0 auto 6px;background:var(--wc-primary-chip,#e8f3ff);display:flex;align-items:center;justify-content:center;font-size:11px;color:var(--wc-primary-deep,#1b66df)}
.cc-cell-name{font-size:11px;color:#2b3745;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.cc-lead-entry{margin:20px 10px 0;padding:14px 12px;background:#fff;border-radius:var(--wc-r-card,10px);box-shadow:var(--wc-card-shadow);display:flex;align-items:center;justify-content:space-between;gap:10px}
.cc-lead-entry-title{font-size:14px;font-weight:700;color:#1b2a3a}
.cc-lead-entry-sub{margin-top:3px;font-size:11px;color:#8b98a6}
.cc-lead-entry-chip{padding:7px 14px;border-radius:999px;background:var(--wc-primary);color:#fff;font-size:12px;font-weight:600;flex:none}`
}

/**
 * 拼出可塞进 iframe srcdoc 的完整 HTML。顺序、显隐、标题全部由 face 数据驱动，
 * 与真机 pages/company-card 保持同一套判定，避免「预览一套、真机另一套」。
 */
export function buildPortalPreviewHtml(input: PortalPreviewInput): string {
  const { face, company } = input
  const showTel = face.showTel ?? (face.showContact !== false)
  const showAddress = face.showAddress ?? (face.showContact !== false)
  const fullName = String(company.fullName || company.shortName || '企业名称')
  const heroUrl = safeUrl(face.hero)
  const logoUrl = safeUrl(company.logo)
  const blocks = normalizePortalOrder(face.blocks)

  const heroBanner = heroUrl
    ? `<div class="cc-face-banner"><img src="${heroUrl}" alt="" /><div class="cc-face-banner-mask"></div></div>`
    : ''
  const contactRows = [
    showTel && String(company.tel || '').trim()
      ? `<div class="cc-contact-row"><div class="cc-contact-icon"></div><div class="cc-contact-body"><div class="cc-contact-label">联系电话</div><div class="cc-contact-value">${escapeHtml(company.tel)}</div></div><div class="cc-contact-act"></div></div>`
      : '',
    showAddress && String(company.address || '').trim()
      ? `<div class="cc-contact-row"><div class="cc-contact-icon"></div><div class="cc-contact-body"><div class="cc-contact-label">企业地址</div><div class="cc-contact-value">${escapeHtml(company.address)}</div></div><div class="cc-contact-act"></div></div>`
      : '',
  ].filter(Boolean)
  const contactHtml = contactRows.length
    ? `<div class="cc-contact">${contactRows.join('')}</div>`
    : ''

  const blockList = blocks.map((k) => blockHtml(k, input)).filter(Boolean).join('\n')

  const leadSub = Number(input.leadPromiseDays) > 0
    ? `想进一步了解？留个电话，我会在 ${Number(input.leadPromiseDays)} 天内联系您`
    : '想进一步了解？留个电话，我会尽快联系您'
  const leadHtml = input.leadEntryVisible === false
    ? ''
    : `<div class="cc-lead-entry"><div><div class="cc-lead-entry-title">${escapeHtml(input.leadEntryTitle || '留下联系方式')}</div><div class="cc-lead-entry-sub">${leadSub}</div></div><div class="cc-lead-entry-chip">去填写</div></div>`

  return `<!doctype html><html><head><meta charset="utf-8"><style>${css(input)}</style></head><body>
<div class="cc-shell">
  <div class="cc-nav"><div class="cc-nav-me"><i></i>我的</div></div>
  <div class="cc-page">
    ${heroBanner}
    <div class="cc-hero">
      <div class="cc-logo-wrap">${logoUrl ? `<img class="cc-logo" src="${logoUrl}" alt="" />` : `<div class="cc-logo-fallback">${escapeHtml(fullName.slice(0, 2))}</div>`}</div>
      <div class="cc-fullname">${escapeHtml(fullName)}</div>
      ${String(face.headline || '').trim() ? `<div class="cc-headline">${escapeHtml(face.headline.trim())}</div>` : ''}
      ${contactHtml}
    </div>
    ${blockList}
    ${leadHtml}
  </div>
</div></body></html>`
}
