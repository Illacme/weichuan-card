<template>
  <el-card class="wa-card">
    <div v-if="!props.embedded" class="page-bar">
      <h3>企微定向提醒</h3>
      <div class="page-bar-actions">
        <el-tag :type="statusTag.type" effect="plain" size="small" class="wa-status">{{ statusTag.text }}</el-tag>
        <el-button :icon="Refresh" :loading="loading" @click="load">重新加载</el-button>
      </div>
    </div>

    <el-alert
      v-if="!loadOk && !loading"
      type="error"
      :closable="false"
      show-icon
      class="wa-alert"
      title="企微定向提醒配置未加载成功，已禁用保存"
    >
      页面上现在显示的不是该企业的实际配置，此时保存会覆盖已有设置。
      <el-button link type="primary" size="small" @click="load">重新加载</el-button>
    </el-alert>

    <p class="wa-intro">
      企业微信自建应用可按通讯录 userid 把提醒精准发给对应的人：新访客线索与到点跟进只推给名片主人本人，管理员待办（开通申请、线索超时、素材巡检等）只推给已绑定的管理员，不刷群、不占小程序一次性订阅配额。消息只含事项与条数，不含访客姓名与手机号；发送失败不影响留资与跟进。需要先在企微管理后台创建自建应用并记下 CorpID / AgentID / Secret，再把服务器出口 IP 加入应用的「企业可信 IP」。
    </p>

    <el-alert
      v-if="cfg.lastError"
      type="warning"
      :closable="false"
      show-icon
      class="wa-alert wa-last-error"
      :title="`上次发送失败：${cfg.lastError}`"
    >
      失败时间：{{ formatTime(cfg.lastErrorAt) }}。请检查 Secret、应用的通讯录可见范围与可信 IP，改好后点「发送测试」验证。
    </el-alert>
    <p v-else-if="cfg.lastOkAt" class="wa-last-ok">上次发送成功：{{ formatTime(cfg.lastOkAt) }}</p>

    <el-alert
      v-if="formError"
      type="error"
      :closable="false"
      show-icon
      class="wa-alert wa-form-error"
      :title="formError"
    />

    <el-form label-width="120px" class="wa-form">
      <el-form-item label="CorpID">
        <el-input v-model="corpInput" class="wa-input" autocomplete="off" :placeholder="cfg.configured ? `已配置：${cfg.corpId}（留空表示不修改）` : '企业微信管理后台 → 我的企业 → 企业信息'" />
      </el-form-item>
      <el-form-item label="AgentID">
        <el-input v-model="agentInput" class="wa-input" autocomplete="off" :placeholder="cfg.configured ? `已配置：${cfg.agentId}（留空表示不修改）` : '自建应用 → AgentId（数字）'" />
      </el-form-item>
      <el-form-item label="Secret">
        <el-input
          v-model="secretInput"
          type="password"
          class="wa-input"
          autocomplete="off"
          :placeholder="cfg.configured ? `已配置：${cfg.secretMasked}（留空表示不修改）` : '自建应用 → Secret（只保存不显示）'"
        />
        <div class="wa-tip">Secret 加密落库，页面只回掩码；留空表示沿用已保存的 Secret。</div>
      </el-form-item>
      <el-form-item label="启用提醒">
        <el-switch v-model="enabledInput" :disabled="!cfg.configured" />
        <span class="wa-tip wa-switch-tip">
          {{ cfg.configured ? '停用后保留配置与成员映射，只是不再发应用消息' : '保存凭据后即可启用' }}
        </span>
      </el-form-item>
    </el-form>

    <div class="wa-foot">
      <el-button type="primary" :loading="saving" :disabled="!loadOk || loading" @click="save">保存配置</el-button>
      <el-button :loading="testing" :disabled="!loadOk || !cfg.configured || loading" @click="test">发送测试</el-button>
      <el-button
        type="danger"
        plain
        :loading="deleting"
        :disabled="!loadOk || !cfg.configured || loading"
        @click="remove"
      >解除绑定</el-button>
      <el-input v-model="testUserid" class="wa-test-input" clearable placeholder="测试 userid（选填，留空发给已绑定管理员）" />
      <span class="wa-foot-tip">
        {{ cfg.configured
          ? `当前已绑定应用 ${cfg.corpId} / ${cfg.agentId}，${cfg.enabled ? '按下方成员映射定向发送' : '当前已停用'}`
          : '当前未配置：线索提醒只走站内红点、微信订阅与群机器人' }}
      </span>
    </div>

    <div class="wa-mapping">
      <h4>成员 userid 映射</h4>
      <p class="wa-tip">
        填企微通讯录里对应成员的 userid（留空表示不通过该通道收提醒）。管理员收待办，员工只收自己名下线索的提醒；只改本列，不影响员工姓名、手机等资料。
      </p>
      <div class="wa-map-grid">
        <div class="wa-map-col">
          <div class="wa-map-title">管理员（{{ cfg.admins.length }}）</div>
          <div v-for="a in cfg.admins" :key="`a-${a.id}`" class="wa-map-row">
            <span class="wa-map-name">{{ a.name }}</span>
            <el-input v-model="adminMap[String(a.id)]" class="wa-map-input" clearable placeholder="管理员企微 userid" />
          </div>
          <p v-if="!cfg.admins.length" class="wa-map-empty">暂无管理员</p>
        </div>
        <div class="wa-map-col">
          <div class="wa-map-title">员工（{{ cfg.employees.length }}）</div>
          <div v-for="e in cfg.employees" :key="`e-${e.id}`" class="wa-map-row">
            <span class="wa-map-name">{{ e.name }}</span>
            <el-input v-model="staffMap[String(e.id)]" class="wa-map-input" clearable placeholder="员工企微 userid" />
          </div>
          <p v-if="!cfg.employees.length" class="wa-map-empty">暂无员工</p>
        </div>
      </div>
      <div class="wa-foot">
        <el-button :loading="savingMap" :disabled="!loadOk || loading" @click="saveMappings">保存成员映射</el-button>
        <span class="wa-foot-tip">映射可独立于应用凭据保存；解绑应用不会清空映射。</span>
      </div>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { Refresh } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  getWecomApp,
  saveWecomApp,
  deleteWecomApp,
  testWecomApp,
  type WecomAppConfig,
  type WecomAppSavePayload,
} from '@/api/wecomApp'

