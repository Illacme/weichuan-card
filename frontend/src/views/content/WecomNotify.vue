<template>
  <el-card class="wecom-card" :class="{ 'phone-mode': isPhone }">
    <div v-if="!props.embedded" class="page-bar">
      <h3>群机器人通知</h3>
      <div class="page-bar-actions">
        <el-tag :type="statusTag.type" effect="plain" size="small" class="wecom-status">{{ statusTag.text }}</el-tag>
        <el-button :icon="Refresh" :loading="loading" @click="load">重新加载</el-button>
      </div>
    </div>

    <el-alert
      v-if="!loadOk && !loading"
      type="error"
      :closable="false"
      show-icon
      class="wecom-alert"
      title="群机器人通知配置未加载成功，已禁用保存"
    >
      页面上现在显示的不是该企业的实际配置，此时保存会覆盖已有设置。
      <el-button link type="primary" size="small" @click="load">重新加载</el-button>
    </el-alert>

    <p class="wecom-intro">
      支持企业微信、钉钉与飞书群机器人：配好 Webhook 后，有新访客留资、线索到点跟进或超时未联系时会往群里发一条提醒（访客姓名与手机号脱敏，跟进提醒只含条数；完整信息请到「访客线索」查看）。这是站内未读红点与微信订阅提醒之外更可靠的一条通道：不占一次性订阅配额，发送失败不影响留资，也不影响前两条通道。
    </p>

    <el-alert
      v-if="cfg.lastError"
      type="warning"
      :closable="false"
      show-icon
      class="wecom-alert wecom-last-error"
      :title="`上次发送失败：${cfg.lastError}`"
    >
      失败时间：{{ formatTime(cfg.lastErrorAt) }}。请检查群机器人是否被移除、是否触发厂商限频或安全校验，改好后点「发送测试」验证。
    </el-alert>
    <p v-else-if="cfg.lastOkAt" class="wecom-last-ok">上次发送成功：{{ formatTime(cfg.lastOkAt) }}</p>

    <el-alert
      v-if="formError"
      type="error"
      :closable="false"
      show-icon
      class="wecom-alert wecom-form-error"
      :title="formError"
    />

    <el-form label-width="120px" class="wecom-form">
      <el-form-item label="Webhook 地址">
        <el-input
          v-model="webhookInput"
          class="wecom-webhook"
          clearable
          autocomplete="off"
          :placeholder="inputPlaceholder"
        />
        <div class="wecom-tip">
          在企业微信 / 钉钉 / 飞书群里添加群机器人后，复制 Webhook 地址粘贴到这里（按域名自动识别厂商）；地址只保存不显示，留空表示不修改已保存的地址。钉钉 / 飞书如开启「关键词」安全校验，请把关键词设为「线索」。
        </div>
      </el-form-item>
      <el-form-item label="启用通知">
        <el-switch v-model="enabledInput" :disabled="!cfg.configured" />
        <span class="wecom-tip wecom-switch-tip">
          {{ cfg.configured ? '停用后保留地址但不再往群里发消息' : '保存 Webhook 地址后即可启用' }}
        </span>
      </el-form-item>
    </el-form>

    <div class="wecom-foot">
      <el-button type="primary" :loading="saving" :disabled="!loadOk || loading" @click="save">保存配置</el-button>
      <el-button :loading="testing" :disabled="!loadOk || !cfg.configured || loading" @click="test">发送测试</el-button>
      <el-button
        type="danger"
        plain
        :loading="deleting"
        :disabled="!loadOk || !cfg.configured || loading"
        @click="remove"
      >解除绑定</el-button>
      <span class="wecom-foot-tip">
        {{ cfg.configured
          ? `当前已绑定${providerLabel}（${cfg.webhookMasked}），${cfg.enabled ? '新线索、到点跟进与超时提醒会发到群里' : '当前已停用'}`
          : '当前未配置：新线索与跟进提醒只走站内红点与微信订阅提醒' }}
      </span>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { Refresh } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  getWecomBot,
  saveWecomBot,
  deleteWecomBot,
  testWecomBot,
  type WecomBotConfig,
} from '@/api/wecom'
import { useBreakpoint } from '@/composables/useBreakpoint'

// 手机端（<768）：开关提示另起一行、底部三按钮等宽均分，Webhook 输入框全宽。
const { isPhone } = useBreakpoint()

// embedded=true：被「消息通知」页签内嵌时隐藏自己的 h3 与重新加载标题栏，
// 标题由外层唯一渲染；独立访问旧链接时仍显示完整标题栏。
const props = defineProps<{ embedded?: boolean }>()

const EMPTY: WecomBotConfig = {
  configured: false,
  enabled: false,
  webhookMasked: '',
  lastOkAt: null,
  lastError: '',
  lastErrorAt: null,
  companyId: 0,
}

const cfg = ref<WecomBotConfig>({ ...EMPTY })
const webhookInput = ref('')
const enabledInput = ref(true)
const loading = ref(false)
const saving = ref(false)
const testing = ref(false)
const deleting = ref(false)
const loadOk = ref(false)
const formError = ref('')

