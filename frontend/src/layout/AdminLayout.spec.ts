import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick, defineComponent, h, provide, inject, reactive } from 'vue'
import { createRouter, createMemoryHistory } from 'vue-router'
import AdminLayout from './AdminLayout.vue'
import { routes } from '@/router'
import { readFileSync, readdirSync } from 'node:fs'

// 后台外壳：菜单分组与权限过滤、品牌名回落、登出、手机端分流。
// 「企业管理员看不到平台管理组」是这里的核心安全约束——菜单藏不住就等于没权限，
// 但把入口露出来会让企业管理员反复点进去吃 403。
const mocks = vi.hoisted(() => ({
  getMe: vi.fn(async (): Promise<any> => ({ code: 0, data: { isPlatform: true } })),
  adminLogout: vi.fn(async () => ({ code: 0 })),
  getLicense: vi.fn(async (): Promise<any> => null),
  settingsLoad: vi.fn(),
  // 内容安全总闸：侧栏据此决定是否显示「内容安全」菜单。用例里改它再 mount。
  contentSecEnabled: true,
  isPhone: false,
  // 访客线索未读红点（0098）：mock 成可控 ref，用例里改它再 mount / 断言。
  refreshLeadUnread: vi.fn(async () => {}),
  leadUnread: null as any,
}))

// auth 用普通对象：computed 在 mount 时求值，改属性后重新 mount 即可（无需响应式）
const auth = {
  loggedIn: true,
  profileLoaded: true,
  isPlatform: false,
  companyName: '',
  companyShortName: '',
  username: 'admin',
  todoNotifyFailed: false,
  hydrate: vi.fn(),
  logout: vi.fn(),
}

vi.mock('@/store/auth', () => ({ useAuthStore: () => auth }))
vi.mock('@/store/settings', () => ({
  useSettingsStore: () => ({
    load: mocks.settingsLoad,
    displayBrandName: '微传名片',
    get contentSecEnabled() { return mocks.contentSecEnabled },
  }),
}))
vi.mock('@/api/auth', () => ({ getMe: mocks.getMe, adminLogout: mocks.adminLogout }))
vi.mock('@/api/license', () => ({ getLicense: mocks.getLicense }))
vi.mock('@/store/leadUnread', async () => {
  const { ref } = await import('vue')
  const r = ref(0)
  mocks.leadUnread = r
  return {
    leadUnread: r,
    refreshLeadUnread: mocks.refreshLeadUnread,
    clearLeadUnread: () => {
      r.value = 0
    },
  }
})

// tenant 也用普通对象：需要断言「同步身份」「登出清视角」这些副作用，
// 真 store 还得额外挂 pinia，收益不成比例（store 自身的行为由 store/tenant.spec.ts 覆盖）。
// reactive 包装：生产里是 Pinia store（响应式），watch(currentId) 与 @error 的
// 赋值都依赖响应式；用普通对象会让这两条路径在测试里永远不动，守门等于没写。
const tenant = reactive({
  currentId: 0,
  currentName: '',
  needPick: false,
  companies: [] as any[],
  loading: false,
  loaded: false,
  error: false,
  syncIdentity: vi.fn(),
  companyLogo: '',
  loadCompanyLogo: vi.fn(async () => {}),
  ensureLoaded: vi.fn(async () => {}),
  setCurrent: vi.fn(),
  search: vi.fn(async () => {}),
  clear: vi.fn(),
})
vi.mock('@/store/tenant', () => ({ useTenantStore: () => tenant }))
vi.mock('@/composables/useBreakpoint', async () => {
  const { ref } = await import('vue')
  // isDesktop 与 isPhone 同源：mock 里非手机即桌面（tablet 的抽屉语义与 phone 一致）
  return { useBreakpoint: () => ({ isPhone: ref(mocks.isPhone), isDesktop: ref(!mocks.isPhone) }) }
})

const ElContainer = defineComponent({ name: 'ElContainer', template: `<div class="el-container"><slot /></div>` })
const ElAside = defineComponent({
  name: 'ElAside',
  props: ['width'],
  template: `<aside class="el-aside" :data-width="width" v-bind="$attrs"><slot /></aside>`,
  inheritAttrs: true,
})
const ElHeader = defineComponent({ name: 'ElHeader', template: `<header class="el-header"><slot /></header>` })
const ElMain = defineComponent({ name: 'ElMain', template: `<main class="el-main"><slot /></main>` })
const ElMenu = defineComponent({
  name: 'ElMenu',
  props: ['defaultActive', 'collapse', 'router', 'backgroundColor', 'textColor', 'activeTextColor'],
  template: `<nav class="el-menu" :data-active="defaultActive" :data-collapse="collapse"><slot /></nav>`,
})
const ElSubMenu = defineComponent({
  name: 'ElSubMenu',
  props: ['index'],
  template: `<div class="el-sub-menu" :data-index="index"><slot name="title" /><slot /></div>`,
})
const ElMenuItem = defineComponent({
  name: 'ElMenuItem',
  props: ['index'],
  template: `<a class="el-menu-item" :data-path="index"><slot /></a>`,
})
// 不要在这里 emit('click')：stub 根元素是 <button>，同时 emit 会让一次点击触发两次
// （原生事件冒泡到组件根 + 组件自定义事件），登出接口就会被调两遍。
// 靠 inheritAttrs 把 onClick 落到真实 DOM 上即可，与生产 ElButton 的行为一致。
const ElButton = defineComponent({
  name: 'ElButton',
  props: ['text', 'type'],
  template: `<button class="el-button" v-bind="$attrs"><slot /></button>`,
  inheritAttrs: true,
})
const ElTag = defineComponent({
  name: 'ElTag',
  props: ['type', 'size', 'effect'],
  template: `<span class="el-tag"><slot /></span>`,
})
const ElIcon = defineComponent({ name: 'ElIcon', template: `<i><slot /></i>` })
// 授权横幅用的 alert：把 title 插槽与默认插槽都拍平进 DOM，
// 并暴露 data-closable 以便断言「临期能不能关掉」。
const ElAlert = defineComponent({
  name: 'ElAlert',
  props: ['type', 'closable', 'title'],
  emits: ['close'],
  setup(props, { slots, emit }) {
    return () =>
      h(
        'div',
        { class: 'el-alert', 'data-type': props.type, 'data-closable': String(!!props.closable) },
        [
          h('div', { class: 'el-alert-title' }, slots.title?.()),
          h('div', { class: 'el-alert-body' }, slots.default?.()),
          props.closable
            ? h('button', { class: 'el-alert-close', onClick: () => emit('close') }, '×')
            : null,
        ]
      )
  },
})
const ElAvatar = defineComponent({ name: 'ElAvatar', props: ['size'], template: `<span class="el-avatar"><slot /></span>` })
// 下拉：把子项的 command 真的回传到 el-dropdown 的 @command 上。
// 不接这一层的话「手机端点头像 → 切换企业」这条路径在测试里永远点不动，
// 只能直接调 vm 上的方法——那就等于没测事件接线。
const ElDropdown = defineComponent({
  name: 'ElDropdown',
  emits: ['command'],
  setup(_, { slots, emit }) {
    provide('dropdownCommand', (c: string) => emit('command', c))
    return () => h('div', { class: 'el-dropdown' }, [slots.default?.(), slots.dropdown?.()])
  },
})
const ElDropdownMenu = defineComponent({ name: 'ElDropdownMenu', template: `<div class="el-dropdown-menu"><slot /></div>` })
const ElDropdownItem = defineComponent({
  name: 'ElDropdownItem',
  props: ['command', 'divided', 'disabled'],
  setup(props, { slots }) {
    const fire = inject<((c: string) => void) | null>('dropdownCommand', null)
    return () =>
      h(
        'button',
        {
          class: 'el-dropdown-item',
          onClick: () => {
            if (props.command) fire?.(props.command as string)
          },
        },
        slots.default?.()
      )
  },
})
const ElSelect = defineComponent({
  name: 'ElSelect',
  props: ['modelValue', 'placeholder', 'loading', 'filterable', 'clearable', 'remote', 'remoteMethod', 'fallbackPlacements'],
  template: `<div class="el-select" v-bind="$attrs"><slot /></div>`,
  inheritAttrs: true,
})
const ElOption = defineComponent({
  name: 'ElOption',
  props: ['label', 'value'],
  template: `<div class="el-option" :data-value="value">{{ label }}</div>`,
})
const ElDialog = defineComponent({
  name: 'ElDialog',
  props: ['modelValue', 'title', 'width', 'appendToBody'],
  template: `<div v-if="modelValue" class="el-dialog"><slot /><slot name="footer" /></div>`,
})
const ChangePasswordDialog = defineComponent({
  name: 'ChangePasswordDialog',
  props: ['modelValue'],
  template: `<div v-if="modelValue" class="pwd-dialog" />`,
})

