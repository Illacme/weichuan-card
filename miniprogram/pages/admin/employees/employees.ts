// 小程序端「企业管理 → 员工管理」。
//
// 手机上闭环：新增员工、启停、重置密码、五项功能授权、少数字段快改。
// 新增露出姓名/手机/职位/座机/邮箱，备用手机号由主手机号行右侧「+ 备用手机号」
// 展开（与申请开通员工账号页同一交互，默认收起，收起时清空避免暗数据）：
// 手机号同时是登录账号，必填；头像不露出但创建时显式传空串，后端 normalizeResourceRef 会收敛。
// 快改只露出姓名 / 手机 / 职位 / 座机四个字段，phone2 / email / avatar 不露出但
// 会原样回传，避免整对象保存时被后端清空。
//
// 新增员工与重置密码都会回一次性初始密码：统一自动复制完整交接文本，
// 剪贴板被拒时降级弹窗展示，绝不让管理员逐字抄或截图转发。
//
// 所有请求走 adminRequest（adminToken），租户边界由 JWT 保证；
// 列表 GET 接 latestGuard，写操作不接 signal（取消点击不等于撤销后端动作）。
import { adminRequest, hasAdminToken } from '../../../utils/adminRequest'
import { LOGIN_PAGE } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded } from '../../../utils/latest'
import { accountShareText, copyAccountShare } from '../../../utils/accountShare'
import { clearUnsavedAlert, syncUnsavedAlert } from '../../../utils/unsavedGuard'

const ENTRY_KEYS = ['showPosterEntry', 'showTeamEntry', 'showStatEntry', 'showAdminEntry', 'showLeadEntry']

function blankEntries(): any {
  return {
    showPosterEntry: false,
    showTeamEntry: false,
    showStatEntry: false,
    showAdminEntry: false,
    showLeadEntry: false,
  }
}

// 后端 PUT /api/admin/employees/:id 是全字段覆盖：缺字段会写空串。
// 所以端上只露出四个常用字段，其余三个仍必须跟着回传。
function blankEdit(): any {
  return {
    name: '', phone: '', title: '', landline: '',
    phone2: '', email: '', avatar: '',
  }
}

function blankCreate(): any {
  return { name: '', phone: '', phone2: '', email: '', title: '', landline: '' }
}

const CREATE_FIELDS = ['name', 'phone', 'phone2', 'email', 'title', 'landline']
const guard = latestGuard()

// 弹层草稿快照：改动后按返回键由微信原生确认拦一下，取消/保存后立即解除。
let createInitial = ''
let editInitial = ''

function snapshot(obj: any, fields: string[]): string {
  const out: any = {}
  fields.forEach((k) => { out[k] = obj && obj[k] != null ? obj[k] : '' })
  return JSON.stringify(out)
}

