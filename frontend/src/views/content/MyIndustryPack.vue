<template>
  <el-card :class="{ 'phone-mode': isPhone }">
    <div v-if="!props.embedded" class="page-bar">
      <h3>我的行业包</h3>
      <div class="bar-right">
        <span class="bar-tip">开通本企业时套用的行业默认值，只读</span>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
      </div>
    </div>


    <div v-if="loading" class="empty-hint">加载中…</div>
    <template v-else-if="data && data.code">
      <div class="bind-line">
        <el-tag type="success" size="small" effect="plain">{{ data.pack?.name || data.code }}</el-tag>
        <span class="mono">{{ data.code }}</span>
        <span class="mono">v{{ data.version }}</span>
        <el-tag v-if="data.outdated" type="warning" size="small">有新版可用</el-tag>
        <span v-if="data.appliedAt" class="muted">最近应用 {{ data.appliedAt.slice(0, 10) }}</span>
      </div>

      <el-alert
        v-if="data.offlinePack"
        type="warning"
        :closable="false"
        show-icon
        title="该行业包已从当前版本移除"
        description="你的企业仍保留开通时套用的全部配置，不受影响。这里无法显示包的预设内容，请联系平台管理员。"
        style="margin-bottom: 14px"
      />

      <template v-if="data.pack">
        <div class="info-grid">
          <div class="info-row">
            <span class="info-label">推荐外观</span>
            <span class="mono">{{ data.pack.styleId }}</span>
            <span v-if="data.pack.brandColorId" class="mono">/ {{ data.pack.brandColorId }}</span>
            <span v-else class="muted">默认色</span>
          </div>
          <div class="info-row">
            <span class="info-label">板块标题</span>
            <div class="tag-list">
              <el-tag v-for="t in titleRows" :key="t.label" size="small" effect="plain">
                {{ t.label }}：{{ t.value }}
              </el-tag>
            </div>
          </div>
          <div class="info-row">
            <span class="info-label">流程</span>
            <span>{{ workflowText }}</span>
          </div>
          <div v-if="data.pack.poster" class="info-row">
            <span class="info-label">海报模板</span>
            <div class="poster-info">
              <div class="tag-list">
                <el-tag size="small" effect="plain">版式：{{ data.pack.poster.templateName }}</el-tag>
                <el-tag size="small" effect="plain">字体：{{ data.pack.poster.posterFontName }}</el-tag>
                <el-tag size="small" effect="plain">配色：{{ data.pack.poster.textColorName }}</el-tag>
                <span class="muted">默认标语：{{ data.pack.poster.customText || '未设置' }}</span>
              </div>
              <div
                v-if="data.pack.poster.backgroundKeywords && data.pack.poster.backgroundKeywords.length"
                class="poster-keywords muted"
              >
                背景关键词：{{ data.pack.poster.backgroundKeywords.join(' / ') }}
              </div>
              <div v-if="data.pack.poster.copywriting && data.pack.poster.copywriting.length" class="copy-list">
                <div class="copy-title muted">朋友圈文案模板</div>
                <div v-for="(c, i) in data.pack.poster.copywriting" :key="i" class="copy-row">{{ c }}</div>
              </div>
            </div>
          </div>
          <div class="info-row">
            <span class="info-label">业绩分类骨架</span>
            <div class="tag-list">
              <el-tag v-for="c in data.pack.categories" :key="c.sort" size="small" effect="plain">
                {{ c.sort }}. {{ c.name }}
              </el-tag>
            </div>
          </div>
          <div v-if="data.pack.assets.iconKeywords.length" class="info-row">
            <span class="info-label">常用图标</span>
            <div class="tag-list">
              <el-tag v-for="k in data.pack.assets.iconKeywords" :key="k" size="small" effect="plain">{{ k }}</el-tag>
            </div>
          </div>
        </div>

        <div class="history-section">
          <div class="section-title">
            应用历史 <span class="muted">（最近 {{ history.length }} / {{ historyTotal }} 条）</span>
          </div>
          <div v-if="historyLoading" class="empty-hint">应用历史加载中…</div>
          <div v-else-if="historyError" class="empty-hint">应用历史加载失败，请重新加载重试。</div>
          <div v-else-if="!history.length" class="empty-hint">暂无应用记录。</div>
          <div v-else class="history-list">
            <div v-for="h in history" :key="h.id" class="history-row">
              <div class="history-head">
                <el-tag size="small" effect="plain">{{ actionLabel(h.action) }}</el-tag>
                <span class="muted">{{ formatTime(h.createdAt) }}</span>
                <span v-if="h.actorName" class="muted">操作人 {{ h.actorName }}</span>
              </div>
              <div class="history-detail">{{ historyText(h) }}</div>
            </div>
          </div>
          <div v-if="historyTotal > history.length" class="history-more">
            仅显示最近 {{ history.length }} 条，完整记录共 {{ historyTotal }} 条
          </div>
        </div>
      </template>
    </template>
    <div v-else class="empty-hint">
      {{ data ? '本企业未使用行业包，当前为自定义配置。' : '加载失败，请点刷新重试。' }}
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Refresh } from '@element-plus/icons-vue'
import {
  getMyIndustryPack,
  getMyIndustryPackHistory,
  type MyIndustryPack,
  type IndustryPackHistoryEntry,
} from '@/api/industryPacks'
import { ACTION_LABELS } from '@/api/audit'
import { useBreakpoint } from '@/composables/useBreakpoint'

