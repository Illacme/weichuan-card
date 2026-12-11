// CDN 厂商的界面侧事实表。
//
// 与后端 storage 包同源（CDNProviders / CDNProviderNeedsResource / CDNProviderNeedsKeyPair），
// 加厂商或改某家的凭据形态时必须两边一起改——界面据此决定显示哪些输入框、
// 「CDN 刷新」页据此点名还缺哪几项。
export const CDN_PROVIDERS = ['aliyun', 'tencent', 'edgeone', 'qiniu', 'cloudflare', 'cloudfront']

// 未选厂商时后端按 aliyun 处理（storage.normalizeCDNProvider），界面同步显示，不说「未设置」
export const CDN_DEFAULT_PROVIDER = 'aliyun'

// 中文名：设置页下拉里拼成「值（中文名）」。
// **长度是硬约束**：选项面板按最宽候选撑开，而每行选择框左侧到视口右边只有约 320px，
// 超过约 14 个全角字符就会翻到选择框左侧盖住标签列（详见 SettingRow 的 OPTION_LABELS 注释）。
// 所以这里只放品牌名，各家要填什么写在行内 description 与「CDN 刷新」页的提示里。
export const CDN_PROVIDER_LABELS: Record<string, string> = {
  aliyun: '阿里云',
  tencent: '腾讯云',
  edgeone: 'EdgeOne',
  qiniu: '七牛云',
  cloudflare: 'Cloudflare',
  cloudfront: 'AWS CloudFront',
}

// 需要「资源标识」的厂商：Cloudflare 填 Zone ID、CloudFront 填 Distribution ID、
// EdgeOne 填站点 ID（zone-xxx）。其余三家按提交 URL 的域名自己定位加速域名。
export const CDN_RESOURCE_PROVIDERS = ['cloudflare', 'cloudfront', 'edgeone']

// 用不到 AccessKeyId 的厂商：Cloudflare 只认一个 API Token（填在 AccessKeySecret 位）
export const CDN_NO_AK_PROVIDERS = ['cloudflare']

// 资源标识在各家的叫法与示例。表单占位与说明都按它取，避免把
// 「Cloudflare Zone ID」写死在输入框里、选了 EdgeOne 还提示填 Zone ID。
export const CDN_RESOURCE_HINTS: Record<string, { label: string; placeholder: string }> = {
  cloudflare: { label: 'Zone ID', placeholder: '例如 023e105f4ecef8ad9ca31a8372d0c353' },
  cloudfront: { label: 'Distribution ID', placeholder: '例如 E2QWRUHAPOMQZL' },
  edgeone: { label: '站点 ID', placeholder: '例如 zone-2noz78a8ev6k' },
}

export function cdnProviderLabel(v: string): string {
  const p = (v || '').trim()
  return CDN_PROVIDER_LABELS[p] || p
}

// 某厂商「资源标识」这一项该怎么称呼、填什么样子。不需要资源标识的厂商返回 null，
// 表单据此决定是否显示这一行——比「显示一个填了也没用的输入框」清楚。
export function cdnResourceHint(provider: string): { label: string; placeholder: string } | null {
  const p = (provider || '').trim()
  return CDN_RESOURCE_PROVIDERS.includes(p) ? (CDN_RESOURCE_HINTS[p] || { label: '资源标识', placeholder: '' }) : null
}
