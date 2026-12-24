// 埋点字典三端对账：后端白名单 ↔ 后台中文名 ↔ 小程序上报类型/来源标签。
//
// 这三处取值分散在三个目录，当前一致，但没有任何自动守门：后端加一个事件而后台
// 没加中文名，明细表就显示裸英文；小程序上报一个后端不认的类型，只会静默丢数据。
// 与其靠人工记得同步，不如读源码做集合比对。
//
// 与 audit.spec.ts 同一条纪律：抓取型守门必须自带「至少抓到 N 个」量尺，
// 否则两边正则一起失配时会 missing=[]、extra=[] 恒绿。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const GO = readFileSync(resolve(root, 'backend/internal/handler/stat.go'), 'utf8')
const TRACK_TS = readFileSync(resolve(root, 'miniprogram/utils/track.ts'), 'utf8')
const STATS_TS = readFileSync(resolve(root, 'frontend/src/api/stats.ts'), 'utf8')
const DETAIL_VUE = readFileSync(resolve(root, 'frontend/src/components/StatDetail.vue'), 'utf8')

function block(src: string, start: RegExp, openChar: string, closeChar: string): string {
  const m = src.match(start)
  if (!m) return ''
  const from = (m.index ?? 0) + m[0].length
  const at = src.indexOf(openChar, from)
  if (at < 0) return ''
  const close = src.indexOf(closeChar, at)
  return close < 0 ? '' : src.slice(at, close + 1)
}

function quotedKeys(src: string): string[] {
  return [...src.matchAll(/['"]([\w]+)['"]/g)].map((m) => m[1])
}

function bareKeys(src: string): string[] {
  return [...src.matchAll(/^\s*([a-zA-Z_]\w*)\s*:/gm)].map((m) => m[1])
}

// Go 函数体：从函数头截到下一行顶格的 `}`（statInsightJSON 内层还有 gin.H，
// 不能复用只取第一个右花括号的 block()）。
function goFunc(src: string, start: RegExp): string {
  const m = src.match(start)
  if (!m) return ''
  const from = (m.index ?? 0) + m[0].length
  const end = src.indexOf('\n}\n', from)
  return end < 0 ? src.slice(from) : src.slice(from, end)
}

const goEvents = quotedKeys(block(GO, /var statEventTypes = map\[string\]bool/, '{', '}'))
const goSources = quotedKeys(block(GO, /var statSourceTypes = map\[string\]bool/, '{', '}'))
const mpEvents = quotedKeys(block(TRACK_TS, /const TRACK_EVENTS[^=]*=/, '[', ']'))
const mpSources = bareKeys(block(TRACK_TS, /export const SOURCE_LABELS[^=]*=/, '{', '}'))
const adminEvents = [...block(DETAIL_VUE, /const eventTypes =/, '[', ']').matchAll(/value:\s*'([^']+)'/g)].map((m) => m[1])
const adminSources = bareKeys(block(STATS_TS, /export const SOURCE_LABELS[^=]*=/, '{', '}'))
const goInsightKeys = quotedKeys(goFunc(GO, /func statInsightJSON\(/))
const tsInsightKeys = [
  ...bareKeys(block(STATS_TS, /export interface StatInsightFunnel(?=\s*\{)/, '{', '}')),
  ...bareKeys(block(STATS_TS, /export interface StatInsight(?=\s*\{)/, '{', '}')),
]

describe('埋点事件 / 来源字典三端一致', () => {
  it('量尺自检：六处字典都真的抓到了（防正则整体失配）', () => {
    for (const [name, keys] of Object.entries({
      goEvents, goSources, mpEvents, mpSources, adminEvents, adminSources,
    })) {
      expect(keys.length, `${name} 抓不到任何键，守门会空转`).toBeGreaterThan(0)
    }
    expect(goEvents).toHaveLength(8)
    expect(goSources).toHaveLength(7)
    expect(goSources).toContain('company')
  })

  it('事件类型：后端白名单 = 小程序上报 = 后台明细中文名', () => {
    expect([...goEvents].sort()).toEqual([...mpEvents].sort())
    expect([...goEvents].sort()).toEqual([...adminEvents].sort())
  })

  it('来源类别：后端白名单 = 小程序标签 = 后台分布标签', () => {
    expect([...goSources].sort()).toEqual([...mpSources].sort())
    expect([...goSources].sort()).toEqual([...adminSources].sort())
  })

  // 匿名访客标识是跨端契约：端上生成 UUID、后端按同一形状校验并盲索引。
  // 任一侧放宽/收紧，独立访客就会静默归零——不报错，只少一半指标。
  it('匿名标识：端上与后端都钉住 UUID 形状，且载荷确实带上两个字段', () => {
    expect(GO).toMatch(/anonIDRe\s*=\s*regexp\.MustCompile\([^\n]*8\}-[^\n]*12/)
    expect(TRACK_TS).toMatch(/ANON_ID_RE\s*=\s*\/\^\[0-9a-f\]\{8\}/)
    expect(TRACK_TS).toMatch(/visitor:\s*anonymousVisitorId\(\)/)
    expect(TRACK_TS).toMatch(/sessionId:\s*SESSION_ID/)
    expect(STATS_TS).toMatch(/insight:\s*d\.insight/)
  })

  // 只钉「有 insight 这个键」不够：后端把 visitSessions 改名，前端漏斗会静默归零。
  it('访客洞察：后端 statInsightJSON 与后台 StatInsight 类型的字段集合逐一对账', () => {
    expect(goInsightKeys.length, '后端 insight 字段没抓到').toBeGreaterThanOrEqual(6)
    expect(tsInsightKeys.length, '前端 insight 字段没抓到').toBeGreaterThanOrEqual(6)
    expect([...goInsightKeys].sort()).toEqual([...tsInsightKeys].sort())
  })
})
