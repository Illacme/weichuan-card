import { createRouter, createWebHistory } from 'vue-router'
import type { Router, RouteLocation } from 'vue-router'
import { useAuthStore } from '@/store/auth'
import { isValidWhitelabelCode, savedLoginCompany } from '@/utils/loginBrand'

export const routes = [
  {
    path: '/login',
    name: 'login',
    component: () => import('@/views/Login.vue'),
    meta: { public: true },
  },
  {
    path: '/',
    component: () => import('@/layout/AdminLayout.vue'),
    // 根路径落默认业务页；白标入口是根路径第一段 /<白标码>（独立路由，不经过这里）。
    redirect: '/apply/open',
    children: [
      {
        path: 'apply/open',
        name: 'apply-open',
        component: () => import('@/views/ApplyOpen.vue'),
        meta: { title: '开通审核', group: '审核管理' },
      },
      {
        path: 'apply/modify',
        name: 'apply-modify',
        component: () => import('@/views/ApplyModify.vue'),
        meta: { title: '修改审核', group: '审核管理' },
      },
      {
        path: 'employees',
        name: 'employees',
        component: () => import('@/views/Employees.vue'),
        meta: { title: '员工管理', group: '审核管理' },
      },
      {
        // 绑定管理（P1）：集中清单 + 代解绑两类管理员都要用，所以**故意不标
        // platformOnly**——企业管理员要能解绑本企业员工。只有「按 openid 反查」
        // 是平台超管专属，页面内按 auth.isPlatform 收窄那一块入口。
        path: 'wechat-bindings',
        name: 'wechat-bindings',
        component: () => import('@/views/WechatBindings.vue'),
        meta: { title: '绑定管理', group: '审核管理' },
      },
      {
        // 内容安全：图片违规的检测记录与处置（异步检测 → 消息推送回调 → 人工下架）。
        // 放在「审核管理」组而不是「平台管理」：企业管理员也要处置自己企业的图，
        // 而平台管理组是 platformOnly（企业管理员看不到）。
        path: 'content-sec',
        name: 'content-sec',
        component: () => import('@/views/platform/ContentSec.vue'),
        meta: { title: '内容安全', group: '审核管理' },
      },
      {
        path: 'stats',
        name: 'stats',
        component: () => import('@/views/Stats.vue'),
        meta: { title: '名片统计', group: '数据统计' },
      },
      {
        path: 'leads',
        name: 'leads',
        component: () => import('@/views/Leads.vue'),
        meta: { title: '访客线索', group: '数据统计' },
      },
      {
        // 线索转化看板：把访客 → 留资 → 跟进 → 成交 串成一张图；与「访客线索」
        // 同属数据统计组，前者看漏斗与转化、后者看单条线索的跟进。
        path: 'lead-funnel',
        name: 'lead-funnel',
        component: () => import('@/views/LeadFunnel.vue'),
        meta: { title: '线索转化', group: '数据统计' },
      },
      {
        path: 'content/company-info',
        name: 'company-info',
        component: () => import('@/views/content/CompanyInfo.vue'),
        meta: { title: '公司信息', group: '企业内容' },
      },
      {
        path: 'content/company-profile',
        name: 'company-profile',
        component: () => import('@/views/content/CompanyProfile.vue'),
        meta: { title: '公司简介', group: '企业内容' },
      },
      {
        path: 'content/categories',
        name: 'categories',
        component: () => import('@/views/content/Categories.vue'),
        meta: { title: '业绩分类', group: '企业内容' },
      },
      {
        path: 'content/projects',
        name: 'projects',
        component: () => import('@/views/content/Projects.vue'),
        meta: { title: '项目案例', group: '企业内容' },
      },
      {
        path: 'content/services',
        name: 'services',
        component: () => import('@/views/content/Services.vue'),
        meta: { title: '业务服务', group: '企业内容' },
      },
      {
        path: 'content/honors',
        name: 'honors',
        component: () => import('@/views/content/Honors.vue'),
        meta: { title: '资质荣誉', group: '企业内容' },
      },
      {
        // 旧路径「自定义字段」已并入小程序设置第五页签：低频配置不占一级菜单，
        // 文档 / 收藏 / 聊天记录里的旧链接仍要能落到对应页签。不带 meta.group。
        path: 'content/custom-fields',
        name: 'custom-fields',
        redirect: { path: '/content/mp-settings', query: { tab: 'custom-fields' } },
      },
      {
        // 小程序端的「访客第一眼」：入口（先落到哪一页）+ 首页样式（那一页怎么排）。
        // 两者是不同接口、不同保存动作，但同属一个心智模型——企业管理员配的是
        // 「客户打开小程序看到什么」，拆成两个菜单项时客户要自己去猜哪项影响哪里。
        path: 'content/mp-settings',
        name: 'mp-settings',
        component: () => import('@/views/content/MpSettings.vue'),
        meta: { title: '小程序设置', group: '企业内容' },
      },
      {
        // 消息通知（第 172 轮整合）：群机器人广播与企微自建应用定向提醒收进同一菜单的
        // 两个页签，都是「线索提醒发到哪」的外部通道；旧链接重定向到对应 ?tab=。
        path: 'content/notify',
        name: 'notify',
        component: () => import('@/views/content/NotifySettings.vue'),
        meta: { title: '消息通知', group: '企业内容' },
      },
      {
        // 旧路径兼容：群机器人通知（0100 → 第 170 轮扩展钉钉 / 飞书）
        path: 'content/wecom',
        redirect: { path: '/content/notify', query: { tab: 'bot' } },
      },
      {
        // 旧路径兼容：企微自建应用定向提醒（0103）
        path: 'content/wecom-app',
        redirect: { path: '/content/notify', query: { tab: 'app' } },
      },
      {
        // 旧路径「我的行业包」已并入小程序设置第四页签：独立菜单去掉后，文档、
        // 收藏、聊天记录里的旧链接仍要能落到对应页签。不带 meta.group —— 它不再是菜单项。
        path: 'content/my-industry-pack',
        name: 'my-industry-pack',
        redirect: { path: '/content/mp-settings', query: { tab: 'industry-pack' } },
      },
      // 旧路径保留重定向：文档、收藏、聊天记录里的链接不能失效。
      // 不带 meta.group —— 它们不在侧边栏，加了会让「路由↔菜单」守门用例误判。
      {
        path: 'content/home-layout',
        name: 'home-layout',
        redirect: { path: '/content/mp-settings', query: { tab: 'appearance' } },
      },
      {
        path: 'content/mp-entry',
        name: 'mp-entry',
        redirect: { path: '/content/mp-settings', query: { tab: 'entry' } },
      },
      {
        // 运营看板（平台超管专属）：跨企业看同一区间内的活跃度 / 线索 / 成交 / 授权到期 /
        // 存储，服务续费与客户成功。只读聚合，不选企业视角（不在 COMPANY_SCOPED 里）。
        path: 'platform/overview',
        name: 'platform-overview',
        component: () => import('@/views/platform/PlatformOverview.vue'),
        meta: { title: '运营看板', group: '平台管理', platformOnly: true },
      },
      {
        // 企业管理（多租户）：仅平台超级管理员可见可访问
        path: 'companies',
        name: 'companies',
        component: () => import('@/views/Companies.vue'),
        meta: { title: '企业管理', group: '平台管理', platformOnly: true },
      },
      {
        // 行业运营：一个菜单入口，两个页签（行业包配置 / 行业看板数据），沿用
        // 「小程序设置」的多页签模式。两页仍是独立组件，只是导航聚合——不混进
        // 同一页 body，配置页不会被看板的日期/维度交互压重。
        // 不并进「小程序设置」：那是租户自己的外观与内容配置，这里都是平台侧资产，
        // 权限口径与生命周期不同（platformOnly）。
        path: 'platform/industry',
        name: 'industry-hub',
        component: () => import('@/views/platform/IndustryHub.vue'),
        meta: { title: '行业运营', group: '平台管理', platformOnly: true },
      },
      {
        // 旧路径保留为重定向：文档/聊天里发过的 /platform/industry-packs 不失效。
        // 不标 group，避免它继续出现在侧栏；保留 platformOnly 守卫。
        path: 'platform/industry-packs',
        name: 'industry-packs',
        redirect: { path: '/platform/industry', query: { tab: 'packs' } },
        meta: { title: '行业包', platformOnly: true },
      },
      {
        // 同上：旧行业看板路径重定向到「行业看板」页签。
        path: 'platform/industry-dashboard',
        name: 'industry-dashboard',
        redirect: { path: '/platform/industry', query: { tab: 'dashboard' } },
        meta: { title: '行业看板', platformOnly: true },
      },
      {
        // 旧独立入口保留为重定向：手动清缓存已并进「存储与分发 → CDN 缓存刷新」页签。
        // 不标 group，避免它继续出现在侧栏；保留 platformOnly 守卫，防止绕过权限。
        path: 'platform/cdn-refresh',
        name: 'cdn-refresh',
        redirect: '/platform/storage-profiles?tab=refresh',
        meta: { title: 'CDN 缓存刷新', platformOnly: true },
      },
      {
        // 存储与分发：多套文件存储 / CDN 分发 + 全局与企业绑定 + 一键迁移。
        // 与系统设置里遗留的平铺存储项并存：新部署走本模块，旧项保留给存量配置。
        path: 'platform/storage-profiles',
        name: 'storage-profiles',
        component: () => import('@/views/platform/StorageProfiles.vue'),
        meta: { title: '存储与分发', group: '平台管理', platformOnly: true },
      },
      {
        // 系统设置：把产品运行参数（品牌名 / 上传限制 / 小程序码 TTL / 特性开关等）
        // 从「代码写死」收敛为后台可维护项，保存即时生效、无需重启。
        // 密钥类仍留环境变量，仅平台超级管理员可见可访问
        path: 'platform/settings',
        name: 'settings',
        component: () => import('@/views/platform/Settings.vue'),
        meta: { title: '系统设置', group: '平台管理', platformOnly: true },
      },
      {
        // 企业注册审核：平台级小程序访客自助注册企业的申请队列（通过 = 建企业+管理员+试用）。
        // 跨企业，不进 COMPANY_SCOPED，平台超管专属。
        path: 'platform/company-registers',
        name: 'company-registers',
        component: () => import('@/views/platform/CompanyRegisterApply.vue'),
        meta: { title: '企业注册审核', group: '平台管理', platformOnly: true },
      },
      {
        // 账号管理：平台超管账号的改名 / 新增 / 重置密码 / 删除。
        // 初始超管由后端按 ADMIN_USER 一次性 seed，此前没有改用户名的入口。
        path: 'platform/accounts',
        name: 'accounts',
        component: () => import('@/views/platform/Accounts.vue'),
        meta: { title: '账号管理', group: '平台管理', platformOnly: true },
      },
      {
        // 操作日志：后台写操作与登录失败留痕（只读查询）。
        path: 'platform/audit-logs',
        name: 'audit-logs',
        component: () => import('@/views/platform/AuditLogs.vue'),
        meta: { title: '操作日志', group: '平台管理', platformOnly: true },
      },
      {
        // 备份与恢复：看备份状态（三件套齐不齐、多新鲜）+ 临时补一份 + 下载。
        // 恢复不在这一页：它是破坏性操作，必须走 scripts/restore.sh 的确认流程。
        path: 'platform/backup',
        name: 'backup',
        component: () => import('@/views/platform/Backup.vue'),
        meta: { title: '备份与恢复', group: '平台管理', platformOnly: true },
      },
    ],
  },
  {
    // 白标登录：根路径 /<白标码>（如 /langhui）直接渲染登录页并带上该企业品牌，
    // 地址始终是短链（不跳到 /login?xxx）。静态路由（/login、/employees…）优先匹配，
    // 这里只兜住其余单段路径，且 beforeEnter 只放行格式合法、非保留名的码；
    // 其余（/platform 前缀、乱输的单段路径）与旧兜底一致落 /apply/open。
    path: '/:code',
    name: 'whitelabel-login',
    component: () => import('@/views/Login.vue'),
    meta: { public: true },
    beforeEnter: (to: RouteLocation) => {
      const code = typeof to.params.code === 'string' ? to.params.code : ''
      return isValidWhitelabelCode(code) ? true : { path: '/apply/open' }
    },
  },
  {
    path: '/:pathMatch(.*)*',
    // 未知路径落默认页（不再需要保留参数：白标入口已是根路径第一段）。
    redirect: '/apply/open',
  },
]

