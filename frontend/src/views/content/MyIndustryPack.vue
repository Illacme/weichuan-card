<template>
  <el-card>
    <div class="page-bar">
      <h3>我的行业包</h3>
      <div class="bar-right">
        <span class="bar-tip">开通本企业时套用的行业默认值，只读</span>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
      </div>
    </div>

    <el-alert
      type="info"
      :closable="false"
      show-icon
      title="这里是开通时套用的默认值，不是当前配置"
      description="行业包只在开通 / 换包 / 升级时把默认值复制成企业自己的数据，之后你改过的外观、标题、分类等都是本企业自己的。这里展示的是所选行业包的预设内容，供你对照；修改请到对应的设置页，不在这里改。"
      style="margin-bottom: 14px"
    />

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
      </template>
    </template>
    <div v-else class="empty-hint">
      {{ data ? '本企业未使用行业包，当前为自定义配置。' : '加载失败，请点刷新重试。' }}
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import { getMyIndustryPack, type MyIndustryPack } from '@/api/industryPacks'

const data = ref<MyIndustryPack | null>(null)
const loading = ref(false)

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

async function load() {
  loading.value = true
  try {
    const res = await getMyIndustryPack()
    if (res.code === 0 && res.data) {
      data.value = res.data
    } else {
      ElMessage.error(res.msg || '加载失败')
      data.value = null
    }
  } catch {
    ElMessage.error('加载失败')
    data.value = null
  } finally {
    loading.value = false
  }
}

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
.mono { font-family: var(--el-font-family-mono, monospace); }
.muted { color: var(--el-text-color-secondary); }
.empty-hint { padding: 24px 0; color: var(--el-text-color-secondary); text-align: center; }
</style>
