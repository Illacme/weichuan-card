// 本人提醒偏好（0106）：员工 / 管理员各自可关闭「企微 / 钉钉定向提醒」，
// 不必让管理员清空 userid 映射。微信一次性订阅仍走授权流程，这里只读取其状态。
//
// 员工令牌与管理员令牌是两套身份，必须分别用 request / adminRequest，
// 不混用（见 utils/adminRequest.ts 头注释）。

import { request, type ApiResult } from './request'
import { adminRequest } from './adminRequest'
import type { RequestSignal } from './latest'

export interface NotifyPreference {
  role: 'employee' | 'admin'
  wxSubscribed: boolean
  wxLabel: string
  directedNotify: boolean
  directedProvider: 'wecom' | 'dingtalk' | 'feishu'
  directedConfigured: boolean
  directedBound: boolean
}

const PATH = '/api/me/notify-preference'

// 读接口接 latestGuard 的 signal（连续重查时旧响应不能盖新偏好）；
// 写接口刻意不接 signal——取消一次提交只会让本人以为没点动，而后端可能已落库。
export function getEmployeeNotifyPreference(signal?: RequestSignal): Promise<ApiResult<NotifyPreference>> {
  return request<ApiResult<NotifyPreference>>('GET', PATH, undefined, signal)
}

export function setEmployeeDirectedNotify(directedNotify: boolean): Promise<ApiResult<NotifyPreference>> {
  return request<ApiResult<NotifyPreference>>('PUT', PATH, { directedNotify })
}

export function getAdminNotifyPreference(signal?: RequestSignal): Promise<ApiResult<NotifyPreference>> {
  return adminRequest<NotifyPreference>('GET', PATH, undefined, signal)
}

export function setAdminDirectedNotify(directedNotify: boolean): Promise<ApiResult<NotifyPreference>> {
  return adminRequest<NotifyPreference>('PUT', PATH, { directedNotify })
}
