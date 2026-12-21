// 审核结果落地页：订阅消息点开后进的免登录结果页。
//
// 为什么要单独一页：申请人在提交时还没有账号，驳回通知绝不能甩到 login 页（他没账号可登），
// 而应落到一个只凭提交时下发的签名凭证就能自查进度与驳回理由的页面。
// 这条链路是「一次性订阅不保证送达」的第二条兜底路，与成功页里的进度查询同源。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  installPageCapture,
  capturedPage,
  makeInstance,
  installWx,
  flush,
} from './helpers/harness'

const mocks = vi.hoisted(() => ({
  request: vi.fn(async (..._args: any[]): Promise<any> => ({})),
}))

vi.mock('../utils/request', () => ({ request: mocks.request }))

const HERE = dirname(fileURLToPath(import.meta.url))
let wxStub: any
let storage: Map<string, any>

beforeEach(() => {
  vi.resetModules()
  installPageCapture()
  const installed = installWx()
  wxStub = installed.wx
  storage = installed.storage
  mocks.request.mockClear()
  mocks.request.mockResolvedValue({ code: 0, data: { status: 'pending', statusText: '审核中', rejectReason: '' } })
})

async function page() {
  await import('../pages/apply/result/result')
  return makeInstance(capturedPage())
}

describe('结果页：按申请类型选凭证与接口', () => {
  it('kind=open：读 applyProgressToken 并查 /api/apply/progress', async () => {
    storage.set('applyProgressToken', 'tok-open')
    const p = await page()
    p.onLoad({ kind: 'open' })
    p.onShow()
    await flush()

    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/apply/progress', { token: 'tok-open' })
  })

  it('kind=company-register：读 companyRegisterProgressToken 并查 /api/company-register/progress', async () => {
    storage.set('companyRegisterProgressToken', 'tok-reg')
    const p = await page()
    p.onLoad({ kind: 'company-register' })
    p.onShow()
    await flush()

    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/company-register/progress', { token: 'tok-reg' })
  })

  it('缺省 kind 按 open 处理，兼容不带参数的旧通知', async () => {
    storage.set('applyProgressToken', 'tok-open')
    const p = await page()
    p.onLoad({})
    p.onShow()
    await flush()

    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/apply/progress', { token: 'tok-open' })
  })
})

describe('结果页：展示驳回理由与友好降级', () => {
  it('驳回态：展示状态文案与驳回理由', async () => {
    storage.set('applyProgressToken', 'tok-open')
    mocks.request.mockResolvedValueOnce({
      code: 0, data: { status: 'rejected', statusText: '未通过', rejectReason: '手机号不属于本公司' },
    })
    const p = await page()
    p.onLoad({ kind: 'open' })
    p.onShow()
    await flush()

    expect(p.data.statusText).toBe('未通过')
    expect(p.data.rejectReason).toBe('手机号不属于本公司')
    expect(p.data.loading).toBe(false)
  })

  it('无凭证：不发请求，给出明确提示而不是空白页', async () => {
    const p = await page()
    p.onLoad({ kind: 'open' })
    p.onShow()
    await flush()

    expect(mocks.request).not.toHaveBeenCalled()
    expect(p.data.error).toContain('凭证')
    expect(p.data.loading).toBe(false)
  })

  it('接口失败：展示可重试的错误，不清掉已查到的状态', async () => {
    storage.set('applyProgressToken', 'tok-open')
    mocks.request.mockResolvedValueOnce({ code: 1, msg: '凭证已过期' })
    const p = await page()
    p.onLoad({ kind: 'open' })
    p.onShow()
    await flush()

    expect(p.data.error).toBe('凭证已过期')
    expect(p.data.loading).toBe(false)
  })

  it('重新查询按钮：有凭证时可再次发起同一查询', async () => {
    storage.set('applyProgressToken', 'tok-open')
    const p = await page()
    p.onLoad({ kind: 'open' })
    p.onShow()
    await flush()
    mocks.request.mockClear()

    p.onRetry()
    await flush()
    expect(mocks.request).toHaveBeenCalledWith('GET', '/api/apply/progress', { token: 'tok-open' })
  })
})

describe('静态守门', () => {
  const appJSON = JSON.parse(readFileSync(resolve(HERE, '../app.json'), 'utf8'))
  const resultWXML = readFileSync(resolve(HERE, '../pages/apply/result/result.wxml'), 'utf8')

  it('结果页已注册且标题是「审核结果」', () => {
    expect(appJSON.pages).toContain('pages/apply/result/result')
    const pageJSON = JSON.parse(readFileSync(resolve(HERE, '../pages/apply/result/result.json'), 'utf8'))
    expect(pageJSON.navigationBarTitleText).toBe('审核结果')
  })

  it('WXML 展示状态、驳回理由与无凭证提示', () => {
    expect(resultWXML).toContain('statusText')
    expect(resultWXML).toContain('rejectReason')
    expect(resultWXML).toContain('error')
    expect(resultWXML).toContain('onRetry')
  })
})
