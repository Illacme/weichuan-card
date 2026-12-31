<template>
  <el-card>
    <!-- embedded=true：被「行业运营」内嵌在「行业包」页签里时，不再重复自己的标题栏；
         页签本身有名字，刷新按钮也不必重复（两页各自加载、互不影响）。 -->
    <div v-if="!props.embedded" class="page-bar">
      <h3>行业包</h3>
      <div class="bar-right">
        <span class="bar-tip">开通企业时「一步到位」套用的默认值，随版本分发、只读</span>
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
      </div>
    </div>

    <el-alert
      type="info"
      :closable="false"
      show-icon
      title="行业包只装「结构与默认值」"
      description="外观档位、分类骨架、板块标题、流程开关。它不装任何企业数据：员工、案例、线索都不会随包分发——否则每个新客户开箱就会看到别人家公司。开通时包内容会被复制成该企业自己的行，之后改包、退役包都不影响已开通的客户。"
      style="margin-bottom: 14px"
    />

    <!-- 风格系统 v2 预设清单（只读）：这里给平台运营看合同层有哪些预设，
         真正套用入口在「内容管理 → 风格模板」第 4 步。 -->
    <el-collapse v-if="stylePresets" class="style-preset-collapse">
      <el-collapse-item name="presets">
        <template #title>
          <span>风格预设组合（只读 · 已支持整组套用）</span>
          <el-tag type="success" size="small" effect="plain" style="margin-left: 8px">已启用</el-tag>
        </template>
        <div class="preset-note">
          模块变体（如名片卡侧栏、业绩横滑、服务图标网格）与整套预设均已在「内容管理 → 风格模板」第 4 步可选，
          选预设后展开为 layoutVariants 保存，仍可逐模块微调；这里列出的清单仅作只读展示。
          变体最终观感以真机验收 T61–T67 为准。
        </div>
        <div class="preset-modules">
          <div v-for="v in stylePresets.variants" :key="v.module" class="preset-module">
            <span class="preset-module-name">{{ v.module }}</span>
            <span class="preset-module-values">{{ v.variants.join(' / ') }}</span>
          </div>
        </div>
        <div class="preset-note preset-presets-title">预设组合</div>
        <div class="preset-modules">
          <div v-for="p in stylePresets.presets" :key="p.id" class="preset-module">
            <span class="preset-module-name">{{ p.name }}</span>
            <span class="preset-module-values">{{ p.legacyStyleId ? `兼容现有风格 ${p.legacyStyleId}` : '新预设' }}</span>
          </div>
        </div>
      </el-collapse-item>
    </el-collapse>

    <!-- 状态筛选放在表格上方（不塞进 page-bar）：embedded=true 被「行业运营」内嵌时
         标题栏会隐藏，但筛选仍应可用。本地过滤，与状态列的三种口径完全一致。 -->
    <div class="pack-filter">
      <el-select v-model="statusFilter" class="status-filter" placeholder="全部状态" clearable style="width: 130px">
        <el-option label="可用于开通" value="enabled" />
        <el-option label="已停用" value="disabled" />
        <el-option label="已退役" value="retired" />
      </el-select>
    </div>

    <el-table :data="visibleRows" v-loading="loading" border stripe>
      <el-table-column type="expand">
        <template #default="{ row }">
          <div class="pack-expand">
            <div class="expand-row">
              <div class="expand-title">板块标题（「默认」为端上写死名）</div>
              <div class="expand-vals">
                <el-tag v-for="t in contentRows(row as IndustryPack)" :key="t.label" size="small" effect="plain">
                  {{ t.label }}：{{ t.value }}
                </el-tag>
              </div>
            </div>
            <div class="expand-row">
              <div class="expand-title">流程开关（开通时写入）</div>
              <div class="expand-text">{{ workflowText(row as IndustryPack) }}</div>
            </div>
            <div class="expand-row" v-if="row.poster">
              <div class="expand-title">海报默认值（开通 / 绑包 / 升级时写入企业海报模板）</div>
              <div class="expand-vals">
                <el-tag size="small" effect="plain">版式：{{ row.poster.templateName }}</el-tag>
                <el-tag size="small" effect="plain">字体：{{ row.poster.posterFontName }}</el-tag>
                <el-tag size="small" effect="plain">配色：{{ row.poster.textColorName }}</el-tag>
                <el-tag size="small" effect="plain">默认标语：{{ row.poster.customText || '未设置' }}</el-tag>
                <el-tag size="small" effect="plain">{{ row.poster.copywriting?.length || 0 }} 条朋友圈文案</el-tag>
              </div>
            </div>
            <div class="expand-row">
              <div class="expand-title">推荐素材 · 图标（行业词）</div>
              <div class="cat-list">
                <el-tag v-for="k in row.assets.iconKeywords" :key="k" size="small" effect="plain">
                  {{ k }}
                </el-tag>
                <span v-if="!row.assets.iconKeywords.length" class="muted">未配置</span>
              </div>
            </div>
            <div class="expand-row">
              <div class="expand-title">推荐素材 · 封面 / 海报（按调性风格词，推荐会随词组切换风格）</div>
              <div class="cat-list">
                <el-tag v-for="k in row.assets.coverKeywords" :key="'c-' + k" size="small" effect="plain" type="success">
                  封面 {{ k }}
                </el-tag>
                <el-tag v-for="k in row.assets.posterKeywords" :key="'p-' + k" size="small" effect="plain" type="warning">
                  海报 {{ k }}
                </el-tag>
                <span v-if="!row.assets.coverKeywords?.length && !row.assets.posterKeywords?.length" class="muted">未配置</span>
              </div>
            </div>
            <div class="expand-row">
              <div class="expand-title">推荐素材 · 缩略图预览（与上方关键词同源；采用后归企业自己所有）</div>
              <div v-if="(row.recommendedAssets ?? []).length" class="rec-groups">
                <div v-for="g in row.recommendedAssets" :key="g.category" class="rec-group">
                  <span class="rec-label">{{ groupLabel(g.category) }}</span>
                  <div class="rec-thumbs">
                    <img
                      v-for="it in g.items"
                      :key="it.id"
                      class="rec-thumb"
                      :src="libraryFileUrl(it.thumb)"
                      :alt="it.name"
                      loading="lazy"
                    />
                    <span v-if="!g.items.length" class="muted">无</span>
                  </div>
                </div>
              </div>
              <span v-else class="muted">未配置</span>
            </div>
            <div class="expand-row">
              <div class="expand-title">包内容大图（只看本包自己的分类封面与推荐素材，不掺企业演示数据）</div>
              <el-button size="small" :icon="ZoomIn" @click="openPreview(row as IndustryPack)">
                查看内容大图
              </el-button>
            </div>
            <div class="expand-row">
              <div class="expand-title">看板预置（维度字段与卡片；实际分布见「行业看板」）</div>
              <div class="expand-text">{{ dashboardText(row as IndustryPack) }}</div>
            </div>
            <div class="expand-row">
              <div class="expand-title">分类骨架（数组顺序即小程序 Tab 顺序；缩略图为开通后默认封面）</div>
              <div class="cat-list">
                <el-tag v-for="c in row.categories" :key="c.sort" size="small" effect="plain">
                  <span class="cat-tag-inner">
                    <img
                      v-if="c.iconThumb"
                      class="cat-thumb"
                      :src="libraryFileUrl(c.iconThumb)"
                      :alt="c.name + ' 默认封面'"
                      loading="lazy"
                    />
                    <span>{{ c.sort }}. {{ c.name }}</span>
                  </span>
                </el-tag>
              </div>
            </div>
            <div v-if="row.description" class="expand-desc">{{ row.description }}</div>
          </div>
        </template>
      </el-table-column>
      <!-- 手机端只留「展开 + 名称 + 版本(版本历史入口) + 状态(启停)」：
           原表 8 列固定宽约 1030px，编码/风格/分类数/使用情况都能在展开区或大图里看到。 -->
      <el-table-column prop="name" label="名称" min-width="140" show-overflow-tooltip />
      <el-table-column prop="code" label="编码" min-width="200" show-overflow-tooltip v-if="!isPhone">
        <template #default="{ row }"><code class="mono">{{ row.code }}</code></template>
      </el-table-column>
      <el-table-column prop="version" label="版本" width="120" align="center">
        <template #default="{ row }">
          <div class="mono">{{ row.version }}</div>
          <el-button link type="primary" @click="openHistory(row as IndustryPack)">版本历史</el-button>
        </template>
      </el-table-column>
      <el-table-column label="状态" min-width="170" align="center">
        <template #default="{ row }">
          <div class="status-cell">
            <el-tag v-if="row.status !== 'stable'" type="info" size="small">已退役</el-tag>
            <template v-else>
              <el-tag :type="runtimeEnabled(row as IndustryPack) ? 'success' : 'info'" size="small">
                {{ runtimeEnabled(row as IndustryPack) ? '可用于开通' : '已停用' }}
              </el-tag>
              <el-button
                link
                size="small"
                :type="runtimeEnabled(row as IndustryPack) ? 'danger' : 'primary'"
                :loading="statusBusyCode === row.code"
                @click="toggleStatus(row as IndustryPack)"
              >{{ runtimeEnabled(row as IndustryPack) ? '停用' : '启用' }}</el-button>
            </template>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="风格模板" min-width="140" align="center" v-if="!isPhone">
        <template #default="{ row }">
          <div class="appearance-cell">
            <span
              v-if="appearanceColor(row as IndustryPack)"
              class="color-swatch"
              :style="{ backgroundColor: appearanceColor(row as IndustryPack) }"
            />
            <div class="appearance-text">
              <span>{{ styleName(row as IndustryPack) }}</span>
              <span class="appearance-color">
                {{ brandColorName(row as IndustryPack) }}{{ strengthText(row as IndustryPack) }}
              </span>
            </div>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="分类数" width="90" align="center" v-if="!isPhone">
        <template #default="{ row }">{{ row.categories.length }}</template>
      </el-table-column>
      <el-table-column label="使用情况" min-width="170" v-if="!isPhone">
        <template #default="{ row }">
          <div class="usage-bound">绑定 {{ row.usage.boundCompanies }} 家</div>
          <div v-if="row.usage.outdatedCompanies" class="usage-row">
            <el-tag type="warning" size="small" effect="plain">
              可升级 {{ row.usage.outdatedCompanies }} 家
            </el-tag>
          </div>
          <div class="form-hint">{{ lastAppliedText(row.usage) }}</div>
        </template>
      </el-table-column>
    </el-table>

    <el-empty v-if="!loading && !rows.length" description="本版本没有内置任何行业包" />

    <!-- 包自身的版本历史：读归档快照算出的结构化 diff，与企业应用历史不是一回事。 -->
    <el-dialog v-model="historyVisible" :title="`版本历史 · ${historyPackName}`" width="640px" class="resp-dialog">
      <div v-if="historyLoading" class="muted">正在加载版本历史…</div>
      <template v-else>
        <div v-for="v in historyRows" :key="v.version" class="history-version">
          <div class="history-title">
            <span class="mono">{{ v.version }}</span>
            <el-tag v-if="v.current" type="success" size="small" effect="plain">当前版本</el-tag>
            <el-tag v-else size="small" effect="plain">历史版本</el-tag>
          </div>
          <ul class="history-changes">
            <li v-for="(c, i) in v.changes" :key="i">
              <el-tag :type="changeTag(c.kind)" size="small" effect="plain">{{ changeLabel(c.kind) }}</el-tag>
              <span>{{ c.text }}</span>
            </li>
          </ul>
        </div>
        <el-empty v-if="!historyRows.length" description="暂无版本历史" />
      </template>
    </el-dialog>

    <!-- 包内容大图：只放大展示本包清单 + 按本包关键词解析出的素材库推荐。
         不用整页小程序示意——那套模板里烘焙了占位企业和占位封面，看起来像演示租户数据，
         对「这个包到底装了什么」没有回答价值。 -->
    <el-dialog
      v-model="previewVisible"
      :title="`包内容大图 · ${previewPackName}`"
      width="760px"
      class="resp-dialog"
    >
      <template v-if="previewPack">
        <div class="big-meta">
          <el-tag size="small" effect="plain">版本 {{ previewPack.version }}</el-tag>
          <el-tag size="small" effect="plain">
            {{ styleName(previewPack) }} · {{ brandColorName(previewPack) }}{{ strengthText(previewPack) }}
          </el-tag>
          <el-tag v-for="(v, m) in previewPack.variants" :key="m" size="small" effect="plain" type="success">
            {{ variantModuleLabel(m) }}：{{ v }}
          </el-tag>
          <span v-if="!Object.keys(previewPack.variants).length" class="muted">模块变体：跟随整体风格</span>
        </div>

        <div class="big-section">
          <div class="big-title">分类默认封面（{{ previewPack.categories.length }} 个分类）</div>
          <div class="big-grid">
            <div v-for="c in previewPack.categories" :key="c.sort" class="big-cell">
              <img
                v-if="c.iconThumb"
                class="big-cover"
                :src="libraryFileUrl(c.iconThumb)"
                :alt="c.name + ' 默认封面'"
              />
              <div class="big-name">{{ c.sort }}. {{ c.name }}</div>
            </div>
          </div>
        </div>

        <div v-for="g in previewPack.recommendedAssets ?? []" :key="g.category" class="big-section">
          <div class="big-title">
            推荐{{ groupLabel(g.category) }}素材（{{ g.keywords.join(' / ') || '无关键词' }}）
          </div>
          <div class="big-grid">
            <div v-for="it in g.items" :key="it.id" class="big-cell">
              <img class="big-cover" :src="libraryFileUrl(it.thumb)" :alt="it.name" />
              <div class="big-name">{{ it.name }}</div>
            </div>
            <span v-if="!g.items.length" class="muted">无</span>
          </div>
        </div>

        <div class="preview-note">全部来自本包清单与按本包关键词解析出的素材库推荐，不含企业演示数据。</div>
      </template>
    </el-dialog>
  </el-card>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Refresh, ZoomIn } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import {
  listIndustryPacks,
  getIndustryPackHistory,
  setIndustryPackStatus,
  type IndustryPack,
  type IndustryPackContent,
  type IndustryPackUsage,
  type IndustryPackHistoryChange,
  type IndustryPackVersion,
} from '@/api/industryPacks'
import { getStylePresets, type StylePresetsData } from '@/api/stylePresets'
import { libraryFileUrl } from '@/api/assets'
import { useBreakpoint } from '@/composables/useBreakpoint'

