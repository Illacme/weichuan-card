import http from './request'

// 通知通道投递状态（0105）：把群机器人、定向提醒、微信订阅三条外部通道的
// 最近成功 / 失败结果汇总到「消息通知」页顶部，让「配好了却收不到」有据可查。
//
// 后端契约见 backend/internal/handler/notify_health.go：
//   GET /admin/notify/health   本企业三通道投递状态（只读，按 targetCompanyID 隔离）
//
// 失败文案只含受控中文提示，不含 webhook / Secret / openid / 访客 PII。
export type NotifyChannel = 'bot' | 'directed_app' | 'wx_subscribe'

export interface NotifyHealthChannel {
  channel: NotifyChannel
  label: string
  tab: string
  configured: boolean
  enabled: boolean
  lastOkAt: string | null
  lastError: string
  lastErrorAt: string | null
  failCount: number
  lastSubject: string
}

export interface NotifyHealthData {
  companyId: number
  channels: NotifyHealthChannel[]
}

const EMPTY: NotifyHealthData = { companyId: 0, channels: [] }

export function getNotifyHealth(): Promise<NotifyHealthData> {
  return http
    .get('/admin/notify/health', { __silent: true } as any)
    .then((r: any) => (r?.data ?? EMPTY) as NotifyHealthData)
}
