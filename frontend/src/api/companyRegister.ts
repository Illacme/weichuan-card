import http, { toPaged, type Paged } from './request'

// 平台小程序「访客自助注册企业」的公开配置（no-store）。
// enabled：是否显示注册入口；autoApprove：是否免审核自动开通。
// 端上「我的」页据此决定是否渲染入口，只在平台级小程序（SOURCE_COMPANY_ID=0）用。
export function getCompanyRegisterConfig(): Promise<{ enabled: boolean; autoApprove: boolean }> {
  return http.get('/company-register/config').then((r: any) => ({
    enabled: r.enabled === true,
    autoApprove: r.autoApprove === true,
  }))
}

// 平台超管：企业注册申请列表（服务端分页；keyword 匹配企业名 / 管理员账号）
export function listCompanyRegisters(
  params: { page?: number; size?: number; keyword?: string; status?: string } = {}
): Promise<Paged<any>> {
  return http.get('/admin/company-registers', { params }).then((r) => toPaged(r))
}

// 通过 → 建企业 + 管理员 + 试用授权，返回 companyId
export function approveCompanyRegister(id: number): Promise<{ companyId: number }> {
  return http.post(`/admin/company-registers/${id}/approve`).then((r: any) => ({
    companyId: r.companyId as number,
  }))
}

// 驳回
export function rejectCompanyRegister(id: number, reason: string) {
  return http.post(`/admin/company-registers/${id}/reject`, { reason })
}
