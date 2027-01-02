import http from './request'

// ===== 公司信息（id=1 单行，GET 空值兜底，PUT 自动建首行） =====
export function getCompanyInfo() {
  return http.get('/admin/company-info').then((r: any) => (r.data ?? { id: 1 }) as any)
}
export function saveCompanyInfo(p: {
  fullName: string
  shortName: string
  /** 独立版「我的」页企业门面副标题（0113），空串=回落默认文案 */
  mpOrgTagline?: string
  address: string
  tel: string
  logo: string
  /** 平台门户企业卡片·行业标签（0117），不传=保持原值，空串=不展示 */
  portalIndustry?: string
  /** 平台门户企业卡片·一句话简介（0117），不传=保持原值，空串=不展示 */
  portalTagline?: string
  /** 平台门户企业卡片·区域/地址（0117），不传=保持原值，空串=不展示 */
  portalAddress?: string
}) {
  return http.put('/admin/company-info', p).then((r: any) => r.data as any)
}

// ===== 公司简介 + 视频（多来源） =====
// videoSource 五档：none / channels（视频号）/ upload（云存储上传）/ url（外部直链）/ tencent（预留）
// videoUrl 由 upload 与 url 两档共用，并作为 channels / tencent 开启 videoFallbackUrl 时的兜底源。
// videoBackupUrl 是 upload / url 两档主 MP4 失败时的备用地址，独立一列，不与 videoUrl 共用。
// channels 档：feedId（同主体；官方允许自动播放，本产品不传 autoplay）与 feedToken（跨主体，官方强制不能自动播放）二选一，feedId 优先。
export function getCompanyProfile() {
  return http.get('/admin/company-profile').then((r: any) => (r.data ?? { id: 1 }) as any)
}
export function saveCompanyProfile(p: {
  introText: string
  videoSource: string
  videoChannelId: string
  /**
   * 视频号档播放方式：embed=<channel-video> 原位内嵌（默认，历史行为）；
   * redirect=wx.openChannelsActivity 跳转打开视频号视频页（无主体限制，但会离开小程序）。
   * redirect 要求 videoChannelId 与 feedId 同时非空，feed-token 不能用于跳转。
   */
  videoChannelPlayMode: string
  videoFeedId: string
  videoFeedToken: string
  videoVid: string
  videoUrl: string
  videoFallbackUrl: boolean
  // 自托管 MP4 档的备用地址（主源加载失败时切换）；其余档位传空串即可
  videoBackupUrl: string
  // 腾讯视频插件 autoplay 默认 true（与原生 video 相反），必须显式下发
  videoAutoplay: boolean
  cover: string
}) {
  return http.put('/admin/company-profile', p).then((r: any) => r.data as any)
}

// 地址可达性探测：服务端发一次**受限** HEAD（协议白名单 / 私网拦截 / 禁重定向 /
// 超时 / 不读响应体，见后端 internal/urlprobe），用于排查「填了 CDN 地址但小程序黑屏」。
// __silent：不管通不通都由按钮旁的行内结果自己说明，别再弹一条全局红条。
// 注意它只回答「应用服务器能不能取到」，不等于「用户手机一定能播」——真机仍要验。
export interface UrlProbeResult {
  reachable: boolean
  status: number
  contentType: string
  contentLength: number
  message: string
}
export function probeVideoUrl(url: string): Promise<UrlProbeResult> {
  return http
    .post('/admin/url-probe', { url }, { __silent: true } as any)
    .then((r: any) => r.data as UrlProbeResult)
}

// 存储能力探测：决定「云存储上传」档能不能选。
// videoUpload=false 时界面应禁用该档并展示 reason（本地磁盘存储 / 不支持预签名）。
export interface UploadCapability {
  driver: string
  presign: boolean
  videoUpload: boolean
  videoMaxMb: number
  reason: string
}
const CAPABILITY_FALLBACK: UploadCapability = {
  driver: 'unknown',
  presign: false,
  videoUpload: false,
  videoMaxMb: 100,
  reason: '存储能力探测失败，已按「不可用」处理',
}
export function getUploadCapability(): Promise<UploadCapability> {
  return http
    .get('/admin/upload/capability')
    .then((r: any) => ({ ...CAPABILITY_FALLBACK, ...(r.data ?? {}) }) as UploadCapability)
    .catch(() => CAPABILITY_FALLBACK)
}

