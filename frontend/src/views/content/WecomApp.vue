<template>
  <el-card class="wa-card" :class="{ 'phone-mode': isPhone }">
    <div v-if="!props.embedded" class="page-bar">
      <h3>定向提醒</h3>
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
      title="定向提醒配置未加载成功，已禁用保存"
    >
      页面上现在显示的不是该企业的实际配置，此时保存会覆盖已有设置。
      <el-button link type="primary" size="small" @click="load">重新加载</el-button>
    </el-alert>

    <div class="wa-provider">
      <span class="wa-provider-label">提醒厂商</span>
      <div class="wa-provider-group" role="tablist">
        <button
          v-for="p in PROVIDERS"
          :key="p.value"
          type="button"
          class="wa-provider-btn"
          :class="{ active: providerInput === p.value }"
          role="tab"
          :aria-selected="providerInput === p.value"
          @click="switchProvider(p.value)"
        >{{ p.label }}</button>
      </div>
      <span class="wa-tip wa-provider-tip">
        企微 / 钉钉 / 飞书的成员标识分属三套通讯录，分别存储、绝不混发；切换厂商需填齐新应用的凭据。
      </span>
    </div>

    <p class="wa-intro">
      {{ providerIntro }}
    </p>

    <el-alert
      v-if="switchHint"
      type="info"
      :closable="false"
      show-icon
      class="wa-alert"
      :title="switchHint"
    />

    <el-alert
      v-if="cfg.lastError"
      type="warning"
      :closable="false"
      show-icon
      class="wa-alert wa-last-error"
      :title="`上次发送失败：${cfg.lastError}`"
    >
      失败时间：{{ formatTime(cfg.lastErrorAt) }}。请检查 {{ secretLabel }}、应用的通讯录可见范围与出口 IP 白名单，改好后点「发送测试」验证。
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
      <el-form-item :label="corpLabel">
        <el-input v-model="corpInput" class="wa-input" autocomplete="off" :placeholder="cfg.configured && !switchHint ? `已配置：${cfg.corpId}（留空表示不修改）` : corpPlaceholder" />
      </el-form-item>
      <el-form-item v-if="needsAgent" :label="agentLabel">
        <el-input v-model="agentInput" class="wa-input" autocomplete="off" :placeholder="cfg.configured && !switchHint ? `已配置：${cfg.agentId}（留空表示不修改）` : '企业内部应用 → AgentId（数字）'" />
      </el-form-item>
      <el-form-item :label="secretLabel">
        <el-input
          v-model="secretInput"
          type="password"
          class="wa-input"
          autocomplete="off"
          :placeholder="cfg.configured && !switchHint ? `已配置：${cfg.secretMasked}（留空表示不修改）` : secretPlaceholder"
        />
        <div class="wa-tip">{{ secretLabel }} 加密落库，页面只回掩码；留空表示沿用已保存的凭据。</div>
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
      <el-button :loading="testing" :disabled="!loadOk || !cfg.configured || !!switchHint || loading" @click="test">发送测试</el-button>
      <el-button
        type="danger"
        plain
        :loading="deleting"
        :disabled="!loadOk || !cfg.configured || loading"
        @click="remove"
      >解除绑定</el-button>
      <el-input v-model="testUserid" class="wa-test-input" clearable :placeholder="`测试 ${memberIdLabel}（选填，留空发给已绑定管理员）`" />
      <span class="wa-foot-tip">
        {{ cfg.configured
          ? `当前已绑定${providerLabel} ${boundSummary}，${cfg.enabled ? '按下方成员映射定向发送' : '当前已停用'}`
          : '当前未配置：线索提醒只走站内红点、微信订阅与群机器人' }}
      </span>
    </div>

    <div class="wa-mapping">
      <h4>{{ providerLabel }}成员 {{ memberIdLabel }} 映射</h4>
      <p class="wa-tip">
        填{{ providerLabel }}通讯录里对应成员的 {{ memberIdLabel }}（留空表示不通过该通道收提醒）。管理员收待办，员工只收自己名下线索的提醒；只改本列，不影响员工姓名、手机等资料，也不改其它厂商的映射。
      </p>
      <div class="wa-map-grid">
        <div class="wa-map-col">
          <div class="wa-map-title">管理员（{{ cfg.admins.length }}）</div>
          <div v-for="a in cfg.admins" :key="`a-${a.id}`" class="wa-map-row">
            <span class="wa-map-name">{{ a.name }}</span>
            <el-input v-model="adminMap[String(a.id)]" class="wa-map-input" clearable :placeholder="`管理员${providerLabel} userid`" />
            <span v-if="!a.directedNotify" class="wa-map-off" title="本人在小程序关闭了定向提醒">本人已关</span>
          </div>
          <p v-if="!cfg.admins.length" class="wa-map-empty">暂无管理员</p>
        </div>
        <div class="wa-map-col">
          <div class="wa-map-title">员工（{{ cfg.employees.length }}）</div>
          <div v-for="e in cfg.employees" :key="`e-${e.id}`" class="wa-map-row">
            <span class="wa-map-name">{{ e.name }}</span>
            <el-input v-model="staffMap[String(e.id)]" class="wa-map-input" clearable :placeholder="`员工${providerLabel} userid`" />
            <span v-if="!e.directedNotify" class="wa-map-off" title="本人在小程序关闭了定向提醒">本人已关</span>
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
  type DirectedProvider,
  type WecomAppConfig,
  type WecomAppSavePayload,
} from '@/api/wecomApp'
import { useBreakpoint } from '@/composables/useBreakpoint'

