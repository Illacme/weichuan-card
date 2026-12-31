import http from './request'

// 行业包（P0 只读）：编译内置的开通资产，随二进制分发，后台不能上传也不能编辑。
//
// 包只描述「结构与默认值」——外观档位、分类骨架、文案、推荐素材标签、流程开关，
// 绝不含任何企业数据。开通企业时它的内容会被**复制**成租户自己的行，
// 运行期一律读那些行，所以包退役 / 改版 / 从二进制移除都不影响已开通的企业。

export interface IndustryPackCategory {
  name: string
  sort: number
  /** 分类默认封面素材引用（内嵌素材库 icon 分类的素材 ID）；不声明则建分类不设封面 */
  iconAssetId?: string
  /**
   * 默认封面缩略图相对路径（内嵌素材库 thumb，后端从同一个 iconAssetId 解析）。
   * 只读展示用：直接喂 libraryFileUrl()，不必再拿 ID 去素材库反查。
   * 没有 iconAssetId 或素材库读不到时为缺省（不渲染缩略图）。
   */
  iconThumb?: string
}

/**
 * 默认板块标题。null = 本包不设定（端上沿用写死的默认名），空串 = 明确回落默认名；
 * 两者在端上呈现相同，保留区别是为了后续升级 diff 能分辨「客户清空过」与「包没给过」。
 */
export interface IndustryPackContent {
  introTitle: string | null
  achievementTitle: string | null
  serviceTitle: string | null
  leadEntryTitle: string | null
}

/** 流程开关默认值。null = 本包不设定（沿用建企业缺省）。 */
export interface IndustryPackWorkflow {
  showLeadEntry: boolean | null
  /** 留资承诺联系天数；0 = 不承诺 */
  leadPromiseDays: number | null
}

/** 推荐素材关键词：图标用行业词，封面/海报用调性风格词（见 gen_library.py 的 STYLE_SCENE_TAGS） */
export interface IndustryPackAssets {
  iconKeywords: string[]
  coverKeywords?: string[]
  posterKeywords?: string[]
}

/** 行业海报默认值（P0-1）：开通 / 绑包 / 升级时复制进企业 PosterTemplate */
export interface IndustryPackPoster {
  template: string
  templateName: string
  textColor: 'auto' | 'light' | 'dark'
  textColorName: string
  posterFont: string
  posterFontName: string
  customText: string
  /** 3~5 条朋友圈文案模板（可含 {{name}} / {{company}} / {{phone}} 占位符） */
  copywriting: string[]
  /** 背景关键词（复用 assets.posterKeywords） */
  backgroundKeywords: string[]
}

/** 包详情里一条推荐素材缩略图；只写页面真正消费的三列，前端不拿 id 反查素材库。 */
export interface IndustryPackRecommendedItem {
  id: string
  name: string
  /** 素材库 thumb 相对路径，喂 libraryFileUrl() */
  thumb: string
}

/** 一组推荐素材（icon / cover / poster）；keywords 与 items 同源，便于对着标签看图。 */
export interface IndustryPackRecommendedGroup {
  category: string
  keywords: string[]
  items: IndustryPackRecommendedItem[]
}

/** 平台跨企业行业看板预置：维度字段与卡片指标；实际分布由 /admin/stats/industry 返回 */
export interface IndustryPackDashboard {
  dimensions: string[]
  cards: string[]
}

/**
 * 包使用情况（平台运营视角，由后端按企业绑定记账实时聚合）：
 * - boundCompanies 绑定企业数（含已停用企业）；
 * - outdatedCompanies 其中还停在旧版本、可升级的企业数；
 * - lastAppliedAt 最近一次应用时间（RFC3339，开通或升级都会刷新）；无企业绑定为 null。
 */
export interface IndustryPackUsage {
  boundCompanies: number
  outdatedCompanies: number
  lastAppliedAt: string | null
}