// 视频来源能力：决定「腾讯视频」档能不能选。
// 该档依赖小程序侧静态声明腾讯视频插件（未授权会让整个小程序编译失败），
// 所以开关在部署侧（MP_TENCENT_VIDEO），这里只负责把「能不能选 + 为什么」搬给界面。
export interface VideoCapability {
  tencentVideo: boolean
  tencentReason: string
}
const VIDEO_CAP_FALLBACK: VideoCapability = { tencentVideo: false, tencentReason: '' }
export function getVideoCapability(): Promise<VideoCapability> {
  return http
    .get('/admin/video-capability')
    .then((r: any) => ({ ...VIDEO_CAP_FALLBACK, ...(r.data ?? {}) }) as VideoCapability)
    .catch(() => VIDEO_CAP_FALLBACK)
}

// ===== 业绩分类 =====
// enabled（0081）＝ 是否对外启用。停用后整组隐藏：首页分类墙与「更多案例」分类条
// 都不出该分类，其下案例不进精选/列表、详情按下架。后台列表始终包含停用项。
export function listCategories() {
  return http.get('/admin/categories').then((r: any) => (r.data ?? []) as any[])
}
export function createCategory(p: {
  name: string
  icon?: string
  sort: number
  isLocked?: boolean
  enabled?: boolean
}) {
  return http.post('/admin/categories', p).then((r: any) => r.data as any)
}
export function updateCategory(
  id: number,
  p: { name: string; icon?: string; sort: number; isLocked?: boolean; enabled?: boolean }
) {
  return http.put(`/admin/categories/${id}`, p)
}
export function deleteCategory(id: number) {
  return http.delete(`/admin/categories/${id}`)
}
// 批量保存排序（拖拽 / 上下箭头调整顺序后一次性提交）
export function sortCategories(items: { id: number; sort: number }[]) {
  return http.put('/admin/categories/sort', items)
}

// ===== 项目案例 =====
export function listProjects(categoryId?: number) {
  return http
    .get('/admin/projects', { params: categoryId ? { categoryId } : {} })
    .then((r: any) => (r.data ?? []) as any[])
}
export function createProject(p: any) {
  return http.post('/admin/projects', p).then((r: any) => r.data as any)
}
export function updateProject(id: number, p: any) {
  return http.put(`/admin/projects/${id}`, p).then((r: any) => r.data as any)
}
export function deleteProject(id: number) {
  return http.delete(`/admin/projects/${id}`)
}
// 批量保存排序（拖拽 / 上下箭头调整顺序后一次性提交）
export function sortProjects(items: { id: number; sort: number }[]) {
  return http.put('/admin/projects/sort', items)
}

// ===== 业务服务 =====
export function listServices() {
  return http.get('/admin/services').then((r: any) => (r.data ?? []) as any[])
}
export function createService(p: { title: string; icon?: string; content: string; sort: number }) {
  return http.post('/admin/services', p).then((r: any) => r.data as any)
}
export function updateService(id: number, p: { title: string; icon?: string; content: string; sort: number }) {
  return http.put(`/admin/services/${id}`, p)
}
export function deleteService(id: number) {
  return http.delete(`/admin/services/${id}`)
}
// 批量保存排序（拖拽 / 上下箭头调整顺序后一次性提交）
export function sortServices(items: { id: number; sort: number }[]) {
  return http.put('/admin/services/sort', items)
}


// ===== 企业资质荣誉（0122，独立证书墙，与业绩分类 / 项目案例彻底解耦） =====
export function listHonors() {
  return http.get('/admin/honors').then((r: any) => (r.data ?? []) as any[])
}
export function createHonor(p: {
  name: string
  issuer?: string
  issuedAt?: string
  certificate?: string
  sort?: number
}) {
  return http.post('/admin/honors', p).then((r: any) => r.data as any)
}
export function updateHonor(id: number, p: any) {
  return http.put(`/admin/honors/${id}`, p)
}
export function deleteHonor(id: number) {
  return http.delete(`/admin/honors/${id}`)
}
export function sortHonors(items: { id: number; sort: number }[]) {
  return http.put('/admin/honors/sort', items)
}

