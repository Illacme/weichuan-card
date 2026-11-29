// 页面埋点测试共用：0068 起 track() 每条都带匿名 visitor / sessionId，
// 页面用例只关心自己的业务字段（staffId / eventType / targetId / source）。
// 这里剥掉两个匿名维度，让既有的「精确相等」断言保持可读；同时校验形状，
// 端上生成错格式（后端会拒绝整条埋点）会在这里红，而不是等到后台指标恒 0。
import { expect } from 'vitest'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function trackPayload(payload: any): Record<string, unknown> {
  expect(payload && typeof payload === 'object').toBe(true)
  expect(payload.visitor).toMatch(UUID_RE)
  expect(payload.sessionId).toMatch(UUID_RE)
  const { visitor, sessionId, ...business } = payload
  void visitor
  void sessionId
  return business
}
