import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ContactCell from './ContactCell.vue'

vi.mock('@/utils/contactActions', () => ({
  copyContact: vi.fn(async () => true),
  telHref: vi.fn((phone: string) => (/^1[3-9]\d{9}$/.test(phone) ? `tel:${phone}` : '')),
}))

import { copyContact, telHref } from '@/utils/contactActions'

const CopyStub = defineComponent({
  name: 'ElButton',
  props: ['icon', 'title', 'ariaLabel'],
  emits: ['click'],
  setup(props, { emit, slots }) {
    return () =>
      h(
        'button',
        {
          class: 'contact-btn-stub',
          title: props.title,
          'aria-label': props.ariaLabel,
          onClick: (e: MouseEvent) => emit('click', e),
        },
        slots.default?.()
      )
  },
})

const IconStub = defineComponent({ name: 'ElIcon', template: '<i class="el-icon-stub" />' })

function cell(props: Record<string, any> = {}) {
  return mount(ContactCell, {
    props,
    global: {
      stubs: {
        'el-button': CopyStub,
        'el-icon': IconStub,
      },
    },
  })
}

describe('ContactCell · 一键复制与拨号', () => {
  beforeEach(() => vi.clearAllMocks())

  it('渲染手机号并提供复制入口，点击时复制主号', async () => {
    const w = cell({ phone: '13900001111' })
    expect(w.text()).toContain('13900001111')
    const copy = w.find('button[aria-label="复制手机号"]')
    expect(copy.exists()).toBe(true)
    await copy.trigger('click')
    expect(copyContact).toHaveBeenCalledWith('13900001111', '手机号')
  })

  it('备用号单独可复制，标签与主号区分', async () => {
    const w = cell({ phone: '13900001111', secondary: '13800002222' })
    const copy2 = w.find('button[aria-label="复制备用手机号"]')
    expect(copy2.exists()).toBe(true)
    await copy2.trigger('click')
    expect(copyContact).toHaveBeenCalledWith('13800002222', '备用手机号')
  })

  it('空号码不露复制与拨号入口，只显示占位', () => {
    const w = cell({ phone: '', allowDial: true })
    expect(w.text()).toContain('—')
    expect(w.find('button').exists()).toBe(false)
    expect(w.find('a').exists()).toBe(false)
  })

  it('手机端且号码合法时露出 tel: 拨号链接', () => {
    const w = cell({ phone: '13900001111', allowDial: true })
    expect(telHref).toHaveBeenCalledWith('13900001111')
    expect(w.find('a.contact-dial').attributes('href')).toBe('tel:13900001111')
  })

  it('桌面端不露拨号链接，非法号码即使开了拨号也不生成链接', () => {
    expect(cell({ phone: '13900001111', allowDial: false }).find('a.contact-dial').exists()).toBe(false)
    const bad = cell({ phone: '12345', allowDial: true })
    expect(bad.find('a.contact-dial').exists()).toBe(false)
  })

  it('按钮点击阻止冒泡，避免触发表格行点击', async () => {
    const parent = defineComponent({
      components: { ContactCell },
      emits: ['rowclick'],
      template: '<div @click="$emit(\'rowclick\')"><ContactCell phone="13900001111" /></div>',
    })
    const w = mount(parent, { global: { stubs: { 'el-button': CopyStub, 'el-icon': IconStub } } })
    await w.find('button[aria-label="复制手机号"]').trigger('click')
    expect(w.emitted('rowclick')).toBeUndefined()
  })

  it('always 时按钮常显，默认 hover 弱化（不撑宽窄列）', () => {
    expect(cell({ phone: '13900001111' }).find('.contact-cell-hover').exists()).toBe(true)
    expect(cell({ phone: '13900001111', always: true }).find('.contact-cell-hover').exists()).toBe(false)
  })
})
