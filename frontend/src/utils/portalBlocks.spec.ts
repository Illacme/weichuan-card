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
  it('默认四键与后端默认顺序逐项一致', () => {
    expect(DEFAULT_PORTAL_ORDER).toEqual(['intro', 'honors', 'showcase', 'staff'])
    expect(Object.keys(PORTAL_BLOCK_LABELS)).toEqual(DEFAULT_PORTAL_ORDER)
    const go = readFileSync(resolve(repoRoot, 'backend/internal/model/portal_order.go'), 'utf8')
    for (const k of DEFAULT_PORTAL_ORDER) {
      expect(go).toContain(`PortalBlock${k[0].toUpperCase()}${k.slice(1)}`)
    }
  })

  it('脏顺序回落默认四键，合法全排列原样返回', () => {
    expect(normalizePortalOrder(undefined)).toEqual(DEFAULT_PORTAL_ORDER)
    expect(normalizePortalOrder(null)).toEqual(DEFAULT_PORTAL_ORDER)
    expect(normalizePortalOrder(['intro', 'intro'])).toEqual(DEFAULT_PORTAL_ORDER)
    expect(normalizePortalOrder(['intro', 'honors', 'showcase', 'bad'])).toEqual(DEFAULT_PORTAL_ORDER)
    expect(normalizePortalOrder(['staff', 'showcase', 'honors', 'intro']))
      .toEqual(['staff', 'showcase', 'honors', 'intro'])
    expect(samePortalOrder(DEFAULT_PORTAL_ORDER, [...DEFAULT_PORTAL_ORDER])).toBe(true)
    expect(samePortalOrder(DEFAULT_PORTAL_ORDER, ['staff', 'showcase', 'honors', 'intro'])).toBe(false)
  })
})