export interface IndustryPack {
  code: string
  name: string
  version: string
  /** deprecated = 已退役：清单保留（已绑定的企业还要读它做 diff），但不能再用于开通 */
  status: 'stable' | 'deprecated'
  description: string
  /** 推荐风格 id（mptemplate 白名单） */
  styleId: string
  /** 中文展示名由服务端下发；旧后端缺字段时回落 styleId */
  styleName?: string
  /** 推荐品牌色系 id；空串 = 用该风格的默认色 */
  brandColorId: string
  /** 中文展示名；未指定色系时为「默认色」 */
  brandColorName?: string
  /** 列表色块主色（十六进制），来自 mptemplate 预览色 */
  primaryColor?: string
  /** 包声明的顶部主色浓度 0~100；旧后端缺字段时不显示数字 */
  bgGradientStrength?: number
  /** 风格系统 v2：包绑定的预设 id；空串 = 不套预设 */
  stylePresetId: string
  /** 风格系统 v2：预设 + 包覆盖后的有效模块变体；空对象 = 沿用 styleId 版式 */
  variants: Record<string, string>
  /** 后台运行时是否允许选用本包；退役包恒 false，未配置覆盖时跟随 status */
  runtimeEnabled: boolean
  /** 该外观组合是否需要 mp_template_advanced 授权 */
  /** 本包依赖的授权功能键；空 = 只要基础版就能开通 */
  features: string[]
  /** 分类骨架：数组顺序即小程序 Tab 顺序 */
  categories: IndustryPackCategory[]
  content: IndustryPackContent
  workflow: IndustryPackWorkflow
  /** 行业海报默认值；老包未声明时缺省 */
  poster?: IndustryPackPoster
  assets: IndustryPackAssets
  /** 按包关键词解析出的三组推荐素材缩略图；与 assets 关键词同源，包详情只读展示 */
  recommendedAssets: IndustryPackRecommendedGroup[]
  dashboard: IndustryPackDashboard
  usage: IndustryPackUsage
}

/** 某企业当前绑定的包与版本。code 为空串表示未绑定（存量企业 / 手动创建未选包）。 */
export interface CompanyIndustryPack {
  companyId: number
  code: string
  version: string
  /** 最近一次应用时间（RFC3339）；null = 从未应用 */
  appliedAt: string | null
  /** 当前二进制里该包的版本；空串 = 这个版本已经不认识这个包 */
  currentVersion: string
  /** 记录的版本与当前版本不一致 → 该升级了。包已被移除时为 false（那叫「不认识」，不叫过时） */
  outdated: boolean
}

export function listIndustryPacks() {
  return http.get<{ code: number; data?: IndustryPack[] }>('/admin/industry-packs')
}

export function getIndustryPack(code: string) {
  return http.get<{ code: number; data?: IndustryPack }>(`/admin/industry-packs/${code}`)
}

/**
 * 平台超管启用 / 停用内置行业包（平台管理）。
 * 只影响后续开通 / 绑包 / 换包 / 升级，已开通企业不受影响；
 * 包内容仍随编译清单走，这里只写运行时的启用状态覆盖行。
 */
export function setIndustryPackStatus(code: string, enabled: boolean) {
  return http.post<{ code: number; msg?: string; data?: { code: string; enabled: boolean } }>(
    `/admin/industry-packs/${encodeURIComponent(code)}/status`,
    { enabled },
  )
}

/** 包自身版本历史的一条变更：由相邻两版实际清单算出，不是手写说明。 */
export interface IndustryPackHistoryChange {
  kind: 'added' | 'changed' | 'removed'
  section: string
  target: string
  text: string
}

/** 包的一个已归档版本；current=true 表示当前二进制里的版本。 */
export interface IndustryPackVersion {
  version: string
  current: boolean
  changes: IndustryPackHistoryChange[]
}

