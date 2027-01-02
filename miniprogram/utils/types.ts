// 小程序端消费的接口信封类型（与后端 JSON 对齐）。
//
// 为什么单独成文件：小程序 tsconfig 是 `strict: false`（没有 wx typings，裸 tsc 有
// 大量基线错误），类型错误**不阻塞构建**，只在 IDE 与 code review 时起作用。
// 代价是它很容易悄悄腐烂：本文件上一版整份 12 个类型**零引用**，且字段早已过时
// （`Employee` 缺 `phone2`、`CompanyInfo` 缺 `mpEntryMode`/`mpEntryStaffId`、
// `HomeLayoutResp` 缺 `bgImage`/`bgMask`），描述的是一份不存在的契约。
//
// 现在只保留首页 `loadAll` **真正消费**的四个信封，并被
// `pages/index/index.ts` 的 `request<CardResp>` 等调用点引用；
// `miniprogram/tests/types_contract.spec.ts` 会把这些字段与
// `backend/internal/model/models.go` 的 json tag 逐项比对，写错字段名（例如把
// `phone2` 写成 `phoneTwo`）会直接让测试变红。
//
// 完整接口契约仍以 `docs/openapi.yaml` 为准；这里只放「端上真的在用」的那部分，
// 不做全量镜像（镜像必然再次腐烂）。
//
// **四个接口的字段都在响应根级，不在 data 里**：
//   /api/card         → employee / company / profile
//   /api/achievements → categories / featured
//   /api/home-layout  → order / bgImage / bgMask / bgGradientStrength / styleId / brandColorId
// 误读成 `card.data.*` 会让名片页恒走 notFound——这个 bug 已经真实发生过一次。
import type { ApiResult } from './request'

/** 不带 data 的通用信封（根级字段接口用），与 request.ts 的 ApiResult 同源 */
type Envelope = Omit<ApiResult<unknown>, 'data'>

/** /api/card 根级 employee（model.Employee 全量序列化，PII 已由后端解密为明文） */
export interface Employee {
  staffId: number
  companyId: number
  title: string
  avatar: string
  /** 座机（办公号）；为空时名片「座机」行回退企业总机 company.tel */
  landline: string
  openid: string
  status: string
  createdAt: string
  name: string
  /** 手机（主号，同时是登录账号） */
  phone: string
  /** 手机 2（选填）：名片「手机」行下方并列展示，不参与登录 */
  phone2: string
  email: string
  /** 微信昵称（登录时授权采集） */
  nickname: string
  /** 「我的」页五项菜单授权，由 /api/employee/me 根级下发；默认海报/统计开、团队/管理员登录/访客线索关 */
  showPosterEntry: boolean
  showTeamEntry: boolean
  showStatEntry: boolean
  showAdminEntry: boolean
  /** 0077：访客线索入口，默认 false（额外能力，需后台功能授权开启） */
  showLeadEntry: boolean
}

/** /api/card 根级 company（model.CompanyInfo） */
export interface CompanyInfo {
  id: number
  companyId: number
  fullName: string
  /** 企业简称（小程序顶栏居中展示） */
  shortName: string
  /** 首页视频下方公司名展示档位：large(基线) / medium / small / hidden(不渲染该行) */
  companyNameScale: string
  address: string
  tel: string
  logo: string
  /** 裸启动落地：wall（名片墙，缺省）/ staff（直接进指定员工名片） */
  mpEntryMode: string
  mpEntryStaffId: number
  /** 独立版「我的」页企业门面副标题，空=默认文案 */
  mpOrgTagline: string
  /** 平台门户卡片·行业标签（0117），空=不展示 */
  portalIndustry: string
  /** 平台门户卡片·一句话简介（0117），空=不展示 */
  portalTagline: string
  /** 平台门户卡片·区域/地址（0117），空=不展示 */
  portalAddress: string
}

/**
 * /api/card 根级 profile（model.CompanyProfile）。
 *
 * videoSource 五档：none（封面占位）/ channels（视频号）/ upload（云存储上传）/
 * url（外部直链）/ tencent（腾讯视频插件，需部署侧开 MP_TENCENT_VIDEO 才可选）。
 * videoUrl 由 upload、url 两档共用，并作为 channels / tencent 开启 videoFallbackUrl
 * 时的兜底源；videoBackupUrl 是自托管 MP4 档的备用地址（主源失败时切换）。
 */
export interface CompanyProfile {
  id: number
  companyId: number
  introText: string
  /** 简介文字字号：large(30rpx,缺省) / medium(26rpx) / small(22rpx) */
  introFontScale: string
  videoSource: string
  videoChannelId: string
  /**
   * 视频号档播放方式：embed（缺省）=<channel-video> 原位内嵌；
   * redirect=wx.openChannelsActivity 跳转打开视频号视频页（无主体限制，会离开小程序）。
   * redirect 需要 videoChannelId + videoFeedId 同时存在（接口不收 feed-token）。
   */
  videoChannelPlayMode: string
  /** feedId（同主体；官方允许自动播放，本产品不传 autoplay）与 feedToken（跨主体，官方强制不能自动播放）二选一 */
  videoFeedId: string
  videoFeedToken: string
  videoVid: string
  videoUrl: string
  videoFallbackUrl: boolean
  /** 自托管 MP4（upload / url）档的备用地址，空串=没配 */
  videoBackupUrl: string
  /** 进页面即自动播放；默认 false（腾讯视频插件默认 true，由字段显式压住） */
  videoAutoplay: boolean
  cover: string
}