export const router = createRouter({
  history: createWebHistory(),
  routes,
})

// registerGuards 挂路由守卫，抽成函数是为了单测能用内存 history + 桩组件
// 单独验证门禁（不必真的加载每一个页面组件，也不依赖浏览器 history）。
// 门禁是后台的第一道防线：未登录 / 越权访问必须在前端就被挡住
// （后端还有 AuthMiddleware / PlatformAdminMiddleware 兜底，双保险）。
export function registerGuards(r: Router) {
  r.beforeEach((to) => {
    const auth = useAuthStore()
    if (!to.meta.public && !auth.loggedIn) {
      // 曾命中过白标码就回 /<白标码>：登录后过期/退出再回登录页仍保持该企业品牌，
      // 只影响品牌与跳转路径，不改认证与权限。记忆里的码若已不可用（保留名/非法格式）
      // 或从没命中过，则回普通登录页（全局品牌）。
      const code = savedLoginCompany()
      return { path: code && isValidWhitelabelCode(code) ? `/${code}` : '/login' }
    }
    if (auth.loggedIn && (to.path === '/login' || to.name === 'whitelabel-login')) {
      return { path: '/' }
    }
    if (to.meta.platformOnly && !auth.isPlatform) {
      return { path: '/apply/open' }
    }
  })
}

registerGuards(router)

export default router
