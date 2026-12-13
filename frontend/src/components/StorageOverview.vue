<template>
  <div class="storage-overview">
    <!-- 默认视图只有三样东西：一句状态、一张三层小图、一个动作。
         流程 / 官方地址 / 名词解释全部收进按需展开区，避免把手册摊在首页。 -->
    <section class="ov-hero">
      <div class="ov-hero-text">
        <span class="ov-kicker">当前文件存放状态</span>
        <h3>{{ headline }}</h3>
        <p>{{ subline }}</p>
      </div>
      <div class="ov-hero-action">
        <el-button type="primary" size="large" @click="emit('goto', 'storage')">{{ actionText }}</el-button>
        <span v-if="isDefaultLocal" class="ov-hint">不接云也能正常使用</span>
      </div>
    </section>

    <section class="ov-flow" aria-label="整体架构">
      <div class="ov-node">
        <span>访客</span>
        <strong>手机 / 浏览器</strong>
      </div>
      <div class="ov-arrow">请求 →</div>
      <div class="ov-node" :class="cdnActive ? 'ov-node-on' : 'ov-node-off'">
        <span>CDN · 可选</span>
        <strong>{{ cdnLabel }}</strong>
      </div>
      <div class="ov-arrow">回源 →</div>
      <div class="ov-node ov-node-storage">
        <span>存储 · 必有</span>
        <strong>{{ storageLabel }}</strong>
      </div>
    </section>
    <p class="ov-flow-note">上面是请求方向（访客 → CDN → 存储）；文件按相反方向回到访客。上传不经过 CDN：后台直接把文件写进存储。</p>

    <!-- 访客实际拿到的地址：排查「图片打不开」时第一个要看的答案。
         结论完全来自后端按当前企业解析出的诊断字段，前端不再重算——旧版用
         platformProfile 自算，和 Resolver.OriginFor 会一致地错（测试全绿也照错不误）。 -->
    <div class="ov-origin">
      <span class="ov-origin-label">访客拿到的图片地址</span>
      <template v-if="!originReady">
        <span class="ov-origin-value">尚未选定具体企业，无法给出单一答案；请先在页面顶部选择企业。</span>
      </template>
      <template v-else-if="visitorOrigin">
        <span class="ov-origin-value">以 <code>{{ visitorOrigin }}</code> 开头</span>
      </template>
      <template v-else>
        <span class="ov-origin-value">与后台同域名，相对路径 <code>/uploads/…</code></span>
      </template>
      <span class="ov-origin-note">{{ originNote }}</span>
    </div>

    <p class="ov-usage">{{ usageLine }}</p>

    <div class="ov-help-bar">
      <span>要接云平台？展开看配置步骤、各家官方地址和名词解释。</span>
      <button class="ov-toggle" type="button" :aria-expanded="showHelp ? 'true' : 'false'" @click="showHelp = !showHelp">
        {{ showHelp ? '收起帮助 ↑' : '展开帮助 ↓' }}
      </button>
    </div>

    <div v-if="showHelp" class="ov-help">
      <section class="ov-help-section">
        <h4>配置步骤</h4>
        <div v-for="step in SETUP_STEPS" :key="step.no" class="ov-step">
          <span class="ov-step-no">{{ step.no }}</span>
          <span class="ov-step-name">{{ step.title }}</span>
          <span class="ov-step-when">{{ step.when }}</span>
          <button type="button" class="ov-step-link" @click="emit('goto', step.tab)">{{ step.action }} →</button>
        </div>
        <p class="ov-default-note">{{ DEFAULT_FACTS[0] }}</p>
      </section>

      <section class="ov-help-section">
        <h4>云平台官方地址</h4>
        <p class="ov-help-sub">点开是对应厂商的控制台或文档；在对应页签填配置项时，输入框旁的「?」还会告诉你这个值去哪拿。</p>
        <div v-for="guide in storageVendors" :key="guide.key" class="ov-vendor">
          <strong>{{ guide.label }}</strong>
          <span>{{ guide.summary }}</span>
          <a v-for="link in guide.links" :key="link.url" :href="link.url" target="_blank" rel="noopener noreferrer">{{ link.label }} ↗</a>
        </div>
        <div v-for="guide in cdnVendors" :key="guide.key" class="ov-vendor">
          <strong>{{ guide.label }}（CDN）</strong>
          <span>{{ guide.summary }}</span>
          <a v-for="link in guide.links" :key="link.url" :href="link.url" target="_blank" rel="noopener noreferrer">{{ link.label }} ↗</a>
        </div>
        <table class="ov-s3-table">
          <thead><tr><th>S3 兼容服务商</th><th>服务地址示例</th></tr></thead>
          <tbody>
            <tr v-for="v in S3_VARIANTS" :key="v.label"><td>{{ v.label }}</td><td><code>{{ v.endpoint }}</code></td></tr>
          </tbody>
        </table>
        <p class="ov-help-sub">示例地址以控制台显示为准，不带 <code>https://</code>。</p>
      </section>

      <section class="ov-help-section">
        <h4>名词解释</h4>
        <div v-for="item in STORAGE_GLOSSARY" :key="item.term" class="ov-glossary-item">
          <strong>{{ item.term }}</strong><span>{{ item.meaning }}</span>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { StorageProfile, DeliveryProfile, StorageBinding } from '@/api/storageProfiles'
