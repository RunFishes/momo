import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Book } from '../src/shared/types'
import { importRef, writeProfile } from '../src/main/refs/store'
import { makeRefTools, refIndex } from '../src/main/agent/refTools'

const root = mkdtempSync(join(tmpdir(), 'reftools-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const para = (s: string, n: number) => Array.from({ length: n }, (_, i) => `${s}${i}。`).join('\n')
const file = join(root, '修车铺.txt')
writeFileSync(
  file,
  [
    '《修车铺》 作者：示范',
    '第一章 千斤顶',
    para('沈砚蹲在车底下拧螺栓，手上全是油', 40),
    '第二章 老魏',
    para('老魏把警帽往桌上一扔，说这事别查了', 40),
    '第三章 车牌',
    para('火场里那台举升机还烫手', 40),
  ].join('\n'),
)
const ref = importRef(root, file)
writeProfile(ref, '文风', '# 文风\n短句为主，动作带情绪。')

const book = (refs?: Book['refs']): Book => ({ id: 'b', name: '我的书', dir: root, createdAt: 0, updatedAt: 0, refs })
const call = async (b: Book, name: string, args: object) => {
  const t = makeRefTools(b, root).find((x) => x.name === name)!
  return String(await t.invoke(args))
}

test('书目：一本一行，写明档案和这本书勾了什么；资料库空的就没有', () => {
  const idx = refIndex(book({ 文风: [ref.id] }), root)
  expect(idx).toContain('不许搬进这本书')
  expect(idx).toContain('情节链和成套的人物关系也不许照搬')
  expect(idx).toContain('- 《修车铺》示范｜')
  expect(idx).toContain('档案：文风｜这本书参考它的：文风')
  expect(refIndex(book(), root)).not.toContain('这本书参考它的')
  expect(refIndex(book(), mkdtempSync(join(tmpdir(), 'empty-')))).toBe('')
})

test('read_reference：概况、档案、还没蒸馏的、指纹、目录、原文', async () => {
  const b = book({ 文风: [ref.id] })
  expect(await call(b, 'read_reference', { book: '修车铺' })).toContain('这本书参考它的：文风')
  expect(await call(b, 'read_reference', { book: '《修车铺》', part: '文风' })).toContain('短句为主')
  expect(await call(b, 'read_reference', { book: '修车铺', part: '文风' })).toContain('锚点是原书原文，只用来理解文风')
  expect(await call(b, 'read_reference', { book: '修车铺', part: '结构' })).toContain('还没有「结构」档案')
  expect(await call(b, 'read_reference', { book: '修车铺', part: '指纹' })).toContain('平均每句')
  expect(await call(b, 'read_reference', { book: '修车铺', part: '目录' })).toContain('2. 第二章 老魏')
  const ch = await call(b, 'read_reference', { book: '修车铺', chapter: 2 })
  expect(ch).toContain('第 2 章「第二章 老魏」')
  expect(ch).toContain('老魏把警帽往桌上一扔')
  expect(ch).toContain('别把句子、人名、情节搬进这本书')
  expect(await call(b, 'read_reference', { book: '修车铺', chapter: 9 })).toContain('没有第 9 章')
  expect(await call(b, 'read_reference', { book: '别的书' })).toContain('资料库里没有「别的书」')
})

test('search_reference：出现几次、在哪几章', async () => {
  const r = await call(book(), 'search_reference', { book: '修车铺', query: '举升机' })
  expect(r).toContain('出现 40 次，下面是前 20 处')
  expect(r).toContain('- 第3章「第三章 车牌」')
  expect(await call(book(), 'search_reference', { book: '修车铺', query: '飞剑' })).toBe('《修车铺》里没有「飞剑」')
})
