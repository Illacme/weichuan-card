import type { AxiosRequestConfig } from 'axios'
import http from './request'

// 群机器人通知配置（0100 企业微信 → 第 170 轮扩展钉钉 / 飞书）。
//
// 后端契约见 backend/internal/handler/wecom.go：
//   GET    /api/admin/wecom-bot       本企业配置（未配置 configured=false）
//   PUT    /api/admin/wecom-bot       保存 / 启停（webhook 留空表示不改地址）
//   DELETE /api/admin/wecom-bot       解除绑定
//   POST   /api/admin/wecom-bot/test  往群里发一条测试消息
//
// 接口永远不回 webhook 原文，只有掩码（前 4 后 4）；写操作一律 __silent，
// 失败原因由页面行内提示自己说明，不再叠一条全局红条。
export interface WecomBotConfig {
  configured: boolean
  enabled: boolean
  provider?: string
  webhookMasked: string
  lastOkAt: string | null
  lastError: string
  lastErrorAt: string | null
  companyId: number
}

const EMPTY: WecomBotConfig = {
  configured: false,
  enabled: false,
  webhookMasked: '',
  lastOkAt: null,
  lastError: '',
  lastErrorAt: null,
  companyId: 0,
}

export function getWecomBot(config?: AxiosRequestConfig): Promise<WecomBotConfig> {
  return http
    .get('/admin/wecom-bot', config)
    .then((r: any) => (r?.data ?? EMPTY) as WecomBotConfig)
}

export function saveWecomBot(payload: { webhook?: string; enabled?: boolean }): Promise<WecomBotConfig> {
  return http
    .put('/admin/wecom-bot', payload, { __silent: true } as any)
    .then((r: any) => (r?.data ?? EMPTY) as WecomBotConfig)
}

export function deleteWecomBot(): Promise<WecomBotConfig> {
  return http
    .delete('/admin/wecom-bot', { __silent: true } as any)
    .then((r: any) => (r?.data ?? EMPTY) as WecomBotConfig)
}

export function testWecomBot(): Promise<WecomBotConfig> {
  return http
    .post('/admin/wecom-bot/test', {}, { __silent: true } as any)
    .then((r: any) => (r?.data ?? EMPTY) as WecomBotConfig)
}
