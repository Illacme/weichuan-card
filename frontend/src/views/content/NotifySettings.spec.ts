import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, h, provide, inject, computed } from 'vue'
import { createRouter, createMemoryHistory } from 'vue-router'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import NotifySettings from './NotifySettings.vue'
import { routes } from '@/router'
import { getNotifyHealth } from '@/api/notify'
import { testWecomBot } from '@/api/wecom'
import { testWecomApp } from '@/api/wecomApp'

vi.mock('@/api/notify', () => ({ getNotifyHealth: vi.fn() }))
vi.mock('@/api/wecom', () => ({ testWecomBot: vi.fn() }))
vi.mock('@/api/wecomApp', () => ({ testWecomApp: vi.fn() }))

// 「消息通知」= 一个菜单项 + 两个页签（群机器人 / 定向提醒）+ 三通道投递状态。
// 钉住五件事：
//  1. 内容区只有一个 h3「消息通知」，两个内嵌子组件在 embedded 时隐藏自身标题栏；
//  2. 未激活页签 lazy，不额外打接口；
//  3. 旧链接 /content/wecom 与 /content/wecom-app 重定向到对应 ?tab=；
//  4. 切换页签同步 ?tab=，刷新后仍落在同一页；
//  5. 三通道投递状态可见失败原因与次数，加载失败只降级状态块、不阻断页签。
const ElCard = defineComponent({ name: 'ElCard', template: `<div class="el-card"><slot /></div>` })
const ElButton = defineComponent({
  name: 'ElButton',
  props: { link: Boolean, type: String, size: String, loading: Boolean },
  template: `<button class="el-button"><slot /></button>`,
})

// 与 MpSettings.spec 同口径：桩严格按 lazy = 「首次激活才渲染，之后保留」实现，
// 且把 lazy 声明成 Boolean，避免裸写属性变空串让桩退化成全渲染。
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
      return h('div', { class: 'el-tab-pane', 'data-name': props.name }, slots.default ? slots.default() : [])
    }
  },
})
const WecomNotifyStub = defineComponent({
  name: 'WecomNotify',
  props: { embedded: Boolean },
  template: `<div class="child-bot" :data-embedded="String(embedded)">群机器人页</div>`,
})
const WecomAppStub = defineComponent({
  name: 'WecomApp',
  props: { embedded: Boolean },
  template: `<div class="child-app" :data-embedded="String(embedded)">定向提醒页</div>`,
})

async function mountPage(query = '') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/content/notify', component: Blank }],
  })
  await router.push(`/content/notify${query}`)
  await router.isReady()
  const w = mount(NotifySettings, {
    global: {
      plugins: [router],
      stubs: { ElCard, ElButton, ElTabs, ElTabPane, WecomNotify: WecomNotifyStub, WecomApp: WecomAppStub },
    },
  })
  await flushPromises()
  return { w, router }
}

const Blank = defineComponent({ template: '<div />' })

async function pickTab(w: any, name: string) {
  const tabs = w.findComponent({ name: 'ElTabs' })
  tabs.vm.$emit('update:modelValue', name)
  tabs.vm.$emit('tab-change', name)
  await flushPromises()
}