/**
 * 包维度的版本历史（只读）。与企业侧 my-industry-pack/history 不同：
 * 那个读审计回答「这家企业何时绑/升/换」，这里回答「包本身改了什么」。
 */
export function getIndustryPackHistory(code: string) {
  return http.get<{ code: number; data?: IndustryPackVersion[] }>(
    `/admin/industry-packs/${encodeURIComponent(code)}/history`,
  )
}

/** 某企业当前包。注意它回答的是「当初开了什么」，不是「界面上现在长什么样」。 */
export function getCompanyIndustryPack(id: number) {
  return http.get<{ code: number; data?: CompanyIndustryPack }>(`/admin/companies/${id}/industry-pack`)
}

/**
 * 企业管理员看「本企业」绑定的行业包（只读）。企业 id 从登录态取，不收参数。
 * pack 与平台包视图同字段，但不含 usage（那家企业数与企业管理员无关）与 status
 * （退役是平台运营口径：企业绑着的包即使退役也照常展示预设内容）。
 * 包已从二进制移除时 code/version 仍有值、pack=null、offlinePack=true。
 */
export interface MyIndustryPack {
  companyId: number
  code: string
  version: string
  appliedAt: string | null
  outdated: boolean
  offlinePack: boolean
  // 企业侧视图不含 usage / status / 平台运行时开关：那些都是平台运营口径
  pack: (
    Omit<IndustryPack, 'usage' | 'status' | 'runtimeEnabled'> & {
      usage?: never
      status?: never
      runtimeEnabled?: never
    }
  ) | null
}

export function getMyIndustryPack() {
  // __silent：只读页自己用行内状态说明失败。拦截器再弹一条全局红条会和页面中间那句
  // 「加载失败」重复，同一次失败不该出现两条提示。作用范围按当前企业：企业管理员固定本
  // 企业，平台超管按 ?companyId= 看当前选中的那家，不再是「平台身份直接拒绝」。
  return http.get<{ code: number; msg?: string; data?: MyIndustryPack }>(
    '/admin/my-industry-pack',
    { __silent: true } as any
  )
}

/**
 * 企业行业包应用历史（只读，企业管理员看本企业）。
 * 来源不是新表，而是审计日志里的按包开通 / 绑定 / 升级 / 换包四类记录；
 * 后端按审计 target_id 查（company_id 记的是操作者，平台代操作时为 0）。
 */
export interface IndustryPackHistoryEntry {
  id: number
  action: string
  createdAt: string
  actorName: string
  /** 变更后的包 code；升级为空表示同包 */
  packCode: string
  fromCode: string
  fromVersion: string
  toVersion: string
}

export function getMyIndustryPackHistory(params: { page?: number; size?: number } = {}) {
  return http.get<{
    code: number
    msg?: string
    data?: IndustryPackHistoryEntry[]
    total?: number
    page?: number
    size?: number
  }>('/admin/my-industry-pack/history', { params, __silent: true } as any)
}

/** 行业包应用时由后端按基线比较给出的「海报默认值」冲突 / 采用字段名 */
export type IndustryPackPosterAdoptField =
  | 'posterTemplate'
  | 'posterTextColor'
  | 'posterFont'
  | 'posterCustomText'
  | 'posterCopywriting'

/** 应用行业包（升级 / 首次绑定 / 换包）时一项被采用 / 被保留（客户改过）的配置差异 */
export interface IndustryPackApplyChange {
  field: string
  label: string
  from: string
  to: string
}

/** 应用行业包结果：只改客户没动过的项，客户改过的保留在 kept 里 */
export interface IndustryPackApplyResult {
  fromVersion: string
  toVersion: string
  applied: IndustryPackApplyChange[]
  kept: IndustryPackApplyChange[]
  /** 新版本 / 新包才有的分类，已补进企业分类骨架 */
  addedCategories: string[]
  /** 上次包有、现网已不见的分类：视为客户删除/改名，不复活 */
  keptCategories: string[]
  /** 换包时停用的旧包独有分类（只关 enabled 不删，可在业绩分类页重新启用）；首次绑定 / 升级恒空 */
  disabledCategories: string[]
  /** 已有同名分类原封面为空、本次补上包默认封面的分类名（客户改过的封面不覆盖） */
  filledCategoryIcons: string[]
  appliedAt: string
}

