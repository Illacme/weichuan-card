// 0126 / 0127：企业门户页中间五块顺序（与后端 model/portal_order.go 逐项对账）。
// 身份卡 / 头图固定在首屏、底部留资卡片固定在页尾，均不参与排序。
export const DEFAULT_PORTAL_BLOCKS = ['intro', 'honors', 'projects', 'services', 'staff']

/** 读侧归一：兼容 0126 四键旧值（showcase 原位展开为 projects, services），其余脏值回落默认 */
export function normalizePortalBlocks(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.some((k) => typeof k !== 'string')) {
    return DEFAULT_PORTAL_BLOCKS.slice()
  }
  const arr = raw as string[]
  const valid = new Set<string>(DEFAULT_PORTAL_BLOCKS)
  if (arr.length === DEFAULT_PORTAL_BLOCKS.length &&
      new Set(arr).size === DEFAULT_PORTAL_BLOCKS.length &&
      arr.every((k) => valid.has(k))) {
    return arr.slice()
  }
  if (arr.length === 4 && arr.filter((k) => k === 'showcase').length === 1) {
    const at = arr.indexOf('showcase')
    const rest = arr.filter((_, i) => i !== at)
    if (rest.every((k) => valid.has(k) && k !== 'projects' && k !== 'services') &&
        new Set(rest).size === 3) {
      const out: string[] = []
      arr.forEach((k, i) => {
        if (i === at) out.push('projects', 'services')
        else out.push(k)
      })
      return out
    }
  }
  return DEFAULT_PORTAL_BLOCKS.slice()
}
