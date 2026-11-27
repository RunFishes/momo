import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BaseMessage } from '@langchain/core/messages'
import type { Book, ProposalCard } from '../src/shared/types'
import * as c from '../src/main/content'
import { autoApply } from '../src/main/proposals'
import { writeChapters, type DelegateEnv } from '../src/main/agent/delegate'
import { plannerInput } from '../src/main/agent/planner'
import { reviewPlan, reviewerInput } from '../src/main/agent/reviewer'
import { ScriptedModel, callTools, say } from './scripted-model'

let book: Book
const put = (rel: string, text: string) => writeFileSync(join(book.dir, rel), text)
const read = (rel: string) => readFileSync(join(book.dir, rel), 'utf8')
const OUTLINE2 = '大纲/章纲/0002.md'

const outline = (what: string) =>
  `章名：报出韩\n\n## 这章推到哪\n- 苏念把账对清\n\n## 发生什么\n- 苏念核对账本\n- ${what}\n\n## 停在哪\n- 顾承渊转身走了\n\n## 读者这时最想知道什么（可空）\n\n## 伏笔\n`
const OUT2 = outline('苏念当众说出林老板手下管钱的姓韩')
const OUT2B = outline('苏念从便签上认出一个韩字，没有当众说')

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'outline-review-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  appendFileSync(join(book.dir, c.createChapter(book, '第01卷', '雨夜')), '\n苏念卡里还剩不到三百块。债主走了。\n')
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
const issue = (where: string, severity = '硬伤') =>
  callTools({
    name: 'report_issues',
    args: {
      issues: [
        {
          severity,
          quotes: [{ chapter: 2, text: '苏念当众说出林老板手下管钱的姓韩' }],
          problem: '前文没交代她怎么知道韩',
          suggestion: '改成她从便签上认出韩字',
          where,
        },
      ],
    },
  })

test('章纲编辑照审稿意见重排：给上一版和挑出的问题，只改有问题的地方', () => {
  const input = plannerInput(book, 2, undefined, { outline: OUT2, issues: '1. [硬伤] 前文没交代她怎么知道韩' })
  expect(input).toContain('<你上次排的章纲>')
  expect(input).toContain('苏念当众说出林老板手下管钱的姓韩')
  expect(input).toContain('<审稿员挑出的问题>\n1. [硬伤] 前文没交代她怎么知道韩')
  expect(input).toContain('只改有问题的地方，没点到的别动，别借机改方向')
  expect(input).not.toContain('写第 2 章的章纲')
})

test('审章纲的审稿包：要审的是这份章纲，书里那份不另给；任务说别拿缺细节当问题', () => {
  const drafts = [{ num: 2, title: '报出韩', path: OUTLINE2, body: OUT2 }]
  const { chapters } = reviewPlan(book, 2, 2, drafts)
  const { input, context } = reviewerInput(book, chapters, undefined, drafts, 'outline')
  expect(input).toContain('<要审的章纲 章号="2" 标题="报出韩" 说明="这章还没写，审的是章纲">')
  expect(input).not.toContain('<要审的章 ')
  expect(input).not.toContain('<章纲 path=')
  expect(input).toContain('审第 2 章的章纲：这章还没写')
  expect(input).toContain('别拿缺细节当问题')
  expect(input).toContain('<前面的章 章号="1"')
  expect(context[0]).toBe('第2章的章纲')
})

test('连着写：章纲编辑排的章纲审出「本章」的硬伤，照着重排一次再交给写手', async () => {
  const llm = new ScriptedModel([
    say('第 1 章没有要改的。'), // 记账员：开头先记第 1 章
    say('资料都对得上。'), // 审稿员：动笔前查资料
    say(OUT2), // 章纲编辑
    issue('本章'), // 审稿员：审章纲
    say('就这一条。'),
    say(OUT2B), // 章纲编辑：照意见重排
    say('苏念从便签上认出一个韩字，把本子合上了。'), // 写手
    say('没发现问题。'), // 审稿员：审正文
    say('没有要改的。'), // 记账员
  ])
  const posted: string[] = []
  const r = await writeChapters(envOf(llm, posted), 2)
  expect(order(llm)).toEqual(['记账员', '审稿员', '章纲编辑', '审稿员', '章纲编辑', '写手', '审稿员', '记账员'])
  // 重排的那次拿到了上一版和挑出的问题
  const revise = String(llm.calls[5][1].content)
  expect(revise).toContain('<你上次排的章纲>')
  expect(revise).toContain('前文没交代她怎么知道韩')
  // 进书的是重排以后的那份
  expect(read(OUTLINE2)).toContain('苏念从便签上认出一个韩字，没有当众说')
  expect(read(OUTLINE2)).not.toContain('当众说出林老板')
  expect(posted[0]).toContain('审稿员看完了第 2 章的章纲：硬伤 1 条。')
  expect(posted[1]).toBe('章纲编辑照上面的审稿意见把第 2 章的章纲重排了一次，进书的是重排以后的那份。')
  expect(r.receipt).toMatch(
    /- 第 2 章「报出韩」\d+ 字；章纲新写的（审过，照审稿意见重排了一次）；审稿没发现问题；记账没有要改的/,
  )
})

test('连着写：作者自己写的章纲审出硬伤，不替作者改，停在这章', async () => {
  put(OUTLINE2, `---\nchapter: 2\ntitle: 报出韩\n---\n${OUT2.split('\n').slice(2).join('\n')}`)
  const llm = new ScriptedModel([say('第 1 章没有要改的。'), say('资料都对得上。'), issue('本章'), say('就这一条。')])
  const posted: string[] = []
  const r = await writeChapters(envOf(llm, posted), 2)
  expect(order(llm)).toEqual(['记账员', '审稿员'])
  expect(r.receipt).toContain('停在第 2 章的章纲：这份章纲是作者写的，审稿员查出 1 条硬伤')
  expect(read(OUTLINE2)).toContain('苏念当众说出林老板手下管钱的姓韩')
  expect(posted.length).toBe(1)
})

test('连着写：要作者拍板的硬伤章纲重排也圆不上，章纲先进书、停下等作者', async () => {
  const llm = new ScriptedModel([
    say('第 1 章没有要改的。'),
    say('资料都对得上。'),
    say(OUT2),
    issue('作者定'),
    say('要作者定。'),
  ])
  const r = await writeChapters(envOf(llm), 2)
  expect(order(llm)).toEqual(['记账员', '审稿员', '章纲编辑', '审稿员'])
  expect(r.receipt).toContain('停在第 2 章的章纲：审稿员查出 1 条硬伤要回头改前面的章、或者要作者拍板')
  expect(existsSync(join(book.dir, OUTLINE2))).toBe(true)
  expect(read(OUTLINE2)).toContain('苏念当众说出林老板手下管钱的姓韩')
})

test('连着写：章纲只审出较大、小的，照常往下写，回执写着审过几条', async () => {
  const llm = new ScriptedModel([
    say('第 1 章没有要改的。'),
    say('资料都对得上。'),
    say(OUT2),
    issue('前面的章', '较大'),
    say('一条较大的。'),
    say('苏念合上本子。'),
    say('没发现问题。'),
    say('没有要改的。'),
  ])
  const r = await writeChapters(envOf(llm), 2)
  expect(order(llm)).toEqual(['记账员', '审稿员', '章纲编辑', '审稿员', '写手', '审稿员', '记账员'])
  expect(r.receipt).toMatch(/章纲新写的（审过：较大 1 条）；审稿没发现问题；/)
})
