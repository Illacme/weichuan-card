<template>
  <div>
    <el-card>
      <div class="page-bar">
        <h3>资质荣誉</h3>
        <div class="bar-right">
          <el-input
            v-model="keyword"
            placeholder="搜索名称或颁发机构"
            clearable
            :prefix-icon="Search"
            style="width: 220px"
          />
          <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
          <el-button type="primary" :icon="Plus" @click="openCreate">新增资质荣誉</el-button>
        </div>
      </div>
      <div class="scope-tip">
        在这里维护企业的资质证书与荣誉奖项，保存后按下方顺序展示在小程序企业主页的「资质荣誉」板块，
        让来访客户快速了解企业的实力与信誉。名称必填，建议上传清晰的证书照片（访客可点开查看大图）；
        暂未上传时以文字卡片展示。颁发机构与获得时间选填，填写后会一并展示。
      </div>

      <el-table ref="tableRef" :data="paged" v-loading="loading" border stripe>
        <el-table-column prop="name" label="名称" min-width="200" />
        <el-table-column prop="issuer" label="颁发机构" min-width="160" v-if="!isPhone" />
        <el-table-column prop="issuedAt" label="获得时间" width="120" align="center" v-if="!isPhone" />
        <el-table-column label="证书图" width="90" align="center" v-if="!isPhone">
          <template #default="{ row }">
            <ImageThumb v-if="row.certificate" :src="row.certificate" :width="36" :height="50" />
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
      :title="editingId ? '编辑资质荣誉' : '新增资质荣誉'"
      width="560px"
      class="resp-dialog"
      @closed="resetForm"
    >
      <el-form ref="formRef" :model="form" :rules="rules" label-width="90px">
        <el-form-item label="名称" prop="name">
          <el-input v-model="form.name" maxlength="60" show-word-limit placeholder="如：ISO 9001 质量管理体系认证" />
        </el-form-item>
        <el-form-item label="颁发机构">
          <el-input v-model="form.issuer" maxlength="60" show-word-limit placeholder="如：中国质量认证中心" />
        </el-form-item>
        <el-form-item label="获得时间">
          <el-input v-model="form.issuedAt" maxlength="20" show-word-limit placeholder="如：2024 / 2024-06" />
        </el-form-item>
        <el-form-item label="证书图">
          <UploadField v-model="form.certificate" :multiple="false" accept="image/*" library-type="cover" />
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="form.sort" :min="0" />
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
import { ref, reactive, onMounted } from 'vue'
import { Refresh, Plus, Search, Rank, ArrowUp, ArrowDown } from '@element-plus/icons-vue'
import type { FormInstance, FormRules } from 'element-plus'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  listHonors,
  createHonor,
  updateHonor,
  deleteHonor,
  sortHonors,
} from '@/api/content'
import { useTable } from '@/composables/useTable'
import ImageThumb from '@/components/ImageThumb.vue'
import { useSortableRows } from '@/composables/useSortableRows'
import UploadField from '@/components/UploadField.vue'
import { useBreakpoint } from '@/composables/useBreakpoint'

const rows = ref<any[]>([])
const { keyword, currentPage, size, total, paged } = useTable(
  rows,
  (r, kw) =>
    (r.name || '').toLowerCase().includes(kw) || (r.issuer || '').toLowerCase().includes(kw)
)
const { tableRef, isFirstRow, isLastRow, moveUp, moveDown } = useSortableRows(
  rows,
  paged,
  sortHonors
)
const loading = ref(false)
const dialogVisible = ref(false)
const editingId = ref<number | null>(null)
const saving = ref(false)
const formRef = ref<FormInstance>()
const form = reactive({ name: '', issuer: '', issuedAt: '', certificate: '', sort: 1 })
const rules: FormRules = {
  name: [{ required: true, message: '请输入资质荣誉名称', trigger: 'blur' }],
}

async function load() {
  loading.value = true
  try {
    rows.value = await listHonors()
  } catch {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}

function resetForm() {
  form.name = ''
  form.issuer = ''
  form.issuedAt = ''
  form.certificate = ''
  form.sort = 1
  editingId.value = null
  formRef.value?.clearValidate()
}

function openCreate() {
  resetForm()
  dialogVisible.value = true
}

function openEdit(row: any) {
  editingId.value = row.id
  form.name = row.name || ''
  form.issuer = row.issuer || ''
  form.issuedAt = row.issuedAt || ''
  form.certificate = row.certificate || ''
  form.sort = row.sort || 0
  dialogVisible.value = true
}

async function submit() {
  if (!formRef.value) return
  const ok = await formRef.value.validate().catch(() => false)
  if (!ok) return
  saving.value = true
  try {
    if (editingId.value) {
      await updateHonor(editingId.value, { ...form })
      ElMessage.success('已更新')
    } else {
      await createHonor({ ...form })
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
  const confirmed = await ElMessageBox.confirm(`确认删除资质荣誉「${row.name}」？`, '提示', {
    type: 'warning',
  })
    .then(() => true)
    .catch(() => false)
  if (!confirmed) return
  try {
    await deleteHonor(row.id)
    ElMessage.success('已删除')
    await load()
  } catch {
    /* 拦截器已提示 */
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
.page-bar h3 {
  margin: 0;
}
.bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.scope-tip {
  margin-bottom: 12px;
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
}
.muted {
  color: #909399;
}
</style>
