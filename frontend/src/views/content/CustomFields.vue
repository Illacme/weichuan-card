<template>
  <div class="custom-fields-page" :class="{ 'phone-mode': isPhone }">
    <el-card>
      <div class="page-bar">
        <h3 v-if="!props.embedded">自定义字段</h3>
        <div class="bar-right">
          <el-button v-if="!props.embedded" :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
          <el-button type="primary" :icon="Plus" @click="openCreate">新增字段</el-button>
        </div>
      </div>
      <p class="page-hint">这里定义访客名片上「补充信息」的字段。可直接使用行业包自带的字段，也可以自己新增；字段名称随时可改，字段标识创建后固定；已填写的值不会因为改名或行业包升级而丢失。</p>

      <div v-if="loading && defs.length === 0" class="empty">正在加载字段…</div>
      <div v-if="!loading && defs.length === 0" class="empty">当前企业还没有字段，访客名片上不会出现「补充信息」。点「新增字段」定义一项（如「主营区域」「服务承诺」），再到下方填值。</div>
      <div v-for="f in defs" :key="f.id" class="field-row">
        <div class="field-main">
          <span class="field-label">{{ f.label }}</span>
          <span class="field-key">{{ f.key }}</span>
          <el-tag size="small" effect="plain">{{ typeText(f.type) }}</el-tag>
          <el-tag size="small" effect="plain" :type="f.scope === 'employee' ? 'warning' : 'info'">
            {{ f.scope === 'employee' ? '每位员工' : '企业共用' }}
          </el-tag>
        </div>
        <div class="field-ops">
          <el-button link type="primary" @click="openEdit(f)">编辑</el-button>
          <el-button link type="danger" @click="remove(f)">删除</el-button>
        </div>
      </div>
    </el-card>

    <el-card class="values-card">
      <div v-if="!props.embedded" class="page-bar">
        <h3>填写字段值</h3>
        <div class="bar-right">
          <el-button
            :loading="savingValues"
            :disabled="valueScope === 'employee' && !staffId"
            type="primary"
            @click="saveValues"
          >保存字段值</el-button>
        </div>
      </div>
      <p class="page-hint">这里填的值就是访客在名片「补充信息」里看到的内容。留空即不展示；企业共用 = 全员同一份，每位员工 = 各填各的；行业包升级不会覆盖这里的值。</p>
      <p v-if="props.embedded" class="page-hint">填好后用页面右上角「保存本页」提交当前范围的值。</p>

      <el-form label-width="110px" class="values-form">
        <el-form-item label="填写范围">
          <el-radio-group v-model="valueScope" @change="onScopeChange">
            <el-radio value="company">企业共用</el-radio>
            <el-radio value="employee">每位员工</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="valueScope === 'employee'" label="选择员工">
          <el-select v-model="staffId" placeholder="选择员工" filterable style="width: 100%; max-width: 240px" @change="loadValues">
            <el-option v-for="s in staffs" :key="s.staffId" :label="s.name" :value="s.staffId" />
          </el-select>
        </el-form-item>
        <el-form-item
          v-for="f in scopeDefs"
          :key="f.key"
          :label="f.label"
        >
          <el-input
            v-if="f.type === 'text' || f.type === 'number'"
            v-model="values[f.key]"
            :placeholder="f.type === 'number' ? '请输入数字' : '请输入内容'"
          />
          <el-select
            v-if="f.type === 'single_select'"
            v-model="values[f.key]"
            clearable
            placeholder="请选择"
          >
            <el-option v-for="opt in f.options" :key="opt" :label="opt" :value="opt" />
          </el-select>
          <el-select
            v-if="f.type === 'multi_select'"
            v-model="values[f.key]"
            multiple
            collapse-tags
            placeholder="可多选"
          >
            <el-option v-for="opt in f.options" :key="opt" :label="opt" :value="opt" />
          </el-select>
          <el-input
            v-if="f.type === 'date'"
            v-model="values[f.key]"
            type="date"
            placeholder="请选择日期"
          />
          <span v-if="!f.options.length && (f.type === 'single_select' || f.type === 'multi_select')" class="form-hint">
            该字段还没有选项，请先编辑字段补充选项。
          </span>
        </el-form-item>
        <el-form-item v-if="scopeDefs.length === 0" label=" ">
          <span class="empty">当前范围没有字段。先在上方新增字段，或切换到另一种填写范围；这里没有字段时，访客名片也不会显示「补充信息」。</span>
        </el-form-item>
      </el-form>
    </el-card>

    <el-dialog v-model="dialogVisible" :title="editingId ? '编辑字段' : '新增字段'" width="480px" class="resp-dialog" @closed="resetForm">
      <el-form label-width="100px">
        <el-form-item label="字段名称">
          <el-input v-model="form.label" maxlength="32" placeholder="访客看到的名称，如「经销等级」" />
        </el-form-item>
        <el-form-item v-if="!editingId" label="字段类型">
          <el-select v-model="form.type" style="width: 100%">
            <el-option v-for="t in TYPES" :key="t.value" :label="t.label" :value="t.value" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="!editingId" label="填写范围">
          <el-radio-group v-model="form.scope">
            <el-radio value="company">企业共用</el-radio>
            <el-radio value="employee">每位员工</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="form.type === 'single_select' || form.type === 'multi_select'" label="选项">
          <el-input v-model="form.optionsText" type="textarea" :rows="3" placeholder="每行一个选项，最多 20 个" />
        </el-form-item>
        <el-form-item label="排序">
          <el-input v-model.number="form.sort" type="number" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveField">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Plus, Refresh } from '@element-plus/icons-vue'
