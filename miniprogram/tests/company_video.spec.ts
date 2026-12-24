// company-video 组件：选档逻辑 + video_play 埋点（组件实例级去重）。
//
// 选档为什么值得钉：后台五档配置（none/channels/upload/url/tencent）与两种
// 视频号凭证的优先级一旦写反，表现是「配了却播不出来 / 拿错源播」，
// 而客户侧只会说「视频坏了」——选档是纯函数，最适合用测试固定语义。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
// 静态守门（txv-video 必须显式写 autoplay）要直接读 wxml
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackPayload } from './helpers/trackPayload'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
}))
vi.mock('../utils/request', () => ({
  request: mocks.request,
  assetUrl: (u: string) => u || '',
  apiBaseUrl: () => 'https://api.test',
}))

let captured: any = null
// requirePlugin 的返回值由各用例改写：默认给一个能 play() 的播放器上下文。
// 之所以要能改写——「取不到上下文」本身就是要测的分支（插件未声明 / 组件未渲染完）。
let requirePluginImpl: (name: string) => any = () => ({ getTxvContext: () => null })
let playSpy: any
// 画幅自适应要量 .cv-mp4 的实测宽度。用假的链式 selectorQuery 顶替 wx：
// 默认 360px（约等于 iPhone 上带左右内边距的卡片），置 null 模拟量不到。
let mp4BoxWidth: number | null = 360
let querySelectors: string[] = []
// 跳转播放的调用记录：wx.openChannelsActivity 收到什么参数、给了什么提示，
// 都只能从这里看——「点了没反应」的坏形态光看 mode 是发现不了的。
let openCalls: any[] = []
let toastCalls: any[] = []

beforeEach(() => {
  captured = null
  playSpy = vi.fn()
  requirePluginImpl = () => ({ getTxvContext: () => ({ play: playSpy }) })
  mp4BoxWidth = 360
  querySelectors = []
  openCalls = []
  toastCalls = []
  vi.resetModules()
  vi.stubGlobal('Component', (opts: any) => {
    captured = opts
  })
  vi.stubGlobal('requirePlugin', (name: string) => requirePluginImpl(name))
  vi.stubGlobal('wx', {
    createSelectorQuery: () => {
      let rectCb: ((rect: any) => void) | null = null
      const q: any = {
        in: () => q,
        select: (sel: string) => {
          querySelectors.push(sel)
          return q
        },
        boundingClientRect: (fn: any) => {
          rectCb = fn
          return q
        },
        exec: () => {
          if (rectCb) rectCb(mp4BoxWidth === null ? null : { width: mp4BoxWidth })
        },
      }
      return q
    },
    // 跳转播放（playMode=redirect）用的两个接口。默认都在，个别用例可以删掉
    // openChannelsActivity 来模拟「基础库 < 2.19.2」。
    openChannelsActivity: (o: any) => {
      openCalls.push(o)
    },
    showToast: (o: any) => {
      toastCalls.push(o)
    },
  })
  mocks.request.mockClear()
})

async function loadComponent() {
  await import('../components/company-video/index')
  if (!captured) throw new Error('组件未调用 Component() 注册')
  return captured
}

// 画幅用例既要组件实例（测 onVideoMeta），也要模块导出的纯函数
// mp4BoxStyleFor（测像素计算边界），所以多返回一个 mod。
async function loadVideoModule() {
  const mod: any = await import('../components/company-video/index')
  if (!captured) throw new Error('组件未调用 Component() 注册')
  return { opts: captured, mod }
}

// 造组件实例：data 用组件声明初值。注意 Component 与 Page 的选项结构不同——
// 组件的方法在 opts.methods 嵌套对象里（页面是顶层函数），两种都要绑。
// observers 是「键→函数」的对象，同样手工绑上，按真机框架的触发方式
// （入参变化）调用。
function instance(opts: any) {
  const inst: any = {
    data: JSON.parse(JSON.stringify(opts.data || {})),
    setData(patch: any, cb?: () => void) {
      Object.assign(this.data, patch)
      // 微信的 setData 第二参是「渲染完成」回调，MP4 重试靠它把 src 设回来；
      // 桩必须真的调，否则「先清空再设回」这条路径测不到。
      if (cb) cb()
    },
  }
  for (const k of Object.keys(opts)) {
    if (typeof opts[k] === 'function') inst[k] = opts[k].bind(inst)
  }
  if (opts.methods) {
    for (const k of Object.keys(opts.methods)) {
      inst[k] = opts.methods[k].bind(inst)
    }
  }
  inst.observers = {}
  const observerKey =
    'videoSource, feedId, feedToken, channelId, playMode, vid, videoUrl, fallback, backupUrl'
  inst.observers[observerKey] = opts.observers[observerKey].bind(inst)
  // 简写：按真机入参顺序触发观察者。先把 properties 写进 data——
  // 真机框架会自动同步（组件的 properties 变化即落到 this.data），
  // 测试里手工补上，否则 onVideoError 读 this.data.videoSource 是 undefined。
  // channelId / playMode 放最后：旧用例都用不到它们，加在末尾不用改一堆调用点。
  inst.repick = (
    source: string,
    feedId: string,
    feedToken: string,
    videoUrl: string,
    fallback = false,
    vid = '',
    backupUrl = '',
    channelId = '',
    playMode = ''
  ) => {
    inst.setData({
      videoSource: source,
      feedId,
      feedToken,
      channelId,
      playMode,
      vid,
      videoUrl,
      fallback,
      backupUrl,
    })
    inst.observers[observerKey](
      source,
      feedId,
      feedToken,
      channelId,
      playMode,
      vid,
      videoUrl,
      fallback
    )
  }
  return inst
}

