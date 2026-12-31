<!-- 全局快捷跳转（⌘/Ctrl + K）：把侧栏菜单按权限原样投影成可搜索列表，
     不另维护一份路由表——权限漂移 / 菜单增删都会自动同步，企业管理员永远搜不到平台管理项。
     纯原生 DOM 实现：不依赖 el-dialog / router，便于单测直接驱动键盘与输入。 -->
<template>
  <div v-if="show" class="cmd-overlay" @click.self="close">
    <div class="cmd-dialog" role="dialog" aria-modal="true" aria-label="快捷跳转">
      <div class="cmd-search">
        <span class="cmd-search-icon" aria-hidden="true">⌕</span>
        <input
          ref="inputRef"
          v-model="query"
          class="cmd-input"
          type="text"
          aria-label="搜索菜单"
          placeholder="搜索菜单或功能，如：线索 / 统计 / 存储 / 通知"
        />
        <kbd class="cmd-esc">Esc</kbd>
      </div>
      <div class="cmd-list" role="listbox" aria-label="跳转结果">
        <template v-for="g in filteredGroups" :key="g.group">
          <div class="cmd-group">{{ g.group }}</div>
          <div
            v-for="item in g.items"
            :key="item.path"
            class="cmd-item"
            :class="{ active: item.path === currentActive?.path }"
            role="option"
            :aria-selected="item.path === currentActive?.path"
            @click="select(item.path)"
            @mouseenter="hoverIndex = flatIndex(item.path)"
          >
            <div class="cmd-item-main">
              <span class="cmd-item-title">{{ item.title }}</span>
              <span v-if="item.desc" class="cmd-item-desc">{{ item.desc }}</span>
            </div>
            <span v-if="item.path === activePath" class="cmd-item-current">当前页</span>
            <span v-else class="cmd-item-arrow">↵</span>
          </div>
        </template>
        <div v-if="!filteredGroups.length" class="cmd-empty">没有匹配的菜单，换个关键词试试</div>
      </div>
      <div class="cmd-foot">↑↓ 选择 · Enter 打开 · Esc 关闭</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { MENU_GUIDES } from '@/utils/storageGuides'

type MenuItem = { path: string; title: string; desc: string }
type MenuGroup = { group: string; items: MenuItem[] }

const props = defineProps<{
  /** 与侧栏同一份 menuGroups（已按权限 / 内容安全总闸过滤） */
  groups: { group: string; items: { path: string; title: string }[] }[]
  activePath: string
}>()
const emit = defineEmits<{ navigate: [path: string] }>()

// 常见业务词 → 菜单关键词：管理员常搜「留资」「CDN」「企微」而不是菜单正式名。
// 只用于扩充匹配文本，不改变菜单显示名，避免搜索结果与侧栏对不上。
const ALIASES: Record<string, string> = {
  '/apply/open': '开通 申请 审核 注册',
  '/apply/modify': '修改 审核 资料',
  '/employees': '员工 成员 账号 编号',
  '/wechat-bindings': '绑定 微信 openid 解绑',
  '/content-sec': '内容安全 违规 图片 下架 送检',
  '/stats': '统计 数据 趋势 访问 员工排名',
  '/leads': '线索 留资 访客 跟进 导出',
  '/lead-funnel': '线索 转化 漏斗 留资 成交 看板 渠道',
  '/content/company-info': '公司信息 LOGO 电话 地址',
  '/content/company-profile': '公司简介 视频 封面 简介',
  '/content/categories': '业绩分类 图标 排序',
  '/content/projects': '项目案例 图集 精选',
  '/content/services': '业务服务 图标',
  '/content/mp-settings': '小程序设置 外观 背景 风格 行业包 自定义字段 留资入口',
  '/content/notify': '消息通知 企微 钉钉 飞书 机器人 定向提醒',
  '/platform/overview': '运营看板 跨企业 活跃度 线索 成交 到期 续费 客户成功',
  '/companies': '企业管理 租户 客户 席位 到期',
  '/platform/company-registers': '企业注册审核 自助开通',
  '/platform/industry': '行业运营 行业包 看板',
  '/platform/storage-profiles': '存储与分发 文件 CDN 刷新 迁移 对象存储 域名',
  '/platform/backup': '备份与恢复 数据库 下载',
  '/platform/settings': '系统设置 参数 品牌 开关',
  '/platform/accounts': '账号管理 超管 密码',
  '/platform/audit-logs': '操作日志 审计 登录失败',
}

const allGroups = computed<MenuGroup[]>(() =>
  props.groups.map((g) => ({
    group: g.group,
    items: g.items.map((m) => ({
      path: m.path,
      title: m.title,
      desc: MENU_GUIDES[m.path]?.desc || '',
    })),
  }))
)