import {
  DEFAULT_FACTS, SETUP_STEPS, STORAGE_GLOSSARY,
  DRIVER_GUIDES, CDN_GUIDES, S3_VARIANTS, driverGuide, cdnGuide,
} from '@/utils/storageGuides'

const props = defineProps<{
  platformProfile?: StorageProfile | null
  platformDelivery?: DeliveryProfile | null
  globalBinding?: StorageBinding | null
  /** 有多少家企业单独指定了自己的文件存储（含只改 CDN 的，用于提示存在例外）。 */
  companyBindingCount?: number
  /** 后端 /api/public/settings?companyId= 的诊断结论；前端不自行推导。 */
  originReady?: boolean
  assetOrigin?: string
  assetOriginActive?: boolean
  assetOriginNote?: string
}>()

const emit = defineEmits<{ (e: 'goto', tab: string): void }>()

// 默认收起：需要细节的人自己展开，不需要的人第一屏就看完了
const showHelp = ref(false)

const driver = computed(() => (props.platformProfile?.driver || '').trim())
const provider = computed(() => (props.platformDelivery?.provider || '').trim())
const isDefaultLocal = computed(() => !driver.value || driver.value === 'local')
const cdnActive = computed(() => !!provider.value && provider.value !== 'none')

const storageLabel = computed(() => {
  if (!driver.value) return '读取中…'
  if (driver.value === 'local') return '服务器本地磁盘'
  return driverGuide(driver.value)?.label || driver.value
})
const cdnLabel = computed(() =>
  cdnActive.value ? (cdnGuide(provider.value)?.label || provider.value) : '未启用',
)
const headline = computed(() =>
  `文件存在${storageLabel.value}，CDN ${cdnLabel.value}`,
)
const subline = computed(() =>
  isDefaultLocal.value
    ? '这是系统默认配置，不接任何云账号也能正常使用。只有磁盘不够或访客访问慢时才需要改动。'
    : '后台上传的文件写到这里，访客按上面的路径读取。要换存储或加速方式，去「文件存储」或「CDN 分发」页改。',
)
const actionText = computed(() => (isDefaultLocal.value ? '我要接入云平台' : '管理文件存储'))

// 访客实际拿到的 URL 以哪个域名开头——**只信后端诊断**，不在前端重算。
//
// 旧版在这里复刻 Resolver.OriginFor 的判定（云驱动 + 公开读 + 合法 CDN 域名），
// 结果测试全绿却和后端一致地错：平台超管未选企业时按 platformProfile 重算，
// 而后端按企业绑定判定；私有桶、客户域名、跨租户都是这样漏出去的。
// 现在唯一判据是后端 /api/public/settings?companyId= 回的三个字段：
//   assetOriginActive=true → 用 assetOrigin（后端已 ValidatePublicOrigin 并剥尾斜杠）；
//   false → 平台统一入口，原因由 assetOriginNote 原样呈现。
// 连注释里的「规则」都不写第二份，避免以后有人照着注释把重算加回来。
const originReady = computed(() => props.originReady === true)
const visitorOrigin = computed(() => {
  if (!originReady.value || props.assetOriginActive !== true) return ''
  return (props.assetOrigin || '').replace(/\/+$/, '')
})
const originNote = computed(() => {
  if (!originReady.value) return '选择企业后，这里显示该企业的实际出参域名；不同企业可能不一样。'
  const fromBackend = (props.assetOriginNote || '').trim()
  return fromBackend || '结论来自后端按当前企业绑定实时判定；改完配置请重新进入本页刷新。'
})

// 总览必须回答「除了默认那套，还有没有例外」：只看主存储会让人以为
// 全站都在这一个桶里，实际可能有企业单独指定。globalBinding 此前是声明了没人用的死 prop。
const usageLine = computed(() => {
  const n = props.companyBindingCount || 0
  const hasGlobal = !!props.globalBinding?.storageProfileId
  if (hasGlobal) {
    return n
      ? `归属：全局默认对未单独指定的企业生效；另有 ${n} 家企业单独指定了自己的文件存储。`
      : '归属：全部企业都用全局默认那套，没有企业单独指定。'
  }
  return n
    ? `归属：还没设置全局默认，未指定的企业用主存储；其中 ${n} 家企业单独指定了自己的文件存储。`
    : '归属：还没设置全局默认，所有企业都用主存储。'
})

