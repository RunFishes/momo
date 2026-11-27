import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BaseMessage } from '@langchain/core/messages'
import type { ChatResult } from '@langchain/core/outputs'
import type { Book, ProposalCard } from '../src/shared/types'
import * as c from '../src/main/content'
import { autoApply, listProposals } from '../src/main/proposals'
import { makeDelegateTools, runArchivist, type DelegateEnv } from '../src/main/agent/delegate'
import { isRecorded, needsRecords } from '../src/main/agent/ledger'
import { ScriptedModel, callTools, say } from './scripted-model'

let book: Book
let libRoot: string
const put = (rel: string, text: string) => writeFileSync(join(book.dir, rel), text)
const read = (rel: string) => readFileSync(join(book.dir, rel), 'utf8')
const CH1 = '正文/第01卷/0001-头天上工.md'
const CARD = '设定/角色/祝余.md'
const STATE_HEAD = '## 当前状态\n（一行一条：- 第 N 章后：……）\n'

beforeEach(() => {
  libRoot = mkdtempSync(join(tmpdir(), 'handoff-lib-'))
  const dir = mkdtempSync(join(tmpdir(), 'handoff-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  appendFileSync(join(book.dir, c.createChapter(book, '第01卷', '头天上工')), '\n祝余进了工地，扛了一下午水泥。\n')
  put(
    c.createOutline(book, 2),
    '---\nchapter: 2\n---\n## 这章推到哪\n- 祝余夜里发作，老秦撞见\n\n## 发生什么\n- 祝余左臂疼醒\n',
  )
  put(c.createEntry(book, '角色', '祝余'), `---\nname: 祝余\n---\n## 想要\n活下去\n\n${STATE_HEAD}`)
})

const envOf = (
  llm: ScriptedModel,
  auto: boolean,
  progress: string[] = [],
  cards: ProposalCard[] = [],
): DelegateEnv => ({
  book,
  llm,
  protocol: 'openai',
  threadId: 't1',
  libraryRoot: libRoot,
  auto,
  // 和 run.ts 一样：自动模式由程序替作者应用
  onCard: (card) => {
    cards.push(card)
    return auto ? autoApply(book, card.id) : undefined
  },
  onProgress: (t) => progress.push(t),
})
const writeTool = (env: DelegateEnv) => makeDelegateTools(() => env).find((t) => t.name === 'write_chapter')!

/** 每次模型调用是谁：看系统提示开头那句；同一个角色连着的几次（记账员调工具再收尾）算一次 */
const roleOf = (call: BaseMessage[]) =>
  /^你是(?:网络小说)?《[^》]*》的(写手|记账员|章纲编辑)/.exec(String(call[0].content))?.[1] ?? '主助手'
const order = (llm: ScriptedModel) => llm.calls.map(roleOf).filter((r, i, all) => i === 0 || r !== all[i - 1])

/** 调到模型就出错（断网之类） */
class Broken extends ScriptedModel {
  async _generate(): Promise<ChatResult> {
    throw new Error('断网了')
  }
}

test('记账标记：记账员跑完记下这一版正文；只改状态还算记过，改了正文就要重记', async () => {
  expect(isRecorded(book, 1)).toBe(false)
  await runArchivist(envOf(new ScriptedModel([say('第 1 章没有要改的。')]), false), 1)
  expect(isRecorded(book, 1)).toBe(true)
  expect(JSON.parse(read('.studio/记账.json'))['1']).toEqual({ hash: expect.any(String), at: expect.any(Number) })
  // frontmatter（状态、发布）不算改正文
  c.setChapterStatus(book, CH1, '定稿')
  expect(isRecorded(book, 1)).toBe(true)
  appendFileSync(join(book.dir, CH1), '收工的时候，老秦递来一根烟。\n')
  expect(isRecorded(book, 1)).toBe(false)
  expect(needsRecords(book, 1)).toBe(true)
  // 没有的章、建了还空着的章：没东西可记
  expect(isRecorded(book, 9)).toBe(false)
  c.createChapter(book, '第01卷', '空着')
  expect(needsRecords(book, 2)).toBe(false)
})

test('记账标记：记账员中途出错就不记', async () => {
  await expect(runArchivist(envOf(new Broken([]), true), 1)).rejects.toThrow('断网了')
  expect(isRecorded(book, 1)).toBe(false)
})

test('write_chapter 写新的一章：自动模式下上一章没记过账，先跑记账员，写手拿到的是记完以后的状态', async () => {
  const llm = new ScriptedModel([
    callTools({
      name: 'propose_edit',
      args: {
        path: CARD,
        edits: [{ find: STATE_HEAD, replace: `${STATE_HEAD}- 第 1 章后：刚进工地，手里只剩二十块\n` }],
        rationale: '记人物状态',
      },
    }),
    say('记了祝余第 1 章后的状态。'),
    say('半夜，祝余疼醒了。'),
  ])
  const progress: string[] = []
  const r = String(await writeTool(envOf(llm, true, progress)).invoke({ chapter: 2, title: '夜里发作' }))
  expect(order(llm)).toEqual(['记账员', '写手'])
  expect(r.split('\n')[0]).toBe('先记了第 1 章的账：提了 1 条、自动应用了 1 条。')
  expect(r).toContain('写手交稿了：第 2 章「夜里发作」')
  expect(progress[0]).toBe('先给第 1 章记账')
  expect(progress).toContain(`先给第 1 章记账·记账员提议改 ${CARD}`)
  // 记账员的改动已经应用，写作包里的人物状态是第 1 章写完以后的
  expect(String(llm.calls[2][1].content)).toContain('祝余（第1章后）：刚进工地，手里只剩二十块')
  expect(isRecorded(book, 1)).toBe(true)
  expect(c.allChapters(book).map((x) => x.num)).toEqual([1, 2])
})

test('不是自动模式：不跑记账员（它的提议要作者审），回执里提醒一句', async () => {
  const llm = new ScriptedModel([say('半夜，祝余疼醒了。')])
  const r = String(await writeTool(envOf(llm, false)).invoke({ chapter: 2, title: '夜里发作' }))
  expect(order(llm)).toEqual(['写手'])
  expect(r).toContain('写手交稿了')
  expect(r.split('\n').at(-1)).toBe(
    '第 1 章还没记账，写手拿到的人物状态和伏笔可能是旧的；要先记就调 update_records，作者审完再写。',
  )
  expect(isRecorded(book, 1)).toBe(false)
  expect(listProposals(book, { pending: true }).map((p) => p.path)).toEqual(['正文/第01卷/0002-夜里发作.md'])
})

test('上一章已经记过账：不再记，直接交给写手', async () => {
  await runArchivist(envOf(new ScriptedModel([say('没有要改的。')]), true), 1)
  const llm = new ScriptedModel([say('半夜，祝余疼醒了。')])
  const r = String(await writeTool(envOf(llm, true)).invoke({ chapter: 2, title: '夜里发作' }))
  expect(order(llm)).toEqual(['写手'])
  expect(r.startsWith('写手交稿了')).toBe(true)
})

test('改写已有的章、跳着写的章不交接；建了还空着的章算新写，照样先记上一章', async () => {
  // 第 2 章已经有正文：改写，第 1 章没记过账也不管
  appendFileSync(join(book.dir, c.createChapter(book, '第01卷', '夜里发作')), '\n祝余疼醒了。\n')
  const rewrite = new ScriptedModel([say('半夜，祝余疼得睡不着。')])
  await writeTool(envOf(rewrite, true)).invoke({ chapter: 2, notes: '写紧一点' })
  expect(order(rewrite)).toEqual(['写手'])
  // 跳着写：写手不写，也不先记账
  const skip = new ScriptedModel([])
  expect(String(await writeTool(envOf(skip, true)).invoke({ chapter: 5 }))).toContain('现在最后一章是第 2 章')
  expect(skip.calls.length).toBe(0)
  // 左边点 + 建的空章：第 3 章还没正文，第 2 章没记过账，先记
  c.createChapter(book, '第01卷', '空着')
  const empty = new ScriptedModel([say('没有要改的。'), say('老秦把账本摊开。')])
  const r = String(await writeTool(envOf(empty, true)).invoke({ chapter: 3, notes: '老秦翻账本' }))
  expect(order(empty)).toEqual(['记账员', '写手'])
  expect(r.split('\n')[0]).toBe('先记了第 2 章的账：没有要改的。')
  expect(isRecorded(book, 2)).toBe(true)
})
