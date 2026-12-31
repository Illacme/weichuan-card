<template>
  <el-card>
    <!-- embedded=true：被「行业运营」内嵌在「行业看板」页签里时，不再重复自己的标题栏；
         页签本身有名字，刷新按钮也不必重复。 -->
    <div v-if="!props.embedded" class="page-bar">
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
        <el-select v-model="packCode" class="pack-select" placeholder="选择行业包" @change="onPackChange">
          <el-option v-for="p in packs" :key="p.code" :label="p.name" :value="p.code" />
        </el-select>
      </label>
      <label class="filter-item">
        <span class="filter-label">维度</span>
        <el-select v-model="dimension" class="dimension-select" placeholder="选择维度" @change="load">
          <el-option v-for="d in dimensionOptions" :key="d.key" :label="d.label" :value="d.key" />
        </el-select>
      </label>
      <label class="filter-item">
        <span class="filter-label">日期</span>
        <el-date-picker
          v-model="dateRange"
          class="date-picker"
          type="daterange"
          value-format="YYYY-MM-DD"
          range-separator="至"
          start-placeholder="开始"
          end-placeholder="结束"
          :clearable="true"
          @change="load"
        />
      </label>
    </div>

    <div v-if="!packCode" class="empty-hint">请先选择行业包。</div>
    <div v-else-if="!dimension" class="empty-hint">该行业包没有可用的看板维度。</div>
    <template v-else>
      <div v-if="dashboard" class="stat-line">
        共 <b>{{ dashboard.totalCompanies }}</b> 家启用企业 · 维度「{{ dashboard.dimensionName || dimension }}」
        · 字段填写率 <b :class="fillRateClass">{{ dashboard.fillRate.toFixed(1) }}%</b>
        （{{ dashboard.filledCompanies }}/{{ dashboard.totalCompanies }} 家已填）
      </div>
      <div v-else class="empty-hint">暂无看板数据。</div>
      <!-- 填写率过低时把「数据不可信」的原因摆出来，否则运营会把一片「未填写」
           误读成业务没差异。提示只读、可关闭，不改任何数据。 -->
      <div v-if="dashboard && lowFillHint" class="fill-hint">
        <b>字段填写率偏低（{{ dashboard.fillRate.toFixed(1) }}%）：</b>
        多数客户还没填「{{ dashboard.dimensionName || dimension }}」，当前分布参考价值有限。
        建议先在「内容管理 → 自定义字段」引导客户补齐该字段，再看这张看板。
      </div>

      <!-- 手机端收掉 v-for 指标列（原表 160+100+200×3=960px），把同样的
           label + 格式化指标折进「分组」单元格内，数据不丢、表宽只留两列。 -->
      <el-table v-if="dashboard" :data="dashboard.groups" v-loading="loading" border stripe>
        <el-table-column label="分组" min-width="160">
          <template #default="{ row }">
            <el-tag v-if="row.value === '未填写'" type="warning" size="small" effect="plain">{{ row.value }}</el-tag>
            <span v-else>{{ row.value }}</span>
            <div v-if="isPhone" class="phone-metrics">
              <div v-for="card in visibleCards" :key="card.key" class="phone-metric">
                <span class="phone-metric-label">{{ card.label }}</span>
                <span class="phone-metric-value">{{ formatMetric(row, card.key) }}</span>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="企业数" width="100" align="center">
          <template #default="{ row }">{{ row.companies }}</template>
        </el-table-column>
        <el-table-column v-for="card in tableCards" :key="card.key" :label="card.label" min-width="200">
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
import { useBreakpoint } from '@/composables/useBreakpoint'

const { isPhone } = useBreakpoint()

// embedded=true：被「行业运营」父页签内嵌时隐藏自有标题栏；独立打开时保持原样。
const props = defineProps<{ embedded?: boolean }>()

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

// 填写率低于这条线时，样本分布基本被「未填写」组主导，据此比较分享率没有意义。
// 阈值是展示层的提醒口径（不是后端判据），前端一处定义，避免过度打扰。
const LOW_FILL_RATE = 60
// 没有样本企业时 fillRate 后端回 0，但那是「没客户」不是「客户没填」，不该提示。
const lowFillHint = computed(() =>
  !!dashboard.value && dashboard.value.totalCompanies > 0 && dashboard.value.fillRate < LOW_FILL_RATE
)
// 偏低时用 warning 色，让运营第一眼看到填写率这个数本身就不达标。
const fillRateClass = computed(() => (lowFillHint.value ? 'fill-rate-low' : ''))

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
// 手机端不铺 v-for 指标列（原表 960px），指标折进「分组」单元格的 phone-metrics。
const tableCards = computed(() => (isPhone.value ? [] : visibleCards.value))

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
    // 拦截器已弹出后端 msg；页面只保留空态，不叠第二条通用红条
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
    // 拦截器已提示；包清单为空时页面回落默认态，不叠第二条红条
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
.pack-select { width: 200px; max-width: 100%; }
.dimension-select { width: 180px; max-width: 100%; }
.date-picker { width: 260px; max-width: 100%; }
.phone-metrics {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed var(--el-border-color-lighter);
}
.phone-metric {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}
.phone-metric-label { color: var(--el-text-color-secondary); }
.phone-metric-value { color: var(--el-text-color-primary); font-variant-numeric: tabular-nums; }
/* 手机端：筛选控件纵向铺满，标题栏与提示换行，避免固定宽度挤出 375px 屏 */
@media (max-width: 767px) {
  .page-bar {
    align-items: flex-start;
    flex-wrap: wrap;
    gap: 8px;
  }
  .bar-right {
    width: 100%;
    flex-wrap: wrap;
  }
  .bar-tip {
    width: 100%;
  }
  .filters {
    gap: 10px;
  }
  .filter-item {
    width: 100%;
    flex-direction: column;
    align-items: stretch;
    gap: 4px;
  }
  .pack-select,
  .dimension-select,
  .date-picker {
    width: 100%;
  }
}
.stat-line { margin-bottom: 10px; color: var(--el-text-color-regular); font-size: 13px; }
.fill-rate-low { color: var(--el-color-warning); }
.fill-hint {
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: 4px;
  background: var(--el-color-warning-light-9);
  color: var(--el-text-color-primary);
  font-size: 12px;
  line-height: 1.6;
}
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
