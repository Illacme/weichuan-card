// 员工端「我的 → 名片样式」：企业白名单内的有限自助（0096）。
//
// 可改的只有两个维度：
//   1. 整体风格：4 套整体风格之一（或「跟随企业」）；品牌配色仍跟随企业 VI，不开放个人改色；
//   2. 名片卡背景：跟随企业 / 无背景 / 内置 cardbg 素材 + 遮罩浓度。
// 两个维度各自受企业开关控制（/api/employee/style-options 的 allowStyle / allowCardBg）：
// 企业没开的维度整块置灰并说明「企业已统一配置」，保存时也不提交该维度
// （后端按企业开关校验，越权提交直接拒绝）。
import { request, assetUrl } from '../../../utils/request'
import { onImgFail } from '../../../utils/thumb'

interface StyleOpt {
  id: string
  name: string
  description: string
  advanced: boolean
  disabled: boolean
}

interface CardBgOpt {
  id: string
  name: string
  /** 原始资源引用（/api/assets/file/...）：提交给后端的是它，白名单按它比对 */
  ref: string
  /** 绝对地址：<image> 用 */
  thumb: string
}

function clampMask(v: any): number {
  const n = Math.floor(Number(v))
  if (isNaN(n)) return 40
  return Math.max(0, Math.min(100, n))
}

Page({
  data: {
    loading: true,
    error: '',
    allowStyle: false,
    allowCardBg: false,
    styles: [] as StyleOpt[],
    cardBgs: [] as CardBgOpt[],
    companyStyleName: '',
    // 当前选择（本地态，点「保存」才 PUT）
    styleId: '', // '' = 跟随企业
    cardBgMode: '', // '' = 跟随企业 / none = 无背景 / image = 用素材
    cardBgImage: '', // 原始引用（不是绝对地址）
    cardBgMask: 40,
    dirty: false,
    saving: false,
    // 背景缩略图加载失败的地址（WXML 用 bgFail[index] !== item.thumb 判占位，见 utils/thumb.ts）
    bgFail: [] as string[],
  },

  onImgFail,

  onLoad() {
    this.load()
  },

  async load() {
    this.setData({ loading: true, error: '' })
    try {
      const r = await request<any>('GET', '/api/employee/style-options')
      if (!r || r.code !== 0 || !r.data) {
        this.setData({ loading: false, error: (r && r.msg) || '加载失败' })
        return
      }
      const d = r.data
      const styles: StyleOpt[] = (d.styles || []).map((s: any) => ({
        id: String(s.id || ''),
        name: String(s.name || ''),
        description: String(s.description || ''),
        advanced: s.advanced === true,
        // 高级款未授权置灰（当前内置 4 款恒不命中，契约先留着）
        disabled: s.advanced === true && d.entitled !== true,
      }))
      const cardBgs: CardBgOpt[] = (d.cardBgs || []).map((b: any) => ({
        id: String(b.id || ''),
        name: String(b.name || ''),
        ref: String(b.file || ''),
        thumb: assetUrl(String(b.thumb || b.file || '')),
      }))
      const ov = d.override || {}
      const company = d.company || {}
      const companyStyle = styles.find((s) => s.id === (company.styleId || 'default'))
      this.setData({
        loading: false,
        allowStyle: d.allowStyle === true,
        allowCardBg: d.allowCardBg === true,
        styles,
        cardBgs,
        companyStyleName: companyStyle ? companyStyle.name : '',
        styleId: typeof ov.styleId === 'string' ? ov.styleId : '',
        cardBgMode: typeof ov.cardBgMode === 'string' ? ov.cardBgMode : '',
        cardBgImage: typeof ov.cardBgImage === 'string' ? ov.cardBgImage : '',
        cardBgMask: clampMask(ov.cardBgMask),
        dirty: false,
      })
    } catch (e) {
      this.setData({ loading: false, error: '网络异常，请稍后重试' })
    }
  },

  // 选整体风格：data-id 为空串 = 跟随企业；高级款未授权 / 企业未开放时忽略点击
  pickStyle(e: any) {
    if (!this.data.allowStyle) return
    const id = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '')
    if (id) {
      const hit = this.data.styles.find((s) => s.id === id)
      if (!hit || hit.disabled) return
    }
    if (id === this.data.styleId) return
    this.setData({ styleId: id, dirty: true })
  },

  // 选名片卡背景：mode 为空串 = 跟随企业；none = 无背景；image = 用内置素材
  pickBg(e: any) {
    if (!this.data.allowCardBg) return
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const mode = String(ds.mode || '')
    const ref = String(ds.ref || '')
    if (mode !== '' && mode !== 'none' && mode !== 'image') return
    if (mode === 'image' && !this.data.cardBgs.some((b) => b.ref === ref)) return
    const nextImage = mode === 'image' ? ref : ''
    if (mode === this.data.cardBgMode && nextImage === this.data.cardBgImage) return
    this.setData({
      cardBgMode: mode,
      cardBgImage: nextImage,
      // 从跟随企业 / 无背景切到素材时，遮罩沿用当前值（缺省 40）
      dirty: true,
    })
  },

  onMaskChange(e: any) {
    if (!this.data.allowCardBg) return
    const v = clampMask(e && e.detail ? e.detail.value : this.data.cardBgMask)
    if (v === this.data.cardBgMask) return
    this.setData({ cardBgMask: v, dirty: true })
  },

  // 一键恢复跟随企业：两个维度都清回空串（= 跟随企业），保存时仍只提交企业开放了的维度。
  // 已经是跟随企业时直接忽略，不把页面标脏。
  resetToCompany() {
    if (!this.data.allowStyle && !this.data.allowCardBg) return
    if (this.data.styleId === '' && this.data.cardBgMode === '' && this.data.cardBgImage === '') return
    this.setData({ styleId: '', cardBgMode: '', cardBgImage: '', dirty: true })
  },

  async onSave() {
    if (this.data.saving) return
    if (!this.data.allowStyle && !this.data.allowCardBg) return
    if (!this.data.dirty) return
    // 只提交企业开放了的维度：未开放的维度后端会直接拒绝（越权），
    // 而且「不提交」也意味着不会把已保存的覆盖清掉（后端指针语义）。
    const payload: Record<string, any> = {}
    if (this.data.allowStyle) payload.styleId = this.data.styleId
    if (this.data.allowCardBg) {
      payload.cardBgMode = this.data.cardBgMode
      if (this.data.cardBgMode === 'image') {
        payload.cardBgImage = this.data.cardBgImage
        payload.cardBgMask = this.data.cardBgMask
      }
    }
    this.setData({ saving: true })
    try {
      const r = await request<any>('PUT', '/api/employee/style', payload)
      if (r && r.code === 0) {
        this.setData({ saving: false, dirty: false })
        wx.showToast({ title: '已保存', icon: 'success' })
        return
      }
      this.setData({ saving: false })
      wx.showToast({ title: (r && r.msg) || '保存失败', icon: 'none' })
    } catch (e) {
      this.setData({ saving: false })
      wx.showToast({ title: '网络异常，请稍后重试', icon: 'none' })
    }
  },
})
