<template>
  <div>
    <el-card>
      <div class="page-bar">
        <h3>访客线索</h3>
        <div class="bar-right">
          <!-- 导出跟着当前筛选走：管理员先筛出「本月未联系」，再导出交给同事跟进 -->
          <el-button :icon="Download" :loading="exporting" @click="onExport">导出 CSV</el-button>
          <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
        </div>
      </div>
      <p class="lead-tip">
        线索来自访客主动留资，需访客明示同意；撤回后线索会被删除。
      </p>

      <!-- 结论先行：四档计数卡是全局口径（后端 summary 不受筛选影响），点卡片即切状态筛选 -->
      <div class="status-cards">
        <div
          v-for="s in LEAD_STATUSES"
          :key="s"
          class="status-card"
          :class="{ active: filters.status === s }"
          :data-status="s"
          @click="onStatusCard(s)"
        >
          <div class="status-label">{{ LEAD_STATUS_LABELS[s] }}</div>
          <div class="status-value">{{ summary[s] }}</div>
        </div>
      </div>

      <!-- 访客 → 留资转化分析：把匿名访客洞察与显式留资串成业务故事 -->
      <div v-if="conversion" class="conv-card">
        <div class="conv-head">
          <span class="conv-title">访客 → 留资转化</span>
          <span class="conv-rate">{{ (conversion.conversionRate * 100).toFixed(1) }}%</span>
        </div>
        <!-- 口径显式化：这张卡只按日期范围统计，不受下方状态 / 来源 / 关键字筛选影响；
             不说清楚，管理员筛完「已成交」后会误把全局转化率当成当前筛选的转化率。 -->
        <p class="conv-tip">按{{ rangeLabel }}统计，不受下方状态 / 来源 / 关键字筛选影响</p>
        <div class="conv-stats">
          <div class="conv-stat">
            <span class="conv-num">{{ conversion.totalVisitors }}</span>
            <span class="conv-label">独立访客</span>
          </div>
          <div class="conv-stat">
            <span class="conv-num">{{ conversion.convertedVisitors }}</span>
            <span class="conv-label">留资访客</span>
          </div>
          <div class="conv-stat">
            <span class="conv-num">{{ conversion.totalLeads }}</span>
            <span class="conv-label">线索总数</span>
          </div>
        </div>
        <div class="conv-by-source">
          <div v-for="row in conversion.bySource" :key="row.source" class="conv-src-row">
            <span class="conv-src-label">{{ sourceLabel(row.source) }}</span>
            <span class="conv-src-nums">{{ row.visitors }} → {{ row.leads }}</span>
          </div>
        </div>
      </div>

      <div class="filter-bar">
        <el-select v-model="filters.status" placeholder="全部状态" clearable style="width: 140px">
          <el-option
            v-for="s in LEAD_STATUSES"
            :key="s"
            :label="LEAD_STATUS_LABELS[s]"
            :value="s"
          />
        </el-select>
        <el-select v-model="filters.source" placeholder="全部来源" clearable style="width: 140px">
          <el-option
            v-for="(label, key) in SOURCE_LABELS"
            :key="key"
            :label="label"
            :value="key"
          />
        </el-select>
        <el-input
          v-model="filters.staffId"
          placeholder="员工编号"
          clearable
          style="width: 130px"
        />
        <el-input
          v-model="filters.keyword"
          placeholder="姓名或手机号，精确匹配"
          clearable
          style="width: 230px"
        />
        <el-date-picker
          v-model="range"
          type="daterange"
          unlink-panels
          range-separator="至"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
          value-format="YYYY-MM-DD"
          clearable
          style="width: 260px"
        />
        <el-button :type="filters.due === 1 ? 'primary' : 'default'" @click="onDueToggle">
          已到点待跟进
        </el-button>
        <el-button type="primary" @click="onSearch">查询</el-button>
        <el-button @click="onReset">重置</el-button>
      </div>

      <!-- 手机端只留「访客 / 联系方式 / 需求 / 状态 / 操作」；提交时间、来源、
           所属员工属低价值列，窄屏收起（用 v-if 收列而不是 CSS 隐藏 td，避免表头错位）。 -->
      <el-table :data="rows" v-loading="loading" border stripe>
        <el-table-column prop="createdAt" label="提交时间" width="170" v-if="!isPhone" />
        <el-table-column label="访客" min-width="140">
          <template #default="{ row }">
            <div class="cell-name">{{ row.name || '—' }}</div>
            <div class="cell-sub">{{ row.company || '—' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="联系方式" min-width="150">
          <template #default="{ row }">
            <ContactCell :phone="row.phone" :allow-dial="isPhone" />
          </template>
        </el-table-column>
        <el-table-column prop="need" label="需求" min-width="180" show-overflow-tooltip />
        <el-table-column label="来源" width="100" v-if="!isPhone">
          <template #default="{ row }">{{ sourceLabel(row.source) }}</template>
        </el-table-column>
        <el-table-column label="所属员工" width="140" v-if="!isPhone">
          <template #default="{ row }">
            {{ row.staffName ? `${row.staffName}（${row.staffId}）` : `#${row.staffId}` }}
          </template>
        </el-table-column>
        <el-table-column label="下次跟进" width="175" v-if="!isPhone">
          <template #default="{ row }">
            <span>{{ formatFollowTime(row.nextFollowAt) || '—' }}</span>
            <el-tag v-if="row.nextFollowNotifiedAt" type="info" size="small" style="margin-left: 4px">提醒已发</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="120">
          <template #default="{ row }">
            <el-tag :type="statusTag(row.status)" size="small">{{ statusLabel(row.status) }}</el-tag>
            <el-tag v-if="row.slaNotified" type="danger" size="small" style="margin-left: 4px">已提醒</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="负责人" width="110">
          <template #default="{ row }">{{ row.ownerName || '未分配' }}</template>
        </el-table-column>
        <el-table-column label="操作" width="130" align="center">
          <template #default="{ row }">
            <el-button link type="primary" @click="openLead(row as Lead)">查看</el-button>
            <el-button link type="primary" @click="openLead(row as Lead, true)">跟进</el-button>
          </template>
        </el-table-column>
      </el-table>
      <!-- 空态分流：有筛选时给「清空筛选」出口，没筛选时说明线索从哪来，
           避免「空表」被误读成接口坏了或线索没同步。 -->
      <div v-if="!loading && !rows.length" class="lead-empty">
        <template v-if="hasFilters">
          <span>当前筛选条件下暂无线索</span>
          <el-button link type="primary" @click="onReset">清空筛选</el-button>
        </template>
        <span v-else>还没有访客留资。访客在小程序名片页主动留下联系方式后，线索会出现在这里。</span>
      </div>

      <el-pagination
        class="table-pager"
        :current-page="page"
        :page-size="size"
        :total="total"
        :page-sizes="[10, 20, 50]"
        layout="total, sizes, prev, pager, next"
        background
        @current-change="onPageChange"
        @size-change="onSizeChange"
      />
    </el-card>

    <!-- 详情抽屉：查看 / 跟进两个入口共用，底部始终可编辑跟进。
         手机端尺寸 100%，与 Stats 明细抽屉同一响应式惯例。 -->
    <el-drawer v-model="drawerOpen" title="线索详情" :size="isPhone ? '100%' : '560px'">
      <dl v-if="current" class="lead-fields">
        <div v-for="f in detailFields" :key="f.label" class="lead-field">
          <dt>{{ f.label }}</dt>
          <dd>
            <ContactCell
              v-if="f.label === '手机号'"
              :phone="f.value === '—' ? '' : f.value"
              :allow-dial="isPhone"
              always
            />
            <template v-else>{{ f.value }}</template>
          </dd>
        </div>
      </dl>

      <!-- 跟进记录时间线（0101）：员工在小程序拨号后记的跟进、管理员在后台记的跟进
           都落在这里；只增不改，按时间倒序。 -->
      <div v-if="current" class="follow-history">
        <h4>跟进记录</h4>
        <p v-if="followsLoading" class="follow-empty">加载中…</p>
        <p v-else-if="followsError" class="follow-empty">
          {{ followsError }}
          <el-button link type="primary" size="small" @click="loadFollows(current.id)">重试</el-button>
        </p>
        <p v-else-if="!follows.length" class="follow-empty">还没有跟进记录</p>
        <div v-else class="follow-list">
          <div v-for="f in follows" :key="f.id" class="follow-item">
            <div class="follow-item-head">
              <span class="follow-actor">{{ f.actorName || (f.actorType === 'employee' ? '员工' : '管理员') }}</span>
              <span class="follow-actor-type">{{ f.actorType === 'employee' ? '员工' : '管理员' }}</span>
              <span class="follow-channel">{{ channelLabel(f.channel) }}</span>
              <span class="follow-time">{{ formatFollowTime(f.createdAt) }}</span>
            </div>
            <div class="follow-content">{{ f.content }}</div>
            <div class="follow-item-meta">
              <span v-if="f.statusAfter">跟进后状态：{{ statusLabel(f.statusAfter) }}</span>
              <span v-if="f.nextFollowAt">下次跟进：{{ formatFollowTime(f.nextFollowAt) }}</span>
            </div>
          </div>
        </div>
        <div class="follow-add">
          <div class="follow-add-title">记一条跟进</div>
          <el-input
            v-model="followRecordForm.content"
            type="textarea"
            :rows="3"
            :maxlength="500"
            placeholder="记录本次沟通内容与下一步安排"
          />
          <div class="follow-add-row">
            <el-select v-model="followRecordForm.channel" placeholder="联系渠道" style="width: 110px">
              <el-option
                v-for="(label, key) in LEAD_CHANNEL_LABELS"
                :key="key"
                :label="label"
                :value="key"
              />
            </el-select>
            <el-select v-model="followRecordForm.status" placeholder="跟进后状态" style="width: 140px">
              <el-option label="不改状态" value="" />
              <el-option
                v-for="s in LEAD_STATUSES"
                :key="s"
                :label="LEAD_STATUS_LABELS[s]"
                :value="s"
              />
            </el-select>
            <el-date-picker
              v-model="followRecordForm.nextAt"
              type="datetime"
              value-format="YYYY-MM-DDTHH:mm"
              placeholder="下次跟进时间（本地）"
              style="width: 190px"
            />
            <el-button type="primary" :loading="followSaving" @click="saveFollowRecord">记录跟进</el-button>
          </div>
        </div>
      </div>

      <div v-if="current" class="follow-panel" :class="{ 'follow-focus': followFocused }">
        <h4>编辑跟进</h4>
        <div class="follow-row">
          <span class="follow-label">状态</span>
          <el-select v-model="followForm.status" placeholder="跟进状态" style="width: 180px">
            <el-option
              v-for="s in LEAD_STATUSES"
              :key="s"
              :label="LEAD_STATUS_LABELS[s]"
              :value="s"
            />
          </el-select>
        </div>
        <div class="follow-row">
          <span class="follow-label">负责人</span>
          <el-select v-model="followForm.ownerAdminId" placeholder="未分配" clearable style="width: 180px">
            <el-option label="未分配" :value="0" />
            <el-option
              v-for="o in owners"
              :key="o.id"
              :label="o.username"
              :value="o.id"
            />
          </el-select>
        </div>
        <div class="follow-row follow-note">
          <span class="follow-label">跟进备注</span>
          <el-input
            v-model="followForm.note"
            type="textarea"
            :rows="4"
            :maxlength="500"
            placeholder="记录沟通结果与下一步安排"
          />
          <span class="note-count">{{ followForm.note.length }}/500</span>
        </div>
        <div class="follow-actions">
          <el-button type="primary" :loading="saving" @click="saveFollow">保存</el-button>
        </div>
      </div>
    </el-drawer>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { Refresh, Download } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import {
  adminLead,
  adminLeadConversion,
  adminLeadExport,
  adminLeadFollow,
  adminLeadFollowCreate,
  adminLeadFollows,
  adminLeadOwners,
  adminLeads,
  markLeadsSeen,
  LEAD_CHANNEL_LABELS,
  LEAD_STATUS_LABELS,
  LEAD_STATUSES,
  type Lead,
  type LeadFollow,
  type LeadFollowChannel,
  type LeadFollowCreatePayload,
  type LeadFollowPayload,
  type LeadListQuery,
  type LeadOwner,
  type LeadStatus,
  type LeadConversion,
  type LeadSummary,
} from '@/api/leads'
import { SOURCE_LABELS } from '@/api/stats'
import { latestOnly, isSuperseded } from '@/api/latest'
import { useBreakpoint } from '@/composables/useBreakpoint'
import { clearLeadUnread } from '@/store/leadUnread'
import ContactCell from '@/components/ContactCell.vue'

const route = useRoute()
const { isPhone } = useBreakpoint()
const loading = ref(false)
const rows = ref<Lead[]>([])
const total = ref(0)
const page = ref(1)
const size = ref(20)
const summary = ref<LeadSummary>({ new: 0, following: 0, won: 0, lost: 0 })
const owners = ref<LeadOwner[]>([])
const conversion = ref<LeadConversion | null>(null)
const range = ref<[string, string] | null>(null)
// 导出在途：CSV 可能几百 KB，连点会并发下多个文件
const exporting = ref(false)
const filters = reactive<{
  status: LeadStatus | ''
  source: string
  staffId: string
  keyword: string
  due: 1 | undefined
}>({ status: '', source: '', staffId: '', keyword: '', due: undefined })

// 连续换筛选 / 翻页会发多次请求，旧响应不能盖掉新结果；signal 真取消在途请求。
const guard = latestOnly()
onUnmounted(() => guard.cancel())

function statusLabel(s: string): string {
  return LEAD_STATUS_LABELS[s as LeadStatus] || s
}
function statusTag(s: string): 'success' | 'warning' | 'danger' | 'primary' {
  if (s === 'won') return 'success'
  if (s === 'lost') return 'danger'
  if (s === 'following') return 'warning'
  return 'primary'
}
function sourceLabel(s: string): string {
  return SOURCE_LABELS[s] || s
}

// 从线索转化看板下钻：路由 query 预填对应筛选（source / staffId / from+to / status）。
// 白名单校验后再写进筛选：手改地址栏传个非法日期或非数字员工编号时宁可忽略，
// 也不要把它原样发给后端换回一个 code=1。之后管理员仍可自由改筛选或点「重置」。
// 真日历校验：正则只能挡形状，2026-13-99 这种日期要挡掉，避免发给后端换回 code=1。
function isYmd(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00`)
  if (Number.isNaN(d.getTime())) return false
  return (
    d.getFullYear() === Number(s.slice(0, 4)) &&
    d.getMonth() + 1 === Number(s.slice(5, 7)) &&
    d.getDate() === Number(s.slice(8, 10))
  )
}
function routeStr(v: unknown): string {
  if (Array.isArray(v)) return routeStr(v[0])
  return typeof v === 'string' ? v.trim() : ''
}
function applyRouteQuery() {
  const q = route.query || {}
  const status = routeStr(q.status)
  if ((LEAD_STATUSES as string[]).includes(status)) filters.status = status as LeadStatus
  const source = routeStr(q.source)
  if (/^[A-Za-z0-9_-]{1,32}$/.test(source)) filters.source = source
  const staffId = routeStr(q.staffId)
  if (/^\d{1,12}$/.test(staffId)) filters.staffId = staffId
  const from = routeStr(q.from)
  const to = routeStr(q.to)
  if (isYmd(from) && isYmd(to) && from <= to) range.value = [from, to]
  const keyword = routeStr(q.keyword)
  if (keyword) filters.keyword = keyword.slice(0, 64)
  if (routeStr(q.due) === '1') filters.due = 1
}
// setup 阶段就预填（早于下方 watch(range) 注册）：这样首屏只会由 onMounted 各拉一次，
// 不会因为「先空后填」触发 watch 再拉一遍转化卡。
applyRouteQuery()

function queryParams(): LeadListQuery {
  return {
    page: page.value,
    size: size.value,
    status: filters.status || undefined,
    source: filters.source || undefined,
    staffId: filters.staffId ? Number(filters.staffId) : undefined,
    keyword: filters.keyword || undefined,
    from: range.value ? range.value[0] : undefined,
    to: range.value ? range.value[1] : undefined,
    due: filters.due,
  }
}

// 打开线索页即视为已读（0098）：首次成功加载后推进后端水位并清掉侧栏红点。
// 只打一次；失败不提示、不阻断列表，下次加载/进入会再试（否则红点永远消不掉）。
let seenMarked = false
async function markSeenOnce() {
  if (seenMarked) return
  seenMarked = true
  try {
    await markLeadsSeen()
    clearLeadUnread()
  } catch {
    seenMarked = false
  }
}

async function load() {
  const signal = guard.next()
  loading.value = true
  try {
    const r = await adminLeads(queryParams(), { signal })
    if (!guard.isCurrent(signal)) return
    rows.value = r.list
    total.value = r.total
    page.value = r.page
    summary.value = r.summary
    void markSeenOnce()
  } catch (e) {
    if (isSuperseded(e)) return
    /* 拦截器已提示 */
  } finally {
    if (guard.isCurrent(signal)) loading.value = false
  }
}

// 导出：参数与列表同口径，但去掉分页——导出的语义是「当前筛选的全部」。
// 后端无数据 / 超 5000 条时回 code=1，downloadCsv 会把 msg 抛上来，
// 不会出现「下载成功但打开是空表」。
async function onExport() {
  if (exporting.value) return
  exporting.value = true
  try {
    const q = queryParams()
    delete q.page
    delete q.size
    await adminLeadExport(q)
    ElMessage.success('已开始下载')
  } catch (e) {
    ElMessage.error((e as Error)?.message || '导出失败')
  } finally {
    exporting.value = false
  }
}

const rangeLabel = computed(() =>
  range.value ? `${range.value[0]} 至 ${range.value[1]}` : '全部时间'
)
const hasFilters = computed(() =>
  !!(filters.status || filters.source || filters.staffId || filters.keyword || filters.due)
)

async function loadConversion() {
  try {
    conversion.value = await adminLeadConversion({
      from: range.value ? range.value[0] : undefined,
      to: range.value ? range.value[1] : undefined,
    })
  } catch {
    /* 转化分析失败不阻断主流程 */
  }
}
// 日期范围一变（含点「重置」清空）就刷新转化卡，不能等用户再点一次「查询」；
// 否则卡片还停在旧日期口径上，与页面上选的范围对不上。
watch(range, () => {
  void loadConversion()
})

function onStatusCard(s: LeadStatus) {
  // 再点一次当前状态即取消筛选，回到全部线索。
  filters.status = filters.status === s ? '' : s
  page.value = 1
  void load()
}
function onDueToggle() {
  // 「已到点待跟进」与状态卡正交：按到期时间升序看所有未终结线索，再点取消。
  filters.due = filters.due === 1 ? undefined : 1
  page.value = 1
  void load()
}
function onSearch() {
  page.value = 1
  void load()
  void loadConversion()
}
function onReset() {
  filters.status = ''
  filters.source = ''
  filters.staffId = ''
  filters.keyword = ''
  filters.due = undefined
  range.value = null
  page.value = 1
  void load()
}
function onPageChange(p: number) {
  page.value = p
  void load()
}
function onSizeChange(s: number) {
  size.value = s
  page.value = 1
  void load()
}

// 详情抽屉：两个入口都重新拉详情（列表不返回备注原文，保存后也要看到最新值）。
const drawerOpen = ref(false)
const current = ref<Lead | null>(null)
const followForm = reactive({ status: 'new' as LeadStatus, ownerAdminId: 0, note: '' })
const saving = ref(false)
const followFocused = ref(false)

// 跟进记录时间线（0101）：与「编辑跟进」并存——后者改状态 / 负责人 / 旧备注，
// 前者是只增不改的过程记录（员工在小程序拨号后记的跟进也落在这里）。
const follows = ref<LeadFollow[]>([])
const followsLoading = ref(false)
const followsError = ref('')
const followSaving = ref(false)
const followRecordForm = reactive<{
  content: string
  channel: LeadFollowChannel
  status: LeadStatus | ''
  nextAt: string
}>({ content: '', channel: 'phone', status: '', nextAt: '' })

function resetFollowRecordForm() {
  followRecordForm.content = ''
  followRecordForm.channel = 'phone'
  followRecordForm.status = ''
  followRecordForm.nextAt = ''
}

function channelLabel(c: string): string {
  return LEAD_CHANNEL_LABELS[c as LeadFollowChannel] || c
}

// 时间线按浏览器本地时区显示到分钟：后端时间可能带 Z / 偏移，直接截 ISO
// 会把 UTC 时间当成本地时间显示（东八区差 8 小时）。
function formatFollowTime(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  const pad = (n: number) => (n < 10 ? '0' + n : '' + n)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function loadFollows(id: number) {
  followsLoading.value = true
  followsError.value = ''
  try {
    follows.value = await adminLeadFollows(id)
  } catch (e) {
    if (isSuperseded(e)) return
    follows.value = []
    followsError.value = '跟进记录加载失败'
  } finally {
    followsLoading.value = false
  }
}

async function saveFollowRecord() {
  if (!current.value || followSaving.value) return
  const content = followRecordForm.content.trim()
  if (!content) {
    ElMessage.warning('请填写跟进内容')
    return
  }
  followSaving.value = true
  try {
    const payload: LeadFollowCreatePayload = { content, channel: followRecordForm.channel }
    if (followRecordForm.status) payload.status = followRecordForm.status
    // 选择器给的是浏览器本地时间，转 RFC3339 UTC 再提交；后端解析后按本地时区显示。
    if (followRecordForm.nextAt) {
      const d = new Date(followRecordForm.nextAt)
      if (!isNaN(d.getTime())) payload.nextFollowAt = d.toISOString()
    }
    await adminLeadFollowCreate(current.value.id, payload)
    ElMessage.success('已记录跟进')
    resetFollowRecordForm()
    await loadFollows(current.value.id)
    try {
      current.value = await adminLead(current.value.id)
    } catch {
      /* 详情刷新失败不影响时间线已更新 */
    }
    void load()
  } catch (e) {
    if (isSuperseded(e)) return
    /* 拦截器已提示 */
  } finally {
    followSaving.value = false
  }
}

async function openLead(row: Lead, focusFollow = false) {
  try {
    const detail = await adminLead(row.id)
    current.value = detail
    followForm.status = detail.status
    followForm.ownerAdminId = detail.ownerAdminId || 0
    followForm.note = detail.note || ''
    followFocused.value = focusFollow
    follows.value = []
    followsError.value = ''
    resetFollowRecordForm()
    drawerOpen.value = true
    void loadFollows(detail.id)
    if (focusFollow) {
      await nextTick()
      const el = document.querySelector('.follow-panel')
      if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' })
    }
  } catch (e) {
    if (isSuperseded(e)) return
    /* 拦截器已提示 */
  }
}

const detailFields = computed(() => {
  const l = current.value
  if (!l) return [] as { label: string; value: string }[]
  return [
    { label: '线索编号', value: String(l.id) },
    { label: '企业编号', value: String(l.companyId) },
    { label: '提交时间', value: l.createdAt || '—' },
    { label: '更新时间', value: l.updatedAt || '—' },
    { label: '访客姓名', value: l.name || '—' },
    { label: '手机号', value: l.phone || '—' },
    { label: '单位', value: l.company || '—' },
    { label: '需求', value: l.need || '—' },
    { label: '来源', value: sourceLabel(l.source) },
    { label: '所属员工', value: l.staffName ? `${l.staffName}（${l.staffId}）` : `#${l.staffId}` },
    { label: '员工编号', value: String(l.staffId) },
    { label: '状态', value: statusLabel(l.status) },
    { label: '负责人', value: l.ownerName || '未分配' },
    { label: '负责人编号', value: String(l.ownerAdminId) },
    { label: '跟进备注', value: l.note || '—' },
    { label: '最近跟进', value: formatFollowTime(l.lastFollowAt || null) || '—' },
    { label: '下次跟进', value: formatFollowTime(l.nextFollowAt || null) || '—' },
    { label: '跟进提醒已发', value: formatFollowTime(l.nextFollowNotifiedAt || null) || '—' },
  ]
})

