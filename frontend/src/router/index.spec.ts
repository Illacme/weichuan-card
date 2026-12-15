import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, beforeEach } from 'vitest'
import { createRouter, createMemoryHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { routes, registerGuards } from '@/router/index'
import { isValidWhitelabelCode } from '@/utils/loginBrand'

// 路由守卫是后台的第一道门：未登录不得进、企业管理员不得进平台级页面。
// 后端还有中间件兜底，但「能点进去再被 403」和「压根进不去」是两种体验，
// 所以这里把每一条门禁都钉死。
//
// 做法：用真实 routes（保留 meta）+ 桩组件 + 内存 history 组装一个测试路由，
// 再把生产同一个 registerGuards 挂上去——测的就是线上那段逻辑，不是复制品。

const stub = { template: '<div />' }

function stubComponents(list: RouteRecordRaw[]): RouteRecordRaw[] {
  return list.map((r) => ({
    ...r,
    component: stub,
    children: r.children ? stubComponents(r.children as RouteRecordRaw[]) : undefined,
  })) as RouteRecordRaw[]
}

function makeRouter() {
  const r = createRouter({
    history: createMemoryHistory(),
    routes: stubComponents(routes as unknown as RouteRecordRaw[]),
  })
  registerGuards(r)
  return r
}

// 登录态按 localStorage 初始化（store 的 state 直接读它）
function setSession(opt: { loggedIn: boolean; isPlatform?: boolean; companyId?: number }) {
  localStorage.clear()
  if (opt.loggedIn) {
    localStorage.setItem('admin_loggedin', '1')
    localStorage.setItem('admin_user', 'tester')
    localStorage.setItem('admin_is_platform', opt.isPlatform ? '1' : '0')
    localStorage.setItem('admin_company_id', String(opt.companyId ?? 0))
  }
}

async function goto(r: ReturnType<typeof makeRouter>, path: string) {
  await r.push(path)
  return r.currentRoute.value.path
}

describe('路由守卫', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('未登录访问后台页面 → 跳登录页', async () => {
    setSession({ loggedIn: false })
    const r = makeRouter()
    expect(await goto(r, '/employees')).toBe('/login')
    expect(await goto(r, '/content/categories')).toBe('/login')
  })

  it('未登录访问登录页 → 放行（否则永远登不进去）', async () => {
    setSession({ loggedIn: false })
    const r = makeRouter()
    expect(await goto(r, '/login')).toBe('/login')
  })

  it('已登录访问登录页 → 回后台首页（/ 再重定向到默认业务页）', async () => {
    setSession({ loggedIn: true, isPlatform: true })
    const r = makeRouter()
    expect(await goto(r, '/login')).toBe('/apply/open')
  })

  it('已登录访问普通页面 → 放行', async () => {
    setSession({ loggedIn: true, isPlatform: false, companyId: 5 })
    const r = makeRouter()
    expect(await goto(r, '/employees')).toBe('/employees')
    expect(await goto(r, '/content/projects')).toBe('/content/projects')
  })

  it('企业管理员访问平台级页面 → 挡回审核页', async () => {
    setSession({ loggedIn: true, isPlatform: false, companyId: 5 })
    const r = makeRouter()
    for (const p of ['/companies', '/platform/settings', '/platform/accounts', '/platform/audit-logs', '/platform/cdn-refresh']) {
      expect(await goto(r, p)).toBe('/apply/open')
    }
  })

  it('平台超管访问平台级页面 → 放行', async () => {
    setSession({ loggedIn: true, isPlatform: true, companyId: 0 })
    const r = makeRouter()
    expect(await goto(r, '/companies')).toBe('/companies')
    expect(await goto(r, '/platform/settings')).toBe('/platform/settings')
  })

  it('旧 CDN 刷新链接重定向到模块的缓存刷新页签', async () => {
    setSession({ loggedIn: true, isPlatform: true, companyId: 0 })
    const r = makeRouter()
    expect(await goto(r, '/platform/cdn-refresh')).toBe('/platform/storage-profiles')
    expect(r.currentRoute.value.query.tab).toBe('refresh')
  })

  it('绑定管理两类管理员都放行（企业管理员要能解绑本企业员工）', async () => {
    // 反查是平台超管专属，但清单 / 解绑是两类管理员共用的；误标 platformOnly
    // 会把企业管理员整页挡在门外。页面内再按 auth.isPlatform 收窄反查入口。
    for (const s of [
      { loggedIn: true, isPlatform: false, companyId: 5 },
      { loggedIn: true, isPlatform: true, companyId: 0 },
    ]) {
      setSession(s)
      const r = makeRouter()
      expect(await goto(r, '/wechat-bindings')).toBe('/wechat-bindings')
    }
  })

  it('未知路径 → 落到默认页而不是白屏', async () => {
    setSession({ loggedIn: true, isPlatform: true })
    const r = makeRouter()
    expect(await goto(r, '/no/such/page')).toBe('/apply/open')
  })

  it('退出登录后立刻重新生效（store 状态与门禁同步）', async () => {
    setSession({ loggedIn: true, isPlatform: true })
    const r = makeRouter()
    expect(await goto(r, '/companies')).toBe('/companies')

    const { useAuthStore } = await import('@/store/auth')
    useAuthStore().logout()
    // 换一个路径 push：跳到当前所在路由时 vue-router 视为重复导航、不会再跑守卫
    expect(await goto(r, '/employees')).toBe('/login')
  })
})

