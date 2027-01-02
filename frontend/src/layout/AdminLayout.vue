<template>
  <el-container class="admin-layout">
    <!-- 窄屏（<1200）侧栏抽屉遮罩：点遮罩或选菜单后自动收起 -->
    <div class="aside-backdrop" :class="{ show: asideOpen }" @click="asideOpen = false" />
    <el-aside :width="asideWidth" class="admin-aside" :class="{ open: asideOpen, collapsed: menuCollapsed }">
      <div class="brand">
        <img class="brand-logo" src="/logo.png" alt="微传名片" />
        <span v-if="!menuCollapsed" class="brand-name">{{ brandName }}</span>
      </div>
      <el-menu
        :default-active="activeMenu"
        :collapse="menuCollapsed"
        router
        class="admin-menu"
        background-color="#1f2d3d"
        text-color="#c0c4cc"
        active-text-color="#ffffff"
      >
        <template v-for="g in menuGroups" :key="g.group">
          <el-sub-menu :index="g.group">
            <template #title>
              <el-icon><component :is="g.icon" /></el-icon>
              <span>{{ g.group }}</span>
            </template>
            <!-- 菜单标签只用短名（侧栏很窄），悬停给出一句人话说明这个入口管什么 -->
            <el-menu-item v-for="m in g.items" :key="m.path" :index="m.path" :title="menuHint(m.path, m.title)">
              <span class="menu-label">{{ m.title }}</span>
              <!-- 访客线索未读红点（0098）：管理员不打开线索页也能看到有新线索。
                   数字由 store/leadUnread 轮询维护；0 时不渲染，避免侧栏多出一块空白。 -->
              <span
                v-if="m.path === '/leads' && leadUnread > 0"
                class="menu-dot"
                :aria-label="`${leadUnread} 条未读新线索`"
                :title="`${leadUnread} 条未读新线索`"
              >{{ leadUnread > 99 ? '99+' : leadUnread }}</span>
            </el-menu-item>
          </el-sub-menu>
        </template>
      </el-menu>
    </el-aside>

    <el-container>
      <el-header class="admin-header">
        <!-- 同一个按钮两种语义：桌面端收起/展开侧栏，窄屏开合抽屉。
             入口合一是为了不让用户找两个按钮，行为按 isDesktop 分流。 -->
        <el-button class="menu-toggle" text :aria-label="toggleLabel" :title="toggleLabel" @click="onToggleAside">
          <el-icon><component :is="toggleIcon" /></el-icon>
        </el-button>
        <!-- 顶栏不再重复当前页名：页面标题只有内容区的 h3 一处。
             左侧改成企业自己配的 LOGO（公司信息页里设），没设就整块不渲染——
             不要拿兼容占位图顶上去，那会让人以为企业已经上传了。 -->
        <img
          v-if="tenant.companyLogo"
          class="header-logo"
          :src="tenant.companyLogo"
          :alt="auth.companyName ? `${auth.companyName} LOGO` : '企业 LOGO'"
          @error="onLogoError"
        />
        <div class="header-right">
          <template v-if="!isPhone">
            <!-- 全局快捷跳转：菜单多了以后不必逐组展开找入口；⌘/Ctrl+K 同源 -->
            <el-button class="cmd-trigger" text :aria-label="cmdLabel" :title="cmdLabel" @click="openPalette">
              <el-icon><Search /></el-icon>
              <span class="cmd-trigger-text">快捷跳转</span>
              <kbd class="cmd-kbd">{{ cmdShortcut }}</kbd>
            </el-button>
            <!-- 平台超管：切换当前管理的企业（企业管理员没有这个选择器） -->
            <CompanyPicker v-if="auth.isPlatform" :model-value="tenant.currentId" />
            <span v-if="auth.companyName" class="header-company">
              <el-icon><OfficeBuilding /></el-icon>
              {{ auth.companyName }}
            </span>
            <span class="header-user">
              <el-icon><UserFilled /></el-icon>
              {{ auth.username || '管理员' }}
              <el-tag size="small" :type="auth.isPlatform ? 'warning' : 'info'" effect="plain">
                {{ auth.isPlatform ? '平台超管' : '企业管理员' }}
              </el-tag>
            </span>
            <el-button text @click="showPwd = true">
              <el-icon><Key /></el-icon> 修改密码
            </el-button>
            <el-button text type="danger" @click="onLogout">
              <el-icon><SwitchButton /></el-icon> 退出
            </el-button>
          </template>
          <el-dropdown v-else class="header-menu" @command="onCommand">
            <span class="header-avatar-trigger" aria-label="账户菜单">
              <el-avatar :size="32" class="header-avatar">{{ avatarText }}</el-avatar>
            </span>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item v-if="auth.companyName" disabled>{{ auth.companyName }}</el-dropdown-item>
                <!-- 手机端顶栏放不下选择器：收进下拉，点开弹窗选（与内联选择器同一组件） -->
                <el-dropdown-item v-if="auth.isPlatform" command="company">
                  <el-icon><OfficeBuilding /></el-icon>
                  {{ tenant.currentId ? '切换企业：' + tenant.currentName : '选择企业' }}
                </el-dropdown-item>
                <el-dropdown-item command="pwd">
                  <el-icon><Key /></el-icon> 修改密码
                </el-dropdown-item>
                <el-dropdown-item command="logout" divided>
                  <el-icon><SwitchButton /></el-icon> 退出登录
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </el-header>

      <el-main class="admin-main">
        <!--
          授权到期横幅（P0-3）只在「能处理它」的页面出现：
          企业管理员 → 公司信息（企业身份与账号资料所在页）；
          平台超管 → 企业管理（能直接改席位与到期时间）。
          其它页面不再常驻：同一句提醒挂在每个页面顶部，只会训练人无视它。

          两种视角仍由 buildLicenseBanner 折叠成一条：企业管理员看自己那份，
          平台超管看「哪些客户快到期」。同时存在时优先显示自己的（更紧急）。
        -->
        <el-alert
          v-if="licenseBanner && licenseBannerVisible && !licenseDismissed"
          class="license-banner"
          :type="licenseBanner.type"
          :closable="licenseBanner.closable"
          show-icon
          @close="dismissLicenseBanner"
        >
          <template #title>
            <span class="lic-title">{{ licenseBanner.title }}</span>
            <el-button
              v-if="licenseBanner.action === 'companies'"
              link
              type="primary"
              class="lic-action"
              @click="router.push('/companies')"
            >
              去企业管理 →
            </el-button>
          </template>
          <div class="lic-desc">{{ licenseBanner.desc }}</div>
          <ul v-if="licenseBanner.items.length" class="lic-list">
            <li v-for="it in licenseBanner.items" :key="it.id">
              <b>{{ it.name }}</b>
              <span>{{ it.text }}</span>
            </li>
          </ul>
        </el-alert>

        <!--
          提醒未送达引导（0099 / 第一百六十八轮）：订阅额度耗尽时后端落 todo_notify_failed_at，
          /admin/me 下发 todoNotifyFailed。PC 不能代微信授权，只能如实告知并指路小程序工作台
          「补充授权」，否则管理员在后台一直等不到订阅提醒还不知道原因。
        -->
        <el-alert
          v-if="auth.todoNotifyFailed && !todoFailedDismissed"
          class="todo-failed-banner"
          type="warning"
          show-icon
          :closable="true"
          @close="todoFailedDismissed = true"
        >
          <template #title>
            <span class="todo-failed-title">上次微信提醒未送达</span>
          </template>
          <div class="todo-failed-desc">
            订阅额度可能已用尽，请到小程序工作台点「补充授权」恢复提醒；未恢复前仍可在后台正常查看待办与线索。
          </div>
        </el-alert>

        <!--
          平台超管未选企业时的空态：企业内容 / 统计 / 审核 / 员工这些页面一次只能对着
          一家企业看和改。不拦的话后端会兜到 1 号企业（零数据的商用版里可能不存在）或
          直接按「全部企业」出数——前者是**改着 A 家写进 B 家**，后者是把几家数据混一起，
          两种都比「让你先选一家」糟。
        -->
        <div v-if="needPickCompany" class="pick-empty">
          <el-icon class="pick-icon"><OfficeBuilding /></el-icon>
          <p class="pick-title">
            {{ loadFailed ? '企业列表加载失败' : noCompany ? '还没有创建任何企业' : '请先选择要管理的企业' }}
          </p>
          <!-- 三档互斥，各自的出路不同：
               失败 → 重试（「有没有企业」还不知道，不能下结论）；
               确实没有 → 去建企业（选择器里是空列表，点开等于走进死路）；
               有企业没选 → 打开选择器。 -->
          <p v-if="loadFailed" class="pick-desc">
            没能取到企业列表（网络或服务异常）。这不代表系统里没有企业，稍后重试即可；
            也可以直接到
            <b>企业管理</b>
            查看。
          </p>
          <p v-else-if="noCompany" class="pick-desc">
            系统里还没有企业，所以这里没有可选的对象。先到
            <b>企业管理</b>
            创建一家企业（可同时给企业管理员开账号），再回来配置内容与小程序。
          </p>
          <p v-else class="pick-desc">
            当前是平台超管身份，可以管理所有企业。这个页面的内容与数据都归属于某一家企业，
            请先在
            <b>右上角选择企业</b>
            ，再查看或编辑。
          </p>
          <el-button type="primary" @click="onPickPrimary">
            {{ loadFailed ? '重试' : noCompany ? '去创建企业' : '选择企业' }}
          </el-button>
        </div>
        <router-view v-else v-slot="{ Component }">
          <!-- key 带上当前企业：切换企业必重建页面组件，让各页的 onMounted 重新取数。
               不重建的话页面仍是上一家的数据，而「保存」按钮却是活的——最坏的一种错。 -->
          <component :is="Component" :key="route.path + '#' + tenant.currentId" />
        </router-view>
      </el-main>
    </el-container>

    <ChangePasswordDialog v-model="showPwd" />

    <!-- 手机端 / 空态入口：与顶栏内联选择器共用 CompanyPicker -->
    <el-dialog v-model="pickerOpen" title="选择要管理的企业" width="420px" append-to-body>
      <CompanyPicker :model-value="tenant.currentId" @change="onPicked" />
      <template #footer>
        <span class="pick-tip">切换后当前页面会按所选企业重新加载。</span>
      </template>
    </el-dialog>
    <!-- 全局快捷跳转面板：与侧栏共用 menuGroups，权限 / 内容安全总闸自动同步 -->
    <CommandPalette
      ref="paletteRef"
      :groups="menuGroups"
      :active-path="route.path"
      @navigate="onPaletteNavigate"
    />
  </el-container>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { UserFilled, Key, SwitchButton, Document, Van, DataLine, OfficeBuilding, School, Menu, Fold, Expand, Search } from '@element-plus/icons-vue'