const { isPhone } = useBreakpoint()
// embedded=true：被「行业运营」父页签内嵌时隐藏自有标题栏；独立打开时保持原样。
const props = defineProps<{ embedded?: boolean }>()

// 内容行：null / 空串都显示为端上默认名——两者在端上呈现相同（见 IndustryPackContent 注释）。
const TITLE_ROWS: { key: keyof IndustryPackContent; label: string; fallback: string }[] = [
  { key: 'introTitle', label: '简介', fallback: '公司简介' },
  { key: 'achievementTitle', label: '业绩', fallback: '经典业绩' },
  { key: 'serviceTitle', label: '服务', fallback: '业务服务' },
  { key: 'leadEntryTitle', label: '留资', fallback: '留下联系方式' },
]

function contentRows(p: IndustryPack) {
  return TITLE_ROWS.map(({ key, label, fallback }) => ({
    label,
    value: p.content[key] ? p.content[key] : `默认（${fallback}）`,
  }))
}

function workflowText(p: IndustryPack): string {
  const show = p.workflow.showLeadEntry
  const days = p.workflow.leadPromiseDays
  const showText = show === null ? '留资入口：默认（显示）' : show ? '留资入口：显示' : '留资入口：隐藏'
  const daysText =
    days === null
      ? '承诺联系：默认（不承诺）'
      : days === 0
        ? '承诺联系：不承诺天数'
        : `承诺联系：${days} 天内`
  return `${showText} · ${daysText}`
}