Page({
  data: {
    ready: false,
    status: 'all',
    statuses: [
      { key: 'all', label: '全部' },
      { key: 'enabled', label: '启用' },
      { key: 'disabled', label: '停用' },
    ],
    list: [] as any[],
    page: 1,
    size: 20,
    total: 0,
    hasMore: false,
    loading: true,
    loadingMore: false,
    error: '',
    moreError: '',
    acting: 0,
    entriesVisible: false,
    entriesId: 0,
    entries: blankEntries(),
    editVisible: false,
    editId: 0,
    editForm: blankEdit(),
    createVisible: false,
    createForm: blankCreate(),
    // 备用手机号输入框是否展开：与 pages/apply/open 一致，默认收起，
    // 由「手机」行右侧「+ 备用手机号」切换，收起时清空 createForm.phone2
    showCreatePhone2: false,
    createSaving: false,
  },

  onShow() {
    if (!hasAdminToken()) {
      wx.redirectTo({ url: LOGIN_PAGE })
      return
    }
    this.setData({ ready: true })
    void this.load(1, true)
  },

  onUnload() {
    clearUnsavedAlert()
    createInitial = ''
    editInitial = ''
    guard.cancel()
  },

  syncLeaveAlert() {
    const dirty =
      (this.data.createVisible && snapshot(this.data.createForm, CREATE_FIELDS) !== createInitial) ||
      (this.data.editVisible && snapshot(this.data.editForm, Object.keys(blankEdit())) !== editInitial)
    syncUnsavedAlert(dirty)
  },

  onPullDownRefresh() {
    void this.load(1, true).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (!this.data.hasMore || this.data.loadingMore || this.data.loading) return
    void this.load(this.data.page + 1, false)
  },

  onStatusChange(e: any) {
    const status = e.currentTarget.dataset.status
    if (!status || status === this.data.status) return
    this.setData({ status, list: [], total: 0 })
    void this.load(1, true)
  },

  onRetry() {
    void this.load(1, true)
  },

  onRetryMore() {
    void this.load(this.data.page + 1, false)
  },

  async load(page: number, reset: boolean) {
    const sig = guard.next()
    this.setData(reset ? { loading: true, error: '', moreError: '' } : { loadingMore: true, moreError: '' })
    const query: any = { page, size: this.data.size }
    if (this.data.status !== 'all') query.status = this.data.status
    try {
      const r = await adminRequest('GET', '/api/admin/employees', query, sig)
      if (!guard.isCurrent(sig)) return
      if (r.code === 401) {
        clearUnsavedAlert()
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        const msg = r.msg || '加载失败'
        this.setData(reset ? { error: msg, list: [], total: 0 } : { moreError: msg })
        return
      }
      const rows = Array.isArray(r.data) ? (r.data as any[]) : []
      const merged = reset ? rows : this.data.list.concat(rows)
      const total = Number((r as any).total) || 0
      this.setData({
        list: merged,
        total,
        page,
        hasMore: merged.length < total,
      })
    } catch (e) {
      if (isSuperseded(e) || !guard.isCurrent(sig)) return
      this.setData(reset ? { error: '网络异常，请下拉刷新重试' } : { moreError: '加载更多失败，点击重试' })
    } finally {
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false, loadingMore: false })
    }
  },

  onCreateTap() {
    if (this.data.createSaving) return
    const form = blankCreate()
    createInitial = snapshot(form, CREATE_FIELDS)
    clearUnsavedAlert()
    this.setData({ createVisible: true, createForm: form, showCreatePhone2: false })
  },

  // 「+ 备用手机号」/「×」：与申请开通员工账号页同一交互。
  // 收起时顺手清空已填内容，避免「看不见但仍被提交」的暗数据；
  // 清空后草稿可能回到初始态，因此同步一次离开确认。
  onToggleCreatePhone2() {
    const show = !this.data.showCreatePhone2
    const createForm = { ...this.data.createForm }
    if (!show) createForm.phone2 = ''
    this.setData({ showCreatePhone2: show, createForm })
    this.syncLeaveAlert()
  },

  onCreateInput(e: any) {
    const field = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.field
    if (CREATE_FIELDS.indexOf(field) < 0) return
    this.setData({ createForm: { ...this.data.createForm, [field]: e.detail && e.detail.value } })
    this.syncLeaveAlert()
  },

  onCreateCancel() {
    createInitial = ''
    clearUnsavedAlert()
    this.setData({ createVisible: false, createForm: blankCreate(), showCreatePhone2: false })
  },

  async onCreateSave() {
    if (this.data.createSaving) return
    const form = this.data.createForm
    if (!String(form.name || '').trim() || !String(form.phone || '').trim()) {
      wx.showToast({ title: '姓名与手机不能为空', icon: 'none' })
      return
    }
    this.setData({ createSaving: true })
    try {
      // 写操作不接 signal：取消点击不等于撤销后端动作。
      const r = await adminRequest('POST', '/api/admin/employees', {
        name: String(form.name).trim(),
        phone: String(form.phone || '').trim(),
        phone2: String(form.phone2 || ''),
        email: String(form.email || ''),
        title: String(form.title || ''),
        landline: String(form.landline || ''),
        avatar: '',
      })
      if (r.code === 401) {
        clearUnsavedAlert()
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '创建失败', icon: 'none' })
        return
      }
      const share = accountShareText((r as any).staffId, form.name, form.phone, (r as any).initialPassword)
      createInitial = ''
      clearUnsavedAlert()
      this.setData({ createVisible: false, createForm: blankCreate(), showCreatePhone2: false })
      wx.showToast({ title: '已新增员工', icon: 'success' })
      copyAccountShare(share, '新增成功，账号信息已复制', '新增成功，账号信息如下')
      void this.load(1, true)
    } catch {
      wx.showToast({ title: '创建失败，请重试', icon: 'none' })
    } finally {
      this.setData({ createSaving: false })
    }
  },

  onToggle(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    const row = this.data.list.filter((r: any) => r.staffId === id)[0]
    if (!id || !row || this.data.acting) return
    const enable = row.status !== 'enabled'
    wx.showModal({
      title: enable ? '启用员工' : '停用员工',
      content: enable ? '启用后该员工可以重新登录小程序。' : '停用后该员工所有会话立即失效。',
      success: (res: any) => {
        if (res.confirm) void this.mutate(id, enable ? 'enable' : 'disable')
      },
    })
  },

  onReset(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id || this.data.acting) return
    wx.showModal({
      title: '重置密码',
      content: '重置后该员工所有旧会话立即失效，新密码只会在这里显示一次。',
      success: (res: any) => {
        if (res.confirm) void this.resetPassword(id)
      },
    })
  },

  // 高危动作收口：卡片上不再平铺「停用 / 重置密码」，先进 action sheet 明确选一次。
  // 选中后仍回调原来的 onToggle / onReset，二次确认与防重入逻辑保持单一来源。
  onMoreTap(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    const row = this.data.list.filter((r: any) => r.staffId === id)[0]
    if (!id || !row || this.data.acting) return
    const toggleLabel = row.status === 'enabled' ? '停用员工' : '启用员工'
    wx.showActionSheet({
      itemList: [toggleLabel, '重置密码'],
      success: (res: any) => {
        if (this.data.acting) return
        const evt = { currentTarget: { dataset: { id } } }
        if (res.tapIndex === 0) this.onToggle(evt)
        else if (res.tapIndex === 1) this.onReset(evt)
      },
    })
  },

  async mutate(id: number, action: string) {
    this.setData({ acting: id })
    try {
      const r = await adminRequest('POST', `/api/admin/employees/${id}/${action}`)
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '操作失败', icon: 'none' })
        return
      }
      wx.showToast({ title: action === 'enable' ? '已启用' : '已停用', icon: 'success' })
      void this.load(1, true)
    } catch {
      wx.showToast({ title: '操作失败，请重试', icon: 'none' })
    } finally {
      this.setData({ acting: 0 })
    }
  },

  async resetPassword(id: number) {
    this.setData({ acting: id })
    try {
      const r = await adminRequest('POST', `/api/admin/employees/${id}/reset-password`)
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '重置失败', icon: 'none' })
        return
      }
      // 重置密码是「交接给本人」的一次性凭据：自动复制整段，
      // 管理员不用在手机上逐字抄账号密码，也不用截图转发。
      const row = this.data.list.filter((item: any) => item.staffId === id)[0]
      const password = (r as any).initialPassword || '（未生成）'
      // 与新增员工 / 开通审核同一口径：编号 + 姓名 + 登录账号 + 初始密码。
      const shareText = accountShareText(id, row && row.name, row && row.phone, password)
      copyAccountShare(shareText, '新初始密码已复制', '新初始密码')
    } catch {
      wx.showToast({ title: '重置失败，请重试', icon: 'none' })
    } finally {
      this.setData({ acting: 0 })
    }
  },

  onEditTap(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    const row = this.data.list.filter((r: any) => r.staffId === id)[0]
    if (!id || !row || this.data.acting) return
    const form = blankEdit()
    Object.keys(form).forEach((k) => {
      form[k] = row[k] == null ? '' : row[k]
    })
    editInitial = snapshot(form, Object.keys(blankEdit()))
    clearUnsavedAlert()
    this.setData({ editVisible: true, editId: id, editForm: form })
  },

  onEditInput(e: any) {
    const field = e.currentTarget.dataset.field
    if (!(field in this.data.editForm)) return
    this.setData({ editForm: { ...this.data.editForm, [field]: e.detail.value } })
    this.syncLeaveAlert()
  },

  onEditCancel() {
    editInitial = ''
    clearUnsavedAlert()
    this.setData({ editVisible: false, editId: 0, editForm: blankEdit() })
  },

  async onEditSave() {
    const id = this.data.editId
    const form = this.data.editForm
    if (!id || this.data.acting) return
    if (!String(form.name || '').trim() || !String(form.phone || '').trim()) {
      wx.showToast({ title: '姓名与手机不能为空', icon: 'none' })
      return
    }
    this.setData({ acting: id })
    try {
      // 写操作不接 signal：取消点击不等于撤销后端动作。
      const r = await adminRequest('PUT', `/api/admin/employees/${id}`, form)
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '保存失败', icon: 'none' })
        return
      }
      editInitial = ''
      clearUnsavedAlert()
      this.setData({ editVisible: false, editId: 0 })
      wx.showToast({ title: '已保存', icon: 'success' })
      void this.load(1, true)
    } catch {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    } finally {
      this.setData({ acting: 0 })
    }
  },

  onEntriesTap(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    const row = this.data.list.filter((r: any) => r.staffId === id)[0]
    if (!id || !row) return
    const entries = blankEntries()
    ENTRY_KEYS.forEach((k) => {
      entries[k] = row[k] === true
    })
    this.setData({ entriesVisible: true, entriesId: id, entries })
  },

  onEntrySwitch(e: any) {
    const key = e.currentTarget.dataset.key
    if (ENTRY_KEYS.indexOf(key) < 0) return
    // 整对象写回而不是 setData('entries.xxx')：五个开关同属一次授权保存，
    // 整对象替换也避免测试桩与真机对点路径支持的差异。
    this.setData({ entries: { ...this.data.entries, [key]: e.detail.value } })
  },

  onEntriesCancel() {
    this.setData({ entriesVisible: false, entriesId: 0, entries: blankEntries() })
  },

  async onEntriesSave() {
    const id = this.data.entriesId
    if (!id || this.data.acting) return
    this.setData({ acting: id })
    try {
      const r = await adminRequest('PUT', `/api/admin/employees/${id}/entries`, this.data.entries)
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '保存失败', icon: 'none' })
        return
      }
      this.setData({ entriesVisible: false, entriesId: 0 })
      wx.showToast({ title: '已保存', icon: 'success' })
      void this.load(1, true)
    } catch {
      wx.showToast({ title: '保存失败，请重试', icon: 'none' })
    } finally {
      this.setData({ acting: 0 })
    }
  },
})
