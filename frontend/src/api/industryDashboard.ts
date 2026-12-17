import http from './request'

// 平台跨企业行业看板（只读）。按行业包 + 维度分组看多家企业的分布。
// 只写页面真正消费的字段，不复制后端整份 JSON。

/** 一个维度值（如「一级」）下所有企业的聚合。 */
export interface IndustryDashboardGroup {
  value: string
  /** 参与这一组的企业数（含埋点为 0 的企业） */
  companies: number
  /** 转发数/访问数×100，0~100 的百分数 */
  shareRate: number
  /** 该组企业的留资条数 */
  leadCount: number
  /** 海报保存数/访问数×100 */
  posterRate: number
}

export interface IndustryDashboard {
  packCode: string
  dimension: string
  /** 维度的中文名（来自包的字段定义 label） */
  dimensionName: string
  /** 样本企业数（启用 + 绑本包） */
  totalCompanies: number
  /** 真填了该维度字段的企业数（含字面值恰为「未填写」的，按数据事实计） */
  filledCompanies: number
  /** 字段填写率百分数 0~100，保留一位；样本为 0 时回 0 */
  fillRate: number
  /** 按维度值分组；未填写组在最后 */
  groups: IndustryDashboardGroup[]
}

/**
 * 查行业看板。packCode / dimension 必填；dimension 必须是该包 company 级单选/文本字段。
 * 日期可缺省（全部时间），口径与通用统计一致。
 */
export function getIndustryDashboard(params: {
  packCode: string
  dimension: string
  from?: string
  to?: string
}) {
  return http.get<{ code: number; msg?: string; data?: IndustryDashboard }>(
    '/admin/stats/industry',
    { params }
  )
}
