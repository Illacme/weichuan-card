// 0116：企业级转发标题模板（utils/share.ts）纯函数守门。
//
// 默认模板「{{name}} · {{title}} | {{company}}」；字段缺失时不能留下半截分隔符
// （「张伟 ·  | 朗汇机电」这种），而是连同相邻分隔符 / 空括号一起收敛；全空返回空串
// 由各页面自己的兜底标题接管。
import { describe, it, expect } from 'vitest'
import {
  DEFAULT_SHARE_TITLE_TEMPLATE,
  fillShareTitleTemplate,
  renderShareTitle,
  shareCompanyName,
} from '../utils/share'

describe('utils/share · 转发标题模板', () => {
  it('默认模板三字段齐全：姓名 · 职位 | 企业简称', () => {
    expect(DEFAULT_SHARE_TITLE_TEMPLATE).toBe('{{name}} · {{title}} | {{company}}')
    expect(renderShareTitle('', { name: '张伟', title: '销售总监', company: '朗汇机电' })).toBe(
      '张伟 · 销售总监 | 朗汇机电'
    )
  })

  it('未配置（undefined / 空串 / 纯空白）时使用默认模板', () => {
    const f = { name: '张伟', title: '销售总监', company: '朗汇机电' }
    expect(renderShareTitle(undefined, f)).toBe('张伟 · 销售总监 | 朗汇机电')
    expect(renderShareTitle('   ', f)).toBe('张伟 · 销售总监 | 朗汇机电')
  })

  it('职位缺失：连同多余分隔符一起收敛，不留「张伟 ·  | 朗汇机电」', () => {
    expect(fillShareTitleTemplate('{{name}} · {{title}} | {{company}}', { name: '张伟', company: '朗汇机电' })).toBe(
      '张伟 | 朗汇机电'
    )
  })

  it('企业缺失：只留姓名与职位', () => {
    expect(fillShareTitleTemplate('{{name}} · {{title}} | {{company}}', { name: '张伟', title: '销售总监' })).toBe(
      '张伟 · 销售总监'
    )
  })

  it('姓名缺失：只留职位与企业', () => {
    expect(fillShareTitleTemplate('{{name}} · {{title}} | {{company}}', { title: '销售总监', company: '朗汇机电' })).toBe(
      '销售总监 | 朗汇机电'
    )
  })

  it('只剩企业名：收敛成企业名本身', () => {
    expect(fillShareTitleTemplate('{{name}} · {{title}} | {{company}}', { company: '朗汇机电' })).toBe('朗汇机电')
  })

  it('全空：返回空串（由调用方页面自己的兜底标题接管）', () => {
    expect(renderShareTitle('', {})).toBe('')
    expect(renderShareTitle('', { name: '  ', title: ' ', company: '' })).toBe('')
  })

  it('空括号一并收敛（{{name}}（{{title}}）里职位为空 → 张伟）', () => {
    expect(fillShareTitleTemplate('{{name}}（{{title}}）', { name: '张伟' })).toBe('张伟')
  })

  it('自定义模板按占位符替换，可带空白（{{ name }} 也认）', () => {
    expect(fillShareTitleTemplate('{{ company }}｜{{ name }}-{{ title }}', {
      name: '张伟',
      title: '销售总监',
      company: '朗汇机电',
    })).toBe('朗汇机电｜张伟-销售总监')
  })

  it('自定义模板没有占位符：原样返回（仅做空白收敛）', () => {
    expect(renderShareTitle('  专业服务  值得信赖  ', { name: '张伟' })).toBe('专业服务 值得信赖')
  })

  it('未知占位符原样保留，不会被吞掉', () => {
    expect(fillShareTitleTemplate('{{name}} · {{unknown}}', { name: '张伟' })).toBe('张伟 · {{unknown}}')
  })

  it('shareCompanyName：简称优先，无简称回落全称，都空返回空串', () => {
    expect(shareCompanyName({ shortName: '朗汇机电', fullName: '朗汇机电有限公司' })).toBe('朗汇机电')
    expect(shareCompanyName({ shortName: '', fullName: '朗汇机电有限公司' })).toBe('朗汇机电有限公司')
    expect(shareCompanyName({ name: '备用名' })).toBe('备用名')
    expect(shareCompanyName(null)).toBe('')
  })
})
