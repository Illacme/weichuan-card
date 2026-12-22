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
import { getCompanyId, setCompanyId } from '../../utils/tenant'
import { SOURCE_COMPANY_ID } from '../../utils/sourceConfig'
import { onImgFail } from '../../utils/thumb'

interface PortalCompany {
  id: number
  name: string
  shortName: string
  logo: string
}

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
    companies: [] as PortalCompany[],
    filtered: [] as PortalCompany[],
    // 按行号记下加载失败的企业 LOGO 地址，失败即回落到「企」字占位
    logoFailList: [] as string[],
    keyword: '',
    loading: false,
    error: false,
    // 企业列表一次拉取后缓存，重复打开弹层直接本地复用，不再每次请求网络
    companiesLoaded: false,
  },
  lifetimes: {
    attached() {
      void this.refresh()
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
    async onOpen() {
      if (!this.data.platform) return
      const companies = this.data.companies as PortalCompany[]
      if (this.data.companiesLoaded && !this.data.error && companies.length > 0) {
        this.setData({
          visible: true, keyword: '', filtered: companies, logoFailList: [],
          loading: false, error: false,
        })
        return
      }
      this.setData({ visible: true, keyword: '', loading: true, error: false })
      await this.loadCompanies()
    },
    async loadCompanies() {
      if (!this.data.platform) return
      try {
        const r: any = await request('GET', '/api/public/portal-companies')
        const list = r && r.code === 0 && Array.isArray(r.data) ? r.data : []
        const companies = list.map((c: PortalCompany) => ({
          ...c,
          logo: assetUrl(c.logo),
        }))
        this.setData({
          companies, filtered: companies, logoFailList: [],
          loading: false, error: list.length === 0, companiesLoaded: companies.length > 0,
        })
      } catch {
        this.setData({ loading: false, error: true, companiesLoaded: false })
      }
    },
    onClose() {
      this.setData({ visible: false })
    },
    onClearSearch() {
      this.setData({ keyword: '', filtered: this.data.companies, logoFailList: [] })
    },
    onSearch(e: any) {
      // 保留原始输入给 input.value，避免中文输入法组字时被 trim/小写回写打断；
      // 仅用归一化后的关键词做本地过滤，不重复发请求。
      const raw = String((e && e.detail && e.detail.value) || '')
      const kw = raw.trim().toLowerCase()
      const companies = this.data.companies as PortalCompany[]
      const filtered = kw
        ? companies.filter((c) =>
            String(c.shortName || '').toLowerCase().includes(kw) ||
            String(c.name || '').toLowerCase().includes(kw) ||
            String(c.id) === kw
          )
        : companies
      // 过滤后下标会重排，清掉按行号记录的 LOGO 失败标记
      this.setData({ keyword: raw, filtered, logoFailList: [] })
    },
    async onPick(e: any) {
      const id = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || 0
      if (id <= 0) return
      const picked = (this.data.companies as PortalCompany[]).find((c) => c.id === id)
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