const mountOpts = {
  global: {
    stubs: {
      'el-container': ElContainer,
      'el-aside': ElAside,
      'el-header': ElHeader,
      'el-main': ElMain,
      'el-menu': ElMenu,
      'el-sub-menu': ElSubMenu,
      'el-menu-item': ElMenuItem,
      'el-button': ElButton,
      'el-tag': ElTag,
      'el-icon': ElIcon,
      'el-alert': ElAlert,
      'el-avatar': ElAvatar,
      'el-dropdown': ElDropdown,
      'el-dropdown-menu': ElDropdownMenu,
      'el-dropdown-item': ElDropdownItem,
      'el-select': ElSelect,
      'el-option': ElOption,
      'el-dialog': ElDialog,
      ChangePasswordDialog,
      RouterView: defineComponent({ name: 'RouterView', template: `<div class="router-view" />` }),
    },
    directives: { loading: {} },
  },
}

const Blank = defineComponent({ template: `<div />` })

async function makeRouter(path = '/') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Blank, meta: { title: '开通审核' } },
      { path: '/employees', component: Blank, meta: { title: '员工管理' } },
      { path: '/content/projects', component: Blank, meta: { title: '项目案例' } },
      { path: '/content/company-info', component: Blank, meta: { title: '公司信息' } },
      { path: '/companies', component: Blank, meta: { title: '企业管理' } },
      { path: '/login', component: Blank },
      { path: '/:code', component: Blank },
    ],
  })
  await router.push(path)
  await router.isReady()
  return router
}

async function mountLayout(path = '/') {
  const router = await makeRouter(path)
  const w = mount(AdminLayout, { ...mountOpts, global: { ...mountOpts.global, plugins: [router] } })
  await nextTick()
  await nextTick()
  return { w, router }
}

function groupNames(w: any): string[] {
  return w.findAll('.el-sub-menu').map((g: any) => g.find('.brand-name, span').text())
}

function menuPaths(w: any): string[] {
  return w.findAll('.el-menu-item').map((i: any) => i.attributes('data-path'))
}

// 路由器里「应该出现在侧边栏」的条目：子路由带 meta.group 就说明它是菜单项
// （group 只用来分组，没有它的路由如 /login、父级布局本身不是菜单）。
function routeMenuEntries(): { path: string; title: string }[] {
  const out: { path: string; title: string }[] = []
  for (const r of routes as any[]) {
    for (const c of r.children ?? []) {
      if (!c.meta?.group) continue
      out.push({ path: ('/' + c.path).replace(/\/{2,}/g, '/'), title: c.meta.title })
    }
  }
  return out
}