// embedded=true：被「消息通知」页签内嵌时隐藏自己的 h3 与重新加载标题栏，
// 标题由外层唯一渲染；独立访问旧链接时仍显示完整标题栏。
const props = defineProps<{ embedded?: boolean }>()

const EMPTY: WecomAppConfig = {
  configured: false,
  enabled: false,
  corpId: '',
  agentId: '',
  secretMasked: '',
  lastOkAt: null,
  lastError: '',
  lastErrorAt: null,
  companyId: 0,
  admins: [],
  employees: [],
}

const cfg = ref<WecomAppConfig>({ ...EMPTY })
const corpInput = ref('')
const agentInput = ref('')
const secretInput = ref('')
const enabledInput = ref(true)
const testUserid = ref('')
const adminMap = ref<Record<string, string>>({})
const staffMap = ref<Record<string, string>>({})
const loading = ref(false)
const saving = ref(false)
const savingMap = ref(false)
const testing = ref(false)
const deleting = ref(false)
const loadOk = ref(false)
const formError = ref('')

const statusTag = computed(() => {
  if (!cfg.value.configured) return { text: '未配置', type: 'info' as const }
  if (!cfg.value.enabled) return { text: '已停用', type: 'info' as const }
  return { text: '已启用', type: 'success' as const }
})

const CORP_RE = /^[A-Za-z0-9_-]{2,64}$/
const AGENT_RE = /^[0-9]{1,32}$/
const USERID_RE = /^[A-Za-z0-9_.-]{1,64}$/

