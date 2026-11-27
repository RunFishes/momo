import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ToolMessage } from '@langchain/core/messages'
import type { Book, ProposalCard, RunLogLine } from '../src/shared/types'
import * as c from '../src/main/content'
import { listProposals } from '../src/main/proposals'
import type { DelegateEnv } from '../src/main/agent/delegate'
import {
  ISSUES_MAX,
  checkQuote,
  formatReport,
  makeReportTool,
  makeReviewTools,
  reviewPlan,
  reviewReceipt,
  reviewerInput,
  reviewerSystem,
  runReviewer,
  type ReviewIssue,
} from '../src/main/agent/reviewer'
import { describeLog } from '../src/shared/runlog'
import { ScriptedModel, callTools, say } from './scripted-model'

let book: Book
const put = (rel: string, text: string) => writeFileSync(join(book.dir, rel), text)
const write = (title: string, body: string) =>
  appendFileSync(join(book.dir, c.createChapter(book, '第01卷', title)), `\n${body}\n`)

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-review-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  write('雨夜', '苏念卡里还剩不到三百块。她给室友打电话，借到两千。')
  write('还钱', '第二天，苏念把一万二放在桌上。矮个说：“钱拿走。”')
  write('对账', '她突然看明白了，是个“韩”字。王姐说：“小刘自己作的。”')
  write('吃饭', '顾承渊问：“你昨晚去医院了？”苏念说：“去了。”')
  put(c.createOutline(book, 4), '---\nchapter: 4\n---\n## 这章推到哪\n- 两人吃饭\n')
  put(
    c.createEntry(book, '角色', '苏念'),
    '---\nname: 苏念\n---\n# 苏念\n\n女主，欠债八十万。\n\n## 当前状态\n- 第 2 章后：拿出一万二\n- 第 9 章后：调去专项组\n',
  )
  put(
    '作者要求.md',
    '# 作者要求\n\n## 底牌\n（还不能说破的真相，写明第几章揭开）\n- 顾承渊早就认识苏念，第 30 章揭开\n',
  )
  put('大纲/总纲.md', '# 总纲\n\n## 一句话\n苏念欠债签了契约。\n')
})

const envOf = (llm: ScriptedModel, cards: ProposalCard[] = [], progress: string[] = []): DelegateEnv => ({
  book,
  llm,
  protocol: 'openai',
  threadId: 't1',
  onCard: (card) => void cards.push(card),
  onProgress: (t) => progress.push(t),
})

test('审稿员的系统提示：只查逻辑、不管文笔，一批一批交，以后才揭开的秘密不算漏洞', () => {
  const sys = reviewerSystem(book)
  expect(sys).toContain('审稿员')
  expect(sys).toContain('不要报：文笔、AI 味')
  expect(sys).toContain('report_issues')
  expect(sys).toContain('一字不差')
  expect(sys).toContain('底牌')
  expect(sys).toContain('不能拿来当这几章的事实')
})

test('审哪几章：没建的、没正文的说为什么，太长的让分几次', () => {
  expect(reviewPlan(book, 9).error).toBe('第 9 章还没建，没东西可审。')
  c.createChapter(book, '第01卷', '空章')
  expect(reviewPlan(book, 5).error).toBe('第 5 章还没有正文，没东西可审。')
  expect(reviewPlan(book, 2, 5).chapters.map((x) => x.num)).toEqual([2, 3, 4])
  // 倒着给也行
  expect(reviewPlan(book, 3, 1).chapters.map((x) => x.num)).toEqual([1, 2, 3])
  write('长章', '字'.repeat(61_000))
  expect(reviewPlan(book, 6).error).toContain('一次最多审 6 万字')
})

