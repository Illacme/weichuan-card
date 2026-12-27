import http from './request'

// 风格系统 v2 · 合同层。
//
// 这份清单描述模块变体与预设组合。模块/变体/预设的唯一真值在后端
// internal/stylepreset 包，前端不硬编码白名单，一律从这里读。
// 第 1 期端上了 .mv-* 解析、第 2 期落了视觉与后台单模块选择，
// 本轮开放「整套预设一键套用」：
//   - variants 白名单用于「风格模板」页签的单模块变体选择（已可选可存）；
//   - presets 里 legacyStyleId 为空、variants 非空的 preset-* 可一键套用；
//   - enabled=true 表示整套预设一键套用已开放，旧后端仍返回 false 时前端保持只读。

export interface StyleVariantDef {
  module: string
  variants: string[]
}

export interface StylePreset {
  id: string
  name: string
  description: string
  /** 非空表示这是旧 4 套风格的兼容预设，端上仍按该 styleId 渲染现有观感 */
  legacyStyleId?: string
  variants: Record<string, string>
}

export interface StylePresetsData {
  presets: StylePreset[]
  variants: StyleVariantDef[]
  /** 整套预设一键套用是否已开放（旧后端恒 false；单模块变体选择不受此项控制） */
  enabled: boolean
}

/** 只读：风格预设组合清单（企业管理员可读，与风格页同一批用户）。 */
export function getStylePresets() {
  return http.get<{ code: number; msg?: string; data?: StylePresetsData }>('/admin/mp-style-presets')
}
