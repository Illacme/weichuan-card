// 项目案例详情页：相册预览 + 富文本（含视频号片段）+ 分享回带名片链。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installPageCapture, capturedPage, makeInstance, installWx, flush } from './helpers/harness'
import { trackPayload } from './helpers/trackPayload'

// WXML / WXSS 不在 Vitest 的编译范围里，只能做源码级守门：
// 分类名与时间都为空时若 meta 行仍渲染，16rpx 下内边距会留下空白。
const WXML = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../pages/project/detail/detail.wxml'
)
const WXSS = resolve(dirname(fileURLToPath(import.meta.url)), '../app.wxss')
const TS = resolve(dirname(fileURLToPath(import.meta.url)), '../pages/project/detail/detail.ts')

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
  companyId: 0,
}))

vi.mock('../utils/request', () => ({
  request: mocks.request,
  // 必须与真实现同语义：已是 http(s) 的原样返回（云存储返回绝对 CDN URL），
  // 无条件拼前缀会让「绝对 URL 被二次拼接」这个真实缺陷在测试里看不见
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
  await import('../pages/project/detail/detail')
  const p = makeInstance(capturedPage())
  p.onLoad(query)
  await flush()
  return p
}

const detail = (extra: any = {}) => ({
  id: 7,
  name: '厂房配电改造',
  cover: '/uploads/cover7.jpg',
  album: ['/uploads/a1.jpg', 'https://cdn.other/a2.jpg'],
  detail: '<p>正文</p><wx-video feed-id="f1"></wx-video>',
  updatedAt: '2026-10-16T15:34:12',
  ...extra,
})

describe('project/detail 页', () => {
  it('onLoad 解析 id / staffId', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail() })
    const p = await page({ id: '7', staffId: '42' })

    expect(p.data.id).toBe(7)
    expect(p.data.staffId).toBe(42)
    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/projects/7')
  })

  // <image> 与 previewImage 都只认绝对 URL：漏拼就是整页裂图
  it('封面与相册都拼成绝对 URL（已是绝对的原样保留）', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail() })
    const p = await page({ id: '7' })

    expect(p.data.project.cover).toBe('https://cdn.test/uploads/cover7.jpg')
    expect(p.data.project.album).toEqual([
      'https://cdn.test/uploads/a1.jpg',
      'https://cdn.other/a2.jpg',
    ])
  })

  it('正文按 parseRich 切成 html / 视频片段', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail() })
    const p = await page({ id: '7' })

    expect(p.data.segments).toEqual([
      { type: 'html', content: '<p>正文</p>' },
      {
        type: 'video',
        content: 'f1',
        feedId: 'f1',
        feedToken: '',
        channelId: '',
        // 存量内容没有 play-mode 属性，归一为 embed（原位内嵌，与升级前一致）
        playMode: 'embed',
        videoType: 'channels',
        vid: '',
        src: '',
      },
    ])
  })

  // 后端给 RFC3339，直接绑会把 T 和时区后缀显示出来。
  // 默认档位是 date：后端不下发 timeMode（老接口 / 未配置）时只显示日期。
  it('更新时间按默认档位格式化为日期（不含 T 与秒）', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail() })
    const p = await page({ id: '7' })

    expect(p.data.updatedAtText).toBe('2026-10-16')
  })

  it('timeMode=minute：显示到分', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail({ timeMode: 'minute' }) })
    const p = await page({ id: '7' })

    expect(p.data.updatedAtText).toBe('2026-10-16 15:34')
  })

  // 后台把案例时间关掉：wxml 用 wx:if 整行隐藏，所以这里必须是空串而不是「—」
  it('timeMode=hidden：留空，不显示「—」占位', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail({ timeMode: 'hidden' }) })
    const p = await page({ id: '7' })

    expect(p.data.updatedAtText).toBe('')
  })

  // 数据为空串还不够：分类名与时间都为空时，meta 行本身也必须不渲染
  it('分类名与时间都为空时 meta 整行不渲染（源码级守门）', () => {
    const wxml = readFileSync(WXML, 'utf-8')
    expect(wxml).toContain(
      '<view class="meta" wx:if="{{project.categoryName || updatedAtText}}">'
    )
  })

  // ---- 面包屑（设计文档 §2.2：categoryName → 面包屑/返回） ----

  it('面包屑在封面图之前，两级分别是「经典业绩」与分类名（源码级守门）', () => {
    const wxml = readFileSync(WXML, 'utf-8')
    const crumb = wxml.indexOf('<view class="crumb"')
    const banner = wxml.indexOf('<image class="banner"')
    expect(crumb).toBeGreaterThan(-1)
    expect(banner).toBeGreaterThan(-1)
    expect(crumb).toBeLessThan(banner)
    const crumbBlock = wxml.slice(crumb, banner)
    expect(crumbBlock).toContain('>经典业绩</view>')
    expect(crumbBlock).toContain('>{{project.categoryName}}</view>')
  })

  it('面包屑两级都可点回列表页，且各有按压反馈（源码级守门）', () => {
    const wxml = readFileSync(WXML, 'utf-8')
    const crumbBlock = wxml.slice(wxml.indexOf('<view class="crumb"'), wxml.indexOf('<image class="banner"'))
    const home = crumbBlock.slice(crumbBlock.indexOf('class="crumb-home"'), crumbBlock.indexOf('class="crumb-sep"'))
    const cur = crumbBlock.slice(crumbBlock.indexOf('class="crumb-cur"'))
    expect(home, '经典业绩必须可点').toContain('bindtap="goAllCases"')
    expect(home).toContain('hover-class="crumb-hover"')
    expect(cur, '分类名必须可点').toContain('bindtap="goCategory"')
    expect(cur).toContain('hover-class="crumb-hover"')
  })

  it('面包屑最左侧是首页图标，可点回名片首页（源码级守门）', () => {
    const wxml = readFileSync(WXML, 'utf-8')
    const crumbBlock = wxml.slice(wxml.indexOf('<view class="crumb"'), wxml.indexOf('<image class="banner"'))
    const homeLabel = crumbBlock.indexOf('class="crumb-home"')
    const icon = crumbBlock.slice(crumbBlock.indexOf('class="crumb-home-icon"'), homeLabel)
    expect(icon, '首页图标必须可点').toContain('bindtap="goHome"')
    expect(icon).toContain('hover-class="crumb-hover"')
    expect(icon).toContain('aria-label="返回名片首页"')
    expect(icon, '图标里必须有纯 CSS 房子').toContain('class="crumb-house"')
    expect(crumbBlock.indexOf('crumb-home-icon'), '图标必须在「经典业绩」之前').toBeLessThan(homeLabel)
  })

  it('面包屑两级跳转都带 categoryId 与 staffId，口径与首页一致', () => {
    const ts = readFileSync(TS, 'utf-8')
    // 经典业绩 → 全部（categoryId=0）；分类 → 本分类（project.categoryId）
    expect(ts).toMatch(/goAllCases\(\)\s*\{[\s\S]*?\/pages\/project\/list\/list\?categoryId=0/)
    expect(ts).toMatch(/goCategory\(\)\s*\{[\s\S]*?categoryId=' \+ cid/)
    // 两处都要透传 staffId，否则回列表后丢失分享链
    const both = ts.match(/go(?:AllCases|Category)\(\)\s*\{[\s\S]*?\n  \}/g) || []
    expect(both.length, '两个跳转方法都要读得到').toBeGreaterThanOrEqual(2)
    for (const fn of both) expect(fn, '跳转必须透传 staffId').toContain('staffId')
  })

  it('首页图标走 reLaunch 回名片首页并回带 staffId / companyId（源码级守门）', () => {
    const ts = readFileSync(TS, 'utf-8')
    const fn = ts.slice(ts.indexOf('goHome() {'), ts.indexOf('goAllCases() {'))
    expect(fn).toContain('wx.reLaunch')
    expect(fn).toContain("'/pages/index/index'")
    expect(fn).toContain('staffId')
    expect(fn).toContain('getCompanyId()')
    expect(fn).toContain('companyId')
  })

  it('点「经典业绩」进全部案例列表，透传 staffId', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail({ categoryId: 12, categoryName: '居民住宅' }) })
    const p = await page({ id: '7', staffId: '42' })

    p.goAllCases()
    expect(wxStub.navigateTo).toHaveBeenCalledWith({
      url: '/pages/project/list/list?categoryId=0&staffId=42',
    })
  })

  it('点分类名进本分类列表（带 categoryId），透传 staffId', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail({ categoryId: 12, categoryName: '居民住宅' }) })
    const p = await page({ id: '7', staffId: '42' })

    p.goCategory()
    expect(wxStub.navigateTo).toHaveBeenCalledWith({
      url: '/pages/project/list/list?categoryId=12&staffId=42',
    })
  })

  it('没有 staffId 时跳转不改出 staffId=0（与首页口径一致）', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail({ categoryId: 12, categoryName: '居民住宅' }) })
    const p = await page({ id: '7' })

    p.goAllCases()
    p.goCategory()
    expect(wxStub.navigateTo).toHaveBeenNthCalledWith(1, {
      url: '/pages/project/list/list?categoryId=0',
    })
    expect(wxStub.navigateTo).toHaveBeenNthCalledWith(2, {
      url: '/pages/project/list/list?categoryId=12',
    })
  })

  it('点首页图标 reLaunch 回名片首页，回带 staffId 与 companyId', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail({ categoryId: 12, categoryName: '居民住宅' }) })
    mocks.companyId = 9
    const p = await page({ id: '7', staffId: '42' })

    p.goHome()
    expect(wxStub.reLaunch).toHaveBeenCalledWith({
      url: '/pages/index/index?staffId=42&companyId=9',
    })
    expect(wxStub.navigateTo, '回首页不是回列表').not.toHaveBeenCalled()
  })

  it('没有 staffId / companyId 时首页图标不写出 0 参数', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail({ categoryId: 12, categoryName: '居民住宅' }) })
    const p = await page({ id: '7' })

    p.goHome()
    expect(wxStub.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' })
  })

  it('没有分类名时面包屑整行不渲染，不留「经典业绩 ›」半截路径', () => {
    const wxml = readFileSync(WXML, 'utf-8')
    expect(wxml).toContain('<view class="crumb" wx:if="{{project.categoryName}}">')
  })

  it('面包屑是满宽路径条，与满屏封面图边界对齐（源码级守门）', () => {
    const wxss = readFileSync(WXSS, 'utf-8')
    expect(wxss).toMatch(/\.detail \.banner \{[^}]*width:\s*100%[^}]*height:\s*auto/)
    expect(wxss).not.toMatch(/\.detail \.banner \{[^}]*height:\s*300rpx/)
    expect(wxss).not.toMatch(/\.detail \.banner \{[^}]*height:\s*360rpx/)
    const block = wxss.slice(wxss.indexOf('.detail .crumb {'), wxss.indexOf('.detail .banner {'))
    expect(block).toContain('var(--wc-primary-soft)')
    expect(block).toContain('var(--wc-primary-border)')
    expect(block).toContain('.detail .crumb-cur')
    expect(block).toContain('var(--wc-primary)')
    // 满宽贴合：无左右 margin / 圆角 / 竖色条，主题浅色带 + 下分隔线收边
    const crumbRule = block.slice(block.indexOf('.detail .crumb {'), block.indexOf('}'))
    expect(crumbRule).toMatch(/margin:\s*0\s*;/)
    expect(crumbRule).not.toMatch(/margin:\s*16rpx/)
    expect(crumbRule).not.toMatch(/border-radius/)
    expect(crumbRule).not.toMatch(/border-left/)
    expect(crumbRule).toMatch(/border-bottom:\s*1rpx solid var\(--wc-primary-border\)/)
    expect(crumbRule).toMatch(/padding:\s*12rpx 16rpx/)
    expect(crumbRule).not.toMatch(/padding:\s*12rpx 24rpx/)
    // 首级仍突出，两级都有按压反馈
    expect(block).toMatch(/\.detail \.crumb-home \{[^}]*font-size:\s*30rpx[^}]*font-weight:\s*700/)
    expect(block).toContain('.detail .crumb-hover')
  })

  // 真机截图：封面是一张宽幅建筑照片，aspectFill + 固定 300rpx 把上下切掉，
  // 用户只看到「半栋楼」。完整显示 = widthFix 按原图比例算高，内联 height:auto
  // 盖掉全局固定高度（不写 !important，否则连运行时算出的高度一起压掉）。
  // 相册缩略图仍用 aspectFill 裁成等宽宫格，别一起改。
  it('封面图按原图比例完整显示，不用 aspectFill 裁掉上下', () => {
    const wxml = readFileSync(WXML, 'utf-8')
    const tags = wxml.match(/<image\b[^>]*>/g) || []
    const banner = tags.find((tag) => tag.includes('class="banner"'))
    expect(banner, '量尺自检：必须找到封面图节点').toBeDefined()
    expect(banner).toContain('mode="widthFix"')
    expect(banner).not.toContain('aspectFill')
    expect(banner).toContain('style="height:auto"')
    expect(banner).not.toContain('!important')

    const album = tags.filter((tag) => tag.includes('class="album-img"'))
    expect(album.length, '量尺自检：必须找到相册图节点').toBeGreaterThan(0)
    for (const tag of album) expect(tag).toContain('mode="aspectFill"')
  })

  it('首页图标是主题色方块 + 白色线稿房子（源码级守门）', () => {
    const wxss = readFileSync(WXSS, 'utf-8')
    const icon = wxss.slice(wxss.indexOf('.detail .crumb-home-icon {'), wxss.indexOf('.detail .crumb-home {'))
    expect(icon).toMatch(/\.detail \.crumb-home-icon \{[^}]*background:\s*var\(--wc-primary\)/)
    expect(icon).toMatch(/\.detail \.crumb-home-icon \{[^}]*border-radius/)
    expect(icon).toMatch(/\.detail \.crumb-house \{[^}]*border:\s*2rpx solid #fff/)
    expect(icon).toMatch(/\.detail \.crumb-house::before \{[^}]*transform:\s*rotate\(45deg\)/)
  })

  // 真机「图片显示成文件名」：富文本 img src 是相对路径/裸文件名，端上必须过 assetUrl
  it('正文图片的 src 拼成绝对 URL', async () => {
    mocks.request.mockResolvedValueOnce({
      code: 0,
      data: detail({ detail: '<p><img src="d9733cf6d444ab90fe59053f22154919.jpg"></p>' }),
    })
    const p = await page({ id: '7' })

    expect(p.data.segments[0].content).toContain('src="https://cdn.test/d9733cf6d444ab90fe59053f22154919.jpg"')
    expect(p.data.segments[0].content).not.toContain('src="d9733cf')
  })

  it('没有 updatedAt 时留空，不显示「—」占位', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail({ updatedAt: '' }) })
    const p = await page({ id: '7' })

    expect(p.data.updatedAtText).toBe('')
  })

  // 已下架/被删：要明确告诉用户，而不是给一个空页面
  it('接口无 data（案例不存在）：提示并结束加载，project 保持 null', async () => {
    mocks.request.mockResolvedValueOnce({ code: 1, msg: 'not found' })
    const p = await page({ id: '7' })

    expect(wxStub.showToast).toHaveBeenCalledWith({
      title: '案例不存在或已下架',
      icon: 'none',
    })
    expect(p.data.project).toBeNull()
    expect(p.data.loading).toBe(false)
    expect(wxStub.showToast.mock.calls[0][0].title).not.toBe('not found')
  })

  it('请求异常：error 置位且 loading 落下', async () => {
    mocks.request.mockRejectedValueOnce(new Error('offline'))
    const p = await page({ id: '7' })

    expect(p.data.error).toBe(true)
    expect(p.data.loading).toBe(false)
  })

  it('预览相册：urls 传整册、current 传被点的那张', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail() })
    const p = await page({ id: '7' })

    p.preview({ currentTarget: { dataset: { url: 'https://cdn.test/uploads/a1.jpg' } } })

    expect(wxStub.previewImage).toHaveBeenCalledWith({
      urls: ['https://cdn.test/uploads/a1.jpg', 'https://cdn.other/a2.jpg'],
      current: 'https://cdn.test/uploads/a1.jpg',
    })
  })

  it('没有相册时点图不调预览（不把空数组丢给微信）', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail({ album: null }) })
    const p = await page({ id: '7' })

    p.preview({ currentTarget: { dataset: { url: '' } } })

    // 空列表调 previewImage 只会让微信打一条告警，用户看不到任何东西——
    // 干脆不调（见 detail.ts preview 的早退分支）
    expect(wxStub.previewImage).not.toHaveBeenCalled()
  })

  it('相册里有图挂了：预览列表剔掉坏图，点坏图本身不弹预览', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail() })
    const p = await page({ id: '7' })
    // 模拟第 2 张加载失败（binderror → onImgFail 记下失败的 URL）
    p.onImgFail({
      currentTarget: {
        dataset: { fail: 'albumFail', idx: 1, src: 'https://cdn.other/a2.jpg' },
      },
    })

    p.preview({ currentTarget: { dataset: { url: 'https://cdn.test/uploads/a1.jpg' } } })
    expect(wxStub.previewImage).toHaveBeenLastCalledWith({
      urls: ['https://cdn.test/uploads/a1.jpg'],
      current: 'https://cdn.test/uploads/a1.jpg',
    })

    // 点坏图：current 不在可用列表里，不弹（否则打开就是同一张裂图）
    p.preview({ currentTarget: { dataset: { url: 'https://cdn.other/a2.jpg' } } })
    expect(wxStub.previewImage).toHaveBeenCalledTimes(1)
  })

  it('分享：标题用案例名，路径回带 id / staffId / companyId', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail() })
    mocks.companyId = 5
    const p = await page({ id: '7', staffId: '42' })

    const share = p.onShareAppMessage()

    expect(share.title).toBe('厂房配电改造')
    expect(share.path).toBe('/pages/project/detail/detail?id=7&staffId=42&companyId=5')
  })

  // 独立版 companyId 恒为 0：不传，避免后端把 0 当成有效租户
  it('companyId 为 0 时不拼该参数', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail() })
    const p = await page({ id: '7' })

    const share = p.onShareAppMessage()

    expect(share.path).toBe('/pages/project/detail/detail?id=7')
  })

  // 详情还没加载完就点分享（微信允许）不能得到 undefined 标题
  it('详情未加载时分享用默认标题', async () => {
    mocks.request.mockRejectedValueOnce(new Error('offline'))
    const p = await page({ id: '7' })

    expect(p.onShareAppMessage().title).toBe('项目案例')
  })

  // ---- 内容浏览埋点（后台「内容浏览 TOP 榜」的数据源） ----

  // 加载成功才计一次浏览：失败/不存在不计，否则案例热度里混进
  // 根本没看到内容的误报——TOP 榜是运营调内容配比的依据，口径必须干净
  it('详情加载成功后上报 project_view（targetId=案例 id）', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail() })
    const p = await page({ id: '7', staffId: '42' })

    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(1)
    expect(trackPayload(tracks[0][2])).toEqual({ staffId: 42, eventType: 'project_view', targetId: 7 })
  })

  it('案例不存在：不上报 project_view', async () => {
    mocks.request.mockResolvedValueOnce({ code: 1, msg: 'not found' })
    await page({ id: '7', staffId: '42' })

    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(0)
  })

  it('请求异常：不上报 project_view', async () => {
    mocks.request.mockRejectedValueOnce(new Error('offline'))
    await page({ id: '7', staffId: '42' })

    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(0)
  })

  // 转发埋点 targetId=案例 id（转发不进 TOP 榜聚合，只在明细可查）。
  // 此时应有两条：加载时的 project_view + 分享时的 share
  it('分享案例：上报 share（targetId=案例 id）', async () => {
    mocks.request.mockResolvedValueOnce({ code: 0, data: detail() })
    const p = await page({ id: '7', staffId: '42' })

    p.onShareAppMessage()

    const tracks = mocks.request.mock.calls.filter((c) => c[1] === '/api/stat/track')
    expect(tracks).toHaveLength(2)
    expect(trackPayload(tracks[1][2])).toEqual({ staffId: 42, eventType: 'share', targetId: 7 })
  })
})
