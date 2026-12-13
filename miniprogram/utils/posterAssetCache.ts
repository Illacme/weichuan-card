// 海报缩略图本地缓存：远端 URL 仍是唯一真源，本地文件只是加速层。
//
// 为什么不做进代码包：59 张海报缩略图 644KiB + 51 张背景缩略图 428KiB，
// 加上小程序现有生产代码约 1MB，会顶破主包 2MB 上限；全部打进分包则
// 首进下载 1MB，而且新图必须重新提审。这里改成「清单驱动增量缓存」：
// 后端下发只覆盖海报+背景的 assetsRev，端上把缺的缩略图下到用户文件目录，
// 清单写回 storage 的只是 URL→本地路径映射（二进制不进 storage）。
//
// 下载走 wx.request + writeFile（ArrayBuffer），不用 wx.downloadFile：
// 内置素材的地址都是 /api/assets/file/...，拼上 baseUrl 后就是已在微信后台
// 登记过的 request 合法域名。用 downloadFile 会额外要求配 downloadFile 域名，
// 等于把「首装即用」变成「先去后台加一条规则」，违背产品默认值原则。
//
// 所有失败都静默降级为远端 URL：清缓存 / 文件被回收 / 老后端没下发 rev
// 都只是「没变快」，绝不能变成裂图或卡住首屏。
import { assetUrl } from './request'

const MANIFEST_KEY = 'posterAssetManifest:v1'
const SUB_DIR = 'poster-thumbs'
const MAX_CONCURRENT = 4

export interface PosterAssetManifest {
  rev: string
  files: Record<string, string>
}

// storage 读一次就够：一页里会解析几十个缩略图，每次都同步读一遍清单
// 会把首屏拖慢。写清单后主动清掉这份内存副本。
let memory: PosterAssetManifest | null = null

export function clearPosterAssetMemory(): void {
  memory = null
}

function emptyManifest(): PosterAssetManifest {
  return { rev: '', files: {} }
}

export function readManifest(): PosterAssetManifest {
  if (memory) return memory
  try {
    const raw = wx.getStorageSync(MANIFEST_KEY)
    if (raw && typeof raw === 'object') {
      memory = {
        rev: typeof raw.rev === 'string' ? raw.rev : '',
        files: raw.files && typeof raw.files === 'object' ? raw.files : {},
      }
      return memory
    }
  } catch (e) {
    // 存储不可用（隐私模式 / 已满）：当作没缓存，继续走远端
  }
  memory = emptyManifest()
  return memory
}

function writeManifest(m: PosterAssetManifest): void {
  memory = m
  try {
    wx.setStorageSync(MANIFEST_KEY, m)
  } catch (e) {
    // 写不进去只影响下次启动的加速，不影响本次出图
  }
}

function fileManager(): any {
  try {
    return typeof wx.getFileSystemManager === 'function' ? wx.getFileSystemManager() : null
  } catch (e) {
    return null
  }
}

function userDataPath(): string {
  try {
    const env = (wx as any).env
    return env && typeof env.USER_DATA_PATH === 'string' ? env.USER_DATA_PATH : ''
  } catch (e) {
    return ''
  }
}

// 用 URL 的两个 32 位散列拼文件名：真实 URL 可能带查询串、斜杠和中文，
// 直接当文件名会踩非法字符；单散列碰撞概率虽低，双散列更省心。
function fileKey(url: string): string {
  let a = 2166136261
  let b = 5381
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i)
    a = Math.imul(a ^ c, 16777619)
    b = Math.imul(b * 33 ^ c, 16777619)
  }
  return (a >>> 0).toString(16) + '-' + (b >>> 0).toString(16)
}

function localPathOf(url: string): string {
  const root = userDataPath()
  if (!root) return ''
  const m = /\.([a-zA-Z0-9]+)(?:\?|$)/.exec(url)
  const ext = m ? m[1].toLowerCase() : 'jpg'
  return root + '/' + SUB_DIR + '/' + fileKey(url) + '.' + ext
}

function fileExists(p: string): boolean {
  if (!p) return false
  const mgr = fileManager()
  if (!mgr) return false
  try {
    if (typeof mgr.accessSync === 'function') {
      mgr.accessSync(p)
      return true
    }
    if (typeof mgr.statSync === 'function') {
      return !!mgr.statSync(p)
    }
  } catch (e) {
    // 文件被微信清理了：当没缓存，回落远端
  }
  return false
}

