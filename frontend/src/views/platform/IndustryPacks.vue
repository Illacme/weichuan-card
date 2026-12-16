<template>
  <el-card>
    <div class="page-bar">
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

    <!-- 风格系统 v2 合同层（第 0 期，只读）：端上尚未渲染这些变体，
         明确标「规划中、暂不可选」，避免运营误以为现在能改。第 1 期把这里升级成可选控件。 -->
    <el-collapse v-if="stylePresets" class="style-preset-collapse">
      <el-collapse-item name="presets">
        <template #title>
          <span>风格预设组合（规划中，暂不可选）</span>
          <el-tag v-if="stylePresets.enabled" type="success" size="small" effect="plain" style="margin-left: 8px">
            已启用
          </el-tag>
          <el-tag v-else type="info" size="small" effect="plain" style="margin-left: 8px">
            端上尚未支持
          </el-tag>
        </template>
        <div class="preset-note">
          未来支持把首页各模块单独换版（如名片卡侧栏、业绩横滑、服务图标网格），用预设组合一次套用。
          以下是当前定义了的模块变体与预设，端上渲染将在后续版本随小程序发版上线；现在选择风格请用「内容管理 → 风格模板」页。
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

    <el-table :data="rows" v-loading="loading" border stripe>
      <el-table-column type="expand">
        <template #default="{ row }">
          <div class="pack-expand">
            <div class="expand-row">
              <div class="expand-title">板块标题（显示「默认」= 本包不设定，沿用端上写死名）</div>
              <div class="expand-vals">
                <el-tag v-for="t in contentRows(row as IndustryPack)" :key="t.label" size="small" effect="plain">
                  {{ t.label }}：{{ t.value }}
                </el-tag>
              </div>
            </div>
            <div class="expand-row">
              <div class="expand-title">流程开关（开通时写入企业自己的配置）</div>
              <div class="expand-text">{{ workflowText(row as IndustryPack) }}</div>
            </div>
            <div class="expand-row">
              <div class="expand-title">推荐素材 · 本行业常用图标</div>
              <div class="cat-list">
                <el-tag v-for="k in row.assets.iconKeywords" :key="k" size="small" effect="plain">
                  {{ k }}
                </el-tag>
                <span v-if="!row.assets.iconKeywords.length" class="muted">未配置</span>
              </div>
            </div>
            <div class="expand-row">
              <div class="expand-title">看板预置（维度字段与卡片；实际分布见「行业看板」）</div>
              <div class="expand-text">{{ dashboardText(row as IndustryPack) }}</div>
            </div>
            <div class="expand-row">
              <div class="expand-title">分类骨架（数组顺序即小程序 Tab 顺序）</div>
              <div class="cat-list">
                <el-tag v-for="c in row.categories" :key="c.sort" size="small" effect="plain">
                  {{ c.sort }}. {{ c.name }}
                </el-tag>
              </div>
            </div>
            <div v-if="row.description" class="expand-desc">{{ row.description }}</div>
          </div>
        </template>
      </el-table-column>
      <el-table-column prop="name" label="名称" min-width="140" show-overflow-tooltip />
      <el-table-column prop="code" label="编码" min-width="200" show-overflow-tooltip>
        <template #default="{ row }"><code class="mono">{{ row.code }}</code></template>
      </el-table-column>
      <el-table-column prop="version" label="版本" width="110" align="center">
        <template #default="{ row }"><span class="mono">{{ row.version }}</span></template>
      </el-table-column>
      <el-table-column label="状态" width="100" align="center">
        <template #default="{ row }">
          <el-tag v-if="row.status === 'stable'" type="success" size="small">可用于开通</el-tag>
          <el-tag v-else type="info" size="small">已退役</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="外观" min-width="180" show-overflow-tooltip>
        <template #default="{ row }">
          <span class="mono">{{ row.styleId }}</span>
          <span v-if="row.brandColorId" class="mono"> / {{ row.brandColorId }}</span>
          <div class="form-hint">{{ row.brandColorId ? '' : '用该风格的默认色' }}</div>
        </template>
      </el-table-column>
      <el-table-column label="授权依赖" min-width="160" align="center">
        <template #default="{ row }">
          <el-tag v-if="row.features.length" type="warning" size="small" effect="plain">
            {{ row.features.join('、') }}
          </el-tag>
          <span v-else class="muted">基础版即可</span>
        </template>
      </el-table-column>
      <el-table-column label="分类数" width="90" align="center">
        <template #default="{ row }">{{ row.categories.length }}</template>
      </el-table-column>
      <el-table-column label="使用情况" min-width="170">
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
  </el-card>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Refresh } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import {
  listIndustryPacks,
  type IndustryPack,
  type IndustryPackContent,
  type IndustryPackUsage,
} from '@/api/industryPacks'
import { getStylePresets, type StylePresetsData } from '@/api/stylePresets'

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

// 行业包列表（只读）。
//
// 这里刻意没有「新增 / 编辑 / 删除」：包是**编译内置**的，跟二进制走。
// 做成后台可编辑会引出两个问题：包内容是所有部署共用的产品资产（改一次影响全部客户），
// 以及「这家企业当初按哪个版本开的」会失去稳定的真值源（包变了，历史版本对不上）。
// 要加包就改 internal/industrypack/packs/ 并随版本发布。

const rows = ref<IndustryPack[]>([])
const loading = ref(false)
// 风格系统 v2 合同层（只读）。拉取失败时保持 null —— 折叠区整块不渲染，
// 不为了一个「规划中」的区块弹错误打扰运营；主包清单不受影响。
const stylePresets = ref<StylePresetsData | null>(null)

async function load() {
  loading.value = true
  try {
    const res = await listIndustryPacks()
    rows.value = res.data ?? []
  } catch {
    // 拦截器已提示；清单解析失败时后端回 500(index)，这里保持空列表而不是白屏
    ElMessage.error('行业包清单读取失败')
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
.expand-desc {
  margin-top: 10px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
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
</style>
