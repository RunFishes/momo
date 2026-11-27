import { describe, expect, test } from 'bun:test'
import { countWords, patchFrontmatter, splitFrontmatter } from '../src/shared/text'
import { safePath } from '../src/main/paths'

describe('safePath', () => {
  const book = '/lib/书'
  test('普通相对路径', () => expect(safePath(book, '正文/第01卷/0001.md')).toBe('/lib/书/正文/第01卷/0001.md'))
  test('拒绝 ../', () => expect(() => safePath(book, '../别的书/x.md')).toThrow())
  test('拒绝藏在中间的 ..', () => expect(() => safePath(book, '正文/../../x.md')).toThrow())
  test('拒绝绝对路径', () => expect(() => safePath(book, '/etc/passwd')).toThrow())
  test('拒绝机器区', () => expect(() => safePath(book, '.studio/提议/a.json')).toThrow())
  test('拒绝对话', () => expect(() => safePath(book, '对话/x.json')).toThrow())
  test('机器区可显式放行', () =>
    expect(safePath(book, '.studio/快照/a.md', { allowReserved: true })).toBe('/lib/书/.studio/快照/a.md'))
})

describe('frontmatter', () => {
  const doc = '---\n# 注释留着\nname: 祝余\naliases: [小道士]\n---\n\n## 身份\n穷道士\n'
  test('拆', () => {
    const s = splitFrontmatter(doc)
    expect(s.data).toEqual({ name: '祝余', aliases: ['小道士'] })
    expect(s.body).toBe('\n## 身份\n穷道士\n')
  })
  test('改字段保留注释和顺序', () => {
    const out = patchFrontmatter(doc, { aliases: ['小道士', '贫道'], role: '主角' })
    expect(out).toContain('# 注释留着')
    expect(out.indexOf('name')).toBeLessThan(out.indexOf('aliases'))
    expect(splitFrontmatter(out).data).toEqual({ name: '祝余', aliases: ['小道士', '贫道'], role: '主角' })
    expect(out.endsWith('## 身份\n穷道士\n')).toBe(true)
  })
  test('没有 frontmatter 的文件', () => {
    expect(splitFrontmatter('正文而已').data).toEqual({})
    expect(splitFrontmatter(patchFrontmatter('正文而已', { title: 'x' })).body.trim()).toBe('正文而已')
  })
})

test('字数两种口径', () => {
  expect(countWords('他说：“走。”\n\nOK 好')).toEqual({ chars: 10, han: 4 })
})
