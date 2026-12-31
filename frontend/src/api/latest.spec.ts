import { describe, it, expect } from 'vitest'
import axios from 'axios'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { latestOnly, isSuperseded } from './latest'

// 源码级守门：这些页面都会因筛选 / 翻页 / 下拉 / 换关键字而连续重查，
// 任何一个漏接守门都会退回「旧响应盖掉新结果」。
//
// 这里曾只有 6 条硬编码路径，靠人肉「新增同类页面时把路径补进数组」——
// 结果 pages/team/team.ts（有 onSearch / onClearSearch / onPullDownRefresh 三个
// 连查入口）一直漏在清单外且不接守门，CI 全绿。下面的自动发现 + 双向断言
// 就是把「清单本身漏页」也变成红灯。
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const RACY_PAGES = [
  'frontend/src/views/Stats.vue',
  'frontend/src/views/Leads.vue',
  'frontend/src/views/LeadFunnel.vue',
  'frontend/src/components/StatDetail.vue',
  'frontend/src/components/MPReleaseDialog.vue',
  'frontend/src/components/AssetPicker.vue',
  'frontend/src/views/platform/AuditLogs.vue',
  'frontend/src/views/platform/ContentSec.vue',
  // 平台运营看板：换日期 / 连点刷新会并发拉同一聚合接口，旧响应盖回来就是
  // 「切到近 7 天却显示近 30 天的排行」。
  'frontend/src/views/platform/PlatformOverview.vue',
  'frontend/src/views/content/MpEntry.vue',
  'miniprogram/pages/project/list/list.ts',
  // 企业名片页：首次加载 / 下拉刷新共用 latestGuard，避免旧响应覆盖新企业信息
  'miniprogram/pages/company-card/company-card.ts',
  'miniprogram/pages/team/all.ts',
  'miniprogram/pages/team/team.ts',
  'miniprogram/pages/employee/stat/stat.ts',
  // 员工端线索页：切状态筛选 / 下拉 / 翻页连查同一接口，旧响应盖回来就是
  // 「切到已成交却显示待联系的人」。
  'miniprogram/pages/employee/leads/leads.ts',
  'miniprogram/pages/admin/apply/apply.ts',
  // 企业管理页都用 latestGuard：onShow / 下拉 / 切筛选会并发拉同一组接口，
  // 旧响应盖回来会让管理员看到过期计数或过期列表。
  'miniprogram/pages/admin/home/home.ts',
  'miniprogram/pages/admin/stat/stat.ts',
  'miniprogram/pages/admin/employees/employees.ts',
  // 线索页同属连查：切状态筛选 / 下拉 / 翻页会并发拉同一接口，
  // 旧响应盖回来就是「切到已成交却显示待联系的人」。
  'miniprogram/pages/admin/leads/leads.ts',
  // 线索转化看板：切区间 / 下拉会并发拉同一聚合接口，旧响应盖回来就是
  // 「切到近 30 天却显示近 7 天漏斗」。
  'miniprogram/pages/admin/lead-funnel/lead-funnel.ts',
  'miniprogram/pages/admin/sec/sec.ts',
  'miniprogram/pages/admin/bindings/bindings.ts',
  // 消息通知页：onShow / 下拉会并发拉三份配置（投递状态 / 群机器人 / 定向提醒），
  // 旧响应盖回来会让刚改完的成员映射「回弹」成旧值。
  'miniprogram/pages/admin/notify/notify.ts',
  // 企业信息快改页：onShow / 下拉 / 保存后重拉同一接口，
  // 旧响应盖回来会让刚改的电话或名称「回弹」成旧值。
  'miniprogram/pages/admin/company/company.ts',
  // 名片内容页同属连查：onShow / 下拉 / 保存或删除后重拉三份列表，
  // 旧响应盖回来会让刚改的分类或案例「回弹」成旧值。
  'miniprogram/pages/admin/content/content.ts',
  // 页面样式页：onShow / 下拉 / 保存后重拉 home-layout，
  // 旧响应盖回来会让刚换的背景图或压暗浓度「回弹」成旧值。
  'miniprogram/pages/admin/style/style.ts',
  // 平台超管注册审核页：切状态筛选 / 下拉 / 翻页 / 审批后重拉同一队列，
  // 旧响应盖回来会让待审核列表在刚「通过」的条目上回跳或丢筛选。
  'miniprogram/pages/admin/company-register/company-register.ts',
  // 首页不是筛选/翻页连查，而是 onLoad 首屏与 onShow 版本探针可能并发：
  // 同一组内容请求会连发两轮，旧响应盖回来就是「后台改完配置偶发滞后一拍」。
  'miniprogram/pages/index/index.ts',
  // 平台版门户首页：搜索防抖重置与触底加载更多并发，
  // 旧响应后回来会把新关键词的列表覆盖成上一批企业。
  'miniprogram/pages/portal/portal.ts',
]
const GUARD_TOOL_FILE = 'frontend/src/api/latest.ts' // 守门工具自身的定义，不算消费方
// 只判「文件里出现过 isCurrent」不够：finally 里清 loading 也会调用它，
// 把写回前的那道判删掉照样全绿。必须盯「取反后 return」这种真正的丢弃旧响应写法。
const HAS_WRITE_GUARD = /!\s*[\w.]*isCurrent\s*\(/

function walk(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = resolve(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p))
    else if (/\.(ts|vue)$/.test(name) && !name.endsWith('.spec.ts')) out.push(p)
  }
  return out
}