function formatTime(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  const pad = (n: number) => (n < 10 ? '0' + n : '' + n)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function apply(d: WecomAppConfig | null | undefined) {
  const next = { ...EMPTY, ...(d || {}), admins: d?.admins || [], employees: d?.employees || [] }
  cfg.value = next
  enabledInput.value = next.configured ? next.enabled : true
  corpInput.value = ''
  agentInput.value = ''
  secretInput.value = ''
  const am: Record<string, string> = {}
  const sm: Record<string, string> = {}
  for (const a of next.admins) am[String(a.id)] = a.wecomUserid || ''
  for (const e of next.employees) sm[String(e.id)] = e.wecomUserid || ''
  adminMap.value = am
  staffMap.value = sm
}

async function load() {
  loading.value = true
  try {
    const d = await getWecomApp()
    apply(d)
    loadOk.value = true
    formError.value = ''
  } catch {
    loadOk.value = false
  } finally {
    loading.value = false
  }
}

async function save() {
  if (!loadOk.value || saving.value) return
  const corp = corpInput.value.trim()
  const agent = agentInput.value.trim()
  const secret = secretInput.value.trim()
  const payload: WecomAppSavePayload = { enabled: enabledInput.value }
  if (!cfg.value.configured && (!corp || !agent || !secret)) {
    formError.value = '首次配置请填写 CorpID、AgentID 与 Secret'
    return
  }
  if (corp && !CORP_RE.test(corp)) {
    formError.value = 'CorpID 格式不正确'
    return
  }
  if (agent && !AGENT_RE.test(agent)) {
    formError.value = 'AgentID 必须是数字'
    return
  }
  if (secret && (secret.length < 8 || secret.length > 256)) {
    formError.value = 'Secret 长度应在 8~256 之间'
    return
  }
  if (corp) payload.corpId = corp
  if (agent) payload.agentId = agent
  if (secret) payload.secret = secret
  formError.value = ''
  saving.value = true
  try {
    const d = await saveWecomApp(payload)
    apply(d)
    ElMessage.success('已保存企微定向提醒配置')
  } catch (e: any) {
    formError.value = e?.message || '保存失败，请稍后重试'
  } finally {
    saving.value = false
  }
}

async function saveMappings() {
  if (!loadOk.value || savingMap.value) return
  const staffUserids: Record<string, string> = {}
  const adminUserids: Record<string, string> = {}
  for (const e of cfg.value.employees) {
    const id = String(e.id)
    const val = (staffMap.value[id] || '').trim()
    if (val !== (e.wecomUserid || '')) staffUserids[id] = val
  }
  for (const a of cfg.value.admins) {
    const id = String(a.id)
    const val = (adminMap.value[id] || '').trim()
    if (val !== (a.wecomUserid || '')) adminUserids[id] = val
  }
  for (const val of [...Object.values(staffUserids), ...Object.values(adminUserids)]) {
    if (val && !USERID_RE.test(val)) {
      formError.value = '企微 userid 只能包含字母、数字、下划线、点或连字符（1~64 位）'
      return
    }
  }
  if (!Object.keys(staffUserids).length && !Object.keys(adminUserids).length) {
    ElMessage.info('成员映射没有变化')
    return
  }
  formError.value = ''
  savingMap.value = true
  try {
    const d = await saveWecomApp({ staffUserids, adminUserids })
    apply(d)
    ElMessage.success('已保存成员映射')
  } catch (e: any) {
    formError.value = e?.message || '保存失败，请稍后重试'
  } finally {
    savingMap.value = false
  }
}

async function test() {
  if (!loadOk.value || !cfg.value.configured || testing.value) return
  const uid = testUserid.value.trim()
  if (uid && !USERID_RE.test(uid)) {
    formError.value = '测试 userid 格式不正确'
    return
  }
  formError.value = ''
  testing.value = true
  try {
    const d = await testWecomApp(uid)
    apply(d)
    ElMessage.success('测试消息已发送，请查看企微应用消息')
  } catch (e: any) {
    formError.value = e?.message || '发送失败，请稍后重试'
  } finally {
    testing.value = false
  }
}

async function remove() {
  if (!loadOk.value || !cfg.value.configured || deleting.value) return
  try {
    await ElMessageBox.confirm(
      '确定解除企微自建应用绑定吗？解除后定向提醒停止发送，成员 userid 映射会保留以便重新启用（站内红点、微信订阅与群机器人不受影响）。',
      '提示',
      { type: 'warning', confirmButtonText: '解除绑定', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  deleting.value = true
  formError.value = ''
  try {
    const d = await deleteWecomApp()
    apply(d)
    ElMessage.success('已解除企微定向提醒绑定')
  } catch (e: any) {
    formError.value = e?.message || '解除失败，请稍后重试'
  } finally {
    deleting.value = false
  }
}

onMounted(() => {
  void load()
})

defineExpose({
  load, save, saveMappings, test, remove,
  loading, saving, savingMap, testing, deleting, loadOk,
  cfg, corpInput, agentInput, secretInput, enabledInput, testUserid, adminMap, staffMap, formError,
})
</script>

<style scoped>
.page-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}
.page-bar h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}
.page-bar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.wa-card {
  overflow: visible;
}
.wa-intro {
  margin: 0 0 16px;
  font-size: 13px;
  line-height: 1.7;
  color: #606266;
}
.wa-alert {
  margin-bottom: 14px;
}
.wa-last-ok {
  margin: 0 0 14px;
  font-size: 13px;
  color: #67c23a;
}
.wa-form {
  margin-top: 8px;
}
.wa-input {
  max-width: 620px;
}
.wa-tip {
  width: 100%;
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.6;
  color: #909399;
}
.wa-switch-tip {
  width: auto;
  margin-top: 0;
  margin-left: 12px;
}
.wa-foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 8px;
}
.wa-test-input {
  width: 280px;
}
.wa-foot-tip {
  font-size: 12px;
  color: #909399;
}
.wa-status {
  margin-right: 4px;
}
.wa-mapping {
  margin-top: 24px;
  padding-top: 18px;
  border-top: 1px solid #ebeef5;
}
.wa-mapping h4 {
  margin: 0 0 6px;
  font-size: 14px;
  font-weight: 600;
}
.wa-map-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  margin-top: 14px;
}
.wa-map-title {
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
  color: #303133;
}
.wa-map-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}
.wa-map-name {
  width: 110px;
  flex: 0 0 110px;
  font-size: 13px;
  color: #606266;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wa-map-input {
  flex: 1;
  min-width: 0;
}
.wa-map-empty {
  font-size: 12px;
  color: #909399;
}
</style>