describe('company-video 组件', () => {
  // ---- 选档 ----

  it('upload 档有 url：走 mp4（标准 video 组件）', async () => {
    const c = instance(await loadComponent())

    c.repick('upload', '', '', 'https://cdn.test/a.mp4')

    expect(c.data.mode).toBe('mp4')
  })

  it('url 档（外部直链）：走 mp4', async () => {
    const c = instance(await loadComponent())

    c.repick('url', '', '', 'https://cdn.test/b.mp4')

    expect(c.data.mode).toBe('mp4')
  })

  it('channels 档：有 feedId 走 channels（同主体）', async () => {
    const c = instance(await loadComponent())

    c.repick('channels', 'feed_1', 'tok_1', '', false)

    expect(c.data.mode).toBe('channels')
  })

  it('channels 档只有 feedToken：走 channels-token（跨主体强制手动播）', async () => {
    const c = instance(await loadComponent())

    c.repick('channels', '', 'tok_1', '', false)

    expect(c.data.mode).toBe('channels-token')
  })

  // ---- 跳转播放（playMode=redirect）----
  //
  // 由后台显式选择，不按凭证自动切换：客户要「原位播放」还是「跳出去能看就行」，
  // 只有他知道。两种方式的差别不是效果好坏，而是访客会不会离开小程序。
  // redirect 的硬前提是 channelId（finderUserName）+ feedId：
  // wx.openChannelsActivity 没有 feed-token 参数，缺一个就退回内嵌。

  it('channels + redirect 且 channelId/feedId 齐全：走 channels-redirect', async () => {
    const c = instance(await loadComponent())

    c.repick('channels', 'feed_1', '', '', false, '', '', 'sph_1', 'redirect')

    expect(c.data.mode).toBe('channels-redirect')
  })

  // 缺 finderUserName 时不能给出这一档：那一档的点击必然失败（接口两个参数都要）。
  // 退回内嵌至少视频还能看——比摆一块点不动的封面强。
  it('channels + redirect 但缺 channelId：回落内嵌', async () => {
    const c = instance(await loadComponent())

    c.repick('channels', 'feed_1', '', '', false, '', '', '', 'redirect')

    expect(c.data.mode).toBe('channels')
  })

  it('channels + redirect 但只有 feedToken：回落 channels-token', async () => {
    const c = instance(await loadComponent())

    c.repick('channels', '', 'tok_1', '', false, '', '', 'sph_1', 'redirect')

    expect(c.data.mode).toBe('channels-token')
  })

  it('embed（空串/脏值）仍走内嵌：只认 redirect 这一个非默认值', async () => {
    const c = instance(await loadComponent())

    c.repick('channels', 'feed_1', '', '', false, '', '', 'sph_1', '')
    expect(c.data.mode).toBe('channels')

    c.repick('channels', 'feed_1', '', '', false, '', '', 'sph_1', 'REDIRECT')
    expect(c.data.mode).toBe('channels')
  })

  it('点击封面：把 finderUserName / feedId 交给 wx.openChannelsActivity', async () => {
    const c = instance(await loadComponent())
    c.repick('channels', 'feed_1', '', '', false, '', '', 'sph_1', 'redirect')

    c.onOpenChannels()

    expect(openCalls).toHaveLength(1)
    expect(openCalls[0]).toMatchObject({ finderUserName: 'sph_1', feedId: 'feed_1' })
  })

  // 低版本微信在真实用户里仍有存量：不提示的话表现就是「封面怎么点都没反应」
  it('基础库没有 openChannelsActivity：提示升级，不发请求', async () => {
    const c = instance(await loadComponent())
    c.repick('channels', 'feed_1', '', '', false, '', '', 'sph_1', 'redirect')
    delete (globalThis as any).wx.openChannelsActivity

    c.onOpenChannels()

    expect(openCalls).toHaveLength(0)
    expect(toastCalls.some((t) => String(t.title).includes('升级'))).toBe(true)
  })

  // 视频被删 / 设私密 / feedId 不属于该视频号：微信只回调 fail。
  // 不提示就等于「点了没反应」，这是这一档最难被发现的坏形态。
  it('openChannelsActivity 失败：给出可读提示', async () => {
    const c = instance(await loadComponent())
    c.repick('channels', 'feed_1', '', '', false, '', '', 'sph_1', 'redirect')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    c.onOpenChannels()
    openCalls[0].fail({ errMsg: 'openChannelsActivity:fail' })

    expect(toastCalls.some((t) => String(t.title).includes('无法打开'))).toBe(true)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('none 档：回封面占位，不渲染播放器', async () => {
    const c = instance(await loadComponent())

    c.repick('none', '', '', '', false)

    expect(c.data.mode).toBe('none')
  })

  // ---- 腾讯视频档（插件 txv-video）----
  // 这一档是「原位播放 + 画面干净」诉求的正解：不带视频号角标，也不跳视频号页。

  it('tencent 档有 vid：走 txv（插件组件，原位播放）', async () => {
    const c = instance(await loadComponent())

    c.repick('tencent', '', '', '', false, 'n0041aa087e')

    expect(c.data.mode).toBe('txv')
  })

  it('tencent 档缺 vid：回封面占位（vid 是唯一取片凭证）', async () => {
    const c = instance(await loadComponent())

    c.repick('tencent', '', '', 'https://cdn.test/a.mp4', false, '   ')

    expect(c.data.mode).toBe('none')
  })

  it('tencent 主源失败且有兜底 url：回落 mp4', async () => {
    const c = instance(await loadComponent())
    c.repick('tencent', '', '', 'https://cdn.test/fb.mp4', true, 'n0041aa087e')

    c.onVideoError()

    expect(c.data.mode).toBe('mp4')
    expect(c.data.failed).toBe(true)
  })

  it('tencent 主源失败没开兜底：回落封面占位', async () => {
    const c = instance(await loadComponent())
    c.repick('tencent', '', '', 'https://cdn.test/fb.mp4', false, 'n0041aa087e')

    c.onVideoError()

    expect(c.data.mode).toBe('none')
    expect(c.data.failed).toBe(true)
  })

  // 播放埋点：插件透传了 video 的 bindplay，所以这一档也能记 video_play
  // （视频号档官方没有播放事件，记不了——这是选档时该知道的差别）
  it('tencent 档播放也上报 video_play', async () => {
    const c = instance(await loadComponent())
    c.setData({ staffId: 7 })
    c.repick('tencent', '', '', '', false, 'n0041aa087e')

    c.onVideoPlay()

    const tracks = mocks.request.mock.calls.filter((x) => x[1] === '/api/stat/track')
    expect(tracks).toHaveLength(1)
    expect(trackPayload(tracks[0][2])).toEqual({ staffId: 7, eventType: 'video_play' })
  })

  // 视频号主源失败 + 后台开了兜底 + 真填了 MP4：三条件缺一都不回落
  it('视频号主源失败且有兜底 url：回落 mp4', async () => {
    const c = instance(await loadComponent())
    c.repick('channels', 'feed_1', '', 'https://cdn.test/fb.mp4', true)

    c.onVideoError()

    expect(c.data.mode).toBe('mp4')
    expect(c.data.failed).toBe(true)
  })

  // 没开兜底开关：不能顶上坏链，但也不该留一个播不出来的播放器——
  // 回落到封面占位（none），至少「公司简介」区不破版
  it('没开兜底开关：视频号失败回落封面占位', async () => {
    const c = instance(await loadComponent())
    c.repick('channels', 'feed_1', '', 'https://cdn.test/fb.mp4', false)

    c.onVideoError()

    expect(c.data.mode).toBe('none')
    expect(c.data.failed).toBe(true)
  })

  it('mp4 档自身播失败：不二次回落（本来就是 MP4，回落没有意义）', async () => {
    const c = instance(await loadComponent())
    c.repick('upload', '', '', 'https://cdn.test/a.mp4', true)

    c.onVideoError()

    expect(c.data.mode).toBe('mp4')
    expect(c.data.failed).toBe(false)
  })

  // ---- MP4 加载失败：必须看得见、能重试 ----
  //
  // 2026-11-05 用户反馈「小程序里播不了新上传的视频」，截图是一块黑屏 + 00:00。
  // 旧实现只在控制台打一行 warn，访客与后台都无从判断是地址错、证书错还是文件不存在。
  // 这一组钉住：失败要有态、地址要打出来、重试要真的重建播放器。
  describe('MP4 加载失败态', () => {
    it('observer 把地址写进 mp4Src，并清掉上一次的失败态', async () => {
      const c = instance(await loadComponent())
      c.repick('upload', '', '', '  https://cdn.test/a.mp4  ')
      expect(c.data.mp4Src).toBe('https://cdn.test/a.mp4')
      expect(c.data.mp4Error).toBe(false)

      c.setData({ mp4Error: true })
      c.repick('url', '', '', 'https://cdn.test/b.mp4')
      expect(c.data.mp4Error).toBe(false)
      expect(c.data.mp4Src).toBe('https://cdn.test/b.mp4')
    })

    // 没开兜底 / 没填备用地址时的老行为：直接给失败态，不能静默黑屏。
    // 开了兜底且填了备用地址的分支见下面「自托管 MP4 的备用地址」组。
    it.each(['upload', 'url'])('%s 档 binderror（无备用地址）：显出失败态，档位不变', async (source) => {
      const c = instance(await loadComponent())
      c.repick(source, '', '', 'https://cdn.test/a.mp4')

      c.onVideoError({ detail: { errMsg: 'MEDIA_ERR_SRC_NOT_SUPPORTED' } })

      expect(c.data.mp4Error).toBe(true)
      expect(c.data.mode).toBe('mp4')
      expect(c.data.failed).toBe(false)
    })

    it('报错时把 src 打进日志：地址错才是这类失败的主因', async () => {
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const c = instance(await loadComponent())
        c.repick('upload', '', '', 'https://cdn.test/bad.mp4')
        c.onVideoError({ detail: { errMsg: 'x' } })

        expect(spy).toHaveBeenCalled()
        expect(spy.mock.calls.flat().join(' ')).toContain('https://cdn.test/bad.mp4')
      } finally {
        spy.mockRestore()
      }
    })

    it('视频号主源失败仍按老规则回落兜底，不被 MP4 失败态拦下', async () => {
      const c = instance(await loadComponent())
      c.repick('channels', 'feed_1', '', 'https://cdn.test/fb.mp4', true)

      c.onVideoError()

      expect(c.data.mode).toBe('mp4')
      expect(c.data.failed).toBe(true)
      expect(c.data.mp4Error).toBe(false)
      expect(c.data.mp4Src).toBe('https://cdn.test/fb.mp4')
    })

    it('回落后的 MP4 又失败：照样显出失败态，不再沉默', async () => {
      const c = instance(await loadComponent())
      c.repick('channels', 'feed_1', '', 'https://cdn.test/fb.mp4', true)
      c.onVideoError() // 主源失败 → mp4
      c.onVideoError() // 兜底 MP4 也失败

      expect(c.data.mode).toBe('mp4')
      expect(c.data.mp4Error).toBe(true)
    })

    it('重试：先把 src 清空销毁播放器，再设回地址，并清掉失败态', async () => {
      const c = instance(await loadComponent())
      c.repick('upload', '', '', 'https://cdn.test/a.mp4')
      c.onVideoError()

      const seen: string[] = []
      const original = c.setData.bind(c)
      c.setData = (patch: any, cb?: () => void) => {
        seen.push(String(patch.mp4Src))
        original(patch, cb)
      }
      c.onRetryMp4()

      expect(seen).toEqual(['', 'https://cdn.test/a.mp4'])
      expect(c.data.mp4Error).toBe(false)
      expect(c.data.mp4Src).toBe('https://cdn.test/a.mp4')
    })
  })

  // ---- 自托管 MP4 的备用地址（videoBackupUrl） ----
  //
  // 视频号 / 腾讯视频档早就有「主源失败 → 改用 MP4」，自托管 MP4 档一直没有第二地址。
  // 现在四档共用 fallback 开关，但地址槽分开：这两档主源失败时切 backupUrl，
  // channels / tencent 仍切 videoUrl。最容易写错的地方是「切了但没生效」（直接换 src
  // 部分机型不会重新发请求）和「来回切不停」，所以下面两组都钉得很死。
  describe('自托管 MP4 的备用地址', () => {
    const MAIN = 'https://cdn-a.test/main.mp4'
    const BACKUP = 'https://cdn-b.test/backup.mp4'
    // 切换路径会打两条 warn（组件报错 + 切到备用）。这是给真机排查用的，
    // 但在测试输出里刷一屏；统一静音，日志断言用例复用同一个 spy。
    let warnSpy: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
      warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    })
    afterEach(() => {
      warnSpy.mockRestore()
    })

    // 记录 setData 里 mp4Src 的变化序列，用来验证「先清空销毁、再设回」这条路径
    function watchSrc(c: any): string[] {
      const seen: string[] = []
      const original = c.setData.bind(c)
      c.setData = (patch: any, cb?: () => void) => {
        if ('mp4Src' in patch) seen.push(String(patch.mp4Src))
        original(patch, cb)
      }
      return seen
    }

    it('主源失败且开了兜底：先清空 src 再切到备用地址，不当场显失败态', async () => {
      const c = instance(await loadComponent())
      c.repick('upload', '', '', MAIN, true, '', BACKUP)
      const seen = watchSrc(c)

      c.onVideoError()

      expect(seen).toEqual(['', BACKUP])
      expect(c.data.mp4Src).toBe(BACKUP)
      expect(c.data.mp4FallbackUsed).toBe(true)
      expect(c.data.mp4Error).toBe(false)
      expect(c.data.mode).toBe('mp4')
      // 不是视频号档那种「主源失败回落」，failed 标记不能跟着置位
      expect(c.data.failed).toBe(false)
    })

    it.each(['url', 'upload'])('%s 档备用地址也失败：显失败态，不再切回主源', async (source) => {
      const c = instance(await loadComponent())
      c.repick(source, '', '', MAIN, true, '', BACKUP)

      c.onVideoError() // 主源 → 备用
      c.onVideoError() // 备用也失败

      expect(c.data.mp4Error).toBe(true)
      expect(c.data.mp4Src).toBe(BACKUP)
      expect(c.data.mp4FallbackUsed).toBe(true)
    })

    it.each([
      ['没开兜底', false, BACKUP],
      ['没填备用地址', true, ''],
    ])('%s：保持原行为，直接显失败态', async (_label, fallback, backupUrl) => {
      const c = instance(await loadComponent())
      c.repick('url', '', '', MAIN, fallback as boolean, '', backupUrl as string)

      c.onVideoError()

      expect(c.data.mp4Error).toBe(true)
      expect(c.data.mp4FallbackUsed).toBe(false)
      expect(c.data.mp4Src).toBe(MAIN)
    })

    it('备用地址和主源相同：不切，直接失败（避免白等一轮）', async () => {
      const c = instance(await loadComponent())
      c.repick('url', '', '', MAIN, true, '', MAIN)

      c.onVideoError()

      expect(c.data.mp4Error).toBe(true)
      expect(c.data.mp4FallbackUsed).toBe(false)
    })

    it('视频号档仍用 videoUrl 兜底，不被 backupUrl 抢走；兜底 MP4 再失败也不切备用', async () => {
      const c = instance(await loadComponent())
      const FB = 'https://cdn.test/fb.mp4'
      c.repick('channels', 'feed_1', '', FB, true, '', BACKUP)

      c.onVideoError() // 主源失败 → videoUrl 兜底
      expect(c.data.mode).toBe('mp4')
      expect(c.data.mp4Src).toBe(FB)

      c.onVideoError() // 兜底 MP4 也失败
      expect(c.data.mp4Error).toBe(true)
      expect(c.data.mp4Src).toBe(FB)
      expect(c.data.mp4FallbackUsed).toBe(false)
    })

    it('换了地址就重置「已切过备用」，新主源还能再兜一次', async () => {
      const c = instance(await loadComponent())
      c.repick('url', '', '', MAIN, true, '', BACKUP)
      c.onVideoError()
      expect(c.data.mp4FallbackUsed).toBe(true)

      c.repick('url', '', '', 'https://cdn-a.test/new.mp4', true, '', BACKUP)

      expect(c.data.mp4FallbackUsed).toBe(false)
      expect(c.data.mp4Src).toBe('https://cdn-a.test/new.mp4')
      expect(c.data.mp4Error).toBe(false)
    })

    it('切到备用后点重新加载：重试备用，不跳回失败过的主源', async () => {
      const c = instance(await loadComponent())
      c.repick('upload', '', '', MAIN, true, '', BACKUP)
      c.onVideoError()
      c.onVideoError() // 备用失败 → 出现失败态
      expect(c.data.mp4Error).toBe(true)

      const seen = watchSrc(c)
      c.onRetryMp4()

      expect(seen).toEqual(['', BACKUP])
      expect(c.data.mp4Error).toBe(false)
      expect(c.data.mp4Src).toBe(BACKUP)
    })

    it('备用地址报错时日志打的是当前 src，不是主源地址', async () => {
      const c = instance(await loadComponent())
      c.repick('url', '', '', MAIN, true, '', BACKUP)
      c.onVideoError() // 切备用
      warnSpy.mockClear()
      c.onVideoError() // 备用失败

      const logged = warnSpy.mock.calls.flat().join(' ')
      expect(logged).toContain(BACKUP)
      expect(logged).toContain('(备用地址)')
      expect(logged).not.toContain(MAIN)
    })
  })

  // ---- video_play 埋点 ----

  it('播放上报 video_play（staffId 由父页面透传）', async () => {
    const c = instance(await loadComponent())
    c.setData({ staffId: 42 })

    c.onVideoPlay()

    const tracks = mocks.request.mock.calls.filter((x) => x[1] === '/api/stat/track')
    expect(tracks).toHaveLength(1)
    expect(trackPayload(tracks[0][2])).toEqual({ staffId: 42, eventType: 'video_play' })
  })

  // bindplay 在「暂停后继续播放」时会再次触发：不去重的话一次观看被记成
  // 多次——「反复看了几遍」与「手滑暂停再播」在统计里无法区分
  it('同一实例重复 play 只上报一次（组件级去重）', async () => {
    const c = instance(await loadComponent())
    c.setData({ staffId: 42 })

    c.onVideoPlay()
    c.onVideoPlay()
    c.onVideoPlay()

    const tracks = mocks.request.mock.calls.filter((x) => x[1] === '/api/stat/track')
    expect(tracks).toHaveLength(1)
  })

  // 档位重算（后台改配置 / 主源失败回落）等于换了一段视频：允许再计一次
  it('档位重算后允许再计一次播放', async () => {
    const c = instance(await loadComponent())
    c.setData({ staffId: 42 })

    c.onVideoPlay()
    c.repick('url', '', '', 'https://cdn.test/another.mp4')
    c.onVideoPlay()

    const tracks = mocks.request.mock.calls.filter((x) => x[1] === '/api/stat/track')
    expect(tracks).toHaveLength(2)
  })

  // staffId=0 且没有 companyId：丢弃，没有归属的事件进了后台
  // 也只是对不上账的噪声
  it('staffId 与 companyId 均为 0：丢弃不发请求', async () => {
    const c = instance(await loadComponent())

    c.onVideoPlay()

    expect(mocks.request).not.toHaveBeenCalled()
  })

  // 0091 A 口径：独立企业名片页只有 companyId，视频播放按企业维度落账，
  // 不借默认员工 staffId（否则污染个人名片统计）
  it('企业名片页（staffId=0 + companyId>0）按企业维度上报 video_play', async () => {
    const c = instance(await loadComponent())
    c.setData({ companyId: 101 })

    c.onVideoPlay()
    c.onVideoPlay() // 组件级去重同样生效

    const tracks = mocks.request.mock.calls.filter((x) => x[1] === '/api/stat/track')
    expect(tracks).toHaveLength(1)
    expect(trackPayload(tracks[0][2])).toEqual({
      staffId: 0,
      companyId: 101,
      eventType: 'video_play',
      source: 'company',
    })
  })

  it('员工名片与 companyId 同时传入时只按员工上报，不带 companyId', async () => {
    const c = instance(await loadComponent())
    c.setData({ staffId: 42, companyId: 101 })
    c.onVideoPlay()
    const tracks = mocks.request.mock.calls.filter((x) => x[1] === '/api/stat/track')
    expect(tracks).toHaveLength(1)
    expect(trackPayload(tracks[0][2])).toEqual({ staffId: 42, eventType: 'video_play' })
  })
})

