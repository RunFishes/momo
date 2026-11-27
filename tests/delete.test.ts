import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Book, ProposalCard } from '../src/shared/types'
import * as c from '../src/main/content'
import {
  applyProposal,
  autoApply,
  discardProposal,
  getProposal,
  proposeDelete,
  proposeEdit,
  proposeNewFile,
  reviewProposal,
  revertProposal,
  takeUnreportedOutcomes,
} from '../src/main/proposals'
import { proposalText } from '../src/main/agent/lookup'
import { makeProposeTools } from '../src/main/agent/tools'

let book: Book
let ch1: string
let ol5: string
const has = (rel: string) => existsSync(join(book.dir, rel))
const read = (rel: string) => readFileSync(join(book.dir, rel), 'utf8')
const trash = () =>
  existsSync(join(book.dir, '.studio', '回收站')) ? readdirSync(join(book.dir, '.studio', '回收站')) : []
const accept = { accepted: 1, rejected: 0, edited: 0, reasons: [] }

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'del-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  ch1 = c.createChapter(book, '第01卷', '开头')
  appendFileSync(join(book.dir, ch1), '\n苏念进了公司。\n')
  // 第 5 章还没建，只有章纲（就是作者撞上的那种：一次铺了好几章章纲，想撤掉）
  ol5 = c.createOutline(book, 5)
  writeFileSync(join(book.dir, ol5), '---\nchapter: 5\n---\n## 这章推到哪\n- 苏念第一次进顾氏大楼\n')
})

test('能删章节、章纲、卷纲、设定卡、材料；书的骨架不能删，没有的文件、重复提的也不行', () => {
  for (const path of [
    '作者要求.md',
    '大纲/总纲.md',
    '伏笔.md',
    '时间线.md',
    '大纲改动记录.md',
    'book.json',
    '正文/_卷.json',
  ])
    expect(() => proposeDelete(book, path, '删', 't1')).toThrow('不能删')
  expect(() => proposeDelete(book, '../外面.md', '删', 't1')).toThrow()
  expect(() => proposeDelete(book, '大纲/章纲/0099.md', '删', 't1')).toThrow('没有这个文件')

  writeFileSync(join(book.dir, '设定/角色/苏念.md'), '---\nname: 苏念\n---\n')
  for (const path of [ol5, ch1, '设定/角色/苏念.md']) expect(proposeDelete(book, path, '删', 't1').kind).toBe('delete')
  expect(() => proposeDelete(book, ol5, '又删', 't1')).toThrow('已经提议删')
  // 提了还没审：文件照旧在
  expect(has(ol5)).toBe(true)
})

test('作者点「删掉」：挪进回收站，大纲记一笔，同一文件上待审的修改作废，新建的不作废', () => {
  const edit = proposeEdit(book, ol5, [{ find: '- 苏念第一次进顾氏大楼', replace: '- 苏念进大楼' }], '改', 't1')
  const del = proposeDelete(book, ol5, '作者说先撤掉第 5 章往后的章纲', 't1')
  const review = reviewProposal(book, del.id)
  expect(review.current).toContain('苏念第一次进顾氏大楼')
  expect(review.proposed).toBe('')

  const retired = applyProposal(book, del.id, '', review.currentHash, accept)
  expect(retired).toBe(1)
  expect(has(ol5)).toBe(false)
  const done = getProposal(book, del.id)
  expect(done.status).toBe('resolved')
  expect(trash()).toEqual([done.trashedAs!])
  expect(readFileSync(join(book.dir, '.studio', '回收站', done.trashedAs!), 'utf8')).toContain('苏念第一次进顾氏大楼')
  expect(getProposal(book, edit.id).supersededBy).toBe(del.id)
  expect(read('大纲改动记录.md')).toContain('删除（挪进回收站）')
  // 删完再看：给的是当时删掉的内容
  expect(reviewProposal(book, del.id).current).toContain('苏念第一次进顾氏大楼')

  // 删了以后同一路径能重新建
  const again = proposeNewFile(book, ol5, '---\nchapter: 5\n---\n## 这章推到哪\n- 重写\n', '重写第 5 章章纲', 't1')
  expect(getProposal(book, again.id).status).toBe('pending')

  const told = takeUnreportedOutcomes(book, 't1')
  expect(told).toContain(`删 ${ol5}：作者同意了，已经删了（挪进了回收站）`)
  expect(told.some((s) => s.includes('这个文件已经删了，这条作废了'))).toBe(true)
})

test('作者自己点「删掉」的也能一键放回；没删的、待审的不行', () => {
  const del = proposeDelete(book, ol5, '删', 't1')
  expect(() => revertProposal(book, del.id)).toThrow('只有自动应用的提议和删掉的文件')
  applyProposal(book, del.id, '', reviewProposal(book, del.id).currentHash, accept)
  takeUnreportedOutcomes(book, 't1')
  revertProposal(book, del.id)
  expect(read(ol5)).toContain('苏念第一次进顾氏大楼')
  expect(takeUnreportedOutcomes(book, 't1')).toEqual([`删 ${ol5}：作者删了又撤销了，文件放回了原处`])

  const kept = proposeDelete(book, ol5, '删', 't1')
  discardProposal(book, kept.id)
  expect(() => revertProposal(book, kept.id)).toThrow('只有自动应用的提议和删掉的文件')
})

test('审阅期间文件又改了：不删，让作者重新打开', () => {
  const del = proposeDelete(book, ol5, '删', 't1')
  const { currentHash } = reviewProposal(book, del.id)
  appendFileSync(join(book.dir, ol5), '- 作者又加了一条\n')
  expect(() => applyProposal(book, del.id, '', currentHash, accept)).toThrow('又被改过了')
  expect(has(ol5)).toBe(true)
})

