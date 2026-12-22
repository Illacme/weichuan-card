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
import { onImgFail, thumbnailURL } from '../../../utils/thumb'
import { isRichText, plainTextPreview } from '../../../utils/richtext'
import { clearUnsavedAlert, syncUnsavedAlert } from '../../../utils/unsavedGuard'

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

// 主图按类型取：案例封面优先、缺封面回退图集首图；分类与服务取图标。
function primaryImage(kind: Kind, row: any): string {
  if (kind === 'projects') {
    return row.cover || (Array.isArray(row.album) && row.album[0]) || ''
  }
  return row.icon || ''
}

// 列表只做「识别 + 进入」：原始行原样保留给 CRUD，另算一份视图行给 WXML。
// 视图行只承担四件事：① 序号与特殊态胶囊（默认「显示中」不占位置）；
// ② 正文摘要化（富文本绝不把 <p>/<img src> 摊在卡片里）；
// ③ 主图缩略图（先派生 _thumb，加载失败再回退原图）；
// ④ 首尾排序禁用态、拖拽高亮与锁定分类的删除入口收口。
function buildViewRows(kind: Kind, list: any[], dragId = 0): any[] {
  return list.map((row, index) => {
    const raw = primaryImage(kind, row)
    const view: any = {
      ...row,
      index,
      orderNo: index + 1,
      orderText: index + 1 < 10 ? '0' + (index + 1) : String(index + 1),
      canUp: index > 0,
      canDown: index < list.length - 1,
      dragging: !!dragId && Number(row.id) === Number(dragId),
      thumbFull: raw ? assetUrl(raw) : '',
      thumb: raw ? assetUrl(thumbnailURL(raw)) : '',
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

// 按住拖动的瞬时状态不入 data：它只在一次手势内有效，松手即清。
// DEFAULT_ROW_HEIGHT 是 px 兜底值（约 192rpx，贴合真机卡片高度），
// 真机测量到实际行高后覆盖；兜底过大需要拖很远才换位，手感会发钝。
const DEFAULT_ROW_HEIGHT = 96
let dragState: {
  kind: Kind
  origin: any[]
  index: number
  startY: number
  rowHeight: number
} | null = null

// 编辑器打开时的字段快照：只比对真正可编辑的字段，改回原值自动解除返回确认。
const EDITABLE_FIELDS = [
  'id', 'kind', 'name', 'title', 'sort', 'icon', 'isLocked', 'enabled',
  'categoryId', 'summary', 'detail', 'cover', 'album', 'isHomeFeatured', 'content',
]
let editorInitial = ''

function editorSnapshot(ed: any): string {
  if (!ed) return ''
  const o: any = {}
  EDITABLE_FIELDS.forEach((k) => {
    o[k] = ed[k]
  })
  return JSON.stringify(o)
}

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
    thumbFail: [] as string[],
    editor: null as any,
    dragActive: false,
    dragId: 0,
    saving: false,
    imgUploading: false,
    imgFail: '',
    albumFail: [] as string[],
    iconPreview: '',
    coverPreview: '',
    albumPreview: [] as string[],
  },

  onImgFail,

  // 列表主图两级兜底：缩略图不存在先换原图，原图也坏了才记进 thumbFail 隐藏，
  // 避免出现裂图或整块空白占位。
  onListThumbError(e: any) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const idx = Number(ds.idx)
    const src = String(ds.src || '')
    const full = String(ds.full || '')
    const thumb = String(ds.thumb || '')
    if (!Number.isInteger(idx) || idx < 0 || !this.data.viewRows[idx]) return
    if (src === thumb && full && full !== thumb) {
      if (this.data.viewRows[idx].thumb === full) return
      const rows = this.data.viewRows.slice()
      rows[idx] = { ...rows[idx], thumb: full }
      this.setData({ viewRows: rows })
      return
    }
    onImgFail.call(this, { currentTarget: { dataset: { fail: ds.fail || 'thumbFail', idx, src } } })
  },

  onShow() {
    if (!hasAdminToken()) {
      wx.redirectTo({ url: LOGIN_PAGE })
      return
    }
    this.setData({ ready: true })
    void this.load()
  },

  onUnload() {
    clearUnsavedAlert()
    guard.cancel()
    dragState = null
    editorInitial = ''
  },

  syncLeaveAlert() {
    syncUnsavedAlert(editorSnapshot(this.data.editor) !== editorInitial)
  },

  onPullDownRefresh() {
    void this.load().finally(() => wx.stopPullDownRefresh())
  },

  onRetry() {
    void this.load()
  },

  syncViewRows() {
    const kind = this.data.section as Kind
    this.setData({ viewRows: buildViewRows(kind, (this.data[kind] as any[]) || [], this.data.dragId) })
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
      this.setData({ categories, projects, services, categoryNames, thumbFail: [] })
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
    dragState = null
    editorInitial = ''
    clearUnsavedAlert()
    this.setData({ section, editor: null, dragActive: false, dragId: 0, thumbFail: [] })
    this.syncViewRows()
  },

  onAddTap() {
    const ed = blankEditor(this.data.section)
    editorInitial = editorSnapshot(ed)
    clearUnsavedAlert()
    this.setData({
      editor: ed,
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
    editorInitial = editorSnapshot(ed)
    clearUnsavedAlert()
    this.setData({
      editor: ed, imgFail: '', albumFail: [],
      iconPreview: assetUrl(ed.icon), coverPreview: assetUrl(ed.cover),
      albumPreview: (Array.isArray(ed.album) ? ed.album : []).map((u: string) => assetUrl(u)),
    })
  },

  onEditorCancel() {
    editorInitial = ''
    clearUnsavedAlert()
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
    this.syncLeaveAlert()
  },

  onEditorToggle(e: any) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const field = ds.field
    if (!field) return
    const ed = this.data.editor
    if (!ed) return
    this.setData({ editor: { ...ed, [field]: !!(e.detail && e.detail.value) } })
    this.syncLeaveAlert()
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
    this.syncLeaveAlert()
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
      this.syncLeaveAlert()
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
    this.syncLeaveAlert()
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
    this.syncLeaveAlert()
  },

  // 排序统一走 1-based 全量提交；rollback 是拖拽前的列表快照，
  // 失败时先本地回滚，避免用户看到「拖成功了」但刷新后又弹回旧顺序。
  async applySort(kind: Kind, list: any[], rollback?: any[]) {
    const items = list.map((x, i) => ({ id: Number(x.id), sort: i + 1 }))
    const revert = () => {
      if (!rollback) return
      this.setData({ [kind]: rollback }, () => this.syncViewRows())
    }
    try {
      const r = await adminRequest('PUT', '/api/admin/' + kind + '/sort', items)
      if (r.code === 401) {
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '排序保存失败', icon: 'none' })
        revert()
        void this.load()
        return
      }
      wx.showToast({ title: '顺序已更新', icon: 'success' })
    } catch {
      wx.showToast({ title: '排序保存失败，请重试', icon: 'none' })
      revert()
      void this.load()
    }
  },

  onMoveTap(e: any) {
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
    this.setData({ [kind]: list, viewRows: buildViewRows(kind, list) })
    void this.applySort(kind, list)
  },

  // 按住 ⋮⋮ 拖动：catchtouchmove 只绑在手柄上，页面其余区域照常滚动。
  // 手指跨过半行即换位，viewRows 实时重排；松手才提交一次 /sort。
  onDragStart(e: any) {
    if (this.data.editor || dragState) return
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const kind = this.data.section
    const idx = Number(ds.idx)
    const list = (this.data[kind] as any[]) || []
    if (!Number.isInteger(idx) || idx < 0 || idx >= list.length || list.length < 2) return
    const y = e && e.touches && e.touches[0] ? Number(e.touches[0].clientY) : 0
    dragState = { kind, origin: list.slice(), index: idx, startY: y, rowHeight: DEFAULT_ROW_HEIGHT }
    this.setData({ dragActive: true, dragId: Number(list[idx].id) })
    this.syncViewRows()
    if (typeof wx.vibrateShort === 'function') wx.vibrateShort({ type: 'light' })
    this.measureRows()
  },

  measureRows() {
    if (typeof wx.createSelectorQuery !== 'function') return
    try {
      wx.createSelectorQuery().selectAll('.ac-row').boundingClientRect((rects: any[]) => {
        if (!dragState || !Array.isArray(rects) || rects.length < 2) return
        const heights = rects.map((r) => Number(r && r.height) || 0).filter((h) => h > 0)
        if (heights.length) {
          dragState.rowHeight = heights.reduce((a, b) => a + b, 0) / heights.length
        }
      }).exec()
    } catch {
      // 模拟器不支持节点查询时用默认行高兜底，不影响拖拽主流程
    }
  },

  onDragMove(e: any) {
    if (!dragState || !e || !e.touches || !e.touches[0]) return
    const y = Number(e.touches[0].clientY)
    if (!Number.isFinite(y)) return
    const kind = dragState.kind
    if (kind !== this.data.section) return
    const list = (this.data[kind] as any[]).slice()
    const step = Math.round((y - dragState.startY) / dragState.rowHeight)
    const target = Math.max(0, Math.min(list.length - 1, dragState.index + step))
    if (target === dragState.index) return
    const moved = list.splice(dragState.index, 1)[0]
    list.splice(target, 0, moved)
    dragState.index = target
    dragState.startY = y
    this.setData({ [kind]: list })
    this.syncViewRows()
  },

  onDragEnd() {
    const state = dragState
    if (!state) return
    dragState = null
    this.setData({ dragActive: false, dragId: 0 })
    this.syncViewRows()
    const list = (this.data[state.kind] as any[]) || []
    const changed = list.length === state.origin.length &&
      list.some((x, i) => Number(x.id) !== Number(state.origin[i] && state.origin[i].id))
    if (!changed) return
    void this.applySort(state.kind, list, state.origin)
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
      editorInitial = ''
      clearUnsavedAlert()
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