// 风格 / 配色名称由后端 mptemplate 清单下发，前端只回落不造第二份名称表。
function styleName(p: IndustryPack): string {
  return p.styleName || p.styleId
}
function brandColorName(p: IndustryPack): string {
  return p.brandColorName || (p.brandColorId ? p.brandColorId : '默认色')
}
function appearanceColor(p: IndustryPack): string {
  return p.primaryColor || ''
}
// 旧后端没下发浓度时不显示 0%/NaN；有值时跟在配色名后，如「靛蓝 · 100%」。
function strengthText(p: IndustryPack): string {
  return typeof p.bgGradientStrength === 'number' ? ` · ${p.bgGradientStrength}%` : ''
}

function dashboardText(p: IndustryPack): string {
  const parts: string[] = []
  if (p.dashboard.dimensions.length) parts.push(`维度：${p.dashboard.dimensions.join('、')}`)
  if (p.dashboard.cards.length) parts.push(`卡片：${p.dashboard.cards.join('、')}`)
  return parts.length ? parts.join('；') : '未配置'
}

// 最近应用时间只展示日期（后端 RFC3339，直接截年月日，不做时区换算：
// 跨时区换算出「前一天」会让运营对不上当天操作）。
function lastAppliedText(usage: IndustryPackUsage): string {
  if (!usage.boundCompanies) return '暂无企业绑定'
  if (!usage.lastAppliedAt) return '暂无应用记录'
  return `最近应用 ${usage.lastAppliedAt.slice(0, 10)}`
}

