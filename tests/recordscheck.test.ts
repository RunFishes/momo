import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BaseMessage } from '@langchain/core/messages'
import type { ChatResult } from '@langchain/core/outputs'
import type { Book, ProposalCard } from '../src/shared/types'
import * as c from '../src/main/content'
import { autoApply } from '../src/main/proposals'
import { writeChapters, type DelegateEnv } from '../src/main/agent/delegate'
import { chapterBody, isRecorded, markRecorded, recordNotes } from '../src/main/agent/ledger'
import { reviewPlan, reviewerInput } from '../src/main/agent/reviewer'
import { ScriptedModel, callTools, say } from './scripted-model'

// 连着写动笔之前（开着「审稿」时）先查一遍资料：设定卡、伏笔表、时间线跟已经写好的正文对不对得上。
// 资料记错的记账员先改好再动笔；要作者拍板的停下；只有小问题的等下次记账

let book: Book
const put = (rel: string, text: string) => writeFileSync(join(book.dir, rel), text)
const read = (rel: string) => readFileSync(join(book.dir, rel), 'utf8')
const CARD = '设定/角色/苏念.md'

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'records-check-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  appendFileSync(join(book.dir, c.createChapter(book, '第01卷', '雨夜')), '\n苏念卡里还剩不到三百块。债主走了。\n')
  appendFileSync(
    join(book.dir, c.createChapter(book, '第01卷', '还钱')),
    '\n刘会计只认了那一笔十二万。苏念把账本合上。\n',
  )
  put(c.createEntry(book, '角色', '苏念'), '---\nname: 苏念\n---\n## 当前状态\n- 第 2 章后：手里有账本\n')
  put(
    '伏笔.md',
    '# 伏笔\n\n| 线索 | 埋于 | 计划揭于 | 实揭 | 状态 |\n|---|---|---|---|---|\n| 刘会计认了六笔 | 第2章 | 待定 |  | 埋着 |\n',
  )
  // 作者写好的第 3 章章纲：沿用，不用章纲编辑排
  put(c.createOutline(book, 3), '---\nchapter: 3\ntitle: 对账\n---\n## 这章推到哪\n- 苏念去找刘会计对账\n')
  // 前两章都记过账：开头不用先交接
  for (const n of [1, 2]) markRecorded(book, n, chapterBody(book, n)!)
})

const envOf = (llm: ScriptedModel, posted: string[] = []): DelegateEnv => ({
  book,
  llm,
  protocol: 'openai',
  threadId: 't1',
  auto: true,
  review: true,
  onCard: (card: ProposalCard) => autoApply(book, card.id),
  onReport: (md) => void posted.push(md),
})
const roleOf = (call: BaseMessage[]) =>
  /^你是(?:网络小说)?《[^》]*》的(写手|记账员|章纲编辑|审稿员|修稿)/.exec(String(call[0].content))?.[1] ?? '主助手'
const order = (llm: ScriptedModel) => llm.calls.map(roleOf).filter((r, i, all) => i === 0 || r !== all[i - 1])
const wrongRecord = (severity = '较大') => ({
  severity,
  where: '资料',
  quotes: [{ chapter: 2, text: '刘会计只认了那一笔十二万' }],
  problem: '伏笔表写成认了六笔，正文里只认了一笔',
  suggestion: '伏笔表那一行改成认了一笔',
})
const report = (...issues: object[]) => callTools({ name: 'report_issues', args: { issues } })
// 第 3 章照常往下写：审章纲没问题 → 写手 → 审正文没问题 → 记账
const chapter3 = [say('章纲没发现问题。'), say('苏念去找刘会计对账。'), say('没发现问题。'), say('没有要改的。')]

test('查资料的审稿包：最近写好的章给全文，设定卡、伏笔表带上，章纲不带；任务说正文为准', () => {
  const { chapters } = reviewPlan(book, 2, 2)
  const { input, context } = reviewerInput(book, chapters, undefined, [], 'records', [3, 4])
  expect(input).toContain('<最近写好的章 章号="2" 标题="还钱"')
  expect(input).toContain('<前面的章 章号="1"')
  expect(input).toContain(`<设定卡 path="${CARD}">`)
  expect(input).toContain('| 刘会计认了六笔 |')
  expect(input).toContain('动笔写第 3–4 章之前，先查一遍资料本身')
  expect(input).toContain('正文为准')
  expect(input).toContain('章纲不归这回查')
  expect(input).not.toContain('<章纲 path=')
  expect(input).not.toContain('<要审的章 ')
  expect(context[0]).toBe('第2章（最近写好的）')
})

