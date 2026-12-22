// 小程序管理员「名片内容」自助维护：业绩分类 / 案例 / 服务（首版第一层，纯文本）。
//
// 后端 /api/admin/{categories,projects,services} 早已挂 admin JWT + targetCompanyID，
// 企业管理员只能改自己企业，审计自动落库，端上零后端改动。
//
// 关键约束：
//   - 分类的 icon/isLocked、案例的 cover/album/isHomeFeatured、服务的 icon 不在手机上露出，
//     但后端是整行覆盖，编辑时必须从列表行原样带回去，否则改个名字就把图清空；
//   - 列表 GET 用 latestGuard 防旧响应盖新响应，写操作（POST/PUT/DELETE）绝不接 signal；
//   - 401 立即跳登录页，不让管理员把「令牌失效」误判成「保存没生效」。
import { adminRequest, hasAdminToken } from '../../../utils/adminRequest'
import { pickAdminImages } from '../../../utils/adminImage'
import { LOGIN_PAGE } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'
import { assetUrl } from '../../../utils/request'
import { onImgFail } from '../../../utils/thumb'
import { isRichText, plainTextPreview } from '../../../utils/richtext'

const KINDS = ['categories', 'projects', 'services'] as const
type Kind = (typeof KINDS)[number]

const DELETE_TITLES: Record<Kind, string> = {
  categories: '删除业绩分类',
  projects: '删除案例',
  services: '删除业务服务',
}

function blankEditor(kind: Kind): any {
  return {
    kind,
    id: 0,
    name: '',
    title: '',
    sort: '0',
    icon: '',
    isLocked: false,
    enabled: true,
    categoryId: 0,
    categoryIndex: 0,
    summary: '',
    detail: '',
    cover: '',
    album: [],
    isHomeFeatured: false,
    content: '',
    richLocked: false,
  }
}

function isKind(v: unknown): v is Kind {
  return KINDS.indexOf(v as Kind) >= 0
}

// 列表只做「识别 + 进入」：原始行原样保留给 CRUD，另算一份视图行给 WXML。
// 视图行只承担三件事：① 序号与特殊态胶囊（默认「显示中」不占位置）；
// ② 正文摘要化（富文本绝不把 <p>/<img src> 摊在卡片里）；
// ③ 首尾排序禁用态与锁定分类的删除入口收口。
function buildViewRows(kind: Kind, list: any[]): any[] {
  return list.map((row, index) => {
    const view: any = {
      ...row,
      index,
      orderNo: index + 1,
      orderText: index + 1 < 10 ? '0' + (index + 1) : String(index + 1),
      canUp: index > 0,
      canDown: index < list.length - 1,
      badges: [],
      previewText: '',
      richText: false,
      lockedDelete: false,
    }
    if (kind === 'categories') {
      if (row.enabled === false) view.badges.push('已停用')
      if (row.isLocked) view.badges.push('已锁定')
      view.lockedDelete = !!row.isLocked
    } else if (kind === 'projects') {
      if (row.enabled === false) view.badges.push('已停用')
      if (row.isHomeFeatured) view.badges.push('首页精选')
      view.richText = isRichText(row.detail)
      const body = plainTextPreview(row.detail, 60)
      // 一句话简介优先；缺简介时退到详细介绍的纯文本摘要
      view.previewText = row.summary ? plainTextPreview(row.summary, 60) : body
    } else {
      view.richText = isRichText(row.content)
      view.previewText = plainTextPreview(row.content, 60)
    }
    return view
  })
}

const guard = latestGuard()

