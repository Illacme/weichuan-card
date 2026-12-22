// 富文本 + 视频块混排解析：把 <wx-video …> 拆成独立片段
// 渲染策略（对应后端约定）：视频片段用 <rich-video> 组件，其余用 <rich-text>
//
// type 属性决定块的三种来源（与后台富文本编辑器、company-video 五档口径对齐）：
//   （无 type / "channels"）视频号块——三属性分工（别再混用）：
//     feed-id     视频号「某一条视频」的唯一标识，视频号助手 → 动态管理复制。**仅同主体生效**。
//     feed-token  跨主体凭证。官方明确 feed-id 只支持同主体，视频号与小程序不同主体时必须用它
//                 （基础库 2.31.1+，非个人主体），代价是强制不能自动播放。
//     channel-id  视频号 ID，**sph 开头**（`gh_` 是公众号 ID，早期注释写错，勿沿用）。
//                 内嵌时作为 <channel-video> 的 finder-user-name 透传（官方标必填，与 feed-id 同组）；
//                 跳转播放时是 wx.openChannelsActivity 的 finderUserName。
//                 **单独存在时播不了视频**——它只是「哪个视频号」，不是「哪一条视频」；
//                 官方也没有「只传视频号 ID 就展示主页」这个能力（主页要用 wx.openChannelsUserProfile）。
//                 保留它只为兼容存量块，别据此承诺能看。
//     play-mode   仅视频号块：redirect=wx.openChannelsActivity 跳转打开（需要 channel-id +
//                 feed-id，无主体限制）；缺省 embed=<channel-video> 原位内嵌。
//     优先级 feed-id > feed-token > channel-id。后两者是兼容与跨主体通道，
//     直接丢弃存量内容里的 channel-id 会让这些片段整块消失。
//   type="tencent" 腾讯视频块——vid 是唯一取片凭证（v.qq.com 播放页 page/ 与 .html 之间那段）。
//     渲染走 txv-video 插件；插件未在 app.json 声明的部署上该块渲染不出来（与 company-video
//     的 tencent 档同一边界），所以编辑器侧就应劝阻未开启「腾讯视频档」的客户使用。
//   type="mp4" MP4 直链块——src 是可直接播放的 MP4 地址（上传到对象存储的或客户自备 CDN）。
//     正式版要求 src 的域名在小程序「业务域名」白名单内（与公司视频 url 档同一边界）。
export interface RichSegment {
  type: 'html' | 'video'
  // html 片段；video 段时为「展示用主标识」：
  // channels = feedId || feedToken || channelId，tencent = vid，mp4 = src（供旧调用方直接取值）
  content: string
  feedId?: string
  feedToken?: string
  channelId?: string
  /**
   * 视频号档播放方式：embed（缺省）/ redirect。
   * redirect 走 wx.openChannelsActivity 跳转打开，需要 channelId + feedId 同时存在；
   * 脏值与其他类型一律按 embed 处理（只认 redirect 这一个非默认值）。
   */
  playMode?: 'embed' | 'redirect'
  videoType?: 'channels' | 'tencent' | 'mp4'
  vid?: string
  src?: string
}

// 匹配 <wx-video ...> 或 <wx-video ... />，成对写法时闭合标签一并消费，
// 避免 </wx-video> 漏进后续 html 片段被 rich-text 渲染成可见文本。
// 属性不再写死在正则里（原写法只认 channel-id），改为整段捕获后按名提取，顺序无关。
const VIDEO_RE = /<wx-video\s+([^>]*?)\/?>(\s*<\/wx-video>)?/g

// 从属性串里取指定属性值；不存在或值为空都返回空串
function attr(attrs: string, name: string): string {
  const m = new RegExp(name + '="([^"]*)"').exec(attrs)
  return m ? m[1] : ''
}

// 图片宽度收口。
//
// 为什么必须在数据侧做、而不是写一条 wxss：`<rich-text nodes="…">` 里的节点**不是真实
// DOM**，微信把它按节点树自绘，外部样式表命中不了内部节点——只有节点自带的内联样式生效。
// 而编辑器（wangEditor 图片菜单 / 粘贴外链图）插进来的 `<img>` 只带原始像素尺寸，
// 一张 1200px 宽的图会把详情页撑出横向滚动条，用户看到的是一半内容加一条横滚条。
//
// 约束放在「渲染」这一步、而不是编辑器保存时，有两个不能绕开的理由：
//   1）存量内容（历史外链图、粘贴进来的图）也一起受益，不必回写数据库；
//   2）wangEditor 的图片节点**只序列化 width / height**（basic-modules 的 image
//      elemToHtml 硬编码了这两个键），max-width 之类写进节点会在下次保存时被丢掉——
//      也就是说「存进库里的 max-width」随时会被下一个编辑者抹掉，靠不住。
//      渲染侧补一次是幂等的，且永远成立。
const IMG_TAG_RE = /<img\b[^>]*>/gi
const IMG_HAS_MAX_WIDTH_RE = /max-width\s*:/i
const IMG_STYLE_ATTR_RE = /\sstyle\s*=\s*("([^"]*)"|'([^']*)')/i
const IMG_STYLE = 'max-width:100%;height:auto'