import { useAuthStore } from '@/store/auth'
import { useSettingsStore } from '@/store/settings'
import { useTenantStore } from '@/store/tenant'
import { isValidWhitelabelCode, savedLoginCompany } from '@/utils/loginBrand'
import { adminLogout, getMe } from '@/api/auth'
import { getLicense, type LicenseView } from '@/api/license'
import { buildLicenseBanner } from '@/utils/licenseBanner'
import ChangePasswordDialog from '@/components/ChangePasswordDialog.vue'
import CompanyPicker from '@/components/CompanyPicker.vue'
import CommandPalette from '@/components/CommandPalette.vue'
import { useBreakpoint } from '@/composables/useBreakpoint'
import { MENU_GUIDES } from '@/utils/storageGuides'
import { leadUnread, refreshLeadUnread, clearLeadUnread } from '@/store/leadUnread'

const auth = useAuthStore()
const settings = useSettingsStore()
const tenant = useTenantStore()
const route = useRoute()
const router = useRouter()
const showPwd = ref(false)
// 企业选择弹窗（手机端下拉入口 + 空态里的「选择企业」按钮共用）
const pickerOpen = ref(false)
// 窄屏抽屉：<1200 时侧栏离场为抽屉，由汉堡按钮/遮罩/路由切换控制开合
const asideOpen = ref(false)
// 手机端（<768）把顶栏右侧的公司名/用户名/改密/退出收进头像下拉，避免顶栏拥挤
const { isPhone, isDesktop } = useBreakpoint()