/** 升级预览（只读）：与升级接口共用同一套校验与计划，确认前给运营看清差异 */
export interface IndustryPackUpgradePreview {
  fromVersion: string
  toVersion: string
  /** 将更新（采用新版本默认值）的项 */
  applied: IndustryPackApplyChange[]
  /** 冲突项：客户已改过、升级会保留客户当前值的项（to 是新版本默认值） */
  kept: IndustryPackApplyChange[]
  /** 新版本新增、将补进企业的分类 */
  addedCategories: string[]
  /** 客户删改过、不会复活的旧分类 */
  keptCategories: string[]
  /** 已有同名分类原封面为空、将补上包默认封面的分类名 */
  filledCategoryIcons: string[]
}

/**
 * 预览企业已绑定行业包的升级差异（平台超管，只读）。
 * 弹窗确认前的清单来自这里；实际升级调 upgradeCompanyIndustryPack，两者同一个后端计划。
 */
export function previewCompanyIndustryPack(id: number) {
  return http.post<{ code: number; msg?: string; data?: IndustryPackUpgradePreview }>(
    `/admin/companies/${id}/industry-pack/preview`,
    {}
  )
}

/**
 * 把企业已绑定的行业包升级到当前版本（平台超管）。
 * 服务端按上次应用快照判断：客户改过的项默认保留、未改过的采用新默认值。
 * adoptFields 为冲突项里选「采用新版本」的字段名（只能是预览 kept 里的 field），
 * 不传 / 空数组 = 所有冲突项保留客户当前值；任意一步失败整体回滚。
 */
export function upgradeCompanyIndustryPack(id: number, adoptFields: string[] = []) {
  return http.post<{ code: number; msg?: string; data?: IndustryPackApplyResult }>(
    `/admin/companies/${id}/industry-pack/upgrade`,
    { adoptFields }
  )
}

/**
 * 未绑定行业包的企业首次绑定（平台超管）。
 * 以建企业缺省为基线：客户改过的项保留、其余采用包默认；分类只补新增不重复；失败整体回滚。
 */
export function bindCompanyIndustryPack(id: number, industryPackCode: string) {
  return http.post<{ code: number; msg?: string; data?: IndustryPackApplyResult }>(
    `/admin/companies/${id}/industry-pack/bind`,
    { industryPackCode }
  )
}

/**
 * 已绑定行业包的企业换到另一个包（平台超管）。
 * 不删除已有分类与案例，只补新包新增分类；客户改过的项保留、其余采用新包默认；
 * disableOldPackCategories 默认 true：停用仍启用且同名的旧包独有分类（只改开关不删除）；失败整体回滚。
 */
export function switchCompanyIndustryPack(
  id: number,
  industryPackCode: string,
  disableOldPackCategories = true,
  adoptFields: string[] = []
) {
  return http.post<{ code: number; msg?: string; data?: IndustryPackApplyResult }>(
    `/admin/companies/${id}/industry-pack/switch`,
    { industryPackCode, disableOldPackCategories, adoptFields }
  )
}

/**
 * 换包预览（只读）：目标包 code 由参数给出，返回与换包接口同一套计划。
 * 选完目标包后拉它展示冲突项，让运营确认前逐项决定「保留当前值 / 采用新包」。
 */
export function previewCompanyPackSwitch(id: number, industryPackCode: string) {
  return http.post<{ code: number; msg?: string; data?: IndustryPackUpgradePreview }>(
    `/admin/companies/${id}/industry-pack/switch-preview`,
    { industryPackCode }
  )
}