// 图片地址解析器由调用页传入 assetUrl。richtext.ts 刻意不 import request.ts：
// 后者在模块加载期取 getApp()（见 request.ts:13），纯函数模块被它拖进去后，
// 单测与冷启动都会踩到未初始化的 app。
export type ImageResolver = (src: string) => string

// 富文本保护判据：手机端纯文本框遇到 HTML 标签会显示源码，一保存还会把
// 图片 / <wx-video> 视频块整段冲成纯文本。这里只认「像 HTML 标签」的形态，
// 纯文本里的数学比较（A < B）不会被误判——标签必须以字母开头且以 > 收尾。
export function isRichText(v: unknown): boolean {
  if (typeof v !== 'string' || !v) return false
  // 标签名必须紧跟 < 或 </（不允许 `< B` 这类带空格的数学比较），
  // 属性段可选但必须以 > 收尾。
  return /<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^>]*)?\s*>/.test(v)
}

// 列表页只负责「快速识别 + 进入」，不展示富文本源码。把 HTML 摘要成一行纯文本：
// 图片 / 视频块留可见占位、解码常见实体、折叠空白、按字符截断（Array.from 兼容 emoji）。
export function plainTextPreview(v: unknown, max = 60): string {
  if (typeof v !== 'string' || !v) return ''
  const plain = v
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<wx-video\b[^>]*\/?>(?:[\s\S]*?<\/wx-video>)?/gi, ' [视频] ')
    .replace(/<img\b[^>]*\/?>/gi, ' [图片] ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6])>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(plain)
  if (chars.length <= max) return chars.join('')
  return chars.slice(0, max).join('') + '…'
}

/**
 * 把 <img src> 由「后端相对路径 / 裸对象键」翻成端上可访问的绝对 URL。
 *
 * 背景：富文本 HTML 从编辑器写入到公开接口下发，四个环节都不碰 img src——
 * 本地存储写进去的是 `/uploads/t/<cid>/xxx.jpg`，历史数据甚至只有裸文件名。
 * 小程序 <rich-text> 按节点树自绘，不认相对路径，加载失败后把 alt（文件名）
 * 当文字渲染出来，就是真机上「一排名.jpg」而不是图的那个现象。
 *
 * 规则与 assetUrl 同源：http(s) 原样、其余交给 resolver。data:/blob:/空串
 * 不交给 resolver——它们不是存储对象，拼接只会造出一个必 404 的地址。
 */
export function resolveRichImageSrc(src: string, resolve: ImageResolver): string {
  const s = src.trim()
  if (!s || /^(data:|blob:|javascript:)/i.test(s)) return src
  // 绝对 URL 在这里就地放行，不指望调用方的 resolver 幂等——
  // assetUrl 当然会原样返回，但 resolver 是外部传入的契约，不能默认它一定这么做。
  if (/^https?:\/\//i.test(s)) return s
  return resolve(s)
}

const IMG_SRC_ATTR_RE = /\ssrc\s*=\s*("([^"]*)"|'([^']*)')/i

// 把标签里的 src 属性值换掉，保留原有引号与其余属性顺序
function rewriteImgSrc(tag: string, resolve: ImageResolver): string {
  const m = IMG_SRC_ATTR_RE.exec(tag)
  if (!m) return tag
  const raw = m[2] !== undefined ? m[2] : m[3]
  const next = resolveRichImageSrc(raw, resolve)
  if (next === raw) return tag
  return tag.slice(0, m.index) + ` src=${m[1][0]}${next}${m[1][0]}` + tag.slice(m.index + m[0].length)
}