/** /api/card 整个响应信封 */
/** /api/card 根级 fields（P2 自定义字段，只下发当前员工可见且有值的项） */
export interface CardField {
  key: string
  label: string
  type: 'text' | 'single_select' | 'multi_select' | 'date' | 'number'
  scope: 'company' | 'employee'
  /** multi_select 为字符串数组，其余为字符串；端上归一见 utils/cardFields.ts */
  value: string | string[]
}

/**
 * /api/card 根级 cardStyle（0096 员工端有限自助的「生效覆盖」）。
 * 企业未开启对应开关、或员工没保存过覆盖时整个键不下发，端上按缺省（跟随企业）渲染。
 */
export interface CardStyle {
  /** 整体风格覆盖（4 套整体风格之一）；缺省 = 跟随企业当前风格 */
  styleId?: string
  /** 名片卡背景覆盖：空串 = 明确无背景；字段缺省 = 跟随企业当前背景 */
  cardBgImage?: string
  /** 名片卡背景遮罩浓度 0..100 */
  cardBgMask?: number
}

export type CardResp = Envelope & {
  employee?: Employee
  company?: CompanyInfo
  profile?: CompanyProfile
  fields?: CardField[]
  /** 0096：员工覆盖生效的整体风格 / 名片卡背景 */
  cardStyle?: CardStyle
  /** 0116：企业级转发标题模板（空串 = 未配置，端上用内置默认模板）；海报页转发标题用 */
  shareTitleTemplate?: string
}

/** 0122：/api/honors 的企业资质荣誉元素（独立证书墙，与业绩分类解耦） */
export interface Honor {
  id: number
  companyId: number
  /** 资质 / 荣誉名称 */
  name: string
  /** 颁发机构 / 评定单位 */
  issuer: string
  /** 获得时间（自由文本，空=不展示） */
  issuedAt: string
  /** 证书图片地址（空=文字徽章卡） */
  certificate: string
  sort: number
}

/** /api/achievements 的 categories 元素（model.AchievementCategory） */
export interface Category {
  id: number
  companyId: number
  name: string
  icon: string
  sort: number
  isLocked: boolean
  /** 是否对外启用（0081）。false = 整组隐藏；公开接口已过滤掉它与其下案例，端上无需再判 */
  enabled: boolean
}

/**
 * 首页精选案例（/api/achievements 的 featured 元素）。
 * 后端用 projectBriefCols 裁剪成 5 列（不含 detail / album），别在这里补字段。
 */
export interface FeaturedProject {
  id: number
  categoryId: number
  name: string
  summary: string
  cover: string
}

/** /api/achievements 整个响应信封 */
export type AchievementsResp = Envelope & {
  categories?: Category[]
  featured?: FeaturedProject[]
}

/**
 * 首页服务卡（/api/services 的 data 元素）。
 * 后端用 serviceBriefCols 裁剪成 4 列（不含 content 富文本），列表页不需要正文。
 */
export interface ServiceBrief {
  id: number
  title: string
  icon: string
  sort: number
}

/** /api/services：标准 data 数组信封 */
export type ServicesResp = ApiResult<ServiceBrief[]>

