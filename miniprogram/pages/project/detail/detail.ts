import { request, assetUrl } from '../../../utils/request'
import { onImgFail } from '../../../utils/thumb'
import { parseRich } from '../../../utils/richtext'
import { detailTimeText } from '../../../utils/datetime'
import { getCompanyId } from '../../../utils/tenant'
import { track } from '../../../utils/track'
import { bindTheme } from '../../../utils/theme'

Page({
  data: {
    themeClass: '',
    id: 0,
    staffId: 0,
    project: null,
    segments: [],
    updatedAtText: '',
    // 加载失败的图片地址（封面 / 相册逐项）：WXML 用 `src && xxxFail !== src` 判断。
    // 记 URL 而不是布尔标记，换案例或下拉刷新换了地址会自动重试（见 utils/thumb.ts）
    coverFail: '',
    albumFail: [] as string[],
    loading: true,
    error: false,
  },
  onLoad(query: any) {
    bindTheme(this)
    this.setData({
      id: parseInt(query.id || '0', 10),
      // 从首页 / 列表透传（跳转页文档 §5）：分享时带回对应员工名片
      staffId: parseInt(query.staffId || '0', 10),
    })
    this.load()
  },
  // 下拉刷新走 silent：不把整页切成「加载中」，否则内容会闪一下再回来。
  async load(opts?: { silent?: boolean }) {
    const patch: Record<string, unknown> = { error: false }
    if (!opts || !opts.silent) patch.loading = true
    this.setData(patch)
    try {
      const r = await request('GET', '/api/projects/' + this.data.id)
      if (!r.data) {
        wx.showToast({ title: '案例不存在或已下架', icon: 'none' })
        this.setData({ loading: false })
        return
      }
      // 封面与相册均为后端相对路径，端上拼绝对（<image> 与 previewImage 都需绝对 URL）
      r.data.cover = assetUrl(r.data.cover)
      if (Array.isArray(r.data.album)) {
        r.data.album = r.data.album.map((u: string) => assetUrl(u))
      }
      this.setData({
        project: r.data,
        // 富文本里的 <img src> 是相对路径/裸文件名，端上必须过 assetUrl 才加载得出图
        segments: parseRich(r.data.detail || '', assetUrl),
        // 「更新于」的档位由后台按租户下发（timeMode），端上只负责按档位渲染：
        // hidden 返回空串 → wxml 整行不显示；date / minute 分别只到日、到分。
        // 不再硬编码 formatDateTime：秒级精度对访客是噪音，且后台需要能关掉它。
        updatedAtText: detailTimeText(r.data.timeMode, r.data.updatedAt),
        loading: false,
      })
      // 内容浏览埋点：案例详情加载成功才算一次「浏览」——加载失败/不存在不计，
      // 否则统计里的案例热度混进大量根本没看到内容的误报。targetId 必须带：
      // 后台「内容浏览 TOP 榜」靠它回答「哪个案例热」（后端校验存在+同租户）。
      track('project_view', this.data.staffId, this.data.id)
    } catch {
      this.setData({ loading: false, error: true })
    }
  },
  // 下拉刷新：静默重拉，无论成败都收掉顶部指示器（不收会一直挂着转）。
  async onPullDownRefresh() {
    try {
      await this.load({ silent: true })
    } catch {
      // 错误态由 load 自己落（error 标记）；这里只兜网络异常，
      // 避免 onPullDownRefresh 抛出未捕获的 Promise rejection
    } finally {
      wx.stopPullDownRefresh()
    }
  },
  // 面包屑最左侧首页图标：回名片首页，不是回列表页。
  // 用 reLaunch 清栈——访客常从分享链接直接进详情页，栈里没有名片页，navigateBack 会失败；
  // 与「我的 / 团队」页回首页的既有口径一致。回带 staffId/companyId 保持同一条分享链。
  goHome() {
    const qs: string[] = []
    if (this.data.staffId) qs.push('staffId=' + this.data.staffId)
    const cid = getCompanyId()
    if (cid > 0) qs.push('companyId=' + cid)
    wx.reLaunch({
      url: '/pages/index/index' + (qs.length ? '?' + qs.join('&') : ''),
    })
  },
  // 面包屑两级回列表页。与首页 / 分类网格的跳转同口径（categoryId + staffId），
  // staffId 必须透传：访客是从某位员工的名片点进来的，回列表后仍应落在同一条分享链上。
  goAllCases() {
    wx.navigateTo({
      url: '/pages/project/list/list?categoryId=0' + (this.data.staffId ? '&staffId=' + this.data.staffId : ''),
    })
  },
  goCategory() {
    const p = this.data.project as any
    const cid = p && p.categoryId ? parseInt(String(p.categoryId), 10) || 0 : 0
    wx.navigateTo({
      url: '/pages/project/list/list?categoryId=' + cid + (this.data.staffId ? '&staffId=' + this.data.staffId : ''),
    })
  },
  // 分享带回 staffId 与 companyId：从分享入口进来的访客仍落在对应员工名片链、
  // 对应企业的内容上（不依赖本机粘滞）。
  // 转发埋点的 targetId = 案例 id（0 表示转名片）——转发不进 TOP 榜聚合，
  // 只在明细里可查「这个案例被转发了多少次」。
  onShareAppMessage() {
    const p = this.data.project
    const cid = getCompanyId()
    track('share', this.data.staffId, this.data.id)
    return {
      title: p ? p.name : '项目案例',
      path:
        '/pages/project/detail/detail?id=' +
        this.data.id +
        (this.data.staffId ? '&staffId=' + this.data.staffId : '') +
        (cid > 0 ? '&companyId=' + cid : ''),
    }
  },
  preview(e: any) {
    // 加载失败的图不放进预览列表：点开也是同一张坏图，还会让「第几张」对不上。
    // 相册本身不因坏图塌格（占位仍在原位），但预览只列真正能看的。
    const fail: string[] = this.data.albumFail || []
    const album: string[] = ((this.data.project && this.data.project.album) || []).filter(
      (u: string) => !!u && fail.indexOf(u) < 0
    )
    const current = e.currentTarget.dataset.url
    if (!album.length || album.indexOf(current) < 0) return
    wx.previewImage({ urls: album, current })
  },
  // 封面 / 相册图加载失败：记下失败的地址，WXML 据此换成同尺寸占位（见 utils/thumb.ts）
  onImgFail,
})