// ===== 首页布局（板块顺序 + 首页背景 + 详情页时间档位 + 整体风格模板） =====
// bgImage 背景图 URL（空串=不设背景）；bgMask 遮罩浓度 0~100（压暗背景保证白卡片可读）
// bgGradientStrength 顶部品牌主色浓度 0~100（100=原色，无背景图时生效）
// 详情页「更新于」的展示档位。与后端 model.TimeMode* 三档一一对应。
export type DetailTimeMode = 'hidden' | 'date' | 'minute'

/** 首页精选案例的循环呈现效果。与后端 model.FeaturedEffect* 白名单一一对应。 */
export type FeaturedEffect = 'static' | 'fade' | 'scroll' | 'flip'

/**
 * 精选案例封面图的裁切比例。与后端 model.FeaturedRatio* 白名单一一对应。
 * none = 按原图比例展示（默认，升级零视觉突变）；其余四档为固定比例容器 +
 * aspectFill 居中裁切（短边贴合容器，长边溢出部分居中裁掉）。
 */
export type FeaturedRatio = 'none' | '16:9' | '4:3' | '2:1' | '1:1'

/**
 * 名片卡右上角企业 LOGO 的尺寸档。与后端 model.LogoSize* 一一对应。
 * medium = 加配置前写死的 150×44rpx，缺省；small / large 才显式改变大小。
 */
export type LogoSize = 'small' | 'medium' | 'large'

/**
 * LOGO 在「右上角区块」内的水平对齐。与后端 model.LogoAlign* 一一对应。
 *
 * 语义边界（后台必须照这个说，否则客户会以为「靠左」是把 LOGO 挪到姓名旁边）：
 * 只影响内容宽度小于区块宽度的图（方块 / 竖版 LOGO）；横版长条 LOGO 会撑满区块，
 * 三档看起来完全一样。center = aspectFit 原本的居中观感，即加配置前的样子。
 * hidden = 关闭：名片卡右上角整块不渲染（LOGO 图与无图时的企业简称兜底一起收掉）。
 */
export type LogoAlign = 'left' | 'center' | 'right' | 'hidden'

/** 封面图名称的对齐档。与后端 model.CoverNameAlign* 一一对应；default = 跟随风格。 */
export type CoverNameAlign = 'default' | 'left' | 'center' | 'right'

/** 封面图名称的字体档。与后端 model.CoverNameFont* 一一对应；default = 系统字体。 */
export type CoverNameFont = 'default' | 'serif' | 'sans' | 'yahei' | 'kai' | 'fangsong' | 'smiley' | 'round' | 'mashan' | 'zhimang'

/** 封面图名称字重档。与后端 model.CoverNameWeight* 对应；default = 跟随风格。 */
export type CoverNameWeight = 'default' | 'bold' | 'normal'

/** 封面图名称倾斜档。与后端 model.CoverNameStyle* 对应；default = 跟随风格。 */
export type CoverNameStyle = 'default' | 'italic' | 'normal'

/** 封面图名称字号档。与后端 model.CoverNameSize* 对应；medium = 保持现有字号。 */
export type CoverNameSize = 'large' | 'medium' | 'small'

/** 精选案例分页指示条形态（0075）。bar = 当前页拉长成条，改造前行为。 */
export type FeatDotStyle = 'bar' | 'dot' | 'number'
/** 指示条高亮项配色（0075）。theme = 跟随主题主色 --wc-primary。 */
export type FeatDotColor = 'theme' | 'amber' | 'darkGray' | 'lightGray' | 'capsule'
/** 指示条尺寸（0075）。medium = 原 12/28rpx。 */
export type FeatDotSize = 'small' | 'medium' | 'large'
/** 整排指示条对齐（0075）。center = 居中。 */
export type FeatDotAlign = 'left' | 'center' | 'right'

/** 模板系列：style=整体风格（配色+版式），brand=品牌配色（只换配色）。由服务端下发。 */
export type ThemeSeries = 'style' | 'brand'

/** 后台模板页的一张模板卡。清单与分组都由服务端下发，前端不硬编码模板 id。 */
export interface ThemeTemplate {
  id: string
  name: string
  description: string
  series: ThemeSeries
  /** 需要 mp_template_advanced 授权；未开通时置灰 */
  advanced: boolean
  previewPrimary: string
  previewSoft: string
}

