import http from './request'

// 风格系统 v2 · 第 0 期合同层（只读）。
//
// 这份清单描述「端上将来会支持的模块变体与预设组合」，当前端上尚未渲染
// （enabled 恒 false）。前端只读展示、不提供选择或保存，等第 1 期端上落地后
// 才接选择控件。模块/变体/预设的唯一真值在后端 internal/stylepreset 包。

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
  /** 第 0 期恒 false：端上未渲染，不能让用户以为现在就能选 */
  enabled: boolean
}

/** 只读：风格预设组合清单（企业管理员可读，与风格页同一批用户）。 */
export function getStylePresets() {
  return http.get<{ code: number; msg?: string; data?: StylePresetsData }>('/admin/mp-style-presets')
}
