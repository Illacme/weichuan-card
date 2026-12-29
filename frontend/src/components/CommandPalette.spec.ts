import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { beforeEach, describe, expect, it } from 'vitest'
import CommandPalette from './CommandPalette.vue'

const GROUPS = [
  {
    group: '数据统计',
    items: [
      { path: '/stats', title: '名片统计' },
      { path: '/leads', title: '访客线索' },
    ],
  },
  {
    group: '企业内容',
    items: [
      { path: '/content/mp-settings', title: '小程序设置' },
      { path: '/content/notify', title: '消息通知' },
    ],
  },
  {
    group: '平台管理',
    items: [{ path: '/platform/storage-profiles', title: '存储与分发' }],
  },
]

function palette(activePath = '/stats') {
  return mount(CommandPalette, { props: { groups: GROUPS, activePath }, attachTo: document.body })
}

async function press(w: ReturnType<typeof palette>, key: string, mods: Record<string, boolean> = {}) {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods })
  window.dispatchEvent(e)
  await nextTick()
  return e
}

describe('CommandPalette · 全局快捷跳转', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('Ctrl+K / ⌘K 打开并聚焦输入框，再按一次关闭', async () => {
    const w = palette()
    expect(w.find('.cmd-dialog').exists()).toBe(false)
    const e = await press(w, 'k', { ctrlKey: true })
    expect(e.defaultPrevented).toBe(true)
    expect(w.find('.cmd-dialog').exists()).toBe(true)
    expect(document.activeElement?.getAttribute('aria-label')).toBe('搜索菜单')
    await press(w, 'K', { metaKey: true })
    expect(w.find('.cmd-dialog').exists()).toBe(false)
    w.unmount()
  })

  it('只渲染传入的分组（权限过滤在上游 menuGroups，不另起一份路由表）', async () => {
    const w = mount(CommandPalette, {
      props: { groups: [GROUPS[0]], activePath: '/stats' },
      attachTo: document.body,
    })
    await press(w, 'k', { ctrlKey: true })
    expect(w.text()).toContain('访客线索')
    expect(w.text()).not.toContain('存储与分发')
    w.unmount()
  })

  it('空关键词展示全部分组与菜单说明，当前页有标记', async () => {
    const w = palette('/leads')
    await press(w, 'k', { ctrlKey: true })
    expect(w.findAll('.cmd-group').map((g) => g.text())).toEqual(['数据统计', '企业内容', '平台管理'])
    expect(w.findAll('.cmd-item')).toHaveLength(5)
    expect(w.findAll('.cmd-item')[1].text()).toContain('当前页')
    expect(w.findAll('.cmd-item')[1].attributes('aria-selected')).toBe('true')
    w.unmount()
  })

  it('按标题 / 分组 / 业务别名搜索（留资 → 线索、CDN → 存储、企微 → 通知）', async () => {
    const w = palette()
    await press(w, 'k', { ctrlKey: true })
    const input = w.find('input.cmd-input')

    for (const [keyword, expectText, excludeText] of [
      ['线索', '访客线索', '名片统计'],
      ['留资', '访客线索', '名片统计'],
      ['CDN', '存储与分发', '访客线索'],
      ['企微', '消息通知', '存储与分发'],
      ['平台管理', '存储与分发', '访客线索'],
    ] as const) {
      await input.setValue(keyword)
      expect(w.findAll('.cmd-item').map((i) => i.text()).join('|')).toContain(expectText)
      expect(w.findAll('.cmd-item').map((i) => i.text()).join('|')).not.toContain(excludeText)
    }
    await input.setValue('不存在的菜单')
    expect(w.find('.cmd-empty').exists()).toBe(true)
    w.unmount()
  })

  it('方向键切换选中项，回车跳转并关闭面板', async () => {
    const w = palette('/stats')
    await press(w, 'k', { ctrlKey: true })
    // 默认落在当前页 /stats，↓ 一次到 /leads
    await press(w, 'ArrowDown')
    expect(w.findAll('.cmd-item')[1].attributes('aria-selected')).toBe('true')
    await press(w, 'Enter')
    expect(w.emitted('navigate')).toEqual([['/leads']])
    expect(w.find('.cmd-dialog').exists()).toBe(false)
    w.unmount()
  })

  it('↑ 可回绕到最后一项，Esc 关闭并清空关键词', async () => {
    const w = palette('/stats')
    await press(w, 'k', { ctrlKey: true })
    await press(w, 'ArrowUp')
    expect(w.findAll('.cmd-item')[4].attributes('aria-selected')).toBe('true')
    await w.find('input.cmd-input').setValue('线索')
    await press(w, 'Escape')
    expect(w.find('.cmd-dialog').exists()).toBe(false)
    await press(w, 'k', { ctrlKey: true })
    expect((w.find('input.cmd-input').element as HTMLInputElement).value).toBe('')
    w.unmount()
  })

  it('点击结果项跳转；点遮罩只关面板不跳转', async () => {
    const w = palette()
    await press(w, 'k', { ctrlKey: true })
    await w.findAll('.cmd-item')[2].trigger('click')
    expect(w.emitted('navigate')).toEqual([['/content/mp-settings']])
    expect(w.find('.cmd-dialog').exists()).toBe(false)

    await press(w, 'k', { ctrlKey: true })
    await w.find('.cmd-overlay').trigger('click')
    expect(w.find('.cmd-dialog').exists()).toBe(false)
    expect(w.emitted('navigate')).toHaveLength(1)
    w.unmount()
  })
})
