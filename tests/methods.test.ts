import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findMethod, loadMethods, methodIndex, methodsDir, pinnedMethods } from '../src/main/methods'
import { DEFAULT_REQUIREMENTS } from '../src/main/content'
import { bannedWords } from '../src/shared/publish'

test('内置方法卡：13 张，id 不重复，每张都有怎么做 / 正面例子 / 容易用错', () => {
  const cards = loadMethods()
  expect(cards.length).toBe(13)
  expect(new Set(cards.map((c) => c.id)).size).toBe(13)
  for (const c of cards) {
    expect(c.name).toBeTruthy()
    expect(c.usedIn.length).toBeGreaterThan(0)
    expect(c.when).toBeTruthy()
    for (const h of ['## 怎么做', '## 正面例子', '## 容易用错']) expect(c.text).toContain(h)
  }
})

test('内置卡守默认作者要求的禁用词', () => {
  const words = bannedWords(DEFAULT_REQUIREMENTS)
  expect(words.length).toBeGreaterThan(5)
  for (const c of loadMethods())
    for (const w of words) expect(`${c.id}:${c.text.includes(w) ? w : ''}`).toBe(`${c.id}:`)
})

test('资料库里作者的卡：同 id 盖掉内置的，新 id 加进来，写坏的跳过', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-lib-'))
  mkdirSync(methodsDir(root), { recursive: true })
  writeFileSync(
    join(methodsDir(root), 'a.md'),
    '---\nid: seven-point\nname: 我的七点\n用在: 卷纲\n什么时候用: 我自己用\n---\n## 怎么做\n先定结局\n',
  )
  writeFileSync(
    join(methodsDir(root), 'b.md'),
    '---\nid: my-card\nname: 三幕\n用在: [卷纲]\n什么时候用: 短篇\n---\n正文\n',
  )
  writeFileSync(join(methodsDir(root), 'c.md'), '没有 frontmatter 的卡')
  const cards = loadMethods(root)
  expect(cards.length).toBe(14)
  const seven = findMethod(cards, 'seven-point')!
  expect(seven.name).toBe('我的七点')
  expect(seven.origin).toBe('资料库')
  expect(seven.usedIn).toEqual(['卷纲'])
  expect(findMethod(cards, '三幕')?.id).toBe('my-card')
})

test('目录一张卡一行、不长；frontmatter 里点名的卡按 id 或名字找', () => {
  const cards = loadMethods()
  const index = methodIndex(cards)
  expect(index.split('\n').length).toBe(15)
  expect(index.length).toBeLessThan(1200)
  expect(index).toContain('read_method')
  expect(pinnedMethods({ 方法: 'seven-point' }, cards).map((c) => c.id)).toEqual(['seven-point'])
  expect(pinnedMethods({ 方法: ['mice', '金手指卡'] }, cards).map((c) => c.id)).toEqual(['mice', 'golden-finger'])
  expect(pinnedMethods({ 方法: '七点结构、场景五步自查' }, cards).map((c) => c.id)).toEqual([
    'seven-point',
    'scene-check',
  ])
  expect(pinnedMethods({}, cards)).toEqual([])
})
