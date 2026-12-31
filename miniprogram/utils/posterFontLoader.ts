// 海报与首页封面名称的楷体 / 仿宋 / 雅黑 / 得意黑 / 圆体 / 毛笔楷 / 行书动态子集加载器。
//
// 为什么按「实际文字」动态切 WOFF：完整中文字库几 MB~25MB，小程序不可能全量下发；
// 按当前用到的字符集合切成几十~百来 KB 的 WOFF，
// 再用 wx.loadFontFace({ scopes: ['native', 'webview'], global: true })
// 同时注册到原生 Canvas 2D（海报）与视图层 WXSS（首页封面名称），
// 就能让 Android / iOS 上都真正画出对应的楷书 / 仿宋 / 开源雅黑 / 得意黑 / 全圆体 / 毛笔楷 / 行书字形。
//
// 后端接口：GET /api/public/poster-font-subset?family=kai|fangsong|yahei|smiley|round|mashan|zhimang&text=...
// 返回 { family: 'WcPosterKai', path: '/poster-fonts/<sha1>.woff' }，
// 静态 WOFF 由 nginx 以 font/woff + 长期缓存 + CORS 吐出。
// 原件为 SIL OFL 1.1 / Apache 2.0 开源字体，子集内字族名已改写，避开保留名。
import { request, assetUrl } from './request'
import { clearPosterFontCache, getPosterCustomFont, setPosterCustomFont, clearPosterCustomFonts } from './posterFont'

export interface PosterFontSubsetResp {
  code: number
  msg?: string
  data?: { family: string; path: string }
}

export const POSTER_FONT_SUBSET_FAMILIES: Record<string, string> = {
  kai: 'WcPosterKai',
  fangsong: 'WcPosterFangSong',
  yahei: 'WcPosterYaHei',
  smiley: 'WcPosterSmiley',
  round: 'WcPosterRound',
  mashan: 'WcPosterMaShan',
  zhimang: 'WcPosterZhiMang',
}
export const POSTER_SUBSET_TEXT_MAX = 600
// 海报固定文案与日期/联系方式标签基线；后端脚本也会补同一份基线，
// 这里带上是为了让缓存键与实际子集字符集合保持一致。
const POSTER_STATIC_TEXT = '长按识别名片手机座机邮箱地址电话公司标语年月日星期一二三四五六日'

// 收集海报上真正会画出来的全部文字，供服务端按字切子集。
export function collectPosterText(card: any, layout: any, dailyLabel?: string): string {
  const emp = (card && card.employee) || {}
  const comp = (card && card.company) || {}
  const L = layout || {}
  const parts = [
    emp.name, emp.title, emp.phone, emp.landline, emp.email,
    comp.fullName, comp.address,
    L.customText, dailyLabel, POSTER_STATIC_TEXT,
  ]
  let out = ''
  for (const p of parts) {
    if (typeof p === 'string' && p) out += p
  }
  return out.slice(0, POSTER_SUBSET_TEXT_MAX)
}

// 排序去重字符集做缓存键：与后端 subsetKey 同口径，字序不同但字形集合相同，
// 复用同一个已加载子集（后端也会命中同一份 WOFF 文件）。
export function posterTextKey(text: string): string {
  const seen: Record<string, boolean> = {}
  const s = text || ''
  for (let i = 0; i < s.length; i++) seen[s.charAt(i)] = true
  return Object.keys(seen).sort().join('')
}

// cacheKey -> 注册到 Canvas 的自定义字族别名
const loadedKeys: Record<string, string> = {}
const inflight: Record<string, Promise<string | null>> = {}

export function isPosterFontReady(fontKey?: string, text?: string): boolean {
  const base = fontKey && POSTER_FONT_SUBSET_FAMILIES[fontKey]
  if (!base) return true
  const family = getPosterCustomFont(fontKey as string)
  if (!family) return false
  if (text === undefined) return true
  return loadedKeys[(fontKey as string) + ':' + posterTextKey(text)] === family
}

