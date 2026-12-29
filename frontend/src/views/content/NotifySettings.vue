<template>
  <div class="notify-settings" :class="{ 'phone-mode': isPhone }">
    <div class="page-bar">
      <h3>消息通知</h3>
    </div>

    <!-- 三通道投递状态（0105）：把「配好了却收不到」的原因集中呈现，
         订阅消息的非 43101 失败与群机器人 / 定向提醒失败都在同一处可见。
         状态加载失败只降级这一块，不阻断下方两个页签的配置。 -->
    <div class="health-panel">
      <div class="health-head">
        <span class="health-title">通道投递状态</span>
        <el-button link type="primary" size="small" :loading="healthLoading" @click="loadHealth">刷新</el-button>
      </div>
      <p v-if="healthError" class="health-error">投递状态暂不可用：{{ healthError }}；下方两个页签仍可正常配置。</p>
      <template v-else>
        <p v-if="retestError" class="health-error">{{ retestError }}</p>
        <div class="health-grid">
          <div
            v-for="c in health.channels"
            :key="c.channel"
            class="health-item"
            :class="{ 'has-error': !!c.lastError }"
          >
            <div class="health-row">
              <span class="health-name">{{ c.label }}</span>
              <span class="health-tag" :class="statusClass(c)">{{ statusText(c) }}</span>
              <button
                v-if="c.tab && c.configured"
                type="button"
                class="health-link"
                :disabled="retesting === c.channel"
                @click="retest(c)"
              >{{ retesting === c.channel ? '重测中…' : '重测' }}</button>
              <button v-if="c.tab" type="button" class="health-link" @click="switchTab(c.tab as TabName)">去配置</button>
              <span v-else-if="c.lastError" class="health-hint">请在小程序补充授权</span>
            </div>
            <p v-if="c.lastError" class="health-err">
              {{ c.lastSubject ? `【${c.lastSubject}】` : '' }}{{ c.lastError
              }}<span v-if="c.failCount > 1">（连续 {{ c.failCount }} 次）</span>
            </p>
            <p class="health-time">
              <span v-if="c.lastErrorAt">上次失败：{{ formatTime(c.lastErrorAt) }}</span>
              <span v-if="c.lastOkAt">{{ c.lastErrorAt ? ' · ' : '' }}上次成功：{{ formatTime(c.lastOkAt) }}</span>
            </p>
          </div>
        </div>
      </template>
    </div>

    <!-- 吸顶页签栏：把「群机器人广播」与「企微 / 钉钉自建应用定向提醒」两条外部通道收进
         同一个菜单，按 ?tab= 同步，旧链接 /content/wecom 与 /content/wecom-app
         重定向到这里的对应页签。标题只在本页内容区出现一次，两个内嵌页用 embedded
         隐藏自己的 h3，避免多标题。 -->
    <div class="tabs-bar">
      <div class="tabs" role="tablist">
        <button
          v-for="t in TABS_META"
          :key="t.name"
          type="button"
          class="tab"
          :class="{ active: tab === t.name }"
          role="tab"
          :aria-selected="tab === t.name"
          @click="switchTab(t.name)"
        >{{ t.label }}</button>
      </div>
    </div>

    <el-tabs v-model="tab" class="hidden-header" @tab-change="syncQuery">
      <el-tab-pane label="群机器人" name="bot" lazy>
        <p class="tab-intro">往企业微信 / 钉钉 / 飞书群广播脱敏线索与跟进提醒；零通讯录权限、不占小程序订阅配额。</p>
        <WecomNotify embedded />
      </el-tab-pane>
      <el-tab-pane label="定向提醒" name="app" lazy>
        <p class="tab-intro">按企业微信 / 钉钉通讯录 userid 把线索与到点跟进推给名片主人本人、把管理员待办推给已绑定管理员，不刷群。</p>
        <WecomApp embedded />
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { getNotifyHealth, type NotifyHealthChannel, type NotifyHealthData } from '@/api/notify'
import { testWecomBot } from '@/api/wecom'
import { testWecomApp } from '@/api/wecomApp'
import { useBreakpoint } from '@/composables/useBreakpoint'
import WecomNotify from './WecomNotify.vue'
import WecomApp from './WecomApp.vue'

// 手机端（<768）：投递状态三块改单列，行内状态与「重测 / 去配置」允许换行，避免挤出屏幕。
const { isPhone } = useBreakpoint()

const health = ref<NotifyHealthData>({ companyId: 0, channels: [] })
const healthLoading = ref(false)
const healthError = ref('')
const retesting = ref('')
const retestError = ref('')

