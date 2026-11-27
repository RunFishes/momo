import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BaseMessage } from '@langchain/core/messages'
import type { Book, ProposalCard } from '../src/shared/types'
import * as c from '../src/main/content'
import { autoApply, listProposals } from '../src/main/proposals'
import { writeChapter, writeChapters, type DelegateEnv } from '../src/main/agent/delegate'
import { isRecorded } from '../src/main/agent/ledger'
import {
  formatReport,
  reviewPlan,
  reviewerInput,
  runReviewer,
  type DraftText,
  type ReviewIssue,
} from '../src/main/agent/reviewer'
import { makeEditTool, parseSkipped, type DraftFix } from '../src/main/agent/fixer'
import { ScriptedModel, callTools, say } from './scripted-model'

let book: Book
let ch2: string
const put = (rel: string, text: string) => writeFileSync(join(book.dir, rel), text)
const read = (rel: string) => readFileSync(join(book.dir, rel), 'utf8')

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'draft-review-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  appendFileSync(join(book.dir, c.createChapter(book, '第01卷', '雨夜')), '\n苏念卡里还剩不到三百块。\n')
  ch2 = c.createChapter(book, '第01卷', '还钱')
  appendFileSync(join(book.dir, ch2), '\n旧稿：苏念去找了矮个。\n')
  put(c.createOutline(book, 2), '---\nchapter: 2\ntitle: 还钱\n---\n## 这章推到哪\n- 苏念去还钱\n')
  put(c.createOutline(book, 3), '---\nchapter: 3\ntitle: 对账\n---\n## 这章推到哪\n- 苏念对账\n')
  put(
    c.createEntry(book, '角色', '苏念'),
    '---\nname: 苏念\n---\n# 苏念\n\n女主。\n\n## 当前状态\n- 第 1 章后：卡里不到三百\n',
  )
})

const envOf = (
  llm: ScriptedModel,
  opts: { auto?: boolean; review?: boolean; posted?: string[]; cards?: ProposalCard[] } = {},
): DelegateEnv => ({
  book,
  llm,
  protocol: 'openai',
  threadId: 't1',
  auto: opts.auto,
  review: opts.review,
  onCard: (card) => {
    opts.cards?.push(card)
    return opts.auto ? autoApply(book, card.id) : undefined
  },
  onReport: (md) => void opts.posted?.push(md),
})

const hard = (chapter: number, text: string, problem = '一万二没来历') =>
  callTools({
    name: 'report_issues',
    args: {
      issues: [{ severity: '硬伤', where: '本章', quotes: [{ chapter, text }], problem, suggestion: '改成两千出头' }],
    },
  })
const roleOf = (call: BaseMessage[]) =>
  /^你是(?:网络小说)?《[^》]*》的(写手|记账员|章纲编辑|审稿员|修稿)/.exec(String(call[0].content))?.[1] ?? '主助手'
const order = (llm: ScriptedModel) => llm.calls.map(roleOf).filter((r, i, all) => i === 0 || r !== all[i - 1])

test('审写手刚交的稿：审的是稿子，不是书里的旧正文；原文也从稿子里摘', async () => {
  const draft: DraftText = { num: 2, title: '还钱', path: ch2, body: '第二天，苏念把一万二放在桌上。' }
  const { chapters } = reviewPlan(book, 2, 2, [draft])
  const { input, context } = reviewerInput(book, chapters, undefined, [draft])
  expect(input).toContain('说明="写手刚交的这一稿"')
  expect(input).toContain('苏念把一万二放在桌上')
  expect(input).not.toContain('旧稿：苏念去找了矮个')
  expect(input).toContain('书里那一章用 read_file、search 读到的可能是旧的，不算数')
  expect(context[0]).toBe('第2章（新稿）')

  const llm = new ScriptedModel([
    callTools({
      name: 'report_issues',
      args: {
        issues: [
          {
            severity: '硬伤',
            where: '本章',
            quotes: [{ chapter: 2, text: '苏念把一万二放在桌上' }],
            problem: '一万二没来历',
            suggestion: '改',
          },
          {
            severity: '小',
            where: '本章',
            quotes: [{ chapter: 2, text: '旧稿：苏念去找了矮个' }],
            problem: '旧稿里的',
            suggestion: '改',
          },
        ],
      },
    }),
    say('最要紧的是一万二。'),
  ])
  const r = await runReviewer(envOf(llm), 2, 2, undefined, [draft])
  // 书里旧正文那句不算：退回去了
  expect(r.review).toEqual({ issues: 1, hard: 1, counts: '硬伤 1 条' })
  expect(r.report).toContain('审稿员看完了第 2 章（写手刚交的这一稿）：硬伤 1 条。')
})