// 桌面端侧栏折叠：与窄屏抽屉是两套互不相干的机制。
// 同一个顶栏按钮按屏宽分流——桌面收起侧栏、窄屏开合抽屉，用户只记一个入口。
// 折叠是个人浏览偏好（不是租户数据），存 localStorage，刷新后保留；登出不清，
// 换人登录沿用同一个人的浏览习惯是合理的。
const ASIDE_COLLAPSED_KEY = 'admin_aside_collapsed'
const asideCollapsed = ref(localStorage.getItem(ASIDE_COLLAPSED_KEY) === '1')
const menuCollapsed = computed(() => isDesktop.value && asideCollapsed.value)
const asideWidth = computed(() => (menuCollapsed.value ? '64px' : '220px'))
const toggleIcon = computed(() =>
  !isDesktop.value ? Menu : asideCollapsed.value ? Expand : Fold
)
const toggleLabel = computed(() =>
  !isDesktop.value ? '菜单' : asideCollapsed.value ? '展开侧栏' : '收起侧栏'
)
function onToggleAside() {
  if (!isDesktop.value) {
    asideOpen.value = !asideOpen.value
    return
  }
  asideCollapsed.value = !asideCollapsed.value
  try {
    localStorage.setItem(ASIDE_COLLAPSED_KEY, asideCollapsed.value ? '1' : '0')
  } catch {
    // 隐私模式 / 存储被禁用：折叠仍在本会话生效，只是不记住
  }
}

const avatarText = computed(() => (auth.username || '管理员').charAt(0))

// 顶栏 LOGO 跟「当前管理的企业」走：企业管理员是本企业，平台超管是当前选中的那家。
// 加载放在 store（tenant.loadCompanyLogo），这里只负责触发与渲染失败兜底。
function onLogoError() {
  // 图挂了就收掉，别留一个破图图标占着顶栏；下次切企业/刷新会重新取
  tenant.companyLogo = ''
}
function refreshCompanyLogo() {
  void tenant.loadCompanyLogo()
}