export type CardCodeBadgeStyle = 'corner' | 'dot' | 'pill' | 'none'
export type CodeModalStyle = 'classic' | 'brand' | 'frost' | 'ink'

import type { PortalBlockKey } from '@/utils/portalBlocks'
import { DEFAULT_PORTAL_ORDER } from '@/utils/portalBlocks'

export type { PortalBlockKey }
export { DEFAULT_PORTAL_ORDER, PORTAL_BLOCK_LABELS } from '@/utils/portalBlocks'

export interface HomeLayoutData {
  order: string[]
  /** 首页背景图（整页铺底）与遮罩 */
  bgImage: string
  bgMask: number
  /**
   * 0095 名片卡背景图：只铺在名片卡内（与上面整页 bgImage 是两回事）。
   * 空串 = 无背景（白底卡片，存量默认）；内置素材 /api/assets/file/cardbgs/... 或上传资源。
   */
  cardBgImage: string
  /** 0095 名片卡背景遮罩浓度 0~100（默认 40）：背景图上叠黑色蒙层保证白字可读 */
  cardBgMask: number
  /**
   * 0096 转发分享封面图（空串 = 未配置，沿用微信默认页面截图）。
   * 微信按 5:4 裁切；内置素材 /api/assets/file/... 或上传资源。
   */
  shareCover: string
  /**
   * 0116 转发标题模板（占位符 {{name}} 姓名 / {{title}} 职位 / {{company}} 企业简称）。
   * 空串 = 端上使用内置默认模板「{{name}} · {{title}} | {{company}}」。
   */
  shareTitleTemplate: string
  /** 0096 是否允许员工自选整体风格（4 套整体风格之一；品牌配色仍由企业统一控制） */
  staffStyleEnabled: boolean
  /** 0096 是否允许员工自选名片卡背景（跟随企业 / 无背景 / 内置 cardbg 素材 + 遮罩） */
  staffCardBgEnabled: boolean
  /** 首页顶部品牌主色浓度 0~100，100=原色（默认）；无背景图时生效 */
  bgGradientStrength: number
  /** 首页「经典业绩」最多显示的业绩分类数 0~20；0=隐藏分类网格，精选案例不受影响 */
  categoryLimit: number
  /** 首页精选案例每页并排张数 0~3（0=不显示、N 张均分整行）；实际不足时按实际数量 */
  featuredCount: number
  /** 精选案例循环呈现效果，默认 static 静态平铺 */
  featuredEffect: FeaturedEffect
  /** 精选案例封面裁切比例，默认 none（按原图比例，不裁切） */
  featuredRatio: FeaturedRatio
  /** 精选案例多页轮播时是否允许访客左右手势滑动翻页，默认 true（0093） */
  featuredSwipeEnabled: boolean
  /** 门户员工名片墙是否显示（0094 / 0115）；新企业默认关闭，false 时企业门户页与 /api/team 不列员工名单 */
  showTeamWall: boolean
  /**
   * 业绩分类封面图**下方**是否再显示名称，默认 false。
   * 设计稿把名称画进了封面图（带字方图），再渲染就重复；换成素图后打开此开关补回。
   */
  showCategoryName: boolean
  /**
   * 精选案例封面图**下方**是否再显示名称，默认 false。
   * 与业绩分类同理（0065）：案例名称烧在图内时重复渲染，换成素图后打开补回。
   */
  showFeaturedName: boolean
  /** 业务服务封面图**下方**是否再显示标题，默认 false（竖版卡标题烧在图内） */
  showServiceName: boolean
  /** 项目案例详情页：不显示 / 只到日 / 到分 */
  projectTimeMode: DetailTimeMode
  /** 业务服务详情页：与案例分开控制（两者的「该不该显示时间」往往不是一个答案） */
  serviceTimeMode: DetailTimeMode
  /** 当前整体风格：决定首页各模块布局（白名单真值在后端 internal/mptemplate） */
  styleId: string
  /** 品牌色系：叠加在风格之上只换主色；null = 用该风格默认色。P5 起任意风格 × 任意色系都合法（44 组合） */
  brandColorId: string | null
  /**
   * 风格系统 v2：已解析的模块变体组合（键=模块、值=变体；空对象=沿用 styleId 版式）。
   * 后端按白名单解析后下发，缺省即空对象；只提交非 default 的覆盖项。
   */
  layoutVariants: Record<string, string>
  /** 首页视频下方「公司名称」展示档位：large(基线) / medium / small / hidden(关闭该行) */
  companyNameScale: string
  /** 首页视频下方「简介文字」展示档位：large(基线) / medium / small / hidden(关闭该行) */
  introFontScale: string
  /** 名片卡右上角 LOGO 的尺寸档，默认 medium（= 加配置前的 150×44rpx） */
  logoSize: LogoSize
  /** LOGO 在右上角区块内的水平对齐，默认 center（= aspectFit 原本的居中） */
  logoAlign: LogoAlign
  /**
   * 名片页是否展示「留下联系方式」入口，默认 true。
   * 关掉后访客在名片页看不到留资入口，已收到的线索不受影响。
   */
  showLeadEntry: boolean
  /**
   * 留资成功页对访客承诺的「N 天内联系」天数，默认 0。
   * 0 = 不承诺，只说「我会尽快联系您」。与内部 SLA 提醒天数（lead_sla_days）不是一回事。
   */
  leadPromiseDays: number
  /** 封面图名称对齐，默认 default（跟随风格，零视觉突变） */
  coverNameAlign: CoverNameAlign
  /** 封面图名称字体，默认 default（系统字体） */
  coverNameFont: CoverNameFont
  /** 封面图名称字重，默认 default（跟随风格） */
  coverNameWeight: CoverNameWeight
  /** 封面图名称倾斜，默认 default（跟随风格） */
  coverNameStyle: CoverNameStyle
  /** 封面图名称字号，默认 medium（保持现有字号） */
  coverNameSize: CoverNameSize
  /** 精选案例分页指示条形态，默认 bar（当前页拉长成条，改造前行为） */
  featDotStyle: FeatDotStyle
  /** 指示条高亮项配色，默认 theme（跟随主题主色） */
  featDotColor: FeatDotColor
  /** 指示条尺寸，默认 medium（原 12/28rpx） */
  featDotSize: FeatDotSize
  /** 整排指示条对齐，默认 center */
  featDotAlign: FeatDotAlign
  /** 0076 三模块标题：开关默认 true，名称默认空串（= 用默认名） */
  showIntroTitle: boolean
  showAchievementTitle: boolean
  showServiceTitle: boolean
  introTitle: string
  achievementTitle: string
  serviceTitle: string
  /**
   * 0079 模块级开关与名片卡字段显隐。十项默认全部 true = 加配置前的实际行为
   * （模块都在、字段都有值就显示），所以老后端不下发这些字段时页面也不会突变。
   * 副手机号没有独立开关：它是「手机」那一格的第二行，跟随 showContactPhone。
   */
  showCompanyNameOnCard: boolean
  showCaseButton: boolean
  showProfileBlock: boolean
  showServiceBlock: boolean
  showMoreCases: boolean
  showContactPhone: boolean
  showContactLandline: boolean
  showContactEmail: boolean
  showContactAddress: boolean
  /** 0090：头像 / 企业 Logo（无 Logo 用企业简称）点击弹码入口，默认 true */
  showCardCodeEntry: boolean
  /** 0108：名片首页「生成名片海报」卡片是否显示，默认 true（与员工级 showPosterEntry 不同） */
  showPosterCard: boolean
  /** 0092：弹码开启时的入口标识样式，默认 corner */
  cardCodeBadgeStyle: CardCodeBadgeStyle
  /** 0092：小程序码弹层背景，默认 classic；码区恒为纯白安全区 */
  codeModalStyle: CodeModalStyle
  /** 公司简介最多显示行数 0~8，默认 0 = 不截断（= 加配置前的全文显示） */
  introClamp: number
  /** 留资入口标题，默认空串 = 端上回落「留下联系方式」 */
  leadEntryTitle: string
  /** 0124：企业门户页访客留资的承接方，默认 admin = 只进管理员待办；staff = 指定员工 */
  portalLeadTarget: 'admin' | 'staff'
  /** 0124：承接方为 staff 时指定的员工编号，0 = 未指定 */
  portalLeadStaffId: number
  /** 0125：企业门户页顶部头图（空串 = 沿用默认顶部样式），仅作用于企业门户页 */
  portalHero: string
  /** 0125：门户页头图遮罩浓度 0~80，默认 40 */
  portalHeroMask: number
  /** 0125：企业门户页一句话介绍，最长 40 字，空串 = 不展示 */
  portalHeadline: string
  /** 0125 / 0128：兼容列，等于 portalShowTel && portalShowAddress */
  portalShowContact: boolean
  /** 0128：门户页是否展示联系电话，默认 true */
  portalShowTel: boolean
  /** 0128：门户页是否展示企业地址，默认 true */
  portalShowAddress: boolean
  /** 0125：门户页是否展示企业视频与简介，默认 true */
  portalShowIntro: boolean
  /** 0125：门户页是否展示资质荣誉，默认 true */
  portalShowHonors: boolean
  /** 0125：兼容列，等于 portalShowProjects && portalShowServices */
  portalShowShowcase: boolean
  /** 0127：门户页是否展示精选案例，默认 true */
  portalShowProjects: boolean
  /** 0127：门户页是否展示业务服务，默认 true */
  portalShowServices: boolean
  /** 0128：四块中间板块标题的显示开关与自定义名称（空串 = 默认名） */
  portalShowHonorsTitle: boolean
  portalHonorsTitle: string
  portalShowProjectsTitle: boolean
  portalProjectsTitle: string
  portalShowServicesTitle: boolean
  portalServicesTitle: string
  portalShowStaffTitle: boolean
  portalStaffTitle: string
  /** 0130：方案 1 精选案例卡内分类胶囊；方案 2 独立业绩分类导航与标题（均默认关闭） */
  portalShowProjectCategories: boolean
  portalShowCategories: boolean
  portalShowCategoriesTitle: boolean
  portalCategoriesTitle: string
  /** 0126 / 0127 / 0130：门户页中间六块顺序，恒为六个合法 key 的全排列 */
  portalOrder: PortalBlockKey[]
  templates: ThemeTemplate[]
  /** 本租户是否开通高级模板；false 时高级款置灰并说明原因 */
  templateEntitled: boolean
}
export function getHomeLayout() {
  return http
    .get('/admin/home-layout')
    .then(
      (r: any) =>
        (r.data ?? {
          order: [],
          bgImage: '',
          bgMask: 0,
          cardBgImage: '',
          cardBgMask: 40,
          // 0096：兜底与后端缺省一致（未配置分享封面 / 员工自助默认关闭）
          shareCover: '',
          // 0116：未配置转发标题模板 → 端上使用内置默认模板
          shareTitleTemplate: '',
          staffStyleEnabled: false,
          staffCardBgEnabled: false,
          bgGradientStrength: 100,
          categoryLimit: 20,
          featuredCount: 3,
          featuredEffect: 'static',
          featuredRatio: 'none' as FeaturedRatio,
          featuredSwipeEnabled: true,
          // 0115：新企业门户员工名片墙默认关闭，与后端 defaultHomeLayout 口径一致
          showTeamWall: false,
          projectTimeMode: 'date',
          serviceTimeMode: 'date',
          styleId: 'default',
          brandColorId: null,
          companyNameScale: 'large',
          introFontScale: 'large',
          logoSize: 'medium',
          logoAlign: 'center',
          showLeadEntry: true,
          leadPromiseDays: 0,
          coverNameAlign: 'default' as CoverNameAlign,
          coverNameFont: 'default' as CoverNameFont,
          coverNameWeight: 'default' as CoverNameWeight,
          coverNameStyle: 'default' as CoverNameStyle,
          coverNameSize: 'medium' as CoverNameSize,
          featDotStyle: 'bar' as FeatDotStyle,
          featDotColor: 'theme' as FeatDotColor,
          featDotSize: 'medium' as FeatDotSize,
          featDotAlign: 'center' as FeatDotAlign,
          showIntroTitle: true,
          showAchievementTitle: true,
          showServiceTitle: true,
          introTitle: '',
          achievementTitle: '',
          serviceTitle: '',
          // 0079：兜底对象必须与后端缺省逐项一致（显示 / 不截断 / 空标题），
          // 否则后端返回空 data 时后台会把「什么都不变」显示成「全关掉」。
          showCompanyNameOnCard: true,
          showCaseButton: true,
          showProfileBlock: true,
          showServiceBlock: true,
          showMoreCases: true,
          showContactPhone: true,
          showContactLandline: true,
          showContactEmail: true,
          showContactAddress: true,
          showCardCodeEntry: true,
          showPosterCard: true,
          cardCodeBadgeStyle: 'corner',
          codeModalStyle: 'classic',
          introClamp: 0,
          leadEntryTitle: '',
          portalLeadTarget: 'admin',
          portalLeadStaffId: 0,
          portalHero: '',
          portalHeroMask: 40,
          portalHeadline: '',
          portalShowContact: true,
          portalShowTel: true,
          portalShowAddress: true,
          portalShowIntro: true,
          portalShowHonors: true,
          portalShowShowcase: true,
          portalShowProjects: true,
          portalShowServices: true,
          portalShowHonorsTitle: true,
          portalHonorsTitle: '',
          portalShowProjectsTitle: true,
          portalProjectsTitle: '',
          portalShowServicesTitle: true,
          portalServicesTitle: '',
          portalShowStaffTitle: true,
          portalStaffTitle: '',
          portalShowProjectCategories: false,
          portalShowCategories: false,
          portalShowCategoriesTitle: true,
          portalCategoriesTitle: '',
          portalOrder: [...DEFAULT_PORTAL_ORDER],
          templates: [],
          templateEntitled: true,
        }) as HomeLayoutData
    )
}
export function saveHomeLayout(p: Partial<HomeLayoutData>) {
  return http.put('/admin/home-layout', p)
}

