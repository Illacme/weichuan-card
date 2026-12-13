// 名片卡空联系方式的显隐（2026-11-30 用户反馈）：
//   员工没填座机/邮箱时，首页名片卡原先照样画「座机 + 空白」「邮箱 + 空白」两行，
//   而海报 8 套模板早已按「开关开 且 值非空」才绘制——两条链路口径不一致。
//   本次让名片卡也按空值整行隐藏，与海报对齐。
//
// 约束：只隐藏空行，不隐藏整列。app.wxss 明文钉死 .ec-contact 只改栏数、
// 不能删某一列；default/teal 两列时右列整体留白是可接受的，左列手机号永远在。
//
// WXML 在 Vitest 里无法真实条件渲染，所以这一层用静态守门钉住 wx:if 的存在与
// 条件表达式，并做量尺自检 + 诱饵样本，避免「正则没抓到 → 断言恒绿」。
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
const WXML_RAW = readFileSync(
  resolve(REPO, 'miniprogram/components/employee-card/index.wxml'),
  'utf-8'
)
const WXSS_RAW = readFileSync(resolve(REPO, 'miniprogram/app.wxss'), 'utf-8')

/** 剥注释：wxml 的尖括号注释与 wxss 的块注释，否则注释里的说明会污染静态扫描 */
function stripComments(src: string): string {
  return src.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
}
const WXML = stripComments(WXML_RAW)
const WXSS = stripComments(WXSS_RAW)

/**
 * 按 data-type 锚点回退到所在 <view class="ec-line..."> 的开标签。
 * 不锚 data-type 的话「座机 / 邮箱」这类中文在注释和文案里到处都是，会抓错样本。
 */
function lineOpenTag(marker: string, dom: string): string {
  const at = dom.indexOf(marker)
  if (at < 0) return ''
  const head = dom.lastIndexOf('<view class="ec-line', at)
  if (head < 0) return ''
  const end = dom.indexOf('>', head)
  return end < 0 ? '' : dom.slice(head, end + 1)
}

const PHONE = 'data-type="手机号"'
const PHONE2 = 'data-type="副手机号"'
const LANDLINE = 'data-type="座机号"'
const EMAIL = 'data-type="邮箱"'

describe('量尺自检：先证明尺子能量到东西，不能拿空串当结论', () => {
  it('四个锚点各定位到一个不同的 ec-line 开标签', () => {
    const tags = [PHONE, PHONE2, LANDLINE, EMAIL].map((m) => lineOpenTag(m, WXML))
    tags.forEach((tag, i) => {
      expect(tag, `锚点 ${i} 定位不到 <view class="ec-line..."> 开标签`).toMatch(
        /^<view class="ec-line[^>]*>$/
      )
    })
    expect(new Set(tags).size, '多个锚点抓到同一行，量尺失效').toBe(4)
  })

  it('诱饵：缺 wx:if 的坏样本判红、带 wx:if 的好样本判绿', () => {
    const bad = '<view class="ec-line"><view data-type="邮箱"></view></view>'
    const good =
      '<view class="ec-line ec-line-email" wx:if="{{employee.email}}"><view data-type="邮箱"></view></view>'
    expect(lineOpenTag(EMAIL, bad)).not.toContain('wx:if=')
    expect(lineOpenTag(EMAIL, good)).toContain('wx:if="{{employee.email}}"')
  })

  it('注释被剥干净：注释里写「绝不 display:none」不算真实 CSS', () => {
    expect(WXSS).not.toMatch(/绝不 display:none|不用 display:none/)
    // 诱饵样本必须能被扫到，证明下面的 display:none 断言不是空转
    expect('.ec-contact { display: none; }').toMatch(/display:\s*none/)
  })
})

