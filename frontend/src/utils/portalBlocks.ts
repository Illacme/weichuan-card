// 0126 / 0127：企业门户页中间五块的固定 key、默认顺序与中文名。
// 与后端 backend/internal/model/portal_order.go 逐项对账。
// 身份卡 / 头图固定在首屏、底部留资卡片固定在页尾，均不参与排序。
export type PortalBlockKey = 'intro' | 'honors' | 'projects' | 'services' | 'staff'

export const DEFAULT_PORTAL_ORDER: PortalBlockKey[] = [
  'intro', 'honors', 'projects', 'services', 'staff',
]

export const PORTAL_BLOCK_LABELS: Record<PortalBlockKey, string> = {
  intro: '企业视频与简介',
  honors: '资质荣誉',
  projects: '精选案例',
  services: '业务服务',
  staff: '员工名片墙',
}

const VALID = new Set<string>(DEFAULT_PORTAL_ORDER)

function isPermutation(arr: string[]): arr is PortalBlockKey[] {
  if (arr.length !== DEFAULT_PORTAL_ORDER.length) return false
  const seen = new Set<string>()
  for (const k of arr) {
    if (!VALID.has(k) || seen.has(k)) return false
    seen.add(k)
  }
  return true
}

/** 读侧归一：兼容 0126 四键旧值（showcase 原位展开为 projects, services），其余脏值回落默认 */
export function normalizePortalOrder(raw: unknown): PortalBlockKey[] {
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string')) {
    return [...DEFAULT_PORTAL_ORDER]
  }
  const arr = raw as string[]
  if (isPermutation(arr)) return [...arr]
  if (arr.length === 4 && arr.filter((k) => k === 'showcase').length === 1) {
    const at = arr.indexOf('showcase')
    const rest = arr.filter((_, i) => i !== at)
    if (rest.every((k) => VALID.has(k) && k !== 'projects' && k !== 'services') &&
        new Set(rest).size === 3) {
      const out: PortalBlockKey[] = []
      arr.forEach((k, i) => {
        if (i === at) out.push('projects', 'services')
        else out.push(k as PortalBlockKey)
      })
      return out
    }
  }
  return [...DEFAULT_PORTAL_ORDER]
}

export function samePortalOrder(a: PortalBlockKey[], b: PortalBlockKey[]): boolean {
  return a.length === b.length && a.every((k, i) => k === b[i])
}
