<template>
  <div>
    <el-card>
      <div class="page-bar">
        <div>
          <h3>企业注册审核</h3>
          <p class="page-sub">
            平台级小程序访客提交的自助注册申请。通过后会新建一家企业、创建申请人自设的管理员账号，
            并落一条 14 天试用授权；申请人即可登录后台定制自己的名片。
          </p>
        </div>
        <div class="bar-right">
          <el-select v-model="statusFilter" class="status-select" placeholder="状态" clearable @change="onFilter">
            <el-option label="待审核" value="pending" />
            <el-option label="已通过" value="approved" />
            <el-option label="已驳回" value="rejected" />
          </el-select>
          <el-input
            v-model="keyword"
            class="keyword-input"
            placeholder="搜索企业名 / 管理员账号"
            clearable
            :prefix-icon="Search"
          />
          <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
        </div>
      </div>

      <!-- 手机端只留「企业名称 + 手机号 + 状态 + 操作」：原表 9 列固定宽约 1150px，
           审核动作与联系方式会被推到屏外。次要列按 isPhone 收掉，与 Employees/Companies 同口径。 -->
      <el-table :data="rows" v-loading="loading" border stripe>
        <el-table-column prop="createdAt" label="提交时间" width="170" v-if="!isPhone">
          <template #default="{ row }">{{ formatDateTime(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column prop="companyName" label="企业名称" min-width="150" show-overflow-tooltip />
        <el-table-column prop="shortName" label="简称" width="110" show-overflow-tooltip v-if="!isPhone" />
        <el-table-column prop="contactName" label="联系人" width="100" show-overflow-tooltip v-if="!isPhone" />
        <el-table-column prop="phone" label="手机号" width="130" />
        <el-table-column prop="adminUsername" label="管理员账号" width="130" show-overflow-tooltip v-if="!isPhone" />
        <el-table-column label="状态" width="90" align="center">
          <template #default="{ row }">
            <el-tag :type="statusTag(row.status)" effect="light">{{ statusText(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="rejectReason" label="驳回原因" min-width="140" show-overflow-tooltip v-if="!isPhone">
          <template #default="{ row }">
            <span :class="{ muted: !row.rejectReason }">{{ row.rejectReason || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="130" fixed="right" align="center">
          <template #default="{ row }">
            <template v-if="row.status === 'pending'">
              <el-button type="success" link :loading="actingId === row.id" @click="approve(row)">通过</el-button>
              <el-button type="danger" link @click="openReject(row)">驳回</el-button>
            </template>
            <span v-else class="muted">已处理</span>
          </template>
        </el-table-column>
      </el-table>

      <div v-if="!loading && rows.length === 0" class="empty-hint">
        暂无注册申请。开启「系统设置 → 小程序 → 开放企业自助注册」后，访客提交会出现在这里。
      </div>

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

    <!-- 通过结果：告知管理员账号，提醒用自设密码登录 -->
    <el-dialog v-model="okVisible" title="已通过并开通" width="440px" class="resp-dialog">
      <el-descriptions :column="1" border>
        <el-descriptions-item label="企业名称">{{ okResult.companyName }}</el-descriptions-item>
        <el-descriptions-item label="企业编号">{{ okResult.companyId }}</el-descriptions-item>
        <el-descriptions-item label="管理员账号">{{ okResult.adminUsername }}</el-descriptions-item>
      </el-descriptions>
      <p class="tip">
        企业、管理员账号与试用授权已建好。申请人用自己提交时设置的密码登录后台即可开始定制名片；
        已给申请人发送开通通知（需其订阅过审核结果通知）。
      </p>
      <template #footer>
        <el-button type="primary" @click="okVisible = false">知道了</el-button>
      </template>
    </el-dialog>

    <!-- 驳回原因 -->
    <el-dialog v-model="rejectVisible" title="驳回注册申请" width="440px" class="resp-dialog">
      <el-input
        v-model="rejectReason"
        type="textarea"
        :rows="3"
        placeholder="请填写驳回原因，申请人会在通知里看到"
      />
      <template #footer>
        <el-button @click="rejectVisible = false">取消</el-button>
        <el-button type="primary" :disabled="!rejectReason.trim()" @click="submitReject">确定驳回</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { ref } from 'vue'
import { Refresh, Search } from '@element-plus/icons-vue'
import {
  approveCompanyRegister,
  listCompanyRegisters,
  rejectCompanyRegister,
} from '@/api/companyRegister'
import { useServerTable } from '@/composables/useServerTable'
import { useBreakpoint } from '@/composables/useBreakpoint'
import { formatDateTime } from '@/utils/datetime'

const { isPhone } = useBreakpoint()
const statusFilter = ref('')

// useServerTable 的 loader 只接 page/size/keyword；status 是响应式 ref，闭包里直接读当前值。
// keyword 变化由 useServerTable 内部 watch 触发 load；status 变化由 @change 手动触发 load，
// 两者都会读到最新的 statusFilter，无需额外开关。
const { rows, keyword, currentPage, size, total, loading, load } = useServerTable((q) =>
  listCompanyRegisters({
    page: q.page,
    size: q.size,
    keyword: q.keyword,
    status: statusFilter.value || undefined,
  })
)

function onFilter() {
  if (currentPage.value !== 1) {
    currentPage.value = 1 // watcher 会触发 load
    return
  }
  load()
}

const actingId = ref<number | null>(null)
const rejectVisible = ref(false)
const rejectReason = ref('')
const rejectId = ref<number | null>(null)
const okVisible = ref(false)
const okResult = ref({ companyName: '', companyId: 0, adminUsername: '' })

function statusText(s: string) {
  return s === 'pending' ? '待审核' : s === 'approved' ? '已通过' : s === 'rejected' ? '已驳回' : s
}
function statusTag(s: string) {
  return s === 'pending' ? 'warning' : s === 'approved' ? 'success' : 'danger'
}

async function approve(row: any) {
  actingId.value = row.id
  try {
    const r = await approveCompanyRegister(row.id)
    okResult.value = {
      companyName: row.companyName,
      companyId: r.companyId,
      adminUsername: row.adminUsername,
    }
    okVisible.value = true
    await load()
  } catch {
    /* 拦截器已提示 */
  } finally {
    actingId.value = null
  }
}

function openReject(row: any) {
  rejectId.value = row.id
  rejectReason.value = ''
  rejectVisible.value = true
}

async function submitReject() {
  if (!rejectId.value) return
  try {
    await rejectCompanyRegister(rejectId.value, rejectReason.value.trim())
    ElMessage.success('已驳回')
    rejectVisible.value = false
    await load()
  } catch {
    /* 拦截器已提示 */
  }
}

// 首屏加载：带初始的筛选值
load()
</script>

<style scoped>
.page-bar {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 12px;
}
.page-bar h3 {
  margin: 0 0 4px;
}
.page-sub {
  margin: 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
  max-width: 560px;
}
.bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.status-select {
  width: 120px;
  max-width: 100%;
}
.keyword-input {
  width: 240px;
  max-width: 100%;
}
/* 手机端筛选控件各占一行，不与标题和刷新按钮互相挤压 */
@media (max-width: 767px) {
  .bar-right {
    width: 100%;
    flex-wrap: wrap;
  }
  .status-select,
  .keyword-input {
    width: 100%;
  }
}
.muted {
  color: var(--el-text-color-placeholder);
}
.table-pager {
  margin-top: 14px;
  justify-content: flex-end;
}
.empty-hint {
  padding: 32px 0;
  text-align: center;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
.tip {
  margin: 12px 0 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}
.resp-dialog :deep(.el-descriptions__label) {
  width: 110px;
}
</style>