// 只查「该字符集的子集是否已加载」，不看海报页当前激活字族。
// 首页封面名称与海报文字集合不同，不能因为海报切了别名就反复重新加载。
export function getPosterFontSubsetFamily(fontKey?: string, text?: string): string | null {
  if (!fontKey || !POSTER_FONT_SUBSET_FAMILIES[fontKey]) return null
  return loadedKeys[fontKey + ':' + posterTextKey(text || '')] || null
}

// 首页封面名称实际会渲染出来的文字（分类名 / 精选项目名 / 服务名）。
export function collectCoverText(categories?: any[], featured?: any[], services?: any[]): string {
  let out = ''
  for (const c of categories || []) if (c && typeof c.name === 'string') out += c.name
  for (const p of featured || []) if (p && typeof p.name === 'string') out += p.name
  for (const s of services || []) if (s && typeof s.title === 'string') out += s.title
  return out.slice(0, POSTER_SUBSET_TEXT_MAX)
}

export function resetPosterFontLoader() {
  for (const k of Object.keys(loadedKeys)) delete loadedKeys[k]
  for (const k of Object.keys(inflight)) delete inflight[k]
  clearPosterCustomFonts()
}

function loadFontFace(family: string, url: string): Promise<string | null> {
  if (typeof wx === 'undefined' || typeof wx.loadFontFace !== 'function') return Promise.resolve(null)
  return new Promise((resolve) => {
    let settled = false
    const done = (ok: boolean) => {
      if (settled) return
      settled = true
      resolve(ok ? family : null)
    }
    try {
      wx.loadFontFace({
        family,
        source: 'url("' + url + '")',
        scopes: ['native', 'webview'],
        global: true,
        success: () => done(true),
        fail: () => done(false),
      })
    } catch (e) {
      done(false)
    }
  })
}

// 确保该档位对应的动态子集已加载。永不 reject：任何失败都回落现有单字族探针，
// 绝不能让字体下载拖垮海报生成。
//
// registerAsActive=false 供首页封面名称使用：子集照样按字符集缓存并注册到
// webview/native 两层，但不抢占海报页「当前激活字族」——首页与海报的字符集合
// 不同，互相顶掉会导致来回切页时反复重切子集。
export function ensurePosterFont(fontKey?: string, text?: string, registerAsActive = true): Promise<string | null> {
  const base = fontKey && POSTER_FONT_SUBSET_FAMILIES[fontKey]
  if (!base) return Promise.resolve(null)
  const key = fontKey as string
  const txt = (text || '').slice(0, POSTER_SUBSET_TEXT_MAX)
  const cacheKey = key + ':' + posterTextKey(txt)
  const existing = loadedKeys[cacheKey]
  if (existing) {
    if (registerAsActive) setPosterCustomFont(key, existing)
    return Promise.resolve(existing)
  }
  if (inflight[cacheKey]) return inflight[cacheKey]
  const p = request<PosterFontSubsetResp>('GET', '/api/public/poster-font-subset', { family: key, text: txt })
    .then((res) => {
      const data = res && res.data
      if (!res || res.code !== 0 || !data || data.family !== base || !data.path) return null
      const file = String(data.path).split('/').pop() || ''
      const hash = file.replace(/\.woff$/i, '').slice(0, 8)
      if (!hash) return null
      const url = assetUrl(data.path)
      if (!url) return null
      return loadFontFace(base + '_' + hash, url)
    })
    .then((family) => {
      if (family) {
        loadedKeys[cacheKey] = family
        if (registerAsActive) {
          setPosterCustomFont(key, family)
          clearPosterFontCache()
        }
      }
      delete inflight[cacheKey]
      return family
    })
    .catch(() => {
      delete inflight[cacheKey]
      return null
    })
  inflight[cacheKey] = p
  return p
}