test('审稿包：要审的章全文、前两章全文、更早的只给目录；设定卡整张、底牌、作者交代', () => {
  const { chapters } = reviewPlan(book, 4)
  const { input, context } = reviewerInput(book, chapters, '钱数对不对')
  expect(input).toContain('<要审的章 章号="4"')
  expect(input).toContain('你昨晚去医院了')
  // 前两章全文，更早的那章只有目录
  expect(input).toContain('<前面的章 章号="2"')
  expect(input).toContain('<前面的章 章号="3"')
  expect(input).toContain('一万二')
  expect(input).not.toContain('借到两千')
  expect(input).toMatch(/<更早的章[^>]*>\n- 第 1 章「雨夜」/)
  expect(input).toContain('<章纲 path="大纲/章纲/0004.md">')
  // 设定卡带「当前状态」（比要审的章晚的那几行，系统提示里说了不能当事实）
  expect(input).toContain('- 第 9 章后：调去专项组')
  // 底牌去掉提示行，只留真东西
  expect(input).toContain('<作者要求里的底牌')
  expect(input).toContain('第 30 章揭开')
  expect(input).not.toContain('写明第几章揭开')
  expect(input).toContain('<作者这回交代>\n钱数对不对')
  expect(input).toContain('苏念欠债签了契约')
  // 伏笔表、时间线还是空模板（只有表头）：不带
  expect(input).not.toContain('<伏笔表')
  expect(context).toEqual(['第4章', '前2章', '总纲', '章纲', '苏念', '底牌'])
  put(
    '伏笔.md',
    '# 伏笔\n\n| 线索 | 埋于 | 计划揭于 | 实揭 | 状态 |\n|---|---|---|---|---|\n| 一万二的来路 | 第 2 章 | 待定 |  | 未揭 |\n',
  )
  expect(reviewerInput(book, chapters).context).toContain('伏笔表')
})

test('审稿包的顺序吃缓存：几乎不变的在前、每章都变的在后；连着审两章，开头那段一字不差', () => {
  const at = (input: string, tag: string) => input.indexOf(`<${tag}`)
  const { input } = reviewerInput(book, reviewPlan(book, 4).chapters)
  const order = ['总纲', '作者要求里的底牌', '更早的章', '设定卡', '章纲', '前面的章', '要审的章'].map((tag) =>
    at(input, tag),
  )
  expect(order.every((i) => i >= 0)).toBe(true)
  expect([...order].sort((a, b) => a - b)).toEqual(order)
  // 审完第 3 章接着审第 4 章：总纲、底牌那段一样，能命中缓存
  const a = reviewerInput(book, reviewPlan(book, 3).chapters).input
  let same = 0
  while (same < a.length && a[same] === input[same]) same++
  expect(same).toBeGreaterThan(at(input, '作者要求里的底牌'))
  expect(input.slice(0, same)).toContain('第 30 章揭开')
})

test('底牌只有提示行就不带', () => {
  put('作者要求.md', '# 作者要求\n\n## 底牌\n（还不能说破的真相，写明第几章揭开）\n')
  const { input } = reviewerInput(book, reviewPlan(book, 1).chapters)
  expect(input).not.toContain('底牌')
})

