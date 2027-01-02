<template>
  <div class="mp-settings" :class="{ 'phone-mode': isPhone }">
    <!-- 自有的标签页切换栏：① 复用 el-tabs 的页签切换 / lazy 挂载能力，但隐藏其原生
         header（hidden-header），改用这里的 .tabs-bar 渲染页签，方便把「保存本页 /
         重新加载」按钮放在同一行最右侧；
         ② .tabs-bar 在页面滚动时固定顶部（sticky），管理员翻阅 12 张风格卡时仍能随时点
         页签或右侧按钮，不必滚回顶部。tab 同时驱动 el-tabs 的 v-model 与这里的选中态。 -->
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
      <!-- 可写页签共用「保存本页 / 重新加载」：操作哪个页就驱动哪个内嵌子组件的
           load/save（见脚本里的 activeRef），保存文案不再随页签漂移。
           「我的行业包」只读，不渲染保存按钮，但重新加载仍共用。
           自定义字段页的保存只提交当前范围的字段值，字段定义仍由页内按钮操作。
           缓存刷新不再常驻成第三个技术按钮，改在保存成功后以状态条出现。 -->
      <div class="tab-actions">
        <span v-if="pageDirty" class="save-dirty">有未保存的修改</span>
        <el-button
          v-if="tab !== 'industry-pack'"
          type="primary"
          :loading="activeSaving"
          :disabled="activeDisabled"
          :title="saveTitle"
          @click="onSaveActive"
        >{{ saveLabel }}</el-button>
        <el-button :icon="Refresh" :loading="activeLoading" @click="onReloadActive">重新加载</el-button>
      </div>
    </div>

    <!-- 保存成功后的生效入口：缓存刷新只在需要让访客立刻看到时出现，
         与「保存本页」分开，避免三个技术按钮常驻让人分不清各自管什么。 -->
    <div v-if="savedNotice" class="save-status">
      <span>本页已保存</span>
      <el-button link type="primary" :loading="refreshingCache" @click="onRefreshCache">让访客立即看到</el-button>
    </div>

    <!-- 手机端 7 个页签横滑，给一条明确提示，避免右侧页签被误以为不存在。 -->
    <p v-if="isPhone" class="phone-tabs-hint">左右滑动切换页签</p>

    <el-tabs v-model="tab" class="hidden-header" @tab-change="syncQuery">
      <el-tab-pane label="访客先看到谁" name="entry" lazy>
        <p class="tab-intro">决定访客直接打开小程序（不带二维码参数）时先看到企业门户页，还是某位员工的名片；员工码与企业码不受影响。</p>
        <MpEntry ref="entryRef" embedded />
      </el-tab-pane>
      <!-- 企业门户页：门面形象 → 访客留资 → 员工名片墙按访客第一眼顺序排，
           员工「我的」页首屏与平台门户企业卡片低频，收进页末「其他展示位置」折叠区。 -->
      <el-tab-pane label="企业门户页" name="org-identity" lazy>
        <p class="tab-intro">决定企业门户页的门面形象、访客留资由谁承接与是否展示员工名片墙；员工「我的」页首屏与平台门户企业卡片在页末展开。</p>
        <MpOrgIdentity ref="orgIdentityRef" embedded />
      </el-tab-pane>
      <!-- 两页按用户心智切分（2026-12-28 收敛重复配置，信息架构收口第 4–5 项再细化）：
           「内容与展示」= 放什么、显示哪些、怎么排（HomeLayout：三组折叠）；
           「外观风格」= 长什么样（MpTheme：风格与配色含顶部浓度 / 变体 / 背景 / LOGO / 封面图名称）。
           只有一处能改的字段不再跨页重复出现：6 个展示信息开关只在内容页，
           整页背景、名片 LOGO 与封面图名称只在外观页，员工自助开关在「员工管理」页。 -->
      <el-tab-pane label="内容与展示" name="appearance" lazy>
        <p class="tab-intro">决定小程序展示哪些内容、怎么排：按「板块与顺序 → 名片与简介 → 业绩与细节」三组配置。</p>
        <HomeLayout ref="appearanceRef" embedded />
      </el-tab-pane>
      <!-- 外观页独立成第三个页签，不塞进「内容与展示」里：视觉属性归于一处，
           先定风格与配色（含顶部主色浓度），再定变体与背景，最后调名片 LOGO 与封面图名称。 -->
      <el-tab-pane label="外观风格" name="theme" lazy>
        <p class="tab-intro">决定小程序长什么样：整体风格、品牌配色与顶部浓度、模块变体、背景、名片 LOGO 与封面图名称。企业统一的风格与配色同时作用于员工名片页与企业门户页；其余项与员工个人自选样式只对员工名片页生效，不改变企业门户页。</p>
        <MpTheme ref="themeRef" embedded />
      </el-tab-pane>
      <!-- 对外物料：员工「生成海报」的版式 / 配色 / 元素 / 尺寸，以及微信转发缩略图与聊天标题。
           员工默认跟随、可自定义后恢复跟随；个人标语、位置与日期样式仍归员工自己。
           两块各自保存不同维度（海报模板接口 / home-layout 的分享两项），互不覆盖。 -->
      <el-tab-pane label="对外物料" name="poster" lazy>
        <p class="tab-intro">决定对外分享与传播物料：员工「生成海报」的默认版式，以及转发到微信时的缩略图与聊天标题；员工可自行调整海报后一键恢复跟随企业。</p>
        <PosterTemplate ref="posterRef" embedded />
        <ShareMaterials ref="shareRef" embedded />
      </el-tab-pane>
      <!-- 我的行业包从独立菜单并进来：它是开通时套用的只读预设与历史，
           不是可编辑的小程序配置。页面只认当前企业，不按登录身份分流。 -->
      <el-tab-pane label="我的行业包" name="industry-pack" lazy>
        <p class="tab-intro">开通行业包时套用的外观、内容与海报预设及历次应用记录，只读；不改变当前已保存的设置。</p>
        <MyIndustryPack ref="packRef" embedded />
      </el-tab-pane>
      <!-- 自定义字段原是企业内容下的独立菜单，低频且不属于「写内容」主流程，
           并入这里作为第五页签；原路径重定向到 ?tab=custom-fields。 -->
      <el-tab-pane label="自定义字段" name="custom-fields" lazy>
        <p class="tab-intro">定义名片「补充信息」里的企业专属字段并填写内容；留空不展示，行业包升级不会覆盖已填的值。</p>
        <CustomFields ref="fieldsRef" embedded />
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Refresh } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { refreshPublicCache } from '@/api/settings'
import { useBreakpoint } from '@/composables/useBreakpoint'
import MpEntry from './MpEntry.vue'
import HomeLayout from './HomeLayout.vue'
import MpTheme from './MpTheme.vue'
import PosterTemplate from './PosterTemplate.vue'
import ShareMaterials from './ShareMaterials.vue'
import MyIndustryPack from './MyIndustryPack.vue'
import CustomFields from './CustomFields.vue'
import MpOrgIdentity from './MpOrgIdentity.vue'

