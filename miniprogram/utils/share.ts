// 企业级转发标题模板（0116，home_layouts.share_title_template）。
//
// 员工把名片转发给微信好友时，聊天列表里此前只显示企业简称/全称；默认改成
// 「姓名 · 职位 | 企业简称」后，对方一眼能认出是谁发的、什么岗位。企业可在后台
// 「外观风格 → 分享设置 → 转发标题模板」自定义措辞，占位符：
//   {{name}}    员工姓名
//   {{title}}   员工职位
//   {{company}} 企业简称（无简称时由调用方回落企业全称）
//
// 与海报朋友圈文案（utils/poster copywriting）保持同一套双花括号占位符约定。
// 后端只存模板原文（空串 = 未配置，走默认模板）；渲染完全在端上做——渲染需要的
// 姓名/职位端上本来就有，不必为标题多发一次请求。

/** 默认模板（与后端 model.DefaultShareTitleTemplate、后台占位符说明逐字一致） */
export const DEFAULT_SHARE_TITLE_TEMPLATE = '{{name}} · {{title}} | {{company}}'

export interface ShareTitleFields {
  name?: string
  title?: string
  company?: string
}

/** 取企业展示名：优先简称，无简称回落全称（多租户下不能写死任何企业名） */
export function shareCompanyName(company: any): string {
  const c = company || {}
  return String(c.shortName || c.fullName || c.name || '').trim()
}

// 空占位符的临时标记：先记下来，再连同它旁边多余的分隔符一起去掉，
// 避免字段缺失时出现「张伟 ·  | 某某公司」这种断在中间的标题。
const EMPTY = '\u0000'
// 会被「字段为空」连带收敛的分隔符：中英文点号/竖线/横线/斜杠/顿号逗号
const SEP = '[·•|｜\\-—–/、,，]'
const SEP_HEAD_RE = new RegExp('^\\s*' + SEP + '+\\s*')
const SEP_TAIL_RE = new RegExp('\\s*' + SEP + '+\\s*$')
const SEP_BEFORE_EMPTY_RE = new RegExp('\\s*' + SEP + '\\s*' + EMPTY, 'g')
const SEP_AFTER_EMPTY_RE = new RegExp(EMPTY + '\\s*' + SEP + '\\s*', 'g')
// 空占位符被括号包裹时（如「{{name}}（{{title}}）」里职位为空）整对括号一起去掉
const EMPTY_BRACKET_RE = /[（(【\[]\s*\u0000\s*[）)】\]]/g

// fillShareTitleTemplate 把模板里的占位符替换成字段值；字段缺失时不是简单留空，
// 而是连同相邻分隔符（以及空括号）一起收敛，直到结果稳定：
//   「{{name}} · {{title}} | {{company}}」
//     姓名有、职位空 → 「张伟 | 某某公司」；三者都有 → 「张伟 · 销售总监 | 某某公司」
//     只留企业名 → 「某某公司」；全空 → 空串（由调用方决定该页面自己的兜底标题）
// 不含任何占位符的模板原样返回（只做空白收敛与 trim）。
export function fillShareTitleTemplate(tpl: string, fields?: ShareTitleFields): string {
  const f = fields || {}
  const values: Record<string, string> = {
    name: String(f.name || '').trim(),
    title: String(f.title || '').trim(),
    company: String(f.company || '').trim(),
  }
  let s = String(tpl || '').replace(
    /\{\{\s*(name|title|company)\s*\}\}/g,
    (_m, key: string) => values[key] || EMPTY
  )
  for (let i = 0; i < 10; i++) {
    const before = s
    s = s
      .replace(EMPTY_BRACKET_RE, '')
      .replace(SEP_BEFORE_EMPTY_RE, '')
      .replace(SEP_AFTER_EMPTY_RE, '')
      .replace(SEP_HEAD_RE, '')
      .replace(SEP_TAIL_RE, '')
    if (s === before) break
  }
  return s
    .replace(/\u0000/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

// renderShareTitle 渲染最终转发标题：配置了模板用配置值，空串/缺失用内置默认模板。
// 返回空串表示「这个页面的上下文渲染不出标题」，由调用方用该页面自己的默认标题兜底。
export function renderShareTitle(template: string | undefined | null, fields?: ShareTitleFields): string {
  const tpl = String(template || '').trim() || DEFAULT_SHARE_TITLE_TEMPLATE
  return fillShareTitleTemplate(tpl, fields)
}