// 剥掉整行注释：守门扫的是代码，不是注释里解释「为什么不能用某写法」的文字。
function stripLineComments(src: string): string {
  return src.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')
}

const PROD_FILES = [
  ...walk(resolve(ROOT, 'frontend/src')),
  ...walk(resolve(ROOT, 'miniprogram/pages')),
].filter((p) => !p.includes(`${sep}tests${sep}`))

const SRC = new Map(PROD_FILES.map((p) => [p, stripLineComments(readFileSync(p, 'utf8'))] as const))
const rel = (p: string) => relative(ROOT, p).split(sep).join('/')

// 「连查」的判据是两块：有会反复触发的检索入口（搜索 / 远程搜索 / 翻页 / 改每页条数），
// 且页面确实调了 API。旧规则只认 `onSearch(` + 字面 `request(`，
// 于是 ContentSec / AuditLogs（走 listMediaChecks / listAuditLogs 封装）和
// MpEntry（:remote-method="onSearch" + searchEntryStaff）全都漏检。
const REQUERY_TRIGGER = /onSearch\s*\(|onClearSearch\s*\(|:remote-method|@current-change|@size-change/
const API_IMPORT = /import\s*\{([^}]*)\}\s*from\s*['"][^'"]*(?:\/api\/|\/utils\/request)[^'"]*['"]/g

function callsAPI(src: string): boolean {
  const names: string[] = []
  for (const m of src.matchAll(API_IMPORT)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.replace(/^type\s+/, '').trim() || ''
      if (/^[A-Za-z_$][\w$]*$/.test(name)) names.push(name)
    }
  }
  return names.some((n) => new RegExp(`\\b${n}\\s*\\(`).test(src)) || /request\s*[<(]/.test(src)
}

function racyCandidates(): string[] {
  return PROD_FILES.filter((p) => {
    const s = SRC.get(p) || ''
    // useServerTable 自带序号守门（请求层之上），不算漏网的裸连查页。
    if (/\buseServerTable\s*\(/.test(s)) return false
    return REQUERY_TRIGGER.test(s) && callsAPI(s)
  })
}

describe.each(RACY_PAGES)('%s 竞态守门静态检查', (file) => {
  it('接入了守门工具，且响应写回前有 isCurrent 判定', () => {
    const src = readFileSync(resolve(ROOT, file), 'utf8')
    // 「至少读到东西」兜底：路径写错 readFileSync 直接抛错，这里再挡一次空文件。
    // 不判「是否调用了 request」——前端页面走 http / 封装 api，不叫这个名。
    expect(src.length).toBeGreaterThan(100)
    expect(/latestOnly|latestGuard/.test(src)).toBe(true)
    expect(HAS_WRITE_GUARD.test(src)).toBe(true)
  })
})

describe('竞态守门清单的完整性（防清单外漏页）', () => {
  it('量尺自己有读数：扫描确实抓到了生产文件与各类连查页', () => {
    // 抓取型守门最坏的坏法是正则写错、一条也抓不到 → 于是「全部通过」。
    expect(PROD_FILES.length).toBeGreaterThan(20)
    expect(RACY_PAGES.length).toBeGreaterThanOrEqual(10)
    const discovered = racyCandidates().map(rel)
    expect(discovered.length).toBeGreaterThanOrEqual(5)
    // 新判据必须真抓到这三类曾经漏检的形态，否则下面的「双向相等」只是自娱自乐：
    // 封装 API（listMediaChecks / listAuditLogs）、远程搜索（searchEntryStaff）、
    // 分页弹窗（listLibrary）。
    for (const anchor of [
      'frontend/src/views/platform/ContentSec.vue',
      'frontend/src/views/platform/AuditLogs.vue',
      'frontend/src/views/content/MpEntry.vue',
      'frontend/src/components/AssetPicker.vue',
    ]) {
      expect(discovered, `发现规则漏掉了 ${anchor}`).toContain(anchor)
    }
  })

  it('每个「连查页」都登记在清单里，且真的接了守门', () => {
    // 换条件会让同一接口返回完全不同的结果，旧响应盖回来是访客能看见的错误
    // （搜 A 却显示 B 的人）。下拉刷新同一资源不在这一档：文档明确不做全站取消。
    for (const p of racyCandidates()) {
      const f = rel(p)
      expect(RACY_PAGES, `连查页 ${f} 漏登记进 RACY_PAGES`).toContain(f)
      const s = SRC.get(p) || ''
      expect(/latestOnly|latestGuard/.test(s), `${f} 未接入守门工具`).toBe(true)
      expect(HAS_WRITE_GUARD.test(s), `${f} 响应写回前没有 isCurrent 丢弃判定`).toBe(true)
    }
  })

  it('反向：接了守门的生产页面必须都在清单里（接了没登记 = 清单漂移）', () => {
    const guarded = PROD_FILES.filter((p) => rel(p) !== GUARD_TOOL_FILE)
      .filter((p) => {
        const s = SRC.get(p) || ''
        return HAS_WRITE_GUARD.test(s) && /(latestGuard|latestOnly)\s*\(/.test(s)
      })
      .map(rel)
      .sort()
    expect(guarded.length).toBeGreaterThanOrEqual(7)
    // 双向相等：既防「接了没登记」，也防「登记了一堆却没接」的摆设清单
    expect(guarded).toEqual([...RACY_PAGES].sort())
  })
})

describe('latestOnly（前端请求竞态守门）', () => {
  it('next() 真取消上一轮 signal，且只认最后一轮为当前', () => {
    const guard = latestOnly()
    const first = guard.next()
    expect(first.aborted).toBe(false)
    expect(guard.isCurrent(first)).toBe(true)

    const second = guard.next()
    // 取消必须是「真 abort」而不是只翻个布尔：axios 会把在途请求断掉，
    // 否则旧响应仍会跑完整条拦截器链，浪费带宽还可能触发错误提示。
    expect(first.aborted).toBe(true)
    expect(second.aborted).toBe(false)
    expect(guard.isCurrent(first)).toBe(false)
    expect(guard.isCurrent(second)).toBe(true)
  })

  it('cancel() 取消在途请求，并让所有旧 signal 都不再是当前', () => {
    const guard = latestOnly()
    const signal = guard.next()
    guard.cancel()
    expect(signal.aborted).toBe(true)
    expect(guard.isCurrent(signal)).toBe(false)
    // 卸载后即使又有响应回来，fake signal 也不能冒充当前轮
    expect(guard.isCurrent(new AbortController().signal)).toBe(false)
  })

  it('cancel() 可重复调用，之后再 next() 仍能正常工作', () => {
    const guard = latestOnly()
    guard.cancel()
    guard.cancel()
    const signal = guard.next()
    expect(guard.isCurrent(signal)).toBe(true)
    expect(signal.aborted).toBe(false)
  })
})

describe('isSuperseded', () => {
  it('认 axios 的 CanceledError / ERR_CANCELED 与小程序同名错误', () => {
    expect(isSuperseded(new axios.CanceledError('canceled'))).toBe(true)
    expect(isSuperseded({ code: 'ERR_CANCELED' })).toBe(true)
    expect(isSuperseded({ name: 'SupersededError' })).toBe(true)
  })

  it('不把真实网络错误 / 业务失败误判成取消（否则错误会被静默吞掉）', () => {
    expect(isSuperseded(new Error('Network Error'))).toBe(false)
    expect(isSuperseded({ code: 1, msg: '参数错误' })).toBe(false)
    expect(isSuperseded(null)).toBe(false)
    expect(isSuperseded(undefined)).toBe(false)
  })
})
