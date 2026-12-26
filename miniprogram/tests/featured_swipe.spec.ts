// 精选案例手势滑动（0093）跨端接线 + 组件手势行为守门。
//
// 守三类静默故障：
//   1) 后台开关存了、公开接口没下发 / 小程序没透传 → 运营关不掉或怎么配都没反应；
//   2) 手势与页面上下滚动打架、滑完误触进案例详情；
//   3) 切页时误改 visiblePages 的图片 src → 重演 iOS widthFix 塌高度把 scrollTop 钳回 0。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  installComponentCapture,
  capturedComponent,
  makeComponentInstance,
  installWx,
} from './helpers/harness'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
const read = (p: string) => readFileSync(resolve(REPO, p), 'utf-8')

const MIGRATION = read('backend/migrations/history/0093_featured_swipe.sql')
const CLEAN_SCHEMA = read('backend/migrations/0001_init.sql')
const MODEL = read('backend/internal/model/models.go')
const PUBLIC_HANDLER = read('backend/internal/handler/handler.go')
const CONTENT_HANDLER = read('backend/internal/handler/content.go')
const OPENAPI = read('docs/openapi.yaml')
const FRONT_API = read('frontend/src/api/content.ts')
const FRONT_VUE = read('frontend/src/views/content/HomeLayout.vue')
const INDEX_TS = read('miniprogram/pages/index/index.ts')
const INDEX_WXML = read('miniprogram/pages/index/index.wxml')
const TYPES = read('miniprogram/utils/types.ts')
const COMP_TS = read('miniprogram/components/featured-projects/index.ts')
const COMP_WXML = read('miniprogram/components/featured-projects/index.wxml')

const featured = [
  { id: 1, name: '项目一', cover: '/a.jpg', coverThumb: '/a_thumb.jpg' },
  { id: 2, name: '项目二', cover: '/b.jpg', coverThumb: '/b_thumb.jpg' },
  { id: 3, name: '项目三', cover: '/c.jpg', coverThumb: '/c_thumb.jpg' },
  { id: 4, name: '项目四', cover: '/d.jpg', coverThumb: '/d_thumb.jpg' },
]

let wxStub: any
const instances: any[] = []

beforeEach(() => {
  vi.resetModules()
  installComponentCapture()
  wxStub = installWx({
    getWindowInfo: () => ({ windowWidth: 375 }),
  }).wx
  instances.length = 0
})

afterEach(() => {
  for (const inst of instances) {
    if (typeof inst.stopTimer === 'function') inst.stopTimer()
  }
})

async function makeComp(props: Record<string, any> = {}) {
  await import('../components/featured-projects/index')
  const opts = capturedComponent()
  const inst = makeComponentInstance(opts)
  instances.push(inst)
  Object.assign(inst.data, props)
  inst.attached()
  return inst
}

function touchMove(inst: any, x: number, y: number) {
  inst.onTouchMove({ touches: [{ clientX: x, clientY: y }] })
}

function touchEnd(inst: any, x: number) {
  inst.onTouchEnd({ changedTouches: [{ clientX: x }] })
}

