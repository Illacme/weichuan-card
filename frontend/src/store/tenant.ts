import { defineStore } from 'pinia'
import { listCompanyOptions, type CompanyOption } from '@/api/tenants'
import { getCompanyInfo } from '@/api/content'
import { setCompanyScope } from './companyScope'

/**
 * 「当前正在管理的企业」——平台超管的跨租户视角。
 *
 * 背景：多租户后台有两级身份。
 *   - 企业管理员：数据天然只有本企业一份，无需选择；
 *   - 平台超管：可见全部租户，但「企业内容 / 数据统计 / 审核管理」这些页面一次只能对着
 *     一家企业看和改。缺了这个选择器，平台超管打开企业内容页会被后端兜到 1 号企业
 *     （零数据的商用版里 1 号企业可能根本不存在），改着 B 家资料写进别人家。
 *
 * 存下来的 currentId 只影响**请求参数**（见 store/companyScope.ts 与 api/request.ts 的
 * 请求拦截器），不改任何身份或权限——后端仍按令牌里的 company_id 鉴权，
 * 企业管理员永远只能碰自己那家。
 */
const LS_KEY = 'admin_scope_company_id'

/**
 * 企业 logo 的请求序号。平台超管连续切企业时，先发的请求可能后回来；
 * 不加序号，旧企业的 logo 会盖掉新企业的，顶栏显示的和页面里的数据不是一家。
 */
let logoFetchSeq = 0

/**
 * 进行中的企业列表请求（非响应式，放模块级）。
 *
 * 为什么需要它：AdminLayout 的 onMounted 里有两处 ensureLoaded ——
 * 一处是 /api/admin/me 回来后（身份确认是平台超管时），紧跟着一处是兜底预取。
 * 前者没有 await，两次调用落在同一帧里，此时 loaded 还是 false，
 * 只看 loaded 就会发出**两个完全相同**的请求。刷新一次后台白跑一次往返，
 * 而且两个响应的到达顺序不确定，先到的先写 state，纯属浪费。
 */
let inflight: Promise<void> | null = null

// 请求序号：关键字远程搜索可以连发多次，全量预取也可能与搜索同时在飞。
// 不加序号的话，先发的全量请求后回来会把「按关键字搜到的候选」整个盖掉，
// 用户点中的企业其实不在当前列表里，而 currentId 已经写下去了——
// 后续所有 /api/admin 请求都会带着错的 companyId。只认最后一次发出的请求。
let fetchSeq = 0

