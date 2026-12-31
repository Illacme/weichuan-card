// 海报字体十档（与后台「外观风格 · 名称字体」及后端 model.CoverNameFont* 一一对应）：
// 内容 / 日期 / 标语全部共用同一字体；后台设企业默认，员工在「文字」页可单独覆盖。
//
// 真坑：微信小程序原生层 Canvas 2D 的 ctx.font 不认 CSS 风格的多字族逗号回退链
// （尤其首位是 Windows 字族、或字族带引号时），会静默回退到系统默认无衬线字体，
// 表现就是「点了切换，预览图纹丝不动」。所以这里只给**单个**系统字族名，
// 并按平台 + measureText 探针选出当前设备真正命中的字族，最后落到 serif / sans-serif
// 通用兜底——至少保证衬线 / 无衬线在真机上有肉眼可见的切换效果。
// 候选按「无空格单字族 → 带空格字族 → 通用兜底」排序：微信原生 Canvas 的
// font 解析对带空格 / 引号的字族更脆弱，能命中单字族就别用带空格的。
//
// 楷体 / 仿宋在 Android AOSP 上没有系统字库，会落到通用 serif（思源宋体）；
// 雅黑档也只有思源黑体，与系统默认 / 黑体同字形；得意黑 / 圆体 / 毛笔楷 / 行书
// 则是自托管开源字体，本机系统没有对应字族，未加载子集前回落 sans-serif。
// 这七档另走动态 WOFF 子集 + wx.loadFontFace(scopes:['native','webview'])，
// 加载成功后由 posterCustomFamilies 登记别名，resolvePosterCanvasFont 优先返回
// 该别名，加载失败才回落到上面的单字族探针链路。
const POSTER_FONT_CANDIDATES: Record<string, Record<string, string[]>> = {
  ios: {
    default: ['sans-serif'],
    serif: ['STSong', 'SongtiSC', 'Songti SC', 'serif'],
    sans: ['HeitiSC', 'Heiti SC', 'PingFangSC', 'PingFang SC', 'sans-serif'],
    yahei: ['PingFangSC', 'PingFang SC', 'HiraginoSansGB', 'Hiragino Sans GB', 'sans-serif'],
    kai: ['STKaiti', 'KaitiSC', 'Kaiti SC', 'serif'],
    fangsong: ['STFangsong', 'FangSong', 'serif'],
    smiley: ['sans-serif'],
    round: ['sans-serif'],
    mashan: ['sans-serif'],
    zhimang: ['sans-serif'],
  },
  android: {
    default: ['sans-serif'],
    serif: ['NotoSerifCJKsc', 'Noto Serif CJK SC', 'SourceHanSerifCN', 'serif'],
    sans: ['NotoSansCJKsc', 'Noto Sans CJK SC', 'sans-serif'],
    yahei: ['NotoSansCJKsc', 'Noto Sans CJK SC', 'sans-serif'],
    kai: ['ARPLUKaiCN', 'AR PL UKai CN', 'serif'],
    fangsong: ['ARPLFangSongCN', 'AR PL FangSong CN', 'serif'],
    smiley: ['sans-serif'],
    round: ['sans-serif'],
    mashan: ['sans-serif'],
    zhimang: ['sans-serif'],
  },
  devtools: {
    default: ['sans-serif'],
    serif: ['SimSun', 'STSong', 'Songti SC', 'serif'],
    sans: ['SimHei', 'HeitiSC', 'Heiti SC', 'sans-serif'],
    yahei: ['MicrosoftYaHei', 'Microsoft YaHei', 'PingFangSC', 'PingFang SC', 'sans-serif'],
    kai: ['KaiTi', 'STKaiti', 'Kaiti SC', 'serif'],
    fangsong: ['FangSong', 'STFangsong', 'serif'],
    smiley: ['sans-serif'],
    round: ['sans-serif'],
    mashan: ['sans-serif'],
    zhimang: ['sans-serif'],
  },
}
const FONT_PROBE_TEXT = '字体Design01，。'
// 探针宽度按 ctx 缓存（同一张画布 = 同一台设备同一套字库）；
// 不跨 ctx 共享，避免不同画布 / 单测桩之间串味。
const posterFontResolveCache = new WeakMap<any, Record<string, string>>()
let posterFontFallbackCache: Record<string, string> = {}

