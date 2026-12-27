// 平台版「所属企业」切换条 + 搜索选择弹层（组件）。
//
// 平台包服务多家企业，员工登录 / 自助申请 / 「我的」页都必须先明确「我属于哪家企业」：
// 没有这一层，用户只能先找到企业名片、点进某位员工名片粘滞租户，再折返登录/申请；
// 更糟的是门户选了 A 企业却只逛了名片墙时粘滞仍为 0，登录会静默落到缺省租户。
//
// 企业候选完全信任 /api/public/portal-companies（与门户同一份三档白名单、仅运营中企业），
// 组件自己不做任何按 ID 范围的二次过滤；选中后写 utils/tenant 粘滞并派发 change，
// 由页面刷新品牌 / 订阅模板 / 申请目标企业。独立版由编译期 SOURCE_COMPANY_ID 锁死，
// 整条不渲染、不发任何请求。
import { request, assetUrl } from '../../utils/request'
import {
  fetchPortalCompaniesPage,
  PORTAL_PAGE_SIZE,
  type PortalCompany,
} from '../../utils/portalCompanies'
import { getCompanyId, setCompanyId } from '../../utils/tenant'
import { SOURCE_COMPANY_ID } from '../../utils/sourceConfig'
import { onImgFail } from '../../utils/thumb'
import { logoPlaceholderLines } from '../../utils/logoLines'

// 企业切换列表项的视图形态：logoLines 是展示期派生的简称分行，不进共享缓存
type PortalCompanyView = PortalCompany & { logoLines: string[] }

// 搜索防抖：先用当前已加载页做即时本地过滤，180ms 后再走服务端搜索
const SEARCH_DEBOUNCE_MS = 180

Component({
  options: { addGlobalClass: true },
  properties: {
    // 左侧行标签：登录页「所属企业」/ 申请页「申请加入」/「我的」页「当前企业」
    label: { type: String, value: '所属企业' },
  },
  data: {
    platform: SOURCE_COMPANY_ID === 0,
    currentId: 0,
    currentName: '',
    currentLogo: '',
    logoFail: '',
    visible: false,
    companies: [] as PortalCompanyView[],
    filtered: [] as PortalCompanyView[],
    // 按行号记下加载失败的企业 LOGO 地址，失败即回落到企业简称占位
    logoFailList: [] as string[],
    keyword: '',
    page: 1,
    total: 0,
    hasMore: false,
    loading: false,
    loadingMore: false,
    error: false,
  },
  lifetimes: {
    attached() {
      void this.refresh()
    },
    detached() {
      this.clearSearchTimer()
    },
  },
  methods: {
    onImgFail,
    noop() {},
    // 读当前粘滞企业的简称与 LOGO；未选企业时保持空，由 WXML 显示「请选择所属企业」
    async refresh() {
      if (!this.data.platform) return
      const cid = getCompanyId()
      if (cid <= 0) {
        this.setData({ currentId: 0, currentName: '', currentLogo: '', logoFail: '' })
        return
      }
      try {
        const r: any = await request('GET', '/api/company')
        const d = (r && r.code === 0 && r.data) || {}
        const name = String(d.shortName || d.name || '').trim() || ('企业 ' + cid)
        this.setData({ currentId: cid, currentName: name, currentLogo: assetUrl(d.logo), logoFail: '' })
      } catch {
        this.setData({ currentId: cid, currentName: '企业 ' + cid, currentLogo: '', logoFail: '' })
      }
    },
    clearSearchTimer() {
      if (this._searchTimer) {
        clearTimeout(this._searchTimer)
        this._searchTimer = null
      }
    },
    async onOpen() {
      if (!this.data.platform) return
      // 与门户页共享同一份按 (cv, q, page, size) 失效的分页缓存：
      // 同会话从门户进来后打开弹层，首屏直接命中缓存、零网络。
      this.setData({ visible: true, keyword: '', loading: true, error: false })
      await this.loadPage(1, true)
    },
    async loadPage(page: number, reset: boolean, force = false) {
      if (!this.data.platform || this.data.loadingMore) return
      this.setData(reset ? { loading: true, error: false, loadingMore: false } : { loadingMore: true })
      try {
        const res = await fetchPortalCompaniesPage({
          q: this.data.keyword,
          page,
          size: PORTAL_PAGE_SIZE,
          force: force || this.data.error,
        })
        const list = (reset ? res.list : (this.data.companies as PortalCompanyView[]).concat(res.list))
          .map((c) => ({ ...c, logoLines: logoPlaceholderLines(c.shortName || c.name || '企', 2) }))
        this.setData({
          companies: list,
          filtered: list,
          page: res.page,
          total: res.total,
          hasMore: res.hasMore,
          logoFailList: reset ? [] : this.data.logoFailList,
          loading: false,
          loadingMore: false,
          error: false,
        })
      } catch {
        this.setData({ loading: false, loadingMore: false, error: reset })
      }
    },
    onLoadMore() {
      if (this.data.hasMore && !this.data.loading && !this.data.loadingMore) {
        void this.loadPage(this.data.page + 1, false)
      }
    },
    onClose() {
      this.clearSearchTimer()
      this.setData({ visible: false })
    },
    onClearSearch() {
      this.clearSearchTimer()
      this.setData({ keyword: '' })
      void this.loadPage(1, true)
    },
    onSearch(e: any) {
      // 保留原始输入给 input.value，避免中文输入法组字时被 trim/小写回写打断；
      // 先用已加载页即时本地过滤，防抖 180ms 后再走服务端 q 搜索（覆盖未加载的企业）。
      const raw = String((e && e.detail && e.detail.value) || '')
      const kw = raw.trim().toLowerCase()
      const companies = this.data.companies as PortalCompanyView[]
      const filtered = kw
        ? companies.filter((c) =>
            String(c.shortName || '').toLowerCase().includes(kw) ||
            String(c.name || '').toLowerCase().includes(kw) ||
            String(c.id) === kw
          )
        : companies
      // 过滤后下标会重排，清掉按行号记录的 LOGO 失败标记
      this.setData({ keyword: raw, filtered, logoFailList: [] })
      this.clearSearchTimer()
      this._searchTimer = setTimeout(() => {
        this._searchTimer = null
        void this.loadPage(1, true)
      }, SEARCH_DEBOUNCE_MS)
    },
    async onPick(e: any) {
      const id = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || 0
      if (id <= 0) return
      this.clearSearchTimer()
      const picked = (this.data.companies as PortalCompanyView[]).find((c) => c.id === id)
      const name = (picked && (picked.shortName || picked.name)) || ('企业 ' + id)
      setCompanyId(id)
      this.setData({
        visible: false,
        currentId: id,
        currentName: name,
        currentLogo: picked ? picked.logo : '',
        logoFail: '',
      })
      this.triggerEvent('change', { companyId: id, company: picked || null })
    },
  },
})