// 白标登录 /<白标码> 是「登录页白标」（只改品牌，不切租户）。
// 运营分享的是根路径短链（如 https://域名/langhui）：地址始终保持短链；
// 保留名/非法格式不能当白标码；未登录门禁与全局登录页照旧。
describe('白标登录 /<白标码>', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('未登录访问 /langhui → 直接进入白标登录页（地址保持短链）', async () => {
    setSession({ loggedIn: false })
    const r = makeRouter()
    await r.push('/langhui')
    expect(r.currentRoute.value.path).toBe('/langhui')
    expect(r.currentRoute.value.name).toBe('whitelabel-login')
    expect(r.currentRoute.value.params.code).toBe('langhui')
  })

  it('静态路由优先：/stats、/employees 不被白标段吞掉', async () => {
    setSession({ loggedIn: false })
    const r = makeRouter()
    expect(await goto(r, '/stats')).toBe('/login')
    expect(await goto(r, '/employees')).toBe('/login')
  })

  it('保留名 /platform 与非法格式 /no_such 不当作白标码（不渲染白标登录页）', async () => {
    setSession({ loggedIn: false })
    const r = makeRouter()
    expect(await goto(r, '/platform')).toBe('/login')
    expect(await goto(r, '/no_such')).toBe('/login')
  })

  it('已登录访问 /langhui → 回后台默认页', async () => {
    setSession({ loggedIn: true, isPlatform: true })
    const r = makeRouter()
    expect(await goto(r, '/langhui')).toBe('/apply/open')
  })

  it('未登录访问受保护页：记住过白标码则回 /<白标码>', async () => {
    setSession({ loggedIn: false })
    localStorage.setItem('admin_login_company', 'langhui')
    const r = makeRouter()
    await r.push('/employees')
    expect(r.currentRoute.value.path).toBe('/langhui')
    expect(r.currentRoute.value.params.code).toBe('langhui')
  })

  it('记住的白标码是保留名/非法时忽略，回普通登录页', async () => {
    setSession({ loggedIn: false })
    for (const bad of ['stats', 'no_such']) {
      localStorage.setItem('admin_login_company', bad)
      const r = makeRouter()
      await r.push('/employees')
      expect(r.currentRoute.value.path, bad).toBe('/login')
    }
  })
})