/** /api/home-layout 整个响应信封（order / bgImage / bgMask / bgGradientStrength / 主题值均在根级） */
export type HomeLayoutResp = Envelope & {
  /** 首页区块顺序，缺省 ['achievement', 'service'] */
  order?: string[]
  bgImage?: string
  /** 背景遮罩浓度 0..100 */
  bgMask?: number
  /** 首页顶部品牌主色浓度 0..100（100=原色，缺省）；无背景图时注入渐变顶部 alpha */
  bgGradientStrength?: number
  /** 首页业绩分类最多显示数量 0..20；0=隐藏分类网格，缺省 20 */
  categoryLimit?: number
  /** 首页精选案例每页并排张数 0..3（0=不显示、N 张均分整行）；不足按实际，缺省 3 */
  featuredCount?: number
  /** 精选案例循环效果：static / fade / scroll / flip，缺省 static */
  featuredEffect?: string
  /** 精选案例封面裁切比例：none（原图，缺省）/ 16:9 / 4:3 / 2:1 / 1:1 */
  featuredRatio?: string
  /** 精选案例多页轮播时是否允许左右手势滑动翻页（0093），缺省 true；仅显式 false 关闭 */
  featuredSwipeEnabled?: boolean
  /** 门户员工名片墙是否显示（0094），缺省 true；仅显式 false 关闭 */
  showTeamWall?: boolean
  /** 0095：名片卡背景图（空串 = 无背景白底卡片，缺省）；0096 起可被员工覆盖（见 /api/card 的 cardStyle） */
  cardBgImage?: string
  /** 0095：名片卡背景遮罩浓度 0..100，缺省 40 */
  cardBgMask?: number
  /** 0096：转发分享封面图（空串 = 未配置，沿用微信默认截图）；微信按 5:4 裁切 */
  shareCover?: string
  /** 0116：转发标题模板（占位符 {{name}} / {{title}} / {{company}}）；空串 = 用内置默认模板 */
  shareTitleTemplate?: string
  /**
   * 业绩分类封面图**下方**是否再显示一行名称，缺省 false。
   * 设计稿把名称画进了封面图（「居住住宅」这类带字方图），再渲染就重复；
   * 客户换成不带字的素图后打开此开关，端上补回名称。
   */
  showCategoryName?: boolean
  /**
   * 精选案例封面图**下方**是否再显示一行名称，缺省 false。
   * 与业绩分类同理（0065）：案例名称烧在图内，换成素图后打开此开关补回。
   */
  showFeaturedName?: boolean
  /** 业务服务封面图**下方**是否再显示一行名称，缺省 false（理由同上，竖版卡标题烧在图内） */
  showServiceName?: boolean
  /**
   * 名片卡右上角企业 LOGO 的尺寸档：small / medium / large，缺省 medium。
   * medium = 加配置前写死的 150×44rpx，所以旧后端不下发这列也不会突变。
   */
  logoSize?: string
  /**
   * LOGO 在「右上角区块」内的水平对齐：left / center / right / hidden，缺省 center。
   * center = aspectFit 原本的居中观感。只影响窄图（方块 / 竖版），
   * 横版长条 LOGO 会撑满区块，三档看不出差别。
   * hidden = 关闭：名片卡右上角整块不渲染（含无 LOGO 时的简称兜底）。
   */
  logoAlign?: string
  /**
   * 封面图名称（业绩分类 / 精选案例 / 业务服务）的对齐档（0073）：
   * default=跟随当前风格，left/center/right 显式指定。
   */
  coverNameAlign?: string
  /** 封面图名称字体档（0073）：default=系统字体，另九款字体栈（其中七款含动态 WOFF 子集） */
  coverNameFont?: string
  /** 封面图名称字重档（0073）：default=跟随风格，bold=加粗，normal=常规 */
  coverNameWeight?: string
  /** 封面图名称倾斜档（0073）：default=跟随风格，italic=斜体，normal=常规 */
  coverNameStyle?: string
  /** 封面图名称字号档（0073）：large=大，medium=中（保持原字号），small=小 */
  coverNameSize?: string
  /** 精选案例分页指示条形态：bar（缺省）/ dot / number */
  featDotStyle?: string
  /** 指示条高亮项配色：theme（缺省）/ amber / darkGray / lightGray / capsule */
  featDotColor?: string
  /** 指示条尺寸：small / medium（缺省）/ large */
  featDotSize?: string
  /** 整排指示条对齐：left / center（缺省）/ right */
  featDotAlign?: string
  /**
   * 0079 模块级开关与名片卡字段显隐。十项缺省全部为 true，
   * 与加配置前的实际行为一致（模块都在、字段有值就显示）。
   * 端上必须写成 `!== false` 判断：旧后端不下发这些字段时 undefined 是 falsy，
   * 写成 `wx:if="{{showProfileBlock}}"` 会让整块内容凭空消失。
   */
  showCompanyNameOnCard?: boolean
  showCaseButton?: boolean
  showProfileBlock?: boolean
  showServiceBlock?: boolean
  showMoreCases?: boolean
  /** 手机号（含副号）行：副号没有独立开关，跟随本项 */
  showContactPhone?: boolean
  showContactLandline?: boolean
  showContactEmail?: boolean
  showContactAddress?: boolean
  /** 0090：头像 / Logo（无 Logo 用简称）点击弹码入口，缺省 true */
  showCardCodeEntry?: boolean
  /** 0108：名片首页「生成名片海报」卡片是否显示，缺省 true；仅显式 false 关闭 */
  showPosterCard?: boolean
  /** 0092：入口标识样式 corner/dot/pill/none，缺省 corner */
  cardCodeBadgeStyle?: 'corner' | 'dot' | 'pill' | 'none'
  /** 0092：弹层背景 classic/brand/frost/ink，缺省 classic；码区恒为纯白安全区 */
  codeModalStyle?: 'classic' | 'brand' | 'frost' | 'ink'
  /** 公司简介最多显示行数 0~8，0（缺省）= 不截断 */
  introClamp?: number
  /** 留资入口标题，空串/缺省 = 用默认名「留下联系方式」 */
  leadEntryTitle?: string
  /** 整体风格（布局族）id；P1 起由后端根级下发，缺省按 default 渲染 */
  styleId?: string
  /** 品牌色系（纯颜色层）id；null / 缺省 = 用风格默认色 */
  brandColorId?: string | null
  /**
   * 风格系统 v2 模块变体组合（已由后端按白名单解析）。
   * 第 1 期只有管道：空对象 / 缺省 = 沿用 styleId 兼容版式，端上不挂 .mv-*，零突变；
   * app.wxss 本期无对应规则，写入口第 2 期才开放。
   */
  layoutVariants?: Record<string, string>
}
