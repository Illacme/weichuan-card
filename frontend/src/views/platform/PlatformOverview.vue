<template>
  <el-card>
    <div class="page-bar">
      <h3>运营看板</h3>
      <div class="bar-right">
        <span class="bar-tip">平台跨企业：同一区间看各家活跃度、线索、授权到期与存储</span>
        <el-date-picker
          v-model="range"
          class="date-picker"
          type="daterange"
          unlink-panels
          range-separator="至"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
          :shortcuts="rangeShortcuts"
          value-format="YYYY-MM-DD"
          clearable
          @change="load"
        />
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
      </div>
    </div>

    <el-alert
      type="info"
      :closable="false"
      show-icon
      title="只读聚合，不含任何访客隐私"
      description="访客按区间内访问过该企业员工的匿名标识去重（同一访客看多名员工只算 1 人），线索按提交时间统计；留资率 = 线索 / 访客，成交率 = 已成交 / 线索。授权剩余天数与存储用量同「企业管理」口径；要调整授权请到企业管理 → 授权。"
      style="margin-bottom: 14px"
    />

    <p class="overview-tip">
      统计范围：{{ rangeLabel }}。点击「刷新」重新聚合；清空日期即为全部时间（自上线起累计）。
    </p>

    <div v-if="!data && !loading" class="overview-error">加载失败，请点「刷新」重试</div>

    <template v-if="data">
      <div class="overview-cards">
        <div class="overview-card">
          <div class="overview-card-label">企业</div>
          <div class="overview-card-value">{{ summary.companies }}</div>
          <div class="overview-card-sub">
            运营中 {{ summary.enabled }} · 已停用 {{ summary.disabled }} · 活跃 {{ summary.activeCompanies }}
          </div>
        </div>
        <div class="overview-card">
          <div class="overview-card-label">区间访客</div>
          <div class="overview-card-value">{{ summary.visitors }}</div>
          <div class="overview-card-sub">区间内访问企业的独立访客</div>
        </div>
        <div class="overview-card">
          <div class="overview-card-label">区间线索</div>
          <div class="overview-card-value">{{ summary.leads }}</div>
          <div class="overview-card-sub">其中已成交 {{ summary.won }}</div>
        </div>
        <div class="overview-card" :class="{ 'overview-card-alert': summary.licenseExpired > 0 }">
          <div class="overview-card-label">授权到期</div>
          <div class="overview-card-value">{{ summary.licenseExpired }}</div>
          <div class="overview-card-sub">
            已过期 {{ summary.licenseExpired }} 家 · 30 天内到期 {{ summary.licenseExpiring30 }} 家
          </div>
        </div>
        <div class="overview-card">
          <div class="overview-card-label">存储用量</div>
          <div class="overview-card-value">{{ fmtStorage(summary.storageBytes) }}</div>
          <div class="overview-card-sub">各企业累计上传量合计</div>
        </div>
      </div>

      <div class="filter-bar">
        <el-select v-model="statusFilter" class="filter-item filter-status">
          <el-option label="全部企业" value="" />
          <el-option label="运营中" value="enabled" />
          <el-option label="已停用" value="disabled" />
        </el-select>
        <el-select v-model="sortKey" class="filter-item filter-sort">
          <el-option v-for="o in SORTS" :key="o.key" :label="o.label" :value="o.key" />
        </el-select>
        <span class="filter-count">共 {{ tableRows.length }} 家</span>
      </div>

      <el-table :data="tableRows" v-loading="loading" border stripe>
        <el-table-column label="企业" min-width="210" show-overflow-tooltip>
          <template #default="{ row }">
            <span>{{ row.name }}</span>
            <el-tag v-if="row.status !== 'enabled'" type="info" size="small" effect="plain" class="row-tag"
              >已停用</el-tag
            >
            <div v-if="isPhone" class="phone-sub">
              {{ row.visitors }} 访客 · {{ row.leads }} 线索 · {{ row.won }} 成交
            </div>
          </template>
        </el-table-column>
        <el-table-column v-if="!isPhone" label="接入方式" width="116" align="center">
          <template #default="{ row }">
            <el-tag :type="row.mpMode === 'independent' ? 'primary' : 'info'" size="small" effect="light">
              {{ row.mpMode === 'independent' ? '独立小程序' : '平台统一版' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="!isPhone" prop="employees" label="员工" width="80" align="center" />
        <el-table-column v-if="!isPhone" prop="visitors" label="访客" width="90" align="center" />
        <el-table-column prop="leads" label="线索" width="90" align="center" />
        <el-table-column v-if="!isPhone" prop="won" label="成交" width="90" align="center" />
        <el-table-column v-if="!isPhone" label="留资率" width="95" align="center">
          <template #default="{ row }">{{ rateText(row.leadRate, row.visitors) }}</template>
        </el-table-column>
        <el-table-column label="授权" min-width="200">
          <template #default="{ row }">
            <el-tag :type="licTagType(row)" size="small" effect="light">{{ licText(row) }}</el-tag>
            <div class="lic-sub">{{ licDetail(row) }}</div>
          </template>
        </el-table-column>
        <el-table-column v-if="!isPhone" label="存储" width="100" align="right">
          <template #default="{ row }">{{ fmtStorage(row.storageBytes) }}</template>
        </el-table-column>
        <template #empty>
          <span class="muted">当前筛选下没有企业。</span>
        </template>
      </el-table>
    </template>
  </el-card>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Refresh } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import {
  getPlatformOverview,
  type PlatformOverview,
  type PlatformOverviewCompany,
  type PlatformOverviewSummary,
} from '@/api/platformOverview'
import { isSuperseded, latestOnly } from '@/api/latest'
import { useBreakpoint } from '@/composables/useBreakpoint'

const { isPhone } = useBreakpoint()
const loading = ref(false)
const data = ref<PlatformOverview | null>(null)
const statusFilter = ref('')
const sortKey = ref<'leads' | 'visitors' | 'won' | 'expiry' | 'storage' | 'employees'>('leads')

const SORTS: { key: typeof sortKey.value; label: string }[] = [
  { key: 'leads', label: '按线索量' },
  { key: 'visitors', label: '按访客数' },
  { key: 'won', label: '按成交数' },
  { key: 'expiry', label: '按授权到期' },
  { key: 'storage', label: '按存储用量' },
  { key: 'employees', label: '按员工数' },
]

// 本地时区取日期：同处东八区时与后端 TZ（默认 Asia/Shanghai）一致，与线索转化看板同款。
function dayOffset(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// 默认近 30 天：运营看板关心「最近在用吗」，全部时间留作用户主动清空日期查看。
const range = ref<[string, string] | null>([dayOffset(-29), dayOffset(0)])
const rangeShortcuts = [
  { text: '近 7 天', value: () => [dayOffset(-6), dayOffset(0)] },
  { text: '近 30 天', value: () => [dayOffset(-29), dayOffset(0)] },
  { text: '近 90 天', value: () => [dayOffset(-89), dayOffset(0)] },
]

// 换日期 / 连点刷新会并发拉同一聚合接口：只让最后一轮写回，并在卸载时取消在途请求。
const guard = latestOnly()
onUnmounted(() => guard.cancel())

const EMPTY_SUMMARY: PlatformOverviewSummary = {
  companies: 0,
  enabled: 0,
  disabled: 0,
  activeCompanies: 0,
  visitors: 0,
  leads: 0,
  won: 0,
  licenseExpired: 0,
  licenseExpiring30: 0,
  storageBytes: 0,
}
const summary = computed<PlatformOverviewSummary>(() => data.value?.summary ?? EMPTY_SUMMARY)

const rangeLabel = computed(() => {
  const f = data.value?.from || ''
  const t = data.value?.to || ''
  if (f && t) return `${f} 至 ${t}`
  if (f) return `${f} 起`
  if (t) return `截至 ${t}`
  return '全部时间（自上线起累计）'
})

async function load() {
  const signal = guard.next()
  loading.value = true
  try {
    const params: { from?: string; to?: string } = {}
    if (range.value && range.value.length === 2 && range.value[0] && range.value[1]) {
      params.from = range.value[0]
      params.to = range.value[1]
    }
    const res = await getPlatformOverview(params, { signal })
    if (!guard.isCurrent(signal)) return
    if (res.code === 0 && res.data) {
      data.value = res.data
    } else {
      ElMessage.error(res.msg || '加载运营看板失败')
      data.value = null
    }
  } catch (e) {
    // 拦截器已弹出后端 msg；被新请求取代时静默丢弃，页面只保留空态不叠第二条红条
    if (!isSuperseded(e)) {
      data.value = null
    }
  } finally {
    if (guard.isCurrent(signal)) loading.value = false
  }
}

// el-table 插槽的 row 类型是 Record<PropertyKey, any>：这里按已声明字段消费，签名两种都收。
type OverviewRowInput = PlatformOverviewCompany | Record<PropertyKey, any>

function expiryDaysOf(row: OverviewRowInput): number | null {
  if (!row.licenseExists || row.licenseDaysLeft == null) return null
  const d = Number(row.licenseDaysLeft)
  return Number.isFinite(d) ? d : null
}

const tableRows = computed<PlatformOverviewCompany[]>(() => {
  const rows = (data.value?.companies ?? []).filter((r) =>
    statusFilter.value ? r.status === statusFilter.value : true
  )
  const k = sortKey.value
  return rows.sort((a, b) => {
    if (k === 'expiry') {
      // 已过期（负数）最前，其后按剩余天数从少到多；未配置 / 不过期排最后
      const da = expiryDaysOf(a)
      const db = expiryDaysOf(b)
      if (da == null && db == null) return a.companyId - b.companyId
      if (da == null) return 1
      if (db == null) return -1
      if (da !== db) return da - db
      return a.companyId - b.companyId
    }
    const key = k === 'storage' ? 'storageBytes' : k
    if (a[key] !== b[key]) return b[key] - a[key]
    return a.companyId - b.companyId
  })
})

function pct(v: number): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '0.0%'
  return `${(n * 100).toFixed(1)}%`
}
function rateText(rate: number, denom: number): string {
  return denom > 0 ? pct(rate) : '—'
}

function licText(row: OverviewRowInput): string {
  if (!row.licenseExists) return '未配置'
  if (row.licenseExpired) return '已过期'
  if (row.licenseEdition === 'trial') return '试用中'
  if (row.licenseEdition === 'platform') return '正式'
  if (row.licenseEdition === 'private') return '独立版'
  return '已授权'
}
function licTagType(row: OverviewRowInput): 'success' | 'info' | 'warning' | 'danger' {
  if (!row.licenseExists) return 'info'
  if (row.licenseExpired) return 'danger'
  const d = expiryDaysOf(row)
  if (row.licenseEdition === 'trial' || (d != null && d <= 30)) return 'warning'
  return 'success'
}
function licDetail(row: OverviewRowInput): string {
  if (!row.licenseExists) return '不受席位与到期限制'
  const seats = row.licenseSeats > 0 ? `${row.licenseSeats} 席` : '不限席位'
  if (!row.licenseExpiresAt) return `${seats} · 不过期`
  const d = expiryDaysOf(row)
  if (d == null) return `${seats} · ${row.licenseExpiresAt} 到期`
  const left = row.licenseExpired
    ? d < 0
      ? `已过期 ${-d} 天`
      : '已过期'
    : d <= 0
      ? '今天到期'
      : `剩 ${d} 天`
  return `${seats} · ${row.licenseExpiresAt} · ${left}`
}

// 与 api/backup.ts 的 formatBytes 同款取整口径；0 显示「—」而不是「0 B」。
function fmtStorage(n: number): string {
  const v = Number(n)
  if (!Number.isFinite(v) || v <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let x = v
  let i = 0
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024
    i++
  }
  return `${x >= 100 || i === 0 ? Math.round(x) : x.toFixed(1)} ${units[i]}`
}

onMounted(load)
</script>

<style scoped>
.page-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.page-bar h3 {
  margin: 0;
  font-size: 18px;
}
.bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.overview-tip {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--el-text-color-secondary, #909399);
}
.overview-error {
  padding: 32px 0;
  text-align: center;
  color: var(--el-color-danger, #f56c6c);
}
.overview-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 12px;
  margin-bottom: 14px;
}
.overview-card {
  padding: 14px 16px;
  border: 1px solid var(--el-border-color-lighter, #ebeef5);
  border-radius: 8px;
  background: var(--el-fill-color-blank, #fff);
}
.overview-card-alert {
  border-color: var(--el-color-danger-light-7, #fab6b6);
}
.overview-card-label {
  font-size: 13px;
  color: var(--el-text-color-secondary, #909399);
}
.overview-card-value {
  margin: 4px 0;
  font-size: 24px;
  font-weight: 600;
  line-height: 1.3;
}
.overview-card-alert .overview-card-value {
  color: var(--el-color-danger, #f56c6c);
}
.overview-card-sub {
  font-size: 12px;
  color: var(--el-text-color-secondary, #909399);
}
.filter-status {
  width: 140px;
}
.filter-sort {
  width: 150px;
}
.filter-count {
  margin-left: auto;
  font-size: 13px;
  color: var(--el-text-color-secondary, #909399);
}
.row-tag {
  margin-left: 6px;
}
.lic-sub {
  margin-top: 2px;
  font-size: 12px;
  color: var(--el-text-color-secondary, #909399);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.phone-sub {
  margin-top: 2px;
  font-size: 12px;
  color: var(--el-text-color-secondary, #909399);
}
.date-picker {
  width: 260px;
}
@media (max-width: 768px) {
  .date-picker {
    width: 100%;
  }
}
</style>
