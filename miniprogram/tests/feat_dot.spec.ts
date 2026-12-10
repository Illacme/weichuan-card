// 精选案例分页指示条四档（0075）跨端守门。
//
// WXML / WXSS 不进 TS 编译链，只能读源码断言；漏一层的表现全是静默的：
//   后台保存成功 → 接口下发 → 首页归一 setData → 组件属性 → WXML class → WXSS 规则
// 任一环断开，客户看到的是「我改了但没反应」，而没有任何报错。
//
// 最坏的三类错法，下面逐个钉：
//   1) 缺省不是改造前观感 —— 存量租户升级当天集体变版式；
//   2) wx:if 与 wx:for 写在同一个标签 —— 真机上条件恒假、整块指示条消失（曾真实发生）；
//   3) 四档只接了 class 没接规则 —— 档位看起来「都选了都一样」。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
const read = (p: string) => readFileSync(resolve(REPO, p), 'utf-8')

const INDEX_WXML = read('miniprogram/pages/index/index.wxml')
const INDEX_TS = read('miniprogram/pages/index/index.ts')
const COMP_WXML = read('miniprogram/components/featured-projects/index.wxml')
const COMP_WXSS = read('miniprogram/components/featured-projects/index.wxss')
const COMP_TS = read('miniprogram/components/featured-projects/index.ts')
const MODEL = read('backend/internal/model/models.go')
const MIGRATION = read('backend/migrations/history/0075_feat_dot_style.sql')

describe('分页指示条四档：端到端接线', () => {
  it('首页把四档透传给精选案例组件（漏传一层就永远停在缺省）', () => {
    const tag = INDEX_WXML.match(/<featured-projects\b[^>]*>/)?.[0]
    expect(tag, '量尺自检：必须找到 featured-projects 节点').toBeTruthy()
    for (const f of ['featDotStyle', 'featDotColor', 'featDotSize', 'featDotAlign']) {
      expect(tag).toContain(`${f}="{{${f}}}"`)
    }
  })

  it('端上四档白名单归一，未知值回改造前观感而不是落空', () => {
    for (const [list, values] of [
      ['FEAT_DOT_STYLES', "'bar', 'dot', 'number'"],
      ['FEAT_DOT_COLORS', "'theme', 'amber', 'darkGray', 'lightGray', 'capsule'"],
      ['FEAT_DOT_SIZES', "'small', 'medium', 'large'"],
      ['FEAT_DOT_ALIGNS', "'left', 'center', 'right'"],
    ]) {
      expect(INDEX_TS).toContain(`const ${list} = [${values}]`)
    }
    for (const [field, list, fallback] of [
      ['featDotStyle', 'FEAT_DOT_STYLES', 'bar'],
      ['featDotColor', 'FEAT_DOT_COLORS', 'theme'],
      ['featDotSize', 'FEAT_DOT_SIZES', 'medium'],
      ['featDotAlign', 'FEAT_DOT_ALIGNS', 'center'],
    ]) {
      expect(INDEX_TS).toContain(`normalizeLogo(layout.${field}, ${list}, '${fallback}')`)
      // setData 里必须真的带上这一项：只算局部变量不写回，组件永远读缺省
      expect(INDEX_TS).toContain(`        ${field},\n`)
    }
  })

  it('组件四属性缺省逐字等于改造前：bar / theme / medium / center', () => {
    for (const [field, value] of [
      ['featDotStyle', 'bar'], ['featDotColor', 'theme'],
      ['featDotSize', 'medium'], ['featDotAlign', 'center'],
    ]) {
      expect(COMP_TS).toContain(`${field}: { type: String, value: '${value}' }`)
      expect(MODEL).toContain(`json:"${field}"`)
      expect(MIGRATION).toContain(field.replace(/([A-Z])/g, '_$1').toLowerCase())
    }
  })
})

