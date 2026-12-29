import http from './request'

// 企业自建应用定向提醒（0103 企微 → 0104 钉钉 → 0107 飞书）。
//
// 后端契约见 backend/internal/handler/wecom_app.go：
//   GET    /admin/wecom-app       本企业配置 + 三平台成员 userid 映射
//   PUT    /admin/wecom-app       保存 / 启停凭据，或单独维护当前 provider 的成员映射
//   DELETE /admin/wecom-app       解除应用绑定（保留三套成员映射）
//   POST   /admin/wecom-app/test  往指定 userid 或已绑定管理员发测试消息
//
// secret 只写不读：接口只回掩码 secretMasked；写操作一律 __silent，
// 失败原因由页面行内提示自己说明，不再叠一条全局红条。
export type DirectedProvider = 'wecom' | 'dingtalk' | 'feishu'

export interface WecomAppBinding {
  id: number
  name: string
  wecomUserid: string
  dingtalkUserid: string
  feishuUserid: string
  directedNotify: boolean
}

export interface WecomAppConfig {
  configured: boolean
  enabled: boolean
  provider: DirectedProvider
  corpId: string
  agentId: string
  secretMasked: string
  lastOkAt: string | null
  lastError: string
  lastErrorAt: string | null
  companyId: number
  admins: WecomAppBinding[]
  employees: WecomAppBinding[]
}

export interface WecomAppSavePayload {
  provider?: DirectedProvider
  corpId?: string
  agentId?: string
  secret?: string
  enabled?: boolean
  staffUserids?: Record<string, string>
  adminUserids?: Record<string, string>
}

const EMPTY: WecomAppConfig = {
  configured: false,
  enabled: false,
  provider: 'wecom',
  corpId: '',
  agentId: '',
  secretMasked: '',
  lastOkAt: null,
  lastError: '',
  lastErrorAt: null,
  companyId: 0,
  admins: [],
  employees: [],
}

export function getWecomApp(): Promise<WecomAppConfig> {
  return http.get('/admin/wecom-app').then((r: any) => (r?.data ?? EMPTY) as WecomAppConfig)
}

export function saveWecomApp(payload: WecomAppSavePayload): Promise<WecomAppConfig> {
  return http
    .put('/admin/wecom-app', payload, { __silent: true } as any)
    .then((r: any) => (r?.data ?? EMPTY) as WecomAppConfig)
}

export function deleteWecomApp(): Promise<WecomAppConfig> {
  return http
    .delete('/admin/wecom-app', { __silent: true } as any)
    .then((r: any) => (r?.data ?? EMPTY) as WecomAppConfig)
}

export function testWecomApp(userid?: string): Promise<WecomAppConfig> {
  return http
    .post('/admin/wecom-app/test', { userid: userid || '' }, { __silent: true } as any)
    .then((r: any) => (r?.data ?? EMPTY) as WecomAppConfig)
}