// 文字页的短标签：与后台「文字字体」十档一一对应，短名才塞得进胶囊网格
export const POSTER_FONT_OPTIONS = [
  { key: 'default', name: '系统' },
  { key: 'serif', name: '宋体' },
  { key: 'sans', name: '黑体' },
  { key: 'yahei', name: '雅黑' },
  { key: 'kai', name: '楷体' },
  { key: 'fangsong', name: '仿宋' },
  { key: 'smiley', name: '得意黑' },
  { key: 'round', name: '圆体' },
  { key: 'mashan', name: '毛笔楷' },
  { key: 'zhimang', name: '行书' },
]
export const POSTER_FONT_KEYS = POSTER_FONT_OPTIONS.map((o) => o.key)

// 动态子集字族（wx.loadFontFace 成功后登记：档位 key -> 自定义字族别名）。
// 别名形如 WcPosterKai_1a2b3c4d，纯 ASCII 单字族、无逗号/空格/引号，
// 微信原生 Canvas 2D 的 ctx.font 能直接解析；按子串别名区分不同字符集合，
// 避免同一 family 重复 loadFontFace 时旧字形残留。
const posterCustomFamilies: Record<string, string> = {}
export function setPosterCustomFont(key: string, family: string | null) {
  if (family) posterCustomFamilies[key] = family
  else delete posterCustomFamilies[key]
}
export function getPosterCustomFont(key: string): string | null {
  return posterCustomFamilies[key] || null
}
export function clearPosterCustomFonts() {
  for (const k of Object.keys(posterCustomFamilies)) delete posterCustomFamilies[k]
}

export function posterFontGeneric(key: string): string {
  return key === 'serif' || key === 'kai' || key === 'fangsong' ? 'serif' : 'sans-serif'
}
export function posterFontPlatform(): string {
  if (typeof wx !== 'undefined' && wx.getSystemInfoSync) {
    try {
      const p = String((wx.getSystemInfoSync() as any).platform || 'devtools')
      return p === 'ios' || p === 'android' ? p : 'devtools'
    } catch (e) {
      return 'devtools'
    }
  }
  return 'devtools'
}
// 按平台 + 真机 measureText 探针选一个具体字族（不带逗号、不带引号）。
// 探针宽度与 sans-serif 和通用兜底都不同，才判定该字族真被系统命中；
// 否则回落通用兜底，避免「写了等于没写」。
export function resolvePosterCanvasFont(font?: string, ctx?: any, platform?: string): string {
  const key = font && POSTER_FONT_KEYS.indexOf(font) >= 0 ? font : 'default'
  // 动态子集已加载：直接走自托管字族，不再跑系统字族探针（探针会把它误判成回退）
  const custom = posterCustomFamilies[key]
  if (custom) return custom
  const plat = platform || posterFontPlatform()
  const cacheKey = plat + ':' + key
  const perCtx = !!(ctx && typeof WeakMap !== 'undefined')
  const store = perCtx
    ? posterFontResolveCache.get(ctx) || (posterFontResolveCache.set(ctx, {}), posterFontResolveCache.get(ctx)!)
    : posterFontFallbackCache
  if (store[cacheKey]) return store[cacheKey]
  const generic = posterFontGeneric(key)
  const candidates = (POSTER_FONT_CANDIDATES[plat] && POSTER_FONT_CANDIDATES[plat][key]) || [generic]
  let chosen = generic
  if (key !== 'default' && ctx && typeof ctx.measureText === 'function') {
    const widthOf = (family: string) => {
      ctx.font = '13px ' + family
      return ctx.measureText(FONT_PROBE_TEXT).width
    }
    const wSans = widthOf('sans-serif')
    const wGeneric = generic === 'sans-serif' ? wSans : widthOf(generic)
    for (const c of candidates) {
      const w = widthOf(c)
      if (Math.abs(w - wSans) > 0.5 && Math.abs(w - wGeneric) > 0.5) {
        chosen = c
        break
      }
    }
  } else {
    chosen = key === 'default' ? 'sans-serif' : candidates[0]
  }
  store[cacheKey] = chosen
  return chosen
}
export function clearPosterFontCache() {
  posterFontFallbackCache = {}
}
export function posterFontStack(font?: string, ctx?: any): string {
  // 已解析过的具体单字族（如 'Songti SC'）直接透传，别当成未知档位回落
  if (font && POSTER_FONT_KEYS.indexOf(font) < 0 && font.indexOf(',') < 0) return font
  return resolvePosterCanvasFont(font, ctx)
}
export function posterFontDecl(size: number, weight?: string, font?: string, ctx?: any): string {
  return `${weight ? weight + ' ' : ''}${size}px ${posterFontStack(font, ctx)}`
}

