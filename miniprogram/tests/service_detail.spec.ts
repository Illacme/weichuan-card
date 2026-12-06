// 业务服务详情页：与项目详情同构，但正文取自 content 字段、空态文案与默认分享标题不同。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installPageCapture, capturedPage, makeInstance, installWx, flush } from './helpers/harness'
import { trackPayload } from './helpers/trackPayload'

// WXML 不在 Vitest 的编译范围里，只能做源码级守门：
// 「不显示」时若 meta 行仍渲染，空 view 的 16rpx 下内边距会在标题与正文间留白。
const WXML = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../pages/service/detail/detail.wxml'
)

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
  companyId: 0,
}))

vi.mock('../utils/request', () => ({
  request: mocks.request,
  assetUrl: (u: string) =>
    u ? (/^https?:\/\//i.test(u) ? u : `https://cdn.test${u.startsWith('/') ? '' : '/'}${u}`) : '',
  apiBaseUrl: () => 'https://api.test',
}))
vi.mock('../utils/tenant', () => ({
  getCompanyId: () => mocks.companyId,
  bindCompanyFromScene: vi.fn(),
}))

let wxStub: any

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  wxStub = installWx().wx
  mocks.request.mockClear()
  mocks.companyId = 0
})

async function page(query: any = {}) {
  await import('../pages/service/detail/detail')
  const p = makeInstance(capturedPage())
  p.onLoad(query)
  await flush()
  return p
}

const service = (extra: any = {}) => ({
  id: 3,
  title: '中央空调维保',
  content: '<p>季度保养</p>',
  updatedAt: '2026-10-16T15:34:12',
  ...extra,
})

describe('service/detail 页', () => {
  it('onLoad 解析 id / staffId 并按 id 拉详情', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: service() })
    const p = await page({ id: '3', staffId: '42' })

    expect(p.data.id).toBe(3)
    expect(p.data.staffId).toBe(42)
    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/services/3')
  })

  it('正文取自 content 字段并解析为片段', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: service() })
    const p = await page({ id: '3' })

    expect(p.data.service.title).toBe('中央空调维保')
    expect(p.data.segments).toEqual([{ type: 'html', content: '<p>季度保养</p>' }])
  })

  it('content 为空：片段为空数组（不产出 [undefined]）', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: service({ content: '' }) })
    const p = await page({ id: '3' })

    expect(p.data.segments).toEqual([])
  })

  // 真机「图片显示成文件名」：富文本 img src 是相对路径，端上必须过 assetUrl
  it('正文图片的 src 拼成绝对 URL（mock 里裸名/相对路径都带 cdn 前缀）', async () => {
    mocks.request.mockResolvedValueOnce({
      code: 0,
      data: service({ content: '<p><img src="/uploads/t/5/a.jpg"></p>' }),
    })
    const p = await page({ id: '3' })

    expect(p.data.segments[0].content).toContain('src="https://cdn.test/uploads/t/5/a.jpg"')
    expect(p.data.segments[0].content).not.toContain('src="/uploads/')
  })

  // 默认档位 date：服务时间与案例分开配置，但缺省值相同
  it('更新时间按默认档位格式化为日期（不含 T 与秒）', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: service() })
    const p = await page({ id: '3' })

    expect(p.data.updatedAtText).toBe('2026-10-16')
  })

  it('timeMode=minute：显示到分', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: service({ timeMode: 'minute' }) })
    const p = await page({ id: '3' })

    expect(p.data.updatedAtText).toBe('2026-10-16 15:34')
  })

  it('timeMode=hidden：留空，不显示「—」占位', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: service({ timeMode: 'hidden' }) })
    const p = await page({ id: '3' })

    expect(p.data.updatedAtText).toBe('')
  })

  // 数据为空串还不够：meta 行本身也必须不渲染，否则 padding-bottom 留下空白
  it('不显示时间时 meta 整行不渲染（源码级守门）', () => {
    const wxml = readFileSync(WXML, 'utf-8')
    expect(wxml).toContain('<view class="meta" wx:if="{{updatedAtText}}">')
  })

  it('服务不存在：提示并结束加载', async () => {
    mocks.request.mockResolvedValueOnce({ code: 1 })
    const p = await page({ id: '3' })

    expect(wxStub.showToast).toHaveBeenCalledWith({ title: '服务不存在', icon: 'none' })
    expect(p.data.service).toBeNull()
    expect(p.data.loading).toBe(false)
  })

  it('请求异常：error 置位且 loading 落下', async () => {
    mocks.request.mockRejectedValueOnce(new Error('offline'))
    const p = await page({ id: '3' })

    expect(p.data.error).toBe(true)
    expect(p.data.loading).toBe(false)
  })

  it('分享：标题用服务名，路径回带 id / staffId / companyId', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: service() })
    mocks.companyId = 5
    const p = await page({ id: '3', staffId: '42' })

    const share = p.onShareAppMessage()

    expect(share.title).toBe('中央空调维保')
    expect(share.path).toBe('/pages/service/detail/detail?id=3&staffId=42&companyId=5')
  })

  it('详情未加载时分享用默认标题「业务服务」', async () => {
    mocks.request.mockRejectedValueOnce(new Error('offline'))
    const p = await page({ id: '3' })

    expect(p.onShareAppMessage().title).toBe('业务服务')
  })

  // ---- 内容浏览埋点（后台「内容浏览 TOP 榜」的数据源） ----

  // 同案例详情口径：加载成功才计浏览，失败/不存在不计
  it('详情加载成功后上报 service_view（targetId=服务 id）', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: service() })
    const p = await page({ id: '3', staffId: '42' })

    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(1)
    expect(trackPayload(tracks[0][2])).toEqual({ staffId: 42, eventType: 'service_view', targetId: 3 })
  })

  it('服务不存在：不上报 service_view', async () => {
    mocks.request.mockResolvedValueOnce({ code: 1, msg: 'not found' })
    await page({ id: '3', staffId: '42' })

    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(0)
  })

  it('分享服务：上报 share（targetId=服务 id）', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: service() })
    const p = await page({ id: '3', staffId: '42' })

    p.onShareAppMessage()

    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(2) // 加载时的 service_view + 分享时的 share
    expect(trackPayload(tracks[1][2])).toEqual({ staffId: 42, eventType: 'share', targetId: 3 })
  })
})