describe('NotifySettings 消息通知整合页', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getNotifyHealth).mockResolvedValue({ companyId: 1, channels: [] })
    vi.mocked(testWecomBot).mockResolvedValue({} as any)
    vi.mocked(testWecomApp).mockResolvedValue({} as any)
  })

  it('默认落在群机器人页签，且只激活一个页签（lazy）', async () => {
    const { w } = await mountPage()
    expect(w.findAll('h3')).toHaveLength(1)
    expect(w.find('h3').text()).toBe('消息通知')
    expect(w.findAll('.tab').map((t) => t.text())).toEqual(['群机器人', '定向提醒'])
    expect(w.find('.child-bot').attributes('data-embedded')).toBe('true')
    expect(w.find('.child-app').exists()).toBe(false)
  })

  it('?tab=app 直达定向提醒页签，切换同步 URL', async () => {
    const { w, router } = await mountPage('?tab=app')
    expect(w.find('.child-app').exists()).toBe(true)
    expect(w.find('.child-bot').exists()).toBe(false)
    await pickTab(w, 'bot')
    expect(router.currentRoute.value.query.tab).toBe('bot')
    expect(w.find('.child-bot').exists()).toBe(true)
    await pickTab(w, 'app')
    expect(router.currentRoute.value.query.tab).toBe('app')
  })

  it('旧路由兼容：/content/wecom 与 /content/wecom-app 重定向到对应页签', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes })
    await router.push('/content/wecom')
    await router.isReady()
    expect(router.currentRoute.value.path).toBe('/content/notify')
    expect(router.currentRoute.value.query.tab).toBe('bot')

    await router.push('/content/wecom-app')
    expect(router.currentRoute.value.path).toBe('/content/notify')
    expect(router.currentRoute.value.query.tab).toBe('app')
  })

  it('两个子组件内嵌时隐藏自身标题栏，菜单只剩一个「消息通知」', () => {
    const bot = readFileSync(resolve(__dirname, 'WecomNotify.vue'), 'utf8')
    const app = readFileSync(resolve(__dirname, 'WecomApp.vue'), 'utf8')
    const shell = readFileSync(resolve(__dirname, 'NotifySettings.vue'), 'utf8')
    expect(bot).toContain('v-if="!props.embedded" class="page-bar"')
    expect(app).toContain('v-if="!props.embedded" class="page-bar"')
    expect(shell).toContain('<h3>消息通知</h3>')
    expect(shell).toContain('position: sticky;')

    const layout = readFileSync(resolve(__dirname, '../../layout/AdminLayout.vue'), 'utf8')
    const block = layout.slice(layout.indexOf('const allMenuGroups'), layout.indexOf('// 侧栏只放得下短名'))
    expect(block).toContain("path: '/content/notify'")
    expect(block).not.toContain("path: '/content/wecom'")
    expect(block).not.toContain("path: '/content/wecom-app'")
  })

  it('三通道投递状态展示失败原因与次数，点「去配置」直达对应页签；加载失败不阻断页签', async () => {
    vi.mocked(getNotifyHealth).mockResolvedValueOnce({
      companyId: 1,
      channels: [
        { channel: 'bot', label: '群机器人', tab: 'bot', configured: true, enabled: true,
          lastOkAt: null, lastError: '发送排队过长，请稍后重试', lastErrorAt: '2026-12-29T02:00:00Z',
          failCount: 2, lastSubject: '线索到点跟进' },
        { channel: 'directed_app', label: '定向提醒', tab: 'app', configured: false, enabled: false,
          lastOkAt: null, lastError: '', lastErrorAt: null, failCount: 0, lastSubject: '' },
        { channel: 'wx_subscribe', label: '微信订阅消息', tab: '', configured: true, enabled: true,
          lastOkAt: null, lastError: '模板字段配置有误', lastErrorAt: '2026-12-29T02:01:00Z',
          failCount: 1, lastSubject: '线索超时未联系' },
      ],
    })
    const { w } = await mountPage()
    expect(w.findAll('.health-item')).toHaveLength(3)
    expect(w.text()).toContain('【线索到点跟进】发送排队过长，请稍后重试（连续 2 次）')
    expect(w.text()).toContain('【线索超时未联系】模板字段配置有误')
    expect(w.text()).toContain('请在小程序补充授权')
    const configLinks = w.findAll('.health-link').filter((b) => b.text() === '去配置')
    await configLinks[1].trigger('click')
    expect(w.find('.child-app').exists()).toBe(true)

    vi.mocked(getNotifyHealth).mockRejectedValueOnce(new Error('后端暂时不可用'))
    const { w: w2 } = await mountPage()
    expect(w2.text()).toContain('投递状态暂不可用')
    expect(w2.find('.child-bot').exists()).toBe(true)
  })

  it('已配置的外部通道支持一键重测，复用现有测试接口并刷新状态；未配置不显示重测', async () => {
    const botConfigured = {
      companyId: 1,
      channels: [
        { channel: 'bot', label: '群机器人', tab: 'bot', configured: true, enabled: true,
          lastOkAt: null, lastError: '网络异常', lastErrorAt: '2026-12-29T02:00:00Z',
          failCount: 1, lastSubject: '线索到点跟进' },
        { channel: 'directed_app', label: '定向提醒', tab: 'app', configured: false, enabled: false,
          lastOkAt: null, lastError: '', lastErrorAt: null, failCount: 0, lastSubject: '' },
        { channel: 'wx_subscribe', label: '微信订阅消息', tab: '', configured: true, enabled: true,
          lastOkAt: null, lastError: '', lastErrorAt: null, failCount: 0, lastSubject: '' },
      ],
    }
    vi.mocked(getNotifyHealth)
      .mockResolvedValueOnce(botConfigured as any)
      .mockResolvedValueOnce({ companyId: 1, channels: [] })
    const { w } = await mountPage()
    const retestBtns = w.findAll('.health-link').filter((b) => b.text() === '重测')
    expect(retestBtns).toHaveLength(1)
    await retestBtns[0].trigger('click')
    await flushPromises()
    expect(testWecomBot).toHaveBeenCalledTimes(1)
    expect(testWecomApp).not.toHaveBeenCalled()
    expect(getNotifyHealth).toHaveBeenCalledTimes(2)

    vi.mocked(getNotifyHealth).mockResolvedValueOnce(botConfigured as any)
    vi.mocked(testWecomBot).mockRejectedValueOnce(new Error('发送失败：Webhook 地址无效'))
    const { w: w2 } = await mountPage()
    await w2.findAll('.health-link').filter((b) => b.text() === '重测')[0].trigger('click')
    await flushPromises()
    expect(w2.text()).toContain('群机器人重测失败：发送失败：Webhook 地址无效')
  })
})