const show = ref(false)
const query = ref('')
const hoverIndex = ref(-1)
const inputRef = ref<HTMLInputElement | null>(null)

const flat = computed(() => allGroups.value.flatMap((g) => g.items))
const filteredGroups = computed<MenuGroup[]>(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return allGroups.value
  return allGroups.value
    .map((g) => ({
      group: g.group,
      items: g.items.filter((m) =>
        `${m.title} ${g.group} ${m.desc} ${m.path} ${ALIASES[m.path] || ''}`.toLowerCase().includes(q)
      ),
    }))
    .filter((g) => g.items.length > 0)
})

// 未悬停时默认落在当前页（或第一项），避免一打开焦点悬空、按 Enter 没反应。
const currentActive = computed(() => {
  const list = flat.value
  if (!list.length) return null
  if (hoverIndex.value >= 0 && hoverIndex.value < list.length) return list[hoverIndex.value]
  const idx = list.findIndex((m) => m.path === props.activePath)
  return list[idx >= 0 ? idx : 0]
})

function flatIndex(path: string): number {
  return flat.value.findIndex((m) => m.path === path)
}

function close() {
  show.value = false
  query.value = ''
  hoverIndex.value = -1
}

function open() {
  show.value = true
  query.value = ''
  hoverIndex.value = -1
  nextTick(() => inputRef.value?.focus())
}

function select(path: string) {
  emit('navigate', path)
  close()
}

// 全部快捷键统一挂在 window：面板聚焦在输入框时、或焦点意外落到页面上时行为一致。
function onGlobalKeydown(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    if (show.value) close()
    else open()
    return
  }
  if (!show.value) return
  if (e.key === 'Escape') {
    e.preventDefault()
    close()
    return
  }
  const list = filteredGroups.value.flatMap((g) => g.items)
  if (!list.length) return
  const currentPath = currentActive.value?.path
  const idx = list.findIndex((m) => m.path === currentPath)
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    hoverIndex.value = flatIndex(list[(idx + 1) % list.length].path)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    hoverIndex.value = flatIndex(list[(idx - 1 + list.length) % list.length].path)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const target = currentActive.value || list[0]
    if (target) select(target.path)
  }
}

watch(query, () => {
  hoverIndex.value = -1
})

onMounted(() => window.addEventListener('keydown', onGlobalKeydown))
onUnmounted(() => window.removeEventListener('keydown', onGlobalKeydown))
defineExpose({ open, close })
</script>

<style scoped>
.cmd-overlay {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding-top: 12vh;
  background: rgba(15, 23, 42, 0.45);
}
.cmd-dialog {
  width: min(560px, calc(100vw - 32px));
  max-height: 68vh;
  display: flex;
  flex-direction: column;
  background: #fff;
  border-radius: 10px;
  box-shadow: 0 18px 48px rgba(15, 23, 42, 0.24);
  overflow: hidden;
}
.cmd-search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid #ebeef5;
}
.cmd-search-icon {
  font-size: 20px;
  color: #909399;
  line-height: 1;
}
.cmd-input {
  flex: 1;
  border: 0;
  outline: 0;
  font-size: 15px;
  color: #303133;
  background: transparent;
}
.cmd-input::placeholder {
  color: #a8abb2;
}
.cmd-esc,
.cmd-kbd {
  font-size: 11px;
  font-family: inherit;
  color: #909399;
  background: #f5f7fa;
  border: 1px solid #e4e7ed;
  border-radius: 4px;
  padding: 2px 6px;
}
.cmd-list {
  overflow-y: auto;
  padding: 6px 0;
}
.cmd-group {
  padding: 8px 16px 4px;
  font-size: 12px;
  color: #909399;
  font-weight: 600;
}
.cmd-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 16px;
  cursor: pointer;
}
.cmd-item.active,
.cmd-item:hover {
  background: #ecf5ff;
}
.cmd-item-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.cmd-item-title {
  font-size: 14px;
  color: #303133;
}
.cmd-item-desc {
  font-size: 12px;
  color: #909399;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cmd-item-current {
  flex: none;
  font-size: 11px;
  color: #67c23a;
}
.cmd-item-arrow {
  flex: none;
  font-size: 12px;
  color: #c0c4cc;
}
.cmd-empty {
  padding: 26px 16px;
  text-align: center;
  color: #909399;
  font-size: 13px;
}
.cmd-foot {
  padding: 8px 16px;
  border-top: 1px solid #ebeef5;
  font-size: 11px;
  color: #a8abb2;
  text-align: right;
}
</style>