// 路由表本身也要守：新增平台级页面时忘了标 platformOnly，
// 企业管理员就会在侧边栏看到并点进去（前端放行、后端才拦，体验割裂）。
describe('路由表 meta', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('平台管理分组的页面全部标了 platformOnly', () => {
    const flat: RouteRecordRaw[] = []
    const walk = (list: any[]) => {
      for (const r of list) {
        flat.push(r)
        if (r.children) walk(r.children)
      }
    }
    walk(routes as any[])
    const platformPages = flat.filter((r) => r.meta && r.meta.group === '平台管理')
    expect(platformPages.length).toBeGreaterThan(0)
    for (const p of platformPages) {
      expect(p.meta!.platformOnly, `${String(p.path)} 缺 platformOnly`).toBe(true)
    }
  })

  it('登录页与白标登录页标记为公开，其余页面都不公开', () => {
    const flat: RouteRecordRaw[] = []
    const walk = (list: any[]) => {
      for (const r of list) {
        flat.push(r)
        if (r.children) walk(r.children)
      }
    }
    walk(routes as any[])
    const withPath = flat.filter((r) => typeof r.path === 'string' && r.path)
    expect(withPath.filter((r) => r.meta?.public).map((r) => r.path)).toEqual(['/login', '/:code'])
  })

  it('路由表里所有顶级静态路径段都不可用作白标码（新增页面不许被白标吞掉）', () => {
    const segs = new Set<string>()
    const walk = (list: any[]) => {
      for (const r of list) {
        const p = String(r.path || '')
        if (p && !p.includes('pathMatch') && !p.startsWith(':')) {
          const seg = p.split('/').filter(Boolean)[0]
          if (seg && !seg.includes(':')) segs.add(seg)
        }
        if (r.children) walk(r.children)
      }
    }
    walk(routes as any[])
    // 量尺非空：至少包含 login / companies / platform 等顶级段
    expect(segs.size).toBeGreaterThan(5)
    for (const seg of segs) {
      expect(isValidWhitelabelCode(seg), `顶级路径 ${seg} 未列入白标保留名`).toBe(false)
    }
  })

  it('审核管理组的两处菜单名用现行口径，旧名不许回贴', () => {
    const flat: RouteRecordRaw[] = []
    const walk = (list: any[]) => {
      for (const r of list) {
        flat.push(r)
        if (r.children) walk(r.children)
      }
    }
    walk(routes as any[])
    const byPath = (p: string) => flat.find((r) => String(r.path).endsWith(p))
    expect(byPath('apply/modify')?.meta?.title, '修改审核标题丢了').toBe('修改审核')
    expect(byPath('wechat-bindings')?.meta?.title, '绑定管理标题丢了').toBe('绑定管理')

    // 量尺有读数：读侧边栏源码（紧凑菜单不渲染 key 文本，静态读更稳）
    const layout = readFileSync(
      resolve(process.cwd(), 'src/layout/AdminLayout.vue'),
      'utf8',
    )
    expect(layout.length).toBeGreaterThan(200)
    expect(layout).toContain("path: '/apply/modify', title: '修改审核'")
    expect(layout).toContain("path: '/wechat-bindings', title: '绑定管理'")
    expect(layout).not.toContain('名片修改审核')
    expect(layout).not.toContain('微信绑定管理')
  })

  it('每个业务页都有标题（侧边栏与面包屑靠它）', () => {
    const missing: string[] = []
    const walk = (list: any[]) => {
      for (const r of list) {
        // 只校验业务页（有分组的才是侧边栏里的页面）；'/' 是布局壳、pathMatch 是兜底路由
        const p = String(r.path || '')
        if (p && p !== '/' && !p.includes('pathMatch') && r.meta?.group && !r.meta?.title) {
          missing.push(p)
        }
        if (r.children) walk(r.children)
      }
    }
    walk(routes as any[])
    expect(missing).toEqual([])
  })
})