test('作者点「不删」：文件不动，理由告诉 AI，但不记进作者要求的口味', () => {
  const before = read('作者要求.md')
  const del = proposeDelete(book, ol5, '删', 't1')
  discardProposal(book, del.id, '这章纲我还要')
  expect(has(ol5)).toBe(true)
  expect(read('作者要求.md')).toBe(before)
  expect(takeUnreportedOutcomes(book, 't1')).toEqual([`删 ${ol5}：作者没让删，文件还在，理由：这章纲我还要`])
  expect(proposalText(book, getProposal(book, del.id))).toContain('没删')
})

test('自动模式：章纲替作者删了（不再在下一轮报），删正文等作者自己点，提了以后又改过的也等', () => {
  const del = proposeDelete(book, ol5, '删', 't1')
  expect(autoApply(book, del.id)).toEqual({ applied: true, retired: 0 })
  expect(has(ol5)).toBe(false)
  expect(getProposal(book, del.id).outcome).toMatchObject({ accepted: 1, auto: true })
  expect(read('大纲改动记录.md')).toContain('自动应用删除（挪进回收站）')
  expect(takeUnreportedOutcomes(book, 't1')).toEqual([])

  const chapter = proposeDelete(book, ch1, '删', 't1')
  expect(autoApply(book, chapter.id)).toEqual({ applied: false, why: '删章节正文等作者自己点' })
  expect(has(ch1)).toBe(true)

  writeFileSync(join(book.dir, '设定/角色/苏念.md'), '---\nname: 苏念\n---\n')
  const card = proposeDelete(book, '设定/角色/苏念.md', '删', 't1')
  appendFileSync(join(book.dir, '设定/角色/苏念.md'), '## 想要\n还债\n')
  expect(autoApply(book, card.id)).toEqual({ applied: false, why: '提议之后这个文件又改过了，等作者审' })
})

test('撤销自动删的：从回收站挪回原处；原处又有了同名文件就不撤；回收站清过了用存着的内容放回去', () => {
  const del = proposeDelete(book, ol5, '删', 't1')
  autoApply(book, del.id)
  revertProposal(book, del.id)
  expect(read(ol5)).toContain('苏念第一次进顾氏大楼')
  expect(trash()).toEqual([])
  expect(getProposal(book, del.id).outcome?.reverted).toBeGreaterThan(0)
  expect(takeUnreportedOutcomes(book, 't1')).toEqual([`删 ${ol5}：自动模式删了，但作者撤销了，文件放回了原处`])
  expect(() => revertProposal(book, del.id)).toThrow('已经撤销过了')

  const again = proposeDelete(book, ol5, '删', 't1')
  autoApply(book, again.id)
  writeFileSync(join(book.dir, ol5), '新的章纲\n')
  expect(() => revertProposal(book, again.id)).toThrow('后来又有了同名文件')

  rmSync(join(book.dir, ol5))
  rmSync(join(book.dir, '.studio', '回收站'), { recursive: true })
  revertProposal(book, again.id)
  expect(read(ol5)).toContain('苏念第一次进顾氏大楼')
})

test('propose_delete：一次删好几个，删不了的逐个说清；自动模式照实告诉模型；记账员没有这个工具', async () => {
  const cards: ProposalCard[] = []
  const tools = makeProposeTools(
    book,
    't1',
    (card) => {
      cards.push(card)
      return autoApply(book, card.id)
    },
    { canDelete: true },
  )
  const del = tools.find((t) => t.name === 'propose_delete')!
  const ol6 = c.createOutline(book, 6)
  const out = String(
    await del.invoke({ paths: [ol5, ol6, '作者要求.md', '大纲/章纲/0099.md', ch1], rationale: '作者说撤掉' }),
  )
  expect(out).toContain('提议删除 5 个文件，提成了 3 个')
  expect(out).toContain(`- ${ol5}：自动模式直接删了`)
  expect(out).toContain(`- ${ol6}：自动模式直接删了`)
  expect(out).toContain('- 作者要求.md：没提成')
  expect(out).toContain('- 大纲/章纲/0099.md：没提成，没有这个文件')
  expect(out).toContain(`- ${ch1}：等作者审（自动模式没直接删：删章节正文等作者自己点）`)
  expect(cards.map((x) => x.kind)).toEqual(['delete', 'delete', 'delete'])
  expect(has(ol5) || has(ol6)).toBe(false)

  expect(makeProposeTools(book, 't1', () => undefined).map((t) => t.name)).toEqual(['propose_edit', 'propose_new_file'])
})

test('回收站：删的文件名带时间，同一毫秒删同一路径两次也不互相盖掉；能挪回原处', () => {
  writeFileSync(join(book.dir, '设定/角色/甲.md'), '一')
  const a = c.trashDoc(book, '设定/角色/甲.md')!
  writeFileSync(join(book.dir, '设定/角色/甲.md'), '二')
  const b = c.trashDoc(book, '设定/角色/甲.md')!
  expect(a).not.toBe(b)
  expect(trash().sort()).toEqual([a, b].sort())
  expect(c.trashDoc(book, '设定/角色/甲.md')).toBeUndefined()
  expect(c.untrashDoc(book, a, '设定/角色/甲.md')).toBe(true)
  expect(read('设定/角色/甲.md')).toBe('一')
  expect(() => c.untrashDoc(book, b, '设定/角色/甲.md')).toThrow('原处已经有')
  expect(c.untrashDoc(book, '../x', '设定/角色/甲.md')).toBe(false)
})