// ---- 静态守门：每个 <txv-video> 都必须显式写 autoplay ----
//
// 腾讯视频插件的 autoplay **默认值是 true**（官方参数表；与微信原生 video 的
// false 正好相反）。漏写这个属性不会报错、不会变丑，只会「一进页面就带声音
// 自己播起来」——2026-11-04 用户反馈的正是这个。
//
// 两个渲染点都要钉：名片首页的公司简介视频（值来自后台开关），
// 以及详情页富文本里的视频块（固定 false，正文里不该自动出声）。
describe('txv-video 必须显式声明 autoplay', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const files = [
    'components/company-video/index.wxml',
    'components/rich-video/index.wxml',
  ]

  it.each(files)('%s 里的每个 <txv-video> 都写了 autoplay', (rel) => {
    const wxml = readFileSync(resolve(root, rel), 'utf8').replace(/<!--[\s\S]*?-->/g, '')
    const tags = [...wxml.matchAll(/<txv-video\b[^>]*\/?>/g)].map((m) => m[0])
    // 至少扫到一个标签：否则正则失效时这条用例会「假通过」
    expect(tags.length).toBeGreaterThanOrEqual(1)
    expect(tags.filter((t) => !/\bautoplay=/.test(t))).toEqual([])
  })
})

// ---- 腾讯视频档：能播、能停、能继续 ----
//
// 背景：插件自带的播放键默认在左下角，小到没人在意，访客点画面中央毫无反应
// （2026-11-04 第一轮反馈）→ 加了整块遮罩。
// 但第一版遮罩是**一次性**的：只认「还没播过」，播起来就永久撤掉，
// 于是暂停之后想继续，又得回去角落翻那个小按钮（同日第二轮反馈）。
// 现在的状态机分四件事，别再退回「一个 started 布尔走天下」：
//   txvStarted  曾经播过 → 决定用全屏遮罩还是中央遮罩
//   txvPlaying  当前在播 → 由 bindplay / bindpause / bindended 维护，遮罩跟着它走
//   txvMaskOff  遮罩彻底关掉 → 只在「根本点不动」的退化路径上置位
//   txvEnded    已播完 → 下次点击要先 seek(0)
//
// 这段逻辑有个特点：**失败全是静默的**。playerid 写错、插件名写错、
// 没有 getTxvContext 方法——表现都一样，就是「点了没反应」。
describe('腾讯视频档：能播、能停、能继续', () => {
  it('首次点击调 TxvContext.play()，先进等起播态', async () => {
    const c = instance(await loadComponent())
    c.repick('tencent', '', '', '', false, 'n0041aa087e')

    c.onTapTxvPlay()

    expect(playSpy).toHaveBeenCalledTimes(1)
    // 撤遮罩要等 bindplay：起播有半秒以上延迟，先给个转圈反馈
    expect(c.data.txvStarting).toBe(true)
    expect(c.data.txvPlaying).toBe(false)
  })

  it('真正开播（bindplay）后撤遮罩，转圈状态收掉', async () => {
    const c = instance(await loadComponent())
    c.setData({ staffId: 42 })
    c.repick('tencent', '', '', '', false, 'n0041aa087e')

    c.onTapTxvPlay()
    c.onVideoPlay()

    expect(c.data.txvStarted).toBe(true)
    expect(c.data.txvPlaying).toBe(true)
    expect(c.data.txvStarting).toBe(false)
  })

  // 用户自己点插件那个按钮也能播：状态同样要跟上，否则遮罩会一直盖着
  it('没点遮罩、直接由插件起播时也撤遮罩', async () => {
    const c = instance(await loadComponent())
    c.setData({ staffId: 42 })
    c.repick('tencent', '', '', '', false, 'n0041aa087e')

    c.onVideoPlay()

    expect(c.data.txvStarted).toBe(true)
    expect(c.data.txvPlaying).toBe(true)
  })

  // 起播延迟期间用户容易连点：重复 play() 会让播放器状态抖
  it('等起播期间再点不重复调 play()', async () => {
    const c = instance(await loadComponent())
    c.repick('tencent', '', '', '', false, 'n0041aa087e')

    c.onTapTxvPlay()
    c.onTapTxvPlay()
    c.onTapTxvPlay()

    expect(playSpy).toHaveBeenCalledTimes(1)
  })

  // ↓↓↓ 本轮修的就是这一段：pause / ended 必须把 txvPlaying 拉回来，
  //     否则遮罩永远不重现，暂停后点画面就是死键。
  it('暂停（bindpause）后 txvPlaying 复位：中央遮罩才能重新出现', async () => {
    const c = instance(await loadComponent())
    c.setData({ staffId: 42 })
    c.repick('tencent', '', '', '', false, 'n0041aa087e')

    c.onTapTxvPlay()
    c.onVideoPlay()
    c.onVideoPause()

    expect(c.data.txvPlaying).toBe(false)
    // 播过这件事不能被抹掉：它决定用中央小遮罩（不影响拖进度）而不是全屏遮罩
    expect(c.data.txvStarted).toBe(true)
  })

  it('暂停后再点一下能继续播', async () => {
    const c = instance(await loadComponent())
    c.setData({ staffId: 42 })
    c.repick('tencent', '', '', '', false, 'n0041aa087e')

    c.onTapTxvPlay()
    c.onVideoPlay()
    c.onVideoPause()
    c.onTapTxvPlay()

    expect(playSpy).toHaveBeenCalledTimes(2)
    // 暂停态再点不能因为「已经 started」就被连点保护拦掉
    expect(c.data.txvStarting).toBe(true)
  })

  it('播完（bindended）后回到可重播状态', async () => {
    const c = instance(await loadComponent())
    c.setData({ staffId: 42 })
    c.repick('tencent', '', '', '', false, 'n0041aa087e')

    c.onTapTxvPlay()
    c.onVideoPlay()
    c.onVideoEnded()

    expect(c.data.txvPlaying).toBe(false)
    expect(c.data.txvEnded).toBe(true)
  })

  // ended 之后直接 play() 在部分机型上没反应，必须先 seek(0) 回开头
  it('播完再点：先 seek(0) 再 play()', async () => {
    const seekSpy = vi.fn()
    requirePluginImpl = () => ({ getTxvContext: () => ({ play: playSpy, seek: seekSpy }) })
    const c = instance(await loadComponent())
    c.setData({ staffId: 42 })
    c.repick('tencent', '', '', '', false, 'n0041aa087e')

    c.onVideoPlay()
    c.onVideoEnded()
    c.onTapTxvPlay()

    expect(seekSpy).toHaveBeenCalledWith(0)
    expect(playSpy).toHaveBeenCalledTimes(1)
    // 顺序不能反：先 seek 再 play，否则从头播的那一帧会被丢掉
    expect(seekSpy.mock.invocationCallOrder[0]).toBeLessThan(playSpy.mock.invocationCallOrder[0])
  })

  // seek 失败不能连累 play：定位失败还能从暂停点继续，比整个播不了强
  it('seek(0) 抛错不阻断 play()', async () => {
    requirePluginImpl = () => ({
      getTxvContext: () => ({
        play: playSpy,
        seek: () => {
          throw new Error('seek boom')
        },
      }),
    })
    const c = instance(await loadComponent())
    c.repick('tencent', '', '', '', false, 'n0041aa087e')

    c.onVideoEnded()
    expect(() => c.onTapTxvPlay()).not.toThrow()
    expect(playSpy).toHaveBeenCalledTimes(1)
  })

  // 关键退化路径：拿不到播放器上下文时，遮罩必须自己永久撤掉。
  // 否则用户对着一个点不动的遮罩，连插件原来的按钮也点不到——比不改还糟。
  it('取不到 TxvContext：永久撤遮罩退回插件按钮，且不调 play()', async () => {
    requirePluginImpl = () => ({ getTxvContext: () => null })
    const c = instance(await loadComponent())
    c.repick('tencent', '', '', '', false, 'n0041aa087e')

    c.onTapTxvPlay()

    expect(playSpy).not.toHaveBeenCalled()
    expect(c.data.txvMaskOff).toBe(true)
    expect(c.data.txvStarting).toBe(false)
  })

  // 插件未在 app.json 声明时 requirePlugin 直接抛错。
  // 这条路径必须不冒泡——抛出去会把整个组件注册带崩，首页连封面都渲染不出来。
  it('插件未声明（requirePlugin 抛错）：不抛异常，遮罩照样撤掉', async () => {
    requirePluginImpl = () => {
      throw new Error('plugin not declared')
    }
    const c = instance(await loadComponent())
    c.repick('tencent', '', '', '', false, 'n0041aa087e')

    expect(() => c.onTapTxvPlay()).not.toThrow()
    expect(c.data.txvMaskOff).toBe(true)
  })

  it('play() 自身抛错：撤遮罩退回插件按钮', async () => {
    requirePluginImpl = () => ({
      getTxvContext: () => ({
        play: () => {
          throw new Error('boom')
        },
      }),
    })
    const c = instance(await loadComponent())
    c.repick('tencent', '', '', '', false, 'n0041aa087e')

    expect(() => c.onTapTxvPlay()).not.toThrow()
    expect(c.data.txvMaskOff).toBe(true)
    expect(c.data.txvStarting).toBe(false)
  })

  // vid 未过审 / 断网时插件可能既不播也不报 error：
  // 没有超时兜底就是永久转圈，用户会以为小程序卡死
  it('起播超时：撤遮罩交回插件，不永远转圈', async () => {
    vi.useFakeTimers()
    try {
      const c = instance(await loadComponent())
      c.repick('tencent', '', '', '', false, 'n0041aa087e')

      c.onTapTxvPlay()
      expect(c.data.txvStarting).toBe(true)

      vi.advanceTimersByTime(10000)

      expect(c.data.txvMaskOff).toBe(true)
      expect(c.data.txvStarting).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  // 超时器要在开播时清掉：否则 10 秒后会对已经在播的实例再 setData 一次。
  // 这里用「开播后推进时间，maskOff 不被置位」间接证明它被清了。
  it('开播后清掉超时器：推进时间不会误关遮罩', async () => {
    vi.useFakeTimers()
    try {
      const c = instance(await loadComponent())
      c.setData({ staffId: 42 })
      c.repick('tencent', '', '', '', false, 'n0041aa087e')

      c.onTapTxvPlay()
      c.onVideoPlay()

      vi.advanceTimersByTime(10000)

      expect(c.data.txvMaskOff).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

// ---- 静态守门：插件外部标识 + 遮罩的出现条件 ----
//
// 这些都**不会报错、不会变丑**，只会悄悄失效：
// playerid / 插件名对不上 → 点了没反应；遮罩条件写错 → 要么永远盖着挡死控制条，
// 要么收拾得太干净，暂停后再也点不动。只能靠测试钉住。
describe('腾讯视频插件的外部标识与遮罩条件', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const wxml = readFileSync(resolve(root, 'components/company-video/index.wxml'), 'utf8').replace(
    /<!--[\s\S]*?-->/g,
    ''
  )
  const ts = readFileSync(resolve(root, 'components/company-video/index.ts'), 'utf8')

  it('wxml 的 playerid 与代码里的 TXV_PLAYER_ID 一致', () => {
    const inWxml = /<txv-video[\s\S]*?playerid="([^"]+)"/.exec(wxml)?.[1]
    const inTs = /const TXV_PLAYER_ID = '([^']+)'/.exec(ts)?.[1]
    expect(inWxml).toBeTruthy()
    expect(inTs).toBeTruthy()
    expect(inWxml).toBe(inTs)
  })

  it('requirePlugin 的插件名与 app.json 声明的 key 一致', () => {
    const app = JSON.parse(readFileSync(resolve(root, 'app.json'), 'utf8'))
    const inTs = /const TXV_PLUGIN_NAME = '([^']+)'/.exec(ts)?.[1]
    expect(inTs).toBeTruthy()
    expect(Object.keys(app.plugins || {})).toContain(inTs)
  })

  // 播放键从「左下角小按钮」挪到中央。插件里 playBtnPosition 默认是 bottom，
  // 不写回去就是访客找不到按钮——这正是最初的抱怨。
  it('播放键挪到中央，且打开双击播放/暂停手势', () => {
    const tag = /<txv-video\b[^>]*\/?>/.exec(wxml)?.[0] || ''
    expect(tag).toContain('play-btn-position="center"')
    expect(tag).toContain('enable-play-gesture="{{true}}"')
  })

  // 少了这两个回调，遮罩就退回「一次性」：暂停/播完后再也不出现。
  it('必须接住 pause / ended 事件，否则遮罩会变成一次性', () => {
    const tag = /<txv-video\b[^>]*\/?>/.exec(wxml)?.[0] || ''
    expect(tag).toContain('bindpause="onVideoPause"')
    expect(tag).toContain('bindended="onVideoEnded"')
    // 回调真在组件里实现了才算数（只是绑了个不存在的名字同样静默失败）
    expect(ts).toContain('onVideoPause()')
    expect(ts).toContain('onVideoEnded()')
  })

  it('首次遮罩：没播过、没开自动播放、遮罩没被永久关掉时才出现', () => {
    const mask = /<view\b[^>]*class="cv-tapstart"[^>]*>/.exec(wxml)?.[0] || ''
    expect(mask).toContain('bindtap="onTapTxvPlay"')
    expect(mask).toContain('!txvStarted')
    // 后台开了自动播放就不该有遮罩：一进页面就在播，盖一层只会挡住画面
    expect(mask).toContain('!autoplay')
  })

  // 暂停态的中央小遮罩：**只盖中央一块**，不能铺满。
  // 铺满就把底部进度条和全屏键挡死了——那正是「常驻全屏遮罩」这条路走不通的原因。
  it('暂停遮罩：跟着 txvPlaying 走，且只在中央一小块', () => {
    const mask = /<view\b[^>]*class="cv-tapresume"[^>]*>/.exec(wxml)?.[0] || ''
    expect(mask).toContain('bindtap="onTapTxvPlay"')
    // 关键条件：播完/暂停（!txvPlaying）就重现，不再依赖「没播过」
    expect(mask).toContain('!txvPlaying')
    expect(mask).toContain('txvStarted')
    expect(mask).toContain('!txvMaskOff')

    const wxss = readFileSync(resolve(root, 'app.wxss'), 'utf8')
    const block = /\.company-video \.cv-tapresume \{([^}]*)\}/.exec(wxss)?.[1] || ''
    // 尺寸小于容器（440rpx 高），四周留出控制条的位置
    expect(block).toMatch(/width:\s*240rpx/)
    expect(block).not.toMatch(/right:\s*0/)
    expect(block).not.toMatch(/bottom:\s*0/)
  })

  // 遮罩的 z-index 必须压过插件自己的 11。调小了不会报错、不会变丑，
  // 只是遮罩被原生组件盖住——「不显示、点不到」，和不做这个功能一模一样。
  it.each(['cv-tapstart', 'cv-tapresume'])('%s 的 z-index 高于插件的 11', (cls) => {
    const wxss = readFileSync(resolve(root, 'app.wxss'), 'utf8')
    const block = new RegExp(`\\.company-video \\.${cls} \\{([^}]*)\\}`).exec(wxss)?.[1] || ''
    const z = Number(/z-index:\s*(-?\d+)/.exec(block)?.[1])
    expect(Number.isFinite(z)).toBe(true)
    expect(z).toBeGreaterThan(11)
  })
})

