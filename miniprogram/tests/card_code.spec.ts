// 守门：企业码 / 员工名片码的入口收敛到「点员工头像弹员工码、点企业 Logo 弹企业码」，
// 无 Logo（或 LOGO 加载失败）时用企业简称兜底。
//
// 这条契约钉死三件事：
//  1. 入口不往首页内容流插卡（线下出示要一次点击到位，且不能破坏四套风格版式）；
//  2. 头像 / LOGO / 简称兜底三个可点区域都走同一套 triggerEvent('showcode')；
//  3. 码图遵守 <image> binderror 纪律，样式主题 token 化。
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const miniRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p: string) => readFileSync(resolve(miniRoot, p), 'utf8')

let captured: any = null
vi.stubGlobal('Component', (opts: any) => { captured = opts })
vi.stubGlobal('wx', {})

async function loadCard() {
  vi.resetModules()
  await import('../components/employee-card/index')
  if (!captured) throw new Error('组件未注册')
  return captured
}

function instance(opts: any, showCardCodeEntry = true) {
  const fired: any[] = []
  const inst: any = {
    data: JSON.parse(JSON.stringify(opts.data || {})),
    properties: { showCardCodeEntry },
    setData(patch: any) { Object.assign(this.data, patch) },
    triggerEvent(name: string, detail: any) { fired.push({ name, detail }) },
  }
  for (const k of Object.keys(opts.methods || {})) inst[k] = opts.methods[k].bind(inst)
  return { inst, fired }
}