// 版本诊断用：把十档在当前设备上的实际解析结果摊开。
// 注意区分「具名字族未命中」与「没有字体效果」：Android AOSP 没有楷体/仿宋，
// 但通用 serif 会落到 Noto Serif CJK SC（思源宋体），依然是真实可用的衬线字形；
// 通用 sans-serif 落到 Noto Sans CJK SC（思源黑体），与系统默认同款。
// 探测永远不抛错，诊断本身要始终能打开。
function cjkSerifPixelDiff(ctx?: any): number | null {
  if (!ctx || typeof ctx.getImageData !== 'function' || typeof ctx.fillText !== 'function' || typeof ctx.clearRect !== 'function') {
    return null
  }
  try {
    const W = 48
    const H = 28
    const shot = (family: string): Uint8Array => {
      ctx.clearRect(0, 0, W, H)
      ctx.fillStyle = '#000000'
      ctx.font = '20px ' + family
      ctx.textAlign = 'left'
      ctx.textBaseline = 'top'
      ctx.fillText('字体', 2, 2)
      return new Uint8Array(ctx.getImageData(0, 0, W, H).data)
    }
    const a = shot('sans-serif')
    const b = shot('serif')
    let diff = 0
    for (let i = 0; i < a.length && i < b.length; i += 4) {
      if (Math.abs(a[i] - b[i]) > 16 || Math.abs(a[i + 3] - b[i + 3]) > 16) diff++
    }
    return diff
  } catch (e) {
    return null
  }
}

export function diagnosePosterFonts(ctx?: any, platform?: string): Array<{ k: string; v: string }> {
  const plat = platform || posterFontPlatform()
  const rows: Array<{ k: string; v: string }> = [{ k: '平台', v: plat }]
  for (const opt of POSTER_FONT_OPTIONS) {
    const custom = posterCustomFamilies[opt.key]
    if (custom) {
      rows.push({ k: opt.name, v: `${custom} · 自托管${opt.name}子集已加载（Canvas 生效）` })
      continue
    }
    const family = resolvePosterCanvasFont(opt.key, ctx, plat)
    let state: string
    if (opt.key === 'default') {
      state = '系统默认'
    } else if (family === posterFontGeneric(opt.key)) {
      if (family === 'serif') {
        state = opt.key === 'serif'
          ? '通用衬线（本机中文衬线字库，可用）'
          : `本机无${opt.name}字库，按衬线渲染（同宋体）`
      } else if (opt.key === 'smiley' || opt.key === 'round' || opt.key === 'mashan' || opt.key === 'zhimang') {
        state = `本机无${opt.name}字库，动态子集未加载（暂按无衬线渲染）`
      } else {
        state = '通用无衬线（同系统默认）'
      }
    } else {
      state = `命中 ${opt.name}字族`
    }
    rows.push({ k: opt.name, v: `${family} · ${state}` })
  }
  const diff = cjkSerifPixelDiff(ctx)
  rows.push({
    k: '中文衬线差异',
    v: diff === null
      ? '无法采样（仅宽度探针）'
      : diff > 0
        ? `有（${diff} 像素不同，衬线档确实换字形）`
        : '无（衬线档与无衬线同字形）',
  })
  return rows
}
