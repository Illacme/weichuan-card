// 企业管理员审核页（小程序端）：开通申请 / 名片修改申请，就地通过或驳回。
//
// 身份：adminToken（见 utils/adminRequest.ts）。目标页在「我的」页点入口时就已判定
// （utils/adminEntry.ts）：本页只做同步令牌校验，无令牌立即回登录页，
// **绝不在这里自动发微信免密登录请求**。
//
// 与 PC 后台的差异（刻意为之）：
//   1) 只做「待处理 / 全部」两档筛选，不做关键字搜索——手机上打字慢，审核的动作是
//      「按时间顺序清队列」，而不是检索。
//   2) 通过后如果是开通申请，后端会回员工初始密码：必须弹出来给人看清（PC 也是这么做的），
//      否则审核人根本没办法把账号交给新员工。
//   3) 驳回理由用页内输入框而不是 wx.showModal 的 editable（后者要基础库 2.17.1，
//      低版本会静默变普通弹窗，理由根本填不进去）。
import { adminRequest, hasAdminToken, clearAdminAuth } from '../../../utils/adminRequest'
import { assetUrl } from '../../../utils/request'
import { LOGIN_PAGE, endAdminSession } from '../../../utils/adminEntry'
import { latestGuard, isSuperseded, type RequestSignal } from '../../../utils/latest'
import { accountShareText } from '../../../utils/accountShare'

const STATUS_TEXT: Record<string, string> = {
  pending: '待审核',
  approved: '已通过',
  rejected: '已驳回',
}

const MODIFY_LABELS: Record<string, string> = {
  name: '姓名',
  phone: '手机',
  phone2: '手机2',
  email: '邮箱',
  title: '职位',
  landline: '座机',
  avatar: '头像',
}

// 驳回理由快捷模板：chip 只显示短标签，点选后把长文案填进驳回理由输入框。
// 文案是「发给申请人」的对外口径，所以写成完整句子；「其他」留空让用户自己写，
// 避免把「其他」两个字当成理由发过去。
export const REJECT_TEMPLATES: Array<{ label: string; text: string }> = [
  { label: '资料不完整', text: '您提交的资料不完整，请补充后重新提交。' },
  { label: '信息有误', text: '您提交的信息有误，请核对后重新提交。' },
  { label: '重复申请', text: '检测到重复申请，请勿重复提交。' },
  { label: '其他', text: '' },
]

function pad2(n: number): string {
  return n < 10 ? '0' + n : '' + n
}

// fmtTime 把后端 RFC3339 时间裁成「YYYY-MM-DD HH:mm」。
// 解析失败原样返回：宁可显示原始串，也不要显示 Invalid Date。
export function fmtTime(raw?: string): string {
  if (!raw) return ''
  const d = new Date(raw)
  if (isNaN(d.getTime())) return raw
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  )
}

// decorateOpen 把开通申请压成卡片模型：首行是谁，第二行是联系方式。
export function decorateOpen(row: any): any {
  const lines: string[] = []
  if (row.phone) lines.push('手机：' + row.phone)
  if (row.email) lines.push('邮箱：' + row.email)
  if (row.title) lines.push('职位：' + row.title)
  if (row.nickname) lines.push('昵称：' + row.nickname)
  return {
    id: row.id,
    time: fmtTime(row.createdAt),
    name: row.name || '（未填姓名）',
    phone: row.phone || '',
    lines,
    status: row.status,
    statusText: STATUS_TEXT[row.status] || row.status,
    pending: row.status === 'pending',
    rejectReason: row.rejectReason || '',
  }
}

// 开通通过后生成的账号是一次性凭据：管理员要在手机上直接转交给员工。
// 与员工管理页「重置密码」同一口径——字段逐行、空行分段，粘出去就能转发。
// 保留导出名给既有守门测试：文本真值统一在 utils/accountShare，
// 新增员工 / 重置密码 / 开通审核三条链路共用同一份口径。
export function buildAccountShare(staffId: any, name: any, phone: any, password: any): string {
  return accountShareText(staffId, name, phone, password)
}