// 小程序端「访客第一眼」的三件事 + 三项低频配置：
//   ① 入口：扫体验版二维码 / 直接打开（裸启动）时，先看到企业门户页还是某位员工的名片；
//   ② 企业门户页：门面形象、访客留资承接方、员工名片墙，以及收在折叠区的
//      员工「我的」页首屏副标题与平台门户企业卡片展示三项；
//   ③ 内容与展示：名片首页的板块顺序、显示内容与档位，收成三个折叠组；
//   ④ 外观风格：整套内置风格模板（整体风格 + 品牌配色与顶部浓度）、模块变体、
//      两处背景、名片 LOGO 与封面图名称；
//   ⑤ 对外物料：员工海报模板 + 微信转发缩略图与聊天标题；
//   ⑥ 我的行业包（只读）/ 自定义字段。
// 各页保存各自维度的子集（/admin/home-layout 指针语义与海报模板接口互不覆盖），所以是页签
// 而不是一个表单；我的行业包只读，不提供保存按钮；自定义字段只提交当前范围的字段值。
// 菜单只留「小程序设置」一项——客户配的是「我的小程序长什么样」与这两项低频配置，
// 不该由他去猜「首页布局」「自定义字段」其实也是小程序的事。

const TABS = ['entry', 'appearance', 'theme', 'poster', 'org-identity', 'industry-pack', 'custom-fields'] as const
type TabName = (typeof TABS)[number]

