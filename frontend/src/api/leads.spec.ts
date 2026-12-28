// leads.ts 复用 ./request（带 401 跳转 / element-plus 依赖链），本机内存跑 vitest
// 直接 import 会被 OOM kill——同 stats.spec.ts / audit.spec.ts 的取舍：桩掉请求层，
// 只验路径与参数透传、响应解包。

const mocks = vi.hoisted(() => ({
  httpGet: vi.fn(),
  httpPut: vi.fn(),
  httpPost: vi.fn(),
  rawGet: vi.fn(),
}))
// 导出走独立 axios 实例（./csv）：create/get 一并桩掉，否则 jsdom 下会真的发请求。
vi.mock('axios', () => ({ default: { create: () => ({ get: mocks.rawGet }) } }))
vi.mock('./request', () => ({
  default: { get: mocks.httpGet, put: mocks.httpPut, post: mocks.httpPost },
  toPaged: (r: any) => ({
    list: Array.isArray(r?.data) ? r.data : [],
    total: Number(r?.total ?? 0),
    page: Number(r?.page ?? 1),
    size: Number(r?.size ?? 20),
  }),
}))

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  adminLead,
  adminLeadFollow,
  adminLeadFollowCreate,
  adminLeadFollows,
  adminLeadExport,
  adminLeadOwners,
  adminLeads,
  LEAD_STATUS_LABELS,
} from './leads'
import { setCompanyScope } from '@/store/companyScope'

const LEADS_TS = readFileSync(resolve(process.cwd(), 'src/api/leads.ts'), 'utf8')
const AUDIT_TS = readFileSync(resolve(process.cwd(), 'src/api/audit.ts'), 'utf8')
const LEAD_GO = readFileSync(resolve(process.cwd(), '../backend/internal/handler/lead.go'), 'utf8')

describe('leads API', () => {
  beforeEach(() => {
    mocks.httpGet.mockReset()
    mocks.httpPut.mockReset()
    mocks.httpPost.mockReset()
  })

  it('列表：路径与全部筛选参数原样透传（keyword 是精确匹配，不做前端模糊）', async () => {
    mocks.httpGet.mockResolvedValue({ data: [], total: 0, page: 2, size: 10, summary: {} })
    await adminLeads({
      page: 2,
      size: 10,
      status: 'following',
      source: 'poster',
      staffId: 7,
      keyword: '王芳',
      from: '2026-01-01',
      to: '2026-01-31',
    })
    expect(mocks.httpGet).toHaveBeenCalledWith('/admin/leads', {
      params: {
        page: 2,
        size: 10,
        status: 'following',
        source: 'poster',
        staffId: 7,
        keyword: '王芳',
        from: '2026-01-01',
        to: '2026-01-31',
      },
    })
  })

  it('列表：清空筛选不传空串 / 0（后端缺省即「全部」），signal 仍透传', async () => {
    mocks.httpGet.mockResolvedValue({ data: [], total: 0, summary: {} })
    const signal = new AbortController().signal
    await adminLeads(
      { status: '', source: '', staffId: '', keyword: '', from: '', to: '' },
      { signal }
    )
    expect(mocks.httpGet).toHaveBeenCalledWith('/admin/leads', { params: {}, signal })
  })

  it('列表：解包分页元信息与不受筛选影响的四档 summary', async () => {
    mocks.httpGet.mockResolvedValue({
      data: [{ id: 9, name: '王芳' }],
      total: 1,
      page: 1,
      size: 20,
      summary: { new: 3, following: 2, won: 1, lost: 4 },
    })
    const r = await adminLeads({ status: 'new' })
    expect(r.list).toEqual([{ id: 9, name: '王芳' }])
    expect(r).toMatchObject({ total: 1, page: 1, size: 20 })
    expect(r.summary).toEqual({ new: 3, following: 2, won: 1, lost: 4 })
  })

  it('详情：按 id 取单条并返回 data', async () => {
    mocks.httpGet.mockResolvedValue({ data: { id: 42, note: '已电话确认' } })
    const d = await adminLead(42)
    expect(mocks.httpGet).toHaveBeenCalledWith('/admin/leads/42', undefined)
    expect(d).toEqual({ id: 42, note: '已电话确认' })
  })

  it('跟进：PUT 路径与 payload 整表透传（含 ownerAdminId=0 未分配）', async () => {
    mocks.httpPut.mockResolvedValue({ code: 0, msg: '已保存' })
    const payload = { status: 'won' as const, ownerAdminId: 0, note: '已成交' }
    await adminLeadFollow(42, payload)
    expect(mocks.httpPut).toHaveBeenCalledWith('/admin/leads/42/follow', payload, undefined)
  })

  it('跟进记录时间线：GET /admin/leads/:id/follows 返回 data 数组', async () => {
    const rows = [{ id: 1, content: '拨号后确认需求', channel: 'phone' }]
    mocks.httpGet.mockResolvedValue({ data: rows })
    expect(await adminLeadFollows(42)).toEqual(rows)
    expect(mocks.httpGet).toHaveBeenCalledWith('/admin/leads/42/follows', undefined)
  })

  it('记一条跟进：POST /admin/leads/:id/follows 透传 payload 并返回新记录', async () => {
    const created = { id: 2, content: '电话确认签约', channel: 'phone', statusAfter: 'won' }
    mocks.httpPost.mockResolvedValue({ data: created })
    const payload = { content: '电话确认签约', channel: 'phone' as const, status: 'won' as const, nextFollowAt: '2026-12-30' }
    expect(await adminLeadFollowCreate(42, payload)).toEqual(created)
    expect(mocks.httpPost).toHaveBeenCalledWith('/admin/leads/42/follows', payload, undefined)
  })

  it('负责人下拉只调 /admin/lead-owners，不用平台超管专属的 companies/:id/admins', async () => {
    mocks.httpGet.mockResolvedValue({ data: [{ id: 3, username: 'admin' }] })
    expect(await adminLeadOwners()).toEqual([{ id: 3, username: 'admin' }])
    expect(mocks.httpGet).toHaveBeenCalledWith('/admin/lead-owners', undefined)
    expect(LEADS_TS).toContain('/admin/lead-owners')
    expect(LEADS_TS).not.toContain('companies/${id}/admins')
  })
})