describe('员工头像 / 企业 Logo 弹码契约', () => {
  it('组件 WXML：头像与 LOGO 都可点，且无 LOGO 时由企业简称兜底', () => {
    const wxml = read('components/employee-card/index.wxml')
    expect(wxml).toMatch(/class="ec-avatar-slot"[^>]*bindtap="onShowCode"[^>]*data-kind="staff"/)
    expect(wxml).toMatch(/class="ec-logo-slot[^"]*"[^>]*bindtap="onShowCode"[^>]*data-kind="company"/)
    // wx:elif 同时兜住「没配 LOGO」与「LOGO 加载失败」两种场景
    expect(wxml).toMatch(/wx:elif="[^"]*"[\s\S]*?class="ec-logo-fallback[^"]*"[^>]*bindtap="onShowCode"[^>]*data-kind="company"/)
    expect(wxml).toContain('{{company.shortName}}')
    expect(wxml).toContain('ec-code-badge')
  })

  it('onShowCode 按 data-kind 上报事件，开关关闭时不触发', async () => {
    const opts = await loadCard()
    const on = instance(opts, true)
    on.inst.onShowCode({ currentTarget: { dataset: { kind: 'staff' } } })
    on.inst.onShowCode({ currentTarget: { dataset: { kind: 'company' } } })
    expect(on.fired).toEqual([
      { name: 'showcode', detail: { kind: 'staff' } },
      { name: 'showcode', detail: { kind: 'company' } },
    ])
    const off = instance(opts, false)
    off.inst.onShowCode({ currentTarget: { dataset: { kind: 'staff' } } })
    expect(off.fired).toEqual([])
  })

  it('首页不插内容流卡片，只挂一套弹层承接两种码', () => {
    const wxml = read('pages/index/index.wxml')
    expect(wxml).toMatch(/<employee-card[^>]*bind:showcode="onShowCode"/)
    expect(wxml).toContain('class="code-modal')
    expect(wxml).not.toContain('mp-card-code')
    const img = wxml.match(/<image\b[^>]*class="code-modal-img"[^>]*\/?>/)
    expect(img, '弹层码图必须存在').toBeTruthy()
    expect(img![0]).toMatch(/\bbinderror=/)
  })

  it('首页逻辑区分员工码 / 企业码请求，保存走隐私授权链路', () => {
    const ts = read('pages/index/index.ts')
    expect(ts).toContain('/api/wechat/wxacode?staffId=')
    expect(ts).toContain('/api/wechat/wxacode?companyId=')
    expect(ts).toContain('ensurePrivacy')
    expect(ts).toContain('saveImageToAlbum(')
    expect(read('utils/albumSave.ts')).toContain('wx.saveImageToPhotosAlbum')
  })

  it('0092：弹窗文案简化为「名片码」，企业简称可点进企业门户页', () => {
    const wxml = read('pages/index/index.wxml')
    const ts = read('pages/index/index.ts')
    expect(wxml).toContain("{{codeKind === 'company' ? '企业码' : '名片码'}}")
    expect(wxml).not.toContain('员工名片码')
    expect(wxml).toMatch(/class="code-modal-sub code-modal-sub-link"[^>]*bindtap="goCompanyPortal"/)
    expect(wxml).toMatch(/\{\{company\.shortName \|\| company\.fullName \|\| '企业'\}\}/)
    expect(ts).toContain('goCompanyPortal()')
    expect(ts).toContain("'/pages/company-card/company-card?companyId=' + cid")
    expect(ts).toContain('this.closeCode()')
    const adminWxml = read('pages/admin/home/home.wxml')
    const adminTs = read('pages/admin/home/home.ts')
    expect(adminWxml).toContain('bindtap="goCompanyPortal"')
    expect(adminWxml).not.toContain('扫码进入企业名片墙')
    expect(adminTs).toContain('mine.companyShortName')
  })

  it('0092：入口标识四档与弹层背景四档全链路接上，码区恒为纯白安全区', () => {
    const wxml = read('components/employee-card/index.wxml')
    const ts = read('components/employee-card/index.ts')
    const home = read('pages/index/index.wxml')
    const homeTs = read('pages/index/index.ts')
    const app = read('app.wxss')
    const layout = read('utils/types.ts')
    expect(ts).toContain("cardCodeBadgeStyle:")
    expect(ts).toContain("value: 'corner'")
    const badges = wxml.match(/cardCodeBadgeStyle !== 'none'/g) || []
    expect(badges.length, '头像 / LOGO / 简称兜底三处入口都要遵守 none 档').toBe(3)
    expect(wxml).toContain("cardCodeBadgeStyle === 'pill' ? '码' : ''")
    expect(wxml).toContain("ec-code-badge-{{cardCodeBadgeStyle || 'corner'}}")
    expect(home).toContain('card-code-badge-style="{{cardCodeBadgeStyle}}"')
    expect(home).toContain('class="code-modal code-modal-{{codeModalStyle}}"')
    expect(homeTs).toContain("cardCodeBadgeStyle: layout.cardCodeBadgeStyle || 'corner'")
    expect(homeTs).toContain("codeModalStyle: layout.codeModalStyle || 'classic'")
    for (const cls of ['.ec-code-badge-dot', '.ec-code-badge-pill', '.code-modal-brand', '.code-modal-frost', '.code-modal-ink']) {
      expect(app, `缺 ${cls} 样式`).toContain(cls)
    }
    expect(app).toMatch(/\.code-modal-ink \.code-modal-img-wrap\s*\{[^}]*background:\s*#fff/)
    expect(layout).toContain("cardCodeBadgeStyle?: 'corner' | 'dot' | 'pill' | 'none'")
    expect(layout).toContain("codeModalStyle?: 'classic' | 'brand' | 'frost' | 'ink'")
  })

  it('0092：dot / pill 在头像、LOGO 区块、简称兜底三处同尺寸同权重，不被 24rpx 基线反压', () => {
    const app = read('app.wxss')
    const wxml = read('components/employee-card/index.wxml')
    const dot = app.match(/\.emp-card \.ec-code-badge\.ec-code-badge-dot[^{]*\{[^}]*\}/)
    expect(dot, '缺三处同权的 dot 规则').toBeTruthy()
    const dotSel = dot![0].slice(0, dot![0].indexOf('{'))
    for (const host of [
      '.emp-card .ec-code-badge.ec-code-badge-dot',
      '.emp-card .ec-logo-fallback .ec-code-badge.ec-code-badge-dot',
      '.emp-card .ec-logo-slot .ec-code-badge.ec-code-badge-dot',
    ]) {
      expect(dotSel, `${host} 未纳入统一 dot 规则`).toContain(host)
    }
    expect(dot![0]).toMatch(/width:\s*14rpx;\s*height:\s*14rpx/)
    expect(dot![0]).toMatch(/border:\s*2rpx solid #fff/)
    const pill = app.match(/\.emp-card \.ec-code-badge\.ec-code-badge-pill,[^{]*\{[^}]*\}/)
    expect(pill, '缺三处同权的 pill 规则').toBeTruthy()
    expect(pill![0].slice(0, pill![0].indexOf('{'))).toContain('.emp-card .ec-logo-slot .ec-code-badge.ec-code-badge-pill')
    expect(pill![0]).toMatch(/height:\s*28rpx/)
    const hideAfter = app.match(/[^{}]*ec-code-badge-dot::after[^{]*\{[^}]*display:\s*none[^}]*\}/)
    expect(hideAfter, 'LOGO 圆点须隐藏基线白色扫码框').toBeTruthy()
    expect(hideAfter![0].slice(0, hideAfter![0].indexOf('{'))).toContain('.emp-card .ec-logo-slot .ec-code-badge.ec-code-badge-dot::after')
    expect(wxml).toContain("' ec-logo-slot-pill' : ''")
    expect(wxml).toContain("' ec-logo-fallback-pill' : ''")
    const pillOutside = app.match(/\.emp-card \.ec-logo-slot\.ec-logo-slot-pill[^{]*\{[^}]*top:\s*-16rpx[^}]*\}/)
    expect(pillOutside, 'pill 须抬到 LOGO 右上角外侧且不挤动布局').toBeTruthy()
    expect(pillOutside![0]).toContain('.emp-card .ec-logo-fallback.ec-logo-fallback-pill .ec-code-badge.ec-code-badge-pill')
    expect(app, 'pill 档不得给 LOGO 槽位加 margin-right 挤动原位置').not.toMatch(/\.ec-logo-slot\.ec-logo-slot-pill\s*\{[^}]*margin-right/)
    expect(app, 'pill 档不得改简称兜底内边距挤动原位置').not.toMatch(/\.ec-logo-fallback\.ec-logo-fallback-pill\s*\{[^}]*padding-right/)
  })

  it('0092：首屏预热码图与端上缓存链路接上，点击弹层秒开', () => {
    const home = read('pages/index/index.wxml')
    const homeTs = read('pages/index/index.ts')
    const wxss = read('pages/index/index.wxss')
    expect(homeTs).toContain('void this.warmCodes()')
    expect(homeTs).toContain('warmOneCode(')
    expect(homeTs).toContain('codePrefetchStaff')
    expect(homeTs).toContain('codePrefetchCompany')
    expect(homeTs, '只缓存成功 URL，失败仍可重试').toMatch(/if \(!got\) return/)
    expect(home).toContain('class="code-prefetch"')
    expect(home).toContain('src="{{codePrefetchStaff}}"')
    expect(home).toContain('src="{{codePrefetchCompany}}"')
    expect(home).toContain('binderror="onPrefetchFail"')
    expect(homeTs).toContain('onPrefetchFail(')
    expect(wxss).toMatch(/\.code-prefetch\s*\{[^}]*left:\s*-9999rpx/)
  })

  it('角标与简称兜底徽标走主题 token，不写死颜色', () => {
    const wxss = read('app.wxss')
    expect(wxss).toContain('.ec-code-badge')
    expect(wxss).toContain('.ec-logo-fallback')
    const badge = wxss.match(/\.ec-code-badge\s*\{[^}]*\}/)
    expect(badge, '缺 .ec-code-badge 规则').toBeTruthy()
    expect(badge![0]).toMatch(/var\(--wc-/)
  })
})