// decorateModify 把名片修改申请压成卡片模型。
// snapshot 是后端存的 JSON 字符串（只含被改动字段）；解析失败时退成一句提示，
// 绝不让整个列表因为一条脏数据崩掉。
export function decorateModify(row: any): any {
  let lines: string[] = []
  // 头像预览：后端列表出参把快照里的裸键解析成可访问 URL（avatarUrl），
  // 并用 avatarChanged 标出快照头像是否真的是一次「更换」（存量申请是全量快照，
  // avatar 可能与员工当前头像相同——根本没换）。两者都齐才渲染预览图；
  // 后端没给（旧快照没头像 / 引用非法）就退回纯文字，绝不因为预览缺失影响审核。
  let avatarUrl = ''
  let avatarChanged = false
  try {
    const patch = JSON.parse(row.snapshot || '{}')
    lines = Object.keys(patch).map((k) => {
      const label = MODIFY_LABELS[k] || k
      // 头像是对象键，直接摊开一串 uploads/xxx 对审核没有意义
      if (k === 'avatar') return row.avatarChanged ? '头像：更换为新头像' : '头像：未更换'
      return `${label}：${patch[k] === '' ? '（清空）' : patch[k]}`
    })
    avatarChanged = !!row.avatarChanged
    if (row.avatarUrl && avatarChanged) avatarUrl = assetUrl(row.avatarUrl)
  } catch (err) {
    lines = ['变更内容无法解析，请在电脑端查看']
  }
  return {
    id: row.id,
    time: fmtTime(row.createdAt),
    name: '员工编号 ' + row.staffId,
    lines,
    avatarUrl,
    avatarChanged,
    status: row.status,
    statusText: STATUS_TEXT[row.status] || row.status,
    pending: row.status === 'pending',
    rejectReason: row.rejectReason || '',
  }
}

// 同一页面会因切页签 / 切筛选 / 下拉刷新 / 加载更多 / 审批后重刷连续查同一批接口。
// 模块级单例守门：小程序页面是单例，模块作用域的 guard 与页面实例同寿。
// 写操作（onApprove / onRejectConfirm）刻意不接 signal——取消提交只会让管理员
// 以为没点动，而后端可能已经执行；它们成功后主动 load(1,true) 开新一轮即可。
const guard = latestGuard()