test('资料记错的：记账员先改好再动笔，只改这几条、不算记账；改完的不再攒着', async () => {
  const llm = new ScriptedModel([
    report(wrongRecord()), // 审稿员：动笔前查资料
    say('伏笔表那一行记错了。'),
    callTools({
      name: 'propose_edit',
      args: {
        path: '伏笔.md',
        edits: [{ find: '| 刘会计认了六笔 |', replace: '| 刘会计认了一笔 |' }],
        rationale: '照第 2 章改',
      },
    }), // 记账员：只改这一条
    say('改了伏笔表那一行。'),
    ...chapter3,
  ])
  const posted: string[] = []
  const recordedAt = JSON.parse(read('.studio/记账.json'))[2].at
  const r = await writeChapters(envOf(llm, posted), 3)
  expect(order(llm)).toEqual(['审稿员', '记账员', '审稿员', '写手', '审稿员', '记账员'])
  const fix = String(llm.calls[2][1].content)
  expect(fix).toContain('<最近写好的一章 path=')
  expect(fix).toContain('伏笔表写成认了六笔')
  expect(fix).toContain('这回不是记账，只改这几条')
  expect(fix).not.toContain('照系统提示说的记账')
  // 动笔前就改了：写手拿到的是改过的伏笔表
  expect(read('伏笔.md')).toContain('| 刘会计认了一笔 |')
  expect(String(llm.calls[5][1].content)).toContain('刘会计认了一笔')
  expect(recordNotes(book)).toEqual([])
  // 只改资料问题不算记账：第 2 章的记账标记没动
  expect(JSON.parse(read('.studio/记账.json'))[2].at).toBe(recordedAt)
  expect(posted[0]).toContain(
    '审稿员看完了动笔前的资料（设定卡、伏笔表、时间线）：较大 1 条。资料的问题 1 条交给记账员，动笔前先改好。',
  )
  expect(r.receipt).toContain('- 动笔前查了一遍资料：较大 1 条；资料记错的先交给记账员改：提了 1 条、自动应用了 1 条')
  expect(r.receipt).toMatch(/- 第 3 章「对账」\d+ 字/)
  expect(isRecorded(book, 3)).toBe(true)
})

test('要作者拍板的硬伤：停在动笔之前；同一批里资料的问题照样记着，下次记账时改', async () => {
  const llm = new ScriptedModel([
    report(
      {
        severity: '硬伤',
        where: '作者定',
        quotes: [
          { chapter: 1, text: '苏念卡里还剩不到三百块' },
          { chapter: 2, text: '刘会计只认了那一笔十二万' },
        ],
        problem: '八十万到底结没结，前后两章说法打架',
        suggestion: '作者定',
      },
      wrongRecord(),
    ),
    say('钱的事要作者定。'),
  ])
  const posted: string[] = []
  const r = await writeChapters(envOf(llm, posted), 3)
  expect(order(llm)).toEqual(['审稿员'])
  expect(r.receipt).toContain('一章也没写完')
  expect(r.receipt).toContain('- 动笔前查了一遍资料：硬伤 1 条、较大 1 条')
  expect(r.receipt).toContain('停在动笔之前：审稿员查资料时查出 1 条硬伤要回头改前面的章、或者要作者拍板')
  expect(posted[0]).toContain('（要你拍板）')
  expect(posted[0]).toContain('资料的问题 1 条交给记账员，下次记账时一并改。')
  expect(recordNotes(book).map((n) => n.text)).toEqual([expect.stringContaining('伏笔表写成认了六笔')])
  expect(read('伏笔.md')).toContain('| 刘会计认了六笔 |')
})

test('标了「本章」的：这回没有本章可改，算要改前面的章；硬伤一样停下', async () => {
  const llm = new ScriptedModel([report({ ...wrongRecord('硬伤'), where: '本章' }), say('就这一条。')])
  const posted: string[] = []
  const r = await writeChapters(envOf(llm, posted), 3)
  expect(order(llm)).toEqual(['审稿员'])
  expect(posted[0]).toContain('（要改前面的章）')
  expect(r.receipt).toContain('停在动笔之前')
})

test('只有小的资料问题：不专门跑记账员，写完这章记账时一并改', async () => {
  const llm = new ScriptedModel([report(wrongRecord('小')), say('小问题。'), ...chapter3])
  const posted: string[] = []
  const r = await writeChapters(envOf(llm, posted), 3)
  expect(order(llm)).toEqual(['审稿员', '写手', '审稿员', '记账员'])
  expect(String(llm.calls.at(-1)![1].content)).toContain('伏笔表写成认了六笔')
  expect(posted[0]).toContain('资料的问题 1 条交给记账员，下次记账时一并改。')
  expect(r.receipt).toContain('- 动笔前查了一遍资料：小 1 条（资料的小问题记账员下次记账时一并改）')
  expect(recordNotes(book)).toEqual([])
})

test('没查出问题照常写，会话里不贴东西；查资料出了错也照常写', async () => {
  const llm = new ScriptedModel([say('资料都对得上。'), ...chapter3])
  const posted: string[] = []
  const r = await writeChapters(envOf(llm, posted), 3)
  expect(order(llm)).toEqual(['审稿员', '写手', '审稿员', '记账员'])
  expect(r.receipt).toContain('- 动笔前查了一遍资料：没发现问题')
  expect(posted).toEqual([])

  // 第一回调模型就出错（中转站挂了一下）：查资料没查成，接着写第 4 章
  class Flaky extends ScriptedModel {
    failed = false
    async _generate(messages: BaseMessage[]): Promise<ChatResult> {
      if (!this.failed) {
        this.failed = true
        throw new Error('中转站 502')
      }
      return super._generate(messages)
    }
  }
  put(c.createOutline(book, 4), '---\nchapter: 4\ntitle: 散场\n---\n## 这章推到哪\n- 苏念离开公司\n')
  const flaky = new Flaky([say('章纲没发现问题。'), say('苏念走出公司。'), say('没发现问题。'), say('没有要改的。')])
  const r4 = await writeChapters(envOf(flaky), 4)
  expect(r4.receipt).toContain('- 动笔前查资料没查成（中转站 502），照常往下写')
  expect(r4.receipt).toMatch(/- 第 4 章「散场」\d+ 字/)
})