export const useTenantStore = defineStore('tenant', {
  state: () => ({
    /** 候选企业（平台超管才有值；关键字搜索时被替换为搜索结果）。轻量全量接口，不受分页上限 */
    companies: [] as CompanyOption[],
    /** 满足当前关键字的企业总数（全量接口下 = companies.length，保留供界面/测试读取） */
    total: 0,
    loading: false,
    loaded: false,
    /**
     * 上一次拉取是否失败。
     * 单独一个字段是必要的：`loaded` 在 catch 里也会置 true（表示「拉过了，别再自动拉」），
     * 光看它分不清「拉到了 0 家」和「拉失败了」——前者该显示「没有匹配的企业」，
     * 后者该允许重试。选择器靠它决定展开时要不要重新请求。
     */
    error: false,
    keyword: '',
    /** 当前管理的企业 id；0 = 未选择 */
    currentId: Number(localStorage.getItem(LS_KEY) || 0) || 0,
    /**
     * 顶栏显示的企业 logo（来自 company-info.logo，后端已解析成可访问 URL）。
     * 不持久化：企业换 logo 后刷新即取新值，且不会把上一家企业的图带到下一会话。
     */
    companyLogo: '',
    /**
     * 本次会话的身份：平台超管才需要选企业。
     * 初值取 localStorage，是为了让「刷新页面后第一帧」就能算对 needPick ——
     * 子页面在挂载时立刻发请求，等 /api/admin/me 回来再判断已经晚了。
     * AdminLayout 的 setup 会再同步一次（服务端为准）。
     */
    isPlatform: localStorage.getItem('admin_is_platform') === '1',
    /** 企业管理员自己的企业 id（平台超管为 0，仅用于展示） */
    ownCompanyId: 0,
  }),
  getters: {
    current: (s): CompanyOption | null => s.companies.find((c) => c.id === s.currentId) || null,
    /** 顶栏展示名：优先简称（与侧边栏品牌名同源），没设简称用全名 */
    currentName(): string {
      const c = this.current
      return c ? c.shortName || c.name : ''
    },
    /** 平台超管还没选企业：企业内容/统计/审核/员工页据此显示空态 */
    needPick: (s) => s.isPlatform && s.currentId <= 0,
    /** 企业太多时提示「只列出前 N 家，输入关键字搜索」 */
    truncated: (s) => s.total > s.companies.length,
  },
  actions: {
    /**
     * 身份确定后同步（登录成功 / 刷新后 hydrate / 登出）。
     * 企业管理员固定「本企业」且不注入 companyId——后端本来就只认他自己的企业，
     * 多传一个参数只会让「谁在收窄」这件事变得含糊。
     */
    syncIdentity(isPlatform: boolean, ownCompanyId: number) {
      this.isPlatform = isPlatform
      this.ownCompanyId = ownCompanyId
      if (!isPlatform) {
        this.currentId = ownCompanyId
        this.companies = []
        this.loaded = false
        this.error = false
      }
      setCompanyScope(this.currentId, isPlatform)
    },

    /**
     * 拉候选企业（平台超管专用）。
     * force=false 时只在未加载过时拉一次——顶栏选择器每个页面都要用，不能每次挂载都打一次接口。
     */
    async ensureLoaded(force = false) {
      if (!this.isPlatform) return
      if (this.loaded && !force) return
      // 复用进行中的请求而不是再发一个：调用方拿到的都是同一个 promise，
      // 各自的 .then 仍然在数据到位后执行（AdminLayout 靠它判断要不要跳 /companies）。
      if (inflight && !force) return inflight
      const run = this.fetch(this.keyword)
      inflight = run
      void run.finally(() => {
        if (inflight === run) inflight = null
      })
      return run
    },

    /** 关键字远程搜索（下拉里输入时调用）；空关键字回到全量列表 */
    async search(keyword: string) {
      if (!this.isPlatform) return
      const kw = keyword.trim()
      // 同一关键字的请求已在飞就不再发一次。展开下拉（remote-method('') 的副作用）
      // 与 ensureLoaded 会在同一帧撞在一起，不去重就是一次多余请求 + 一次空态闪烁。
      if (this.loading && kw === this.keyword) return
      this.keyword = kw
      await this.fetch(kw)
    },

    async fetch(keyword: string) {
      const seq = ++fetchSeq
      this.loading = true
      try {
        // 轻量全量接口：一次拿全部企业（不受 maxPageSize=100 限制），
        // 关键字仍走服务端过滤。企业管理页的重接口另有人用，这里不碰。
        const list = await listCompanyOptions(keyword || undefined)
        if (seq !== fetchSeq) return // 已有更新的搜索，旧结果一律丢弃
        this.companies = list
        this.total = list.length
        this.loaded = true
        this.error = false
        // 选中的企业已不存在（被删 / 换了数据库 / 关键字搜索把结果过滤掉了）：
        // 关键字搜索时不做校正，否则一输入就被清空。
        if (!keyword && this.currentId > 0 && !this.companies.some((c) => c.id === this.currentId)) {
          this.setCurrent(0)
        }
      } catch {
        if (seq !== fetchSeq) return // 旧请求失败不该把新请求标成失败
        // 拉取失败不清空已有候选：顶栏选择器宁可显示旧列表，也不要突然变空让人以为企业没了。
        // loaded 仍置 true（避免每次展开都自动重打接口），但要记下 error，
        // 让选择器知道「这不是真的没有企业，是没拉到」，从而允许重试。
        this.loaded = true
        this.error = true
      } finally {
        if (seq === fetchSeq) this.loading = false
      }
    },

    /**
     * 顶栏企业 logo：取「当前管理的企业」在公司信息页配的 logo。
     * 后端 company-info 出口已把裸键解析成可访问 URL，这里直接用，不再自行拼前缀。
     */
    async loadCompanyLogo() {
      const seq = ++logoFetchSeq
      // 平台超管没选企业时后端会兜到 defaultCompanyID(1)。不拦的话顶栏会显示
      // 1 号企业的 logo，而页面里什么企业数据都没有——把别家标识挂在本会话上，
      // 宁可不显示。
      if (this.isPlatform && this.currentId <= 0) {
        this.companyLogo = ''
        return
      }
      try {
        const info = await getCompanyInfo()
        if (seq !== logoFetchSeq) return // 切企业了，旧响应作废
        this.companyLogo = (info?.logo || '').trim()
      } catch {
        if (seq !== logoFetchSeq) return
        // logo 只是品牌点缀，取不到就隐藏；不要弹错打断正常操作
        this.companyLogo = ''
      }
    },

    /** 切换当前企业（0 = 取消选择） */
    setCurrent(id: number) {
      this.currentId = id > 0 ? id : 0
      if (this.currentId > 0) localStorage.setItem(LS_KEY, String(this.currentId))
      else localStorage.removeItem(LS_KEY)
      setCompanyScope(this.currentId, this.isPlatform)
    },

    /** 登出：连同 localStorage 一起清，换人登录不该继承上一个人的视角 */
    clear() {
      this.companies = []
      this.total = 0
      this.loaded = false
      this.error = false
      this.keyword = ''
      // 登出后不该让下一个人复用上一个会话的请求结果
      inflight = null
      // 让上一个会话在飞的请求回来后直接被丢弃，不再写回已清空的 store
      fetchSeq++
      logoFetchSeq++
      this.isPlatform = false
      this.ownCompanyId = 0
      this.currentId = 0
      this.companyLogo = ''
      localStorage.removeItem(LS_KEY)
      setCompanyScope(0, false)
    },
  },
})