const storageVendors = Object.values(DRIVER_GUIDES).filter((g) => g.key !== 'local')
const cdnVendors = Object.values(CDN_GUIDES).filter((g) => g.key !== 'none')
</script>

<style scoped>
.storage-overview { color: #303133; }
.ov-hero { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 22px 24px; border: 1px solid #d9e8fb; border-radius: 10px; background: linear-gradient(180deg, #f5f9ff, #fff); }
.ov-kicker { color: #909399; font-size: 12px; letter-spacing: 1px; }
.ov-hero h3 { margin: 6px 0; font-size: 20px; line-height: 1.45; }
.ov-hero p { margin: 0; color: #606266; font-size: 13px; line-height: 1.7; max-width: 620px; }
.ov-hero-action { display: flex; flex-direction: column; align-items: center; gap: 8px; flex: none; }
.ov-hint { color: #909399; font-size: 12px; }
.ov-flow { display: flex; align-items: center; justify-content: center; gap: 10px; margin: 22px 0 6px; flex-wrap: wrap; }
.ov-node { display: flex; flex-direction: column; align-items: center; gap: 4px; min-width: 128px; padding: 12px 16px; border: 1px solid #e4e7ed; border-radius: 8px; background: #f8f9fb; text-align: center; }
.ov-node span { color: #909399; font-size: 11px; }
.ov-node strong { font-size: 14px; }
.ov-node-on { border-color: #b6d8fb; background: #f0f7ff; }
.ov-node-on span { color: #409eff; }
.ov-node-off { opacity: 0.75; }
.ov-node-storage { border-color: #b7e0c3; background: #f2fbf5; }
.ov-node-storage span { color: #4a9a63; }
.ov-arrow { color: #a8abb2; font-size: 12px; }
.ov-flow-note { margin: 0; text-align: center; color: #909399; font-size: 12px; }
.ov-origin { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; margin: 14px 0 0; padding: 10px 14px; border: 1px solid #ebeef5; border-radius: 6px; background: #fafbfc; font-size: 13px; }
.ov-origin-label { color: #909399; font-size: 12px; flex: none; }
.ov-origin-value { color: #303133; }
.ov-origin-value code { padding: 1px 5px; border-radius: 3px; background: #eef2f7; color: #2f6fb3; font-size: 12px; word-break: break-all; }
.ov-origin-note { flex-basis: 100%; color: #a8abb2; font-size: 12px; line-height: 1.6; }
.ov-usage { margin: 10px 0 0; text-align: center; color: #606266; font-size: 12px; line-height: 1.7; }
.ov-help-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 24px; padding: 10px 14px; border: 1px solid #ebeef5; border-radius: 6px; color: #606266; font-size: 13px; }
.ov-toggle { border: 0; background: transparent; color: #409eff; font-size: 13px; cursor: help; }
.ov-help { margin-top: 10px; padding: 4px 18px 18px; border: 1px solid #ebeef5; border-radius: 6px; }
.ov-help-section { padding-top: 14px; }
.ov-help-section h4 { margin: 0 0 10px; font-size: 14px; }
.ov-help-sub { margin: 0 0 10px; color: #909399; font-size: 12px; line-height: 1.7; }
.ov-step { display: flex; align-items: center; gap: 10px; padding: 7px 0; border-bottom: 1px solid #f2f4f7; font-size: 13px; }
.ov-step-no { flex: none; width: 20px; height: 20px; border-radius: 50%; background: #409eff; color: #fff; font-size: 11px; line-height: 20px; text-align: center; }
.ov-step-name { font-weight: 600; }
.ov-step-when { color: #909399; font-size: 12px; }
.ov-step-link { margin-left: auto; border: 0; background: transparent; color: #409eff; font-size: 12px; cursor: pointer; white-space: nowrap; }
.ov-default-note { margin: 10px 0 0; color: #606266; font-size: 12px; }
.ov-vendor { padding: 8px 0; border-bottom: 1px dashed #ebeef5; font-size: 12px; }
.ov-vendor strong { margin-right: 10px; }
.ov-vendor span { margin-right: 10px; color: #606266; }
.ov-vendor a { margin-right: 12px; color: #409eff; text-decoration: none; white-space: nowrap; }
.ov-vendor a:hover { text-decoration: underline; }
.ov-s3-table { width: 100%; margin: 12px 0 6px; border-collapse: collapse; font-size: 12px; }
.ov-s3-table th, .ov-s3-table td { padding: 6px 8px; border: 1px solid #ebeef5; text-align: left; color: #606266; }
.ov-s3-table th { background: #f8f9fb; }
.ov-glossary-item { display: flex; gap: 10px; padding: 4px 0; font-size: 12px; line-height: 1.7; }
.ov-glossary-item strong { flex: none; width: 68px; }
.ov-glossary-item span { color: #606266; }
@media (max-width: 900px) {
  .ov-hero { flex-direction: column; align-items: flex-start; }
  .ov-hero-action { align-items: flex-start; }
}
</style>