const RECOMMENDED_LABELS: Record<string, string> = { icon: '图标', cover: '封面', poster: '海报' }
function groupLabel(category: string): string {
  return RECOMMENDED_LABELS[category] ?? category
}

// 包内容大图只读：放大的是本包清单 + 按本包关键词解析出的素材库推荐。
// 不用「风格模板」那套整页示意：它烘焙了占位企业和占位封面，看起来像演示租户数据，
// 对「这个包到底装了什么」没有回答价值。
const VARIANT_MODULE_LABELS: Record<string, string> = {
  hero: '顶部名片',
  profile: '公司简介',
  achievements: '经典业绩',
  services: '业务服务',
  lead: '留资入口',
}
function variantModuleLabel(module: string): string {
  return VARIANT_MODULE_LABELS[module] ?? module
}
const previewVisible = ref(false)
const previewPack = ref<IndustryPack | null>(null)
const previewPackName = computed(() => previewPack.value?.name ?? '')
function openPreview(p: IndustryPack) {
  previewPack.value = p
  previewVisible.value = true
}

// 行业包列表（只读）。
//
// 这里刻意没有「新增 / 编辑 / 删除」：包是**编译内置**的，跟二进制走。
// 做成后台可编辑会引出两个问题：包内容是所有部署共用的产品资产（改一次影响全部客户），
// 以及「这家企业当初按哪个版本开的」会失去稳定的真值源（包变了，历史版本对不上）。
// 要加包就改 internal/industrypack/packs/ 并随版本发布。