describe('分页指示条四档：渲染规则', () => {
  it('缺省观感逐字等于改造前（12/28rpx + 灰点 + 主题色高亮 + 居中）', () => {
    expect(COMP_WXSS).toMatch(/\.feat-dots\s*\{[^}]*--dot-base:\s*12rpx[^}]*--dot-active:\s*28rpx[^}]*--dot-gap:\s*8rpx/)
    expect(COMP_WXSS).toMatch(/\.feat-dot\s*\{[^}]*width:\s*var\(--dot-base\)[^}]*background:\s*rgba\(0,\s*0,\s*0,\s*\.18\)/)
    expect(COMP_WXSS).toMatch(/\.feat-dot\.on\s*\{[^}]*width:\s*var\(--dot-active\)/)
    expect(COMP_WXSS).toMatch(/\.feat-dot\.dot-color-theme\.on\s*\{[^}]*background:\s*var\(--wc-primary\)/)
    expect(COMP_WXSS).toMatch(/\.feat-dots\s*\{[^}]*justify-content:\s*center/)
  })

  it('四档 class 全部接上规则：形态 / 配色 / 尺寸 / 位置', () => {
    for (const tag of ['dot-align-{{featDotAlign}}', 'dot-size-{{featDotSize}}',
      'dot-shape-{{featDotStyle}}', 'dot-color-{{featDotColor}}']) {
      expect(COMP_WXML).toContain(tag)
    }
    for (const rule of [
      '.feat-dots.dot-align-left', '.feat-dots.dot-align-right',
      '.feat-dots.dot-size-small', '.feat-dots.dot-size-large',
      '.feat-dot.dot-shape-dot.on',
      '.feat-dot.dot-color-amber.on', '.feat-dot.dot-color-capsule.on',
      '.feat-dot.dot-color-darkGray.on', '.feat-dot.dot-color-lightGray.on',
      '.feat-dot-num.dot-color-theme.on', '.feat-dot-num.dot-color-capsule.on',
      '.feat-dot-num.dot-color-amber.on', '.feat-dot-num.dot-color-darkGray.on',
      '.feat-dot-num.dot-color-lightGray.on',
    ]) {
      expect(COMP_WXSS, rule).toContain(rule)
    }
  })

  it('数字档是独立互斥分支，且 wx:for 挂在 block 上不与 wx:if 同标签', () => {
    expect(COMP_WXML).toContain("featDotStyle === 'number'")
    expect(COMP_WXML).toContain('{{item.k + 1}}')
    expect(COMP_WXML).toContain('<block wx:for="{{visiblePages}}"')
    expect(COMP_WXML).toContain('wx:else')
    // 真机事故守门：同一标签上的 wx:if + wx:for 在 wx:if 阶段取不到 wx:for-index，
    // 条件恒假导致整块被跳过，只剩一个空容器。
    const both = (COMP_WXML.match(/<[^>]+>/g) || []).filter(
      (tag) => /wx:for=/.test(tag) && /wx:if=/.test(tag)
    )
    expect(both).toEqual([])
  })

  // 真机反馈：旧「白色描边」档在浅色背景上几乎看不见，加了底衬后又变成
  // 横贯卡片的灰色粗带（底衬加在 stretch 铺满的 grid 容器上）。
  // 修法：改成微信 banner / iOS 图集式的紧凑深色胶囊——容器必须
  // justify-self:center + width:fit-content 收缩到只包住几个点，
  // 当前页白色实心高亮、其余半透明白。这条守门钉住「不铺满」这个根因，
  // 防止以后有人再把底衬挂回铺满容器、或把白色高亮改没。
  it('深色胶囊档：紧凑不铺满 + 当前页白色高亮，深浅封面都清晰', () => {
    expect(COMP_WXSS).toMatch(/\.feat-dots\.dot-color-capsule\s*\{[^}]*justify-self:\s*center[^}]*width:\s*fit-content/)
    expect(COMP_WXSS).toMatch(/\.feat-dots\.dot-color-capsule\s*\{[^}]*background:\s*rgba\(0,\s*0,\s*0,\s*\.58\)/)
    // 当前页白色实心（不是透明描边），落在深色胶囊上对比清晰
    expect(COMP_WXSS).toMatch(/\.feat-dot\.dot-color-capsule\.on\s*\{[^}]*background:\s*#fff/)
    expect(COMP_WXSS).toMatch(/\.feat-dot\.dot-color-capsule\s*\{[^}]*background:\s*rgba\(255,\s*255,\s*255,\s*\.45\)/)
    // 数字档与圆点档共用同一紧凑胶囊底衬，容器 class 必须带 dot-color 变量
    const dotsTag = COMP_WXML.match(/<view class="feat-dots[^>]*>/)?.[0]
    expect(dotsTag).toBeTruthy()
    expect(dotsTag).toContain('dot-color-{{featDotColor}}')
  })

  // 琥珀金替换原先与深灰「肉眼分不出」的中性灰，必须是独立可见的色值。
  it('琥珀金档：圆点与数字两形态都用 #b8860b，与深灰明确区分', () => {
    expect(COMP_WXSS).toMatch(/\.feat-dot\.dot-color-amber\.on\s*\{[^}]*background:\s*#b8860b/)
    expect(COMP_WXSS).toMatch(/\.feat-dot-num\.dot-color-amber\.on\s*\{[^}]*background:\s*#b8860b/)
    expect(COMP_WXSS).not.toContain('dot-color-neutral')
    expect(COMP_WXSS).not.toContain('dot-color-outline')
  })

  it('三档位置与三档尺寸都有独立规则，不靠同一个默认值假装可配', () => {
    expect(COMP_WXSS).toMatch(/\.feat-dots\.dot-align-left\s*\{[^}]*justify-content:\s*flex-start/)
    expect(COMP_WXSS).toMatch(/\.feat-dots\.dot-align-right\s*\{[^}]*justify-content:\s*flex-end/)
    expect(COMP_WXSS).toMatch(/\.feat-dots\.dot-size-small\s*\{[^}]*--dot-active:\s*20rpx/)
    expect(COMP_WXSS).toMatch(/\.feat-dots\.dot-size-large\s*\{[^}]*--dot-active:\s*36rpx/)
  })
})