describe('layout/AdminLayout', () => {
  it('存储模块菜单名统一为「存储与分发」', () => {
    // 名字里的「文件」既窄（还有视频、小程序码）又长，且 0059/0060 后模块已含分发与绑定
    const hit = routeMenuEntries().find((m) => m.path === '/platform/storage-profiles')
    expect(hit?.title).toBe('存储与分发')
    const src = readFileSync('src/layout/AdminLayout.vue', 'utf8')
    expect(src).toContain("title: '存储与分发'")
    expect(src).not.toContain('文件存储与分发')
    // 指路文案也要跟着改，否则管理员按菜单名找不到
    const settings = readFileSync('src/views/platform/Settings.vue', 'utf8')
    expect(settings).toContain('存储相关配置都在「存储与分发」')
    expect(settings).not.toContain('文件存储与分发')
  })

  it('侧栏入口全量都有悬停说明，不许只做一半', async () => {
    const { MENU_GUIDES } = await import('@/utils/storageGuides')
    const src = readFileSync('src/layout/AdminLayout.vue', 'utf8')
    const block = src.slice(src.indexOf('const allMenuGroups'), src.indexOf('// 侧栏只放得下短名'))
    const paths = Array.from(block.matchAll(/path: '(\/[^']+)'/g), (m) => m[1])

    // 量尺有读数：确实抓到 24 项（含访客线索、「行业运营」、平台新增的「运营看板」「企业注册审核」
    // 与企业级「消息通知」；「行业包」「行业看板」已并入行业运营页签，
    // 「我的行业包」「自定义字段」已并入小程序设置页签，「群机器人」「企微定向提醒」
    // 已并入消息通知页签，都不再单列菜单），否则断言会空转
    expect(paths.length, '菜单项没抓到，守门空转').toBe(24)
    for (const p of paths) {
      const g = (MENU_GUIDES as Record<string, { desc: string; detail: string }>)[p]
      expect(g, `${p} 缺悬停说明`).toBeTruthy()
      // desc 显示在原生 title 里，必须是一句人话且不是标题的重复
      expect(g!.desc.length, `${p} 的说明为空`).toBeGreaterThan(5)
      expect(g!.detail.length, `${p} 的详情为空`).toBeGreaterThan(5)
    }
    // 多出来的说明（页面已删但 guide 还在）也要拦，避免文档与菜单漂移
    expect(Object.keys(MENU_GUIDES).filter((k) => !paths.includes(k))).toEqual([])
  })

  it('存储与分发相关菜单带一句话说明，鼠标停上去就知道这个入口管什么', () => {
    const src = readFileSync('src/layout/AdminLayout.vue', 'utf8')
    expect(src).toContain(':title="menuHint(m.path, m.title)"')
    expect(src).toContain("import { MENU_GUIDES } from '@/utils/storageGuides'")
    for (const path of ['/platform/storage-profiles', '/platform/backup', '/platform/settings']) {
      expect(src, `${path} 也要在菜单里给出说明`).toContain(`path: '${path}'`)
    }
    // 手动清缓存已并进模块页签，侧栏不再有独立入口
    expect(src).not.toContain("path: '/platform/cdn-refresh'")
    // 主模块紧挨备份入口，别再让子功能排在父模块前面
    expect(src.indexOf("path: '/platform/storage-profiles'")).toBeLessThan(
      src.indexOf("path: '/platform/backup'"),
    )
  })

  beforeEach(() => {
    auth.loggedIn = true
    auth.profileLoaded = true
    auth.isPlatform = false
    auth.companyName = ''
    auth.companyShortName = ''
    auth.username = 'admin'
    auth.todoNotifyFailed = false
    auth.hydrate.mockClear()
    auth.logout.mockClear()
    mocks.getMe.mockClear()
    mocks.adminLogout.mockClear()
    mocks.getLicense.mockClear()
    mocks.getLicense.mockImplementation(async () => null)
    mocks.settingsLoad.mockClear()
    mocks.refreshLeadUnread.mockClear()
    if (mocks.leadUnread) mocks.leadUnread.value = 0
    mocks.contentSecEnabled = true
    mocks.isPhone = false
    sessionStorage.clear()
    localStorage.removeItem('admin_aside_collapsed')
    localStorage.removeItem('admin_login_company')
    tenant.currentId = 0
    tenant.currentName = ''
    tenant.companyLogo = ''
    tenant.loadCompanyLogo.mockClear()
    tenant.needPick = false
    tenant.companies = []
    tenant.loaded = false
    tenant.error = false
    tenant.syncIdentity.mockClear()
    tenant.ensureLoaded.mockClear()
    tenant.setCurrent.mockClear()
    tenant.clear.mockClear()
  })

  it('内容安全开关：开着时侧栏有「内容安全」入口，关掉后连菜单都不显示', async () => {
    // 开着：默认可见（两类管理员都能进，企业管理员管自己企业的图）
    expect(menuPaths(await mountLayout().then((r) => r.w))).toContain('/content-sec')
    // 关掉：侧栏不能有入口——留着空壳菜单会误导「功能还在」，点进去也是空的
    mocks.contentSecEnabled = false
    const { w } = await mountLayout()
    expect(menuPaths(w)).not.toContain('/content-sec')
    // 其它审核菜单不受影响（别把整个审核管理组一起砍了）
    expect(menuPaths(w)).toContain('/apply/open')
  })

  it('平台超管：菜单包含「平台管理」组的全部入口', async () => {
    auth.isPlatform = true
    const { w } = await mountLayout()

    const paths = menuPaths(w)
    expect(paths).toContain('/companies')
    expect(paths).toContain('/platform/settings')
    expect(paths).toContain('/platform/audit-logs')
  })

  // ── 守门：路由 ↔ 菜单必须一一对应 ──────────────────────────────
  // 「加了页面忘加菜单项」的后果是功能做完了、用户永远找不到入口（本轮真实踩过：
  // 「小程序入口」的页面和路由都加了，侧边栏却漏了这一项）；反过来「菜单指向不存在
  // 的路由」点进去是空白页。两份清单都只存在于源码里（router 的 meta.group / 菜单
  // 数组），所以拿真实 routes 断言，而不是在这里再抄一份期望列表——抄一份只会一起过时。
  it('守门：每个带 meta.group 的路由都能在侧边栏找到入口', async () => {
    auth.isPlatform = true // 平台超管视角：所有分组都可见
    const { w } = await mountLayout()

    const paths = menuPaths(w)
    const missing = routeMenuEntries().filter((r) => !paths.includes(r.path))
    expect(missing.map((m) => `${m.path}（${m.title}）`)).toEqual([])
  })

  it('守门：侧边栏每个菜单项都指向真实存在的路由', async () => {
    auth.isPlatform = true
    const { w } = await mountLayout()

    const router = createRouter({ history: createMemoryHistory(), routes: routes as any })
    // 判据用「匹配记录里有没有一条 path 正好等于它」：router 末尾有 catch-all
    // （`/:pathMatch(.*)*`），所以 `matched.length > 0` 对任何乱写的路径都成立——
    // 用那个判据这条守门永远绿，等于没写。
    const dead = menuPaths(w).filter(
      (p: string) => !router.resolve(p).matched.some((r: any) => r.path === p)
    )
    expect(dead).toEqual([])
  })

  // 企业管理员不得看到平台级入口（后端也会挡，但露出入口只会制造 403）
  it('企业管理员：平台管理组整体不渲染', async () => {
    auth.isPlatform = false
    auth.companyName = '朗汇机电'
    const { w } = await mountLayout()

    const paths = menuPaths(w)
    expect(paths).not.toContain('/companies')
    expect(paths).not.toContain('/platform/settings')
    // 业务菜单照常在
    expect(paths).toContain('/employees')
    expect(paths).toContain('/content/projects')
    expect(groupNames(w).some((t: string) => t.includes('平台管理'))).toBe(false)
  })

  // 品牌名：平台超管无归属企业 → 用系统设置里的品牌名
  it('品牌名：平台超管回落系统设置品牌', async () => {
    auth.isPlatform = true
    const { w } = await mountLayout()

    expect(w.find('.brand-name').text()).toBe('微传名片 · 管理后台')
  })

  it('品牌名：企业管理员优先用企业简称', async () => {
    auth.isPlatform = false
    auth.companyName = '朗汇机电设备有限公司'
    auth.companyShortName = '朗汇机电'
    const { w } = await mountLayout()

    expect(w.find('.brand-name').text()).toBe('朗汇机电 · 管理后台')
  })

  it('品牌名：企业没设简称时回落系统品牌', async () => {
    auth.isPlatform = false
    auth.companyName = '朗汇机电设备有限公司'
    auth.companyShortName = ''
    const { w } = await mountLayout()

    expect(w.find('.brand-name').text()).toBe('微传名片 · 管理后台')
  })

  it('顶栏不再重复当前页名，页面标题只出现在内容区', async () => {
    const { w } = await mountLayout('/content/projects')

    expect(w.find('.header-title').exists()).toBe(false)
  })

  // 顶栏原标题位改成企业自己配的 LOGO：这是「哪家企业」的视觉标识，
  // 和侧栏固定的产品 LOGO 不是一回事，不能混用。
  it('顶栏显示当前企业 LOGO：没配就整块不渲染，配了才出图', async () => {
    const w1 = (await mountLayout()).w
    expect(w1.find('.header-logo').exists()).toBe(false)

    tenant.companyLogo = '/uploads/t/7/logo.png'
    const w2 = (await mountLayout()).w
    const logo = w2.find('.header-logo')
    expect(logo.exists()).toBe(true)
    expect(logo.attributes('src')).toBe('/uploads/t/7/logo.png')
    // 图挂了要自己收掉，不能留个破图占着顶栏
    await logo.trigger('error')
    expect(w2.find('.header-logo').exists()).toBe(false)
  })

  it('挂载与切企业都会刷新顶栏 LOGO', async () => {
    auth.companyName = '朗汇机电'
    await mountLayout()
    expect(tenant.loadCompanyLogo).toHaveBeenCalled()

    tenant.loadCompanyLogo.mockClear()
    tenant.currentId = 42
    await nextTick()
    expect(tenant.loadCompanyLogo).toHaveBeenCalled()
  })

  // 桌面端侧栏折叠：顶栏按钮是唯一入口，收起后侧栏变图标列、内容区自动撑满。
  // 与窄屏抽屉是两套机制，靠 isDesktop 分流，不能互相串。
  it('桌面端：点菜单按钮收起/展开侧栏，品牌名随之收起', async () => {
    const { w } = await mountLayout()
    const btn = w.find('.menu-toggle')

    expect(btn.attributes('aria-label')).toBe('收起侧栏')
    expect(w.find('.admin-aside').attributes('data-width')).toBe('220px')
    expect(w.find('.el-menu').attributes('data-collapse')).toBe('false')
    expect(w.find('.brand-name').exists()).toBe(true)

    await btn.trigger('click')
    await nextTick()

    expect(btn.attributes('aria-label')).toBe('展开侧栏')
    expect(w.find('.admin-aside').attributes('data-width')).toBe('64px')
    expect(w.find('.el-menu').attributes('data-collapse')).toBe('true')
    expect(w.find('.brand-name').exists()).toBe(false)

    await btn.trigger('click')
    await nextTick()
    expect(w.find('.admin-aside').attributes('data-width')).toBe('220px')
  })

  it('桌面折叠状态存 localStorage，刷新后保留', async () => {
    const w1 = (await mountLayout()).w
    await w1.find('.menu-toggle').trigger('click')
    await nextTick()
    expect(localStorage.getItem('admin_aside_collapsed')).toBe('1')

    // 重新挂载 = 刷新页面：折叠偏好应被读回
    const w2 = (await mountLayout()).w
    expect(w2.find('.menu-toggle').attributes('aria-label')).toBe('展开侧栏')
    expect(w2.find('.admin-aside').attributes('data-width')).toBe('64px')
  })

  it('窄屏：同一个按钮仍是开合抽屉，不动桌面折叠状态', async () => {
    mocks.isPhone = true
    const { w } = await mountLayout()
    const btn = w.find('.menu-toggle')

    expect(btn.attributes('aria-label')).toBe('菜单')
    expect(w.find('.el-menu').attributes('data-collapse')).toBe('false')
    expect(w.find('.admin-aside').attributes('data-width')).toBe('220px')

    await btn.trigger('click')
    await nextTick()
    expect((w.vm as any).asideOpen).toBe(true)
    expect(w.find('.admin-aside').attributes('data-width')).toBe('220px')
    expect(localStorage.getItem('admin_aside_collapsed')).toBeNull()
  })

  it('源码守门：顶栏标题不许回贴，身份区靠右，LOGO 在身份区之前', () => {
    const src = readFileSync('src/layout/AdminLayout.vue', 'utf8')
    expect(src).not.toContain('header-title')
    expect(src).not.toContain('currentTitle')
    expect(src, '.header-right 缺 margin-left:auto，身份区会贴左')
      .toMatch(/\.header-right\s*\{[^}]*margin-left:\s*auto/s)
    expect(src, '顶栏 LOGO 必须在身份区之前').toMatch(
      /v-if="tenant\.companyLogo"[\s\S]{0,240}<div class="header-right">/,
    )
    // 桌面折叠：侧栏宽度与 el-menu 的 collapse 必须都由 isDesktop 分流的状态驱动，
    // 不能写死 220px（否则折叠后内容区不会撑满）。
    expect(src, '侧栏宽度没接到折叠状态').toContain(':width="asideWidth"')
    expect(src, 'el-menu 没接 collapse').toContain(':collapse="menuCollapsed"')
    expect(src, '折叠状态没按屏宽分流').toMatch(/const menuCollapsed = computed\(\(\) => isDesktop\.value && asideCollapsed\.value\)/)
    expect(src, '折叠偏好没持久化').toContain("localStorage.getItem(ASIDE_COLLAPSED_KEY)")
    expect(src, '菜单按钮没改成双模式入口').toContain('@click="onToggleAside"')
    // 折叠样式曾被误插进 .admin-aside 的规则体中间，把 display/flex 留成没有选择器的
    // 孤立声明——CSS 语法错，但 type-check / eslint / vitest 全放过，只有 vite build 会红。
    expect(src, '折叠样式与 aside 基础规则错位').toMatch(
      /\.admin-aside\s*\{[^}]*display:\s*flex[^}]*flex-direction:[^}]*overflow:[^}]*\}/s,
    )
  })

  it('所有页面的标题行都统一：h3 在左、工具按钮在右', () => {
    const files = readdirSync('src/views', { recursive: true }).filter(
      (f): f is string => typeof f === 'string' && f.endsWith('.vue'),
    )
    let checked = 0
    for (const name of files) {
      const src = readFileSync(`src/views/${name}`, 'utf8')
      if (!src.includes('class="page-bar"')) continue
      checked++
      expect(src, `${name} 的 .page-bar 没设两端对齐，按钮会贴着标题`)
        .toMatch(/\.page-bar\s*\{[^}]*justify-content:\s*space-between/s)
      if (src.includes('class="bar-right"')) {
        expect(src, `${name} 的 .bar-right 没设 flex，说明文字和按钮会挤在一起`)
          .toMatch(/\.bar-right\s*\{[^}]*display:\s*flex/s)
      }
    }
    expect(checked, '没扫到任何页面，守门空转').toBeGreaterThan(15)
  })

  it('当前菜单项跟随路由', async () => {
    const { w } = await mountLayout('/employees')

    expect(w.find('.el-menu').attributes('data-active')).toBe('/employees')
  })

  // 刷新后 JS 读不到 httpOnly Cookie 里的 claims，必须用 /api/admin/me 取回身份
  it('已登录但身份未恢复：挂载时调 getMe 并 hydrate', async () => {
    auth.loggedIn = true
    auth.profileLoaded = false
    await mountLayout()
    await nextTick()

    expect(mocks.getMe).toHaveBeenCalledTimes(1)
    expect(auth.hydrate).toHaveBeenCalledWith({ isPlatform: true })
  })

  it('身份已恢复：不重复请求', async () => {
    auth.profileLoaded = true
    await mountLayout()
    await nextTick()

    expect(mocks.getMe).not.toHaveBeenCalled()
  })

  // 网络异常时保留本地缓存身份，不能把用户挡在登录页
  it('取身份失败：保留本地身份不阻塞界面', async () => {
    auth.loggedIn = true
    auth.profileLoaded = false
    mocks.getMe.mockRejectedValueOnce(new Error('network'))
    const { w } = await mountLayout()
    await nextTick()

    expect(auth.hydrate).not.toHaveBeenCalled()
    expect(w.find('.admin-layout').exists()).toBe(true)
  })

  it('挂载时加载运行参数（品牌名等）', async () => {
    await mountLayout()
    await nextTick()

    expect(mocks.settingsLoad).toHaveBeenCalled()
  })

  it('退出：调登出接口、清本地身份并回登录页', async () => {
    const { w, router } = await mountLayout()
    const logoutBtn = w.findAll('.el-button').find((b: any) => b.text().includes('退出'))!

    await logoutBtn.trigger('click')
    await flushPromises()

    expect(mocks.adminLogout).toHaveBeenCalledTimes(1)
    expect(auth.logout).toHaveBeenCalled()
    expect(router.currentRoute.value.path).toBe('/login')
  })

  // 登出接口挂了也必须本地登出：否则用户被困在后台退不出去
  it('登出接口失败：本地照常登出', async () => {
    mocks.adminLogout.mockRejectedValueOnce(new Error('network'))
    const { w, router } = await mountLayout()
    const logoutBtn = w.findAll('.el-button').find((b: any) => b.text().includes('退出'))!

    await logoutBtn.trigger('click')
    await flushPromises()

    expect(auth.logout).toHaveBeenCalled()
    expect(router.currentRoute.value.path).toBe('/login')
  })

  it('退出：带回记住的白标码（/<白标码>），登录页标题保持该企业简称', async () => {
    localStorage.setItem('admin_login_company', 'langhui')
    const { w, router } = await mountLayout()
    const logoutBtn = w.findAll('.el-button').find((b: any) => b.text().includes('退出'))!

    await logoutBtn.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/langhui')
    expect(router.currentRoute.value.params.code).toBe('langhui')
  })

  it('退出：没记住白标码时回普通登录页', async () => {
    const { w, router } = await mountLayout()
    const logoutBtn = w.findAll('.el-button').find((b: any) => b.text().includes('退出'))!

    await logoutBtn.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/login')
  })

  it('点「修改密码」打开弹层', async () => {
    const { w } = await mountLayout()
    const btn = w.findAll('.el-button').find((b: any) => b.text().includes('修改密码'))!

    await btn.trigger('click')
    await nextTick()

    expect(w.find('.pwd-dialog').exists()).toBe(true)
  })

  // 手机端把公司名/用户名/改密/退出收进头像下拉，避免顶栏拥挤
  it('手机端：不渲染顶栏按钮，改走头像下拉', async () => {
    mocks.isPhone = true
    auth.username = '张伟'
    const { w } = await mountLayout()

    expect(w.find('.el-dropdown').exists()).toBe(true)
    expect(w.findAll('.el-button').some((b: any) => b.text().includes('退出'))).toBe(false)
    expect(w.find('.header-avatar').text()).toBe('张')
  })

  // 窄屏选了菜单就该收起抽屉（否则遮罩挡住刚打开的内容页）
  it('路由变化时收起窄屏抽屉', async () => {
    const { w, router } = await mountLayout()

    ;(w.vm as any).asideOpen = true
    await router.push('/employees')
    await nextTick()
    await nextTick()

    expect((w.vm as any).asideOpen).toBe(false)
  })
})