const rows = ref<IndustryPack[]>([])
// 本地状态筛选：与状态列「可用于开通 / 已停用 / 已退役」一一对齐。
const statusFilter = ref('')
const visibleRows = computed(() => {
  const f = statusFilter.value
  if (!f) return rows.value
  return rows.value.filter((p) =>
    f === 'enabled' ? runtimeEnabled(p)
      : f === 'disabled' ? p.status === 'stable' && !runtimeEnabled(p)
        : p.status !== 'stable'
  )
})
const loading = ref(false)

// 后台启用 / 停用：包内容仍是编译内置的只读资产，这里只切数据库里的覆盖行。
// 同一时刻只允许一个开关在途，避免连点两次把最后一次的中间态写回界面。
const statusBusyCode = ref('')
// 与后端 packRuntimeEnabled 同口径：清单 status 与覆盖行共同决定运行时可用性。
function runtimeEnabled(p: IndustryPack): boolean {
  return p.status === 'stable' && p.runtimeEnabled === true
}
async function toggleStatus(p: IndustryPack) {
  if (statusBusyCode.value) return
  const next = !runtimeEnabled(p)
  statusBusyCode.value = p.code
  try {
    const res = await setIndustryPackStatus(p.code, next)
    if (res.code === 0) {
      // 替换行对象而不是原地改入参：表格行是从接口数据来的，原地改会让
      // 调用方持有的那份数据也跟着变（单测里会串味，真机上也会污染刷新前的缓存）。
      rows.value = rows.value.map((r) =>
        r.code === p.code ? { ...r, runtimeEnabled: next } : r
      )
      ElMessage.success(next ? `已启用「${p.name}」` : `已停用「${p.name}」`)
    }
  } catch {
    // 拦截器已提示；本地状态保持原值，不把失败显示成成功
  } finally {
    statusBusyCode.value = ''
  }
}
// 风格系统 v2 合同层（只读）。拉取失败时保持 null —— 折叠区整块不渲染，
// 不为了一个「规划中」的区块弹错误打扰运营；主包清单不受影响。
const stylePresets = ref<StylePresetsData | null>(null)

// 包版本历史（只读）。弹窗打开时现拉：历史条目很少，但归档快照属于发版资产，
// 跟着包清单一起拉会让每次进入页面都多背一份用不到的变更列表。
const historyVisible = ref(false)
const historyLoading = ref(false)
const historyRows = ref<IndustryPackVersion[]>([])
const historyPackName = ref('')

function changeLabel(kind: IndustryPackHistoryChange['kind']): string {
  if (kind === 'added') return '新增'
  if (kind === 'removed') return '移除'
  return '修改'
}

function changeTag(kind: IndustryPackHistoryChange['kind']): 'success' | 'warning' | 'info' {
  if (kind === 'added') return 'success'
  if (kind === 'removed') return 'warning'
  return 'info'
}

