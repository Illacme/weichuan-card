import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick, provide, inject, computed } from 'vue'
import { createRouter, createMemoryHistory } from 'vue-router'
import { readFileSync } from 'node:fs'
import IndustryHub from './IndustryHub.vue'
import { routes } from '@/router'

// 「行业运营」= 一个菜单项 + 两个页签（行业包配置 / 行业看板数据），沿用
// 「小程序设置」的多页签模式。两个页签是两个独立视图、各打自己的接口，
// 所以核心用例是「未激活页签 lazy 不挂载」——漏了 lazy 会白打一次接口，
// 页面照常能用，人眼看不出来，只能靠桩严格复刻 lazy 语义来守。

// 用轻量子组件桩替掉两个真实视图：这里只验证父页的页签机制，
// 两个视图各自的行为由 IndustryPacks.spec / IndustryDashboard.spec 负责。
// props 声明成 Boolean：模板里裸写 `embedded` 才会被当成 true（与真实子组件
// defineProps<{ embedded?: boolean }>() 的强转一致），否则桩上是空串假值。
vi.mock('@/views/platform/IndustryPacks.vue', () => ({
  default: defineComponent({ name: 'IndustryPacks', props: { embedded: Boolean }, template: `<div class="packs-child">packs</div>` }),
}))
vi.mock('@/views/platform/IndustryDashboard.vue', () => ({
  default: defineComponent({ name: 'IndustryDashboard', props: { embedded: Boolean }, template: `<div class="dashboard-child">dashboard</div>` }),
}))

// 与 MpSettings.spec 同款：lazy = 首次激活才渲染，之后保留。
// lazy 声明成 Boolean，裸写 `lazy` 才不会被当成空串假值而退化成「全都渲染」。
const ElTabs = defineComponent({
  name: 'ElTabs',
  props: ['modelValue'],
  emits: ['update:modelValue', 'tab-change'],
  setup(props, { slots }) {
    provide('tabsActive', computed(() => props.modelValue))
    return () => h('div', { class: 'el-tabs' }, slots.default ? slots.default() : [])
  },
})
const ElTabPane = defineComponent({
  name: 'ElTabPane',
  props: { label: String, name: String, lazy: Boolean },
  setup(props, { slots }) {
    const active = inject<any>('tabsActive')
    let seen = false
    return () => {
      const isActive = active?.value === props.name
      if (isActive) seen = true
      if (!isActive && props.lazy && !seen) return null
      return h(
        'div',
        { class: 'el-tab-pane', 'data-name': props.name, 'data-active': String(isActive) },
        slots.default ? slots.default() : []
      )
    }
  },
})

const mountStubs = { 'el-tabs': ElTabs, 'el-tab-pane': ElTabPane }

async function flush() {
  await nextTick()
  await nextTick()
}

async function mountHub(query = '') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/platform/industry', component: defineComponent({ template: '<div/>' }) }],
  })
  await router.push(`/platform/industry${query}`)
  await router.isReady()
  const wrapper = mount(IndustryHub, { global: { plugins: [router], stubs: mountStubs } })
  await flush()
  return { wrapper, router }
}

async function pickTab(wrapper: any, name: string) {
  const tabs = wrapper.findComponent({ name: 'ElTabs' })
  tabs.vm.$emit('update:modelValue', name)
  tabs.vm.$emit('tab-change', name)
  await flush()
}

function pane(wrapper: any, name: string) {
  return wrapper.find(`.el-tab-pane[data-name="${name}"]`)
}

describe('views/platform/IndustryHub', () => {
  it('默认落在行业包页签，且只有它被挂载（未激活页签 lazy 不挂载）', async () => {
    const { wrapper } = await mountHub()
    expect(wrapper.find('.tab.active').text()).toBe('行业包')
    expect(pane(wrapper, 'packs').exists()).toBe(true)
    expect(pane(wrapper, 'dashboard').exists()).toBe(false)
  })

  it('两个页签都以 embedded 内嵌，避免重复标题栏', async () => {
    const { wrapper } = await mountHub()
    expect(wrapper.findComponent({ name: 'IndustryPacks' }).props('embedded')).toBe(true)
    await pickTab(wrapper, 'dashboard')
    expect(wrapper.findComponent({ name: 'IndustryDashboard' }).props('embedded')).toBe(true)
  })

  it('?tab=dashboard 直接进入看板页签，非法值回落到行业包', async () => {
    const dash = await mountHub('?tab=dashboard')
    expect(dash.wrapper.find('.tab.active').text()).toBe('行业看板')
    expect(pane(dash.wrapper, 'dashboard').exists()).toBe(true)

    const bad = await mountHub('?tab=not-a-tab')
    expect(bad.wrapper.find('.tab.active').text()).toBe('行业包')
  })

  it('切换页签把 ?tab 写回 URL，且首次激活的页签才挂载', async () => {
    const { wrapper, router } = await mountHub()
    expect(router.currentRoute.value.query.tab).toBeUndefined() // 未切换前不污染 URL
    await pickTab(wrapper, 'dashboard')
    // 导航是异步的：只 flush 微任务不够，用 waitFor 等 replace 落地。
    await vi.waitFor(() => expect(router.currentRoute.value.query.tab).toBe('dashboard'))
    expect(pane(wrapper, 'dashboard').exists()).toBe(true)
  })

  it('两个页签顺序固定：行业包在前、行业看板在后', async () => {
    const { wrapper } = await mountHub()
    expect(wrapper.findAll('.tab').map((t) => t.text())).toEqual(['行业包', '行业看板'])
  })
})

describe('行业运营路由与菜单', () => {
  // 两条路由都挂在根路由的 children 下，遍历整棵树找。
  function flatRoutes(rs: any[]): any[] {
    return rs.flatMap((r) => [r, ...flatRoutes(r.children || [])])
  }

  it('新增 /platform/industry 到父页，旧两条路径重定向到对应页签', () => {
    // children 里的 path 不带前导斜杠，统一归一化后再比对。
    const all = flatRoutes(routes as any[]).map((r) => ({ ...r, path: '/' + String(r.path).replace(/^\//, '') }))
    const hub = all.find((r) => r.path === '/platform/industry')
    expect(hub, '缺少行业运营路由').toBeTruthy()
    expect(typeof hub.component).toBe('function')
    expect(hub.meta.platformOnly).toBe(true)

    const packs = all.find((r) => r.path === '/platform/industry-packs')
    const dash = all.find((r) => r.path === '/platform/industry-dashboard')
    expect(packs.redirect).toEqual({ path: '/platform/industry', query: { tab: 'packs' } })
    expect(dash.redirect).toEqual({ path: '/platform/industry', query: { tab: 'dashboard' } })
    // 重定向路由不能再带 component，否则会渲染两次。
    expect(packs.component).toBeUndefined()
    expect(dash.component).toBeUndefined()
  })

  it('侧栏只有一个「行业运营」入口，不再单列行业包与行业看板', () => {
    const src = readFileSync('src/layout/AdminLayout.vue', 'utf8')
    const block = src.slice(
      src.indexOf('group: \'平台管理\'')
    )
    expect(block).toContain("path: '/platform/industry', title: '行业运营'")
    expect(block).not.toContain("path: '/platform/industry-packs'")
    expect(block).not.toContain("path: '/platform/industry-dashboard'")
  })
})