// ── 授权到期横幅 ────────────────────────────────────────────────
// 数据来自 GET /api/admin/license（登录即可访问，不限定平台超管）。
// 与 /admin/me 分开取：授权信息需要能单独刷新（运营给客户续费后，客户刷新页面
// 就该看到天数变了），而 /me 是身份接口，混进去会让它越来越不敢动。
const licenseView = ref<LicenseView | null>(null)
const licenseBanner = computed(() => buildLicenseBanner(licenseView.value))
const licenseDismissed = ref(false)
// 提醒未送达横幅：本次会话可关掉；服务端状态由 true→false→true（再次耗尽额度）时重新弹出。
const todoFailedDismissed = ref(false)
watch(
  () => auth.todoNotifyFailed,
  (failed) => {
    if (failed) todoFailedDismissed.value = false
  }
)
// 显示范围按身份分：只在能处理授权的页面常驻提示，避免所有页面都顶着同一条信息。
// 数据仍在挂载时取一次，切到目标页时横幅直接可用，不必再等一次请求。
const LICENSE_BANNER_PATHS = {
  tenant: ['/content/company-info'],
  platform: ['/companies'],
}
const licenseBannerVisible = computed(() =>
  (auth.isPlatform ? LICENSE_BANNER_PATHS.platform : LICENSE_BANNER_PATHS.tenant).includes(route.path)
)
// 关闭状态按「内容指纹」记：同一份提示关过就不再弹，但内容变了
// （又跳了一档、又多了几家到期）必须重新弹出来——否则关一次就永久静音。
const LICENSE_DISMISS_KEY = 'license_banner_dismissed'

function dismissLicenseBanner() {
  licenseDismissed.value = true
  const key = licenseBanner.value?.key
  if (!key) return
  try {
    sessionStorage.setItem(LICENSE_DISMISS_KEY, key)
  } catch {
    // 隐私模式 / 存储被禁用：只影响「记住关闭」，不影响提醒本身
  }
}

async function loadLicense() {
  licenseView.value = await getLicense()
  const key = licenseBanner.value?.key
  let remembered = ''
  try {
    remembered = sessionStorage.getItem(LICENSE_DISMISS_KEY) || ''
  } catch {
    remembered = ''
  }
  licenseDismissed.value = !!key && remembered === key
}

// 身份 → 租户作用域同步。**必须放在 setup 而不是 onMounted**：子页面的 onMounted
// 先于父组件执行，它们一挂载就发请求；晚一步同步，首屏那几个请求就漏了 ?companyId=，
// 拿回的是「全部企业」或 1 号企业的数据（这正是本功能要消灭的静默串数据）。
tenant.syncIdentity(auth.isPlatform, auth.companyId)

// ── 访客线索未读红点（0098）────────────────────────────────────
// 侧栏「访客线索」上的数字 = 当前管理员未读新线索数。它挂在任何页面都看得见的外壳上：
// 进入 / 刷新 / 切企业 / 切回标签页 / 每 60 秒各查一次；打开线索页时 Leads.vue
// 标记已读并清零（clearLeadUnread），不等下一次轮询。
const LEAD_UNREAD_POLL_MS = 60000
let unreadTimer: ReturnType<typeof setInterval> | null = null

// 平台超管还没选企业时不查：此时后端按「全部企业」算，数字与当前视角对不上。
function canCheckLeadUnread(): boolean {
  return auth.loggedIn && !(auth.isPlatform && tenant.needPick)
}
function refreshUnread() {
  if (!canCheckLeadUnread()) {
    clearLeadUnread()
    return
  }
  void refreshLeadUnread()
}
function onUnreadVisibility() {
  if (document.visibilityState === 'visible') refreshUnread()
}

// 平台超管切企业：CompanyPicker 写 tenant.currentId，顶栏 LOGO 必须跟着换。
// 不 watch 的话会一直挂着上一家企业的图，而页面已是新企业的数据。
watch(
  () => tenant.currentId,
  () => {
    refreshCompanyLogo()
    refreshUnread()
  },
)