// ---- 静态守门：MP4 失败态的 WXML / WXSS ----
//
// 这些同样「不会报错、只会悄悄失效」：src 绑回 videoUrl 就没法靠清空重建播放器；
// 错误层没绑 onRetryMp4 就是一块点不动的板；z-index 小了会被原生 video 盖住，
// 结果又回到用户看到的那块黑屏。
describe('MP4 失败态的静态守门', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const wxml = readFileSync(resolve(root, 'components/company-video/index.wxml'), 'utf8').replace(
    /<!--[\s\S]*?-->/g,
    ''
  )
  const wxss = readFileSync(resolve(root, 'app.wxss'), 'utf8')
  const ts = readFileSync(resolve(root, 'components/company-video/index.ts'), 'utf8')

  it('video 的 src 绑 mp4Src（重试要能先清空再设回）', () => {
    const tag = /<video\b[^>]*\/?>/.exec(wxml)?.[0] || ''
    expect(tag).toContain('src="{{mp4Src}}"')
    expect(tag).not.toContain('src="{{videoUrl}}"')
    expect(tag).toContain('binderror="onVideoError"')
  })

  it('失败态有可点重试，且代码里真的实现了 onRetryMp4', () => {
    const err = /<view\b[^>]*class="cv-mp4err"[^>]*>/.exec(wxml)?.[0] || ''
    expect(err).toContain('wx:if="{{mp4Error}}"')
    expect(wxml).toContain('bindtap="onRetryMp4"')
    expect(ts).toContain('onRetryMp4()')
  })

  it('失败层能盖住播放器：父容器 relative + z-index 高于 video', () => {
    const wrap = /\.company-video \.cv-mp4 \{([^}]*)\}/.exec(wxss)?.[1] || ''
    expect(wrap).toContain('position: relative')
    const err = /\.company-video \.cv-mp4err \{([^}]*)\}/.exec(wxss)?.[1] || ''
    expect(err).toContain('position: absolute')
    const z = Number(/z-index:\s*(-?\d+)/.exec(err)?.[1])
    expect(Number.isFinite(z)).toBe(true)
    expect(z).toBeGreaterThan(11)
  })
})

