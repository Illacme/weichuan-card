// 当日海报纯逻辑测试：轮换 + 日期文案。
// 这些是纯函数，不依赖 wx / 页面实例——「每天不重样」「跨年不撞车」这类
// 承诺一旦写错，真机上要等换一天才暴露，本地单测是最快的量尺。
import { describe, it, expect } from 'vitest'
import { dailyLabel, dayOfYear, pickDailyBackground, type DailyBackground } from '../utils/dailyPoster'

const POOL: DailyBackground[] = Array.from({ length: 51 }, (_, i) => ({
  id: `bg-${i}`,
  name: `背景${i}`,
  file: `/api/assets/file/thumbs/backgrounds/bg-${i}.jpg`,
}))

describe('dailyPoster', () => {
  it('dayOfYear：平年 1 月 1 日为 1，12 月 31 日为 365，闰年 366', () => {
    expect(dayOfYear(new Date(2026, 0, 1))).toBe(1)
    expect(dayOfYear(new Date(2026, 11, 31))).toBe(365)
    expect(dayOfYear(new Date(2028, 11, 31))).toBe(366) // 2028 闰年
  })

  it('相邻两天必不同：51 与 365/366 互质，不会出现连续两天同一张', () => {
    const year = 2026
    let prev = ''
    for (let d = 0; d < 365; d++) {
      const date = new Date(year, 0, 1 + d)
      const pick = pickDailyBackground(POOL, date)!
      if (prev) expect(pick.bg.id).not.toBe(prev)
      prev = pick.bg.id
    }
  })

  it('跨年同日不撞车：第 365 天与次年 1 月 1 日取到不同索引', () => {
    const last = pickDailyBackground(POOL, new Date(2026, 11, 31))!
    const first = pickDailyBackground(POOL, new Date(2027, 0, 1))!
    expect(last.index).not.toBe(first.index)
  })

  it('dailyLabel：中文月日 + 周几，日期现写不烧进素材', () => {
    // 2026-12-13 是周日
    expect(dailyLabel(new Date(2026, 11, 13))).toBe('12月13日 周日')
  })

  it('池子为空返回 null：老后端 / 素材加载失败时页面回落默认款，不报错', () => {
    expect(pickDailyBackground([], new Date(2026, 11, 13))).toBeNull()
  })

  it('缺 id 的脏项不会选中：返回 null 让页面走默认款，不选一张画不出来的图', () => {
    expect(pickDailyBackground([{ id: '', name: '坏', file: '' }], new Date())).toBeNull()
  })
})
