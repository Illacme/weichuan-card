<template>
  <div class="industry-hub" :class="{ 'phone-mode': isPhone }">
    <!-- 与「小程序设置」同一套页签模式：一个菜单入口「行业运营」，里面两个页签。
         行业包是配置视角（开通时套用的默认值），行业看板是数据视角（跨企业分布），
         合到一个菜单只是导航聚合，两个页仍是独立组件、各自刷新，互不侵入。 -->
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
          @click="tab = t.name"
        >{{ t.label }}</button>
      </div>
    </div>

    <el-tabs v-model="tab" class="hidden-header" @tab-change="syncQuery">
      <!-- 行业包在前（配置是主），行业看板在后（分布数据由包派生）。lazy 挂载：
           打开一页才加载那一页的数据，不让两页在每次进入时都发请求。 -->
      <el-tab-pane label="行业包" name="packs" lazy>
        <IndustryPacks embedded />
      </el-tab-pane>
      <el-tab-pane label="行业看板" name="dashboard" lazy>
        <IndustryDashboard embedded />
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import IndustryPacks from './IndustryPacks.vue'
import IndustryDashboard from './IndustryDashboard.vue'
import { useBreakpoint } from '@/composables/useBreakpoint'

// 手机端（<768）：页签横滑、加大点按区，与「小程序设置」同一口径。
const { isPhone } = useBreakpoint()

// 页签写进 URL（?tab=dashboard）：
// ① 旧路由 /platform/industry-packs、/platform/industry-dashboard 重定向进来时落到对应页签；
// ② 运营之间照着发链接，打开就是那一页，不必再手点一次页签。
const TABS = ['packs', 'dashboard'] as const
type TabName = (typeof TABS)[number]

const TABS_META: { name: TabName; label: string }[] = [
  { name: 'packs', label: '行业包' },
  { name: 'dashboard', label: '行业看板' },
]

const route = useRoute()
const router = useRouter()

function fromQuery(): TabName {
  const q = String(route.query.tab || '')
  return (TABS as readonly string[]).includes(q) ? (q as TabName) : TABS[0]
}

const tab = ref<TabName>(fromQuery())

function syncQuery() {
  router.replace({ query: { ...route.query, tab: tab.value } })
}
</script>

<style scoped>
/* 与小程序设置页同款：整体出血到内容区边缘，页签栏吸顶，el-tabs 原生 header 隐藏，
   页签由自有 .tabs-bar 渲染。两个内嵌页各自带 el-card，这里不设 max-width。 */
.industry-hub {
  margin: -16px;
  padding: 0 16px 16px;
}
.industry-hub :deep(.el-tabs__content) {
  padding: 0;
}
.hidden-header :deep(.el-tabs__header) {
  display: none;
}
.tabs-bar {
  position: sticky;
  top: -16px;
  z-index: 10;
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
  background: none;
  border: none;
  cursor: pointer;
  padding: 12px 0;
  font-size: 14px;
  color: #909399;
  position: relative;
}
.tab:hover {
  color: #606266;
}
.tab.active {
  color: #1a8cff;
  font-weight: 500;
}
.tab.active::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: #1a8cff;
}
.phone-mode .tabs-bar .tabs {
  gap: 20px;
  overflow-x: auto;
  scrollbar-width: none;
}
.phone-mode .tab {
  flex: none;
  white-space: nowrap;
  padding: 10px 4px;
  font-size: 13px;
}
</style>
