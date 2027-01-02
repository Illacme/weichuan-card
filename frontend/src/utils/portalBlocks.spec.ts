import { describe, it, expect } from 'vitest'
import {
  DEFAULT_PORTAL_ORDER,
  PORTAL_BLOCK_LABELS,
  normalizePortalOrder,
  samePortalOrder,
} from './portalBlocks'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const repoRoot = resolve(__dirname, '../../..')

describe('utils/portalBlocks', () => {
  it('默认六键与后端默认顺序逐项一致', () => {
    expect(DEFAULT_PORTAL_ORDER).toEqual(['intro', 'honors', 'projects', 'services', 'staff', 'categories'])
    expect(Object.keys(PORTAL_BLOCK_LABELS)).toEqual(DEFAULT_PORTAL_ORDER)
    expect(PORTAL_BLOCK_LABELS.projects).toBe('精选案例')
    expect(PORTAL_BLOCK_LABELS.services).toBe('业务服务')
    expect(PORTAL_BLOCK_LABELS.categories).toBe('业绩分类导航')
    const go = readFileSync(resolve(repoRoot, 'backend/internal/model/portal_order.go'), 'utf8')
    for (const k of DEFAULT_PORTAL_ORDER) {
      expect(go).toContain(`PortalBlock${k[0].toUpperCase()}${k.slice(1)}`)
    }
  })

  it('脏顺序回落默认六键，合法六键全排列原样返回', () => {
    expect(normalizePortalOrder(undefined)).toEqual(DEFAULT_PORTAL_ORDER)
    expect(normalizePortalOrder(null)).toEqual(DEFAULT_PORTAL_ORDER)
    expect(normalizePortalOrder(['intro', 'intro'])).toEqual(DEFAULT_PORTAL_ORDER)
    expect(normalizePortalOrder(['intro', 'honors', 'projects', 'bad', 'staff']))
      .toEqual(DEFAULT_PORTAL_ORDER)
    expect(normalizePortalOrder(['staff', 'projects', 'honors', 'intro', 'services']))
      .toEqual(['staff', 'projects', 'honors', 'intro', 'services', 'categories'])
    expect(normalizePortalOrder(['categories', 'staff', 'services', 'projects', 'honors', 'intro']))
      .toEqual(['categories', 'staff', 'services', 'projects', 'honors', 'intro'])
    expect(samePortalOrder(DEFAULT_PORTAL_ORDER, [...DEFAULT_PORTAL_ORDER])).toBe(true)
    expect(samePortalOrder(DEFAULT_PORTAL_ORDER, ['staff', 'projects', 'honors', 'intro', 'services', 'categories']))
      .toBe(false)
  })

  it('0127 / 0130：兼容 0126 四键与 0127 五键旧值，末尾补 categories', () => {
    expect(normalizePortalOrder(['intro', 'honors', 'showcase', 'staff']))
      .toEqual(['intro', 'honors', 'projects', 'services', 'staff', 'categories'])
    expect(normalizePortalOrder(['showcase', 'honors', 'intro', 'staff']))
      .toEqual(['projects', 'services', 'honors', 'intro', 'staff', 'categories'])
    expect(normalizePortalOrder(['staff', 'showcase', 'honors', 'intro']))
      .toEqual(['staff', 'projects', 'services', 'honors', 'intro', 'categories'])
    expect(normalizePortalOrder(['services', 'projects', 'honors', 'intro', 'staff']))
      .toEqual(['services', 'projects', 'honors', 'intro', 'staff', 'categories'])
  })
})
