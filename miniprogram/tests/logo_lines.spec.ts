// 无 LOGO 企业简称占位的统一分行规则（门户 / 企业名片页 / 企业切换列表）。
// 同一公式按每行字数上限 C 参数化：门户与企业名片 88/112rpx 用 C=3，
// 企业切换列表 68rpx 用 C=2；三处都逐行居中，不靠浏览器按字宽自动折行。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { logoPlaceholderLines } from '../utils/logoLines'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../..')
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8')

describe('无 LOGO 简称占位：统一分行公式', () => {
  it('C=3（门户 88rpx / 企业名片 112rpx，26rpx 字号）', () => {
    expect(logoPlaceholderLines('')).toEqual([])
    expect(logoPlaceholderLines('朗')).toEqual(['朗'])
    expect(logoPlaceholderLines('朗汇')).toEqual(['朗汇'])
    expect(logoPlaceholderLines('朗汇机')).toEqual(['朗汇机'])
    expect(logoPlaceholderLines('锦耀科技')).toEqual(['锦耀', '科技'])
    expect(logoPlaceholderLines('朗汇机电')).toEqual(['朗汇', '机电'])
    expect(logoPlaceholderLines('锦耀科技园')).toEqual(['锦耀科', '技园'])
    expect(logoPlaceholderLines('锦耀科技集团')).toEqual(['锦耀科', '技集团'])
    expect(logoPlaceholderLines('锦耀科技有限公司')).toEqual(['锦耀科', '技有…'])
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 12]) {
      const lines = logoPlaceholderLines('甲乙丙丁戊己庚辛壬癸子丑'.slice(0, n), 3)
      expect(lines.length, `${n} 字行数`).toBeLessThanOrEqual(2)
      for (const line of lines) expect(Array.from(line).length, `${n} 字单行长度`).toBeLessThanOrEqual(3)
    }
  })

  it('C=2（企业切换 68rpx，28rpx 字号）', () => {
    expect(logoPlaceholderLines('朗', 2)).toEqual(['朗'])
    expect(logoPlaceholderLines('朗汇', 2)).toEqual(['朗汇'])
    expect(logoPlaceholderLines('朗汇机', 2)).toEqual(['朗汇', '机'])
    expect(logoPlaceholderLines('锦耀科技', 2)).toEqual(['锦耀', '科技'])
    expect(logoPlaceholderLines('锦耀科技园', 2)).toEqual(['锦耀', '科…'])
    for (const n of [1, 2, 3, 4, 5, 6, 10]) {
      const lines = logoPlaceholderLines('甲乙丙丁戊己庚辛壬癸'.slice(0, n), 2)
      expect(lines.length, `${n} 字行数`).toBeLessThanOrEqual(2)
      for (const line of lines) expect(Array.from(line).length, `${n} 字单行长度`).toBeLessThanOrEqual(2)
    }
  })

  it('企业名片页无 LOGO 占位逐行居中且接线统一公式', () => {
    const wxml = read('miniprogram/pages/company-card/company-card.wxml')
    const wxss = read('miniprogram/pages/company-card/company-card.wxss')
    const ts = read('miniprogram/pages/company-card/company-card.ts')
    expect(ts).toContain("logoPlaceholderLines(comp.shortName || '企业', 3)")
    expect(wxml).toContain('class="cc-logo-fallback" wx:else>')
    expect(wxml).toContain('wx:for="{{company.logoLines}}"')
    const block = wxss.match(/\.cc-logo-fallback\s*\{([^}]*)\}/)
    expect(block, '.cc-logo-fallback 样式块应存在').not.toBeNull()
    for (const prop of [
      'flex-direction: column',
      'align-items: center',
      'justify-content: center',
      'text-align: center',
      'word-break: break-all',
    ]) {
      expect(block![1], `企业名片占位块缺少 ${prop}`).toContain(prop)
    }
    expect(wxss).toMatch(/\.cc-logo-line\s*\{[^}]*white-space:\s*nowrap/)
    expect(block![1]).not.toMatch(/padding\s*:/)
  })

  it('企业切换列表无 LOGO 占位显示简称、逐行居中且接线统一公式', () => {
    const wxml = read('miniprogram/components/company-switch/index.wxml')
    const wxss = read('miniprogram/components/company-switch/index.wxss')
    const ts = read('miniprogram/components/company-switch/index.ts')
    expect(ts).toContain("logoPlaceholderLines(c.shortName || c.name || '企', 2)")
    expect(wxml).toContain('class="cs-item-logo cs-item-logo-ph" wx:else>')
    expect(wxml).toContain('wx:for="{{item.logoLines}}"')
    const block = wxss.match(/\.cs-item-logo-ph\s*\{([^}]*)\}/)
    expect(block, '.cs-item-logo-ph 样式块应存在').not.toBeNull()
    for (const prop of [
      'flex-direction: column',
      'align-items: center',
      'justify-content: center',
      'text-align: center',
      'line-height: 1.1',
      'word-break: break-all',
    ]) {
      expect(block![1], `企业切换占位块缺少 ${prop}`).toContain(prop)
    }
    expect(wxss).toMatch(/\.cs-logo-line\s*\{[^}]*white-space:\s*nowrap/)
  })
})