const TABS_META: { name: TabName; label: string }[] = [
  { name: 'entry', label: '访客先看到谁' },
  { name: 'appearance', label: '内容与展示' },
  { name: 'theme', label: '外观风格' },
  { name: 'poster', label: '对外物料' },
  { name: 'org-identity', label: '企业门户页' },
  { name: 'industry-pack', label: '我的行业包' },
  { name: 'custom-fields', label: '自定义字段' },
]

const route = useRoute()
const router = useRouter()
// 手机端（<768）：页签栏横滑、操作按钮另起一行均分，避免 7 个页签 + 3 个按钮挤出屏幕。
const { isPhone } = useBreakpoint()

// 页签写进 URL（?tab=appearance）：
// ① 旧路由 /content/home-layout、/content/mp-entry、/content/my-industry-pack 与
//    /content/custom-fields 重定向进来时能落到对应页签；
// ② 同事之间照文档说的「小程序设置 → 内容与展示 / 外观风格」发链接，打开就是那一页。
// 作用域由后端按「当前企业」决定（企业管理员本企业、平台超管按 ?companyId=），
// 前端不按登录身份隐藏页签。
function fromQuery(): TabName {
  const q = String(route.query.tab || '')
  const allowed = TABS_META.map((t) => t.name)
  return allowed.includes(q as TabName) ? (q as TabName) : TABS[0]
}

const tab = ref<TabName>(fromQuery())

function syncQuery() {
  router.replace({ query: { ...route.query, tab: tab.value } })
}

// 各页签的内嵌子组件都通过 ref 暴露 load / save（及 loading / saving 等），
// 父组件用 ref 调它们来驱动切换栏右侧共用的「保存 / 重新加载」按钮。
const entryRef = ref<InstanceType<typeof MpEntry> | null>(null)
const appearanceRef = ref<InstanceType<typeof HomeLayout> | null>(null)
const themeRef = ref<InstanceType<typeof MpTheme> | null>(null)
const posterRef = ref<InstanceType<typeof PosterTemplate> | null>(null)
const shareRef = ref<InstanceType<typeof ShareMaterials> | null>(null)
const packRef = ref<InstanceType<typeof MyIndustryPack> | null>(null)
const fieldsRef = ref<InstanceType<typeof CustomFields> | null>(null)
const orgIdentityRef = ref<InstanceType<typeof MpOrgIdentity> | null>(null)

