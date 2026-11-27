import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BaseMessage } from '@langchain/core/messages'
import type { ChatResult } from '@langchain/core/outputs'
import type { Book, ProposalCard } from '../src/shared/types'
import { describeLog } from '../src/shared/runlog'
import * as c from '../src/main/content'
import { autoApply, listProposals } from '../src/main/proposals'
import { runArchivist, writeChapters, type DelegateEnv } from '../src/main/agent/delegate'
import { namerSystem } from '../src/main/agent/planner'
import { ScriptedModel, say } from './scripted-model'

let book: Book
const put = (rel: string, text: string) => writeFileSync(join(book.dir, rel), text)
const read = (rel: string) => readFileSync(join(book.dir, rel), 'utf8')
// 作者自己写的章纲：没写 title
const OUTLINE2 =
  '---\nchapter: 2\nsource: 作者\napproved: true\n---\n## 这章推到哪\n- 祝余去码头找老秦，拿到仓库钥匙\n\n## 发生什么\n- 在码头撞见老秦\n'

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'namechapter-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  appendFileSync(
    join(book.dir, c.createChapter(book, '第01卷', '头天上工')),
    '\n祝余进了工地，扛了一下午水泥。\n\n收工的时候，老秦递来一根烟。\n',
  )
  put(c.createOutline(book, 2), OUTLINE2)
  // 第 1 章先记过账，连着写不用先交接
  await runArchivist(envOf(new ScriptedModel([say('没有要改的。')])), 1)
})

function envOf(llm: ScriptedModel, cards: ProposalCard[] = [], progress: string[] = []): DelegateEnv {
  return {
    book,
    llm,
    protocol: 'openai',
    threadId: 't1',
    auto: true,
    onCard: (card) => {
      cards.push(card)
      return autoApply(book, card.id)
    },
    onProgress: (t) => progress.push(t),
  }
}

const roleOf = (call: BaseMessage[]) =>
  /^你是(?:网络小说)?《[^》]*》的(写手|记账员|章纲编辑)/.exec(String(call[0].content))?.[1] ?? '主助手'
const order = (llm: ScriptedModel) => llm.calls.map(roleOf)

test('沿用的章纲没写章名：章纲编辑只起个章名（给它这章的章纲和上一章结尾），建出来的章用上它；章纲一个字不动', async () => {
  const progress: string[] = []
  const llm = new ScriptedModel([say('章名：码头夜话'), say('祝余半夜摸到码头。'), say('没有要改的。')])
  const r = await writeChapters(envOf(llm, [], progress), 2)
  expect(order(llm)).toEqual(['章纲编辑', '写手', '记账员'])
  const [sys, input] = llm.calls[0].map((m) => String(m.content))
  expect(sys).toBe(namerSystem(book))
  expect(sys).toContain('只回一行「章名：……」：2–10 个字，不用标点，不带「第N章」，不剧透这章的结果')
  expect(input).toContain(
    '<上一章结尾 章号="1">\n祝余进了工地，扛了一下午水泥。\n\n收工的时候，老秦递来一根烟。\n</上一章结尾>',
  )
  expect(input).toContain('<这章的章纲 章号="2">\n## 这章推到哪\n- 祝余去码头找老秦，拿到仓库钥匙')
  expect(input).not.toContain('source: 作者')
  expect(input.endsWith('给第 2 章起个章名，只回一行「章名：……」。')).toBe(true)
  expect(c.allChapters(book).find((x) => x.num === 2)).toMatchObject({
    title: '码头夜话',
    path: '正文/第01卷/0002-码头夜话.md',
  })
  expect(read('大纲/章纲/0002.md')).toBe(OUTLINE2)
  expect(r.receipt).toMatch(/- 第 2 章「码头夜话」\d+ 字；章纲沿用的/)
  expect(progress).toContain('第 2 章（1/1）·章纲是现成的，没写章名，章纲编辑起个章名')
})

