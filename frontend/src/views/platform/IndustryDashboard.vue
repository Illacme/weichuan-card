<template>
  <el-card>
    <div class="page-bar">
      <h3>行业看板</h3>
      <div class="bar-right">
        <span class="bar-tip">平台跨企业：按行业字段看多家客户的分布</span>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
      </div>
    </div>

    <el-alert
      type="info"
      :closable="false"
      show-icon
      title="按企业填写的行业字段分组"
      description="样本为绑定该行业包且未停用的企业；分享率/海报率来自访客行为（经员工归属企业后计算），留资数来自线索。没填该字段的企业归入「未填写」组。"
      style="margin-bottom: 14px"
    />

    <div class="filters">
      <label class="filter-item">
        <span class="filter-label">行业包</span>
        <el-select v-model="packCode" placeholder="选择行业包" style="width: 200px" @change="onPackChange">
          <el-option v-for="p in packs" :key="p.code" :label="p.name" :value="p.code" />
        </el-select>
      </label>
      <label class="filter-item">
        <span class="filter-label">维度</span>
        <el-select v-model="dimension" placeholder="选择维度" style="width: 180px" @change="load">
          <el-option v-for="d in dimensionOptions" :key="d.key" :label="d.label" :value="d.key" />
        </el-select>
      </label>
      <label class="filter-item">
        <span class="filter-label">日期</span>
        <el-date-picker
          v-model="dateRange"
          type="daterange"
          value-format="YYYY-MM-DD"
          range-separator="至"
          start-placeholder="开始"
          end-placeholder="结束"
          :clearable="true"
          style="width: 260px"
          @change="load"
        />
      </label>
    </div>

    <div v-if="!packCode" class="empty-hint">请先选择行业包。</div>
    <div v-else-if="!dimension" class="empty-hint">该行业包没有可用的看板维度。</div>
    <template v-else>
      <div v-if="dashboard" class="stat-line">
        共 <b>{{ dashboard.totalCompanies }}</b> 家启用企业 · 维度「{{ dashboard.dimensionName || dimension }}」
      </div>
      <div v-else class="empty-hint">暂无看板数据。</div>

      <el-table v-if="dashboard" :data="dashboard.groups" v-loading="loading" border stripe>
        <el-table-column label="分组" min-width="160">
          <template #default="{ row }">
            <el-tag v-if="row.value === '未填写'" type="warning" size="small" effect="plain">{{ row.value }}</el-tag>
            <span v-else>{{ row.value }}</span>
          </template>
        </el-table-column>
        <el-table-column label="企业数" width="100" align="center">
          <template #default="{ row }">{{ row.companies }}</template>
        </el-table-column>
        <el-table-column v-for="card in visibleCards" :key="card.key" :label="card.label" min-width="200">
          <template #default="{ row }">
            <div class="metric-cell">
              <div class="metric-text">{{ formatMetric(row, card.key) }}</div>
              <div v-if="card.key !== 'leadCount'" class="metric-bar-wrap">
                <div class="metric-bar" :style="{ width: clampPct(row[card.key]) + '%' }"></div>
              </div>
            </div>
          </template>
        </el-table-column>
        <template #empty>
          <span class="muted">没有企业填过这个字段。</span>
        </template>
      </el-table>
    </template>
  </el-card>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import { listIndustryPacks, type IndustryPack } from '@/api/industryPacks'
import { getIndustryDashboard, type IndustryDashboard } from '@/api/industryDashboard'

const packs = ref<IndustryPack[]>([])
const packCode = ref('')
const dimension = ref('')
const dateRange = ref<string[] | null>(null)
const dashboard = ref<IndustryDashboard | null>(null)
const loading = ref(false)

// 只展示包 cards 声明的卡片，顺序与包一致；未声明的不显示。
const CARD_LABELS: Record<string, string> = {
  shareRate: '分享率',
  leadCount: '留资数',
  posterRate: '海报率',
}

const currentPack = computed(() => packs.value.find((p) => p.code === packCode.value))

// 维度选项直接取包的 dashboard.dimensions（后端已校验它们是合法的 company 字段）。
// 包清单不下发字段 label，这里用 key 显示；选中的中文名由看板接口 dimensionName 回传。
const dimensionOptions = computed(() => {
  const p = currentPack.value
  if (!p) return []
  return p.dashboard.dimensions.map((key) => ({ key, label: key }))
})

// 只展示包声明的卡片。
const visibleCards = computed(() => {
  const p = currentPack.value
  if (!p) return []
  return p.dashboard.cards
    .filter((key) => key in CARD_LABELS)
    .map((key) => ({ key, label: CARD_LABELS[key] }))
})

function onPackChange() {
  const options = dimensionOptions.value
  dimension.value = options.length ? options[0].key : ''
  dashboard.value = null
  load()
}

async function load() {
  if (!packCode.value || !dimension.value) {
    dashboard.value = null
    return
  }
  loading.value = true
  try {
    const params: { packCode: string; dimension: string; from?: string; to?: string } = {
      packCode: packCode.value,
      dimension: dimension.value,
    }
    if (dateRange.value?.length === 2) {
      params.from = dateRange.value[0]
      params.to = dateRange.value[1]
    }
    const res = await getIndustryDashboard(params)
    if (res.code === 0 && res.data) {
      dashboard.value = res.data
    } else {
      ElMessage.error(res.msg || '加载行业看板失败')
      dashboard.value = null
    }
  } catch {
    ElMessage.error('加载行业看板失败')
  } finally {
    loading.value = false
  }
}

function clampPct(v: number): number {
  if (!Number.isFinite(v)) return 0
  return Math.max(0, Math.min(100, v))
}

function formatMetric(row: Record<string, unknown>, key: string): string {
  const v = row[key]
  if (key === 'leadCount') return String(v ?? 0)
  return `${clampPct(Number(v ?? 0)).toFixed(1)}%`
}

onMounted(async () => {
  try {
    const res = await listIndustryPacks()
    packs.value = (res.data ?? []).filter((p) => p.status === 'stable')
    if (packs.value.length) {
      packCode.value = packs.value[0].code
      onPackChange()
    }
  } catch {
    ElMessage.error('加载行业包失败')
  }
})
</script>

<style scoped>
.page-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.page-bar h3 { margin: 0; font-size: 16px; }
.bar-right { display: flex; align-items: center; gap: 12px; }
.bar-tip { color: var(--el-text-color-secondary); font-size: 12px; }
.filters {
  display: flex;
  flex-wrap: wrap;
  gap: 18px;
  margin-bottom: 14px;
}
.filter-item { display: flex; align-items: center; gap: 8px; }
.filter-label { color: var(--el-text-color-regular); font-size: 13px; }
.stat-line { margin-bottom: 10px; color: var(--el-text-color-regular); font-size: 13px; }
.empty-hint { padding: 24px 0; color: var(--el-text-color-secondary); text-align: center; }
.metric-cell { display: flex; flex-direction: column; gap: 4px; }
.metric-text { font-variant-numeric: tabular-nums; }
.metric-bar-wrap {
  height: 6px;
  border-radius: 3px;
  background: var(--el-fill-color-light);
  overflow: hidden;
}
.metric-bar { height: 100%; background: var(--el-color-primary); }
.muted { color: var(--el-text-color-secondary); }
</style>