Page({
  data: {
    ready: false,
    section: 'categories' as Kind,
    loading: true,
    error: '',
    categories: [] as any[],
    projects: [] as any[],
    services: [] as any[],
    categoryNames: {} as Record<string, string>,
    viewRows: [] as any[],
    editor: null as any,
    saving: false,
    imgUploading: false,
    imgFail: '',
    albumFail: [] as string[],
    iconPreview: '',
    coverPreview: '',
    albumPreview: [] as string[],
  },

  onImgFail,

  onShow() {
    if (!hasAdminToken()) {
      wx.redirectTo({ url: LOGIN_PAGE })
      return
    }
    this.setData({ ready: true })
    void this.load()
  },

  onUnload() {
    guard.cancel()
  },

  onPullDownRefresh() {
    void this.load().finally(() => wx.stopPullDownRefresh())
  },

  onRetry() {
    void this.load()
  },

  syncViewRows() {
    const kind = this.data.section as Kind
    this.setData({ viewRows: buildViewRows(kind, (this.data[kind] as any[]) || []) })
  },

  async load() {
    const sig = guard.next()
    this.setData({ loading: true, error: '' })
    try {
      const [cr, pr, sr] = await Promise.all([
        adminRequest('GET', '/api/admin/categories', undefined, sig),
        adminRequest('GET', '/api/admin/projects', undefined, sig),
        adminRequest('GET', '/api/admin/services', undefined, sig),
      ])
      if (!guard.isCurrent(sig)) return
      for (const r of [cr, pr, sr]) {
        if (r.code === 401) {
          wx.redirectTo({ url: LOGIN_PAGE })
          return
        }
        if (r.code !== 0) {
          this.setData({ error: r.msg || '加载失败' })
          return
        }
      }
      const categories = ((cr as any).data || []) as any[]
      const projects = ((pr as any).data || []) as any[]
      const services = ((sr as any).data || []) as any[]
      const categoryNames: Record<string, string> = {}
      categories.forEach((c) => {
        categoryNames[String(c.id)] = c.name
      })
      this.setData({ categories, projects, services, categoryNames })
      this.syncViewRows()
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      this.setData({ error: '网络异常，请下拉刷新重试' })
    } finally {
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false })
    }
  },

  onSectionChange(e: any) {
    const section = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.section
    if (!isKind(section)) return
    this.setData({ section, editor: null })
    this.syncViewRows()
  },

  onAddTap() {
    this.setData({
      editor: blankEditor(this.data.section),
      imgFail: '', albumFail: [], iconPreview: '', coverPreview: '', albumPreview: [],
    })
  },

  onEditTap(e: any) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const kind = ds.kind
    const id = Number(ds.id)
    if (!isKind(kind) || !id) return
    const source = this.data[kind] as any[]
    const row = source.find((x) => Number(x.id) === id)
    if (!row) return
    const ed = blankEditor(kind)
    ed.id = id
    if (kind === 'categories') {
      ed.name = row.name || ''
      ed.icon = row.icon || ''
      ed.isLocked = !!row.isLocked
      ed.enabled = row.enabled !== false
      ed.sort = String(row.sort == null ? 0 : row.sort)
    } else if (kind === 'projects') {
      ed.name = row.name || ''
      ed.categoryId = Number(row.categoryId) || 0
      ed.summary = row.summary || ''
      ed.detail = row.detail || ''
      ed.cover = row.cover || ''
      ed.album = Array.isArray(row.album) ? row.album.slice() : []
      ed.isHomeFeatured = !!row.isHomeFeatured
      ed.enabled = row.enabled !== false
      ed.sort = String(row.sort == null ? 0 : row.sort)
      ed.richLocked = isRichText(row.detail)
      const idx = this.data.categories.findIndex((c) => Number(c.id) === ed.categoryId)
      ed.categoryIndex = idx >= 0 ? idx : 0
    } else {
      ed.title = row.title || ''
      ed.icon = row.icon || ''
      ed.content = row.content || ''
      ed.sort = String(row.sort == null ? 0 : row.sort)
      ed.richLocked = isRichText(row.content)
    }
    this.setData({
      editor: ed, imgFail: '', albumFail: [],
      iconPreview: assetUrl(ed.icon), coverPreview: assetUrl(ed.cover),
      albumPreview: (Array.isArray(ed.album) ? ed.album : []).map((u: string) => assetUrl(u)),
    })
  },

  onEditorCancel() {
    this.setData({ editor: null })
  },

  onEditorInput(e: any) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const field = ds.field
    if (!field) return
    const ed = this.data.editor
    if (!ed) return
    // 富文本只读：textarea 不渲染，任何试图从别处写入 detail/content 的值都要挡住。
    if (ed.richLocked && (field === 'detail' || field === 'content')) return
    this.setData({ editor: { ...ed, [field]: e.detail && e.detail.value } })
  },

  onEditorToggle(e: any) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const field = ds.field
    if (!field) return
    const ed = this.data.editor
    if (!ed) return
    this.setData({ editor: { ...ed, [field]: !!(e.detail && e.detail.value) } })
  },

  onCategoryPick(e: any) {
    const ed = this.data.editor
    if (!ed) return
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const raw = ds.value != null ? ds.value : (e && e.detail && e.detail.value)
    const idx = Number(raw)
    const cats = this.data.categories
    const cat = Number.isInteger(idx) && idx >= 0 && idx < cats.length ? cats[idx] : null
    const categoryId = cat ? Number(cat.id) : (Number.isInteger(idx) && idx > 0 ? idx : 0)
    const categoryIndex = cat ? idx : 0
    this.setData({ editor: { ...ed, categoryId, categoryIndex } })
  },

  async pickFor(field: 'icon' | 'cover' | 'album') {
    if (this.data.imgUploading) return
    const ed = this.data.editor
    if (!ed) return
    this.setData({ imgUploading: true })
    try {
      const r = await pickAdminImages(field === 'album' ? 9 : 1)
      if (r.canceled) return
      if (r.loginExpired) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (!r.ok) {
        wx.showToast({ title: r.msg || '上传失败', icon: 'none' })
        return
      }
      const cur = this.data.editor
      if (!cur) return
      if (field === 'album') {
        const album = (Array.isArray(cur.album) ? cur.album : []).concat(r.urls).slice(0, 9)
        this.setData({
          editor: { ...cur, album }, albumFail: [],
          albumPreview: album.map((u: string) => assetUrl(u)),
        })
      } else {
        this.setData({
          editor: { ...cur, [field]: r.urls[0] }, imgFail: '',
          [field + 'Preview']: assetUrl(r.urls[0]),
        })
      }
      wx.showToast({ title: '已选择，点保存生效', icon: 'none' })
    } finally {
      this.setData({ imgUploading: false })
    }
  },

  onChooseIcon() {
    void this.pickFor('icon')
  },

  onRemoveIcon() {
    const ed = this.data.editor
    if (!ed) return
    this.setData({ editor: { ...ed, icon: '' }, imgFail: '', iconPreview: '' })
  },

  onChooseCover() {
    void this.pickFor('cover')
  },

  onChooseAlbum() {
    void this.pickFor('album')
  },

  onRemoveAlbum(e: any) {
    const ed = this.data.editor
    if (!ed || !Array.isArray(ed.album)) return
    const idx = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.idx)
    if (!Number.isInteger(idx) || idx < 0 || idx >= ed.album.length) return
    const album = ed.album.slice()
    album.splice(idx, 1)
    this.setData({
      editor: { ...ed, album }, albumFail: [],
      albumPreview: album.map((u: string) => assetUrl(u)),
    })
  },

  async onMoveTap(e: any) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const kind = ds.kind
    const id = Number(ds.id)
    const dir = Number(ds.dir)
    if (!isKind(kind) || !id || (dir !== -1 && dir !== 1)) return
    const list = (this.data[kind] as any[]).slice()
    const idx = list.findIndex((x) => Number(x.id) === id)
    const next = idx + dir
    if (idx < 0 || next < 0 || next >= list.length) return
    const moved = list[idx]
    list[idx] = list[next]
    list[next] = moved
    const items = list.map((x, i) => ({ id: Number(x.id), sort: i + 1 }))
    this.setData({ [kind]: list, viewRows: buildViewRows(kind, list) })
    try {
      const r = await adminRequest('PUT', '/api/admin/' + kind + '/sort', items)
      if (r.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '排序保存失败', icon: 'none' })
        void this.load()
        return
      }
      wx.showToast({ title: '顺序已更新', icon: 'success' })
    } catch {
      wx.showToast({ title: '排序保存失败，请重试', icon: 'none' })
      void this.load()
    }
  },

  async onEditorSave() {
    const ed = this.data.editor
    // 不因后台刷新 in-flight 拦住用户的显式保存：load 只更新列表，不碰 editor。
    if (!ed || this.data.saving) return
    const kind = ed.kind as Kind
    if (!isKind(kind)) return

    let body: any
    if (kind === 'categories') {
      const name = String(ed.name || '').trim()
      if (!name) {
        wx.showToast({ title: '分类名称不能为空', icon: 'none' })
        return
      }
      body = {
        name,
        sort: Number(ed.sort) || 0,
        icon: ed.icon || '',
        isLocked: !!ed.isLocked,
        enabled: !!ed.enabled,
      }
    } else if (kind === 'projects') {
      const name = String(ed.name || '').trim()
      if (!name) {
        wx.showToast({ title: '案例名称不能为空', icon: 'none' })
        return
      }
      body = {
        categoryId: Number(ed.categoryId) || 0,
        name,
        summary: String(ed.summary || ''),
        detail: String(ed.detail || ''),
        cover: ed.cover || '',
        album: Array.isArray(ed.album) ? ed.album : [],
        isHomeFeatured: !!ed.isHomeFeatured,
        enabled: !!ed.enabled,
        sort: Number(ed.sort) || 0,
      }
    } else {
      const title = String(ed.title || '').trim()
      if (!title) {
        wx.showToast({ title: '服务名称不能为空', icon: 'none' })
        return
      }
      body = {
        title,
        icon: ed.icon || '',
        content: String(ed.content || ''),
        sort: Number(ed.sort) || 0,
      }
    }

    const base = '/api/admin/' + kind
    const method = ed.id ? 'PUT' : 'POST'
    const path = ed.id ? base + '/' + ed.id : base
    this.setData({ saving: true })
    try {
      // 写操作不接 signal：取消一次加载不等于撤销后端写入。
      const r = await adminRequest(method, path, body)
      if (r.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '保存失败', icon: 'none' })
        return
      }
      wx.showToast({ title: '已保存', icon: 'success' })
      this.setData({ editor: null })
      void this.load()
    } catch {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    } finally {
      this.setData({ saving: false })
    }
  },

  // 删除是低频高危操作，收进「更多」action sheet，必须多一步明确选择才进二次确认。
  onMoreTap(e: any) {
    wx.showActionSheet({
      itemList: ['删除'],
      itemColor: '#C0392B',
      success: (r: any) => {
        if (r && r.tapIndex === 0) this.onDeleteTap(e)
      },
    })
  },

  onDeleteTap(e: any) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const kind = ds.kind
    const id = Number(ds.id)
    if (!isKind(kind) || !id) return
    const name = String(ds.name || '')
    wx.showModal({
      title: DELETE_TITLES[kind],
      content: `确定删除「${name}」吗？删除后不可恢复，名片上将不再显示。`,
      confirmText: '删除',
      confirmColor: '#C0392B',
      success: (r: any) => {
        if (r && r.confirm) void this.doDelete(kind, id)
      },
    })
  },

  async doDelete(kind: Kind, id: number) {
    try {
      const r = await adminRequest('DELETE', '/api/admin/' + kind + '/' + id)
      if (r.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '删除失败', icon: 'none' })
        return
      }
      wx.showToast({ title: '已删除', icon: 'success' })
      void this.load()
    } catch {
      wx.showToast({ title: '删除失败，请重试', icon: 'none' })
    }
  },
})