// 页面刷新后恢复身份：令牌在 httpOnly Cookie 中，JS 读不到 claims，
// 用 /api/admin/me 取回「平台超管 / 企业管理员」与当前企业（服务端为准，覆盖本地缓存）。
onMounted(async () => {
  // 品牌名等公开运行参数：先渲染本地缓存值，再静默刷新（失败回落内置默认）
  settings.load()
  // 授权到期：无论身份是否已 hydration 过都要取（登录后 profileLoaded 已为 true，
  // 只在 !profileLoaded 时才取的话，**刚登录进来那一次反而看不到提醒**）
  loadLicense()
  if (auth.loggedIn && !auth.profileLoaded) {
    try {
      const resp = await getMe()
      if (resp.code === 0 && resp.data) {
        auth.hydrate(resp.data)
        // 服务端为准再同步一次：localStorage 里的身份可能已过期（被改成企业管理员、
        // 或所属企业被换掉），而它决定要不要注入 companyId
        tenant.syncIdentity(resp.data.isPlatform, resp.data.companyId)
        if (resp.data.isPlatform) tenant.ensureLoaded().catch(() => {})
      }
    } catch {
      // 网络异常时保留本地缓存身份，不阻塞界面
    }
  }
  // 身份定下来后再取 LOGO：hydration 可能把「本地超管」改成「服务端企业管理员」，
  // 取早了会按错的租户拉图（后端对超管未选企业还会兜到 1 号企业）。
  refreshCompanyLogo()

  // 平台超管：预取企业候选，顶栏选择器点开即有内容
  if (auth.isPlatform) {
    tenant
      .ensureLoaded()
      .then(() => {
        // 零企业（新装且没勾「装载演示数据」）：登录后落在企业作用域页面只会看到
        // 「请先选择要管理的企业」，而列表是空的——用户不知道下一步该干什么。
        // 直接送到「企业管理」，那里有唯一的出路：新建企业。
        if (!tenant.companies.length && route.path !== '/companies') {
          router.replace('/companies')
        }
      })
      .catch(() => {})
  }

  // 线索未读红点：身份与租户作用域定下来后再查一次，之后按 60 秒轮询；
  // 切回标签页时补查一次（后台标签页的定时器可能被浏览器节流）。
  refreshUnread()
  unreadTimer = setInterval(refreshUnread, LEAD_UNREAD_POLL_MS)
  document.addEventListener('visibilitychange', onUnreadVisibility)
})

onBeforeUnmount(() => {
  if (unreadTimer) clearInterval(unreadTimer)
  unreadTimer = null
  document.removeEventListener('visibilitychange', onUnreadVisibility)
})

/**
 * 哪些页面「必须选定一家企业」。
 * 平台级页面（企业管理 / 系统设置 / 账号 / 操作日志 / CDN / 内容安全）不在其列——
 * 它们是跨企业的，选不选都能用。
 * `/` 是开通审核（ApplyOpen）的落地路径，同样属于企业数据，别忘了它。
 */