test('还没建的章的稿也能审：照它要落的位置取章纲和资料', () => {
  const draft: DraftText = {
    num: 3,
    title: '对账',
    path: '正文/第01卷/0003-对账.md',
    body: '她突然看明白了，是个“韩”字。',
  }
  expect(reviewPlan(book, 3).error).toBe('第 3 章还没建，没东西可审。')
  const { chapters } = reviewPlan(book, 3, 3, [draft])
  expect(chapters.map((x) => [x.num, x.title])).toEqual([[3, '对账']])
  const { input } = reviewerInput(book, chapters, undefined, [draft])
  expect(input).toContain('<要审的章 章号="3" 标题="对账"')
  expect(input).toContain('<章纲 path="大纲/章纲/0003.md">')
  expect(input).toContain('<前面的章 章号="2"')
})

const edit = (issue: number, find: string, replace: string) =>
  callTools({ name: 'edit_draft', args: { edits: [{ issue, find, replace }] } })
const small = (chapter: number, text: string) =>
  callTools({
    name: 'report_issues',
    args: {
      issues: [
        {
          severity: '硬伤',
          where: '本章',
          quotes: [{ chapter, text: '苏念把一万二放在桌上' }],
          problem: '一万二没来历',
          suggestion: '改成两千',
        },
        { severity: '小', where: '本章', quotes: [{ chapter, text }], problem: '哪本账本', suggestion: '点一句' },
      ],
    },
  })

test('写手交稿前先审；硬伤、较大交给修稿只改那几句，交上去的就是改过的稿（不是自动模式）', async () => {
  const llm = new ScriptedModel([
    say('第二天，苏念把一万二放在桌上。她把账本翻到最后一页。'), // 写手
    small(2, '她把账本翻到最后一页'), // 审稿员：一条硬伤、一条小的
    say('一万二的来路要交代。'),
    edit(1, '苏念把一万二放在桌上', '苏念把室友借的两千块放在桌上'), // 修稿：只改第 1 条
    say('改了第 1 条。'),
  ])
  const posted: string[] = []
  const r = await writeChapter(envOf(llm, { review: true, posted }), 2)
  expect(order(llm)).toEqual(['写手', '审稿员', '修稿'])
  // 修稿只拿到要改的那条（小的不给），编号照审稿员的清单
  const fixIn = String(llm.calls[3][1].content)
  expect(fixIn).toContain('1. [硬伤] 原文：「苏念把一万二放在桌上」（第 2 章）')
  expect(fixIn).not.toContain('哪本账本')
  // 交上去的提议就是改过的稿；书里还是旧正文（等作者审）
  const [p] = listProposals(book, { pending: true })
  expect(p.newText).toContain('苏念把室友借的两千块放在桌上。她把账本翻到最后一页。')
  expect(p.newText).not.toContain('一万二')
  expect(p.rationale).toContain('审稿查出 2 条，修稿改了 1 条')
  expect(read(ch2)).toContain('旧稿：苏念去找了矮个')
  // 清单：改了的标「已改」、写改成了什么；小的没标
  expect(posted.length).toBe(1)
  expect(posted[0]).toContain('审稿员看完了第 2 章（写手刚交的这一稿）：硬伤 1 条、小 1 条。修稿按清单改了 1 条')
  expect(posted[0]).toContain('1. **第 2 章**（已改）：「苏念把一万二放在桌上」')
  expect(posted[0]).toContain('   - 改成：「苏念把室友借的两千块放在桌上」')
  expect(posted[0]).toContain('2. **第 2 章**：「她把账本翻到最后一页」')
  expect(r.review).toEqual({ issues: 2, hard: 1, counts: '硬伤 1 条、小 1 条', fixed: 1, openHard: 0 })
  expect(r.receipt).toContain('修稿按清单改了 1 条，已经改进稿子里了，还有 1 条要作者看')
  expect(r.receipt).not.toContain('还有没改掉的硬伤')
})