// ---- MP4 画幅：按源文件分辨率调整窗口（2026-11-05 用户纠正）----
//
// 上一版为了「像视频号一样满屏」把 MP4 档改成 object-fit="cover"，结果
// 固定 440rpx（≈1.52:1）容器播 16:9 时左右各裁约 7%，两侧字幕 / LOGO 没了。
// 用户明确要求「按文件分辨率呈现窗口大小」，不能靠裁内容凑满屏。
// 现在：bindloadedmetadata 拿源文件宽高 → 现场量容器宽度 → 算高度写进行内
// style → contain 完整呈现。下面把「算得对」和「没被改回 cover」都钉住。
describe('MP4 画幅：按源分辨率调整窗口', () => {
  const MAIN = 'https://cdn.test/a.mp4'

  it('16:9 视频：窗口高度按容器宽度等比算出，不留黑边也不裁切', async () => {
    const { opts } = await loadVideoModule()
    const c = instance(opts)
    c.repick('upload', '', '', MAIN)

    c.onVideoMeta({ detail: { width: 854, height: 480 } })

    // 360px * 480/854 = 202.34 → 202
    expect(c.data.mp4BoxStyle).toBe('height:202px')
    expect(querySelectors).toContain('.cv-mp4')
  })

  it('4:3 视频：按 0.75 算高度，不是写死 16:9', async () => {
    const { opts } = await loadVideoModule()
    const c = instance(opts)
    c.repick('url', '', '', MAIN)

    c.onVideoMeta({ detail: { width: 640, height: 480 } })

    expect(c.data.mp4BoxStyle).toBe('height:270px')
  })

  it('容器宽度不同就跟着变：不能用 750rpx 硬算', async () => {
    const { opts } = await loadVideoModule()
    const c = instance(opts)
    c.repick('upload', '', '', MAIN)
    mp4BoxWidth = 320

    c.onVideoMeta({ detail: { width: 1600, height: 900 } })

    expect(c.data.mp4BoxStyle).toBe('height:180px')
  })

  it('极端竖屏 9:16：钳到 4/3，避免公司简介区把整页顶下去（仍不裁）', async () => {
    const { opts, mod } = await loadVideoModule()
    const c = instance(opts)
    c.repick('upload', '', '', MAIN)

    c.onVideoMeta({ detail: { width: 540, height: 960 } })

    expect(c.data.mp4BoxStyle).toBe('height:480px')
    // 纯函数边界：raw 比例确实被钳住，不是巧合算出来的
    expect(mod.mp4BoxStyleFor(100, 540, 960)).toBe('height:133px')
    expect(mod.mp4BoxStyleFor(100, 3000, 300)).toBe('height:40px')
  })

  it.each([
    ['detail 缺失', undefined],
    ['宽高为 0', { detail: { width: 0, height: 0 } }],
    ['宽高是字符串垃圾', { detail: { width: 'x', height: 'y' } }],
  ])('%s：不改样式，保持默认 440rpx + contain 降级', async (_label, e) => {
    const { opts } = await loadVideoModule()
    const c = instance(opts)
    c.repick('upload', '', '', MAIN)

    expect(() => c.onVideoMeta(e as any)).not.toThrow()
    expect(c.data.mp4BoxStyle).toBe('')
  })

  it('量不到容器宽度：不改样式（最多留黑边，绝不裁）', async () => {
    const { opts } = await loadVideoModule()
    const c = instance(opts)
    c.repick('upload', '', '', MAIN)
    mp4BoxWidth = null

    c.onVideoMeta({ detail: { width: 854, height: 480 } })

    expect(c.data.mp4BoxStyle).toBe('')
  })

  it('createSelectorQuery 抛错：不冒泡、保持默认画幅', async () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      vi.stubGlobal('wx', {
        createSelectorQuery: () => {
          throw new Error('no selector query')
        },
      })
      const { opts } = await loadVideoModule()
      const c = instance(opts)
      c.repick('upload', '', '', MAIN)

      expect(() => c.onVideoMeta({ detail: { width: 854, height: 480 } })).not.toThrow()
      expect(c.data.mp4BoxStyle).toBe('')
    } finally {
      spy.mockRestore()
    }
  })

  it('换地址 / 换档：清掉旧视频算出的高度，等新 metadata 重算', async () => {
    const { opts } = await loadVideoModule()
    const c = instance(opts)
    c.repick('upload', '', '', MAIN)
    c.onVideoMeta({ detail: { width: 854, height: 480 } })
    expect(c.data.mp4BoxStyle).toBe('height:202px')

    c.repick('url', '', '', 'https://cdn.test/other.mp4')

    expect(c.data.mp4BoxStyle).toBe('')
  })

  it('切备用地址与重试：同样复位高度，不让上一个视频的尺寸串过来', async () => {
    const { opts } = await loadVideoModule()
    const c = instance(opts)
    c.repick('upload', '', '', MAIN, true, '', 'https://cdn.test/backup.mp4')
    c.onVideoMeta({ detail: { width: 854, height: 480 } })

    c.onVideoError()
    expect(c.data.mp4BoxStyle).toBe('')
    c.onVideoMeta({ detail: { width: 854, height: 480 } })
    expect(c.data.mp4BoxStyle).toBe('height:202px')

    c.onRetryMp4()
    expect(c.data.mp4BoxStyle).toBe('')
  })

  it('同一尺寸重复回调不重复 setData', async () => {
    const { opts } = await loadVideoModule()
    const c = instance(opts)
    c.repick('upload', '', '', MAIN)
    const spy = vi.spyOn(c, 'setData')

    c.onVideoMeta({ detail: { width: 854, height: 480 } })
    c.onVideoMeta({ detail: { width: 854, height: 480 } })

    expect(spy.mock.calls.filter((x: any[]) => 'mp4BoxStyle' in (x[0] || {}))).toHaveLength(1)
  })
})