// 当前激活页签对应的子组件实例：切换栏按钮只操作「当前页」，与是否首次激活无关。
const activeRef = computed(() => {
  if (tab.value === 'entry') return entryRef.value
  if (tab.value === 'appearance') return appearanceRef.value
  if (tab.value === 'theme') return themeRef.value
  if (tab.value === 'poster') return posterRef.value
  if (tab.value === 'org-identity') return orgIdentityRef.value
  if (tab.value === 'custom-fields') return fieldsRef.value
  return packRef.value
})
const activeLoading = computed(() =>
  tab.value === 'poster'
    ? ((posterRef.value as any)?.loading ?? false) || ((shareRef.value as any)?.loading ?? false)
    : ((activeRef.value as any)?.loading ?? false)
)
const activeSaving = computed(() =>
  tab.value === 'poster'
    ? ((posterRef.value as any)?.saving ?? false) || ((shareRef.value as any)?.saving ?? false)
    : ((activeRef.value as any)?.saving ?? false)
)
// 禁用态按页签不同：入口页看 canSave（未选员工则禁用），风格页看模板是否拉回，
// 样式页始终可保存。
const activeDisabled = computed(() => {
  // 只读页没有保存按钮（模板里 v-if 隐藏），这里只防误调，不拿禁用按钮糊弄用户。
  if (tab.value === 'industry-pack') return true
  // 自定义字段页：员工范围未选人时没有可保存的对象。
  if (tab.value === 'custom-fields') return !((fieldsRef.value as any)?.canSave ?? true)
  if (tab.value === 'entry') return !((entryRef.value as any)?.canSave ?? true)
  if (tab.value === 'theme') return ((themeRef.value as any)?.templates?.length ?? 0) === 0
  // 「对外物料」页：海报模板与对外分享任一拉取失败就禁用保存，避免把默认值写回覆盖已有配置。
  if (tab.value === 'poster') {
    return !((posterRef.value as any)?.canSave ?? true) || !((shareRef.value as any)?.canSave ?? true)
  }
  // 「企业门户页」：与公司信息共用 /admin/company-info，首次拉取失败时禁止保存，
  // 以免表单停在空值上覆盖企业全称 / LOGO / 地址等其它字段。
  if (tab.value === 'org-identity') return !((orgIdentityRef.value as any)?.canSave ?? true)
  // 「内容与展示」页：该页 save() 是全量提交，首次拉取失败时表单停在各字段的
  // 初始默认值上，此时保存会把企业已配好的板块顺序等覆盖成默认值。
  // 故未成功加载过就禁用保存；HomeLayout 内部同样有守卫，这里是让禁用态看得见。
  return !((appearanceRef.value as any)?.canSave ?? true)
})
// 可写页签里会做脏检查的四页：「内容与展示」（HomeLayout）、「对外物料」
// （PosterTemplate + ShareMaterials）、「企业门户页」（MpOrgIdentity），各自暴露 dirty。
// 有未保存修改时保存按钮旁给出提示，切页签 / 离开页面先确认，避免配了半天切走就丢。
const pageDirty = computed(
  () =>
    (tab.value === 'appearance' && (appearanceRef.value as any)?.dirty === true) ||
    (tab.value === 'poster' &&
      ((posterRef.value as any)?.dirty === true || (shareRef.value as any)?.dirty === true)) ||
    (tab.value === 'org-identity' && (orgIdentityRef.value as any)?.dirty === true)
)
async function confirmDiscard(): Promise<boolean> {
  try {
    await ElMessageBox.confirm(
      '当前页有未保存的修改，离开后这些修改会丢失，确定继续？',
      '提示',
      { type: 'warning', confirmButtonText: '丢弃修改', cancelButtonText: '留下继续编辑' }
    )
    return true
  } catch {
    return false
  }
}
async function switchTab(name: TabName) {
  if (name === tab.value) return
  if (pageDirty.value && !(await confirmDiscard())) return
  savedNotice.value = false
  tab.value = name
  syncQuery()
}
watch(pageDirty, (dirty) => {
  if (dirty) savedNotice.value = false
})
// 离开本路由（切侧边菜单 / 关标签页）时同样先确认：用全局 beforeEach 注册并在卸载时
// 注销，而不是 onBeforeRouteLeave——后者要求组件在 RouterView 内，单测直接挂载时
// 会刷警告，且行为等价。
let removeLeaveGuard: (() => void) | null = null
onMounted(() => {
  removeLeaveGuard = router.beforeEach(async (to, from) => {
    // 只拦「真正离开本页」：页签切换只改 query（path 不变），不该再弹一次确认
    if (from.path !== route.path || to.path === from.path) return true
    if (!pageDirty.value) return true
    return confirmDiscard()
  })
})
onBeforeUnmount(() => {
  if (removeLeaveGuard) removeLeaveGuard()
  removeLeaveGuard = null
})
// 所有可写页签统一「保存本页」：保存作用域都只作用于当前页签，
// 不再让文案随页签漂移（此前风格页叫「保存风格」、其余叫「保存」）。
const saveLabel = '保存本页'
// 保存成功后的生效状态条：切页签 / 重新加载 / 再次编辑时自动收起。
const savedNotice = ref(false)
// 仅风格页与自定义字段页额外补充保存范围说明。
const saveTitle = computed(() =>
  tab.value === 'theme'
    ? '仅提交外观相关设置（风格 / 配色与顶部浓度 / 变体 / 背景 / 名片 LOGO / 封面图名称），不改动板块顺序、显示内容与详情页时间显示。'
    : tab.value === 'poster'
      ? '提交本页的海报模板与对外分享设置，不改动名片页风格与展示内容。'
      : tab.value === 'custom-fields'
        ? '只提交当前范围的字段值；新增 / 编辑字段定义请用页内按钮。'
        : pageDirty.value
          ? '提交本页设置（当前有未保存的修改）'
          : ''
)
function onReloadActive() {
  savedNotice.value = false
  ;(activeRef.value as any)?.load?.()
  if (tab.value === 'poster') (shareRef.value as any)?.load?.()
}
async function onSaveActive() {
  // 行业包页只读：保存按钮在模板里不渲染，这里再挡一层，避免将来别处误调用。
  if (tab.value === 'industry-pack') return
  const active = activeRef.value as any
  await active?.save?.()
  // 「对外物料」页的两块保存各自只提交自己的维度，互不完全覆盖。
  if (tab.value === 'poster') await (shareRef.value as any)?.save?.()
  savedNotice.value = true
  // 外观保存成功后，「内容与展示」页的 LOGO 预览要换成新风格的姿态：它按当前风格
  // 渲染（标准/浅墨贴右边缘、暖色换到姓名下方、青色落在头像左侧）。只重读风格本身，
  // 不重载那一页的表单，客户在那边未保存的编辑不会被冲掉。
  // 反向：在「内容与展示」保存了展示信息 / 海报卡片显隐后，外观页的只读预览也要跟着换；
  // lazy 页签若此前已挂载过，切回来不会重跑 load()，不刷就会停在旧静态封面 / 旧显隐。
  if (tab.value === 'theme') await (appearanceRef.value as any)?.refreshStyle?.()
  if (tab.value === 'appearance') await (themeRef.value as any)?.refreshReadOnly?.()
}

