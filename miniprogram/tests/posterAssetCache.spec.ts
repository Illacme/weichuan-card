// 海报缩略图本地缓存：远端清单是唯一真源，本地文件只是加速层。
// 这里钉住「版本号只跟海报有关」「失败不发版」「缓存坏了回落远端」三件事——
// 它们都不会报错，只会静默变慢或漏图，必须靠单测守。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const mocks = vi.hoisted(() => ({
  assetUrl: vi.fn((u: string) => (u ? `https://cdn.example.com${u.startsWith('/') ? '' : '/'}${u}` : '')),
}))
vi.mock('../utils/request', () => mocks)

let store: Record<string, any> = {}
let files: Set<string> = new Set()
let requests: string[] = []
let writes: any[] = []
let requestModes: string[] = []
let active = 0
let peak = 0
let failUrls: Set<string> = new Set()

beforeEach(async () => {
  vi.resetModules()
  mocks.assetUrl.mockClear()
  store = {}
  files = new Set()
  requests = []
    writes = []
    requestModes = []
  active = 0
  peak = 0
  failUrls = new Set()
  vi.stubGlobal('wx', {
    env: { USER_DATA_PATH: '/userdata' },
    getStorageSync: (k: string) => store[k] || '',
    setStorageSync: (k: string, v: any) => { store[k] = v },
    getFileSystemManager: () => ({
      accessSync: (p: string) => { if (!files.has(p)) throw new Error('ENOENT') },
      statSync: (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { size: 1 } },
      mkdirSync: () => {},
      writeFileSync: (dest: string, data: any) => { writes.push(data); files.add(dest) },
      writeFile: (o: any) => { writes.push(o.data); files.add(o.filePath); o.success && o.success({}) },
      unlinkSync: (p: string) => { files.delete(p) },
    }),
    // 走 request 合法域名，不引入 downloadFile 域名配置门槛
    getNetworkType: (o: any) => o.success({ networkType: 'wifi' }),
    request: (o: any) => {
      requests.push(o.url)
      requestModes.push(o.responseType)
      active++
      peak = Math.max(peak, active)
      const done = () => { active-- }
      if (failUrls.has(o.url)) {
        setTimeout(() => { done(); o.fail && o.fail({ errMsg: 'offline' }) }, 0)
        return
      }
      setTimeout(() => { done(); o.success({ statusCode: 200, data: new ArrayBuffer(8) }) }, 0)
    },
  })
})

function resp(overrides: any = {}) {
  return {
    code: 0,
    data: {
      assetsRev: 'rev-1',
      items: [
        { id: 'poster-a', thumb: '/t/a.jpg', file: '/f/a.jpg' },
        { id: 'poster-b', thumb: '/t/b.jpg', file: '/f/b.jpg' },
      ],
      backgrounds: [{ id: 'bg-a', file: '/t/bg-a.jpg' }],
      ...overrides,
    },
  }
}

async function load() {
  return await import('../utils/posterAssetCache')
}

describe('posterAssetCache · revision', () => {
  it('优先用后端 assetsRev，不被全库 version 牵连', async () => {
    const c = await load()
    expect(c.revisionOf(resp())).toBe('rev-1')
    expect(c.revisionOf({ code: 0, data: { version: 999, items: [], backgrounds: [] } })).toBe('')
  })

  it('老后端兜底口径与海报/背景一致，顺序与无关项不影响', async () => {
    const c = await load()
    const old = { code: 0, data: { items: resp().data.items, backgrounds: resp().data.backgrounds } }
    const rev = c.revisionOf(old)
    expect(rev).toMatch(/^[0-9a-f]{8}$/)
    const reordered = { code: 0, data: { items: [...resp().data.items].reverse(), backgrounds: resp().data.backgrounds, version: 99 } }
    expect(c.revisionOf(reordered)).toBe(rev)
    const changed = { code: 0, data: { items: [{ id: 'poster-a', thumb: '/t/a2.jpg' }], backgrounds: resp().data.backgrounds } }
    expect(c.revisionOf(changed)).not.toBe(rev)
  })

  it('只收缩略图 URL，原图不进缓存，且不重复', async () => {
    const c = await load()
    expect(c.posterThumbUrls(resp())).toEqual([
      'https://cdn.example.com/t/a.jpg',
      'https://cdn.example.com/t/b.jpg',
      'https://cdn.example.com/t/bg-a.jpg',
    ])
  })
})