test('对原文：不管空白和引号；章号写错了、别的章正好有一处就认那章；拼接的、改过字的退回去', () => {
  const bodies = new Map([
    [1, '苏念卡里还剩不到三百块。'],
    [2, '苏念把一万二放在桌上。'],
    [3, '她突然看明白了，是个“韩”字。'],
    [4, '苏念把一万二放在桌上。'],
  ])
  const nums = [1, 2, 3, 4]
  const bodyOf = (n: number) => (bodies.get(n) ?? '').replace(/[\s“”「」『』"'‘’]/g, '')
  expect(checkQuote({ chapter: 3, text: '她突然看明白了，是个「韩」字' }, nums, bodyOf)).toEqual({
    ok: true,
    chapter: 3,
  })
  expect(checkQuote({ chapter: 1, text: '卡里还剩 不到三百块' }, nums, bodyOf)).toEqual({ ok: true, chapter: 1 })
  // 章号写错：只有第 3 章有，认第 3 章
  expect(checkQuote({ chapter: 1, text: '她突然看明白了' }, nums, bodyOf)).toEqual({ ok: true, chapter: 3 })
  // 两章都有、又不在它说的那章：认不出是哪章，退回去
  const twice = checkQuote({ chapter: 1, text: '苏念把一万二放在桌上' }, nums, bodyOf)
  expect(twice.ok).toBe(false)
  const elided = checkQuote({ chapter: 1, text: '苏念卡里……三百块' }, nums, bodyOf)
  expect(elided).toEqual({ ok: false, why: expect.stringContaining('别用省略号') })
  const changed = checkQuote({ chapter: 1, text: '苏念卡里只剩三百块' }, nums, bodyOf)
  expect(changed).toEqual({ ok: false, why: expect.stringContaining('一字不差') })
  expect(checkQuote({ chapter: 1, text: '苏念' }, nums, bodyOf)).toEqual({
    ok: false,
    why: expect.stringContaining('太短'),
  })
  expect(checkQuote({ chapter: 1, text: '苏'.repeat(61) }, nums, bodyOf)).toEqual({
    ok: false,
    why: expect.stringContaining('太长'),
  })
})

const issue = (over: Partial<ReviewIssue> & { quotes: ReviewIssue['quotes'] }) => ({
  severity: '较大' as const,
  where: '本章' as const,
  problem: '问题',
  suggestion: '改法',
  ...over,
})

test('report_issues：对上的记下、对不上的退回去说为什么；章号改过的告诉它；记满了不再收', async () => {
  const issues: ReviewIssue[] = []
  let rejected = 0
  const report = makeReportTool(book, issues, (n) => (rejected += n))
  const out = String(
    await report.invoke({
      issues: [
        issue({
          severity: '硬伤',
          quotes: [
            { chapter: 1, text: '苏念卡里还剩不到三百块' },
            { chapter: 2, text: '苏念把一万二放在桌上' },
          ],
          problem: '卡里不到三百，第二天拿出一万二',
          suggestion: '改成两千出头',
        }),
        issue({ quotes: [{ chapter: 3, text: '小刘自己闯的祸' }] }),
        issue({ quotes: [{ chapter: 1, text: '你昨晚去医院了' }], intentional: true }),
      ],
    }),
  )
  expect(out).toContain('记下了 第 1 条、第 3 条（「你昨晚去医院了」在第 4 章，章号改过了）')
  expect(out).toContain('第 2 条：第 3 章里找不到「小刘自己闯的祸」')
  expect(out).toContain('改好了只把这几条再交一次')
  expect(rejected).toBe(1)
  expect(issues.map((i) => i.quotes.map((q) => q.chapter))).toEqual([[1, 2], [4]])
  expect(issues[1].intentional).toBe(true)

  for (let k = issues.length; k < ISSUES_MAX; k++) issues.push(issue({ quotes: [{ chapter: 1, text: '借到两千' }] }))
  const full = String(await report.invoke({ issues: [issue({ quotes: [{ chapter: 2, text: '钱拿走' }] })] }))
  expect(full).toContain('这批一条都没记上')
  expect(full).toContain(`已经记了 ${ISSUES_MAX} 条`)
})

test('给作者的清单：按严重程度分组，编号连着；跨章的每句标章号；可能是故意的标出来', () => {
  const issues: ReviewIssue[] = [
    {
      severity: '小',
      quotes: [{ chapter: 4, text: '你昨晚去医院了' }],
      problem: '前一晚没出门',
      suggestion: '饭后补一句',
    },
    {
      severity: '硬伤',
      quotes: [
        { chapter: 2, text: '苏念把一万二放在桌上' },
        { chapter: 1, text: '苏念卡里还剩不到三百块' },
      ],
      problem: '一万二没来历',
      suggestion: '改成两千出头',
    },
    {
      severity: '较大',
      quotes: [{ chapter: 3, text: '小刘自己作的' }],
      problem: '小刘是出纳',
      suggestion: '改老刘',
      intentional: true,
    },
  ]
  const md = formatReport('第 1–4 章', issues, '最要紧的是一万二的来路。')
  expect(md.split('\n')[0]).toBe('审稿员看完了第 1–4 章：硬伤 1 条、较大 1 条、小 1 条。')
  expect(md).toContain('最要紧的是一万二的来路。')
  const order = [
    '**硬伤**',
    '1. **第 1、2 章**：',
    '**较大**',
    '2. **第 3 章**（可能是故意留的）：',
    '**小**',
    '3. **第 4 章**：',
  ]
  let at = -1
  for (const s of order) {
    const i = md.indexOf(s)
    expect(i).toBeGreaterThan(at)
    at = i
  }
  expect(md).toContain('「苏念把一万二放在桌上」（第 2 章）／「苏念卡里还剩不到三百块」（第 1 章）')
  expect(md).toContain('   - 问题：一万二没来历\n   - 改法：改成两千出头')
  expect(formatReport('第 4 章', [])).toBe('审稿员看完了第 4 章，没发现逻辑上对不上的地方。')
  // 交回主助手的回执：每条一行，编号跟清单一样
  const receipt = reviewReceipt('第 1–4 章', issues)
  expect(receipt).toContain('别复述')
  expect(receipt).toContain('1. [硬伤] 第 1、2 章：一万二没来历（改法：改成两千出头）')
  expect(receipt).toContain('3. [小] 第 4 章：前一晚没出门')
})

test('审稿员跑一遍：引错的退回去重摘，交回清单和回执；不出提议、不碰书', async () => {
  const llm = new ScriptedModel([
    callTools({ name: 'search', args: { query: '一万二' } }),
    callTools({
      name: 'report_issues',
      args: {
        issues: [
          issue({ severity: '小', quotes: [{ chapter: 4, text: '你昨晚去医院了' }], problem: '前一晚没出门' }),
          issue({ severity: '硬伤', quotes: [{ chapter: 2, text: '把一万二摆在桌上' }], problem: '一万二没来历' }),
        ],
      },
    }),
    callTools({
      name: 'report_issues',
      args: {
        issues: [
          issue({ severity: '硬伤', quotes: [{ chapter: 2, text: '苏念把一万二放在桌上' }], problem: '一万二没来历' }),
        ],
      },
    }),
    say('最要紧的是一万二的来路。'),
  ])
  const cards: ProposalCard[] = []
  const progress: string[] = []
  const lines: { ev: string; data: Record<string, unknown> }[] = []
  const env = envOf(llm, cards, progress)
  env.log = {
    write: (ev: string, data: Record<string, unknown>) => void lines.push({ ev, data }),
    detail: () => {},
  } as never
  const r = await runReviewer(env, 2, 4)
  // 第一回：系统提示 + 审稿包
  expect(llm.calls[0].length).toBe(2)
  expect(String(llm.calls[0][1].content)).toContain('<要审的章 章号="2"')
  expect(String(llm.calls[0][1].content)).toContain('审第 2–4 章')
  // 第三回看到了退回的那条
  const back = llm.calls[2].filter((m) => m instanceof ToolMessage).map((m) => String(m.content))
  expect(back.at(-1)).toContain('第 2 章里找不到「把一万二摆在桌上」')
  expect(r.report).toContain('审稿员看完了第 2–4 章：硬伤 1 条、小 1 条。')
  expect(r.report).toContain('最要紧的是一万二的来路。')
  expect(r.report).toContain('1. **第 2 章**：「苏念把一万二放在桌上」')
  expect(r.receipt).toContain('1. [硬伤] 第 2 章：一万二没来历')
  expect(r.context[0]).toBe('第2章')
  expect(progress).toContain('审稿员在全书搜「一万二」')
  expect(progress).toContain('审稿员交了 2 条')
  // 只出意见：没有提议
  expect(cards).toEqual([])
  expect(listProposals(book, {})).toEqual([])
  const done = lines.find((l) => l.ev === 'reviewer.done')!.data
  expect(done.issues).toBe(2)
  expect(done.rejected).toBe(1)
})

test('主助手的 review_chapters：清单原样贴进会话，主助手只拿回执；没正文的直接说', async () => {
  const llm = new ScriptedModel([
    callTools({
      name: 'report_issues',
      args: {
        issues: [issue({ severity: '较大', quotes: [{ chapter: 3, text: '小刘自己作的' }], problem: '小刘是出纳' })],
      },
    }),
    say('就这一条。'),
  ])
  const posted: string[] = []
  const env = { ...envOf(llm), onReport: (md: string) => void posted.push(md) }
  const [review] = makeReviewTools(() => env)
  const out = String(await review.invoke({ from: 3 }))
  expect(posted.length).toBe(1)
  expect(posted[0]).toContain('审稿员看完了第 3 章：较大 1 条。')
  expect(posted[0]).toContain('「小刘自己作的」')
  expect(out).toContain('别复述')
  expect(out).toContain('1. [较大] 第 3 章：小刘是出纳')
  const none = String(await review.invoke({ from: 9 }))
  expect(none).toBe('第 9 章还没建，没东西可审。')
  expect(posted.length).toBe(1)
})

test('日志：审稿员开始、交差', () => {
  const line = (ev: string, data: object) => ({ at: 1, ms: 0, req: 'r', ev, ...data }) as RunLogLine
  expect(describeLog(line('reviewer.start', { from: 2, to: 4, inputChars: 9000 }))).toEqual({
    label: '审稿员开始',
    text: '第 2–4 章 · 给了 9000 字资料',
  })
  const done = describeLog(line('reviewer.done', { issues: 2, counts: '硬伤 1 条、小 1 条', rejected: 1, took: 3000 }))
  expect(done.label).toBe('审稿员交差')
  expect(done.text).toContain('2 条：硬伤 1 条、小 1 条')
  expect(done.text).toContain('1 条原文没对上、退回去重摘')
  expect(describeLog(line('reviewer.done', { issues: 0, rejected: 0, took: 1000 })).text).toContain('没发现问题')
})