// ===== 平台超管「切换当前企业」 =====
// 这是本功能的三条硬约束，缺一条就会静默出事故：
//   ① 未选企业时，企业内容/统计/审核/员工页必须挡住（后端会兜到 1 号企业或「全部企业」）；
//   ② 平台级页面（企业管理/系统设置/…）不受影响，选不选都能用；
//   ③ 企业管理员永远看不到选择器，也永远不进空态。
describe('layout/AdminLayout 企业作用域', () => {
  // 这个 describe 同样要逐例重置：mocks.isPhone / tenant.* 都是模块级单例，
  // 上一个用例改过就漏到下一个（曾经因为漏了这段，最后一条「退出」用例
  // 继承了手机端布局、找不到顶栏按钮而红）。
  beforeEach(() => {
    auth.loggedIn = true
    auth.profileLoaded = true
    auth.isPlatform = false
    auth.companyName = ''
    auth.companyShortName = ''
    auth.username = 'admin'
    auth.todoNotifyFailed = false
    auth.hydrate.mockClear()
    auth.logout.mockClear()
    mocks.getMe.mockClear()
    mocks.adminLogout.mockClear()
    mocks.getLicense.mockClear()
    mocks.getLicense.mockImplementation(async () => null)
    mocks.settingsLoad.mockClear()
    mocks.refreshLeadUnread.mockClear()
    if (mocks.leadUnread) mocks.leadUnread.value = 0
    mocks.contentSecEnabled = true
    mocks.isPhone = false
    sessionStorage.clear()
    localStorage.removeItem('admin_aside_collapsed')
    localStorage.removeItem('admin_login_company')
    tenant.currentId = 0
    tenant.currentName = ''
    tenant.companyLogo = ''
    tenant.loadCompanyLogo.mockClear()
    tenant.needPick = false
    tenant.companies = []
    tenant.loaded = false
    tenant.error = false
    tenant.syncIdentity.mockClear()
    tenant.ensureLoaded.mockClear()
    tenant.setCurrent.mockClear()
    tenant.clear.mockClear()
  })

  it('挂载时把身份同步给租户作用域（子页面 onMounted 先发请求，必须早于它）', async () => {
    auth.isPlatform = true
    await mountLayout()
    // 第二个参数是 auth.companyId（本 mock 里未声明 → undefined），关键是「身份已同步」
    expect(tenant.syncIdentity).toHaveBeenCalledWith(auth.isPlatform, undefined)
  })

  it('平台超管未选企业：企业内容页显示空态，不渲染页面', async () => {
    auth.isPlatform = true
    tenant.needPick = true
    // 有企业可选、只是还没选（零企业的情形是另一条用例）
    tenant.companies = [{ id: 1, name: '甲公司' }]
    const { w } = await mountLayout('/content/projects')

    expect(w.find('.pick-empty').exists()).toBe(true)
    expect(w.find('.router-view').exists()).toBe(false)
    expect(w.text()).toContain('请先选择要管理的企业')
  })

  // 新装且没勾「装载演示数据」：系统里一家企业都没有。此时把人留在「请先选择要管理的
  // 企业」是死路——点开选择器是空列表。直接送到「企业管理」，那里才有建企业的入口。
  it('平台超管一家企业都没有：自动跳到「企业管理」', async () => {
    auth.isPlatform = true
    tenant.companies = []
    const { router } = await mountLayout('/apply/open')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/companies')
  })

  // 线上现象：刷新后台，先闪一下「还没有创建任何企业」，再变成「请先选择要管理的企业」。
  // 成因是把「还没查」当成了「确实没有」——首帧 companies 是空数组、loading 还是 false，
  // 旧判断 `!loading && length===0` 立刻成立。空数组必须靠 loaded 区分「没查」和「没有」。
  it('首帧（还没开始拉列表）：显示「请先选择」，绝不谎称没有企业', async () => {
    auth.isPlatform = true
    tenant.needPick = true
    tenant.companies = []
    tenant.loaded = false // 关键：列表还没查过
    tenant.loading = false
    const { w } = await mountLayout('/content/projects')

    expect(w.text()).toContain('请先选择要管理的企业')
    expect(w.text()).not.toContain('还没有创建任何企业')
    // 按钮也必须是「选择企业」而不是「去创建企业」，否则会把人带到一个空的选择器
    const btn = w.findAll('.el-button').find((b: any) => b.text() === '选择企业')
    expect(btn).toBeDefined()
  })

  // 反向：确实查过、没失败、一条都没有 —— 这时才敢说「还没有创建任何企业」
  it('确认一家企业都没有：显示「还没有创建任何企业」，按钮去建企业', async () => {
    auth.isPlatform = true
    tenant.needPick = true
    tenant.companies = []
    tenant.loaded = true
    tenant.error = false
    const { w } = await mountLayout('/content/projects')

    expect(w.text()).toContain('还没有创建任何企业')
    const btn = w.findAll('.el-button').find((b: any) => b.text() === '去创建企业')
    expect(btn).toBeDefined()
  })

  // 拉取失败 ≠ 没有企业。旧实现把两者混为一谈，会把一家有十家客户企业的平台
  // 管理员送去「创建企业」。现在单列一档：说清是没取到，给「重试」。
  it('企业列表加载失败：空态说「加载失败」并给重试，不谎称没有企业', async () => {
    auth.isPlatform = true
    tenant.needPick = true
    tenant.companies = []
    tenant.loaded = true
    tenant.error = true
    // 列表拉取失败时不自动跳转（不知道到底有没有企业），停在空态但给对出口
    tenant.ensureLoaded.mockRejectedValueOnce(new Error('网络异常'))
    const { w, router } = await mountLayout('/content/projects')
    await flushPromises()

    expect(w.text()).toContain('企业列表加载失败')
    expect(w.text()).not.toContain('还没有创建任何企业')
    expect(router.currentRoute.value.path).toBe('/content/projects')

    const btn = w.findAll('.el-button').find((b: any) => b.text() === '重试')
    expect(btn).toBeDefined()
    await btn!.trigger('click')
    await flushPromises()
    // 重试要真的重新发请求（force=true），否则按「已加载过」直接返回，按钮等于摆设
    expect(tenant.ensureLoaded).toHaveBeenCalledWith(true)
  })

  it('平台超管未选企业：审核 / 统计 / 员工页同样挡住', async () => {
    auth.isPlatform = true
    tenant.needPick = true
    tenant.companies = [{ id: 1, name: '甲公司' }]
    for (const path of ['/', '/employees', '/stats', '/apply/modify']) {
      const { w } = await mountLayout(path)
      expect(w.find('.pick-empty').exists(), path).toBe(true)
    }
  })

  // 选不选企业跟「企业管理」「系统设置」这些平台级页面无关，不该把它们也挡住
  it('平台超管未选企业：平台级页面照常渲染', async () => {
    auth.isPlatform = true
    tenant.needPick = true
    const { w } = await mountLayout('/companies')

    expect(w.find('.pick-empty').exists()).toBe(false)
    expect(w.find('.router-view').exists()).toBe(true)
  })

  it('平台超管已选企业：正常渲染页面，无空态', async () => {
    auth.isPlatform = true
    tenant.needPick = false
    tenant.currentId = 3
    const { w } = await mountLayout('/content/projects')

    expect(w.find('.pick-empty').exists()).toBe(false)
    expect(w.find('.router-view').exists()).toBe(true)
  })

  // 企业管理员只有一个企业，needPick 恒 false —— 空态绝不该出现在他身上
  it('企业管理员：不进空态', async () => {
    auth.isPlatform = false
    tenant.needPick = false
    const { w } = await mountLayout('/content/projects')

    expect(w.find('.pick-empty').exists()).toBe(false)
    expect(w.find('.router-view').exists()).toBe(true)
  })

  it('桌面端：平台超管顶栏有企业选择器，企业管理员没有', async () => {
    auth.isPlatform = true
    const { w: platformView } = await mountLayout()
    expect(platformView.find('.company-picker').exists()).toBe(true)

    auth.isPlatform = false
    const { w: tenantView } = await mountLayout()
    expect(tenantView.find('.company-picker').exists()).toBe(false)
  })

  it('空态里的「选择企业」按钮打开选择弹窗', async () => {
    auth.isPlatform = true
    tenant.needPick = true
    tenant.companies = [{ id: 1, name: '甲公司' }]
    const { w } = await mountLayout('/content/projects')
    expect(w.find('.el-dialog').exists()).toBe(false)

    await w.find('.pick-empty .el-button').trigger('click')
    await nextTick()

    expect(w.find('.el-dialog').exists()).toBe(true)
    expect(w.find('.el-dialog .company-picker').exists()).toBe(true)
  })

  // 手机端顶栏放不下选择器：收进头像下拉，点「选择企业」弹窗选
  it('手机端：下拉里的「选择企业」打开同一个弹窗', async () => {
    mocks.isPhone = true
    auth.isPlatform = true
    tenant.needPick = true
    const { w } = await mountLayout('/content/projects')

    const item = w.findAll('.el-dropdown-item').find((b: any) => b.text().includes('选择企业'))
    expect(item).toBeTruthy()

    await item!.trigger('click')
    await nextTick()
    expect(w.find('.el-dialog').exists()).toBe(true)
  })

  it('手机端：已选企业时下拉显示「切换企业：企业名」', async () => {
    mocks.isPhone = true
    auth.isPlatform = true
    tenant.needPick = false
    tenant.currentId = 2
    tenant.currentName = '朗汇机电'
    const { w } = await mountLayout('/content/projects')

    const item = w.findAll('.el-dropdown-item').find((b: any) => b.text().includes('切换企业'))
    expect(item?.text()).toContain('朗汇机电')
  })

  // 换人登录不该继承上一个人的视角（平台超管 → 企业管理员时尤其明显）
  it('退出：同时清掉当前企业视角', async () => {
    const { w } = await mountLayout()
    await w.findAll('.el-button').find((b: any) => b.text().includes('退出'))!.trigger('click')
    await flushPromises()

    expect(tenant.clear).toHaveBeenCalled()
  })

  // ── 授权到期横幅（P0-3）───────────────────────────────────────
  // 横幅只在「能处理它」的页面出现：企业管理员看公司信息、平台超管看企业管理。
  // 钉住四件事：临期在目标页必须显示、最后一档不许关掉、平台超管要看到
  // 「哪几家快到期」、无关页面不再常驻同一条提醒。
  describe('授权到期横幅', () => {
    function tenantLicense(over: Record<string, unknown> = {}) {
      return {
        mode: 'platform',
        scope: 'tenant',
        self: {
          edition: 'trial',
          seats: 5,
          seatsUsed: 2,
          seatsFull: false,
          expiresAt: '2026-11-09',
          daysLeft: 7,
          expired: false,
          level: 'urgent',
          title: '授权 2026-11-09 到期，仅剩 7 天',
          consequence: '到期后后台自动切换为只读：可以登录查看，但无法再修改内容',
          renewHint: '请联系服务商续费，续费后自动恢复，无需重启',
          ...over,
        },
      }
    }

    it('企业管理员临期：公司信息页横幅说清到期日、后果与续费路径', async () => {
      mocks.getLicense.mockImplementation(async () => tenantLicense())
      const { w } = await mountLayout('/content/company-info')

      const banner = w.find('.license-banner')
      expect(banner.exists()).toBe(true)
      const text = banner.text()
      expect(text).toContain('2026-11-09')
      expect(text).toContain('只读')
      expect(text).toContain('续费')
      expect(banner.attributes('data-type')).toBe('warning')
    })

    it('最后一周不给关闭按钮；还剩 30 天可以关，且关掉后不再显示', async () => {
      mocks.getLicense.mockImplementation(async () => tenantLicense())
      const { w } = await mountLayout('/content/company-info')
      expect(w.find('.license-banner').attributes('data-closable')).toBe('false')

      // 换成 warn 档（还剩 20 天）：可以关
      mocks.getLicense.mockImplementation(async () =>
        tenantLicense({ level: 'warn', daysLeft: 20, title: '授权 2026-11-22 到期，还剩 20 天' })
      )
      const w2 = (await mountLayout('/content/company-info')).w
      expect(w2.find('.license-banner').attributes('data-closable')).toBe('true')
      await w2.find('.el-alert-close').trigger('click')
      await nextTick()
      expect(w2.find('.license-banner').exists()).toBe(false)
    })

    it('已过期：红色、不可关闭，并说明怎么恢复', async () => {
      mocks.getLicense.mockImplementation(async () =>
        tenantLicense({
          level: 'expired',
          expired: true,
          daysLeft: -2,
          title: '授权已于 2026-10-31 到期（2 天前）',
        })
      )
      const { w } = await mountLayout('/content/company-info')
      const banner = w.find('.license-banner')
      expect(banner.attributes('data-type')).toBe('error')
      expect(banner.attributes('data-closable')).toBe('false')
      expect(banner.text()).toContain('2026-10-31')
    })

    it('平台超管：显示「哪几家快到期」并可跳到企业管理', async () => {
      auth.isPlatform = true
      mocks.getLicense.mockImplementation(async () => ({
        mode: 'platform',
        scope: 'platform',
        self: { level: 'none', seats: 0, seatsUsed: 0, seatsFull: false, expiresAt: '', daysLeft: 0, expired: false, title: '授权不过期', consequence: '', renewHint: '' },
        alerts: { expired: 1, within7: 2, within30: 3 },
        expiring: [
          { companyId: 2, companyName: '朗汇机电', edition: 'trial', seats: 5, expiresAt: '2026-10-31', daysLeft: -2, expired: true, level: 'expired', title: '授权已于 2026-10-31 到期（2 天前）' },
          { companyId: 3, companyName: '甲方公司', edition: 'trial', seats: 5, expiresAt: '2026-11-05', daysLeft: 3, expired: false, level: 'urgent', title: '授权 2026-11-05 到期，仅剩 3 天' },
        ],
      }))
      const { w, router } = await mountLayout('/companies')

      const banner = w.find('.license-banner')
      expect(banner.text()).toContain('3 家企业')
      expect(banner.text()).toContain('朗汇机电')
      expect(banner.text()).toContain('甲方公司')
      // 已过期时整体标红：这是事故，不是提醒
      expect(banner.attributes('data-type')).toBe('error')

      const go = w.findAll('.el-button').find((b: any) => b.text().includes('去企业管理'))!
      await go.trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.path).toBe('/companies')
    })

    it('企业管理员：临期提醒只在公司信息页出现，员工/项目页不再常驻', async () => {
      mocks.getLicense.mockImplementation(async () => tenantLicense())
      const { w: employees } = await mountLayout('/employees')
      expect(employees.find('.license-banner').exists()).toBe(false)
      const { w: projects } = await mountLayout('/content/projects')
      expect(projects.find('.license-banner').exists()).toBe(false)
      const { w: info } = await mountLayout('/content/company-info')
      expect(info.find('.license-banner').exists()).toBe(true)
    })

    it('平台超管：客户到期提醒只在企业管理页出现', async () => {
      auth.isPlatform = true
      mocks.getLicense.mockImplementation(async () => ({
        mode: 'platform', scope: 'platform',
        self: { level: 'none', seats: 0, seatsUsed: 0, seatsFull: false, expiresAt: '', daysLeft: 0, expired: false, title: '', consequence: '', renewHint: '' },
        alerts: { expired: 1, within7: 1, within30: 1 },
        expiring: [{ companyId: 2, companyName: '朗汇机电', edition: 'trial', seats: 5, expiresAt: '2026-10-31', daysLeft: -2, expired: true, level: 'expired', title: '授权已到期' }],
      }))
      const { w: employees } = await mountLayout('/employees')
      expect(employees.find('.license-banner').exists()).toBe(false)
      const { w: companies } = await mountLayout('/companies')
      expect(companies.find('.license-banner').exists()).toBe(true)
    })

    it('授权正常/拿不到数据时一条提示都不出现（不能拿噪音训练用户无视提示）', async () => {
      mocks.getLicense.mockImplementation(async () => tenantLicense({ level: 'ok', daysLeft: 180, consequence: '', renewHint: '', title: '授权 2027-05-01 到期' }))
      const { w } = await mountLayout('/content/company-info')
      expect(w.find('.license-banner').exists()).toBe(false)

      mocks.getLicense.mockImplementation(async () => null)
      const w2 = (await mountLayout('/content/company-info')).w
      expect(w2.find('.license-banner').exists()).toBe(false)
    })
  })

  describe('访客线索未读红点（0098）', () => {
    it('有未读时侧栏「访客线索」出现红色数字角标，0 时不渲染', async () => {
      mocks.leadUnread.value = 3
      const { w } = await mountLayout('/leads')
      const item = w.findAll('.el-menu-item').find((i) => i.attributes('data-path') === '/leads')!
      expect(item.find('.menu-dot').text()).toBe('3')
      expect(item.find('.menu-dot').attributes('aria-label')).toBe('3 条未读新线索')
      expect(item.find('.menu-label').text()).toBe('访客线索')

      mocks.leadUnread.value = 0
      const { w: w2 } = await mountLayout('/leads')
      const item2 = w2.findAll('.el-menu-item').find((i) => i.attributes('data-path') === '/leads')!
      expect(item2.find('.menu-dot').exists()).toBe(false)
    })

    it('超过 99 显示 99+；其它菜单项不挂角标', async () => {
      mocks.leadUnread.value = 120
      const { w } = await mountLayout('/leads')
      const item = w.findAll('.el-menu-item').find((i) => i.attributes('data-path') === '/leads')!
      expect(item.find('.menu-dot').text()).toBe('99+')
      expect(w.findAll('.menu-dot').length).toBe(1)
    })

    it('挂载与切页都会刷新未读；平台超管未选企业时不查并清零', async () => {
      const { w, router } = await mountLayout('/leads')
      expect(mocks.refreshLeadUnread).toHaveBeenCalled()
      mocks.refreshLeadUnread.mockClear()
      await router.push('/employees')
      await nextTick()
      expect(mocks.refreshLeadUnread).toHaveBeenCalled()

      mocks.refreshLeadUnread.mockClear()
      auth.isPlatform = true
      tenant.needPick = true
      mocks.leadUnread.value = 5
      await mountLayout('/leads')
      expect(mocks.refreshLeadUnread).not.toHaveBeenCalled()
      expect(mocks.leadUnread.value).toBe(0)
      w.unmount()
    })
  })

  it('提醒未送达（0099 / 第一百六十八轮）：todoNotifyFailed 为真时显示补授权引导，可关闭', async () => {
    auth.todoNotifyFailed = false
    const normal = await mountLayout('/leads')
    expect(normal.w.find('.todo-failed-banner').exists()).toBe(false)
    normal.w.unmount()

    auth.todoNotifyFailed = true
    const { w } = await mountLayout('/leads')
    const banner = w.find('.todo-failed-banner')
    expect(banner.exists()).toBe(true)
    expect(banner.text()).toContain('上次微信提醒未送达')
    expect(banner.text()).toContain('补充授权')
    expect(banner.attributes('data-type')).toBe('warning')
    await w.find('.el-alert-close').trigger('click')
    expect(w.find('.todo-failed-banner').exists()).toBe(false)
    auth.todoNotifyFailed = false
  })
})