describe('精选案例手势滑动：后台开关端到端接线', () => {
  it('迁移 / 纯净 schema / 模型三处列名与缺省一致（缺省 1 = 开启）', () => {
    expect(MIGRATION).toContain('featured_swipe_enabled TINYINT(1) NOT NULL DEFAULT 1')
    expect(CLEAN_SCHEMA).toContain('featured_swipe_enabled TINYINT(1) NOT NULL DEFAULT 1')
    expect(MODEL).toContain('FeaturedSwipeEnabled bool `gorm:"column:featured_swipe_enabled" json:"featuredSwipeEnabled"`')
    // 缺省 true 的 bool 不能写 gorm default:true tag，否则客户关掉的 false 存不进去
    expect(MODEL).not.toMatch(/FeaturedSwipeEnabled[^`\n]*default:true/)
  })

  it('后端公开与后台两端都读写这个字段，PUT 用指针语义避免局部更新冲掉 false', () => {
    expect(PUBLIC_HANDLER).toContain('featuredSwipeEnabled := true')
    expect(PUBLIC_HANDLER).toContain('featuredSwipeEnabled = l.FeaturedSwipeEnabled')
    expect(PUBLIC_HANDLER).toContain('"featuredSwipeEnabled":  featuredSwipeEnabled,')
    expect(CONTENT_HANDLER).toContain('featuredSwipeEnabled := true')
    expect(CONTENT_HANDLER).toContain('featuredSwipeEnabled = hl.FeaturedSwipeEnabled')
    expect(CONTENT_HANDLER).toContain('"featuredSwipeEnabled": featuredSwipeEnabled,')
    expect(CONTENT_HANDLER).toContain('FeaturedSwipeEnabled *bool `json:"featuredSwipeEnabled"`')
    expect(CONTENT_HANDLER).toContain('upd["featured_swipe_enabled"] = *req.FeaturedSwipeEnabled')
    expect(CONTENT_HANDLER).toContain('created.FeaturedSwipeEnabled = *req.FeaturedSwipeEnabled')
    expect(CONTENT_HANDLER).toContain('FeaturedSwipeEnabled: true,')
  })

  it('OpenAPI 三处声明与前端默认值一致', () => {
    expect((OPENAPI.match(/featuredSwipeEnabled:/g) || []).length).toBeGreaterThanOrEqual(3)
    expect(FRONT_API).toContain('featuredSwipeEnabled: boolean')
    expect(FRONT_API).toContain('featuredSwipeEnabled: true,')
    expect(FRONT_VUE).toContain('const featuredSwipeEnabled = ref(true)')
    expect(FRONT_VUE).toContain('featuredSwipeEnabled.value = d?.featuredSwipeEnabled !== false')
    expect(FRONT_VUE).toContain('featuredSwipeEnabled: featuredSwipeEnabled.value,')
    expect(FRONT_VUE).toContain('v-model="featuredSwipeEnabled"')
    expect(FRONT_VUE).toContain('label="手势滑动翻页"')
  })

  it('小程序首页归一并透传开关，组件缺省开启且挂齐四个触摸事件', () => {
    expect(INDEX_TS).toContain('featuredSwipeEnabled: true,')
    expect(INDEX_TS).toContain('const featuredSwipeEnabled = layout.featuredSwipeEnabled !== false')
    expect(INDEX_TS).toContain('        featuredSwipeEnabled,\n')
    expect(INDEX_WXML).toContain('swipeEnabled="{{featuredSwipeEnabled}}"')
    expect(TYPES).toContain('featuredSwipeEnabled?: boolean')
    expect(COMP_TS).toContain('swipeEnabled: { type: Boolean, value: true },')
    for (const ev of ['bindtouchstart', 'bindtouchmove', 'bindtouchend', 'bindtouchcancel']) {
      expect(COMP_WXML).toContain(`${ev}="on`)
    }
  })
})

describe('精选案例手势滑动：组件行为', () => {
  const base = { featured, featuredCount: 2, effect: 'scroll', swipeEnabled: true }

  it('多页轮播且开关开启时启用手势，关闭 / 静态平铺 / 单页不启用', async () => {
    const on = await makeComp(base)
    expect(on.data.pageCount).toBe(2)
    expect(on.data.cycleOn).toBe(true)
    expect(on.data.swipeOn).toBe(true)

    const off = await makeComp({ ...base, swipeEnabled: false })
    expect(off.data.swipeOn).toBe(false)

    const stat = await makeComp({ ...base, effect: 'static' })
    expect(stat.data.cycleOn).toBe(false)
    expect(stat.data.swipeOn).toBe(false)
    expect(stat.data.visiblePages.length).toBe(1)

    const single = await makeComp({ ...base, featured: featured.slice(0, 1) })
    expect(single.data.pageCount).toBe(1)
    expect(single.data.swipeOn).toBe(false)
  })

  it('左滑超过阈值翻到下一页，且不改 visiblePages 的图片 src（iOS 高度不塌）', async () => {
    const inst = await makeComp(base)
    const beforeSrcs = JSON.stringify(inst.data.visiblePages)

    inst.onTouchStart({ touches: [{ clientX: 300, clientY: 100 }] })
    touchMove(inst, 200, 102) // dx=-100，超过 20% 页宽阈值
    expect(inst.data.pageStyles[0]).toContain('transition:none')
    expect(inst.data.pageStyles[0]).toContain('translateX(')
    touchEnd(inst, 200)

    expect(inst.data.current).toBe(1)
    expect(JSON.stringify(inst.data.visiblePages)).toBe(beforeSrcs)
    expect(inst.data.pageStyles[1]).toContain('translateX(0%)')
    expect(inst._timer).toBeTruthy() // 手势后重启自动轮播计时
  })

  it('右滑从首页回绕到末页；位移不足阈值则平滑回弹不翻页', async () => {
    const wrap = await makeComp({ ...base, current: 0 })
    wrap.onTouchStart({ touches: [{ clientX: 50, clientY: 100 }] })
    touchMove(wrap, 160, 100)
    touchEnd(wrap, 160)
    expect(wrap.data.current).toBe(1)

    const back = await makeComp({ ...base, current: 1 })
    back.onTouchStart({ touches: [{ clientX: 200, clientY: 100 }] })
    touchMove(back, 190, 100) // dx=-10，未过方向锁定阈值
    touchEnd(back, 190)
    expect(back.data.current).toBe(1)
    expect(back.data.pageStyles[1]).toContain('translateX(0%)')
    expect(back.data.pageStyles[1]).not.toContain('transition:none')
  })

  it('纵向手势不劫持页面滚动，不触发翻页', async () => {
    const inst = await makeComp(base)
    const before = JSON.stringify(inst.data.pageStyles)
    inst.onTouchStart({ touches: [{ clientX: 200, clientY: 100 }] })
    touchMove(inst, 205, 260) // dy 远大于 dx
    expect(inst._axis).toBe('vertical')
    expect(JSON.stringify(inst.data.pageStyles)).toBe(before)
    touchEnd(inst, 205)
    expect(inst.data.current).toBe(0)
  })

  it('开关关闭时触摸事件完全不生效', async () => {
    const inst = await makeComp({ ...base, swipeEnabled: false })
    inst.onTouchStart({ touches: [{ clientX: 300, clientY: 100 }] })
    touchMove(inst, 100, 100)
    touchEnd(inst, 100)
    expect(inst.data.current).toBe(0)
    expect(inst._axis).toBeUndefined()
  })

  it('fade / flip 轻扫触发既有切换动画，不做跟手位移插值', async () => {
    const inst = await makeComp({ ...base, effect: 'fade' })
    inst.onTouchStart({ touches: [{ clientX: 300, clientY: 100 }] })
    touchMove(inst, 180, 100)
    expect(inst.data.pageStyles[0]).not.toContain('transition:none')
    touchEnd(inst, 180)
    expect(inst.data.current).toBe(1)
    expect(inst.data.pageStyles[1]).toContain('opacity:1')
  })

  it('滑动后抑制误触进案例详情，下一次触摸恢复可点', async () => {
    const inst = await makeComp(base)
    inst.onTouchStart({ touches: [{ clientX: 300, clientY: 100 }] })
    touchMove(inst, 180, 100)
    touchEnd(inst, 180)
    inst.onTap({ currentTarget: { dataset: { id: 1 } } })
    expect(wxStub.navigateTo).not.toHaveBeenCalled()

    // 新的一次触摸清零抑制标记，正常点图仍进详情
    inst.onTouchStart({ touches: [{ clientX: 100, clientY: 100 }] })
    inst.onTap({ currentTarget: { dataset: { id: 1 } } })
    expect(wxStub.navigateTo).toHaveBeenCalledWith(expect.objectContaining({
      url: '/pages/project/detail/detail?id=1',
    }))
  })
})
