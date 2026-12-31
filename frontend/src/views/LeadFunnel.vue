<template>
  <div class="lead-funnel" :class="{ 'phone-mode': isPhone }">
    <el-card>
      <div class="page-bar">
        <h3>线索转化看板</h3>
        <div class="bar-right">
          <el-date-picker
            v-model="range"
            type="daterange"
            unlink-panels
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            :shortcuts="rangeShortcuts"
            value-format="YYYY-MM-DD"
            clearable
            style="width: 260px"
          />
          <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
        </div>
      </div>
      <p class="funnel-tip">
        统计范围：{{ rangeLabel }}。线索按提交时间、访客按访问日期统计；留资率 = 留资访客 / 独立访客，跟进率 = 已跟进 / 线索，成交率 = 已成交 / 线索。
      </p>

      <div v-if="!data && !loading" class="funnel-error">
        加载失败，请点「刷新」重试
      </div>

      <template v-if="data">
        <div class="funnel-cards">
          <div class="funnel-card">
            <div class="funnel-card-label">独立访客</div>
            <div class="funnel-card-value">{{ summary.visitors }}</div>
            <div class="funnel-card-sub">其中留资访客 {{ summary.convertedVisitors }}</div>
          </div>
          <div class="funnel-card">
            <div class="funnel-card-label">留资线索</div>
            <div class="funnel-card-value">{{ summary.leads }}</div>
            <div class="funnel-card-sub">已跟进 {{ summary.contacted }} · 已放弃 {{ summary.lost }}</div>
          </div>
          <div class="funnel-card">
            <div class="funnel-card-label">访客留资率</div>
            <div class="funnel-card-value">{{ pct(summary.conversionRate) }}</div>
            <div class="funnel-card-sub">留资访客 / 独立访客</div>
          </div>
          <div class="funnel-card">
            <div class="funnel-card-label">已成交</div>
            <div class="funnel-card-value">{{ summary.won }}</div>
            <div class="funnel-card-sub">成交率 {{ pct(summary.wonRate) }} · 跟进率 {{ pct(summary.followRate) }}</div>
          </div>
          <div class="funnel-card">
            <div class="funnel-card-label">平均首次跟进</div>
            <div class="funnel-card-value">{{ avgFollowText }}</div>
            <div class="funnel-card-sub">线索提交到首条跟进记录</div>
          </div>
        </div>

        <section class="funnel-section">
          <div class="funnel-sec-head">
            <span class="funnel-sec-title">转化漏斗</span>
            <span class="funnel-sec-sub">从访问到成交，每一步流失多少</span>
          </div>
          <div v-for="row in funnelRows" :key="row.key" class="funnel-row">
            <span class="funnel-row-label">{{ row.label }}</span>
            <div class="funnel-bar-wrap">
              <div class="funnel-bar" :class="'bar-' + row.key" :style="{ width: row.pct + '%' }"></div>
            </div>
            <span class="funnel-row-count">{{ row.count }}</span>
            <span class="funnel-row-rate">{{ row.rateText }}</span>
          </div>
        </section>

        <section class="funnel-section">
          <div class="funnel-sec-head">
            <span class="funnel-sec-title">每日新增线索与成交</span>
            <span class="funnel-sec-sub">按线索提交日期</span>
          </div>
          <div v-if="trendBars.length" class="funnel-trend">
            <div
              v-for="d in trendBars"
              :key="d.date"
              class="funnel-trend-col funnel-click"
              :title="d.tip + '（点击查看当天线索）'"
              @click="goLeads({ from: d.date, to: d.date })"
            >
              <div class="funnel-trend-bars">
                <div class="funnel-trend-bar leads" :style="{ height: d.leadsPct + '%' }"></div>
                <div class="funnel-trend-bar won" :style="{ height: d.wonPct + '%' }"></div>
              </div>
              <span class="funnel-trend-date">{{ d.label }}</span>
            </div>
          </div>
          <p v-else class="funnel-empty">所选时段暂无线索数据</p>
          <div v-if="trendBars.length" class="funnel-trend-legend">
            <span class="lg-item"><i class="lg-dot leads"></i>线索</span>
            <span class="lg-item"><i class="lg-dot won"></i>成交</span>
          </div>
        </section>

        <section class="funnel-section">
          <div class="funnel-sec-head">
            <span class="funnel-sec-title">按来源</span>
            <span class="funnel-sec-sub">访客从哪来、哪条渠道留资与成交更好 · 点击行查看对应线索</span>
          </div>
          <div class="funnel-table-wrap">
            <table class="funnel-table">
              <thead>
                <tr>
                  <th>来源</th>
                  <th>访客</th>
                  <th>线索</th>
                  <th>留资率</th>
                  <th>已跟进</th>
                  <th>已成交</th>
                  <th>成交率</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in data.bySource"
                  :key="row.source"
                  class="funnel-click"
                  :title="`查看来源「${sourceLabel(row.source)}」的线索`"
                  @click="goLeads({ source: row.source })"
                >
                  <td>{{ sourceLabel(row.source) }}</td>
                  <td>{{ row.visitors }}</td>
                  <td>{{ row.leads }}</td>
                  <td>{{ rateText(row.conversionRate, row.visitors) }}</td>
                  <td>{{ row.contacted }}</td>
                  <td>{{ row.won }}</td>
                  <td>{{ rateText(row.wonRate, row.leads) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section class="funnel-section">
          <div class="funnel-sec-head">
            <span class="funnel-sec-title">按员工</span>
            <span class="funnel-sec-sub">谁接到的线索多、转化好（仅列有线索的员工）· 点击行查看该员工线索</span>
          </div>
          <div v-if="data.byStaff.length" class="funnel-table-wrap">
            <table class="funnel-table">
              <thead>
                <tr>
                  <th>员工</th>
                  <th>线索</th>
                  <th>已跟进</th>
                  <th>已成交</th>
                  <th>已放弃</th>
                  <th>跟进率</th>
                  <th>成交率</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="s in visibleStaff"
                  :key="s.staffId"
                  class="funnel-click"
                  :title="`查看 ${staffLabel(s)} 的线索`"
                  @click="goLeads({ staffId: String(s.staffId) })"
                >
                  <td>{{ staffLabel(s) }}</td>
                  <td>{{ s.leads }}</td>
                  <td>{{ s.contacted }}</td>
                  <td>{{ s.won }}</td>
                  <td>{{ s.lost }}</td>
                  <td>{{ rateText(s.followRate, s.leads) }}</td>
                  <td>{{ rateText(s.wonRate, s.leads) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="funnel-empty">所选时段暂无员工线索</p>
          <div v-if="data.byStaff.length > staffCap" class="funnel-more">
            <el-button link type="primary" @click="staffExpanded = !staffExpanded">
              {{ staffExpanded ? '收起' : `查看全部 ${data.byStaff.length} 人` }}
            </el-button>
          </div>
        </section>
      </template>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Refresh } from '@element-plus/icons-vue'
import {
  adminLeadFunnel,
  type LeadFunnel,
  type LeadFunnelStaffRow,
  type LeadFunnelSummary,
} from '@/api/leads'
import { SOURCE_LABELS } from '@/api/stats'
import { latestOnly, isSuperseded } from '@/api/latest'
import { useBreakpoint } from '@/composables/useBreakpoint'

const router = useRouter()
const { isPhone } = useBreakpoint()
const loading = ref(false)
const data = ref<LeadFunnel | null>(null)
const range = ref<[string, string] | null>(null)
const staffExpanded = ref(false)
const staffCap = 8

// 连续换日期 / 连点刷新时，旧响应不能盖掉新范围；signal 真取消在途请求。
const guard = latestOnly()
onUnmounted(() => guard.cancel())

// 本地时区取日期：同处东八区时与后端 TZ（默认 Asia/Shanghai）一致；
// 跨时区可能差一天，页面文案已明确说明。
function dayOffset(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const rangeShortcuts = [
  { text: '今天', value: () => [dayOffset(0), dayOffset(0)] },
  { text: '昨天', value: () => [dayOffset(-1), dayOffset(-1)] },
  { text: '近 7 天', value: () => [dayOffset(-6), dayOffset(0)] },
  { text: '近 30 天', value: () => [dayOffset(-29), dayOffset(0)] },
]

const rangeLabel = computed(() =>
  range.value ? `${range.value[0]} 至 ${range.value[1]}` : '全部时间（自上线起累计）'
)

const EMPTY_SUMMARY: LeadFunnelSummary = {
  visitors: 0,
  convertedVisitors: 0,
  leads: 0,
  contacted: 0,
  won: 0,
  lost: 0,
  conversionRate: 0,
  followRate: 0,
  wonRate: 0,
  avgFirstFollowHours: null,
}
const summary = computed<LeadFunnelSummary>(() => data.value?.summary ?? EMPTY_SUMMARY)

function pct(v: number): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '0.0%'
  return `${(n * 100).toFixed(1)}%`
}
function rateText(rate: number, denom: number): string {
  return denom > 0 ? pct(rate) : '—'
}
function sourceLabel(s: string): string {
  return SOURCE_LABELS[s] || s || '未知'
}
function staffLabel(s: LeadFunnelStaffRow): string {
  return s.staffName ? `${s.staffName}（${s.staffId}）` : `未命名（${s.staffId}）`
}

const avgFollowText = computed(() => {
  const h = summary.value.avgFirstFollowHours
  return h == null ? '—' : `${Number(h).toFixed(1)} 小时`
})

const funnelRows = computed(() => {
  const s = summary.value
  const steps = data.value?.funnel ?? []
  const max = Math.max(1, ...steps.map((x) => x.count))
  const rateOf: Record<string, string> = {
    visit: '基数',
    lead: `留资率 ${pct(s.conversionRate)}`,
    contacted: `跟进率 ${pct(s.followRate)}`,
    won: `成交率 ${pct(s.wonRate)}`,
  }
  return steps.map((st) => ({
    key: st.key,
    label: st.label,
    count: st.count,
    pct: st.count > 0 ? Math.max(2, Math.round((st.count / max) * 100)) : 0,
    rateText: rateOf[st.key] || '',
  }))
})

const trendBars = computed(() => {
  const rows = data.value?.trend ?? []
  if (!rows.length) return []
  const max = Math.max(1, ...rows.map((r) => r.leads))
  const step = rows.length > 12 ? Math.ceil(rows.length / 8) : 1
  return rows.map((r, i) => ({
    date: r.date,
    tip: `${r.date}：线索 ${r.leads} · 跟进 ${r.contacted} · 成交 ${r.won}`,
    leadsPct: r.leads > 0 ? Math.max(4, Math.round((r.leads / max) * 100)) : 0,
    wonPct: r.won > 0 ? Math.max(4, Math.round((r.won / max) * 100)) : 0,
    label: i % step === 0 || i === rows.length - 1 ? r.date.slice(5) : '',
  }))
})

// 下钻到「访客线索」：把看板当前区间带过去，来源 / 员工 / 单日再叠加。
// 看板只回答「哪一环流失」，跟进动作在线索页；跳过去后筛选条直接显示生效条件。
function goLeads(extra: Record<string, string>) {
  const query: Record<string, string> = {}
  if (range.value) {
    query.from = range.value[0]
    query.to = range.value[1]
  }
  for (const k of Object.keys(extra)) {
    if (extra[k]) query[k] = extra[k]
  }
  void router.push({ path: '/leads', query })
}

const visibleStaff = computed(() => {
  const rows = data.value?.byStaff ?? []
  return staffExpanded.value ? rows : rows.slice(0, staffCap)
})

async function load() {
  const signal = guard.next()
  loading.value = true
  try {
    const r = await adminLeadFunnel(
      { from: range.value ? range.value[0] : undefined, to: range.value ? range.value[1] : undefined },
      { signal }
    )
    if (!guard.isCurrent(signal)) return
    data.value = r
  } catch (e) {
    if (isSuperseded(e)) return
    /* 拦截器已提示 */
  } finally {
    if (guard.isCurrent(signal)) loading.value = false
  }
}

// 日期变化即重查（首次由 onMounted 触发，避免双请求）；换范围收起按员工展开态
watch(range, () => {
  staffExpanded.value = false
  void load()
})
onMounted(() => {
  void load()
})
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
.funnel-tip {
  margin: 10px 0 14px;
  color: #909399;
  font-size: 13px;
  line-height: 1.6;
}
.funnel-error {
  padding: 32px 0;
  text-align: center;
  color: #909399;
}
.funnel-cards {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
}
.funnel-card {
  border: 1px solid #ebeef5;
  border-radius: 10px;
  padding: 14px 16px;
  background: #fafbfc;
}
.funnel-card-label {
  font-size: 13px;
  color: #909399;
}
.funnel-card-value {
  margin-top: 6px;
  font-size: 26px;
  font-weight: 600;
  color: #303133;
  line-height: 1.2;
}
.funnel-card-sub {
  margin-top: 6px;
  font-size: 12px;
  color: #909399;
}
.funnel-section {
  margin-top: 22px;
}
.funnel-sec-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}
.funnel-sec-title {
  font-size: 15px;
  font-weight: 600;
  color: #303133;
}
.funnel-sec-sub {
  font-size: 12px;
  color: #909399;
}
.funnel-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}
.funnel-row-label {
  width: 72px;
  flex-shrink: 0;
  font-size: 13px;
  color: #606266;
  text-align: right;
}
.funnel-bar-wrap {
  flex: 1;
  min-width: 0;
  height: 18px;
  border-radius: 9px;
  background: #f2f4f7;
  overflow: hidden;
}
.funnel-bar {
  height: 100%;
  border-radius: 9px;
  transition: width 0.3s;
}
.funnel-bar.bar-visit {
  background: #409eff;
}
.funnel-bar.bar-lead {
  background: #36cfc9;
}
.funnel-bar.bar-contacted {
  background: #f6b45c;
}
.funnel-bar.bar-won {
  background: #67c23a;
}
.funnel-row-count {
  width: 48px;
  flex-shrink: 0;
  font-weight: 600;
  color: #303133;
  text-align: right;
}
.funnel-row-rate {
  width: 112px;
  flex-shrink: 0;
  font-size: 12px;
  color: #909399;
}
.funnel-trend {
  display: flex;
  align-items: flex-end;
  gap: 4px;
  height: 132px;
  padding: 6px 4px 0;
  overflow-x: auto;
  border-bottom: 1px solid #ebeef5;
}
.funnel-trend-col {
  flex: 1 0 16px;
  max-width: 42px;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
}
.funnel-trend-bars {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: 2px;
  width: 100%;
  height: 96px;
}
.funnel-trend-bar {
  width: 7px;
  border-radius: 3px 3px 0 0;
}
.funnel-trend-bar.leads {
  background: #409eff;
}
.funnel-trend-bar.won {
  background: #67c23a;
}
.funnel-trend-date {
  margin-top: 6px;
  font-size: 10px;
  color: #909399;
  white-space: nowrap;
  height: 14px;
}
.funnel-trend-legend {
  display: flex;
  gap: 16px;
  margin-top: 8px;
  font-size: 12px;
  color: #606266;
}
.lg-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.lg-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.lg-dot.leads {
  background: #409eff;
}
.lg-dot.won {
  background: #67c23a;
}
.funnel-table-wrap {
  width: 100%;
  overflow-x: auto;
}
.funnel-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.funnel-table th,
.funnel-table td {
  padding: 9px 10px;
  border-bottom: 1px solid #ebeef5;
  text-align: right;
  white-space: nowrap;
}
.funnel-table th:first-child,
.funnel-table td:first-child {
  text-align: left;
}
.funnel-table th {
  color: #909399;
  font-weight: 500;
  background: #fafbfc;
}
.funnel-table td {
  color: #303133;
}
.funnel-click {
  cursor: pointer;
}
.funnel-table tbody tr.funnel-click:hover td {
  background: #f5f7fa;
}
.funnel-trend-col.funnel-click:hover .funnel-trend-bar {
  opacity: 0.75;
}
.funnel-empty {
  margin: 8px 0;
  color: #909399;
  font-size: 13px;
}
.funnel-more {
  margin-top: 8px;
  text-align: center;
}

@media (max-width: 1199px) {
  .funnel-cards {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 767px) {
  .phone-mode .bar-right {
    width: 100%;
  }
  .phone-mode .bar-right :deep(.el-date-editor) {
    flex: 1;
    width: auto !important;
    min-width: 0;
  }
  .phone-mode .funnel-cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .phone-mode .funnel-card-value {
    font-size: 22px;
  }
  .phone-mode .funnel-row {
    flex-wrap: wrap;
  }
  .phone-mode .funnel-row-label {
    width: 64px;
  }
  .phone-mode .funnel-bar-wrap {
    flex: 1;
  }
  .phone-mode .funnel-row-rate {
    width: 100%;
    padding-left: 74px;
    text-align: left;
  }
}
</style>
