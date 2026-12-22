<template>
  <!--
    平台门户「可见企业」专用控件。
    后台系统设置原本让运营手填「101,102」这种 ID 串——ID 只有开发看得懂，
    填错 / 填了停用企业也只能等保存报错。这里改成按企业简称搜索、多选，
    但对后端仍提交逗号分隔 ID 串，兼容原有校验（portalCompanyIDs）与公开接口。
  -->
  <div class="portal-company-picker">
    <div v-if="issues.length" class="picker-warn">
      已选企业里有 {{ issues.length }} 家已停用或不存在：{{ issues.map((o) => o.label).join('、') }}。请先移除，否则保存会被拒绝。
    </div>
    <div v-if="error" class="picker-error">
      企业列表加载失败
      <button type="button" class="retry-btn" @click="loadOptions">重新加载</button>
    </div>
    <el-select
      :model-value="selectedIds"
      multiple
      filterable
      clearable
      :filter-method="onFilter"
      :loading="loading"
      :disabled="disabled"
      placeholder="搜索企业简称，可多选；留空则不展示企业列表"
      :fallback-placements="['bottom-start', 'top-start']"
      class="portal-company-select"
      @change="onChange"
    >
      <el-option
        v-for="opt in visibleOptions"
        :key="opt.id"
        :label="opt.label"
        :value="opt.id"
        :disabled="opt.status !== 'enabled' && !selectedIds.includes(opt.id)"
      >
        <span class="opt-name">{{ opt.label }}</span>
        <span v-if="!opt.known || opt.status !== 'enabled'" class="opt-tag">
          {{ opt.known ? '已停用' : loading ? '加载中' : '不存在' }}
        </span>
      </el-option>
      <template #empty>
        <div class="opt-empty">
          {{ loading ? '加载中…' : error ? '加载失败，点上方「重新加载」重试' : keyword ? '没有匹配的企业' : '暂无企业' }}
        </div>
      </template>
    </el-select>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { listCompanyOptions, type CompanyOption } from '@/api/tenants'

const props = defineProps<{
  /** 后端保存的原值：逗号分隔的企业 ID */
  modelValue: string
  disabled?: boolean
}>()
const emit = defineEmits<{ (e: 'update:modelValue', value: string): void }>()

interface Option {
  id: number
  label: string
  status: 'enabled' | 'disabled'
  /** false = 当前值里有企业已被删除，本地补一个占位项让运营能看见并移除 */
  known: boolean
}

const loading = ref(false)
const error = ref(false)
const keyword = ref('')
const all = ref<CompanyOption[]>([])

// 草稿值可能被运营手改过（老版本留下来的串），只认正整数 ID，重复值去掉。
// 不能顺手把「非法片段」丢掉当作没看见——这里只负责呈现，后端校验才是准绳。
const selectedIds = computed<number[]>(() => {
  const out: number[] = []
  for (const part of String(props.modelValue ?? '').split(',')) {
    const s = part.trim()
    if (!/^\d+$/.test(s)) continue
    const n = Number(s)
    if (n > 0 && !out.includes(n)) out.push(n)
  }
  return out
})

const options = computed<Option[]>(() => {
  const list: Option[] = all.value.map((c) => ({
    id: c.id,
    // 简称是运营在「企业管理」里填的对外名，比全称短、下拉里一眼可辨
    label: c.shortName || c.name,
    status: c.status,
    known: true,
  }))
  // 已删企业 / 加载失败时也要保留选中态，否则运营保存时会把看不见的 ID 一起提交
  for (const id of selectedIds.value) {
    if (!list.some((o) => o.id === id)) {
      list.push({ id, label: `企业 #${id}（${loading.value ? '加载中' : '不存在'}）`, status: 'disabled', known: false })
    }
  }
  return list
})

// 企业数是可控的百级，轻量接口一次拉全（几 KB）。搜索走 el-select 的
// filter-method 做本地过滤，不每敲一个字就打一次接口——这不是「连查页」，
// 也就不需要 latestOnly 竞态守门。
const visibleOptions = computed<Option[]>(() => {
  const q = keyword.value.trim().toLowerCase()
  if (!q) return options.value
  const hit = options.value.filter(
    (o) => o.label.toLowerCase().includes(q) || String(o.id).includes(q),
  )
  // 已选项始终可见：否则过滤把选中项的 el-option 摘掉后，标签会显示成裸 ID
  const selected = options.value.filter((o) => selectedIds.value.includes(o.id))
  const seen = new Set<number>()
  return [...hit, ...selected].filter((o) => (seen.has(o.id) ? false : (seen.add(o.id), true)))
})

// 后端 portalCompanyIDs 要求每家「存在且启用」。存量配置里若有停用/删除企业，
// 必须当场说清并让运营移除，不能等点保存才弹一句没头没尾的校验错误。
const issues = computed(() => options.value.filter((o) => !o.known || o.status !== 'enabled'))

function onFilter(q: string) {
  keyword.value = q || ''
}

function onChange(v: unknown) {
  const ids: number[] = []
  for (const x of Array.isArray(v) ? v : []) {
    const n = Number(x)
    if (Number.isInteger(n) && n > 0 && !ids.includes(n)) ids.push(n)
  }
  emit('update:modelValue', ids.join(','))
}

async function loadOptions() {
  if (loading.value) return
  loading.value = true
  error.value = false
  try {
    all.value = await listCompanyOptions()
  } catch {
    // 加载失败不吞掉已选值：运营仍能看到标签、也能先改别的项
    error.value = true
  } finally {
    loading.value = false
  }
}

onMounted(loadOptions)
</script>

<style scoped>
.portal-company-picker {
  width: 100%;
}
.portal-company-select {
  width: 100%;
}
.picker-warn {
  margin-bottom: 6px;
  padding: 6px 8px;
  border: 1px solid #f5dab1;
  border-radius: 4px;
  background: #fdf6ec;
  color: #a86b16;
  font-size: 12px;
  line-height: 1.5;
}
.picker-error {
  margin-bottom: 6px;
  font-size: 12px;
  color: #f56c6c;
}
.retry-btn {
  border: 0;
  padding: 0 4px;
  background: none;
  color: #409eff;
  font-size: 12px;
  cursor: pointer;
}
.opt-name {
  float: left;
}
.opt-tag {
  float: right;
  margin-left: 8px;
  color: #e6a23c;
  font-size: 12px;
}
.opt-empty {
  padding: 8px 12px;
  color: #909399;
  font-size: 13px;
  text-align: center;
}
</style>