describe('posterAssetCache · 增量同步', () => {
  it('首次下载全部缩略图，写清单；同 rev 第二次不再下载', async () => {
    const c = await load()
    const first = await c.syncPosterAssets(resp())
    expect(first).toEqual({ rev: 'rev-1', downloaded: 3, cached: 3, failed: 0, skipped: 0, network: 'wifi' })
    expect(requests).toHaveLength(3)
    expect(requestModes).toEqual(['arraybuffer', 'arraybuffer', 'arraybuffer'])
    expect(writes.every((b) => b && b.byteLength > 0)).toBe(true)
    expect(store['posterAssetManifest:v1'].rev).toBe('rev-1')
    expect(Object.keys(store['posterAssetManifest:v1'].files)).toHaveLength(3)
    expect([...files][0]).toContain('/userdata/poster-thumbs/')

    // 同一份清单：命中本地文件，零下载
    c.clearPosterAssetMemory()
    const second = await c.syncPosterAssets(resp())
    expect(second.cached).toBe(3)
    expect(requests).toHaveLength(3)
  })

  it('换图只下载变化的那张，旧图继续用本地文件', async () => {
    const c = await load()
    await c.syncPosterAssets(resp())
    const before = { ...store['posterAssetManifest:v1'].files }
    requests = []
    writes = []
    requestModes = []
    const next = resp({ assetsRev: 'rev-2', items: [
      { id: 'poster-a', thumb: '/t/a2.jpg', file: '/f/a2.jpg' },
      { id: 'poster-b', thumb: '/t/b.jpg', file: '/f/b.jpg' },
    ] })
    const r = await c.syncPosterAssets(next)
    expect(r.rev).toBe('rev-2')
    expect(requests).toEqual(['https://cdn.example.com/t/a2.jpg'])
    c.clearPosterAssetMemory()
    const after = store['posterAssetManifest:v1'].files
    expect(after['https://cdn.example.com/t/b.jpg']).toBe(before['https://cdn.example.com/t/b.jpg'])
  })

  it('部分失败保留旧 rev，成功的先落清单，失败的下次还能重试', async () => {
    const c = await load()
    await c.syncPosterAssets(resp())
    requests = []
    writes = []
    requestModes = []
    c.clearPosterAssetMemory()
    failUrls.add('https://cdn.example.com/t/a2.jpg')
    const next = resp({ assetsRev: 'rev-2', items: [
      { id: 'poster-a', thumb: '/t/a2.jpg', file: '/f/a2.jpg' },
      { id: 'poster-b', thumb: '/t/b.jpg', file: '/f/b.jpg' },
    ] })
    const r = await c.syncPosterAssets(next)
    expect(r).toEqual({ rev: 'rev-1', downloaded: 0, cached: 2, failed: 1, skipped: 0, network: 'wifi' })
    c.clearPosterAssetMemory()
    expect(store['posterAssetManifest:v1'].rev).toBe('rev-1')
    expect(store['posterAssetManifest:v1'].files['https://cdn.example.com/t/a2.jpg']).toBeUndefined()

    // 失败项没被钉死：网络恢复后再同步会重试
    requests = []
    writes = []
    requestModes = []
    failUrls.clear()
    await c.clearPosterAssetMemory()
    await c.syncPosterAssets(next)
    expect(requests).toEqual(['https://cdn.example.com/t/a2.jpg'])
  })

  it('清单缩小的图会从用户文件目录删掉', async () => {
    const c = await load()
    await c.syncPosterAssets(resp())
    const gone = store['posterAssetManifest:v1'].files['https://cdn.example.com/t/b.jpg']
    expect(files.has(gone)).toBe(true)
    await c.syncPosterAssets(resp({ assetsRev: 'rev-3', items: [{ id: 'poster-a', thumb: '/t/a.jpg', file: '/f/a.jpg' }] }))
    expect(files.has(gone)).toBe(false)
  })

  it('并发封顶 4：不能让 100 张缩略图抢画布图', async () => {
    const c = await load()
    const many = Array.from({ length: 12 }, (_, i) => ({ id: 'p-' + i, thumb: '/t/' + i + '.jpg' }))
    await c.syncPosterAssets(resp({ assetsRev: 'rev-many', items: many, backgrounds: [] }))
    expect(peak).toBeLessThanOrEqual(4)
    expect(peak).toBeGreaterThan(1)
  })

  it('蜂窝只补当前会看到的图，rev 不推进；之后 Wi-Fi 再补齐', async () => {
    const c = await load()
    const essential = ['https://cdn.example.com/t/a.jpg']
    const r1 = await c.syncPosterAssets(resp(), { networkType: '4g', essential })
    expect(r1).toEqual({ rev: '', downloaded: 1, cached: 1, failed: 0, skipped: 2, network: '4g' })
    expect(requests).toEqual(essential)

    c.clearPosterAssetMemory()
    const r2 = await c.syncPosterAssets(resp(), { networkType: 'wifi' })
    expect(r2).toEqual({ rev: 'rev-1', downloaded: 2, cached: 3, failed: 0, skipped: 0, network: 'wifi' })
    expect(requests).toHaveLength(3)
  })

  it('逐张上报进度，页面可以给一行固定提示而不是让用户干等', async () => {
    const c = await load()
    const progress: string[] = []
    await c.syncPosterAssets(resp(), {
      onProgress: (done, total) => progress.push(done + '/' + total),
    })
    expect(progress).toEqual(['1/3', '2/3', '3/3'])
  })
})

describe('posterAssetCache · 解析', () => {
  it('本地文件在就用本地；文件被清掉就回落远端', async () => {
    const c = await load()
    await c.syncPosterAssets(resp())
    c.clearPosterAssetMemory()
    const url = 'https://cdn.example.com/t/a.jpg'
    const local = store['posterAssetManifest:v1'].files[url]
    expect(c.resolveThumb(url)).toBe(local)
    files.delete(local)
    expect(c.resolveThumb(url)).toBe(url)
  })

  it('没有 wx.env / 文件系统时原样返回远端', async () => {
    const c = await load()
    ;(globalThis as any).wx = { getStorageSync: () => '' }
    expect(c.resolveThumb('https://cdn.example.com/t/a.jpg')).toBe('https://cdn.example.com/t/a.jpg')
    const r = await c.syncPosterAssets(resp())
    // 拿不到网络类型时按非 Wi-Fi 处理：一张不偷偷下，rev 不推进
    expect(r).toEqual({ rev: '', downloaded: 0, cached: 0, failed: 0, skipped: 3, network: 'unknown' })
  })
})

describe('posterAssetCache · 部署配置成本', () => {
  it('用 request + ArrayBuffer，不新增 downloadFile 合法域名要求', () => {
    const src = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../utils/posterAssetCache.ts'),
      'utf8'
    )
    const active = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(active).toContain("responseType: 'arraybuffer'")
    expect(active).toContain('writeFileSync')
    expect(active).not.toContain('wx.downloadFile')
  })
})