Page({
  data: {
    // 身份未确认前 WXML 不渲染任何审核内容。旧版 onShow 里异步试免密，
    // 「待处理」页签 / 计数 / 空态会先画出来再被 redirectTo 踢走（真机闪一下）。
    ready: false,
    tab: 'open', // open | modify
    status: 'pending', // pending | all
    list: [] as any[],
    page: 1,
    size: 20,
    total: 0,
    hasMore: false,
    loading: false,
    loadingMore: false,
    error: '',
    moreError: '',
    acting: 0, // 正在提交操作的行 id，用于禁用该行按钮
    rejectVisible: false,
    rejectReason: '',
    rejectId: 0,
    rejectTemplates: REJECT_TEMPLATES,
  },

  // 工作台有两张审核卡：审核管理（开通队列）与修改审核（名片修改队列）。
  // 它们进的是同一个页面，靠 ?tab=open|modify 决定首屏页签。不读这个参数时
  // 两张卡都会停在默认 open，表现为「点进去页面一模一样」。
  onLoad(options: any) {
    const tab = options && options.tab
    if (tab === 'open' || tab === 'modify') {
      this.setData({ tab })
    }
  },

  onShow() {
    this.ensureAuth()
  },

  // 页面卸载后旧响应不得再 setData；小程序没有 onUnmounted，只有 onUnload。
  onUnload() {
    guard.cancel()
  },

  // ensureAuth 是同步的：有令牌才 ready + 拉列表，没有就直接回登录页。
  // 曾经这里会 wx.login → POST /api/admin/login/wechat，两个代价：
  //  ① 异步期间 WXML 已渲染审核页 → 真机上「先闪一下列表再跳登录页」；
  //  ② 每次 onShow 都消耗 login:<IP> 限流桶（与账号密码登录共用，10 次/分），
  //     把用户主动点「微信免密进入」时的额度挤没，弹出「登录尝试过于频繁」。
  // 静默免密已移到入口 adminEntry.goAdminArea，且只在绑定过 + 过冷却窗口时做一次。
  ensureAuth() {
    if (!hasAdminToken()) {
      wx.redirectTo({ url: LOGIN_PAGE })
      return
    }
    this.setData({ ready: true })
    this.load(1, true)
  },

  // load 拉一页数据。reset=true 时从第一页重来（切页签 / 切筛选 / 下拉刷新 / 操作后）。
  async load(page: number, reset: boolean) {
    // 每轮先取消上一轮在途请求：管理员快速切「待处理/全部」时，慢的那次
    // 回来会把新筛选的结果盖掉，表现为「切了筛选却还显示上一档的申请」。
    const sig: RequestSignal = guard.next()
    if (reset) {
      this.setData({ loading: true, error: '', moreError: '' })
    } else {
      this.setData({ loadingMore: true, moreError: '' })
    }
    const query: any = { page, size: this.data.size }
    if (this.data.status !== 'all') query.status = this.data.status
    const kind = this.data.tab
    try {
      const r = await adminRequest('GET', '/api/admin/apply/' + kind, query, sig)
      // 写回、401 跳转、错误态之前都要判：旧响应连错误提示都不许落到新页面上。
      if (!guard.isCurrent(sig)) return
      if (r.code === 401) {
        clearAdminAuth()
        wx.redirectTo({ url: LOGIN_PAGE })
        return
      }
      if (r.code !== 0) {
        // 列表失败要落成可见的错误态（带重试），不能停在「空列表」——
        // 空列表会被管理员误读成「没有待审」，直接把工作漏掉。
        const msg = r.msg || '加载失败'
        this.setData(reset ? { error: msg, list: [], total: 0 } : { moreError: msg })
        return
      }
      const rows = Array.isArray(r.data) ? (r.data as any[]) : []
      const view = rows.map(kind === 'open' ? decorateOpen : decorateModify)
      const total = Number((r as any).total) || 0
      const merged = reset ? view : this.data.list.concat(view)
      this.setData({
        list: merged,
        total,
        page,
        hasMore: merged.length < total,
      })
    } catch (err) {
      // 被取消是正常控制流，不能把页面打成「网络异常」（否则管理员每次快速
      // 切筛选都会闪一下红色错误条）。
      if (isSuperseded(err) || !guard.isCurrent(sig)) return
      this.setData(reset ? { error: '网络异常，请下拉刷新重试' } : { moreError: '加载更多失败，点击重试' })
    } finally {
      // 旧轮次的 finally 不能关掉新轮次的 loading，否则新请求还在飞，
      // 页面却已经可点「加载更多」，会连发两次。
      if (!guard.isCurrent(sig)) return
      this.setData({ loading: false, loadingMore: false })
    }
  },

  onTabChange(e: any) {
    const tab = e.currentTarget.dataset.tab
    if (tab === this.data.tab) return
    this.setData({ tab, list: [], total: 0, error: '' })
    this.load(1, true)
  },

  onStatusChange(e: any) {
    const status = e.currentTarget.dataset.status
    if (status === this.data.status) return
    this.setData({ status, list: [], total: 0, error: '' })
    this.load(1, true)
  },

  onRetry() {
    this.load(1, true)
  },

  // 点头像预览大图：审核的就是这张图，小图看不清细节时能放大确认。
  onPreviewAvatar(e: any) {
    const url = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.url
    if (url) wx.previewImage({ urls: [url] })
  },

  // 预览裂图（令牌式 URL 过期 / 文件被清）就收掉图，卡片退回纯文字行，
  // 不留一张系统裂图占位。
  onAvatarErr(e: any) {
    const idx = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.idx)
    if (this.data.list[idx]) this.setData({ [`list[${idx}].avatarUrl`]: '' })
  },

  onRetryMore() {
    this.load(this.data.page + 1, false)
  },

  onPullDownRefresh() {
    this.load(1, true).finally(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (!this.data.hasMore || this.data.loadingMore || this.data.loading) return
    this.load(this.data.page + 1, false)
  },

  // onApprove 通过。开通申请通过后后端会建员工账号并回初始密码，必须展示出来。
  async onApprove(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id || this.data.acting) return
    const kind = this.data.tab
    const tip = kind === 'open' ? '通过后将自动创建员工账号' : '通过后新资料立即生效'
    const confirmed = await new Promise<boolean>((resolve) => {
      wx.showModal({
        title: '确认通过',
        content: tip,
        success: (res: any) => resolve(!!res.confirm),
        fail: () => resolve(false),
      })
    })
    if (!confirmed) return
    this.setData({ acting: id })
    try {
      const r = await adminRequest('POST', `/api/admin/apply/${kind}/${id}/approve`)
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '操作失败', icon: 'none' })
        return
      }
      const staffId = (r as any).staffId
      const pwd = (r as any).initialPassword
      if (kind === 'open' && staffId) {
        const row = this.data.list.filter((x: any) => Number(x.id) === id)[0]
        const share = buildAccountShare(staffId, row && row.name, row && row.phone, pwd)
        wx.setClipboardData({
          data: share,
          success: () => {
            wx.showModal({
              title: '已通过，账号信息已复制',
              content: `${share}\n\n已复制到剪贴板，可直接粘贴发给本人。`,
              showCancel: false,
            })
          },
          fail: () => {
            // 隐私接口被拒也不能丢密码：降级为弹窗，管理员仍可手动记下。
            wx.showModal({
              title: '已通过，账号已创建',
              content: `${share}\n\n复制失败，请手动记下上面的信息。`,
              showCancel: false,
            })
          },
        })
      } else {
        wx.showToast({ title: '已通过', icon: 'success' })
      }
      this.load(1, true)
    } catch (err) {
      wx.showToast({ title: '操作失败，请重试', icon: 'none' })
    } finally {
      this.setData({ acting: 0 })
    }
  },

  onRejectTap(e: any) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    this.setData({ rejectVisible: true, rejectId: id, rejectReason: '' })
  },

  onRejectInput(e: any) {
    this.setData({ rejectReason: e.detail.value })
  },

  // 点选常用理由：只把长文案填进 textarea，仍可手动覆盖；不发任何请求、不改提交结构。
  onRejectTemplateTap(e: any) {
    const idx = Number(e.currentTarget.dataset.index)
    const tpl = REJECT_TEMPLATES[idx]
    if (!tpl) return
    this.setData({ rejectReason: tpl.text })
  },

  onRejectCancel() {
    this.setData({ rejectVisible: false, rejectId: 0, rejectReason: '' })
  },

  async onRejectConfirm() {
    const id = this.data.rejectId
    if (!id || this.data.acting) return
    const kind = this.data.tab
    this.setData({ acting: id })
    try {
      const r = await adminRequest('POST', `/api/admin/apply/${kind}/${id}/reject`, {
        reason: (this.data.rejectReason || '').trim(),
      })
      if (r.code !== 0) {
        wx.showToast({ title: r.msg || '驳回失败', icon: 'none' })
        return
      }
      this.setData({ rejectVisible: false, rejectId: 0, rejectReason: '' })
      wx.showToast({ title: '已驳回', icon: 'success' })
      this.load(1, true)
    } catch (err) {
      wx.showToast({ title: '驳回失败，请重试', icon: 'none' })
    } finally {
      this.setData({ acting: 0 })
    }
  },

  onLogout() {
    wx.showModal({
      title: '退出管理员登录',
      content: '退出后需要重新输入后台账号密码',
      success: (res: any) => {
        if (!res.confirm) return
        // 主动退出要连「本机绑过管理员微信」一起清掉，否则下次又被静默免密带回审核页，
        // 等于退出按钮失效。401 那条路径只清令牌，不清绑定标记。
        endAdminSession()
        wx.redirectTo({ url: LOGIN_PAGE })
      },
    })
  },
})