// ---- 静态守门：画幅方案不能被悄悄改回 cover ----
//
// cover 不会报错、不会变丑（画面看着还挺满），只会把两侧内容裁掉，
// 只能靠读 WXML 钉住。行内 style / loadedmetadata 少一个同样是静默失效。
describe('MP4 画幅的静态守门', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const strip = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '')
  const wxml = strip(readFileSync(resolve(root, 'components/company-video/index.wxml'), 'utf8'))
  const ts = readFileSync(resolve(root, 'components/company-video/index.ts'), 'utf8')
  const wxss = readFileSync(resolve(root, 'app.wxss'), 'utf8')

  it('原生 video 用 contain，绝不出现 cover', () => {
    const tag = /<video\b[^>]*\/?>/.exec(wxml)?.[0] || ''
    expect(tag).toContain('object-fit="contain"')
    expect(tag).not.toContain('object-fit="cover"')
  })

  it('绑定 loadedmetadata 与行内高度，代码里真的实现了', () => {
    const tag = /<video\b[^>]*\/?>/.exec(wxml)?.[0] || ''
    expect(tag).toContain('bindloadedmetadata="onVideoMeta"')
    expect(tag).toContain('style="{{mp4BoxStyle}}"')
    expect(ts).toContain('onVideoMeta(')
    expect(ts).toContain('mp4BoxStyleFor(')
    expect(ts).toContain("select('.cv-mp4')")
  })

  it('保留 440rpx 默认高度作为元数据未到时的降级', () => {
    const block = /\.company-video \.cv-video \{([^}]*)\}/.exec(wxss)?.[1] || ''
    expect(block).toMatch(/height:\s*440rpx/)
  })

  it('视频号 / 腾讯视频是插件组件，没有 loadedmetadata，各自保持原样', () => {
    const channels = [...wxml.matchAll(/<channel-video\b[^>]*\/?>/g)].map((m) => m[0])
    expect(channels.length).toBe(2)
    channels.forEach((c) => expect(c).toContain('object-fit="cover"'))
    const txv = /<txv-video\b[^>]*\/?>/.exec(wxml)?.[0] || ''
    expect(txv).toContain('object-fit="contain"')
  })
})

