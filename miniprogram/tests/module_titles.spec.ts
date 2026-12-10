// 三模块标题（0076）跨端守门。WXML 不进 TS 编译链，只能读源码断言。
// 漏一层的表现全是静默的：后台改名成功 → 接口下发 → 端上归一 setData →
// 组件属性 → WXML 条件 + 文本，任一环断开客户看到的就是「我改了但没反应」。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
const read = (p: string) => readFileSync(resolve(REPO, p), 'utf-8')

const INDEX_TS = read('miniprogram/pages/index/index.ts')
const INDEX_WXML = read('miniprogram/pages/index/index.wxml')
const CV_TS = read('miniprogram/components/company-video/index.ts')
const CV_WXML = read('miniprogram/components/company-video/index.wxml')

describe('三模块标题：端到端接线', () => {
  it('首页 data 缺省：三个开关 true、三个名称空串（存量零突变）', () => {
    for (const k of ['showIntroTitle', 'showAchievementTitle', 'showServiceTitle']) {
      expect(INDEX_TS).toContain(`${k}: true`)
    }
    for (const k of ['introTitle', 'achievementTitle', 'serviceTitle']) {
      expect(INDEX_TS).toContain(`${k}: ''`)
    }
  })

  it('端上归一：缺省 true / 空串，名称 trim+截断 32 并 setData', () => {
    for (const k of ['showIntroTitle', 'showAchievementTitle', 'showServiceTitle']) {
      expect(INDEX_TS).toContain(`const ${k} = layout.${k} !== false`)
    }
    for (const k of ['introTitle', 'achievementTitle', 'serviceTitle']) {
      expect(INDEX_TS).toContain(`const ${k} = normalizeTitle(layout.${k})`)
      expect(INDEX_TS).toMatch(new RegExp(`^\\s+${k},$`, 'm'))
    }
    expect(INDEX_TS).toContain('function normalizeTitle')
  })

  it('三个标题都透传到渲染节点（公司简介进组件、另外两个在页面）', () => {
    const cvTag = INDEX_WXML.match(/<company-video\b[\s\S]*?\/>/)?.[0]
    expect(cvTag, '量尺自检：必须找到 company-video 节点').toBeTruthy()
    expect(cvTag).toContain('showTitle="{{showIntroTitle}}"')
    expect(cvTag).toContain('title="{{introTitle}}"')
    expect(INDEX_WXML).toContain('{{achievementTitle || \'经典业绩\'}}')
    expect(INDEX_WXML).toContain('{{serviceTitle || \'业务服务\'}}')
  })

  it('经典业绩 / 业务服务：开关控制标题与装饰线，更多案例入口保留', () => {
    expect(INDEX_WXML).toContain('wx:if="{{showAchievementTitle}}">{{achievementTitle')
    expect(INDEX_WXML).toContain('sec-title-line" wx:if="{{showAchievementTitle}}"')
    expect(INDEX_WXML).toContain('wx:if="{{showServiceTitle}}">{{serviceTitle')
    expect(INDEX_WXML).toContain('sec-title-line" wx:if="{{showServiceTitle}}"')
    // 更多案例是功能入口，不属于标题名，隐藏标题时不能一起消失
    expect(INDEX_WXML).toContain('bindtap="goAllCases"')
  })
})

describe('公司简介标题：组件内两渲染点', () => {
  it('company-video 声明 showTitle(默认 true) / title 属性', () => {
    expect(CV_TS).toContain('showTitle: { type: Boolean, value: true }')
    expect(CV_TS).toContain("title: { type: String, value: '' }")
  })

  it('封面叠字与无封面占位两处都支持改名与隐藏（空串回落默认名）', () => {
    // 第一处：封面左上角的 cv-title
    expect(CV_WXML).toContain('class="cv-title" wx:if="{{showTitle}}"')
    expect(CV_WXML).toContain('{{title || \'公司简介\'}}')
    // 第二处：无封面时的占位块
    expect(CV_WXML).toContain('{{showTitle ? (title || \'公司简介\') : \'\'}}')
  })
})
