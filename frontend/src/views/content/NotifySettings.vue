<template>
  <div class="notify-settings">
    <div class="page-bar">
      <h3>消息通知</h3>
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
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import WecomNotify from './WecomNotify.vue'
import WecomApp from './WecomApp.vue'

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
</style>