describe('layout/AdminLayout 全局快捷跳转（⌘/Ctrl+K）', () => {
  beforeEach(() => {
    auth.isPlatform = false
    mocks.contentSecEnabled = true
    mocks.isPhone = false
  })

  async function openByShortcut() {
    const e = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })
    window.dispatchEvent(e)
    await nextTick()
    return e
  }

  it('顶栏按钮与 Ctrl+K 都能打开面板；企业管理员看不到平台管理项', async () => {
    const { w } = await mountLayout('/stats')
    expect(w.find('.cmd-trigger').exists()).toBe(true)
    await w.find('.cmd-trigger').trigger('click')
    expect(w.find('.cmd-dialog').exists()).toBe(true)
    expect(w.findAll('.cmd-group').map((g) => g.text())).not.toContain('平台管理')
    await openByShortcut() // 再按一次收起
    expect(w.find('.cmd-dialog').exists()).toBe(false)
    await openByShortcut()
    expect(w.find('.cmd-dialog').exists()).toBe(true)
    w.unmount()
  })

  it('平台超管能搜到平台管理项，选中后真的跳转路由', async () => {
    auth.isPlatform = true
    const { w, router } = await mountLayout('/stats')
    await openByShortcut()
    await w.find('input.cmd-input').setValue('CDN')
    expect(w.findAll('.cmd-item').map((i) => i.text()).join('|')).toContain('存储与分发')
    await w.findAll('.cmd-item')[0].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/platform/storage-profiles')
    expect(w.find('.cmd-dialog').exists()).toBe(false)
    w.unmount()
  })

  it('内容安全总闸关闭时，快捷跳转与侧栏同步隐藏该入口', async () => {
    mocks.contentSecEnabled = false
    const { w } = await mountLayout('/stats')
    await w.find('.cmd-trigger').trigger('click')
    await w.find('input.cmd-input').setValue('内容安全')
    expect(w.find('.cmd-empty').exists()).toBe(true)
    w.unmount()
  })
})
