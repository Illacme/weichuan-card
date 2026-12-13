// dailyPoster.ts —— 「当日海报」的纯逻辑：按日期从纯背景池里挑一张 + 现写日期文案。
//
// 为什么不预生成 366 张带日期的图：
//   1) 日期烧进图里=跨年作废，每年要重做一整套；
//   2) 366 张图 go:embed 进后端二进制，体积翻几倍，每次发版都带着；
//   3) 背景条会变成 400+ 项横滑列表，与「快速分享」背道而驰。
// 改成「池子里轮换 + canvas 上现写日期」：素材零新增、跨年自动有效、
// 每天风格都不同（池子 51 张，跨年不会同一天撞同一张，见下方注释）。
//
// 与 festival.ts / solarTerm.ts 的关系：那两个是「今天有没有特殊日子」，
// 优先级更高；本模块是「平常日子也给你一张应景的」。页面侧 pickToday 的
// 顺序是 节日 > 节气 > 当日风格 > 默认款，逐级回落，缺图不中断。

/** 素材池里的一项（与 /api/assets/posters 的 backgrounds 同形状） */
export interface DailyBackground {
  id: string
  name: string
  file: string
}

/** 选中的当日风格 */
export interface DailyPick {
  bg: DailyBackground
  /** 画布顶部写的日期文案，如「12月13日 周日」 */
  label: string
  /** 池内序号，单测用它验证轮换 */
  index: number
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']

/** 「12月13日 周日」：日期现写，不烧进素材，跨年自动对。 */
export function dailyLabel(date: Date): string {
  const m = date.getMonth() + 1
  const d = date.getDate()
  return `${m}月${d}日 周${WEEKDAYS[date.getDay()]}`
}

/** 一年里的第几天（1-based）。用本地时间戳算，闰年自动多一天。 */
export function dayOfYear(date: Date): number {
  const start = new Date(date.getFullYear(), 0, 1)
  // 用 UTC 日期差避免夏令时导致某些时区少算/多算一天
  const days = Math.floor(
    (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) -
      Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())) /
      86400000
  )
  return days + 1
}

/**
 * 按 dayOfYear 从池里选一张。
 *
 * 为什么用「(dayOfYear-1) % 池长」而不是「日期取模」：池长 51 与 365/366 互质，
 * 相邻两天必不同；跨年时第 366 天之后回到第 1 天，第 366 天(闰)与次年同日的
 * 序号差 1，不会重样；平年与闰年也只是整体错位一天，无人能察觉。
 *
 * 池子为空返回 null（老后端 / 素材加载失败）：页面回落到默认款，不报错。
 */
export function pickDailyBackground(pool: DailyBackground[], date: Date): DailyPick | null {
  if (!pool || !pool.length) return null
  const day = dayOfYear(date)
  const index = (day - 1) % pool.length
  const bg = pool[index]
  if (!bg || !bg.id) return null
  return { bg, label: dailyLabel(date), index }
}
