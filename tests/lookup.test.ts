import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as c from '../src/main/content'
import { applyProposal, discardProposal, proposeBody, proposeEdit, reviewProposal } from '../src/main/proposals'
import { makeLookupTools } from '../src/main/agent/lookup'
import { makeReadTools } from '../src/main/agent/tools'
import type { Book } from '../src/shared/types'

let book: Book
let ch: string
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-lookup-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  ch = c.createChapter(book, '第01卷', '苏念被堵在巷子')
  appendFileSync(join(dir, ch), '苏念被堵在巷口。\n')
})
const call = (name: string, args: Record<string, unknown> = {}) =>
  makeLookupTools(book, 't-now')
    .find((t) => t.name === name)!
    .invoke(args) as Promise<string>
const accept = (id: string) => {
  const r = reviewProposal(book, id)
  applyProposal(book, id, r.proposed, r.currentHash, { accepted: 1, rejected: 0, edited: 0, reasons: [] })
}

test('read_proposal：列出全部提议；写手的稿子、被拒的稿子都能读到全文', async () => {
  const draft = proposeBody(book, ch, '苏念被三个人堵在巷口，面包车没熄火。', '写手照章纲写的第 1 章', 't-now')
  const edit = proposeEdit(
    book,
    ch,
    [{ find: '苏念被堵在巷口。', replace: '苏念被堵在巷口，天快黑了。' }],
    '补一句天色',
    't-old',
  )
  discardProposal(book, draft.id, '太平了')
  const list = await call('read_proposal')
  expect(list).toContain(`${draft.id.slice(0, 8)}｜收0拒1｜修改 ${ch}`)
  expect(list).toContain(`${edit.id.slice(0, 8)}｜待审｜修改 ${ch}｜补一句天色`)
  expect(list).toContain('这段对话')
  expect(list).toContain('别的对话')
  expect(await call('read_proposal', { status: '待审' })).not.toContain(draft.id.slice(0, 8))
  const full = await call('read_proposal', { id: draft.id.slice(0, 8) })
  expect(full).toContain('写手的稿子（')
  expect(full).toContain('苏念被三个人堵在巷口，面包车没熄火。')
  expect(full).toContain('作者拒绝的理由：太平了')
  expect(await call('read_proposal', { id: edit.id })).toContain(
    '- 原文：苏念被堵在巷口。\n+ 改成：苏念被堵在巷口，天快黑了。',
  )
  expect(await call('read_proposal', { id: 'zzzzzzzz' })).toContain('没有这条提议')
})

test('read_history：列出一个文件的历史版本，按序号读', async () => {
  accept(
    proposeEdit(book, ch, [{ find: '苏念被堵在巷口。', replace: '苏念被堵在巷口，天快黑了。' }], '补一句天色', 't-now')
      .id,
  )
  const list = await call('read_history', { path: ch })
  expect(list).toContain('共 2 份')
  // 改前改后两份可能是同一毫秒存的，先后不一定，按标签找序号
  const mine = list.split('\n').find((l) => l.includes('｜作者写的｜'))!
  expect(list).toContain('｜用了 AI 提议后｜')
  const n = mine.match(/^- (\d+)｜/)![1]
  const old = await call('read_history', { path: ch, version: n })
  expect(old).toContain('苏念被堵在巷口。')
  expect(old).not.toContain('天快黑了')
  expect(await call('read_history', { path: '大纲/总纲.md' })).toContain('还没有存过历史版本')
})

test('read_threads：列出对话、按词搜、读一段', async () => {
  mkdirSync(join(book.dir, '对话'), { recursive: true })
  const thread = {
    id: 'aaaabbbb-0000-0000-0000-000000000001',
    bookId: 'b',
    title: '男主怎么定',
    createdAt: 1,
    updatedAt: 2,
    messageCount: 2,
    messages: [
      { id: 'm1', role: 'user', text: '男主就叫顾承渊，别改了', at: 1 },
      {
        id: 'm2',
        role: 'assistant',
        text: '好，顾承渊定了。',
        at: 2,
        proposals: [{ id: 'p', path: '设定/角色/顾承渊.md', kind: 'new', count: 1, rationale: '男主卡' }],
      },
    ],
  }
  writeFileSync(join(book.dir, '对话', `${thread.id}.json`), JSON.stringify(thread))
  expect(await call('read_threads')).toContain('aaaabbbb｜男主怎么定｜2 条')
  expect(await call('read_threads', { query: '顾承渊' })).toContain(
    '「男主怎么定」（aaaabbbb）第 1 条 · 作者：…男主就叫顾承渊',
  )
  const read = await call('read_threads', { thread: 'aaaabbbb' })
  expect(read).toContain('【第 1 条 · 作者 ·')
  expect(read).toContain('（提了：新建 设定/角色/顾承渊.md）')
})

test('list_files 开头有书名、简介、标签，末尾有回收站；read_file 能读回收站里的', async () => {
  const card = c.createEntry(book, '角色', '林曼')
  c.trashDoc(book, card)
  const tools = makeReadTools({ ...book, intro: '测试用的简介。', tags: ['测试', '样例'] })
  const all = (await tools.find((t) => t.name === 'list_files')!.invoke({})) as string
  expect(all.split('\n').slice(0, 3)).toEqual(['书：《测试书》', '  简介：测试用的简介。', '  标签：测试、样例'])
  const line = all.split('\n').find((l) => l.includes('原来是 设定/角色/林曼.md'))!
  expect(line).toMatch(/^ {2}回收站\/.+｜原来是 设定\/角色\/林曼\.md｜\d{2}-\d{2} \d{2}:\d{2} 删的$/)
  const name = line.trim().split('｜')[0]
  const read = tools.find((t) => t.name === 'read_file')!
  expect(await read.invoke({ path: name })).toContain('林曼')
  expect(await read.invoke({ path: '回收站/../book.json' })).toContain('回收站里没有这个')
})