export function constrainImages(html: string, resolve?: ImageResolver): string {
  // 没有 <img> 就直接返回原串：绝大多数段落走这条路径，连正则都不跑
  if (!html || html.indexOf('<img') === -1) return html
  return html.replace(IMG_TAG_RE, (tag) => {
    // src 绝对化必须先做：否则「已有 max-width」早退会让带样式的图漏掉解析
    const out = resolve ? rewriteImgSrc(tag, resolve) : tag
    // 幂等：已有 max-width（客户自己写了宽度，或第二次经过这里）原样放过
    if (IMG_HAS_MAX_WIDTH_RE.test(out)) return out
    const m = IMG_STYLE_ATTR_RE.exec(out)
    if (m) {
      const quoted = m[1] // 含引号的原始值，如 "color:red"
      const quote = quoted[0]
      const cur = (m[2] !== undefined ? m[2] : m[3]).trim()
      const merged = cur ? (cur.endsWith(';') ? cur : cur + ';') + IMG_STYLE : IMG_STYLE
      // 用切片拼接而不是 String.replace：样式串里可能有 `$`（如 `$1`），
      // 会被当成替换模式而吞掉内容。
      return out.slice(0, m.index) + ` style=${quote}${merged}${quote}` + out.slice(m.index + m[0].length)
    }
    // 无 style：插在结束符之前（自闭合 `<img …/>` 与普通 `<img …>` 都可能出现）
    return out.replace(/\s*\/?>$/, (end) => ` style="${IMG_STYLE}"${end}`)
  })
}

export function parseRich(html: string, resolve?: ImageResolver): RichSegment[] {
  const segs: RichSegment[] = []
  if (!html) return segs
  let last = 0
  let m: RegExpExecArray | null
  while ((m = VIDEO_RE.exec(html)) !== null) {
    // type 缺省按 channels：存量内容（约早于本注释的版本）没有 type 属性
    const rawType = (attr(m[1], 'type') || 'channels').toLowerCase()
    const videoType = rawType === 'tencent' || rawType === 'mp4' ? rawType : 'channels'
    const feedId = attr(m[1], 'feed-id')
    const feedToken = attr(m[1], 'feed-token')
    const channelId = attr(m[1], 'channel-id')
    const vid = attr(m[1], 'vid')
    const src = attr(m[1], 'src')
    // 播放方式只对视频号块有意义；缺省/脏值都归到 embed（存量内容没有这个属性）。
    // 跳转需要 channel-id + feed-id 两个参数，缺一个就回落内嵌——让视频还能看，
    // 比摆一张点不动的卡片强（后台保存时已校验，这里只防手工改过的数据）。
    const rawPlayMode = (attr(m[1], 'play-mode') || '').toLowerCase()
    const playMode: 'embed' | 'redirect' =
      videoType === 'channels' && rawPlayMode === 'redirect' && channelId && feedId
        ? 'redirect'
        : 'embed'
    // 各类型取片凭证齐全才构成视频块；否则标签是空的、渲染不出任何东西——
    // 当作普通文本留给 rich-text，否则会切出一个空白 video 段，把前后 html 无谓地割裂开。
    const playable =
      videoType === 'tencent' ? !!vid : videoType === 'mp4' ? !!src : !!(feedId || feedToken || channelId)
    if (!playable) continue
    if (m.index > last) {
      segs.push({ type: 'html', content: constrainImages(html.slice(last, m.index), resolve) })
    }
    segs.push({
      type: 'video',
      content:
        videoType === 'tencent' ? vid : videoType === 'mp4' ? src : feedId || feedToken || channelId,
      feedId,
      feedToken,
      channelId,
      playMode,
      videoType,
      vid,
      src,
    })
    last = VIDEO_RE.lastIndex
  }
  if (last < html.length) {
    segs.push({ type: 'html', content: constrainImages(html.slice(last), resolve) })
  }
  return segs
}

// 供 PC 管理端富文本编辑器插入视频号块时生成标准标记。
// channelId 可省略：只填 feed-id 就能播指定视频，视频号 ID 只是留档。
// playMode 只在跳转时输出属性：embed 是缺省语义，写出来等于把存量内容无谓改写一遍。
export function buildWxVideo(
  feedId: string,
  channelId = '',
  feedToken = '',
  playMode: 'embed' | 'redirect' = 'embed'
): string {
  const attrs: string[] = []
  if (feedId) attrs.push(`feed-id="${feedId}"`)
  if (feedToken) attrs.push(`feed-token="${feedToken}"`)
  if (channelId) attrs.push(`channel-id="${channelId}"`)
  if (playMode === 'redirect') attrs.push(`play-mode="redirect"`)
  return `<wx-video ${attrs.join(' ')}></wx-video>`
}