// ---- 静态守门：备用地址的四段链路不能断在任何一环 ----
//
// 首页传参 → 组件 property → 失败时切换 → 失败态文案，任何一环漏了都不会报错，
// 只会表现成「后台明明配了备用地址，主源挂了照样黑屏」，只能靠测试钉住。
describe('自托管 MP4 备用地址的静态守门', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const strip = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '')
  const indexWxml = strip(readFileSync(resolve(root, 'pages/index/index.wxml'), 'utf8'))
  const compWxml = strip(readFileSync(resolve(root, 'components/company-video/index.wxml'), 'utf8'))
  const compTs = readFileSync(resolve(root, 'components/company-video/index.ts'), 'utf8')
  const indexTs = readFileSync(resolve(root, 'pages/index/index.ts'), 'utf8')

  it('首页把 videoBackupUrl 传给组件的 backupUrl', () => {
    const tag = /<company-video\b[^>]*\/?>/.exec(indexWxml)?.[0] || ''
    expect(tag).toContain('backupUrl="{{profile.videoBackupUrl}}"')
  })

  it('组件声明 backupUrl，并把它放进 observer 的监听列表', () => {
    expect(compTs).toContain('backupUrl: String')
    // 监听列表里 backupUrl 不能少：换了备用地址要复位「已切过备用」标记，否则新配置没机会用。
    // channelId / playMode 同样要监听：后台把播放方式从内嵌改成跳转，刷新就该生效，
    // 不能要求访客重进页面（这一档改的正是「点封面会发生什么」）。
    expect(compTs).toContain(
      "'videoSource, feedId, feedToken, channelId, playMode, vid, videoUrl, fallback, backupUrl'"
    )
  })

  // 跳转档要两个入参 + 一条 WXML 分支，缺一条就整档不生效（且不报错）：
  // 只传 playMode 不传 channelId → 组件判定参数不足、回落内嵌；
  // 传了参数但没有分支 → mode 已是 channels-redirect，界面却什么都不渲染。
  it('首页把 channelId / playMode 传给组件', () => {
    const tag = /<company-video\b[^>]*\/?>/.exec(indexWxml)?.[0] || ''
    expect(tag).toContain('channelId="{{profile.videoChannelId}}"')
    expect(tag).toContain('playMode="{{profile.videoChannelPlayMode}}"')
  })

  it('组件有跳转档分支，且绑定了点击处理', () => {
    const branch = /<view[^>]*mode === 'channels-redirect'[\s\S]*?>/.exec(compWxml)?.[0] || ''
    expect(branch).toContain('bindtap="onOpenChannels"')
    expect(compTs).toContain('onOpenChannels(')
  })

  it('首页把备用地址也过 assetUrl（相对路径喂给 video 只会黑屏）', () => {
    expect(indexTs).toContain('profile.videoBackupUrl = assetUrl(')
  })

  it('切过备用仍失败时，提示要点明两个地址都挂了', () => {
    expect(compWxml).toContain('wx:if="{{mp4FallbackUsed}}"')
    expect(compWxml).toContain('主视频与备用地址都无法加载')
  })
})

