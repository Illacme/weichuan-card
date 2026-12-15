// P2 自定义字段在公开名片上的守门。
//
// 失败方式几乎都是静默的：后端下发了 fields，端上没接 → 客户填了内容却永远看不到；
// 或者接了但没兜旧后端 → 老缓存里没有 fields 时整页空白。这里把归一函数和接线
// 分开钉住：函数保证脏数据不撑破版式，接线保证 `index.ts` 真的把它 setData 出去、
// `index.wxml` 真的有渲染块。

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeCardFields } from '../utils/cardFields'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
const read = (p: string) => readFileSync(resolve(REPO, p), 'utf-8')
const INDEX_TS = read('miniprogram/pages/index/index.ts')
const INDEX_WXML = read('miniprogram/pages/index/index.wxml')
const TYPES = read('miniprogram/utils/types.ts')

describe('公开名片自定义字段归一', () => {
  it('旧后端 / 脏信封回空数组，不返回 undefined', () => {
    expect(normalizeCardFields(undefined)).toEqual([])
    expect(normalizeCardFields(null)).toEqual([])
    expect(normalizeCardFields({})).toEqual([])
  })

  it('按类型渲染：多选拼成一行，数字转文本，空值与未知类型不渲染', () => {
    const out = normalizeCardFields([
      { key: 'tags', label: '服务标签', type: 'multi_select', value: ['安装', ' 维保 ', '', 7] },
      { key: 'volume', label: '年销量', type: 'number', value: 120 },
      { key: 'empty', label: '没填的', type: 'text', value: '' },
      { key: 'weird', label: '未知类型', type: 'html', value: '<b>粗体</b>' },
      { key: '', label: '缺 key', type: 'text', value: 'x' },
    ])
    expect(out).toEqual([
      { key: 'tags', label: '服务标签', type: 'multi_select', value: '安装、维保' },
      { key: 'volume', label: '年销量', type: 'number', value: '120' },
      { key: 'weird', label: '未知类型', type: 'text', value: '<b>粗体</b>' },
    ])
  })

  it('超长值与超长名称被截断，条目数量也有上限', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      key: 'f' + i, label: '字段' + i, type: 'text', value: '很长的内容',
    }))
    expect(normalizeCardFields(many)).toHaveLength(10)
    const long = normalizeCardFields([{
      key: 'long', label: '这是一个非常非常非常非常长的字段名称', type: 'text', value: '甲'.repeat(500),
    }])[0]
    expect(Array.from(long.label)).toHaveLength(16)
    expect(Array.from(long.value)).toHaveLength(200)
  })

  it('接线：cardFields.ts 被 index.ts 调用并 setData，wxml 有渲染块', () => {
    expect(INDEX_TS).toContain("from '../../utils/cardFields'")
    expect(INDEX_TS).toContain('normalizeCardFields(cardData.fields)')
    expect(INDEX_WXML).toContain('wx:if="{{fields.length}}"')
    expect(INDEX_WXML).toContain('wx:for="{{fields}}"')
    expect(INDEX_WXML).toContain('{{item.value}}')
    expect(TYPES).toContain('fields?: CardField[]')
  })
})
