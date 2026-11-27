import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BaseMessage } from '@langchain/core/messages'
import type { Book, RunLogLine } from '../src/shared/types'
import * as c from '../src/main/content'
import { listProposals } from '../src/main/proposals'
import { runArchivist, writeChapter, type DelegateEnv } from '../src/main/agent/delegate'
import { addRecordNotes, dropRecordNotes, recordNotes } from '../src/main/agent/ledger'
import { runReviewer } from '../src/main/agent/reviewer'
import { describeLog } from '../src/shared/runlog'
import { ScriptedModel, callTools, say } from './scripted-model'

let book: Book
let ch2: string
const put = (rel: string, text: string) => writeFileSync(join(book.dir, rel), text)

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'review-route-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  appendFileSync(join(book.dir, c.createChapter(book, '第01卷', '雨夜')), '\n苏念卡里还剩不到三百块。\n')
  ch2 = c.createChapter(book, '第01卷', '还钱')
  appendFileSync(join(book.dir, ch2), '\n刘会计只认了那一笔十二万。\n')
  put(c.createOutline(book, 2), '---\nchapter: 2\ntitle: 还钱\n---\n## 这章推到哪\n- 苏念去还钱\n')
  put(
    '伏笔.md',
    '# 伏笔\n\n| 线索 | 埋于 | 计划揭于 | 实揭 | 状态 |\n|---|---|---|---|---|\n| 刘会计认了六笔 | 第 2 章 | 待定 |  | 未揭 |\n',
  )
})

const envOf = (llm: ScriptedModel, opts: { review?: boolean; posted?: string[] } = {}): DelegateEnv => ({
  book,
  llm,
  protocol: 'openai',
  threadId: 't1',
  review: opts.review,
  onCard: () => undefined,
  onReport: (md) => void opts.posted?.push(md),
})
const roleOf = (call: BaseMessage[]) =>
  /^你是(?:网络小说)?《[^》]*》的(写手|记账员|章纲编辑|审稿员|修稿)/.exec(String(call[0].content))?.[1] ?? '主助手'
const order = (llm: ScriptedModel) => llm.calls.map(roleOf).filter((r, i, all) => i === 0 || r !== all[i - 1])

test('资料的问题攒着等记账员：同样的话不重复记，记完删掉看过的那几条，记账途中新记的留着', () => {
  addRecordNotes(book, [{ chapter: 2, text: '伏笔表写成认了六笔' }])
  addRecordNotes(book, [
    { chapter: 2, text: '伏笔表写成认了六笔' },
    { chapter: 3, text: '时间线少了第 3 章' },
  ])
  const seen = recordNotes(book)
  expect(seen.map((n) => [n.chapter, n.text])).toEqual([
    [2, '伏笔表写成认了六笔'],
    [3, '时间线少了第 3 章'],
  ])
  addRecordNotes(book, [{ chapter: 4, text: '新记的一条' }])
  dropRecordNotes(book, seen)
  expect(recordNotes(book).map((n) => n.text)).toEqual(['新记的一条'])
})

test('审稿意见标出在哪儿补：资料的标「交给记账员」并记下来，前面的章、作者定的各有标法；回执也带上', async () => {
  const llm = new ScriptedModel([
    callTools({
      name: 'report_issues',
      args: {
        issues: [
          {
            severity: '较大',
            quotes: [{ chapter: 2, text: '刘会计只认了那一笔十二万' }],
            problem: '伏笔表写成认了六笔',
            suggestion: '伏笔表改成只认一笔',
            where: '资料',
          },
          {
            severity: '硬伤',
            quotes: [{ chapter: 2, text: '刘会计只认了那一笔十二万' }],
            problem: '韩从哪知道的',
            suggestion: '第 1 章埋一句',
            where: '前面的章',
          },
          {
            severity: '小',
            quotes: [{ chapter: 1, text: '苏念卡里还剩不到三百块' }],
            problem: '钱到底还没还',
            suggestion: '作者定',
            where: '作者定',
          },
        ],
      },
    }),
    say('资料那条要改。'),
  ])
  const r = await runReviewer(envOf(llm), 2)
  expect(r.report).toContain('资料的问题 1 条交给记账员，下次记账时一并改。')
  expect(r.report).toContain('（要改前面的章）')
  expect(r.report).toContain('（交给记账员）')
  expect(r.report).toContain('（要你拍板）')
  expect(r.receipt).toContain('[较大·交给记账员]')
  expect(r.receipt).toContain('标着「交给记账员」的资料问题已经记下')
  expect(recordNotes(book).map((n) => [n.chapter, n.text])).toEqual([
    [2, '第 2 章：「刘会计只认了那一笔十二万」：伏笔表写成认了六笔（改法：伏笔表改成只认一笔）'],
  ])
})

