<template>
  <div>
    <el-card>
      <div class="page-bar">
        <h3>业绩分类</h3>
        <div class="bar-right">
          <el-input
            v-model="keyword"
            placeholder="搜索分类名"
            clearable
            :prefix-icon="Search"
            style="width: 200px"
          />
          <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
          <el-button type="primary" :icon="Plus" @click="openCreate">新增分类</el-button>
        </div>
      </div>

      <div v-if="disabledCount > 0" class="disabled-tip">
        当前有 {{ disabledCount }} 个已停用分类：停用后不在首页、小程序与「更多案例」展示；换包时停用的旧包分类也保留在这里，可随时用行内「启用」开关重新启用。
      </div>

      <el-table ref="tableRef" :data="paged" v-loading="loading" border stripe>
        <el-table-column prop="name" label="名称" min-width="140">
          <template #default="{ row }">
            <span :class="{ 'disabled-name': row.enabled === false }">{{ row.name }}</span>
            <el-tag v-if="row.enabled === false" type="info" size="small" effect="plain" class="disabled-tag">
              已停用
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="图标" width="90" align="center" v-if="!isPhone">
          <template #default="{ row }">
            <ImageThumb v-if="row.icon" :src="row.icon" :width="36" :height="36" />
            <span v-else class="muted">—</span>
          </template>
        </el-table-column>
        <el-table-column label="排序" width="120" align="center">
          <template #default="{ row }">
            <div class="sort-cell">
              <span class="drag-handle" draggable="true" title="按住拖拽调整顺序">
                <el-icon><Rank /></el-icon>
              </span>
              <el-button link :disabled="isFirstRow(row)" title="上移" @click="moveUp(row)">
                <el-icon><ArrowUp /></el-icon>
              </el-button>
              <el-button link :disabled="isLastRow(row)" title="下移" @click="moveDown(row)">
                <el-icon><ArrowDown /></el-icon>
              </el-button>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="启用" width="90" align="center">
          <template #default="{ row }">
            <!-- 行内直接开关（0081）：停用整组对外隐藏，后台仍可操作与重新启用。
                 绑 v-model 而不是单向 :model-value，开关才能立刻反映点击；请求失败在
                 toggleEnabled 里翻回去。 -->
            <el-switch
              v-model="row.enabled"
              :disabled="togglingId === row.id"
              @change="(v) => toggleEnabled(row, !!v)"
            />
          </template>
        </el-table-column>
        <el-table-column label="锁定" width="90" align="center" v-if="!isPhone">
          <template #default="{ row }">
            <el-tag :type="row.isLocked ? 'warning' : 'info'" effect="light">
              {{ row.isLocked ? '已锁定' : '未锁' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="160" fixed="right" align="center">
          <template #default="{ row }">
            <el-button type="primary" link @click="openEdit(row)">编辑</el-button>
            <el-button type="danger" link @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <el-pagination
        class="table-pager"
        v-model:current-page="currentPage"
        v-model:page-size="size"
        :total="total"
        :page-sizes="[10, 20, 50]"
        layout="total, sizes, prev, pager, next"
        background
      />
    </el-card>

    <el-dialog
      v-model="dialogVisible"
      :title="editingId ? '编辑分类' : '新增分类'"
      width="460px"
      class="resp-dialog"
      @closed="resetForm"
    >
      <el-form ref="formRef" :model="form" :rules="rules" label-width="80px">
        <el-form-item label="名称" prop="name">
          <el-input v-model="form.name" />
        </el-form-item>
        <el-form-item label="图标">
          <UploadField v-model="form.icon" :multiple="false" accept="image/*" library-type="icon" />
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="form.sort" :min="0" />
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="form.enabled" />
          <span class="hint">关闭后该分类与其下案例在首页、「更多案例」中都不显示（详情链接也按下架）</span>
        </el-form-item>
        <el-form-item label="锁定">
          <el-switch v-model="form.isLocked" />
          <span class="hint">锁定后禁止删除（改名、换图标、排序不受影响）</span>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submit">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
const { isPhone } = useBreakpoint()
import { ref, reactive, computed, onMounted } from 'vue'
import { Refresh, Plus, Search, Rank, ArrowUp, ArrowDown } from '@element-plus/icons-vue'
import type { FormInstance, FormRules } from 'element-plus'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  listCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  sortCategories,
} from '@/api/content'
import UploadField from '@/components/UploadField.vue'
import ImageThumb from '@/components/ImageThumb.vue'
import { useTable } from '@/composables/useTable'
import { useSortableRows } from '@/composables/useSortableRows'
import { useBreakpoint } from '@/composables/useBreakpoint'

const rows = ref<any[]>([])
// 已停用分类数量：上方提示「为什么有灰掉的分类 / 可重新启用」，避免换包后一串停用项让人以为出错
const disabledCount = computed(() => rows.value.filter((r) => r.enabled === false).length)
const { keyword, currentPage, size, total, paged } = useTable(
  rows,
  (r, kw) => (r.name || '').toLowerCase().includes(kw)
)
// 列表顺序调整：拖拽 + 上下箭头（与项目案例/业务服务共用同一 composable）
const { tableRef, isFirstRow, isLastRow, moveUp, moveDown } = useSortableRows(
  rows,
  paged,
  sortCategories
)
const loading = ref(false)
const dialogVisible = ref(false)
const editingId = ref<number | null>(null)
const saving = ref(false)
const formRef = ref<FormInstance>()
// form.enabled 缺省 true：新建分类默认对外启用（后端没传也按 true 算，两边同口径）
const form = reactive({ name: '', icon: '', sort: 1, isLocked: false, enabled: true })
// 行内开关正在提交的分类 id：防止连点发出两次相反的 PUT（后到的覆盖先到的）
const togglingId = ref<number | null>(null)
const rules: FormRules = {
  name: [{ required: true, message: '请输入分类名', trigger: 'blur' }],
}

async function load() {
  loading.value = true
  try {
    rows.value = await listCategories()
  } catch {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}

function resetForm() {
  form.name = ''
  form.icon = ''
  form.sort = 1
  form.isLocked = false
  form.enabled = true
  editingId.value = null
  formRef.value?.clearValidate()
}

function openCreate() {
  resetForm()
  dialogVisible.value = true
}

function openEdit(row: any) {
  editingId.value = row.id
  form.name = row.name
  form.icon = row.icon
  form.sort = row.sort
  form.isLocked = row.isLocked
  // 老接口可能不回 enabled：按缺省启用显示，避免打开编辑框就把它显示成停用
  form.enabled = row.enabled !== false
  dialogVisible.value = true
}

// 行内启停：整行字段一起回传（PUT 是整份保存，少传 name/icon/sort 会被写空），
// enabled 显式给出。失败时把开关翻回去——否则界面显示已停用、库里其实没变。
async function toggleEnabled(row: any, next: boolean) {
  if (togglingId.value === row.id) return
  const prev = !next
  togglingId.value = row.id
  try {
    await updateCategory(row.id, {
      name: row.name,
      icon: row.icon || '',
      sort: row.sort,
      isLocked: !!row.isLocked,
      enabled: next,
    })
    ElMessage.success(next ? '已启用' : '已停用：该分类及其案例在首页与「更多案例」中不再显示')
    await load()
  } catch {
    row.enabled = prev
    /* 拦截器已提示 */
  } finally {
    togglingId.value = null
  }
}

async function submit() {
  if (!formRef.value) return
  const ok = await formRef.value.validate().catch(() => false)
  if (!ok) return
  saving.value = true
  try {
    if (editingId.value) {
      await updateCategory(editingId.value, { ...form })
      ElMessage.success('已更新')
    } else {
      await createCategory({ ...form })
      ElMessage.success('已新增')
    }
    dialogVisible.value = false
    await load()
  } catch {
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}

async function remove(row: any) {
  const confirmed = await ElMessageBox.confirm(`确认删除分类「${row.name}」？`, '提示', {
    type: 'warning',
  })
    .then(() => true)
    .catch(() => false)
  if (!confirmed) return
  try {
    await deleteCategory(row.id)
    ElMessage.success('已删除')
    await load()
  } catch {
    // 后端强校验：锁定分类或存在关联项目会返回 code=1（拦截器已提示原因）
  }
}

onMounted(load)
</script>

<style scoped>
.page-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.disabled-tip {
  margin-bottom: 12px;
  padding: 8px 12px;
  font-size: 13px;
  color: #b88230;
  background: #fdf6ec;
  border: 1px solid #f5dab1;
  border-radius: 4px;
}
.disabled-name {
  color: #a8abb2;
}
.disabled-tag {
  margin-left: 6px;
}
.page-bar h3 {
  margin: 0;
}
.bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.muted {
  color: #c0c4cc;
}
.hint {
  color: #909399;
  font-size: 12px;
  margin-left: 8px;
}
</style>