const COMPANY_SCOPED = [/^\/$/, /^\/content\//, /^\/apply\//, /^\/stats$/, /^\/leads$/, /^\/lead-funnel$/, /^\/employees$/]

const needPickCompany = computed(
  () => tenant.needPick && COMPANY_SCOPED.some((re) => re.test(route.path))
)

// 一家企业都没有（新装且没勾「装载演示数据」的典型状态）。与 needPick 分开：
// needPick 是「有多家可选但还没选」，这里是「根本没得选」，处理方式完全不同。
//
// ⚠️ 必须同时要求 loaded && !loading && !error：这是「确定的事实」才能下的结论。
// 之前只写了 `!loading && companies.length === 0`，于是刷新页面时第一帧
// （请求还没发出，loading 还是 false、companies 还是空的）就被判定成
// 「一家企业都没有」，先闪一下「还没有创建任何企业」，等请求回来才改口成
// 「请先选择要管理的企业」——用户看到的就是这个前后矛盾。
// 空数组既可能是「确实没有」，也可能是「还没查」，二者必须靠 loaded 区分。
const noCompany = computed(
  () =>
    auth.isPlatform &&
    tenant.loaded &&
    !tenant.loading &&
    !tenant.error &&
    tenant.companies.length === 0
)

// 拉取失败且一条候选都没有：这时「有没有企业」是未知的，既不能说「还没有创建」，
// 也不该把人送进一个空的选择器。单独一档，给「重试」。
// 注意必须带 companies.length === 0：失败时 store 会保留上一次的候选，
// 手里有可用列表就不该把整个页面变成错误态。
const loadFailed = computed(
  () => auth.isPlatform && tenant.error && tenant.companies.length === 0
)

function onPickPrimary() {
  if (loadFailed.value) {
    tenant.ensureLoaded(true).catch(() => {})
    return
  }
  if (noCompany.value) {
    router.push('/companies')
    return
  }
  pickerOpen.value = true
}

function onPicked() {
  pickerOpen.value = false
}

const allMenuGroups = [
  {
    group: '审核管理',
    icon: Van,
    items: [
      { path: '/apply/open', title: '开通审核' },
      { path: '/apply/modify', title: '修改审核' },
      { path: '/employees', title: '员工管理' },
      // 绑定管理：企业管理员要能解绑本企业员工，所以和「内容安全」一样
      // 放非 platformOnly 组；页内的「按 openid 反查」再单独按身份隐藏。
      { path: '/wechat-bindings', title: '绑定管理' },
      // 内容安全：图片违规记录与一键下架。企业管理员也要用（管自己企业的图），
      // 所以放在这个非 platformOnly 的组里，而不是「平台管理」。
      { path: '/content-sec', title: '内容安全' },
    ],
  },
  {
    group: '数据统计',
    icon: DataLine,
    items: [
      { path: '/stats', title: '名片统计' },
      { path: '/leads', title: '访客线索' },
      { path: '/lead-funnel', title: '线索转化' },
    ],
  },
  {
    group: '企业内容',
    icon: Document,
    items: [
      { path: '/content/company-info', title: '公司信息' },
      { path: '/content/company-profile', title: '公司简介' },
      { path: '/content/categories', title: '业绩分类' },
      { path: '/content/projects', title: '项目案例' },
      { path: '/content/services', title: '业务服务' },
      { path: '/content/honors', title: '资质荣誉' },
      // 小程序设置：访客第一眼看到什么、名片长什么样，合成一页五页签——
      // 访客先看到谁 / 名片页面样式 / 风格模板 / 我的行业包 / 自定义字段。
      // 前三者接口与保存各自独立；后两者低频，其中行业包只读。对客户是同一件事
      // 「我的小程序长什么样与低频字段」，不再拆出「自定义字段」一级菜单。
      { path: '/content/mp-settings', title: '小程序设置' },
      // 消息通知：两个页签收拢群机器人广播（企微 / 钉钉 / 飞书）与企微自建应用定向提醒
      { path: '/content/notify', title: '消息通知' },
    ],
  },
  {
    // 仅平台超级管理员可见：企业管理（开通/停用企业、企业管理员管理）
    // + 存储与分发（含文件存储 / CDN 分发 / 缓存刷新 / 迁移 / 绑定）
    group: '平台管理',
    icon: School,
    platformOnly: true,
    items: [
      // 运营看板：跨企业看区间活跃度 / 线索 / 授权到期 / 存储，续费与客户成功第一屏
      { path: '/platform/overview', title: '运营看板' },
      { path: '/companies', title: '企业管理' },
      // 企业注册审核：平台小程序访客自助注册的申请队列，紧跟企业管理（都管「企业从哪来」）
      { path: '/platform/company-registers', title: '企业注册审核' },
      // 行业运营：一个入口两个页签（行业包配置 / 行业看板数据），与「小程序设置」
      // 同款模式；两个旧路径保留为重定向，不单列菜单。紧跟「企业管理」放：
      // 选包发生在开通弹窗里，看包、看数据与开企业在同一处最省事。
      { path: '/platform/industry', title: '行业运营' },
      // 存储与分发：多套文件存储 / CDN 分发 + 绑定 + 一键迁移（平台超管专属）
      { path: '/platform/storage-profiles', title: '存储与分发' },
      // 备份与恢复：三件套是否齐全 / 多新鲜，可临时补一份并下载；紧挨主模块便于一起排查
      { path: '/platform/backup', title: '备份与恢复' },
      // 系统设置：运行参数（品牌名 / 上传限制 / 小程序码 TTL / 特性开关）后台维护
      { path: '/platform/settings', title: '系统设置' },
      // 账号管理：平台超管账号改名 / 新增 / 重置密码 / 删除
      { path: '/platform/accounts', title: '账号管理' },
      // 操作日志：后台写操作与登录失败审计（只读）
      { path: '/platform/audit-logs', title: '操作日志' },
    ],
  },
]

// 侧栏只放得下短名，说明放到原生 title 里；没有专门说明的菜单保持默认浏览器行为。
function menuHint(path: string, title: string) {
  const guide = MENU_GUIDES[path]
  return guide ? `${title}：${guide.desc}` : title
}

// 企业管理员不显示平台管理组；内容安全总闸关掉后连「内容安全」入口一起藏掉——
// 关了功能还留个空菜单会误导「功能还在」，点进去也是一片空记录。开关是平台级的，
// 两类管理员都受它管（企业管理员管自己企业的图，功能整体关了也一样看不到）。
const menuGroups = computed(() =>
  allMenuGroups
    .filter((g) => !(g as { platformOnly?: boolean }).platformOnly || auth.isPlatform)
    .map((g) => ({
      ...g,
      items: settings.contentSecEnabled ? g.items : g.items.filter((m) => m.path !== '/content-sec'),
    }))
    .filter((g) => g.items.length > 0)
)

// 切换页面时把当前菜单项滚进可视区：侧边栏可滚动后（菜单组展开会超出一屏），
// 选中项可能藏在滚动区外（如底部的「企业管理」），这里自动 scrollIntoView。
// nextTick 等 el-menu 的 is-active 类落到 DOM 上之后再定位。
watch(
  () => route.path,
  () => {
    // 窄屏进入新页面时收起抽屉（选完菜单即关）
    asideOpen.value = false
    // 切页后补查一次未读：在线索页外停留期间可能来了新线索
    refreshUnread()
    nextTick(() => {
      const el = document.querySelector('.admin-menu .is-active')
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest' })
      }
    })
  }
)