function formatTime(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  const pad = (n: number) => (n < 10 ? '0' + n : '' + n)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function statusText(c: NotifyHealthChannel): string {
  if (!c.configured) return '未配置'
  if (!c.enabled) return '已停用'
  return c.lastError ? '上次失败' : c.lastOkAt ? '正常' : '待发送'
}

function statusClass(c: NotifyHealthChannel): string {
  if (!c.configured || !c.enabled) return 'is-muted'
  return c.lastError ? 'is-fail' : 'is-ok'
}

async function loadHealth() {
  healthLoading.value = true
  healthError.value = ''
  try {
    health.value = await getNotifyHealth()
  } catch (e: any) {
    healthError.value = e?.message || '读取失败'
  } finally {
    healthLoading.value = false
  }
}

// 一键重测：复用两条通道已有的测试接口，不新增后端契约；
// 订阅消息没有服务端主动测试入口（需真机触发），故不显示重测按钮。
async function retest(c: NotifyHealthChannel) {
  if (retesting.value || !c.configured) return
  retesting.value = c.channel
  retestError.value = ''
  try {
    if (c.channel === 'bot') await testWecomBot()
    else if (c.channel === 'directed_app') await testWecomApp()
    ElMessage.success('测试消息已发送，请查看对应群 / 应用消息')
    await loadHealth()
  } catch (e: any) {
    retestError.value = `${c.label}重测失败：${e?.message || '请稍后重试'}`
  } finally {
    retesting.value = ''
  }
}

const TABS = ['bot', 'app'] as const
type TabName = (typeof TABS)[number]

const TABS_META: { name: TabName; label: string }[] = [
  { name: 'bot', label: '群机器人' },
  { name: 'app', label: '定向提醒' },
]

const route = useRoute()
const router = useRouter()

// 页签写进 URL（?tab=app）：旧路由重定向进来能落到对应页签，
// 同事之间照「消息通知 → 定向提醒」发链接打开就是那一页。
function fromQuery(): TabName {
  const q = String(route.query.tab || '')
  return TABS_META.some((t) => t.name === q) ? (q as TabName) : TABS[0]
}

const tab = ref<TabName>(fromQuery())

function syncQuery() {
  router.replace({ query: { ...route.query, tab: tab.value } })
}

function switchTab(name: TabName) {
  tab.value = name
  syncQuery()
}

onMounted(() => {
  void loadHealth()
})
</script>

<style scoped>
.notify-settings {
  --tabs-bar-h: 45px;
  margin: -16px;
  padding: 0 16px 16px;
}
/* 放开 el-tabs__content 的 overflow:hidden，内嵌页的提示 / 表单不被裁切。 */
.notify-settings :deep(.el-tabs__content) {
  padding: 0;
  overflow: visible;
}
.hidden-header :deep(.el-tabs__header) {
  display: none;
}
.page-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 16px;
  margin-bottom: 14px;
}
.page-bar h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}
.health-panel {
  margin-bottom: 14px;
  padding: 12px 14px;
  border: 1px solid #ebeef5;
  border-radius: 6px;
  background: #fafcff;
}
.health-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.health-title {
  font-size: 13px;
  font-weight: 600;
  color: #303133;
}
.health-error {
  margin: 0;
  font-size: 12px;
  color: #f56c6c;
}
.health-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px;
}
.health-item {
  padding: 8px 10px;
  border: 1px solid #ebeef5;
  border-radius: 4px;
  background: #fff;
}
.health-item.has-error {
  border-color: #fbc4c4;
  background: #fff8f8;
}
.health-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.health-name {
  font-size: 13px;
  font-weight: 600;
  color: #303133;
}
.health-tag {
  margin-right: auto;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 3px;
}
.health-tag.is-ok {
  color: #67c23a;
  background: #f0f9eb;
}
.health-tag.is-fail {
  color: #f56c6c;
  background: #fef0f0;
}
.health-tag.is-muted {
  color: #909399;
  background: #f4f4f5;
}
.health-link {
  appearance: none;
  background: none;
  border: none;
  cursor: pointer;
  font-size: 12px;
  color: var(--el-color-primary, #409eff);
}
.health-link:disabled {
  color: #c0c4cc;
  cursor: not-allowed;
}
.health-hint {
  font-size: 11px;
  color: #e6a23c;
}
.health-err {
  margin: 6px 0 2px;
  font-size: 12px;
  line-height: 1.5;
  color: #c45656;
}
.health-time {
  margin: 2px 0 0;
  font-size: 11px;
  color: #909399;
}
.tabs-bar {
  position: sticky;
  top: -16px;
  z-index: 10;
  min-height: var(--tabs-bar-h, 45px);
  display: flex;
  align-items: stretch;
  margin-bottom: 12px;
  background: #fff;
  border-bottom: 1px solid #ebeef5;
}
.tabs {
  display: flex;
  gap: 28px;
}
.tab {
  appearance: none;
  position: relative;
  background: none;
  border: none;
  cursor: pointer;
  padding: 0 2px;
  font-size: 14px;
  color: #606266;
}
.tab.active {
  color: var(--el-color-primary, #409eff);
  font-weight: 600;
}
.tab.active::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: var(--el-color-primary, #409eff);
}
.tab-intro {
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.6;
  color: #606266;
}
.phone-mode .health-grid {
  grid-template-columns: 1fr;
}
.phone-mode .health-row {
  flex-wrap: wrap;
  gap: 6px 8px;
}
.phone-mode .health-link {
  padding: 4px 6px;
  min-height: 30px;
}
.phone-mode .tab {
  padding: 10px 6px;
  font-size: 13px;
}
</style>
