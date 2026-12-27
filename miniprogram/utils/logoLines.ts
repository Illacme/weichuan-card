// 无 LOGO 企业简称占位的统一分行规则（门户 / 企业名片页 / 企业切换列表共用）。
//
// 各占位盒的字号与宽度不同，一行能放下的字数也不同，所以把「每行最多几字」
// 作为参数，而切分规则全平台只此一份：
//   ≤C 字：一行；
//   >C 字：两行尽量均分、每行 ≤C（C=3 时 4→2+2、5→3+2、6→3+3）；
//   >2C 字：首行 C 字 + 次行 C-1 字加省略号（盒内最多两行，不静默溢出）。
// 用一条公式显式分行，不让浏览器按字宽自动折行产生 3+1 这类不齐与机型差异。
export function logoPlaceholderLines(name: string, maxPerLine = 3): string[] {
  const chars = Array.from((name || '').trim())
  const c = Math.max(1, Math.floor(maxPerLine))
  const n = chars.length
  if (n <= c) return n ? [chars.join('')] : []
  const first = Math.min(c, Math.ceil(n / 2))
  const head = chars.slice(0, first).join('')
  const rest = chars.slice(first)
  if (rest.length <= c) return [head, rest.join('')]
  return [head, rest.slice(0, c - 1).join('') + '…']
}