test('修稿改不上、说了为什么的：清单上写「修稿没改」和为什么；还有硬伤没改掉就叫主助手先告诉作者', async () => {
  const llm = new ScriptedModel([
    say('第二天，苏念把一万二放在桌上。'),
    hard(2, '苏念把一万二放在桌上'),
    say('一万二的来路要交代。'),
    edit(1, '苏念把一万二摆在桌上', '苏念把两千块放在桌上'), // 原句摘错了：退回来
    say('没改。\n- 第 1 条：钱从哪来要作者定，前面第 1 章只写了卡里不到三百'),
  ])
  const posted: string[] = []
  const r = await writeChapter(envOf(llm, { review: true, posted }), 2)
  expect(order(llm)).toEqual(['写手', '审稿员', '修稿'])
  const back = llm.calls[4].filter((m) => m.constructor.name === 'ToolMessage').map((m) => String(m.content))
  expect(back.at(-1)).toContain('稿子里找不到「苏念把一万二摆在桌上」')
  const [p] = listProposals(book, { pending: true })
  expect(p.newText).toContain('苏念把一万二放在桌上')
  expect(posted[0]).toContain('修稿一条都没改上，你看。')
  expect(posted[0]).toContain('1. **第 2 章**（修稿没改）：')
  expect(posted[0]).toContain('   - 没改：钱从哪来要作者定，前面第 1 章只写了卡里不到三百')
  expect(r.review?.openHard).toBe(1)
  expect(r.receipt).toContain('还有没改掉的硬伤：先告诉作者')
})

test('没开「审稿」不审；审了没问题就一句话，不往会话里贴清单', async () => {
  const off = new ScriptedModel([say('苏念把钱放下。')])
  const r0 = await writeChapter(envOf(off), 2)
  expect(order(off)).toEqual(['写手'])
  expect(r0.receipt).not.toContain('审稿员')

  const llm = new ScriptedModel([say('苏念把钱放下，转身走了。'), say('没发现问题。')])
  const posted: string[] = []
  const r = await writeChapter(envOf(llm, { review: true, posted }), 2)
  expect(order(llm)).toEqual(['写手', '审稿员'])
  expect(r.receipt).toContain('审稿员审了这一稿，没发现逻辑问题。')
  expect(posted).toEqual([])
})

test('连着写开着「审稿」：硬伤修稿改掉了就照常记账往下写，回执那行写着审了几条、改了几条', async () => {
  const llm = new ScriptedModel([
    say('第 1 章没有要改的。'), // 记账员：开头先记第 1 章
    say('资料都对得上。'), // 审稿员：动笔前查资料
    say('章纲没发现问题。'), // 审稿员：先审第 2 章的章纲
    say('第二天，苏念把一万二放在桌上。'), // 写手：第 2 章
    hard(2, '苏念把一万二放在桌上'),
    say('一万二的来路要交代。'),
    edit(1, '苏念把一万二放在桌上', '苏念把两千块放在桌上'),
    say('改了第 1 条。'),
    say('没有要改的。'), // 记账员：第 2 章
    say('章纲没发现问题。'), // 审稿员：第 3 章的章纲
    say('她把账本翻到最后一页。'), // 写手：第 3 章
    say('没发现问题。'), // 审稿员
    say('没有要改的。'), // 记账员：第 3 章
  ])
  writeFileSync(join(book.dir, ch2), read(ch2).replace('旧稿：苏念去找了矮个。', ''))
  const posted: string[] = []
  const r = await writeChapters(envOf(llm, { auto: true, review: true, posted }), 3)
  expect(order(llm)).toEqual([
    '记账员',
    '审稿员',
    '写手',
    '审稿员',
    '修稿',
    '记账员',
    '审稿员',
    '写手',
    '审稿员',
    '记账员',
  ])
  expect(read(ch2)).toContain('苏念把两千块放在桌上')
  expect([2, 3].map((n) => isRecorded(book, n))).toEqual([true, true])
  expect(r.receipt).toMatch(
    /- 第 2 章「还钱」\d+ 字；章纲沿用的（审过，没发现问题）；审稿：硬伤 1 条，修稿改了 1 条；记账没有要改的/,
  )
  expect(r.receipt).toMatch(/- 第 3 章「对账」\d+ 字；章纲沿用的（审过，没发现问题）；审稿没发现问题；记账没有要改的/)
  expect(posted.length).toBe(1)
})