// 刷新公开接口缓存（与系统设置页「立即刷新缓存」同一接口）：
// 后端把 public_cache_version 原子 +1，端上换 ?cv=N 缓存键绕过 CDN / 反代旧副本。
// 独立 ref 防连点（连点会把版本号刷飞）；不碰任何页签表单，也不进 save()，
// 所以当前页有未保存的编辑时，点它不会顺手把草稿提交上去。
const refreshingCache = ref(false)
async function onRefreshCache() {
  if (refreshingCache.value) return
  refreshingCache.value = true
  try {
    const r = await refreshPublicCache()
    if (r && r.code === 0) {
      ElMessage.success('已刷新缓存，访客下次进入小程序即可看到最新内容')
    } else {
      ElMessage.error((r && r.msg) || '刷新失败，请重试')
    }
  } catch {
    // 拦截器已弹错误提示
  } finally {
    refreshingCache.value = false
  }
}
</script>

<style scoped>
/* 不设 max-width：这页和其他内容页一样撑满内容区（早期写死 960px 会让卡片在
   宽屏下缩在左边、右边一大片空白）。
   el-tabs 的 .el-tabs__content 自带 15px padding，会把卡片左右各缩进一格，
   与页面上其他卡片对不齐——这里清掉，只在页签与卡片之间留间距。 */
/* 整体出血到 .admin-main 的 padding 边缘（抵消其 16px padding），让本页紧贴内容区最顶端，
   这样 .tabs-bar 静止时直接贴到顶栏底边。吸顶位置再由 .tabs-bar 的 top:-16px 补偿
   .admin-main 的 padding-top（sticky 的 top 参照是滚动容器「内容区上沿」，比顶栏低 16px），
   确保滚动吸顶时白底也紧贴顶栏底边、上方不留空隙。内部只补左右 / 底部 16px（顶部不给），
   内容与后台其它页面对齐、又不把吸顶栏往下挤。 */