// 侧边栏品牌名：优先「企业简称」（在「企业管理」里设置）；
// 平台超管无归属企业、或企业未设简称时，回落到后台「系统设置 → 通用 → brand_name」
// （未配置再由 store 回落内置默认「微传名片」）——品牌名不再写死在前端代码里。
// 注意：公司信息页里的简称只作为小程序展示值，与本标识没有关联。
const brandName = computed(() => {
  const fallback = settings.displayBrandName
  return auth.isPlatform || !auth.companyName
    ? `${fallback} · 管理后台`
    : `${auth.companyShortName || fallback} · 管理后台`
})

const activeMenu = computed(() => route.path)

async function onLogout() {
  try {
    await adminLogout()
  } catch {
    // 忽略网络异常，本地照常登出
  }
  auth.logout()
  // 清掉「当前管理的企业」：换人登录不该继承上一个人的视角（尤其平台超管切到企业管理员时）
  tenant.clear()
  // 曾命中过白标码就回根路径 /<白标码>：退出后登录页标题仍是该企业简称，不退回总品牌
  const code = savedLoginCompany()
  router.replace(code && isValidWhitelabelCode(code) ? `/${code}` : '/login')
}

// 手机端头像下拉指令：修改密码 / 退出 / 切换企业（与桌面端行为一致）
function onCommand(cmd: string) {
  if (cmd === 'pwd') showPwd.value = true
  else if (cmd === 'company') pickerOpen.value = true
  else if (cmd === 'logout') onLogout()
}

// 全局快捷跳转：快捷键与搜索在组件内自管，这里只负责顶栏触发与跳转落地。
const paletteRef = ref<InstanceType<typeof CommandPalette> | null>(null)
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)
const cmdShortcut = isMac ? '⌘K' : 'Ctrl K'
const cmdLabel = `快捷跳转（${cmdShortcut}）`
function openPalette() {
  paletteRef.value?.open()
}
function onPaletteNavigate(path: string) {
  router.push(path)
  asideOpen.value = false
}
</script>

<style scoped>
.admin-layout {
  height: 100vh;
}
/* 侧边栏改为「品牌头固定 + 菜单区独立滚动」：
   菜单组全部展开（企业内容 7 项 + 审核管理 3 项 + 平台管理…）会超出视口高度，
   此前 overflow:hidden 把底部「平台管理」组直接裁掉且无法滚动查看。
   这里让 aside 成为纵向 flex：brand 固定 60px，菜单 flex:1 内部滚动。
   桌面折叠态宽度由 :width 给到 64px，品牌头在 collapsed 时改为 logo 居中。 */
.admin-aside {
  background: #1f2d3d;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transition: width 0.2s ease;
}
.admin-aside.collapsed .brand {
  padding: 0;
  justify-content: center;
}
.admin-aside.collapsed .admin-menu :deep(.el-menu-item) {
  padding: 0 !important;
  justify-content: center;
}
/* 访客线索未读红点（0098）：靠右的红色数字胶囊。折叠态只留一个红点圆点，
   既不挤 64px 侧栏，也能让人知道线索页里有新东西。 */
.menu-dot {
  flex: none;
  margin-left: auto;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: #f56c6c;
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  text-align: center;
  box-sizing: border-box;
}
.admin-menu :deep(.el-menu-item) {
  display: flex;
  align-items: center;
}
.admin-aside.collapsed .menu-dot {
  position: absolute;
  top: 8px;
  right: 12px;
  min-width: 8px;
  width: 8px;
  height: 8px;
  padding: 0;
  font-size: 0;
  line-height: 0;
  border-radius: 50%;
}
.admin-aside.collapsed .admin-menu :deep(.el-menu-item) {
  position: relative;
}
.brand {
  flex: none;
  height: 60px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 16px;
  color: #fff;
  font-weight: 600;
  background: #18222e;
}
.brand-logo {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  background: #fff;
  display: block;
  object-fit: cover;
  flex-shrink: 0;
}
.brand-name {
  font-size: 15px;
}
.admin-menu {
  border-right: none;
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
}
/* 深色细滚动条（WebKit）：默认亮色滚动条在深色侧栏上很突兀 */
.admin-menu::-webkit-scrollbar {
  width: 6px;
}
.admin-menu::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.18);
  border-radius: 3px;
}
.admin-menu::-webkit-scrollbar-thumb:hover {
  background: rgba(255, 255, 255, 0.3);
}
.admin-menu::-webkit-scrollbar-track {
  background: transparent;
}
.admin-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: #fff;
  border-bottom: 1px solid #ebeef5;
}
/* 企业 LOGO 占据原标题位（左侧）：限高不撑破 60px 顶栏，限宽防止超长图把
   身份区挤出屏幕；object-fit: contain 保留比例，圆角与侧栏品牌图一致。 */
