// 0126：企业门户页中间四块的固定 key、默认顺序与中文名。
// 与后端 backend/internal/model/portal_order.go 逐项对账。
// 身份卡 / 头图固定在首屏、底部留资卡片固定在页尾，均不参与排序。
export type PortalBlockKey = 'intro' | 'honors' | 'showcase' | 'staff'

export const DEFAULT_PORTAL_ORDER: PortalBlockKey[] = ['intro', 'honors', 'showcase', 'staff']

export const PORTAL_BLOCK_LABELS: Record<PortalBlockKey, string> = {
  intro: '企业视频与简介',
  honors: '资质荣誉',
  showcase: '精选案例与服务',
  staff: '员工名片墙',
}

/** 读侧归一：脏顺序一律回落默认四键，保证预览与提交永不带非法值 */
export function normalizePortalOrder(raw: unknown): PortalBlockKey[] {
  if (!Array.isArray(raw)) return [...DEFAULT_PORTAL_ORDER]
  const valid = new Set<string>(DEFAULT_PORTAL_ORDER)
  const seen = new Set<string>()
  const out: PortalBlockKey[] = []
  for (const x of raw) {
    if (typeof x === 'string' && valid.has(x) && !seen.has(x)) {
      seen.add(x)
      out.push(x as PortalBlockKey)
    }
  }
  if (out.length !== DEFAULT_PORTAL_ORDER.length) return [...DEFAULT_PORTAL_ORDER]
  return out
}

export function samePortalOrder(a: PortalBlockKey[], b: PortalBlockKey[]): boolean {
  return a.length === b.length && a.every((k, i) => k === b[i])
}