// 手机端（<768）：只读信息行由「90px 标签 + 内容」改为上下两行，标签不再吃掉窄屏宽度。
const { isPhone } = useBreakpoint()

const props = defineProps<{ embedded?: boolean }>()

const HISTORY_SIZE = 10

const data = ref<MyIndustryPack | null>(null)
const loading = ref(false)
const history = ref<IndustryPackHistoryEntry[]>([])
const historyTotal = ref(0)
const historyLoading = ref(false)
const historyError = ref(false)

function actionLabel(action: string) {
  return ACTION_LABELS[action] || action
}

function formatTime(value: string) {
  if (!value) return '—'
  return value.replace('T', ' ').slice(0, 19)
}

function ver(value: string) {
  return value ? `v${value}` : '—'
}

function historyText(h: IndustryPackHistoryEntry) {
  const target = h.packCode || h.fromCode || '—'
  if (h.action === 'company.pack_switch') {
    return `${h.fromCode || '—'} → ${target} · ${ver(h.fromVersion)} → ${ver(h.toVersion)}`
  }
  if (h.action === 'company.pack_upgrade') {
    return `${target} · ${ver(h.fromVersion)} → ${ver(h.toVersion)}`
  }
  return `${target} · ${ver(h.toVersion)}`
}

const titleRows = computed(() => {
  const c = data.value?.pack?.content
  if (!c) return []
  const fallback: Array<[string, string | null, string]> = [
    ['企业简介', c.introTitle, '公司简介'],
    ['业绩标题', c.achievementTitle, '经典业绩'],
    ['服务标题', c.serviceTitle, '业务服务'],
    ['留资标题', c.leadEntryTitle, '留下联系方式'],
  ]
  return fallback.map(([label, value, def]) => ({ label, value: value || def }))
})

const workflowText = computed(() => {
  const w = data.value?.pack?.workflow
  if (!w) return '—'
  const entry = w.showLeadEntry === null ? '默认' : w.showLeadEntry ? '显示' : '隐藏'
  const days = w.leadPromiseDays === null || w.leadPromiseDays === 0
    ? '不承诺'
    : `${w.leadPromiseDays} 天内`
  return `留资入口：${entry} · 承诺联系：${days}`
})

async function loadPack() {
  // 失败只在页面中间那句「加载失败」里说明，不再弹全局红条：
  // API 已带 __silent，拦截器不会再弹一遍，否则同一次失败出现两条提示。
  try {
    const res = await getMyIndustryPack()
    data.value = res.code === 0 && res.data ? res.data : null
  } catch {
    data.value = null
  }
}

async function loadHistory() {
  historyLoading.value = true
  historyError.value = false
  try {
    const res = await getMyIndustryPackHistory({ page: 1, size: HISTORY_SIZE })
    if (res.code === 0 && Array.isArray(res.data)) {
      history.value = res.data
      historyTotal.value = Number(res.total ?? res.data.length) || res.data.length
    } else {
      history.value = []
      historyTotal.value = 0
      historyError.value = true
    }
  } catch {
    history.value = []
    historyTotal.value = 0
    historyError.value = true
  } finally {
    historyLoading.value = false
  }
}

async function load() {
  loading.value = true
  try {
    await Promise.all([loadPack(), loadHistory()])
  } finally {
    loading.value = false
  }
}

defineExpose({ load, loading })

onMounted(load)
</script>

<style scoped>
.page-bar { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.page-bar h3 { margin: 0; font-size: 16px; }
.bar-right { display: flex; align-items: center; gap: 12px; }
.bar-tip { color: var(--el-text-color-secondary); font-size: 12px; }
.bind-line { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 16px; }
.info-grid { display: flex; flex-direction: column; gap: 4px; }
.info-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
  font-size: 13px;
}
.info-label { flex: 0 0 90px; color: var(--el-text-color-secondary); }
.tag-list { display: flex; flex-wrap: wrap; gap: 6px; }
.poster-info { display: flex; flex-direction: column; gap: 6px; }
.poster-keywords { font-size: 12px; }
.copy-list { padding-top: 4px; }
.copy-title { font-size: 12px; margin-bottom: 2px; }
.copy-row { font-size: 12px; line-height: 1.6; color: var(--el-text-color-regular); }
.mono { font-family: var(--el-font-family-mono, monospace); }
.muted { color: var(--el-text-color-secondary); }
.empty-hint { padding: 24px 0; color: var(--el-text-color-secondary); text-align: center; }
.history-section { margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--el-border-color-lighter); }
.section-title { margin-bottom: 8px; font-size: 14px; font-weight: 600; }
.history-list { display: flex; flex-direction: column; gap: 8px; }
.history-row { padding: 10px 12px; border-radius: 4px; background: var(--el-fill-color-lighter); font-size: 12px; }
.history-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 4px; }
.history-detail { font-family: var(--el-font-family-mono, monospace); }
.history-more { margin-top: 8px; color: var(--el-text-color-secondary); font-size: 12px; }
.phone-mode .info-row {
  flex-direction: column;
  gap: 6px;
}
.phone-mode .info-label {
  flex: none;
}
</style>
