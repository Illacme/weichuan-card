// 0126：企业门户页中间四块顺序（与后端 model/portal_order.go 逐项对账）。
// 身份卡 / 头图固定在首屏、底部留资卡片固定在页尾，均不参与排序。
export const DEFAULT_PORTAL_BLOCKS = ['intro', 'honors', 'showcase', 'staff']

/** 读侧归一：脏顺序一律回落默认四键，保证页面永不漏板块或崩在未知模板名上 */
export function normalizePortalBlocks(raw: unknown): string[] {
  if (!Array.isArray(raw)) return DEFAULT_PORTAL_BLOCKS.slice()
  const valid = new Set<string>(DEFAULT_PORTAL_BLOCKS)
  const seen = new Set<string>()
  const out: string[] = []
  for (const k of raw) {
    if (typeof k === 'string' && valid.has(k) && !seen.has(k)) {
      seen.add(k)
      out.push(k)
    }
  }
  if (out.length !== DEFAULT_PORTAL_BLOCKS.length) return DEFAULT_PORTAL_BLOCKS.slice()
  return out
}
