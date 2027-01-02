<template>
  <div class="portal-visitor-config">
    <h4 class="section-title">访客留资</h4>
    <p class="desc desc-tight">
      员工名片页与企业门户页的「留下联系方式」入口，收到的线索都在「访客线索」里跟进。
    </p>
    <el-form :model="form" label-width="110px" style="max-width: 640px">
      <el-form-item label="留资入口">
        <el-switch v-model="form.showLeadEntry" active-text="显示" inactive-text="不显示" />
        <div class="bg-hint">关闭不影响已收到的线索与底部拨号 / 存通讯录按钮。</div>
      </el-form-item>

      <el-form-item label="入口标题">
        <!-- 留空而不是预填「留下联系方式」：预填会被当成客户自己起的名字，
             以后改产品默认文案时这些企业就跟着不更新了。空串 = 用默认名。 -->
        <el-input v-model="form.leadEntryTitle" maxlength="32" placeholder="默认：留下联系方式" clearable />
        <div class="bg-hint">留空 = 用默认标题「留下联系方式」。</div>
      </el-form-item>

      <!-- 承诺天数与内部的 SLA 提醒天数是两件事，这里刻意分开写：
           内部那个答「几天没联系要提醒管理员」，这个答「对访客承诺几天内联系」。 -->
      <el-form-item label="联系承诺">
        <el-input-number v-model="form.leadPromiseDays" :min="0" :max="30" :step="1" controls-position="right" />
        <span class="lead-unit">{{ form.leadPromiseDays > 0 ? '天内联系' : '（不承诺）' }}</span>
        <div class="bg-hint">
          0 = 不承诺（默认），填 1~30 = 几天内联系。访客看到：<b class="lead-sample">{{ promisePreview }}</b>
        </div>
      </el-form-item>

      <el-form-item label="门户页线索">
        <el-radio-group v-model="form.portalLeadTarget">
          <el-radio value="admin">发给企业管理员</el-radio>
          <el-radio value="staff">发给指定员工</el-radio>
        </el-radio-group>
        <div class="bg-hint">
          企业门户页没有指定某位员工，需决定访客留下的联系方式由谁承接：
          发给管理员时只进管理员待办与「访客线索」，不通知员工；发给指定员工时该员工也会收到提醒并可在「我的线索」里跟进。
          访客进入留资页后可以看到由谁联系、提交结果也会显示承接方；员工名片页留资仍归该名片主人，不受此项影响。
        </div>
      </el-form-item>

      <el-form-item label="承接员工" v-if="form.portalLeadTarget === 'staff'">
        <el-select
          v-model="form.portalLeadStaffId"
          placeholder="请选择在职员工"
          :disabled="saving || !staffOptions.length"
          style="width: 100%; max-width: 360px"
        >
          <el-option
            v-for="s in staffOptions"
            :key="s.staffId"
            :label="s.label"
            :value="s.staffId"
          />
        </el-select>
        <div class="bg-hint">
          只列出当前在职员工；所选员工停用后门户页会暂不展示留资入口，直到重新选择。
        </div>
      </el-form-item>
    </el-form>

    <h4 class="section-title">门户员工名片墙</h4>
    <p class="desc desc-tight">企业门户页底部的「员工名片」宫格与「查看全部同事」入口。</p>
    <el-form :model="form" label-width="110px" style="max-width: 640px">
      <el-form-item label="员工名片墙">
        <el-switch v-model="form.showTeamWall" active-text="显示" inactive-text="隐藏" />
        <div class="bg-hint">
          新企业默认关闭：关闭后门户页不再展示员工名单，企业简介、电话、地址等门面信息照常展示；
          需要向访客展示团队时再手动开启。不影响员工个人名片页，也不影响员工在「我的 → 团队成员」里查看全员。
        </div>
      </el-form-item>
    </el-form>
  </div>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { computed, onMounted, reactive, ref } from 'vue'
import { getHomeLayout, saveHomeLayout } from '@/api/content'
import { listEmployees } from '@/api/employees'

// 访客留资 + 门户员工名片墙：从「内容与展示」迁到「企业门户页」页签统一维护，
// 仍经 /api/admin/home-layout 读写且只提交本组件持有的六项（后端指针语义），
// 不会冲掉「内容与展示」页的板块顺序 / 风格等配置。
const props = defineProps<{ embedded?: boolean }>()
void props

const loading = ref(false)
const saving = ref(false)
const loadOk = ref(false)
const staffOptions = ref<{ staffId: number; label: string }[]>([])

