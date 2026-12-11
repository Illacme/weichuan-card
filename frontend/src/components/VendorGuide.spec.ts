import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import VendorGuide from './VendorGuide.vue'
import type { PlatformGuide } from '@/utils/storageGuides'

function guide(over: Partial<PlatformGuide> = {}): PlatformGuide {
  return {
    key: 'demo',
    label: '演示平台',
    summary: '一句话说明这家是什么。',
    when: '什么时候该选它。',
    links: [{ label: '产品文档', url: 'https://doc.example.com/' }],
    credential: '旧的连续说明文字。',
    ...over,
  }
}

async function open(w: ReturnType<typeof mount>) {
  await w.find('.vendor-guide-toggle').trigger('click')
}

describe('厂商配置小抄', () => {
  it('默认收起：展开前不渲染任何外链', () => {
    const w = mount(VendorGuide, { props: { guide: guide() } })
    expect(w.find('.vendor-guide-toggle').attributes('aria-expanded')).toBe('false')
    expect(w.findAll('a[href]')).toHaveLength(0)
    expect(w.find('.vendor-guide-body').exists()).toBe(false)
  })

  it('有步骤时按顺序渲染，每步带序号、直达链接与「填到哪」', async () => {
    const w = mount(VendorGuide, {
      props: {
        guide: guide({
          steps: [
            { action: '创建一个桶', url: 'https://a.example.com/', linkLabel: '去控制台', fill: '存储桶' },
            { action: '生成密钥', fill: 'AccessKey / SecretKey' },
            { action: '复制端点', url: 'https://b.example.com/' },
          ],
        }),
      },
    })
    await open(w)

    const steps = w.findAll('.guide-step')
    expect(steps).toHaveLength(3)
    // 序号必须从 1 连续到 3，不能靠列表默认样式
    expect(w.findAll('.guide-step-no').map((n) => n.text())).toEqual(['1', '2', '3'])

    // 第一步：动作 + 链接文字 + 填到哪
    expect(steps[0].text()).toContain('创建一个桶')
    expect(steps[0].text()).toContain('去控制台')
    expect(steps[0].text()).toContain('填「存储桶」')
    expect(steps[0].find('a').attributes('href')).toBe('https://a.example.com/')

    // 第二步没有链接，但有「填到哪」——不能因为没链接就整行消失
    expect(steps[1].find('a').exists()).toBe(false)
    expect(steps[1].text()).toContain('AccessKey / SecretKey')

    // 没写 linkLabel 时用兜底文字，不能渲染成空链接
    expect(steps[2].find('a').text()).toContain('去操作')
  })

  it('没有步骤时回退到连续说明，不显示空的有序列表', async () => {
    const w = mount(VendorGuide, { props: { guide: guide() } })
    await open(w)
    expect(w.findAll('.guide-step')).toHaveLength(0)
    expect(w.find('.guide-credential').text()).toContain('旧的连续说明文字')
  })

  it('步骤里的说明与官方入口链接都必须新窗口打开且带安全属性', async () => {
    const w = mount(VendorGuide, {
      props: {
        guide: guide({
          steps: [{ action: '做一件事', url: 'https://a.example.com/', fill: '某字段' }],
        }),
      },
    })
    await open(w)
    const links = w.findAll('a[href]')
    expect(links.length).toBeGreaterThanOrEqual(2) // 步骤链接 + 官方入口
    for (const a of links) {
      expect(a.attributes('target')).toBe('_blank')
      expect(a.attributes('rel')).toContain('noopener')
    }
  })

  it('展开状态由组件自己管：两个实例互不影响', async () => {
    // 以前父组件共用一个 ref，打开一个弹窗的小抄会顺带展开另一个。
    const a = mount(VendorGuide, { props: { guide: guide() } })
    const b = mount(VendorGuide, { props: { guide: guide() } })
    await open(a)
    expect(a.find('.vendor-guide-body').exists()).toBe(true)
    expect(b.find('.vendor-guide-body').exists()).toBe(false)
  })

  it('插槽内容只在展开后出现（S3 端点表跟着小抄一起收起）', async () => {
    const w = mount(VendorGuide, {
      props: { guide: guide() },
      slots: { default: '<table class="variant-table"><tbody><tr><td>厂商端点</td></tr></tbody></table>' },
    })
    expect(w.find('.variant-table').exists()).toBe(false)
    await open(w)
    expect(w.find('.variant-table').exists()).toBe(true)
  })
})