/** 已自定义名片样式的员工数（员工自助样式管理） */
export function getStaffStyleOverrideCount() {
  return http
    .get('/admin/staff-style/overrides')
    .then((r: any) => Number(r?.data?.count ?? 0))
}

/** 一键恢复全部员工为企业默认样式；返回本次清掉的自定义人数 */
export function resetStaffStyleOverrides() {
  return http
    .delete('/admin/staff-style/overrides')
    .then((r: any) => Number(r?.data?.cleared ?? 0))
}

// ===== 企业海报模板（0097） =====
// 员工在小程序「生成海报」里默认跟随企业模板（版式 / 配色 / 元素 / 尺寸）；
// 员工自己改版式后转为自定义，可在海报页一键「恢复跟随企业」。
export interface PosterLayoutData {
  template: string
  showAvatar: boolean
  showName: boolean
  showTitle: boolean
  showCompany: boolean
  showAddress: boolean
  showPhone: boolean
  showLandline: boolean
  showEmail: boolean
  showQr: boolean
  textColor: string
  posterFont: string
  customText: string
  offsetX: number
  offsetY: number
  qrOffsetX: number
  qrOffsetY: number
  qrSize: number
  avatarSize: number
  dailyDateStyle: string
}
export interface PosterTemplateData {
  layout: Partial<PosterLayoutData>
  configured: boolean
  /** 企业朋友圈文案模板（0109，可为空数组 = 员工端使用系统通用文案） */
  copywriting?: string[]
}
/** 读取本企业海报模板（未配置时后端回内置默认版式 + configured=false） */
export function getPosterTemplate(): Promise<PosterTemplateData> {
  return http
    .get('/admin/poster-template')
    .then((r: any) => (r?.data ?? { layout: {}, configured: false, copywriting: [] }) as PosterTemplateData)
}
/** 保存本企业海报模板（整份版式覆盖写；个人项由后端清回默认；copywriting 不传则后端保持原值） */
export function savePosterTemplate(
  layout: Partial<PosterLayoutData>,
  copywriting?: string[]
): Promise<PosterTemplateData> {
  const body: Record<string, any> = { layout }
  if (copywriting !== undefined) body.copywriting = copywriting
  return http
    .put('/admin/poster-template', body)
    .then((r: any) => (r?.data ?? { layout, configured: true, copywriting }) as PosterTemplateData)
}
/** 恢复默认海报模板（删除本企业模板行，员工端回落内置默认版式，同时清空企业文案） */
export function resetPosterTemplate(): Promise<PosterTemplateData> {
  return http
    .delete('/admin/poster-template')
    .then((r: any) => (r?.data ?? { layout: {}, configured: false, copywriting: [] }) as PosterTemplateData)
}
