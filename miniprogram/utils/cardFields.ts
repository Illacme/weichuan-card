// P2 自定义字段在公开名片上的端上归一。
//
// 后端已经按类型校验过值，这里**不是再校验一遍**，而是兜住三种「后端没有、端上会散」的情况：
//   1. 旧后端 / 边缘旧缓存没有 fields → 不给 undefined，直接空数组；
//   2. 脏数据下发未知类型 / 超长值 → 归一到纯文本并截断，避免把整张名片撑破；
//   3. 多选值是数组 → 拼成可读的一行，端上不需要知道 JSON 细节。
//
// 值是纯文本，模板用 {{value}} 渲染（微信模板自动转义），不接受 HTML / 富文本。

export interface CardFieldView {
  key: string
  label: string
  type: string
  value: string
}

const FIELD_TYPES = ['text', 'single_select', 'multi_select', 'date', 'number']
const MAX_FIELDS = 10
const MAX_VALUE_CHARS = 200
const MAX_LABEL_CHARS = 16

function clip(s: string, max: number): string {
  const chars = Array.from(s)
  return chars.length > max ? chars.slice(0, max).join('') : s
}

function asText(raw: unknown): string {
  if (Array.isArray(raw)) {
    return raw
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.trim())
      .filter(Boolean)
      .join('、')
  }
  if (typeof raw === 'string' || typeof raw === 'number') return String(raw).trim()
  return ''
}

export function normalizeCardFields(raw: unknown): CardFieldView[] {
  if (!Array.isArray(raw)) return []
  const out: CardFieldView[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const f = item as Record<string, unknown>
    const key = typeof f.key === 'string' ? f.key.trim() : ''
    const label = typeof f.label === 'string' ? f.label.trim() : ''
    const type = FIELD_TYPES.indexOf(String(f.type)) >= 0 ? String(f.type) : 'text'
    const value = clip(asText(f.value), MAX_VALUE_CHARS)
    // 没有 key / 名称 / 值就不渲染：空行会让「补充信息」看起来像坏了。
    if (!key || !label || !value) continue
    out.push({ key, label: clip(label, MAX_LABEL_CHARS), type, value })
    if (out.length >= MAX_FIELDS) break
  }
  return out
}