test('写手交稿前审：只有「本章」的交给修稿；资料的记给记账员、不算没改掉的硬伤；作者定的硬伤还算', async () => {
  const llm = new ScriptedModel([
    say('第二天，苏念把一万二放在桌上。刘会计只认了那一笔十二万。'), // 写手
    callTools({
      name: 'report_issues',
      args: {
        issues: [
          {
            severity: '硬伤',
            where: '本章',
            quotes: [{ chapter: 2, text: '苏念把一万二放在桌上' }],
            problem: '一万二没来历',
            suggestion: '改成两千',
          },
          {
            severity: '硬伤',
            quotes: [{ chapter: 2, text: '刘会计只认了那一笔十二万' }],
            problem: '伏笔表写成认了六笔',
            suggestion: '改伏笔表',
            where: '资料',
          },
          {
            severity: '硬伤',
            quotes: [{ chapter: 1, text: '苏念卡里还剩不到三百块' }],
            problem: '八十万结没结',
            suggestion: '作者定',
            where: '作者定',
          },
        ],
      },
    }),
    say('三条。'),
    // 同是硬伤按章节先后排：第 1 章那条是 1，这条是 2
    callTools({
      name: 'edit_draft',
      args: { edits: [{ issue: 2, find: '苏念把一万二放在桌上', replace: '苏念把两千块放在桌上' }] },
    }),
    say('改了第 2 条。'),
  ])
  const posted: string[] = []
  const r = await writeChapter(envOf(llm, { review: true, posted }), 2)
  expect(order(llm)).toEqual(['写手', '审稿员', '修稿'])
  // 修稿只拿到「本章」的那一条（编号照清单）
  const fixIn = String(llm.calls[3][1].content)
  expect(fixIn).toContain('2. [硬伤] 原文：「苏念把一万二放在桌上」')
  expect(fixIn).not.toContain('伏笔表写成认了六笔')
  expect(fixIn).not.toContain('八十万结没结')
  // 资料的硬伤交给记账员了，不算没改掉；作者定的那条还算
  expect(r.review).toEqual({ issues: 3, hard: 3, counts: '硬伤 3 条', fixed: 1, openHard: 1 })
  expect(recordNotes(book).length).toBe(1)
  expect(posted[0]).toContain('（已改）')
  expect(posted[0]).toContain('（交给记账员）')
  expect(posted[0]).toContain('（要你拍板）')
  const [p] = listProposals(book, { pending: true })
  expect(p.newText).toContain('苏念把两千块放在桌上')
})

test('记账员下次记账时带上攒下的资料问题，记完删掉', async () => {
  addRecordNotes(book, [{ chapter: 2, text: '第 2 章：伏笔表写成认了六笔（改法：改成只认一笔）' }])
  const llm = new ScriptedModel([say('伏笔表那条改了。')])
  const lines: { ev: string; data: Record<string, unknown> }[] = []
  const env = envOf(llm)
  env.log = {
    write: (ev: string, data: Record<string, unknown>) => void lines.push({ ev, data }),
    detail: () => {},
  } as never
  await runArchivist(env, 2)
  const input = String(llm.calls[0][1].content)
  expect(input).toContain('<审稿员挑出的资料问题')
  expect(input).toContain('- （审第 2 章时）第 2 章：伏笔表写成认了六笔（改法：改成只认一笔）')
  expect(input).toContain('先照现在的正文核实')
  expect(recordNotes(book)).toEqual([])
  const start = lines.find((l) => l.ev === 'archivist.start')!
  expect(start.data.notes).toBe(1)
  expect(describeLog({ at: 1, ms: 0, req: 'r', ev: 'archivist.start', ...start.data } as RunLogLine).text).toContain(
    '带了审稿员挑出的 1 条资料问题',
  )
})

test('「在哪儿补」必填：没填的那批交不上，退回去；填了再交才记下', async () => {
  const one = (where?: string) => ({
    severity: '较大',
    quotes: [{ chapter: 2, text: '刘会计只认了那一笔十二万' }],
    problem: '伏笔表写成认了六笔',
    suggestion: '伏笔表改成只认一笔',
    ...(where && { where }),
  })
  const llm = new ScriptedModel([
    callTools({ name: 'report_issues', args: { issues: [one()] } }),
    callTools({ name: 'report_issues', args: { issues: [one('资料')] } }),
    say('就这一条。'),
  ])
  const r = await runReviewer(envOf(llm), 2)
  const back = llm.calls[1].at(-1)!
  expect(String(back.content)).toContain('where')
  expect(String(back.content)).not.toContain('记下了')
  expect(r.review?.issues).toBe(1)
  expect(r.receipt).toContain('1. [较大·交给记账员] 第 2 章：伏笔表写成认了六笔')
})