async function saveFollow() {
  if (!current.value || saving.value) return
  const payload: LeadFollowPayload = {
    status: followForm.status,
    ownerAdminId: Number(followForm.ownerAdminId) || 0,
    note: followForm.note,
  }
  saving.value = true
  try {
    await adminLeadFollow(current.value.id, payload)
    ElMessage.success('已保存')
    drawerOpen.value = false
    await load()
  } catch (e) {
    if (isSuperseded(e)) return
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}

async function loadOwners() {
  try {
    owners.value = await adminLeadOwners()
  } catch {
    /* 拦截器已提示：下拉留空，管理员可在保存时看到后端拒绝 */
  }
}

onMounted(() => {
  void load()
  void loadConversion()
  void loadOwners()
})
</script>

<style scoped>
.page-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.page-bar h3 {
  margin: 0;
}
.bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.lead-tip {
  margin: 0 0 16px;
  color: #606266;
  font-size: 13px;
}
.status-cards {
  display: flex;
  gap: 16px;
  margin-bottom: 16px;
}
.status-card {
  flex: 1;
  padding: 16px 20px;
  border: 1px solid #ebeef5;
  border-radius: 6px;
  background: #fafcff;
  cursor: pointer;
}
.status-card.active {
  border-color: #409eff;
  background: #ecf5ff;
}
.status-label {
  color: #606266;
  font-size: 13px;
}
.status-value {
  margin-top: 6px;
  font-size: 24px;
  font-weight: 600;
}
.conv-card {
  background: #f5f7fa;
  border-radius: 8px;
  padding: 16px;
  margin-bottom: 16px;
}
.conv-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.conv-title { font-size: 14px; font-weight: 600; color: #303133; }
.conv-rate { font-size: 20px; font-weight: 700; color: var(--el-color-primary); }
.conv-tip { margin: -6px 0 12px; font-size: 12px; color: #909399; }
.conv-stats { display: flex; gap: 24px; margin-bottom: 12px; }
.conv-stat { text-align: center; }
.conv-num { display: block; font-size: 22px; font-weight: 700; color: #303133; }
.conv-label { font-size: 12px; color: #909399; }
.conv-by-source { border-top: 1px solid #ebeef5; padding-top: 8px; }
.conv-src-row { display: flex; justify-content: space-between; padding: 2px 0; font-size: 13px; }
.conv-src-label { color: #606266; }
.conv-src-nums { color: #909399; }
.filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 16px;
}
.cell-name {
  font-weight: 600;
}
.cell-sub {
  color: #909399;
  font-size: 12px;
}
.lead-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 12px 0;
  color: #909399;
  text-align: center;
}
/* 手机端空态按钮另起一行，避免与说明文字挤在一行 */
@media (max-width: 767px) {
  .lead-empty {
    flex-direction: column;
    gap: 4px;
  }
}
.table-pager {
  margin-top: 12px;
  justify-content: flex-end;
}
.lead-fields {
  margin: 0 0 16px;
}
.lead-field {
  display: flex;
  padding: 8px 0;
  border-bottom: 1px solid #f0f2f5;
}
.lead-field dt {
  width: 100px;
  flex: 0 0 100px;
  color: #909399;
}
.lead-field dd {
  margin: 0;
  word-break: break-all;
}
.follow-panel {
  border-top: 1px solid #ebeef5;
  padding-top: 12px;
}
.follow-panel.follow-focus {
  outline: 2px solid var(--el-color-primary-light-5);
  outline-offset: 8px;
  border-radius: 4px;
}
.follow-panel h4 {
  margin: 0 0 12px;
}
.follow-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}
.follow-label {
  width: 72px;
  flex: 0 0 72px;
  color: #606266;
}
.follow-note {
  align-items: flex-start;
}
.note-count {
  color: #909399;
  font-size: 12px;
  align-self: flex-end;
}
.follow-actions {
  display: flex;
  justify-content: flex-end;
}
.follow-history {
  border-top: 1px solid #ebeef5;
  padding: 12px 0 4px;
  margin-bottom: 12px;
}
.follow-history h4 {
  margin: 0 0 10px;
}
.follow-empty {
  margin: 0 0 10px;
  color: #909399;
  font-size: 13px;
}
.follow-list {
  margin-bottom: 12px;
}
.follow-item {
  padding: 10px 12px;
  margin-bottom: 8px;
  background: #f7f9fc;
  border-radius: 6px;
}
.follow-item-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: #909399;
}
.follow-actor {
  color: #303133;
  font-weight: 600;
}
.follow-actor-type,
.follow-channel {
  padding: 1px 6px;
  border-radius: 3px;
  background: #eef2f8;
  color: #606266;
}
.follow-time {
  margin-left: auto;
}
.follow-content {
  margin-top: 6px;
  font-size: 13px;
  color: #303133;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
.follow-item-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 6px;
  font-size: 12px;
  color: #909399;
}
.follow-add {
  padding: 12px;
  border: 1px dashed #dcdfe6;
  border-radius: 6px;
}
.follow-add-title {
  margin-bottom: 8px;
  font-size: 13px;
  color: #606266;
}
.follow-add-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
@media (max-width: 767px) {
  .status-cards {
    flex-wrap: wrap;
  }
  .status-card {
    flex: 1 1 44%;
  }
  .filter-bar > * {
    width: 100% !important;
  }
}
</style>
