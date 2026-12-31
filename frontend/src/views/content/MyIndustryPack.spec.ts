import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { readFileSync } from 'node:fs'

// 我的行业包（企业管理员只读，现为小程序设置第四页签）。钉五件事：
//   ① 绑定态如实显示本企业包名/版本/预设内容；
//   ② 未绑定显示空态、不报错；包下线显示警告但不崩；
//   ③ 应用历史只读展示四类包动作，失败有可见提示、不连带弄丢当前包信息；
//   ④ 失败只走行内提示，不再叠一条全局红条（API 带 __silent）；
//   ⑤ 页面只认「当前企业」：不按平台身份分流、不显示指路文案，作用域由后端按
//      companyId 决定；页面本身没有写操作入口。

const authState = vi.hoisted(() => ({ isPlatform: false }))

vi.mock('@/store/auth', () => ({ useAuthStore: () => authState }))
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

import { ElMessage } from 'element-plus'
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
  stylePresetId: '', variants: {}, features: [],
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

function mountPage(embedded = false) {
  return mount(MyIndustryPack, { props: { embedded }, global: { stubs } })
}

beforeEach(() => {
  authState.isPlatform = false
  vi.mocked(ElMessage.error).mockClear()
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

  it('展示行业包自带的海报默认值与朋友圈文案模板（只读）', async () => {
    vi.mocked(getMyIndustryPack).mockResolvedValueOnce({
      code: 0,
      data: {
        ...boundData,
        pack: {
          ...boundData.pack,
          poster: {
            template: 'banner', templateName: '横幅',
            textColor: 'auto', textColorName: '自动（按背景）',
            posterFont: 'sans', posterFontName: '黑体',
            customText: '专业制造 · 品质值得信赖',
            copywriting: ['文案一：{{company}} {{name}}', '文案二', '文案三'],
            backgroundKeywords: ['专业', '科技'],
          },
        },
      },
    } as any)
    const w = mountPage()
    await flushPromises()
    const text = w.text()
    expect(text).toContain('海报模板')
    expect(text).toContain('版式：横幅')
    expect(text).toContain('字体：黑体')
    expect(text).toContain('配色：自动（按背景）')
    expect(text).toContain('默认标语：专业制造 · 品质值得信赖')
    expect(text).toContain('背景关键词：专业 / 科技')
    expect(text).toContain('朋友圈文案模板')
    expect(text).toContain('文案一：{{company}} {{name}}')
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

  it('历史加载失败有可见提示，不影响当前包信息，且不弹全局红条', async () => {
    vi.mocked(getMyIndustryPackHistory).mockRejectedValueOnce(new Error('network'))
    const w = mountPage()
    await flushPromises()
    expect(w.text()).toContain('应用历史加载失败')
    expect(w.text()).toContain('制造业经销商')
    expect(ElMessage.error).not.toHaveBeenCalled()
  })

  it('内嵌在小程序设置时不重复渲染页面标题与刷新按钮', async () => {
    const w = mountPage(true)
    await flushPromises()
    expect(w.text()).not.toContain('开通本企业时套用的行业默认值，只读')
    expect(w.findAll('button').length).toBe(0)
    expect(w.text()).toContain('应用历史')
  })

  it('不按平台身份分流：平台超管身份也照常显示当前企业的包与历史', async () => {
    authState.isPlatform = true
    const w = mountPage(true)
    await flushPromises()
    expect(w.text()).toContain('制造业经销商')
    expect(w.text()).not.toContain('平台超管请到')
    expect(w.text()).not.toContain('加载失败')
    expect(getMyIndustryPack).toHaveBeenCalledTimes(1)
    expect(getMyIndustryPackHistory).toHaveBeenCalledTimes(1)
    expect(ElMessage.error).not.toHaveBeenCalled()
  })

  it('源码不保留平台身份判断与指路文案（作用域只由后端 companyId 决定）', () => {
    const src = readFileSync('src/views/content/MyIndustryPack.vue', 'utf8')
    expect(src).not.toContain('isPlatform')
    expect(src).not.toContain('platformBlocked')
    expect(src).not.toContain('平台超管请到')
  })

  it('两个只读请求都带 __silent，失败不会出现「行内 + 全局」双提示', () => {
    const src = readFileSync('src/api/industryPacks.ts', 'utf8')
    // 必须按函数边界切片：用「后面某处出现 __silent」会把另一个函数的配置当成自己的，
    // 反向验证注入漏配置时照样绿（量尺失灵）。
    const myFn = src.slice(
      src.indexOf('export function getMyIndustryPack()'),
      src.indexOf('export interface IndustryPackHistoryEntry')
    )
    const historyFn = src.slice(
      src.indexOf('export function getMyIndustryPackHistory'),
      src.indexOf('/** 应用行业包')
    )
    expect(myFn).toContain('__silent: true')
    expect(historyFn).toContain('__silent: true')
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