const statusTag = computed(() => {
  if (!cfg.value.configured) return { text: '未配置', type: 'info' as const }
  if (!cfg.value.enabled) return { text: '已停用', type: 'info' as const }
  return { text: '已启用', type: 'success' as const }
})

const providerLabel = computed(() => {
  const names: Record<string, string> = { wecom: '企业微信群机器人', dingtalk: '钉钉群机器人', feishu: '飞书群机器人' }
  return names[cfg.value.provider || ''] || '群机器人'
})

const inputPlaceholder = computed(() =>
  cfg.value.configured
    ? `已配置：${cfg.value.webhookMasked}（留空表示不修改）`
    : '企业微信 / 钉钉 / 飞书群机器人 Webhook 地址'
)

const WEBHOOK_PATTERNS = [
  /^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[A-Za-z0-9_-]{8,128}$/,
  /^https:\/\/oapi\.dingtalk\.com\/robot\/send\?access_token=[A-Za-z0-9_-]{8,128}$/,
  /^https:\/\/open\.(feishu\.cn|larksuite\.com)\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]{8,128}$/,
]

function formatTime(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  const pad = (n: number) => (n < 10 ? '0' + n : '' + n)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function apply(d: WecomBotConfig | null | undefined) {
  const next = { ...EMPTY, ...(d || {}) }
  cfg.value = next
  enabledInput.value = next.configured ? next.enabled : true
  webhookInput.value = ''
}

async function load() {
  loading.value = true
  try {
    const d = await getWecomBot()
    apply(d)
    loadOk.value = true
    formError.value = ''
  } catch {
    // 拉取失败保持 loadOk=false：保存被禁用，避免用空配置覆盖已有设置
    loadOk.value = false
  } finally {
    loading.value = false
  }
}

function validateWebhook(url: string): string {
  if (!url) return ''
  if (!WEBHOOK_PATTERNS.some((re) => re.test(url))) {
    return '请填写企业微信 / 钉钉 / 飞书群机器人 Webhook 地址（按域名自动识别厂商）'
  }
  return ''
}

async function save() {
  if (!loadOk.value || saving.value) return
  const url = webhookInput.value.trim()
  if (!cfg.value.configured && !url) {
    formError.value = '请先填写群机器人 Webhook 地址'
    return
  }
  const bad = validateWebhook(url)
  if (bad) {
    formError.value = bad
    return
  }
  formError.value = ''
  saving.value = true
  try {
    const payload: { webhook?: string; enabled: boolean } = { enabled: enabledInput.value }
    if (url) payload.webhook = url
    const d = await saveWecomBot(payload)
    apply(d)
    ElMessage.success('已保存群机器人通知配置')
  } catch (e: any) {
    formError.value = e?.message || '保存失败，请稍后重试'
  } finally {
    saving.value = false
  }
}

async function test() {
  if (!loadOk.value || !cfg.value.configured || testing.value) return
  formError.value = ''
  testing.value = true
  try {
    const d = await testWecomBot()
    apply(d)
    ElMessage.success('测试消息已发送，请查看群聊')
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
      '确定解除群机器人绑定吗？解除后新访客线索不再发到这个群（站内红点与微信订阅提醒不受影响）。',
      '提示',
      { type: 'warning', confirmButtonText: '解除绑定', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  deleting.value = true
  formError.value = ''
  try {
    const d = await deleteWecomBot()
    apply(d)
    ElMessage.success('已解除群机器人通知绑定')
  } catch (e: any) {
    formError.value = e?.message || '解除失败，请稍后重试'
  } finally {
    deleting.value = false
  }
}

onMounted(() => {
  void load()
})

defineExpose({ load, save, test, remove, loading, saving, testing, deleting, loadOk, cfg, webhookInput, enabledInput, formError })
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
.wecom-card {
  overflow: visible;
}
.wecom-intro {
  margin: 0 0 16px;
  font-size: 13px;
  line-height: 1.7;
  color: #606266;
}
.wecom-alert {
  margin-bottom: 14px;
}
.wecom-last-ok {
  margin: 0 0 14px;
  font-size: 13px;
  color: #67c23a;
}
.wecom-form {
  margin-top: 8px;
}
.wecom-webhook {
  max-width: 620px;
}
.wecom-tip {
  width: 100%;
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.6;
  color: #909399;
}
.wecom-switch-tip {
  width: auto;
  margin-top: 0;
  margin-left: 12px;
}
.wecom-foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 8px;
}
.wecom-foot-tip {
  font-size: 12px;
  color: #909399;
}
.wecom-status {
  margin-right: 4px;
}
.phone-mode .wecom-webhook {
  max-width: 100%;
}
.phone-mode .wecom-switch-tip {
  display: block;
  margin: 6px 0 0;
}
.phone-mode .wecom-foot .el-button {
  flex: 1 1 110px;
  margin-left: 0;
  min-height: 34px;
}
</style>
