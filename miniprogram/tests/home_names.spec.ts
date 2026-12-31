// 首页「封面图下方是否显示名称」守门（0050，两个开关各自独立）。
//
// 客户现状：设计稿把名称直接画进了封面图——业绩分类是「居住住宅」这类带字方图，
// 业务服务是竖版卡片，图上已有标题。端上再渲染一行就是**重复**，所以默认关闭。
// 客户若换成不带字的素图，要能在后台打开开关让名称补回图下。
//
// 这条链路横跨四层，任一层漏改都是「后台打开了、小程序没变」的静默失败：
//   home_layouts 两列（迁移 0050）
//   → admin GET/PUT 与公开 GET 下发
//   → index.ts 解析并 setData
//   → 两个网格组件按 showName 决定渲染与否
//
// 三类最坏的错法，下面逐个钉：
//   1) 缺省写成 true —— 所有存量租户的首页立刻多出一行重复文字；
//   2) 布尔指针用零值判断「未提交」—— 客户永远关不掉已经打开的开关；
//   3) 把「无图」也一起藏掉 —— 占位块里没有名称信息，不显示就彻底认不出是什么。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
const read = (p: string) => readFileSync(resolve(REPO, p), 'utf-8')

const CAT_WXML = read('miniprogram/components/achievement-grid/index.wxml')
const CAT_TS = read('miniprogram/components/achievement-grid/index.ts')
const SVC_WXML = read('miniprogram/components/service-grid/index.wxml')
const SVC_TS = read('miniprogram/components/service-grid/index.ts')
const INDEX_WXML = read('miniprogram/pages/index/index.wxml')
const INDEX_TS = read('miniprogram/pages/index/index.ts')
const TYPES = read('miniprogram/utils/types.ts')
const MODEL = read('backend/internal/model/models.go')
const MIGRATION = read('backend/migrations/history/0050_home_show_names.sql')

/** 取某个标签的属性片段，用来判断 wx:if 的条件到底写了什么 */
function tagWith(src: string, marker: string): string {
  const line = src.split('\n').find((l) => l.includes(marker))
  return line || ''
}

