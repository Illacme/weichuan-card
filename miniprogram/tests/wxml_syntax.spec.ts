// WXML 语法守门：补的是「编译期才会炸、单测里看不出来」这一类错误。
//
// 真实事故：管理员员工页 / 内容安全页把 `{{moreError}，点击重试` 少写了一个右括号。
// 微信 WXML 词法器进入插值状态后一直等不到 `}}`，把后面几十行标签整段吞成文本，
// 最后在完全无关的位置报 `expect end-tag 'block', near 'view'`。
// vitest 页面桩只解析 TS，永远不会碰 WXML；这里用两条廉价静态检查兜住：
//   ① `{{` / `}}` 数量必须相等；② 标签必须成对闭合（自闭合 `/>` 除外）。
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const MP_ROOT = join(HERE, '..')

function wxmlFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'tests' || name === 'node_modules' || name === 'miniprogram_npm' ||
        name === 'dist' || name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) wxmlFiles(p, out)
    else if (name.endsWith('.wxml')) out.push(p)
  }
  return out
}

function sourceOf(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '') // 注释里的示例表达式不算
}

describe('WXML 语法守门', () => {
  const files = wxmlFiles(MP_ROOT)

  it('扫描到了真实页面，避免空集合恒真', () => {
    expect(files.length).toBeGreaterThan(20)
  })

  it('所有插值括号必须成对，少一个右括号会吞掉后续标签', () => {
    for (const file of files) {
      const src = sourceOf(file)
      const opens = (src.match(/\{\{/g) || []).length
      const closes = (src.match(/\}\}/g) || []).length
      expect(closes, `${relative(MP_ROOT, file)}：{{ ${opens} 个 / }} ${closes} 个`).toBe(opens)
    }
  })

  it('标签必须成对闭合，自闭合标签以 /> 收尾', () => {
    for (const file of files) {
      const src = sourceOf(file).replace(/\{\{[\s\S]*?\}\}/g, '')
      const stack: string[] = []
      const tagRe = /<\/?([a-zA-Z][\w-]*)([^>]*)>/g
      let m: RegExpExecArray | null
      while ((m = tagRe.exec(src))) {
        const [raw, tag, attrs] = m
        if (raw.startsWith('</')) {
          const got = stack.pop()
          expect(got, `${relative(MP_ROOT, file)}：多余的 </${tag}>`).toBe(tag)
          continue
        }
        if (!/\/\s*$/.test(attrs)) stack.push(tag)
      }
      expect(stack, `${relative(MP_ROOT, file)}：未闭合标签 ${stack.join(' > ')}`).toEqual([])
    }
  })
})
