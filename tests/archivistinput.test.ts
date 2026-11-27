import { beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Book } from '../src/shared/types'
import { clipTable, parseTable } from '../src/shared/table'
import * as c from '../src/main/content'
import { applyEdits } from '../src/main/proposals'
import { chapterMaterials } from '../src/main/agent/brief'
import { archivistInput, clipCard } from '../src/main/agent/delegate'
import { archivistSystem } from '../src/main/agent/roles'

let book: Book
const HEAD = '| 线索 | 埋于 | 计划揭于 | 实揭 | 状态 |'
const SEP = '|---|---|---|---|---|'
const rowOf = (i: number) => `| 第${i}条线索：码头仓库里那本旧账的来历 | 第${i}章 | 第${i + 30}章 |  | 埋着 |`
const ROWS = Array.from({ length: 120 }, (_, i) => rowOf(i + 1))
const LONG = `# 伏笔\n\n${HEAD}\n${SEP}\n${ROWS.join('\n')}\n`

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'archivistinput-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  writeFileSync(
    join(book.dir, c.createChapter(book, '第01卷', '头天上工')),
    '---\ntitle: 头天上工\n---\n\n祝余进了工地。\n',
  )
})

test('表太长：留表前的字、表头、分隔线和最后几行，中间写明略了几行；短的原样', () => {
  const out = clipTable(LONG, 4000)
  expect(out.length).toBeLessThanOrEqual(4000)
  expect(out.startsWith(`# 伏笔\n\n${HEAD}\n${SEP}\n（中间略 `)).toBe(true)
  expect(out.endsWith(`\n${ROWS.at(-1)}`)).toBe(true)
  const skipped = Number(/（中间略 (\d+) 行：要看全表用 read_file）/.exec(out)![1])
  const kept = out.split('\n').filter((l) => l.startsWith('| 第'))
  expect(kept.length + skipped).toBe(ROWS.length)
  expect(kept).toEqual(ROWS.slice(skipped))
  // 拿留下的最后一行当 find 加行，套得上原文
  expect(applyEdits(LONG, [{ find: ROWS.at(-1)!, replace: `${ROWS.at(-1)}\n${rowOf(121)}` }])).toContain(rowOf(121))
  // 表后面还有字的照样带上；短的、认不出表的
  const withNote = `${LONG}\n（作者备注：作废的别删）\n`
  expect(clipTable(withNote, 4000).endsWith(`${ROWS.at(-1)}\n\n（作者备注：作废的别删）\n`)).toBe(true)
  const short = `# 伏笔\n\n${HEAD}\n${SEP}\n${ROWS[0]}\n`
  expect(clipTable(short, 4000)).toBe(short)
  expect(clipTable('没有表'.repeat(10), 10)).toBe(`${'没有表'.repeat(10).slice(0, 10)}…`)
})

test('记账员的输入：伏笔表、时间线太长时给的是表头和最后几行，不是从头截掉最后几行', () => {
  writeFileSync(join(book.dir, '伏笔.md'), LONG)
  const tl = `# 时间线\n\n| 故事内时间 | 事件 | 章号 | 涉及 |\n|---|---|---|---|\n${Array.from({ length: 150 }, (_, i) => `| 第${i + 1}天 | 祝余在工地扛了一天水泥，晚上去码头找老秦 | ${i + 1} | 祝余、老秦 |`).join('\n')}\n`
  writeFileSync(join(book.dir, '时间线.md'), tl)
  const input = archivistInput(book, chapterMaterials(book, 1)!)
  expect(input).toContain(`<伏笔表 path="伏笔.md">\n# 伏笔\n\n${HEAD}\n${SEP}\n（中间略 `)
  expect(input).toContain(`${ROWS.at(-1)}\n</伏笔表>`)
  expect(input).not.toContain(`${ROWS[0]}\n`)
  expect(input).toContain('| 第150天 | 祝余在工地扛了一天水泥，晚上去码头找老秦 | 150 | 祝余、老秦 |\n</时间线>')
  // 留下的部分程序还认得出表头
  const block = /<伏笔表 path="伏笔.md">\n([\s\S]*?)\n<\/伏笔表>/.exec(input)![1]
  expect(parseTable(block)!.headers).toEqual(['线索', '埋于', '计划揭于', '实揭', '状态'])
})

test('设定卡太长：开头和「当前状态」最后几行都在，中间写明略了多少字', () => {
  const states = Array.from(
    { length: 60 },
    (_, i) => `- 第 ${i + 1} 章后：在工地上又熬过一天，手里的钱还剩 ${100 - i} 块`,
  )
  const card = `---\nname: 祝余\n---\n## 身份和出场\n${'工地上扛水泥的小工。'.repeat(150)}\n\n## 当前状态\n${states.join('\n')}\n`
  writeFileSync(join(book.dir, c.createEntry(book, '角色', '祝余')), card)
  const out = clipCard(card, 3000)
  expect(out.length).toBeLessThanOrEqual(3100)
  expect(out.startsWith('---\nname: 祝余\n---\n## 身份和出场')).toBe(true)
  expect(out).toMatch(/\n（中间略 \d+ 字：要看全文用 read_file）\n/)
  expect(out.endsWith(`${states.at(-1)}\n`)).toBe(true)
  expect(clipCard('短卡', 3000)).toBe('短卡')
  const input = archivistInput(book, chapterMaterials(book, 1)!)
  expect(input).toContain(`${states.at(-1)}\n\n</设定卡>`)
})

test('记账员的系统提示：后面几章的章纲只改已有的，没有的别新建（连着写由章纲编辑排，记账员建的没有章名）', () => {
  const sys = archivistSystem(book)
  expect(sys).toContain('接下来一到三章的章纲：只改已经有的')
  expect(sys).toContain('还没有章纲的别新建（连着写时章纲编辑会照这章实际写的排，记账员新建的章纲没有章名）')
})
