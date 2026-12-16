import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent } from 'vue'

// 我的行业包（企业管理员只读）。钉四件事：
//   ① 绑定态如实显示本企业包名/版本/预设内容；
//   ② 未绑定显示空态、不报错；包下线显示警告但不崩；
//   ③ 应用历史只读展示四类包动作，失败有可见提示、不连带弄丢当前包信息；
//   ④ 页面上没有任何写操作入口——这里只读，不该有编辑/换包按钮。

vi.mock('@/api/industryPacks', () => ({
  getMyIndustryPack: vi.fn(),
  getMyIndustryPackHistory: vi.fn(),
}))
vi.mock('@/api/audit', () => ({
  ACTION_LABELS: {
    'company.create_with_pack': '按行业包开通企业',
    'company.pack_bind': '绑定企业行业包',
    'company.pack_upgrade': '升级企业行业包',
    'company.pack_switch': '更换企业行业包',
  },
}))
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('@element-plus/icons-vue', () => ({ Refresh: {} }))

import { getMyIndustryPack, getMyIndustryPackHistory } from '@/api/industryPacks'
import MyIndustryPack from './MyIndustryPack.vue'

const stubs = {
  ElCard: defineComponent({ template: `<div><slot /></div>` }),
  ElAlert: defineComponent({
    props: ['title', 'description'], template: `<div class="el-alert">{{ title }}{{ description }}</div>`,
  }),
  ElButton: defineComponent({ template: `<button class="refresh"><slot /></button>` }),
  ElTag: defineComponent({ template: `<span class="el-tag"><slot /></span>` }),
}

const pack = {
  code: 'manufacturing-dealer', name: '制造业经销商', version: '1.0.0',
  styleId: 'default', brandColorId: '', description: 'desc',
  features: [], advancedAppearance: false,
  categories: [{ name: '经销商', sort: 1 }, { name: '售后网点', sort: 2 }],
  content: {
    introTitle: '企业简介', achievementTitle: '交付案例',
    serviceTitle: '产品与代理', leadEntryTitle: '获取经销报价',
  },
  workflow: { showLeadEntry: true, leadPromiseDays: 2 },
  assets: { iconKeywords: ['工厂', '设备'] },
  dashboard: { dimensions: ['dealerLevel'], cards: ['shareRate', 'leadCount'] },
}

const boundData = {
  companyId: 2, code: 'manufacturing-dealer', version: '1.0.0',
  appliedAt: '2026-12-16T10:00:00Z', outdated: false, offlinePack: false, pack,
}

const historyRows = [
  {
    id: 4, action: 'company.pack_switch', createdAt: '2026-12-16T13:00:00Z', actorName: '平台运营',
    packCode: 'manufacturing-dealer', fromCode: 'engineering-electrical',
    fromVersion: '1.0.0', toVersion: '1.0.0',
  },
  {
    id: 3, action: 'company.pack_upgrade', createdAt: '2026-12-15T10:00:00Z', actorName: '张三',
    packCode: '', fromCode: '', fromVersion: '0.9.0', toVersion: '1.0.0',
  },
  {
    id: 2, action: 'company.pack_bind', createdAt: '2026-12-14T09:00:00Z', actorName: '平台运营',
    packCode: 'engineering-electrical', fromCode: '', fromVersion: '', toVersion: '1.0.0',
  },
  {
    id: 1, action: 'company.create_with_pack', createdAt: '2026-12-13T08:00:00Z', actorName: '平台运营',
    packCode: 'engineering-electrical', fromCode: '', fromVersion: '', toVersion: '0.9.0',
  },
]

function mountPage() {
  return mount(MyIndustryPack, { global: { stubs } })
}

beforeEach(() => {
  vi.mocked(getMyIndustryPack).mockResolvedValue({ code: 0, data: boundData } as any)
  vi.mocked(getMyIndustryPackHistory).mockResolvedValue({
    code: 0, data: historyRows, total: historyRows.length, page: 1, size: 10,
  } as any)
})

describe('我的行业包', () => {
  it('绑定态显示本企业包名、版本与预设内容', async () => {
    const w = mountPage()
    await flushPromises()
    const text = w.text()
    expect(text).toContain('制造业经销商')
    expect(text).toContain('manufacturing-dealer')
    expect(text).toContain('1.0.0')
    expect(text).toContain('经销商')
    expect(text).toContain('承诺联系：2 天内')
    expect(text).toContain('工厂')
  })

  it('未绑定显示空态，不报错', async () => {
    vi.mocked(getMyIndustryPack).mockResolvedValueOnce({
      code: 0,
      data: { ...boundData, code: '', version: '', pack: null, appliedAt: null },
    } as any)
    const w = mountPage()
    await flushPromises()
    expect(w.text()).toContain('未使用行业包')
  })

  it('包下线显示警告，仍有绑定信息', async () => {
    vi.mocked(getMyIndustryPack).mockResolvedValueOnce({
      code: 0,
      data: { ...boundData, offlinePack: true, pack: null },
    } as any)
    const w = mountPage()
    await flushPromises()
    expect(w.text()).toContain('已从当前版本移除')
    expect(w.text()).toContain('manufacturing-dealer')
  })

  it('只读展示四类应用历史与版本变化', async () => {
    const w = mountPage()
    await flushPromises()
    const text = w.text()
    expect(text).toContain('应用历史')
    expect(text).toContain('按行业包开通企业')
    expect(text).toContain('绑定企业行业包')
    expect(text).toContain('升级企业行业包')
    expect(text).toContain('更换企业行业包')
    expect(text).toContain('engineering-electrical → manufacturing-dealer')
    expect(text).toContain('v0.9.0 → v1.0.0')
    expect(text).toContain('2026-12-16 13:00:00')
    expect(text).toContain('操作人 平台运营')
  })

  it('历史为空显示空态，且按最近 10 条拉取', async () => {
    vi.mocked(getMyIndustryPackHistory).mockResolvedValueOnce({
      code: 0, data: [], total: 0, page: 1, size: 10,
    } as any)
    const w = mountPage()
    await flushPromises()
    expect(w.text()).toContain('暂无应用记录')
    expect(getMyIndustryPackHistory).toHaveBeenLastCalledWith({ page: 1, size: 10 })
  })

  it('历史加载失败有可见提示，不影响当前包信息', async () => {
    vi.mocked(getMyIndustryPackHistory).mockRejectedValueOnce(new Error('network'))
    const w = mountPage()
    await flushPromises()
    expect(w.text()).toContain('应用历史加载失败')
    expect(w.text()).toContain('制造业经销商')
  })

  it('只读页没有写操作按钮（只有刷新）', async () => {
    const w = mountPage()
    await flushPromises()
    // 唯一的按钮是刷新；没有换包 / 编辑 / 保存这类写操作入口
    const buttons = w.findAll('button')
    expect(buttons.length).toBe(1)
    expect(buttons[0].text()).toContain('刷新')
  })
})