.header-logo {
  height: 30px;
  max-width: 132px;
  object-fit: contain;
  flex-shrink: 0;
  margin-right: 8px;
}
/* 顶栏只有一个可见子元素时，justify-content: space-between 会把整组推到左边。
   显式 auto 外边距：桌面端企业/身份/操作靠右，手机端菜单按钮仍在左、这组仍在右。 */
.header-right {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}
.header-user {
  display: flex;
  align-items: center;
  gap: 4px;
  color: #606266;
  margin-right: 8px;
}
.header-company {
  display: flex;
  align-items: center;
  gap: 4px;
  color: #409eff;
  font-weight: 600;
  margin-right: 8px;
  padding-right: 12px;
  border-right: 1px solid #ebeef5;
}
/* 手机端头像下拉触发器 */
.header-avatar-trigger {
  display: inline-flex;
  cursor: pointer;
  outline: none;
}
.header-avatar {
  background: #409eff;
  user-select: none;
}
.admin-main {
  background: #f5f7fa;
  padding: 16px;
}

/* 授权到期横幅：贴在能处理授权的页面顶部（企业管理员=公司信息，平台超管=企业管理）。
   它只在临期/过期时出现，不需要在无关页面常驻。 */
.license-banner {
  margin-bottom: 12px;
}
.todo-failed-banner {
  margin-bottom: 12px;
}
.todo-failed-title {
  font-weight: 600;
}
.todo-failed-desc {
  margin-top: 2px;
  line-height: 1.7;
}
.lic-title {
  font-weight: 600;
}
.lic-action {
  margin-left: 10px;
  vertical-align: baseline;
}
.lic-desc {
  margin-top: 2px;
  line-height: 1.7;
}
.lic-list {
  margin: 6px 0 0;
  padding-left: 18px;
  line-height: 1.8;
}
.lic-list b {
  margin-right: 8px;
}

/* 平台超管未选企业的空态：居中卡片，视觉上等同于「这页暂时没内容」，
   而不是报错——它不是错误，只是还没选上下文。 */
.pick-empty {
  max-width: 460px;
  margin: 12vh auto 0;
  padding: 32px 28px;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 10px;
  text-align: center;
}
.pick-icon {
  font-size: 40px;
  color: #c0c4cc;
}
.pick-title {
  margin: 12px 0 8px;
  font-size: 16px;
  font-weight: 600;
  color: #303133;
}
.pick-desc {
  margin: 0 0 18px;
  font-size: 13px;
  line-height: 1.8;
  color: #909399;
}
.pick-tip {
  font-size: 12px;
  color: #909399;
}

/* ===== 窄屏响应式：<1200 侧栏变抽屉 =====
   桌面（>=1200）侧栏常驻，由顶栏按钮折叠成图标列；窄屏下侧栏脱离文档流改为
   左滑抽屉，由 .open 控制显隐，遮罩 .aside-backdrop 覆盖内容区。
   两套机制互斥（isDesktop 分流），窄屏不套用折叠态。 */
/* 菜单按钮桌面/窄屏都显示：桌面收起侧栏、窄屏开合抽屉（同一个入口，按屏宽分流） */
.menu-toggle {
  display: inline-flex;
  margin-right: 8px;
}
/* 顶栏快捷跳转按钮：不抢主色，用浅底 + 快捷键提示让它一眼可辨 */
.cmd-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-right: 10px;
  color: #606266;
}
.cmd-trigger-text {
  font-size: 13px;
}
.cmd-kbd {
  font-size: 11px;
  font-family: inherit;
  color: #909399;
  background: #f5f7fa;
  border: 1px solid #e4e7ed;
  border-radius: 4px;
  padding: 1px 5px;
}
@media (max-width: 1199px) {

  .admin-aside {
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    z-index: 1001;
    transform: translateX(-100%);
    transition: transform 0.25s ease;
    box-shadow: 2px 0 12px rgba(0, 0, 0, 0.18);
  }
  .admin-aside.open {
    transform: translateX(0);
  }
  .aside-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.35);
    z-index: 1000;
    opacity: 0;
    visibility: hidden;
    transition: opacity 0.25s ease;
  }
  .aside-backdrop.show {
    opacity: 1;
    visibility: visible;
  }
}
@media (min-width: 1200px) {
  .aside-backdrop {
    display: none;
  }
}
</style>