.mp-settings {
  --tabs-bar-h: 45px;
  margin: -16px;
  padding: 0 16px 16px;
}
/* el-tabs__content 自带 overflow:hidden，会夹住风格模板页 .preview-pane 的 sticky；
   放开后吸顶才能相对真正滚动的 .admin-main 生效（与 MpTheme 卡片放开配套）。 */
.mp-settings :deep(.el-tabs__content) {
  padding: 0;
  overflow: visible;
}
/* 原生 el-tabs 的 header 隐藏：页签由上面的 .tabs-bar 渲染，避免两套页签并存。 */
.hidden-header :deep(.el-tabs__header) {
  display: none;
}
/* 自有的标签页切换栏：滚动时固定顶部（sticky），按钮与页签在同一行、一起固定。
   白底 + z-index 保证内容滚到下方时被遮住而不是透出来。flex 让页签占满左侧、
   操作按钮推到最右（.tab-actions 用 margin-left:auto）。 */
.tabs-bar {
  position: sticky;
  /* 抵消 .admin-main 的 16px padding-top：sticky 的 top 参照是滚动容器「内容区上沿」
     （比顶栏低 16px），top:0 会让吸顶位比顶栏底边低一截、上方留空隙；
     top 取 -16px 正好补回，吸顶时白底直接贴到顶栏底边。
     再配合 .mp-settings 出血，静止（未滚动）时也贴顶。 */
  top: -16px;
  z-index: 10;
  min-height: var(--tabs-bar-h, 45px);
  display: flex;
  /* stretch 让 .tab 撑满整条栏高，这样 .tab.active::after 的 bottom:0 才能贴到
     栏的底边框（而不是悬浮在文字下方），且三种页签下栏高一致。 */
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
  /* 上下对称留白：文字在页签里垂直居中，上沿与栏顶、下沿（含 2px 蓝下划线）与栏底等距，
     不再像旧版那样只在下方堆 12px 而上方紧贴。 */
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
/* 页签导语：紧贴切换栏下方一行灰字，先讲清这一页管什么，再进卡片。
   与页签同宽、不另起卡片，避免看起来像又一张表单。 */
.tab-intro {
  margin: 0 0 10px;
  font-size: 12.5px;
  line-height: 1.6;
  color: #909399;
}
.tab-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  padding-left: 16px;
}
.save-dirty {
  padding: 1px 8px;
  border-radius: 10px;
  background: #fdf6ec;
  border: 1px solid #f3d19e;
  color: #b88230;
  font-size: 12px;
  line-height: 1.6;
  white-space: nowrap;
}
/* 保存成功后的生效状态条：紧贴吸顶栏下方，不抢表单空间 */
.save-status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: -4px 0 10px;
  padding: 6px 12px;
  border-radius: 6px;
  background: #f0f9eb;
  border: 1px solid #e1f3d8;
  color: #67a84b;
  font-size: 12px;
  line-height: 1.5;
}
/* 手机端页签栏改两行：7 个页签 + 2 个操作按钮同排时，375px 屏上按钮会被挤出可视区。
   页签独占一行横向滑动（.phone-mode .tabs 见 responsive.css），按钮另起一行等宽均分，
   两行都完整可点，吸顶行为不变。 */
.phone-mode .tabs-bar {
  flex-wrap: wrap;
  gap: 8px 0;
}
.phone-mode .tabs {
  gap: 20px;
  width: 100%;
}
.phone-mode .tab-actions {
  width: 100%;
  justify-content: flex-start;
  flex-wrap: wrap;
  margin-left: 0;
  padding-left: 0;
}
.phone-mode .tab-actions .el-button {
  flex: 1 1 96px;
  margin-left: 0;
  min-height: 34px;
}
.phone-mode .save-dirty {
  width: 100%;
}
.phone-tabs-hint {
  margin: -4px 0 10px;
  font-size: 11px;
  color: #909399;
}
</style>