describe('线索契约守门', () => {
  it('四个后台路径与公开留资路径在前后端都能对上（五个路径都出现）', () => {
    // 后端 RegisterLeads 注册的五条路径：公开提交 / 撤回 + 后台列表 / 负责人 / 详情 / 跟进。
    const backendRoutes = [
      '/api/lead',
      '/api/admin/leads',
      '/api/admin/lead-owners',
      '/api/admin/leads/:id',
      '/api/admin/leads/:id/follow',
    ]
    for (const route of backendRoutes) {
      expect(LEAD_GO, `后端缺路径 ${route}`).toContain(`"${route}"`)
    }
    expect(LEAD_GO).toContain('"/api/admin/leads/:id/follows"')
    expect(LEAD_GO).toContain('"/api/employee/leads/:id/follows"')
    expect(LEADS_TS).toContain('`/admin/leads/${id}/follows`')
    // 前端四个调用点，路径与 HTTP 方法一一对应。
    expect(LEADS_TS).toContain("http.get('/admin/leads'")
    expect(LEADS_TS).toContain('`/admin/leads/${id}`')
    expect(LEADS_TS).toContain('`/admin/leads/${id}/follow`')
    expect(LEADS_TS).toContain("http.get('/admin/lead-owners'")
    expect(LEADS_TS).toContain('http.put')
  })

  it('状态中文名四档齐全，审计三条动作中文名已补', () => {
    expect(LEAD_STATUS_LABELS).toEqual({
      new: '待联系',
      following: '跟进中',
      won: '已成交',
      lost: '已放弃',
    })
    for (const label of ['访客提交留资', '跟进访客线索', '访客撤回留资', '新增线索跟进记录']) {
      expect(AUDIT_TS).toContain(label)
    }
  })
})


describe('adminLeadExport', () => {
  beforeEach(() => {
    mocks.rawGet.mockReset()
    // 作用域是模块级全局变量：不重置会让上一个用例的企业串进来
    setCompanyScope(0, false)
    // jsdom 不实现 URL.createObjectURL，桩掉才能走下载分支
    ;(globalThis as any).URL.createObjectURL = vi.fn(() => 'blob:fake')
    ;(globalThis as any).URL.revokeObjectURL = vi.fn()
  })

  it('走 /admin/leads/export，筛选参数原样带上', async () => {
    mocks.rawGet.mockResolvedValue({
      headers: { 'content-type': 'text/csv; charset=utf-8' },
      data: new Blob(['x']),
    })
    await adminLeadExport({ status: 'new', keyword: '张伟', from: '2026-11-01' })
    expect(mocks.rawGet).toHaveBeenCalledWith('/admin/leads/export', {
      params: { status: 'new', keyword: '张伟', from: '2026-11-01' },
      responseType: 'blob',
    })
  })

  // 后端在无数据 / 超 5000 条时回 code=1 而不是空文件，必须把 msg 抛出来，
  // 否则用户拿到一个打不开的 .csv，还以为「导出成功了只是没数据」。
  it('业务失败信封抛出口袋里的 msg，不当 CSV 下载', async () => {
    mocks.rawGet.mockResolvedValue({
      headers: { 'content-type': 'application/json' },
      data: { text: async () => JSON.stringify({ code: 1, msg: '当前筛选条件下没有线索' }) },
    })
    await expect(adminLeadExport({ status: 'won' })).rejects.toThrow('当前筛选条件下没有线索')
  })
})