// 端上兜底 revision（老后端还没下发 assetsRev 时）：口径与服务端一致，
// 只用 poster/background 的 id + 缩略图路径，排序后取稳定散列。
// 注意这是 JS 散列，不需要和 Go 的 sha256 一致——它只在老后端场景生效，
// 升级到新后端后 assetsRev 字段会接管，最多多同步一次。
export function revisionOf(resp: any): string {
  const d = resp && resp.code === 0 && resp.data ? resp.data : {}
  if (typeof d.assetsRev === 'string' && d.assetsRev) return d.assetsRev
  const rows: string[] = []
  const push = (kind: string, list: any) => {
    if (!Array.isArray(list)) return
    list.forEach((it: any) => {
      if (!it || !it.id) return
      const p = it.thumb || it.file || ''
      rows.push(kind + '|' + it.id + '|' + p)
    })
  }
  push('poster', d.items)
  push('background', d.backgrounds)
  if (!rows.length) return ''
  rows.sort()
  let h = 2166136261
  const joined = rows.join('\n') + '\n'
  for (let i = 0; i < joined.length; i++) {
    h = Math.imul(h ^ joined.charCodeAt(i), 16777619)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

// 只缓存缩略图：items[].file 是 640×920 原图，给画布出图用，不进缓存层。
export function posterThumbUrls(resp: any): string[] {
  const d = resp && resp.code === 0 && resp.data ? resp.data : {}
  const urls: string[] = []
  const push = (list: any) => {
    if (!Array.isArray(list)) return
    list.forEach((it: any) => {
      const u = assetUrl(it && (it.thumb || it.file))
      if (u && urls.indexOf(u) === -1) urls.push(u)
    })
  }
  push(d.items)
  push(d.backgrounds)
  return urls
}

// WXML / canvas 都用它拿地址：有本地文件且真在，就用本地；否则原样回远端。
export function resolveThumb(url: string): string {
  if (!url || !/^https?:\/\//i.test(url)) return url
  const local = readManifest().files[url]
  return local && fileExists(local) ? local : url
}

function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  return new Promise((resolve) => {
    const out = new Array<R>(items.length)
    if (!items.length) {
      resolve(out)
      return
    }
    let next = 0
    let done = 0
    const worker = async () => {
      while (true) {
        const i = next++
        if (i >= items.length) break
        out[i] = await fn(items[i])
        done++
        if (done === items.length) resolve(out)
      }
    }
    // 并发封顶：110 张一起发会抢画布那三张真实出图需要的图
    for (let i = 0; i < Math.min(limit, items.length); i++) {
      void worker()
    }
  })
}

function downloadOne(url: string): Promise<string> {
  return new Promise((resolve) => {
    const dest = localPathOf(url)
    const mgr = fileManager()
    if (!dest || !mgr || typeof wx.request !== 'function') {
      resolve('')
      return
    }
    try {
      mgr.mkdirSync(dest.slice(0, dest.lastIndexOf('/')), true)
    } catch (e) {
      // 目录已存在会抛错，忽略；真建不出来下面 writeFile 也会失败并回落远端
    }
    const wrote = () => resolve(fileExists(dest) ? dest : '')
    wx.request({
      url,
      // 图片是二进制：不指定 arraybuffer 会被当字符串解码，写出来的文件必坏
      responseType: 'arraybuffer',
      success: (res: any) => {
        if (!res || res.statusCode !== 200 || !res.data) {
          resolve('')
          return
        }
        try {
          if (fileExists(dest)) mgr.unlinkSync(dest)
          if (typeof mgr.writeFileSync === 'function') {
            mgr.writeFileSync(dest, res.data, 'binary')
            wrote()
          } else {
            mgr.writeFile({
              filePath: dest,
              data: res.data,
              success: wrote,
              fail: () => resolve(''),
            })
          }
        } catch (e) {
          resolve('')
        }
      },
      fail: () => resolve(''),
    })
  })
}

function pruneRemoved(wanted: string[], oldFiles: Record<string, string>, nextFiles: Record<string, string>): void {
  const mgr = fileManager()
  if (!mgr || typeof mgr.unlinkSync !== 'function') return
  const kept = Object.keys(nextFiles).map((u) => nextFiles[u])
  Object.keys(oldFiles).forEach((u) => {
    if (wanted.indexOf(u) !== -1) return
    const p = oldFiles[u]
    if (p && kept.indexOf(p) === -1) {
      try {
        mgr.unlinkSync(p)
      } catch (e) {
        // 已经不在了就算清掉了，不影响清单
      }
    }
  })
}

export interface SyncOptions {
  // 蜂窝网络下只同步「当前会看到」的几张；传空数组则本次完全跳过。
  // 微信自己的分包预下载也默认只在 Wi-Fi 下做，这里沿用同一口径——
  // 1MB 的首次预热不该悄悄花掉用户的手机流量。
  essential?: string[]
  // 单测注入网络类型用；真机走 wx.getNetworkType。
  networkType?: string
  onProgress?: (done: number, total: number) => void
}

export interface SyncResult {
  rev: string
  // 本次真正下载成功的张数：页面据此决定要不要给「已优化」提示，
  // 已经是热缓存时不能每次进页面都弹一句。
  downloaded: number
  cached: number
  failed: number
  // 因为网络策略没下载的张数：>0 表示缓存还没完整，rev 不会推进
  skipped: number
  network: string
}

function currentNetwork(injected?: string): Promise<string> {
  if (injected) return Promise.resolve(injected)
  return new Promise((resolve) => {
    try {
      if (typeof wx.getNetworkType !== 'function') {
        resolve('unknown')
        return
      }
      wx.getNetworkType({
        success: (r: any) => resolve((r && r.networkType) || 'unknown'),
        fail: () => resolve('unknown'),
      })
    } catch (e) {
      resolve('unknown')
    }
  })
}

// 后台增量同步：缺什么下什么；全部成功后才把 rev 推到新值。
// 部分失败 / 蜂窝只同步了部分图时都保留旧 rev（下次还会补完），
// 但把已成功的条目先写进清单，避免一次网络抖动让已经下好的图下次又重下。
export async function syncPosterAssets(resp: any, opts: SyncOptions = {}): Promise<SyncResult> {
  const rev = revisionOf(resp)
  const all = posterThumbUrls(resp)
  const old = readManifest()
  if (!rev || !all.length) {
    return { rev: old.rev, downloaded: 0, cached: Object.keys(old.files).length, failed: 0, skipped: 0, network: 'unknown' }
  }

  const network = await currentNetwork(opts.networkType)
  const wifi = network === 'wifi'
  // unknown 也按非 Wi-Fi 处理：宁可少缓存，不在用户不知情时跑流量。
  const wanted = wifi ? all : (opts.essential || []).filter((u) => all.indexOf(u) !== -1)
  const skipped = all.length - wanted.length

  const files: Record<string, string> = {}
  all.forEach((u) => {
    const p = old.files[u]
    if (p && fileExists(p)) files[u] = p
  })
  const missing = wanted.filter((u) => !files[u])

  if (!missing.length && old.rev === rev && !skipped) {
    return { rev, downloaded: 0, cached: Object.keys(files).length, failed: 0, skipped: 0, network }
  }
  if (!missing.length && !skipped) {
    writeManifest({ rev, files })
    pruneRemoved(all, old.files, files)
    return { rev, downloaded: 0, cached: Object.keys(files).length, failed: 0, skipped: 0, network }
  }

  let done = 0
  const results = await mapLimit(missing, MAX_CONCURRENT, (u: string) =>
    downloadOne(u).then((path) => {
      done++
      if (opts.onProgress) opts.onProgress(done, missing.length)
      return path
    })
  )
  let failed = 0
  missing.forEach((u, i) => {
    if (results[i]) files[u] = results[i]
    else failed++
  })

  const next: PosterAssetManifest = { rev: failed || skipped ? old.rev : rev, files }
  writeManifest(next)
  // 按完整清单清理，不能按 wanted——否则蜂窝下会把「这次没下的图」当成废弃文件删掉
  pruneRemoved(all, old.files, next.files)
  return {
    rev: next.rev,
    downloaded: missing.length - failed,
    cached: Object.keys(files).length,
    failed,
    skipped,
    network,
  }
}
