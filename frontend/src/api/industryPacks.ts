import http from './request'

// 行业包（P0 只读）：编译内置的开通资产，随二进制分发，后台不能上传也不能编辑。
//
// 包只描述「结构与默认值」——外观档位、分类骨架、文案、推荐素材标签、流程开关，
// 绝不含任何企业数据。开通企业时它的内容会被**复制**成租户自己的行，
// 运行期一律读那些行，所以包退役 / 改版 / 从二进制移除都不影响已开通的企业。

export interface IndustryPackCategory {
  name: string
  sort: number
}

export interface IndustryPack {
  code: string
  name: string
  version: string
  /** deprecated = 已退役：清单保留（已绑定的企业还要读它做 diff），但不能再用于开通 */
  status: 'stable' | 'deprecated'
  description: string
  /** 推荐风格（mptemplate 白名单） */
  styleId: string
  /** 推荐品牌色系；空串 = 用该风格的默认色 */
  brandColorId: string
  /** 该外观组合是否需要 mp_template_advanced 授权 */
  advancedAppearance: boolean
  /** 本包依赖的授权功能键；空 = 只要基础版就能开通 */
  features: string[]
  /** 分类骨架：数组顺序即小程序 Tab 顺序 */
  categories: IndustryPackCategory[]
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

/** 某企业当前包。注意它回答的是「当初开了什么」，不是「界面上现在长什么样」。 */
export function getCompanyIndustryPack(id: number) {
  return http.get<{ code: number; data?: CompanyIndustryPack }>(`/admin/companies/${id}/industry-pack`)
}
