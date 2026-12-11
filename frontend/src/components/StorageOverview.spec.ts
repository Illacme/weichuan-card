import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import StorageOverview from './StorageOverview.vue'
import { elStubs, flush } from '@/test/elStubs'

const localProfile = { driver: 'local' } as any
const cloudProfile = { driver: 'oss' } as any
const cloudDelivery = { provider: 'aliyun' } as any
const noCdn = { provider: 'none' } as any

function mountPage(props = {}) {
  return mount(StorageOverview, { props, global: { stubs: elStubs } })
}

/** 展开按需帮助区；默认收起是设计的一部分，所以每次都要显式点开 */
async function openHelp(w: ReturnType<typeof mountPage>) {
  await w.find('.ov-toggle').trigger('click')
  await flush()
}

describe('存储总览页', () => {
  it('默认只给一句结论：文件存在本地磁盘、CDN 未启用', async () => {
    const w = mountPage({ platformProfile: localProfile, platformDelivery: noCdn, globalBinding: null })
    await flush()
    const text = w.text()
    expect(text).toContain('文件存在服务器本地磁盘，CDN 未启用')
    // 默认配置要让人放心：不接云也能用
    expect(text).toContain('不接任何云账号也能正常使用')
    expect(text).toContain('不接云也能正常使用')
    // 接手的人不该先看到 driver / provider 这类字段名
    expect(text).not.toContain('platform_primary')
    expect(text).not.toContain('tenant_id')
  })

  it('默认视图不铺外链、不铺流程：第一屏只有一个动作', async () => {
    const w = mountPage({ platformProfile: localProfile, platformDelivery: noCdn })
    await flush()
    // 这是「简化」的核心守门：39 个官方链接曾经全铺在首页，等于把手册摊在门口
    expect(w.findAll('a[href]')).toHaveLength(0)
    expect(w.findAll('.ov-step')).toHaveLength(0)
    // 帮助区整块不渲染（不是渲染后隐藏）：连章节标题都不该出现在 DOM 里
    expect(w.find('.ov-help').exists()).toBe(false)
    expect(w.findAll('.ov-help-section')).toHaveLength(0)
    // 动作按钮只有一个：默认本地时是「我要接入云平台」
    const actions = w.findAll('button.el-button')
    expect(actions).toHaveLength(1)
    expect(actions[0].text()).toBe('我要接入云平台')
  })

  it('画出三层架构，CDN 关闭时标明它是可选的', async () => {
    const w = mountPage({ platformProfile: localProfile, platformDelivery: noCdn })
    await flush()
    const text = w.text()
    expect(w.findAll('.ov-node')).toHaveLength(3)
    expect(text).toContain('访客')
    expect(text).toContain('CDN · 可选')
    expect(text).toContain('存储 · 必有')
    expect(text).toContain('服务器本地磁盘')
  })

  it('接入云平台后结论如实改写，动作换成「管理文件存储」', async () => {
    const w = mountPage({
      platformProfile: cloudProfile,
      platformDelivery: cloudDelivery,
      globalBinding: { storageProfileId: 3 } as any,
    })
    await flush()
    const text = w.text()
    expect(text).toContain('文件存在阿里云 OSS，CDN 阿里云 CDN')
    expect(text).not.toContain('不接任何云账号也能正常使用')
    expect(w.find('button.el-button').text()).toBe('管理文件存储')
  })

  it('帮助区默认收起，点开才出现五步流程且每步能跳页签', async () => {
    const w = mountPage({ platformProfile: localProfile, platformDelivery: noCdn })
    await flush()
    expect(w.find('.ov-toggle').attributes('aria-expanded')).toBe('false')
    expect(w.find('.ov-toggle').text()).toContain('展开帮助')

    await openHelp(w)
    expect(w.find('.ov-toggle').attributes('aria-expanded')).toBe('true')
    expect(w.findAll('.ov-step')).toHaveLength(5)
    expect(w.text()).toContain('先看清楚现在存哪')
    expect(w.text()).toContain('需要更大容量时，新建文件存储')
    expect(w.text()).toContain('把老文件搬到新桶')
    expect(w.text()).toContain('切换生效')

    const links = w.findAll('.ov-step-link')
    await links[1].trigger('click')
    expect(w.emitted('goto')?.[0]).toEqual(['storage'])
    await links[3].trigger('click')
    expect(w.emitted('goto')?.[1]).toEqual(['migration'])
  })

  it('帮助区里给全第三方平台官方入口，新窗口打开且带安全属性', async () => {
    const w = mountPage({ platformProfile: localProfile, platformDelivery: noCdn })
    await flush()
    await openHelp(w)
    const links = w.findAll('a[href]')
    expect(links.length).toBeGreaterThanOrEqual(20)
    const urls = links.map((a) => a.attributes('href') || '')
    expect(urls.some((u) => u.includes('oss.console.aliyun.com'))).toBe(true)
    expect(urls.some((u) => u.includes('ram.console.aliyun.com'))).toBe(true)
    expect(urls.some((u) => u.includes('console.cloud.tencent.com/cos'))).toBe(true)
    expect(urls.some((u) => u.includes('dash.cloudflare.com/profile/api-tokens'))).toBe(true)
    expect(urls.some((u) => u.includes('console.aws.amazon.com/cloudfront'))).toBe(true)
    expect(urls.some((u) => u.includes('portal.qiniu.com/user/key'))).toBe(true)
    expect(urls.some((u) => u.includes('console.huaweicloud.com/obs'))).toBe(true)
    for (const a of links) {
      expect(a.attributes('target')).toBe('_blank')
      expect(a.attributes('rel')).toContain('noopener')
    }
  })

  it('帮助区里带名词解释与 S3 端点示例，术语和填法不用猜', async () => {
    const w = mountPage({ platformProfile: localProfile, platformDelivery: noCdn })
    await flush()
    await openHelp(w)
    const text = w.text()
    for (const term of ['文件对象', '文件存储', 'CDN 分发', '绑定', '迁移任务', '备份存储', '自检']) {
      expect(text).toContain(term)
    }
    expect(text).toContain('s3.ap-northeast-1.amazonaws.com')
    expect(text).toContain('不带')
  })

  it('总览必须回答「有没有企业单独指定」，不能把 globalBinding 当摆设', async () => {
    // 只看主存储会让人以为全站都在一个桶里；例外情况必须写出来。
    const noException = mountPage({
      platformProfile: cloudProfile, platformDelivery: cloudDelivery,
      globalBinding: { storageProfileId: 1 }, companyBindingCount: 0,
    })
    await flush()
    expect(noException.text()).toContain('全部企业都用全局默认那套')

    const withException = mountPage({
      platformProfile: cloudProfile, platformDelivery: cloudDelivery,
      globalBinding: { storageProfileId: 1 }, companyBindingCount: 3,
    })
    await flush()
    expect(withException.text()).toContain('另有 3 家企业单独指定')

    // 没设全局默认时也不能沉默：要说清默认落点是主存储。
    const noGlobal = mountPage({
      platformProfile: cloudProfile, platformDelivery: cloudDelivery,
      globalBinding: null, companyBindingCount: 2,
    })
    await flush()
    expect(noGlobal.text()).toContain('还没设置全局默认')
    expect(noGlobal.text()).toContain('2 家企业单独指定')
  })

  it('示意图是横向排布，箭头就不能写成竖向下指', async () => {
    // ov-flow 是 display:flex 横排；写「↓」会让人以为节点是上下堆叠的。
    const w = mountPage({ platformProfile: localProfile, platformDelivery: noCdn })
    await flush()
    const arrows = w.findAll('.ov-arrow').map((a) => a.text())
    expect(arrows).toEqual(['请求 →', '回源 →'])
  })

  // 「图片打不开」时第一个要问的是「访客拿到的地址以什么开头」。
  // 判定必须与后端 Resolver.OriginFor 一致：云驱动 + 公开读 + 合法公开域名，
  // 三者缺一就走平台统一入口。baseUrl 是写入侧剥键用的，不在这里出现。
  it('直接回答访客拿到的地址以什么域名开头', async () => {
    // 三者齐备：显示客户域名，且尾斜杠被去掉，不会拼出 //uploads
    const withCdn = mountPage({
      platformProfile: { driver: 'oss', publicRead: true, baseUrl: 'https://oss.example.com/' } as any,
      platformDelivery: { provider: 'aliyun', domain: 'https://cdn.example.com/' } as any,
    })
    await flush()
    expect(withCdn.text()).toContain('https://cdn.example.com')
    expect(withCdn.text()).not.toContain('oss.example.com')

    // 只有访问基址、没配公开域名：同源。上一版这里错误地显示了基址，
    // 但 baseUrl 只参与写入剥键，后端 OriginFor 会回平台入口。
    const withBase = mountPage({
      platformProfile: { driver: 'oss', publicRead: true, baseUrl: 'https://oss.example.com/' } as any,
      platformDelivery: noCdn,
    })
    await flush()
    expect(withBase.text()).toContain('与后台同域名')
    expect(withBase.text()).not.toContain('oss.example.com')

    // 全空：如实说同源相对路径，而不是留白让人以为没配置好
    const none = mountPage({ platformProfile: localProfile, platformDelivery: noCdn })
    await flush()
    expect(none.text()).toContain('与后台同域名')
    expect(none.text()).toContain('/uploads/')
  })

  it('私有桶与本地盘即使配了 CDN 域名也走同源，不会显示访客访问不到的地址', async () => {
    // 私有桶：后端 OriginFor 显式回平台入口，读侧只是多一跳签名 302；
    // DynamicCDN 也拒绝对私有桶刷新。界面不能和这两处矛盾。
    const privateBucket = mountPage({
      platformProfile: { driver: 'oss', publicRead: false, baseUrl: 'https://oss.example.com' } as any,
      platformDelivery: { provider: 'aliyun', domain: 'https://cdn.example.com' } as any,
    })
    await flush()
    expect(privateBucket.text()).toContain('与后台同域名')
    expect(privateBucket.text()).not.toContain('cdn.example.com')

    // 本地盘连桶都没有，域名更是回源不到
    const localWithCdn = mountPage({
      platformProfile: { driver: 'local', publicRead: true, baseUrl: '/uploads' } as any,
      platformDelivery: { provider: 'aliyun', domain: 'https://cdn.example.com' } as any,
    })
    await flush()
    expect(localWithCdn.text()).toContain('与后台同域名')
    expect(localWithCdn.text()).not.toContain('cdn.example.com')
  })

  it('公开域名带路径时不当作访客地址（后端 ValidatePublicOrigin 只收纯 origin）', async () => {
    const w = mountPage({
      platformProfile: { driver: 'oss', publicRead: true } as any,
      platformDelivery: { provider: 'aliyun', domain: 'https://cdn.example.com/prefix' } as any,
    })
    await flush()
    expect(w.text()).toContain('与后台同域名')
    expect(w.text()).not.toContain('cdn.example.com')
  })

  it('名词解释说清「访问基址」与「公开域名」作用在不同侧，不是谁盖过谁', async () => {
    const w = mountPage({ platformProfile: localProfile, platformDelivery: noCdn })
    await flush()
    await openHelp(w)
    const text = w.text()
    expect(text).toContain('访问基址')
    expect(text).toContain('公开域名')
    // 上一版写「公开域名盖过访问基址」是错的：两者一个管写入剥键、一个管出参
    expect(text).toContain('剥成对象键')
    expect(text).toContain('不决定后台展示给访客的地址')
    expect(text).toContain('私有桶')
    expect(text).not.toContain('盖过访问基址')
  })
})