async function openHistory(pack: IndustryPack) {
  historyPackName.value = pack.name
  historyRows.value = []
  historyLoading.value = true
  historyVisible.value = true
  try {
    const res = await getIndustryPackHistory(pack.code)
    if (res.code === 0) historyRows.value = res.data ?? []
  } catch {
    // 拦截器已提示；弹窗内保持空态，不叠第二条错误
  } finally {
    historyLoading.value = false
  }
}

async function load() {
  loading.value = true
  try {
    const res = await listIndustryPacks()
    rows.value = res.data ?? []
  } catch {
    // 拦截器已提示；清单解析失败时后端回 500(index)，这里保持空列表而不是白屏，
    // 不再弹第二条「行业包清单读取失败」盖掉后端具体原因
  } finally {
    loading.value = false
  }
  // 与包清单并行加载：预设只读展示，失败静默降级（拦截器已提示）
  try {
    const res = await getStylePresets()
    if (res.code === 0) stylePresets.value = res.data ?? null
  } catch {
    stylePresets.value = null
  }
}

onMounted(load)
</script>

<style scoped>
.pack-filter {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 12px;
}
.pack-filter :deep(.status-filter) {
  width: 130px;
  max-width: 100%;
}
.page-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}
.page-bar h3 {
  margin: 0;
}
.bar-right {
  display: flex;
  align-items: center;
  gap: 10px;
}
.bar-tip {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
/* 手机端：标题栏与筛选各占一行，展开区收紧左侧缩进，预设值允许换行 */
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
  .pack-filter {
    justify-content: flex-start;
  }
  .pack-filter :deep(.status-filter) {
    width: 100%;
    max-width: 200px;
  }
  .pack-expand {
    padding: 4px 8px 12px;
  }
  .preset-module {
    flex-wrap: wrap;
    word-break: break-word;
  }
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.style-preset-collapse {
  margin-bottom: 14px;
}
.preset-note {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
  margin-bottom: 8px;
}
.preset-presets-title {
  margin-top: 12px;
  font-weight: 500;
}
.preset-modules {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.preset-module {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 4px;
  font-size: 12px;
}
.preset-module-name {
  font-weight: 500;
}
.preset-module-values {
  color: var(--el-text-color-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.status-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.appearance-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  line-height: 1.5;
}
.color-swatch {
  width: 14px;
  height: 14px;
  flex: 0 0 14px;
  border-radius: 4px;
  border: 1px solid var(--el-border-color);
}
.appearance-text {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}
.appearance-color {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.muted {
  color: var(--el-text-color-secondary);
}
.form-hint {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
}
.pack-expand {
  padding: 4px 16px 12px 48px;
}
.expand-row {
  margin-bottom: 10px;
}
.expand-title {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-bottom: 6px;
}
.expand-vals {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.expand-text {
  font-size: 12px;
  color: var(--el-text-color-regular);
  line-height: 1.6;
}
.cat-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.cat-tag-inner {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.cat-thumb {
  width: 18px;
  height: 18px;
  object-fit: cover;
  border-radius: 3px;
  vertical-align: middle;
}
.expand-desc {
  margin-top: 10px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  line-height: 1.6;
}
.rec-groups {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.rec-group {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.rec-label {
  width: 32px;
  flex: none;
  padding-top: 4px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.rec-thumbs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.rec-thumb {
  width: 36px;
  height: 36px;
  object-fit: cover;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 4px;
}
.big-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 14px;
}
.big-section {
  margin-bottom: 16px;
}
.big-title {
  margin-bottom: 8px;
  color: var(--el-text-color-regular);
  font-size: 13px;
  font-weight: 600;
}
.big-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(110px, 1fr));
  gap: 10px;
}
.big-cell {
  min-width: 0;
}
.big-cover {
  display: block;
  width: 100%;
  height: 72px;
  object-fit: contain;
  background: var(--el-fill-color-light);
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
}
.big-name {
  margin-top: 4px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.preview-note {
  margin-top: 10px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}
.usage-bound {
  font-size: 13px;
  color: var(--el-text-color-primary);
  line-height: 1.5;
}
.usage-row {
  margin: 2px 0;
}
.history-version {
  padding: 10px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.history-version:last-child {
  border-bottom: none;
}
.history-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.history-changes {
  margin: 0;
  padding-left: 18px;
  font-size: 12px;
  line-height: 1.9;
  color: var(--el-text-color-regular);
}
.history-changes li {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
</style>