describe('空值整行隐藏：四风格共用同一份 DOM，只改 wx:if', () => {
  it('副号：空则整行不渲染（既有行为，不能被这次改动破坏）', () => {
    expect(lineOpenTag(PHONE2, WXML)).toContain('wx:if="{{employee.phone2}}"')
  })

  it('座机：员工座机或公司电话任一非空才渲染，且条件与复制值同表达式', () => {
    const tag = lineOpenTag(LANDLINE, WXML)
    // 0079 之后条件里多了一个开关项，但取值表达式必须仍是 data-copy 那一份：
    // 只认员工座机、复制值却回落公司电话时，公司填了座机的租户会看到
    // 「本该显示却整行消失」，正是这次要消除的口径不一致。
    expect(tag).toMatch(/wx:if="\{\{[^"]*employee\.landline \|\| company\.tel[^"]*\}\}"/)
    expect(WXML).toMatch(
      /data-copy="\{\{employee\.landline \|\| company\.tel\}\}">\{\{employee\.landline \|\| company\.tel\}\}/
    )
  })

  it('座机受 0079 开关门控：关掉后整行消失，不留一个空标签', () => {
    expect(lineOpenTag(LANDLINE, WXML)).toContain('showContactLandline !== false')
  })

  it('邮箱：非空才渲染，且条件与复制值同表达式', () => {
    const tag = lineOpenTag(EMAIL, WXML)
    expect(tag).toMatch(/wx:if="\{\{employee\.email[^"]*\}\}"/)
    expect(tag, '邮箱没被 0079 开关门控').toContain('showContactEmail !== false')
    expect(WXML).toMatch(/data-copy="\{\{employee\.email\}\}">\{\{employee\.email\}\}/)
  })

  it('手机号主行保持常显：左列不能跟着一起消失', () => {
    expect(lineOpenTag(PHONE, WXML)).not.toContain('wx:if=')
  })

  it('手机列整体可关（0079）：门控在 .ec-col 上，副号跟着列走', () => {
    // 关掉手机不能只关主行——那样会剩下一条没有标签的副号
    expect(WXML, '手机列没有被开关门控').toMatch(
      /<view class="ec-col" wx:if="\{\{showContactPhone !== false\}\}"/
    )
    expect(WXML).toContain('wx:if="{{employee.phone2}}"')
  })
})

describe('不隐藏整列：空行靠 DOM 收掉，CSS 只管栏数', () => {
  it('量尺自检：真的能抓到 .ec-contact / .ec-col 的规则块', () => {
    expect(WXSS.match(/\.ec-contact[^{}]*\{[^}]*\}/g)?.length ?? 0).toBeGreaterThan(0)
    expect(WXSS.match(/\.ec-col[^{}]*\{[^}]*\}/g)?.length ?? 0).toBeGreaterThan(0)
  })

  it('联系表相关规则块没有 display:none（不靠 CSS 隐藏某一列）', () => {
    const rules = [
      ...(WXSS.match(/\.ec-contact[^{}]*\{[^}]*\}/g) ?? []),
      ...(WXSS.match(/\.ec-col[^{}]*\{[^}]*\}/g) ?? []),
    ]
    for (const rule of rules) {
      expect(rule, `${rule} 用 display:none 隐藏了整列`).not.toMatch(/display:\s*none/)
    }
  })

  it('栏数基线不变：ink/warm 单列、default/teal 吃两列基线', () => {
    for (const s of ['ink', 'warm']) {
      expect(WXSS, `${s} 的 .ec-contact 单列规则不见了`).toMatch(
        new RegExp(`\\.wc-style-${s} \\.emp-card \\.ec-contact\\s*\\{[^}]*flex-direction:\\s*column`)
      )
    }
    for (const s of ['default', 'teal']) {
      expect(WXSS, `${s} 不该被改成单列`).not.toMatch(
        new RegExp(`\\.wc-style-${s} \\.emp-card \\.ec-contact\\s*\\{[^}]*flex-direction:\\s*column`)
      )
    }
    expect(WXSS, '两列基线被删了').toMatch(
      /\.emp-card \.ec-contact\s*\{[^}]*display:\s*flex[^}]*\}/
    )
  })
})