// ---- 静态守门：channel-video 的属性按官方文档传 ----
//
// 官方 <channel-video> 属性表把 feed-id 与 finder-user-name 列为同一组（都标必填），
// feed-token 是跨主体通道（基础库 2.31.1+，非个人主体）。这组断言盯「参数有没有真的
// 到组件上」——漏传不报错，只表现成「同主体档播不出来」（而这个档只在客户自建小程序
// 的私有部署里出现，坏了很难被发现），或者「跨主体档被塞了要求同主体的属性」。
describe('channel-video 属性透传的静态守门', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const strip = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '')
  const compWxml = strip(readFileSync(resolve(root, 'components/company-video/index.wxml'), 'utf8'))
  const tags = [...compWxml.matchAll(/<channel-video\b[\s\S]*?\/>/g)].map((m) => m[0])
  const byAttr = (attr: string) => tags.find((t) => t.includes(attr)) || ''

  it('同主体档同时传 feed-id 与 finder-user-name', () => {
    const tag = byAttr('feed-id=')
    // 量尺：标签必须找到。属性改名时这里先红，而不是让下面的断言在空串上恒真。
    expect(tag, '找不到带 feed-id 的 channel-video 标签，断言会空转').not.toBe('')
    expect(tag).toContain('finder-user-name="{{channelId}}"')
  })

  it('跨主体档只传 feed-token，不塞 finder-user-name', () => {
    const tag = byAttr('feed-token=')
    expect(tag, '找不到带 feed-token 的 channel-video 标签').not.toBe('')
    expect(tag).not.toContain('finder-user-name')
  })

  it('两档都挂 bind:error——没有它，视频号档出错是纯白块、控制台全静默', () => {
    expect(tags.length).toBeGreaterThanOrEqual(2)
    for (const t of tags) expect(t).toContain('bind:error="onVideoError"')
    expect(readFileSync(resolve(root, 'components/company-video/index.ts'), 'utf8')).toContain(
      'onVideoError('
    )
  })

  it('不传 autoplay：我们不启用自动播放，别在改属工时顺手加上', () => {
    for (const t of tags) expect(t).not.toContain('autoplay')
  })
})