describe('封面图下方名称显示开关（0050）', () => {
  it('量尺自检：黄金 fixture 能被取到，证明按行取标签不是空转', () => {
    const fixture = [
      '<view class="cat-name name-align-{{coverNameAlign}} name-font-{{coverNameFont}}" wx:if="{{!item.icon || (showName && item.name)}}">{{item.name}}</view>',
      '<view class="svc-title name-align-{{coverNameAlign}} name-font-{{coverNameFont}}" wx:if="{{showName && item.title}}">{{item.title}}</view>',
    ].join('\n')
    expect(tagWith(fixture, 'cat-name')).toContain('showName')
    expect(tagWith(fixture, 'svc-title')).toContain('showName')
    expect(tagWith(fixture, 'not-there')).toBe('')
  })

  it('业绩分类：有图时按开关渲染名称，无图时始终渲染', () => {
    const line = tagWith(CAT_WXML, 'class="cat-name ')
    expect(line, '缺 cat-name 行').toBeTruthy()
    expect(line, '无图时必须仍显示名称（占位块里没有名称信息）').toContain('!item.icon')
    expect(line, '有图时必须受 showName 控制').toContain('showName')
    expect(line, '名称为空时不该渲染空行').toContain('item.name')
  })

  it('业务服务：有图时按开关渲染标题，无图时始终渲染', () => {
    const line = tagWith(SVC_WXML, 'class="svc-title ')
    expect(line, '缺 svc-title 行').toBeTruthy()
    expect(line).toContain('!item.icon')
    expect(line).toContain('showName')
    expect(line).toContain('item.title')
  })

  it('两个组件的 showName 缺省必须是 false（否则存量租户立刻多一行重复文字）', () => {
    for (const [name, src] of [['achievement-grid', CAT_TS], ['service-grid', SVC_TS]] as const) {
      expect(src, `${name} 未声明 showName 属性`).toMatch(/showName\s*:\s*\{\s*type:\s*Boolean/)
      expect(src, `${name} 的 showName 缺省不是 false`).toMatch(
        /showName\s*:\s*\{\s*type:\s*Boolean\s*,\s*value:\s*false\s*\}/
      )
    }
  })

  it('首页把两个开关分别透传给对应组件', () => {
    expect(tagWith(INDEX_WXML, '<achievement-grid')).toContain('showName="{{showCategoryName}}"')
    expect(tagWith(INDEX_WXML, '<service-grid')).toContain('showName="{{showServiceName}}"')
  })

  it('index.ts 初始值 false，且用 === true 解析（挡住字符串 "false" 被当真值）', () => {
    expect(INDEX_TS).toMatch(/showCategoryName:\s*false/)
    expect(INDEX_TS).toMatch(/showServiceName:\s*false/)
    expect(INDEX_TS).toMatch(/layout\.showCategoryName\s*===\s*true/)
    expect(INDEX_TS).toMatch(/layout\.showServiceName\s*===\s*true/)
    // setData 里也要带上，否则组件拿到的永远是初始值
    expect(INDEX_TS).toMatch(/showCategoryName,\s*\n\s*showFeaturedName,\s*\n\s*showServiceName,/)
  })

  it('类型契约带这两个可选字段', () => {
    expect(TYPES).toMatch(/showCategoryName\?:\s*boolean/)
    expect(TYPES).toMatch(/showServiceName\?:\s*boolean/)
  })

  it('后端两列缺省 false，且拆成两列（分类图与服务卡常不是同一批素材）', () => {
    expect(MODEL).toMatch(/ShowCategoryName\s+bool\s+`gorm:"column:show_category_name;default:false"/)
    expect(MODEL).toMatch(/ShowServiceName\s+bool\s+`gorm:"column:show_service_name;default:false"/)
    expect(MIGRATION).toContain('show_category_name')
    expect(MIGRATION).toContain('show_service_name')
    expect(MIGRATION, '迁移默认值必须是 0').toMatch(/show_category_name[^,]*DEFAULT 0/)
    expect(MIGRATION).toMatch(/show_service_name[^,]*DEFAULT 0/)
  })
})


describe('精选案例封面图下方名称显示（0065）', () => {
  const FEAT_WXML = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../components/featured-projects/index.wxml'),
    'utf-8',
  )
  const FEAT_TS = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '../components/featured-projects/index.ts'),
    'utf-8',
  )

  it('精选案例：有图时按开关渲染名称，无图时始终渲染，且不与 wx:for 同标签', () => {
    const line = tagWith(FEAT_WXML, 'class="feat-name ')
    expect(line, '缺 feat-name 行').toBeTruthy()
    expect(line, '无图时必须仍显示名称').toContain('!p.cover')
    expect(line, '有图时必须受 showName 控制').toContain('showName')
    expect(line, '名称为空时不该渲染空行').toContain('p.name')
    // WXML 硬约束：条件与循环不能同标签（小程序取不到 for-index）
    expect(line).not.toContain('wx:for')
  })

  it('组件 showName 缺省 false（否则存量租户立刻多一行重复文字）', () => {
    expect(FEAT_TS).toMatch(/showName\s*:\s*\{\s*type:\s*Boolean/)
    expect(FEAT_TS).toMatch(/showName\s*:\s*\{\s*type:\s*Boolean\s*,\s*value:\s*false\s*\}/)
  })

  it('首页透传 showFeaturedName 给精选案例组件；index.ts 用 === true 解析', () => {
    expect(tagWith(INDEX_WXML, '<featured-projects')).toContain('showName="{{showFeaturedName}}"')
    expect(INDEX_TS).toMatch(/showFeaturedName:\s*false/)
    expect(INDEX_TS).toMatch(/layout\.showFeaturedName\s*===\s*true/)
  })

  it('迁移与模型：show_featured_name 缺省 0 / false', () => {
    const migration = read('backend/migrations/history/0065_home_show_featured_name.sql')
    expect(MODEL).toMatch(/ShowFeaturedName\s+bool\s+`gorm:"column:show_featured_name;default:false"/)
    expect(migration).toContain('show_featured_name')
    expect(migration).toMatch(/show_featured_name[^;]*DEFAULT 0/)
  })
})


// 0073：后台「封面图名称」三开关下的「显示位置 / 字体 / 字重 / 倾斜 / 字号」五档配置。
// 最坏的错法有三种，逐个钉：
//   1) 缺省不写 default —— 存量租户升级当天三处名称集体变对齐/变字体/变字重；
//   2) 只改了后台表单、端上没接 —— 客户配了没反应，无从察觉；
//   3) WXSS 规则写成 .wc-style-* 开头 —— 被主题预览脚本抓进 44 张快照，
//      预览图与真机不一致（这是本仓库已踩过的坑）。
describe('封面图名称位置 / 字体 / 字重 / 倾斜配置（0073）', () => {
  const APP_WXSS = read('miniprogram/app.wxss')
  const FEAT_WXML = read('miniprogram/components/featured-projects/index.wxml')
  const FEAT_TS = read('miniprogram/components/featured-projects/index.ts')

  it('量尺自检：三个名称节点都能取到，marker 不是空转', () => {
    expect(tagWith(CAT_WXML, 'class="cat-name ')).toBeTruthy()
    expect(tagWith(SVC_WXML, 'class="svc-title ')).toBeTruthy()
    expect(tagWith(FEAT_WXML, 'class="feat-name ')).toBeTruthy()
  })

  it('三个组件属性缺省都是 default（存量租户升级零突变）', () => {
    const comps = [
      ['achievement-grid', CAT_TS],
      ['service-grid', SVC_TS],
      ['featured-projects', FEAT_TS],
    ] as const
    for (const [name, src] of comps) {
      expect(src, `${name} 缺 coverNameAlign 属性缺省`).toMatch(
        /coverNameAlign\s*:\s*\{\s*type:\s*String\s*,\s*value:\s*'default'\s*\}/
      )
      expect(src, `${name} 缺 coverNameFont 属性缺省`).toMatch(
        /coverNameFont\s*:\s*\{\s*type:\s*String\s*,\s*value:\s*'default'\s*\}/
      )
      expect(src, `${name} 缺 coverNameWeight 属性缺省`).toMatch(
        /coverNameWeight\s*:\s*\{\s*type:\s*String\s*,\s*value:\s*'default'\s*\}/
      )
      expect(src, `${name} 缺 coverNameStyle 属性缺省`).toMatch(
        /coverNameStyle\s*:\s*\{\s*type:\s*String\s*,\s*value:\s*'default'\s*\}/
      )
      // 字号缺省是 medium 不是 default——中档就是「保持现有字号」
      expect(src, `${name} 缺 coverNameSize 属性缺省`).toMatch(
        /coverNameSize\s*:\s*\{\s*type:\s*String\s*,\s*value:\s*'medium'\s*\}/
      )
    }
  })

  it('三个名称节点都挂了 align / font / weight / style / size 五组 class', () => {
    const nodes = [
      ['业绩分类', tagWith(CAT_WXML, 'class="cat-name ')],
      ['业务服务', tagWith(SVC_WXML, 'class="svc-title ')],
      ['精选案例', tagWith(FEAT_WXML, 'class="feat-name ')],
    ] as const
    for (const [name, line] of nodes) {
      expect(line, `${name} 未挂对齐 class`).toContain('name-align-{{coverNameAlign}}')
      expect(line, `${name} 未挂字体 class`).toContain('name-font-{{coverNameFont}}')
      expect(line, `${name} 未挂字重 class`).toContain('name-weight-{{coverNameWeight}}')
      expect(line, `${name} 未挂倾斜 class`).toContain('name-style-{{coverNameStyle}}')
      expect(line, `${name} 未挂字号 class`).toContain('name-size-{{coverNameSize}}')
    }
  })

  it('首页把五档分别透传给三个组件（少一处即静默失败）', () => {
    for (const tag of ['<achievement-grid', '<featured-projects', '<service-grid']) {
      const line = tagWith(INDEX_WXML, tag)
      expect(line, `${tag} 未透传对齐`).toContain('coverNameAlign="{{coverNameAlign}}"')
      expect(line, `${tag} 未透传字体`).toContain('coverNameFont="{{coverNameFont}}"')
      expect(line, `${tag} 未透传字重`).toContain('coverNameWeight="{{coverNameWeight}}"')
      expect(line, `${tag} 未透传倾斜`).toContain('coverNameStyle="{{coverNameStyle}}"')
      expect(line, `${tag} 未透传字号`).toContain('coverNameSize="{{coverNameSize}}"')
    }
  })

  it('index.ts 白名单归一，非法值回 default，且 setData 真的带上', () => {
    expect(INDEX_TS).toMatch(/COVER_NAME_ALIGNS\s*=\s*\['default', 'left', 'center', 'right'\]/)
    expect(INDEX_TS).toMatch(/COVER_NAME_FONTS\s*=\s*\['default', 'serif', 'sans', 'yahei', 'kai', 'fangsong', 'smiley', 'round', 'mashan', 'zhimang'\]/)
    expect(INDEX_TS).toMatch(/COVER_NAME_WEIGHTS\s*=\s*\['default', 'bold', 'normal'\]/)
    expect(INDEX_TS).toMatch(/COVER_NAME_STYLES\s*=\s*\['default', 'italic', 'normal'\]/)
    expect(INDEX_TS).toMatch(/COVER_NAME_SIZES\s*=\s*\['large', 'medium', 'small'\]/)
    expect(INDEX_TS).toMatch(/normalizeLogo\(layout\.coverNameAlign, COVER_NAME_ALIGNS, 'default'\)/)
    expect(INDEX_TS).toMatch(/normalizeLogo\(layout\.coverNameFont, COVER_NAME_FONTS, 'default'\)/)
    expect(INDEX_TS).toMatch(/normalizeLogo\(layout\.coverNameWeight, COVER_NAME_WEIGHTS, 'default'\)/)
    expect(INDEX_TS).toMatch(/normalizeLogo\(layout\.coverNameStyle, COVER_NAME_STYLES, 'default'\)/)
    expect(INDEX_TS).toMatch(/normalizeLogo\(layout\.coverNameSize, COVER_NAME_SIZES, 'medium'\)/)
    // 初始值也必须是缺省档，接口缺字段时不能变成 undefined 类名
    expect(INDEX_TS).toMatch(/coverNameAlign:\s*'default'/)
    expect(INDEX_TS).toMatch(/coverNameFont:\s*'default'/)
    expect(INDEX_TS).toMatch(/coverNameWeight:\s*'default'/)
    expect(INDEX_TS).toMatch(/coverNameStyle:\s*'default'/)
    expect(INDEX_TS).toMatch(/coverNameSize:\s*'medium'/)
    // 解析了却不 setData，组件拿到的永远是初始值
    expect(INDEX_TS).toMatch(/coverNameAlign,\s*\n\s*coverNameFont,\s*\n\s*coverNameWeight,\s*\n\s*coverNameStyle,\s*\n\s*coverNameSize,/)
  })

  it('WXSS：default/medium 不写规则；三档对齐 + 九档字体 + 两档字重 + 两档倾斜 + 两档字号齐全；选择器不以 .wc-style- 开头', () => {
    const start = APP_WXSS.indexOf('/* 封面图名称的位置 / 字体 / 字重 / 倾斜（0073）')
    const end = APP_WXSS.indexOf('/* 底部操作栏 */')
    expect(start, '0073 样式块找不到').toBeGreaterThan(-1)
    const block = APP_WXSS.slice(start, end)

    const CLASSES = ['cat-name', 'feat-name', 'svc-title']
    // 对齐三档 × 三个名称节点
    for (const align of ['left', 'center', 'right']) {
      for (const cls of CLASSES) {
        expect(block, `${cls} 缺 ${align} 对齐规则`).toContain(`.${cls}.name-align-${align}`)
      }
    }
    // 字体九档 × 三个名称节点
    for (const font of ['serif', 'sans', 'yahei', 'kai', 'fangsong', 'smiley', 'round', 'mashan', 'zhimang']) {
      for (const cls of CLASSES) {
        expect(block, `${cls} 缺 ${font} 字体规则`).toContain(`.${cls}.name-font-${font}`)
      }
    }
    // 仿宋必须是独立字体栈，不能偷懒复用宋体档（两套字面差别明显）
    // 选择器是多行组（.cat-name,… / .feat-name,… / .svc-title,… { … }），取到闭合花括号
    const fang = block.match(/\.cat-name\.name-font-fangsong[\s\S]*?\}/)
    expect(fang, '仿宋档缺独立规则').toBeTruthy()
    expect(fang![0], '仿宋字体栈没写 FangSong').toContain('FangSong')

    // 字重：bold 与 normal 两档；倾斜：italic 与 normal 两档
    for (const weight of ['bold', 'normal']) {
      for (const cls of CLASSES) {
        expect(block, `${cls} 缺 ${weight} 字重规则`).toContain(`.${cls}.name-weight-${weight}`)
      }
    }
    for (const style of ['italic', 'normal']) {
      for (const cls of CLASSES) {
        expect(block, `${cls} 缺 ${style} 倾斜规则`).toContain(`.${cls}.name-style-${style}`)
      }
    }
    // 每条规则取「选择器组 → 闭合花括号」整块，再在块内验属性值
    const ruleOf = (sel: string) => block.match(new RegExp(`\\.cat-name\\.${sel}[\\s\\S]*?\\}`))?.[0] || ''
    expect(ruleOf('name-weight-bold'), 'bold 规则块读不到').toMatch(/font-weight:\s*bold/)
    expect(ruleOf('name-weight-normal'), 'normal 字重规则块读不到').toMatch(/font-weight:\s*normal/)
    expect(ruleOf('name-style-italic'), 'italic 规则块读不到').toMatch(/font-style:\s*italic/)
    expect(ruleOf('name-style-normal'), 'normal 倾斜规则块读不到').toMatch(/font-style:\s*normal/)

    // 字号 large/small：用「页面容器类 + 名称类 + 档位类」三段选择器压过风格层 3 类权重。
    // 三个容器的类名不同（mp-achievements / featured / mp-services），逐个钉住。
    const SIZE_CONTAINERS: Record<string, string> = {
      'cat-name': 'mp-achievements', 'feat-name': 'featured', 'svc-title': 'mp-services',
    }
    for (const [cls, container] of Object.entries(SIZE_CONTAINERS)) {
      for (const size of ['large', 'small']) {
        expect(block, `${cls} 缺 ${container} 容器下的 ${size} 字号规则`).toContain(
          `.${container} .${cls}.name-size-${size}`
        )
      }
    }
    const sizeRuleOf = (sel: string) => block.match(new RegExp(`\\.${sel}[^\\n]*font-size:\\s*(\\d+)rpx`))
    expect(sizeRuleOf('mp-achievements .cat-name.name-size-large'), 'large 字号规则缺 font-size').toBeTruthy()
    expect(sizeRuleOf('mp-services .svc-title.name-size-small'), 'small 字号规则缺 font-size').toBeTruthy()
    // large 必须比 small 大，档位不能写反
    const largePx = Number(sizeRuleOf('mp-achievements .cat-name.name-size-large')![1])
    const smallPx = Number(sizeRuleOf('mp-achievements .cat-name.name-size-small')![1])
    expect(largePx, '大字档必须比小字档大').toBeGreaterThan(smallPx)

    // default / medium 档刻意不写规则——四风格本就不同、字号是设计稿定的，写死会集体变版式
    expect(block).not.toMatch(/\.name-align-default|\.name-font-default|\.name-weight-default|\.name-style-default|\.name-size-medium/)

    // 选择器行（以 . 开头）不能带 .wc-style- 前缀，否则进主题预览快照
    const selectors = block.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('.'))
    expect(selectors.length, '选择器为空，断言会空转').toBeGreaterThan(0)
    for (const line of selectors) {
      expect(line, `选择器不该以 .wc-style- 开头: ${line}`).not.toMatch(/^\.wc-style-/)
    }
  })

  it('端上类型契约带五个可选字段', () => {
    expect(TYPES).toMatch(/coverNameAlign\?:\s*string/)
    expect(TYPES).toMatch(/coverNameFont\?:\s*string/)
    expect(TYPES).toMatch(/coverNameWeight\?:\s*string/)
    expect(TYPES).toMatch(/coverNameStyle\?:\s*string/)
    expect(TYPES).toMatch(/coverNameSize\?:\s*string/)
  })
})
