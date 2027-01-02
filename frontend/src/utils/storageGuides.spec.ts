import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DRIVER_GUIDES, CDN_GUIDES, S3_VARIANTS, SETUP_STEPS, MENU_GUIDES, TAB_GUIDES,
  STORAGE_FIELD_GUIDES, DELIVERY_FIELD_GUIDES, ARCHITECTURE_POINTS, DEFAULT_FACTS,
  STORAGE_GLOSSARY, DRIVER_LABELS, DRIVER_OPTIONS, driverGuide, cdnGuide,
} from './storageGuides'

// 这份表是「用户能自己配通」的底线：少一家地址、少一个字段说明，
// 用户就得去搜索引擎猜。所以按平台逐个守，而不是只看总数。

const officialHosts = [
  'aliyun.com', 'tencent.com', 'qiniu.com', 'cloudflare.com',
  'aws.amazon.com', 'huaweicloud.com', 'min.io',
]

function assertGuide(guide: { key: string; label: string; summary: string; when: string; credential: string; links: { label: string; url: string }[] }, minLinks: number) {
  expect(guide.label, `${guide.key} 缺显示名`).toBeTruthy()
  expect(guide.summary, `${guide.key} 缺一句话说明`).toBeTruthy()
  expect(guide.when, `${guide.key} 缺适用场景`).toBeTruthy()
  expect(guide.credential, `${guide.key} 缺凭据获取说明`).toBeTruthy()
  expect(guide.links.length, `${guide.key} 的官方地址不足`).toBeGreaterThanOrEqual(minLinks)
  for (const link of guide.links) {
    expect(link.url, `${guide.key} / ${link.label} 不是 https 地址`).toMatch(/^https:\/\//)
    expect(officialHosts.some((h) => link.url.includes(h)), `${link.url} 不是已知厂商官方域名`).toBe(true)
  }
}

describe('存储模块的产品化事实表', () => {
  it('每一种存储驱动都有用户可懂的说明；自建 MinIO 以外的都给出官方控制台与凭据地址', () => {
    expect(Object.keys(DRIVER_GUIDES).sort()).toEqual(['local', 'minio', 'oss', 's3'])
    for (const guide of Object.values(DRIVER_GUIDES)) {
      assertGuide(guide, guide.key === 'local' ? 0 : guide.key === 'minio' ? 2 : 3)
    }
    // 本地盘是默认，绝不能塞一个"去某云注册"的链接吓人
    expect(DRIVER_GUIDES.local.links).toHaveLength(0)
    expect(DRIVER_GUIDES.local.summary).toContain('服务器')
  })

  it('每一种 CDN 厂商都有官方地址，关闭状态不要求任何凭据', () => {
    expect(Object.keys(CDN_GUIDES).sort()).toEqual(['aliyun', 'cloudflare', 'cloudfront', 'edgeone', 'none', 'qiniu', 'tencent'])
    for (const guide of Object.values(CDN_GUIDES)) {
      assertGuide(guide, guide.key === 'none' ? 0 : 3)
    }
    expect(CDN_GUIDES.none.links).toHaveLength(0)
  })

  it('每家第三方平台的控制台 / 密钥 / 文档入口都点名给出，不只放一个首页链接', () => {
    const links = (g: { links: { label: string; url: string }[] }) => g.links.map((l) => `${l.label} ${l.url}`).join(' ')
    expect(links(DRIVER_GUIDES.oss)).toContain('oss.console.aliyun.com')
    expect(links(DRIVER_GUIDES.oss)).toContain('ram.console.aliyun.com/manage/ak')
    expect(links(DRIVER_GUIDES.s3)).toContain('console.cloud.tencent.com/cos')
    expect(links(DRIVER_GUIDES.s3)).toContain('console.cloud.tencent.com/cam/capi')
    expect(links(DRIVER_GUIDES.s3)).toContain('s3.console.aws.amazon.com')
    expect(links(DRIVER_GUIDES.s3)).toContain('dash.cloudflare.com')
    expect(links(DRIVER_GUIDES.s3)).toContain('portal.qiniu.com/user/key')
    expect(links(DRIVER_GUIDES.s3)).toContain('console.huaweicloud.com/obs')
    expect(links(CDN_GUIDES.cloudflare)).toContain('dash.cloudflare.com/profile/api-tokens')
    expect(links(CDN_GUIDES.cloudflare)).toContain('developers.cloudflare.com/cache/how-to/purge-cache')
    expect(links(CDN_GUIDES.cloudfront)).toContain('console.aws.amazon.com/cloudfront')
    expect(links(CDN_GUIDES.cloudfront)).toContain('private-content-trusted-signers.html')
    expect(links(CDN_GUIDES.qiniu)).toContain('developer.qiniu.com/fusion')
    expect(links(CDN_GUIDES.edgeone)).toContain('console.cloud.tencent.com/edgeone')
    expect(links(CDN_GUIDES.edgeone)).toContain('document/product/1552')
  })

  // EdgeOne 与腾讯云 CDN 是同一家公司的两个产品，端点、API 版本、必填参数全不同。
  // 界面若把两者写得像同一件事，管理员会照「腾讯云 CDN」的经验去填，结果刷新一直失败。
  it('EdgeOne 与腾讯云 CDN 的说明必须能区分开', () => {
    expect(CDN_GUIDES.edgeone.label).not.toEqual(CDN_GUIDES.tencent.label)
    // 必须点名「站点 ID」这一必填项，且提示它和腾讯云 CDN 不是一个产品
    expect(CDN_GUIDES.edgeone.credential).toContain('站点 ID')
    expect(CDN_GUIDES.edgeone.when).toContain('腾讯云 CDN')
    // 腾讯云 CDN 不需要资源标识，EdgeOne 需要——两者的说明不能互相复制
    expect(CDN_GUIDES.tencent.credential).toContain('资源标识不用填')
    expect(CDN_GUIDES.edgeone.credential).not.toContain('资源标识不用填')
  })

  it('S3 兼容厂商的端点示例覆盖五家，且是不带协议头的主机形式', () => {
    expect(S3_VARIANTS.map((v) => v.label)).toEqual([
      '腾讯云 COS', 'AWS S3', 'Cloudflare R2', '七牛云 Kodo', '华为云 OBS',
    ])
    for (const v of S3_VARIANTS) {
      expect(v.endpoint).not.toContain('https://')
      expect(v.endpoint).toContain('.')
      expect(v.note).toBeTruthy()
    }
  })

  it('存储与分发表单的每一项都有功能说明，密钥类还说明去哪拿', () => {
    for (const key of ['name', 'driver', 'endpoint', 'bucket', 'region', 'baseUrl', 'hostHeader', 'useSsl', 'publicRead', 'accessKey', 'secretKey', 'localDir']) {
      expect(STORAGE_FIELD_GUIDES[key]?.usage, `存储字段 ${key} 缺说明`).toBeTruthy()
    }
    for (const key of ['name', 'provider', 'domain', 'endpoint', 'resourceId', 'accessKey', 'secretKey']) {
      expect(DELIVERY_FIELD_GUIDES[key]?.usage, `分发字段 ${key} 缺说明`).toBeTruthy()
    }
    expect(STORAGE_FIELD_GUIDES.accessKey?.source).toContain('控制台')
    expect(STORAGE_FIELD_GUIDES.endpoint?.source).toContain('控制台')
    expect(DELIVERY_FIELD_GUIDES.resourceId?.source).toContain('Cloudflare')
  })

  // A3 守门：私有桶是受支持的配置，但它是「读侧」能力而不是「出参」能力。
  // 文案若退回「不支持私有桶」，用户会以为桶权限设错了；若漏掉 nginx reload，
  // 切换后匿名回源仍会 403，而界面看起来一切正常。
  it('私有桶说明强调地址不变、后端签名与回源配置需重载', () => {
    const text = Object.values(STORAGE_FIELD_GUIDES.publicRead).join('')
    expect(text).toContain('可关闭')
    expect(text).toContain('/uploads/')
    expect(text).toContain('现签后跳转')
    expect(text).toContain('重新加载 nginx')
    // 私有桶的读侧 302 会跳到桶域名：小程序海报取图要 downloadFile 白名单，
    // 手册早就写了但用户配置现场看不到，漏配的表现只是海报空白。
    expect(text).toContain('downloadFile 合法域名')
    expect(text).toContain('海报')
    expect(text).not.toContain('系统不接受私有桶')
    expect(text).not.toContain('当前固定为开启')
    expect(STORAGE_FIELD_GUIDES.bucket.note).not.toContain('只支持公开读桶')
  })

  it('架构叙事、默认事实、配置流程、术语与菜单说明都在，且流程能跳到真实页签', () => {
    expect(ARCHITECTURE_POINTS).toHaveLength(3)
    expect(DEFAULT_FACTS.join('')).toContain('初始状态：本地磁盘')
    expect(DEFAULT_FACTS.join('')).toContain('不填任何云账号')
    expect(STORAGE_GLOSSARY.length).toBeGreaterThanOrEqual(6)
    const tabs = new Set(['overview', 'storage', 'delivery', 'refresh', 'migration', 'binding', 'platform'])
    expect(SETUP_STEPS).toHaveLength(5)
    for (const step of SETUP_STEPS) {
      expect(tabs.has(step.tab), `流程第 ${step.no} 步指向不存在的页签`).toBe(true)
      expect(step.when).toBeTruthy()
      expect(step.body.length).toBeGreaterThan(20)
    }
    for (const path of ['/platform/storage-profiles', '/platform/backup', '/platform/settings']) {
      expect(MENU_GUIDES[path]?.desc, `菜单 ${path} 缺悬停说明`).toBeTruthy()
    }
    for (const key of tabs) expect(TAB_GUIDES[key]?.desc, `页签 ${key} 缺说明`).toBeTruthy()
    expect(TAB_GUIDES.refresh.title).toBe('CDN 缓存刷新')
  })

  it('未知驱动 / 厂商返回 null，界面不会拿别家的凭据说明冒充', () => {
    expect(driverGuide('unknown')).toBeNull()
    expect(cdnGuide('unknown')).toBeNull()
    expect(driverGuide('local')?.links).toHaveLength(0)
    expect(cdnGuide('none')?.links).toHaveLength(0)
  })

  // A1 热更新守门：连接信息（驱动/凭据/桶/基址）与 CDN 凭据保存即生效，
  // 文案里不能再叫管理员重启。目录类（upload_dir/mirror_dir）仍属启动配置，
  // 那部分"改完重启"的说明必须保留，不能一刀切删掉。
  it('连接信息与 CDN 凭据说明保存即生效，重启话术只留给目录类', () => {
    const liveTexts = [
      STORAGE_FIELD_GUIDES.driver.note!,
      DELIVERY_FIELD_GUIDES.provider.note!,
      SETUP_STEPS.find((s) => s.tab === 'binding')!.body,
      TAB_GUIDES.platform.desc,
    ]
    for (const text of liveTexts) {
      expect(text).toContain('保存即生效')
      // "无需重启"里的"需重启"是子串，不能误判；只挡明确要求重启的旧话术。
      expect(text).not.toContain('必须重启')
      expect(text).not.toContain('后重启')
      expect(text).not.toContain('再重启')
      expect(text).not.toContain('改完重启')
    }
    // 目录字段仍明确要重启，避免管理员以为换目录也能热更新。
    expect(STORAGE_FIELD_GUIDES.localDir.note).toContain('重启')
  })

  // 「平台自身配置」会被读成「平台给所有企业的默认配置」，而真正的全局默认在
  // 「绑定关系」页签（tenant_id=0 那条）。本页只管这台服务器的目录/上传/备份。
  // 名字必须点明「服务器」，描述必须主动消歧，否则管理员会来错地方找默认配置。
  it('平台页签点明「服务器」，并主动与「全局默认」区分开', () => {
    expect(TAB_GUIDES.platform.title).toBe('服务器与上传')
    expect(TAB_GUIDES.platform.desc).toContain('服务器')
    expect(TAB_GUIDES.platform.desc).toContain('不是「所有企业的默认配置」')
    // 消歧必须指向真正的全局默认在哪，只说「不是」等于把人悬在半路
    expect(TAB_GUIDES.platform.desc).toContain('绑定关系')
    // 旧名不能再出现在任何引导文案里
    expect(TAB_GUIDES.platform.title).not.toContain('平台自身配置')
    expect(STORAGE_FIELD_GUIDES.localDir.note).not.toContain('平台自身配置')
  })

  // 引导的价值在于「照着点就能配完」。新增厂商时最容易只补 links、忘了写 steps，
  // 于是又退回「一段说明 + 一堆链接」让用户自己对号入座。这里钉住：
  // 凡是需要账号的平台，都必须给出可执行步骤。
  it('需要账号的每家平台都给到可执行步骤，而不是只堆链接', () => {
    const needSteps = [
      ...['minio', 'oss', 's3'].map((k) => ({ kind: '存储', key: k, guide: DRIVER_GUIDES[k] })),
      ...['aliyun', 'tencent', 'edgeone', 'qiniu', 'cloudflare', 'cloudfront']
        .map((k) => ({ kind: 'CDN', key: k, guide: CDN_GUIDES[k] })),
    ]
    for (const { kind, key, guide } of needSteps) {
      expect(guide.steps?.length, `${kind} ${key} 缺操作步骤`).toBeGreaterThanOrEqual(2)
      for (const s of guide.steps!) {
        expect(s.action, `${kind} ${key} 有步骤没写动作`).toBeTruthy()
        // 链接只放 https，别把 http 或相对路径写进来
        if (s.url) expect(s.url.startsWith('https://'), `${kind} ${key} 步骤链接必须 https`).toBe(true)
      }
      // 至少要有一步告诉用户「填到哪个字段」，否则步骤只是说明书的另一种排版
      expect(
        guide.steps!.some((s) => !!s.fill),
        `${kind} ${key} 没有任何一步说明填到哪个字段`,
      ).toBe(true)
    }

    // 不需要账号的两家不写步骤（写了反而是噪音）
    expect(DRIVER_GUIDES.local.steps).toBeUndefined()
    expect(CDN_GUIDES.none.steps).toBeUndefined()
  })

  it('驱动名表只有一份，且短到不会撑破下拉面板', () => {
    // 曾经三个组件各写一份：同一个 s3 分别叫「S3 兼容云」「S3（腾讯云 COS 等）」
    // 「S3 兼容存储」，管理员会以为是三种不同的东西。现在统一在这里，缺一个就红。
    expect(Object.keys(DRIVER_LABELS).sort()).toEqual(['local', 'minio', 'oss', 's3'])
    expect(DRIVER_OPTIONS.map((o) => o.value).sort()).toEqual(['local', 'minio', 'oss', 's3'])
    for (const [k, v] of Object.entries(DRIVER_LABELS)) {
      expect(v, `${k} 的显示名是空的`).toBeTruthy()
      // 长度是硬约束：下拉面板按最宽选项撑开，设置页每行只有约 320px，
      // s3 曾写成 40 多字，面板宽到 528px 后 popper 翻到左侧盖住标签列
      // （见 SettingRow.vue 的 2026-10-23 实测）。完整说明走 FieldHelp，不挤在下拉里。
      expect(v.length, `${k} 的显示名太长，会把下拉面板撑破`).toBeLessThanOrEqual(12)
    }
    for (const o of DRIVER_OPTIONS) {
      expect(o.label.length, `${o.value} 的下拉文案太长，会把下拉面板撑破`).toBeLessThanOrEqual(24)
    }
    // 下拉必须能让人认领自己那一家：只写协议名（「S3 兼容」）等于没说覆盖谁
    expect(DRIVER_OPTIONS.find((o) => o.value === 's3')!.label).toContain('COS')
  })

  it('「存储方式」的说明讲清 S3 兼容是一套协议、覆盖多家，而不是只有三家', () => {
    const src = STORAGE_FIELD_GUIDES.driver.source || ''
    // 用户真问过「常用的对象存储就只有 3 家吗」——3 是驱动数，不是可接厂商数。
    // 说明里必须点明这是协议，并列出足够多的厂商名，让人知道自己那家能接。
    expect(src).toContain('不是某一家厂商')
    for (const vendor of ['腾讯云 COS', '华为云 OBS', '七牛云', 'AWS S3', 'Cloudflare R2']) {
      expect(src, `说明里没提 ${vendor}，用它的人会以为不支持`).toContain(vendor)
    }
  })

  it('菜单与字段说明只讲用户价值与操作，不泄漏内部迭代号、架构名或实现细节', () => {
    const copies: [string, string][] = Object.entries(MENU_GUIDES).map(
      ([path, g]) => [`菜单 ${path}`, `${g.desc}\n${g.detail}`],
    )
    for (const [key, g] of Object.entries(TAB_GUIDES)) copies.push([`页签 ${key}`, g.desc])
    for (const [key, g] of Object.entries(STORAGE_FIELD_GUIDES)) {
      copies.push([`字段 ${key}`, [g.usage, g.source, g.rules, g.note].filter(Boolean).join('\n')])
    }
    for (const [key, g] of Object.entries(DELIVERY_FIELD_GUIDES)) {
      copies.push([`字段 ${key}`, [g.usage, g.source, g.rules, g.note].filter(Boolean).join('\n')])
    }
    for (const g of STORAGE_GLOSSARY) copies.push([`名词 ${g.term}`, g.meaning])
    // 菜单说明绝不写接口/模块这类架构词；字段帮助允许「刷新接口地址」这类真实配置项名称
    const menuJargon = /接口|模块|底层/
    const sharedJargon = /01\d{2}|独立证书墙|互不重复|经典业绩|全屏看大图|企业门户页|裸键|埋点|租户|scene=|staffId=|companyId|reload/
    for (const [where, copy] of copies) {
      expect(copy, `${where} 的说明里混入了内部迭代号`).not.toMatch(/01\d{2}/)
      expect(copy, `${where} 的说明里混入了工程实现术语`).not.toMatch(sharedJargon)
      if (where.startsWith('菜单 ')) {
        expect(copy, `${where} 的说明里混入了架构词`).not.toMatch(menuJargon)
      }
    }
  })
})

// 视觉归属规则：企业统一风格与配色同时作用于两页；背景 / 模块变体 / 分享封面与
// 员工个人自选样式只对员工名片页生效，企业门户页的门面内容来自「公司信息」与企业内容。
// 代码上两页早已分开，把真实边界写进四处帮助与菜单说明，不让管理员误判配置作用范围。
describe('两页视觉归属规则的帮助文案', () => {
  const HERE = dirname(fileURLToPath(import.meta.url))
  const src = (rel: string) => readFileSync(resolve(HERE, '../', rel), 'utf8')

  it('外观风格页签与使用说明讲清企业主题两页共用、其余项只对员工页生效', () => {
    expect(src('views/content/MpSettings.vue')).toContain(
      '企业统一的风格与配色同时作用于员工名片页与企业门户页',
    )
    expect(src('views/content/MpSettings.vue')).toContain(
      '其余项与员工个人自选样式只对员工名片页生效，不改变企业门户页',
    )
    expect(src('views/content/MpTheme.vue')).toContain(
      '这里的企业风格与配色同时作用于员工名片页与企业门户页',
    )
    expect(src('views/content/MpTheme.vue')).toContain(
      '员工自选样式只作用于员工自己的名片页，不改变企业门户页',
    )
  })

  it('企业门户页讲清四项配置的真实去向与门户页形象专属设置', () => {
    expect(src('views/content/MpOrgIdentity.vue')).toContain(
      '员工「我的」页首屏与平台门户企业卡片在页末「其他展示位置」展开',
    )
    expect(src('views/content/MpOrgIdentity.vue')).toContain(
      '员工在个人名片页自选的风格不会影响门户页',
    )
    expect(src('views/content/PortalFaceConfig.vue')).toContain(
      '这里的所有设置只作用于企业门户页，不改变员工名片页',
    )
    expect(src('views/Employees.vue')).toContain(
      '自选样式只作用于该员工的个人名片页，不改变企业门户页的统一形象',
    )
  })

  it('菜单悬停说明也同步两页边界，且不混入内部术语', () => {
    expect(MENU_GUIDES['/content/mp-settings'].detail).toContain(
      '外观风格里的企业风格与配色同时作用于员工名片页与小程序企业主页；员工个人自选样式只影响员工名片页',
    )
    expect(MENU_GUIDES['/employees'].detail).toContain(
      '只影响员工个人名片页，不改变小程序企业主页的统一形象',
    )
  })
})