test('起的章名不合格就叫「第N章」，不重试；模型出错也不停，接着写', async () => {
  const bad = new ScriptedModel([say('章名：查账翻盘，洗清自己'), say('祝余半夜摸到码头。'), say('没有要改的。')])
  const r = await writeChapters(envOf(bad), 2)
  expect(order(bad)).toEqual(['章纲编辑', '写手', '记账员'])
  expect(c.allChapters(book).find((x) => x.num === 2)?.title).toBe('第2章')
  expect(r.receipt).toContain('- 第 2 章「第2章」')

  // 只有起章名那一次出错（断网之类）：照样往下写
  put(c.createOutline(book, 3), OUTLINE2.replace('chapter: 2', 'chapter: 3'))
  class Flaky extends ScriptedModel {
    async _generate(messages: BaseMessage[]): Promise<ChatResult> {
      if (String(messages[0].content).includes('你只给它起个章名')) throw new Error('断网了')
      return super._generate(messages)
    }
  }
  const flaky = new Flaky([say('老秦把钥匙塞给他。'), say('没有要改的。')])
  const r3 = await writeChapters(envOf(flaky), 3)
  expect(r3.receipt).toContain('连着写完了第 3 章')
  expect(c.allChapters(book).find((x) => x.num === 3)?.title).toBe('第3章')
})

test('章已经建了（左边点 + 建的空章）、章纲写了 title 的：不起章名', async () => {
  c.createChapter(book, '第01卷', '码头')
  const llm = new ScriptedModel([say('祝余半夜摸到码头。'), say('没有要改的。')])
  await writeChapters(envOf(llm), 2)
  expect(order(llm)).toEqual(['写手', '记账员'])
  expect(c.allChapters(book).find((x) => x.num === 2)?.title).toBe('码头')

  put(c.createOutline(book, 3), OUTLINE2.replace('chapter: 2', 'chapter: 3\ntitle: 开仓'))
  const named = new ScriptedModel([say('祝余开了仓库。'), say('没有要改的。')])
  await writeChapters(envOf(named), 3)
  expect(order(named)).toEqual(['写手', '记账员'])
  expect(c.allChapters(book).find((x) => x.num === 3)?.title).toBe('开仓')
})

test('连着写的作者交代：原话在前、说明在后，会话卡片上的理由显示的是作者的话', async () => {
  put('大纲/章纲/0002.md', OUTLINE2.replace('approved: true', 'approved: true\ntitle: 码头'))
  put(c.createOutline(book, 3), OUTLINE2.replace('chapter: 2', 'chapter: 3\ntitle: 开仓'))
  const cards: ProposalCard[] = []
  const llm = new ScriptedModel([
    say('祝余半夜摸到码头。'),
    say('没有要改的。'),
    say('祝余开了仓库。'),
    say('没有要改的。'),
  ])
  await writeChapters(envOf(llm, cards), 3, '老秦别开口，节奏快一点')
  const brief = String(llm.calls[0][1].content)
  expect(brief).toContain(
    '<作者这回交代>\n老秦别开口，节奏快一点\n（以上是作者对第 2–3 章这几章的交代，原话照录；不一定都是这一章的事，挑这章用得上的）\n</作者这回交代>',
  )
  const drafts = cards.filter((x) => x.path.startsWith('正文/'))
  expect(drafts.length).toBe(2)
  for (const d of drafts) expect(d.rationale).toContain('作者交代：老秦别开口，节奏快一点')
  expect(
    listProposals(book)
      .filter((p) => p.path.startsWith('正文/'))
      .every((p) => p.rationale.includes('作者交代：老秦别开口')),
  ).toBe(true)
})

test('日志：起章名', () => {
  const l = (data: Record<string, unknown>) => describeLog({ at: 0, ms: 0, req: 'r', ev: 'planner.name', ...data })
  expect(l({ chapter: 4, title: '码头夜话', took: 800 })).toEqual({
    label: '起章名',
    text: '第 4 章 · 「码头夜话」 · 0.8s',
  })
  expect(l({ chapter: 4, raw: '查账翻盘，洗清自己', took: 800 }).text).toBe(
    '第 4 章 · 回的不合格（查账翻盘，洗清自己），叫「第4章」 · 0.8s',
  )
  expect(l({ chapter: 4, error: '断网了', took: 800 }).text).toBe('第 4 章 · 没起成（断网了），叫「第4章」 · 0.8s')
})