import {
  createField,
  deleteField,
  getFieldValues,
  listFields,
  saveFieldValues,
  updateField,
  type FieldDef,
  type FieldScope,
  type FieldType,
  type FieldValues,
} from '@/api/fields'
import { listEmployees } from '@/api/employees'
import { useBreakpoint } from '@/composables/useBreakpoint'

// 手机端（<768）：字段行上下排布、操作按钮加大点按区，填写表单不设最大宽度。
const { isPhone } = useBreakpoint()

// 并入「小程序设置」第五页签时：自有标题、刷新与「保存字段值」按钮由父切换栏接管，
// 只保留页内的「新增字段 / 编辑 / 删除」（它们是字段定义，不是页签保存动作）。
const props = defineProps<{ embedded?: boolean }>()

const TYPES: { value: FieldType; label: string }[] = [
  { value: 'text', label: '单行文本' },
  { value: 'single_select', label: '单选' },
  { value: 'multi_select', label: '多选' },
  { value: 'date', label: '日期' },
  { value: 'number', label: '数字' },
]

const loading = ref(false)
const saving = ref(false)
const savingValues = ref(false)
const defs = ref<FieldDef[]>([])

function typeText(t: FieldType): string {
  return TYPES.find((x) => x.value === t)?.label || t
}

async function load() {
  loading.value = true
  try {
    defs.value = await listFields()
    await loadValues()
  } catch {
    // 请求层已统一提示，这里只保证 loading 落下来，不重复弹错。
  } finally {
    loading.value = false
  }
}

onMounted(load)

// ── 字段定义 ──────────────────────────────────────────────────────────────
const dialogVisible = ref(false)
const editingId = ref<number | null>(null)
const form = ref({ label: '', type: 'text' as FieldType, scope: 'company' as FieldScope, optionsText: '', sort: 0 })

function resetForm() {
  editingId.value = null
  form.value = { label: '', type: 'text', scope: 'company', optionsText: '', sort: 0 }
}