const form = reactive({
  showLeadEntry: true,
  leadEntryTitle: '',
  leadPromiseDays: 0,
  // 默认发给企业管理员：不悄悄把门户页线索派给某位员工
  portalLeadTarget: 'admin' as 'admin' | 'staff',
  portalLeadStaffId: 0,
  showTeamWall: false,
})
const saved = reactive({
  showLeadEntry: true,
  leadEntryTitle: '',
  leadPromiseDays: 0,
  portalLeadTarget: 'admin' as 'admin' | 'staff',
  portalLeadStaffId: 0,
  showTeamWall: false,
})

function snapshot(): string {
  return JSON.stringify({
    showLeadEntry: form.showLeadEntry,
    leadEntryTitle: form.leadEntryTitle,
    leadPromiseDays: form.leadPromiseDays,
    portalLeadTarget: form.portalLeadTarget,
    portalLeadStaffId: form.portalLeadTarget === 'admin' ? 0 : form.portalLeadStaffId,
    showTeamWall: form.showTeamWall,
  })
}
const dirty = computed(() => loadOk.value && snapshot() !== savedSnapshot.value)
const canSave = computed(
  () =>
    loadOk.value &&
    !loading.value &&
    (form.portalLeadTarget === 'admin' || form.portalLeadStaffId > 0),
)
const promisePreview = computed(() =>
  form.leadPromiseDays > 0
    ? `已提交，我会在 ${form.leadPromiseDays} 天内联系您`
    : '已提交，我会尽快联系您',
)
const savedSnapshot = ref('')

async function loadStaffOptions() {
  try {
    const page = await listEmployees({ status: 'enabled', size: 300 })
    staffOptions.value = (page.list || [])
      .filter((s: any) => !s.status || s.status === 'enabled')
      .map((s: any) => ({
        staffId: Number(s.staffId),
        label: `${s.name || '未命名员工'}${s.title ? ' · ' + s.title : ''}`,
      }))
  } catch {
    staffOptions.value = []
  }
}

async function load() {
  loading.value = true
  try {
    const [layout] = await Promise.all([getHomeLayout(), loadStaffOptions()])
    form.showLeadEntry = layout?.showLeadEntry !== false
    form.leadEntryTitle = layout?.leadEntryTitle || ''
    form.leadPromiseDays = Number(layout?.leadPromiseDays) || 0
    form.portalLeadTarget = layout?.portalLeadTarget === 'staff' ? 'staff' : 'admin'
    form.portalLeadStaffId = Number(layout?.portalLeadStaffId) || 0
    form.showTeamWall = layout?.showTeamWall === true
    saved.showLeadEntry = form.showLeadEntry
    saved.leadEntryTitle = form.leadEntryTitle
    saved.leadPromiseDays = form.leadPromiseDays
    saved.portalLeadTarget = form.portalLeadTarget
    saved.portalLeadStaffId = form.portalLeadStaffId
    saved.showTeamWall = form.showTeamWall
    savedSnapshot.value = snapshot()
    loadOk.value = true
  } catch {
    /* 拦截器已提示；loadOk 保持 false，防止未加载就保存覆盖已有配置 */
  } finally {
    loading.value = false
  }
}

async function save(silent = false) {
  if (!canSave.value) {
    ElMessage.warning('请先完成配置加载并选择承接员工，再保存')
    return
  }
  saving.value = true
  try {
    await saveHomeLayout({
      showLeadEntry: form.showLeadEntry,
      leadEntryTitle: form.leadEntryTitle,
      leadPromiseDays: form.leadPromiseDays,
      portalLeadTarget: form.portalLeadTarget,
      portalLeadStaffId: form.portalLeadTarget === 'admin' ? 0 : form.portalLeadStaffId,
      showTeamWall: form.showTeamWall,
    })
    savedSnapshot.value = snapshot()
    if (!silent) ElMessage.success('已保存企业门户页设置，访客下次进入小程序即可看到')
  } catch {
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}

onMounted(load)

defineExpose({ load, save, loading, saving, canSave, dirty })
</script>

<style scoped>
.section-title {
  margin: 20px 0 12px;
  padding-left: 8px;
  border-left: 3px solid var(--el-color-primary);
  font-size: 14px;
  font-weight: 600;
  color: #303133;
  line-height: 1.4;
}
.desc-tight {
  margin: 0 0 14px;
  font-size: 12.5px;
  color: #909399;
  line-height: 1.6;
}
.bg-hint {
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
}
.lead-unit {
  margin-left: 8px;
  color: #606266;
  font-size: 13px;
}
.lead-sample {
  color: #303133;
  font-weight: 500;
}
</style>