test('连着写开着「审稿」：硬伤修稿没改掉，就停在那章、先不记账', async () => {
  const llm = new ScriptedModel([
    say('第 1 章没有要改的。'),
    say('资料都对得上。'), // 审稿员：动笔前查资料
    say('章纲没发现问题。'), // 审稿员：第 2 章的章纲
    say('第二天，苏念把一万二放在桌上。'),
    hard(2, '苏念把一万二放在桌上'),
    say('一万二的来路要交代。'),
    say('- 第 1 条：钱从哪来要作者定'), // 修稿：没改
  ])
  writeFileSync(join(book.dir, ch2), read(ch2).replace('旧稿：苏念去找了矮个。', ''))
  const posted: string[] = []
  const r = await writeChapters(envOf(llm, { auto: true, review: true, posted }), 3)
  expect(order(llm)).toEqual(['记账员', '审稿员', '写手', '审稿员', '修稿'])
  expect(isRecorded(book, 2)).toBe(false)
  expect(r.receipt).toMatch(/- 第 2 章「还钱」\d+ 字；章纲沿用的（审过，没发现问题）；审稿：硬伤 1 条；没记账/)
  expect(r.receipt).toContain('停在第 2 章：审稿员查出的硬伤还有 1 条修稿没改掉')
  expect(posted.length).toBe(1)
})

test('edit_draft：原句要一字不差、只出现一次、一两句以内；别的条、改前改后一样的退回；$ 照原样换', async () => {
  const state = { text: '苏念把一万二放在桌上。苏念走了。苏念走了。' }
  const fixes: DraftFix[] = []
  const tool = makeEditTool(state, fixes, new Set([1, 3]))
  const out = String(
    await tool.invoke({
      edits: [
        { issue: 1, find: '一万二', replace: '$1两千' },
        { issue: 2, find: '放在桌上', replace: '摆在桌上' },
        { issue: 3, find: '苏念走了。', replace: '她走了。' },
        { issue: 3, find: '没有这句', replace: '换' },
        { issue: 3, find: '放在桌上', replace: '放在桌上' },
        { issue: 1, find: '字'.repeat(301), replace: '短' },
      ],
    }),
  )
  expect(state.text).toBe('苏念把$1两千放在桌上。苏念走了。苏念走了。')
  expect(fixes).toEqual([{ issue: 1, before: '一万二', after: '$1两千' }])
  expect(out).toContain('改好了：第 1 处（第 1 条）。')
  expect(out).toContain('第 2 处（第 2 条）：审稿意见里没有第 2 条要你改的')
  expect(out).toContain('第 3 处（第 3 条）：「苏念走了。」在稿子里有 2 处')
  expect(out).toContain('第 4 处（第 3 条）：稿子里找不到「没有这句」')
  expect(out).toContain('第 5 处（第 3 条）：改前改后一样')
  expect(out).toContain('第 6 处（第 1 条）：一处只改一两句')
})

test('修稿总结里「- 第 N 条：为什么」摘出来；修稿没跑成，清单开头写明都没改', () => {
  expect([...parseSkipped('改了第 1 条。\n- 第 2 条：要改第 3 章\n* 第 4 条：要作者定\n第5条: 牵扯太大')]).toEqual([
    [2, '要改第 3 章'],
    [4, '要作者定'],
    [5, '牵扯太大'],
  ])
  const issues: ReviewIssue[] = [
    { severity: '硬伤', quotes: [{ chapter: 2, text: '苏念把一万二放在桌上' }], problem: '没来历', suggestion: '改' },
  ]
  const md = formatReport('第 2 章', issues, '', {
    tried: new Set([1]),
    fixed: new Map(),
    skipped: new Map(),
    error: '超时',
  })
  expect(md).toContain('修稿没跑成（超时），清单上的都没改。')
  expect(md).toContain('1. **第 2 章**（修稿没改）：')
  expect(md).not.toContain('   - 没改：')
})