// 手机端（<768）：成员映射两列改单列、每行改「姓名在上 + 输入框全宽」，避免 110px 姓名把输入框挤没。
const { isPhone } = useBreakpoint()

// embedded=true：被「消息通知」页签内嵌时隐藏自己的 h3 与重新加载标题栏，
// 标题由外层唯一渲染；独立访问旧链接时仍显示完整标题栏。
const props = defineProps<{ embedded?: boolean }>()

const PROVIDERS: { value: DirectedProvider; label: string }[] = [
  { value: 'wecom', label: '企业微信自建应用' },
  { value: 'dingtalk', label: '钉钉企业内部应用' },
  { value: 'feishu', label: '飞书自建应用' },
]

function labelOfProvider(p: DirectedProvider): string {
  if (p === 'feishu') return '飞书自建应用'
  return p === 'dingtalk' ? '钉钉企业内部应用' : '企业微信自建应用'
}

const EMPTY: WecomAppConfig = {
  configured: false,
  enabled: false,
  provider: 'wecom',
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
const providerInput = ref<DirectedProvider>('wecom')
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

const isDingtalk = computed(() => providerInput.value === 'dingtalk')
const isFeishu = computed(() => providerInput.value === 'feishu')
// 飞书自建应用只有 App ID + App Secret 两件套，没有 AgentId。
const needsAgent = computed(() => !isFeishu.value)
const providerLabel = computed(() => labelOfProvider(providerInput.value))
const providerShort = computed(() => (isFeishu.value ? '飞书' : isDingtalk.value ? '钉钉' : '企微'))
const corpLabel = computed(() => (isFeishu.value ? 'App ID' : isDingtalk.value ? 'AppKey' : 'CorpID'))
const agentLabel = computed(() => (isDingtalk.value ? 'AgentId' : 'AgentID'))
const secretLabel = computed(() => (isFeishu.value ? 'App Secret' : isDingtalk.value ? 'AppSecret' : 'Secret'))
const memberIdLabel = computed(() => (isFeishu.value ? 'user_id' : 'userid'))
const credentialHint = computed(() =>
  needsAgent.value ? `${corpLabel.value}、${agentLabel.value} 与 ${secretLabel.value}` : `${corpLabel.value} 与 ${secretLabel.value}`
)
const boundSummary = computed(() =>
  cfg.value.agentId ? `${cfg.value.corpId} / ${cfg.value.agentId}` : cfg.value.corpId
)
const providerIntro = computed(() => {
  const common =
    '可按通讯录成员标识把提醒精准发给对应的人：新访客线索与到点跟进只推给名片主人本人，管理员待办（开通申请、线索超时、素材巡检等）只推给已绑定的管理员，不刷群、不占小程序一次性订阅配额。消息只含事项与条数，不含访客姓名与手机号；发送失败不影响留资与跟进。'
  if (isFeishu.value) {
    return (
      '飞书自建应用' +
      common +
      '需要先在飞书开放平台创建企业自建应用（启用机器人能力、开通「以应用身份发消息」权限）并记下 App ID / App Secret，再把应用可用范围覆盖到接收提醒的成员；成员标识填飞书通讯录里的 user_id。'
    )
  }
  if (isDingtalk.value) {
    return (
      '钉钉企业内部应用' +
      common +
      '需要先在钉钉开放平台创建企业内部应用（开通「发送企业会话消息」权限）并记下 AppKey / AgentId / AppSecret，再把服务器出口 IP 加入出口 IP 白名单。'
    )
  }
  return (
    '企业微信自建应用' +
    common +
    '需要先在企微管理后台创建自建应用并记下 CorpID / AgentID / Secret，再把服务器出口 IP 加入应用的「企业可信 IP」。'
  )
})
const corpPlaceholder = computed(() => {
  if (isFeishu.value) return '飞书开放平台 → 企业自建应用 → 凭证与基础信息 → App ID'
  return isDingtalk.value ? '钉钉开放平台 → 企业内部应用 → AppKey' : '企业微信管理后台 → 我的企业 → 企业信息'
})
const secretPlaceholder = computed(() => {
  if (isFeishu.value) return '企业自建应用 → App Secret（只保存不显示）'
  return isDingtalk.value ? '企业内部应用 → AppSecret（只保存不显示）' : '自建应用 → Secret（只保存不显示）'
})
// 已配置但当前选中厂商与服务端不一致：必须填齐新应用凭据，禁测旧凭据。
const switchHint = computed(() =>
  cfg.value.configured && cfg.value.provider !== providerInput.value
    ? `当前已配置的是${labelOfProvider(cfg.value.provider)}；切换为${providerLabel.value}需重新填写 ${credentialHint.value}。`
    : ''
)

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

function useridOf(b: { wecomUserid?: string; dingtalkUserid?: string; feishuUserid?: string }): string {
  if (isFeishu.value) return b.feishuUserid || ''
  return isDingtalk.value ? b.dingtalkUserid || '' : b.wecomUserid || ''
}

function apply(d: WecomAppConfig | null | undefined) {
  const next = { ...EMPTY, ...(d || {}), admins: d?.admins || [], employees: d?.employees || [] }
  cfg.value = next
  providerInput.value = next.provider || 'wecom'
  enabledInput.value = next.configured ? next.enabled : true
  corpInput.value = ''
  agentInput.value = ''
  secretInput.value = ''
  syncMaps()
}

function syncMaps() {
  const am: Record<string, string> = {}
  const sm: Record<string, string> = {}
  for (const a of cfg.value.admins) am[String(a.id)] = useridOf(a)
  for (const e of cfg.value.employees) sm[String(e.id)] = useridOf(e)
  adminMap.value = am
  staffMap.value = sm
}

function switchProvider(p: DirectedProvider) {
  if (providerInput.value === p) return
  providerInput.value = p
  syncMaps()
  formError.value = ''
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

function providerOfPayload(): Partial<WecomAppSavePayload> {
  // 企微默认不传 provider，向后兼容 0103 存量契约；钉钉 / 飞书或切回企微时显式带上。
  return providerInput.value !== 'wecom' || cfg.value.provider !== 'wecom'
    ? { provider: providerInput.value }
    : {}
}

async function save() {
  if (!loadOk.value || saving.value) return
  const corp = corpInput.value.trim()
  const agent = agentInput.value.trim()
  const secret = secretInput.value.trim()
  const payload: WecomAppSavePayload = { ...providerOfPayload(), enabled: enabledInput.value }
  if ((!cfg.value.configured || switchHint.value) && (!corp || !secret || (needsAgent.value && !agent))) {
    formError.value = `请填写 ${credentialHint.value}`
    return
  }
  if (corp && !CORP_RE.test(corp)) {
    formError.value = corpLabel.value + ' 格式不正确'
    return
  }
  if (needsAgent.value && agent && !AGENT_RE.test(agent)) {
    formError.value = agentLabel.value + ' 必须是数字'
    return
  }
  if (secret && (secret.length < 8 || secret.length > 256)) {
    formError.value = `${secretLabel.value} 长度应在 8~256 之间`
    return
  }
  if (corp) payload.corpId = corp
  if (needsAgent.value && agent) payload.agentId = agent
  if (secret) payload.secret = secret
  formError.value = ''
  saving.value = true
  try {
    const d = await saveWecomApp(payload)
    apply(d)
    ElMessage.success(`已保存${providerLabel.value}定向提醒配置`)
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
    if (val !== useridOf(e)) staffUserids[id] = val
  }
  for (const a of cfg.value.admins) {
    const id = String(a.id)
    const val = (adminMap.value[id] || '').trim()
    if (val !== useridOf(a)) adminUserids[id] = val
  }
  for (const val of [...Object.values(staffUserids), ...Object.values(adminUserids)]) {
    if (val && !USERID_RE.test(val)) {
      formError.value = `${providerLabel.value} ${memberIdLabel.value} 只能包含字母、数字、下划线、点或连字符（1~64 位）`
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
    const d = await saveWecomApp({ ...providerOfPayload(), staffUserids, adminUserids })
    apply(d)
    ElMessage.success('已保存成员映射')
  } catch (e: any) {
    formError.value = e?.message || '保存失败，请稍后重试'
  } finally {
    savingMap.value = false
  }
}

async function test() {
  if (!loadOk.value || !cfg.value.configured || !!switchHint.value || testing.value) return
  const uid = testUserid.value.trim()
  if (uid && !USERID_RE.test(uid)) {
    formError.value = `测试 ${memberIdLabel.value} 格式不正确`
    return
  }
  formError.value = ''
  testing.value = true
  try {
    const d = await testWecomApp(uid)
    apply(d)
    ElMessage.success(isFeishu.value ? '测试消息已发送，请查看飞书消息' : `测试消息已发送，请查看${providerShort.value}应用消息`)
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
      `确定解除${providerLabel.value}绑定吗？解除后定向提醒停止发送，成员 userid 映射会保留以便重新启用（站内红点、微信订阅与群机器人不受影响）。`,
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
    ElMessage.success(`已解除${providerLabel.value}定向提醒绑定`)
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
  load, save, saveMappings, test, remove, switchProvider,
  loading, saving, savingMap, testing, deleting, loadOk,
  cfg, providerInput, corpInput, agentInput, secretInput, enabledInput,
  testUserid, adminMap, staffMap, formError, switchHint,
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
.wa-provider {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 12px;
}
.wa-provider-label {
  font-size: 13px;
  font-weight: 600;
  color: #303133;
}
.wa-provider-group {
  display: inline-flex;
  border: 1px solid #dcdfe6;
  border-radius: 6px;
  overflow: hidden;
}
.wa-provider-btn {
  appearance: none;
  border: none;
  background: #fff;
  padding: 7px 14px;
  font-size: 13px;
  color: #606266;
  cursor: pointer;
}
.wa-provider-btn + .wa-provider-btn {
  border-left: 1px solid #dcdfe6;
}
.wa-provider-btn.active {
  color: var(--el-color-primary, #409eff);
  background: #ecf5ff;
  font-weight: 600;
}
.wa-provider-tip {
  width: auto;
  margin-top: 0;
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
.wa-map-off {
  flex: 0 0 auto;
  font-size: 11px;
  color: #e6a23c;
  background: #fdf6ec;
  border-radius: 3px;
  padding: 1px 5px;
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
/* 手机端：厂商切换、操作按钮与成员映射全部改为单列 / 全宽，点按区不低于 34px。 */
.phone-mode .wa-provider {
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
}
.phone-mode .wa-provider-group {
  display: flex;
  width: 100%;
}
.phone-mode .wa-provider-btn {
  flex: 1;
  padding: 8px 4px;
  font-size: 12px;
  white-space: nowrap;
}
.phone-mode .wa-switch-tip {
  display: block;
  margin: 6px 0 0;
}
.phone-mode .wa-foot .el-button {
  flex: 1 1 110px;
  margin-left: 0;
  min-height: 34px;
}
.phone-mode .wa-test-input {
  width: 100%;
}
.phone-mode .wa-map-grid {
  grid-template-columns: 1fr;
  gap: 12px;
}
.phone-mode .wa-map-row {
  flex-direction: column;
  align-items: stretch;
  gap: 4px;
  padding: 8px 0;
  border-top: 1px solid #f2f4f7;
}
.phone-mode .wa-map-name {
  width: auto;
  flex: none;
  font-weight: 600;
}
.phone-mode .wa-map-off {
  align-self: flex-start;
}
</style>