function parseOptions(text: string): string[] {
  return text
    .split(/[\n,，]/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function openCreate() {
  resetForm()
  dialogVisible.value = true
}

function openEdit(f: FieldDef) {
  editingId.value = f.id
  form.value = {
    label: f.label,
    type: f.type,
    scope: f.scope,
    optionsText: f.options.join('\n'),
    sort: f.sort,
  }
  dialogVisible.value = true
}

async function saveField() {
  if (!form.value.label.trim()) {
    ElMessage.warning('请填写字段名称')
    return
  }
  saving.value = true
  try {
    const options = parseOptions(form.value.optionsText)
    if (editingId.value) {
      await updateField(editingId.value, { label: form.value.label.trim(), options, sort: Number(form.value.sort) || 0 })
    } else {
      await createField({
        label: form.value.label.trim(),
        type: form.value.type,
        scope: form.value.scope,
        options,
        sort: Number(form.value.sort) || 0,
      })
    }
    dialogVisible.value = false
    await load()
    ElMessage.success('字段已保存')
  } catch {
    // 请求层已提示，不重复弹错。
  } finally {
    saving.value = false
  }
}

async function remove(f: FieldDef) {
  // 删除会同时清掉这个字段所有已填的值，属于不可逆操作，必须二次确认。
  // 与全站一致用 ElMessageBox.confirm：原生 window.confirm 在部分内嵌 WebView 会被拦。
  try {
    await ElMessageBox.confirm(
      `删除「${f.label}」会同时清掉所有已填写的值，且不可恢复。确定继续吗？`,
      '确认删除字段',
      { type: 'warning', confirmButtonText: '确认删除' },
    )
  } catch {
    return // 用户取消
  }
  try {
    await deleteField(f.id)
    await load()
    ElMessage.success('字段已删除')
  } catch {
    // 请求层已提示。
  }
}

// ── 字段值 ────────────────────────────────────────────────────────────────
const valueScope = ref<FieldScope>('company')
const staffId = ref<number>(0)
const staffs = ref<{ staffId: number; name: string }[]>([])
const values = ref<FieldValues>({})

const scopeDefs = computed(() => defs.value.filter((f) => f.scope === valueScope.value))

async function loadValues() {
  if (valueScope.value === 'employee' && !staffId.value) {
    values.value = {}
    return
  }
  try {
    const data = await getFieldValues(valueScope.value, valueScope.value === 'employee' ? staffId.value : undefined)
    values.value = data
  } catch {
    values.value = {}
  }
  // 后端只对已存在的定义回值；端上给每条定义补齐可编辑槽位，未填的就是空。
  for (const f of scopeDefs.value) {
    if (values.value[f.key] === undefined) {
      values.value[f.key] = f.type === 'multi_select' ? [] : ''
    }
  }
}

function onScopeChange() {
  values.value = {}
  void loadValues()
}

async function loadStaffs() {
  try {
    const page = await listEmployees({ size: 100 })
    staffs.value = (page.list || []).map((s: any) => ({ staffId: s.staffId, name: s.name }))
  } catch {
    staffs.value = []
  }
}

onMounted(loadStaffs)

async function saveValues() {
  savingValues.value = true
  try {
    const payload: Record<string, string | string[]> = {}
    for (const f of scopeDefs.value) {
      const v = values.value[f.key]
      payload[f.key] = Array.isArray(v) ? v : v === undefined || v === null ? '' : String(v)
    }
    await saveFieldValues({
      scope: valueScope.value,
      staffId: valueScope.value === 'employee' ? staffId.value : undefined,
      values: payload,
    })
    ElMessage.success('字段值已保存')
  } catch {
    // 请求层已提示。
  } finally {
    savingValues.value = false
  }
}

// 父切换栏的「保存 / 重新加载」操作本页时只动字段值，不误提交字段定义。
defineExpose({
  load,
  save: saveValues,
  loading,
  saving: savingValues,
  canSave: computed(() => !(valueScope.value === 'employee' && !staffId.value)),
})
</script>

<style scoped>
.custom-fields-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.page-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.page-bar h3 {
  margin: 0;
  font-size: 16px;
}
.bar-right {
  display: flex;
  gap: 8px;
}
.page-hint {
  margin: 8px 0 16px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
  line-height: 1.6;
}
.field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-top: 1px solid var(--el-border-color-lighter);
}
.field-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.field-label {
  font-weight: 600;
}
.field-key,
.form-hint {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.field-ops {
  display: flex;
  gap: 4px;
}
.empty {
  padding: 18px 0;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
.values-form {
  max-width: 680px;
}
@media (max-width: 700px) {
  .page-bar {
    align-items: flex-start;
    flex-direction: column;
  }
  .field-row {
    align-items: flex-start;
    flex-direction: column;
  }
  .values-form {
    max-width: 100%;
  }
}
.phone-mode .field-row {
  align-items: flex-start;
  flex-direction: column;
  padding: 12px 0;
}
.phone-mode .field-ops .el-button {
  min-height: 34px;
}
.phone-mode .values-form {
  max-width: 100%;
}
</style>
