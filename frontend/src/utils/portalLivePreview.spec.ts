import { describe, it, expect } from 'vitest'
import { buildPortalPreviewHtml, type PortalPreviewInput } from './portalLivePreview'

function make(
  overrides: Partial<Omit<PortalPreviewInput, 'face' | 'company'>> = {},
  faceOverride: Partial<PortalPreviewInput['face']> = {},
  companyOverride: Partial<PortalPreviewInput['company']> = {},
): PortalPreviewInput {
  return {
    face: {
      hero: '',
      heroMask: 40,
      headline: '',
      showTel: true,
      showAddress: true,
      showIntro: true,
      showHonors: true,
      showProjects: true,
      showServices: true,
      blocks: ['intro', 'honors', 'projects', 'services', 'staff', 'categories'],
      ...faceOverride,
    },
    company: {
      fullName: '廊坊市朗汇机电设备有限公司',
      shortName: '朗汇机电',
      logo: '/uploads/t/101/logo.png',
      tel: '0316-8023950',
      address: '廊坊市广阳区紫金城商住楼',
      ...companyOverride,
    },
    showTeamWall: true,
    styleId: 'default',
    brandColorId: null,
    ...overrides,
  }
}

describe('utils/portalLivePreview', () => {
  it('头图只加不替：有头图仍显示 LOGO、企业全称与一句话介绍，遮罩浓度随配置', () => {
    const html = buildPortalPreviewHtml(make({}, {
      hero: '/uploads/t/101/hero.jpg',
      heroMask: 60,
      headline: '专注电梯服务 20 年',
    }))
    expect(html).toContain('<div class="cc-face-banner">')
    expect(html).toContain('rgba(0,0,0,0.60)')
    expect(html).toContain('<img class="cc-logo" src="/uploads/t/101/logo.png"')
    expect(html).toContain('<div class="cc-fullname">廊坊市朗汇机电设备有限公司</div>')
    expect(html).toContain('<div class="cc-headline">专注电梯服务 20 年</div>')
  })

  it('联系电话与企业地址各自独立；兼容旧 showContact 时两者同步', () => {
    const telOnly = buildPortalPreviewHtml(make({}, { showTel: true, showAddress: false }))
    expect(telOnly).toContain('联系电话')
    expect(telOnly).toContain('0316-8023950')
    expect(telOnly).not.toContain('企业地址')
    expect(telOnly).not.toContain('廊坊市广阳区紫金城商住楼')

    const addrOnly = buildPortalPreviewHtml(make({}, { showTel: false, showAddress: true }))
    expect(addrOnly).toContain('企业地址')
    expect(addrOnly).not.toContain('联系电话')
    expect(addrOnly).not.toContain('0316-8023950')

    const legacy = buildPortalPreviewHtml(make({}, {
      showTel: undefined, showAddress: undefined, showContact: false,
    }))
    expect(legacy).not.toContain('联系电话')
    expect(legacy).not.toContain('企业地址')
  })

  it('五块按 blocks 数据顺序生成 DOM；隐藏块不占位，标题隐藏只收标题、内容照常显示', () => {
    const html = buildPortalPreviewHtml(make({}, {
      blocks: ['services', 'staff', 'projects', 'honors', 'intro'],
      showProjects: false,
      titles: {
        services: { visible: false },
        honors: { text: '企业资质' },
        staff: { visible: true, text: '我们的团队' },
      },
    }))
    const idx = (s: string) => html.indexOf(s)
    expect(idx('class="cc-services"')).toBeLessThan(idx('class="cc-staff"'))
    expect(idx('class="cc-staff"')).toBeLessThan(idx('class="cc-honors"'))
    expect(idx('class="cc-honors"')).toBeLessThan(idx('class="cc-profile"'))
    expect(html).not.toContain('class="cc-projects"')
    // 业务服务标题隐藏，头节点一并收起不占位，但服务白卡内容仍在
    expect(html).not.toContain('<div class="cc-block-title">业务服务</div>')
    expect(html).not.toMatch(/<div class="cc-block-head">\s*<\/div>/)
    expect(html).toContain('class="cc-service-grid"')
    expect(html).toContain('<div class="cc-block-title">企业资质</div>')
    expect(html).toContain('<div class="cc-block-title">我们的团队</div>')
    expect(html).toContain('共 3 位同事')
  })

  it('术语统一为「精选案例」，不出现旧称「精选项目」', () => {
    const html = buildPortalPreviewHtml(make())
    expect(html).toContain('精选案例')
    expect(html).not.toContain('精选项目')
  })

  it('留资卡片与真机逐字同口径，不缩短话术', () => {
    expect(buildPortalPreviewHtml(make())).toContain('想进一步了解？留个电话，我会尽快联系您')
    expect(buildPortalPreviewHtml(make({ leadPromiseDays: 3 })))
      .toContain('想进一步了解？留个电话，我会在 3 天内联系您')
  })

  it('0130：方案 1 精选案例分类胶囊与方案 2 独立业绩分类导航，均默认关闭、可独立开启并改名/隐藏标题', () => {
    const off = buildPortalPreviewHtml(make())
    expect(off).not.toContain('<div class="cc-cat-chips">')
    expect(off).not.toContain('class="cc-categories"')

    const chipsOnly = buildPortalPreviewHtml(make({}, {
      showProjectCategories: true,
    }))
    expect(chipsOnly).toContain('class="cc-cat-chips"')
    expect(chipsOnly).not.toContain('class="cc-categories"')

    const navOnly = buildPortalPreviewHtml(make({}, {
      blocks: ['categories', 'projects', 'intro', 'honors', 'services', 'staff'],
      showCategories: true,
      titles: { categories: { visible: true, text: '按行业找案例' } },
    }))
    expect(navOnly).not.toContain('<div class="cc-cat-chips">')
    expect(navOnly).toContain('class="cc-categories"')
    expect(navOnly).toContain('<div class="cc-block-title">按行业找案例</div>')
    expect(navOnly.indexOf('class="cc-categories"')).toBeLessThan(navOnly.indexOf('class="cc-projects"'))

    const navNoTitle = buildPortalPreviewHtml(make({}, {
      showCategories: true,
      titles: { categories: { visible: false } },
    }))
    expect(navNoTitle).toContain('class="cc-categories"')
    expect(navNoTitle).not.toContain('<div class="cc-block-title">业绩分类</div>')
    expect(navNoTitle).not.toMatch(/<div class="cc-block-head">\s*<\/div>/)
  })

  it('用户文本转义、非法图片地址不进入 srcdoc', () => {
    const html = buildPortalPreviewHtml(
      make({}, { hero: 'javascript:alert(1)', headline: '<script>x</script>' }),
    )
    expect(html).not.toContain('<script>x</script>')
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;')
    expect(html).not.toContain('javascript:alert(1)')
    expect(html).not.toContain('class="cc-face-banner"')
  })
})
