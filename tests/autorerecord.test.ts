import { beforeEach, expect, mock, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BaseMessage } from '@langchain/core/messages'
import type { ChatResult } from '@langchain/core/outputs'
import type { Book, ProposalCard, StreamEvent } from '../src/shared/types'
import { changedChars } from '../src/shared/diff'
import * as c from '../src/main/content'
import { autoApply, listProposals } from '../src/main/proposals'
import {
  chaptersToRerecord,
  makeDelegateTools,
  RERECORD_MIN,
  rerecordable,
  rerecordEdits,
  runArchivist,
  trackEdits,
  type DelegateEnv,
  type Touched,
} from '../src/main/agent/delegate'
import { isRecorded, recordedText } from '../src/main/agent/ledger'
import { makeProposeTools } from '../src/main/agent/tools'
import { ScriptedModel, callTools, say } from './scripted-model'

let book: Book
let libRoot: string
const put = (rel: string, text: string) => writeFileSync(join(book.dir, rel), text)
const read = (rel: string) => readFileSync(join(book.dir, rel), 'utf8')
const CH1 = '正文/第01卷/0001-头天上工.md'
const CH2 = '正文/第01卷/0002-欠债.md'
const CH3 = '正文/第01卷/0003-欠条.md'
const CARD = '设定/角色/祝余.md'
const STATE2 = '- 第 2 章后：欠老秦三万块'
const FILLER = Array.from({ length: 10 }, (_, i) => `工地上的第${i + 1}件事照旧，水泥一袋一袋往上扛。`).join('\n\n')
const BODY2 = `祝余欠了老秦三万块。\n\n${FILLER}`
const chapterText = (title: string, body: string) => `---\nid: x\ntitle: ${title}\nstatus: 草稿\n---\n\n${body}\n`

beforeEach(() => {
  libRoot = mkdtempSync(join(tmpdir(), 'autorerecord-lib-'))
  const dir = mkdtempSync(join(tmpdir(), 'autorerecord-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  put(c.createChapter(book, '第01卷', '头天上工'), chapterText('头天上工', '祝余进了工地。'))
  put(c.createChapter(book, '第01卷', '欠债'), chapterText('欠债', BODY2))
  put(c.createChapter(book, '第01卷', '欠条'), chapterText('欠条', '他把三万块的欠条压在枕头底下。'))
  put(c.createOutline(book, 2), '---\nchapter: 2\n---\n## 这章推到哪\n- 祝余欠下老秦的钱\n')
  put(c.createEntry(book, '角色', '祝余'), `---\nname: 祝余\n---\n## 想要\n还清债\n\n## 当前状态\n${STATE2}\n`)
})

const envOf = (
  llm: ScriptedModel,
  opts: { auto?: boolean; cards?: ProposalCard[]; progress?: string[]; held?: boolean } = {},
): DelegateEnv => ({
  book,
  llm,
  protocol: 'openai',
  threadId: 't1',
  libraryRoot: libRoot,
  auto: opts.auto ?? true,
  onCard: (card) => {
    opts.cards?.push(card)
    if (opts.held && card.path.startsWith('正文/')) return { applied: false, why: '和参考书撞句，等作者审' }
    return (opts.auto ?? true) ? autoApply(book, card.id) : undefined
  },
  onProgress: (t) => opts.progress?.push(t),
})
const record = (n: number) => runArchivist(envOf(new ScriptedModel([say('没有要改的。')])), n)
const writeTool = (env: DelegateEnv) => makeDelegateTools(() => env).find((t) => t.name === 'write_chapter')!
const roleOf = (call: BaseMessage[]) =>
  /^你是(?:网络小说)?《[^》]*》的(写手|记账员|章纲编辑)/.exec(String(call[0].content))?.[1] ?? '主助手'
const order = (llm: ScriptedModel) => llm.calls.map(roleOf).filter((r, i, all) => i === 0 || r !== all[i - 1])

// ── write_chapter 改写已有的章 ──

test('自动模式下改写记过账的章：稿子进了书，同一个工具调用里接着重记这章，回执多一行（带上后面可能对不上的）', async () => {
  await record(2)
  const progress: string[] = []
  const llm = new ScriptedModel([
    say(`祝余欠了老秦五万块，一分没还。\n\n${FILLER}`),
    callTools({
      name: 'propose_edit',
      args: { path: CARD, edits: [{ find: STATE2, replace: '- 第 2 章后：欠老秦五万块' }], rationale: '改成五万' },
    }),
    say('改了祝余的欠款。\n\n后面可能对不上：\n- 第 3 章：「他把三万块的欠条压在枕头底下。」：欠条该是五万'),
  ])
  const r = String(await writeTool(envOf(llm, { progress })).invoke({ chapter: 2, notes: '欠款改成五万' }))
  expect(order(llm)).toEqual(['写手', '记账员'])
  const lines = r.split('\n')
  expect(lines[0]).toStartWith('写手交稿了：第 2 章「欠债」')
  expect(lines[0]).toContain('自动模式：这一稿已经直接应用了')
  expect(lines.slice(1)).toEqual([
    '稿子进了书，记账员接着重记了第 2 章：提了 1 条、自动应用了 1 条。',
    '后面可能对不上（第 3 章的正文记账员不能改，要不要改请作者定）：',
    '- 第 3 章：「他把三万块的欠条压在枕头底下。」：欠条该是五万',
  ])
  // 记账员是照改稿以后重记的规矩来的，只拿到改了的那句
  const input = String(llm.calls[1].at(-1)!.content)
  expect(input).toContain(
    '<这次改了这些 共 1 处>\n- 原：祝余欠了老秦三万块。 → 现：祝余欠了老秦五万块，一分没还。\n</这次改了这些>',
  )
  expect(input).toContain('这是改稿以后重记')
  expect(read(CARD)).toContain('- 第 2 章后：欠老秦五万块')
  expect(isRecorded(book, 2)).toBe(true)
  expect(progress).toContain('稿子进了书，记账员重记第 2 章')
  expect(progress).toContain(`重记第 2 章·记账员提议改 ${CARD}`)
})

test('改写的稿子没进书（被拦下等审）、不是自动模式：都不跑记账员', async () => {
  await record(2)
  const held = new ScriptedModel([say(`祝余欠了老秦五万块。\n\n${FILLER}`)])
  const r = String(await writeTool(envOf(held, { held: true })).invoke({ chapter: 2 }))
  expect(order(held)).toEqual(['写手'])
  expect(r).not.toContain('记账员')
  const manual = new ScriptedModel([say(`祝余欠了老秦五万块。\n\n${FILLER}`)])
  await writeTool(envOf(manual, { auto: false })).invoke({ chapter: 2 })
  expect(order(manual)).toEqual(['写手'])
  expect(listProposals(book, { path: CH2, pending: true }).length).toBe(2)
})

test('没记过账的：写到的最后一章留给交接（不跑），前面的老章照样记；记账员出错不弄丢写手的回执', async () => {
  expect(rerecordable(book, 3)).toBe(false)
  expect(rerecordable(book, 1)).toBe(true)
  const last = new ScriptedModel([say('他把五万块的欠条压在枕头底下。')])
  await writeTool(envOf(last)).invoke({ chapter: 3, notes: '欠条改成五万' })
  expect(order(last)).toEqual(['写手'])

  class Broken extends ScriptedModel {
    async _generate(messages: BaseMessage[]): Promise<ChatResult> {
      if (roleOf(messages) === '记账员') throw new Error('断网了')
      return super._generate(messages)
    }
  }
  put(c.createOutline(book, 1), '---\nchapter: 1\n---\n## 这章推到哪\n- 祝余进工地\n')
  const broken = new Broken([say('祝余进了工地，扛了一下午水泥。')])
  const r = String(await writeTool(envOf(broken)).invoke({ chapter: 1 }))
  expect(r.split('\n')[0]).toStartWith('写手交稿了：第 1 章「头天上工」')
  expect(r.split('\n')[1]).toBe(
    '稿子进了书，可记账员重记第 1 章没跑成（断网了）：人物状态、伏笔还是按改之前记的，要重记就调 update_records。',
  )
  expect(read(CH1)).toContain('扛了一下午水泥')
})

// ── 主助手自己用 propose_edit 改了正文 ──

test('改了几个字：替换按长的那边算一次，加的删的照字数算，空白不算', () => {
  expect(changedChars('祝余欠了老秦三万块。', '祝余欠了老秦五万块。')).toBe(1)
  expect(changedChars('他走了。', '他走了。她也走了。')).toBe(5)
  expect(changedChars('甲乙丙丁。', '甲。')).toBe(3)
  expect(changedChars('一段。\n\n二段。', '一段。\n二段。')).toBe(0)
})

test('记下这一轮主助手自动应用改过的正文（第一次改之前那一版）；没应用的、不是正文的不记', async () => {
  const touched: Touched = new Map()
  const cards: ProposalCard[] = []
  const tools = makeProposeTools(
    book,
    't1',
    trackEdits(
      book,
      (card) => (cards.push(card), card.path === CH3 ? { applied: false, why: '等作者审' } : autoApply(book, card.id)),
      touched,
    ),
    {},
  )
  const edit = tools.find((t) => t.name === 'propose_edit')!
  await edit.invoke({ path: CH2, edits: [{ find: '三万块', replace: '五万块' }], rationale: '改钱数' })
  await edit.invoke({
    path: CH2,
    edits: [{ find: '工地上的第1件事照旧', replace: '工地上的第1件事变了' }],
    rationale: '再改一处',
  })
  await edit.invoke({ path: CH3, edits: [{ find: '三万块', replace: '五万块' }], rationale: '没应用' })
  await edit.invoke({
    path: CARD,
    edits: [{ find: STATE2, replace: '- 第 2 章后：欠老秦五万块' }],
    rationale: '设定卡',
  })
  expect([...touched.keys()]).toEqual([CH2])
  expect(touched.get(CH2)).toBe(BODY2)
  expect(cards.length).toBe(4)
})

test(`一轮跑完挑要重记的章：改了不到 ${RERECORD_MIN} 个字的、这一轮已经记过的、没记过账的最后一章不记`, async () => {
  await record(1)
  await record(2)
  // 这一轮从这以后开始（隔开一点：同一毫秒记的账算这一轮的）
  await Bun.sleep(5)
  const t0 = Date.now()
  const touched: Touched = new Map()
  // 第 2 章：改了一个字（三万→五万），不够
  touched.set(CH2, BODY2)
  put(CH2, chapterText('欠债', BODY2.replace('三万', '五万')))
  // 第 3 章：没记过账、又是最后一章，留给交接
  touched.set(CH3, '他把三万块的欠条压在枕头底下。')
  put(CH3, chapterText('欠条', '他把五万块的欠条压在枕头底下，又在上面压了一块砖，砖是从工地上捡来的。'))
  // 第 1 章：改得多
  touched.set(CH1, '祝余进了工地。')
  put(CH1, chapterText('头天上工', '祝余进了工地，工头把他领到搅拌机跟前，说今天就干这个，干不完不许吃饭。'))
  expect(chaptersToRerecord(book, touched, t0)).toEqual([1])
  put(
    CH2,
    chapterText('欠债', BODY2.replace('三万块。', '五万块，借条上按了手印，利息一个月一分五，月底就得先还上一笔。')),
  )
  expect(chaptersToRerecord(book, touched, t0)).toEqual([1, 2])
  // 这一轮已经记过的（write_chapter 改写完重记了、主助手调了 update_records）不再记
  await record(1)
  expect(chaptersToRerecord(book, touched, t0)).toEqual([2])
})

test('一轮跑完重记：每章一行 update_records，回执写上去；补在回复后面的话带上后面可能对不上的；出错的那章说没重记成，接着记下一章', async () => {
  await record(1)
  await record(2)
  put(CH1, chapterText('头天上工', '祝余进了工地，工头把他领到搅拌机跟前。'))
  put(CH2, chapterText('欠债', BODY2.replace('三万块。', '五万块，借条上按了手印。')))
  class Flaky extends ScriptedModel {
    n = 0
    async _generate(messages: BaseMessage[]): Promise<ChatResult> {
      // 第一章那一回断网
      if (this.n++ === 0) throw new Error('断网了')
      return super._generate(messages)
    }
  }
  const llm = new Flaky([
    say('改了欠款。\n\n后面可能对不上：\n- 第 3 章：「他把三万块的欠条压在枕头底下。」：该是五万'),
  ])
  const shown: { args: string; result?: string }[] = []
  const r = await rerecordEdits(envOf(llm), [1, 2], {
    start: (args) => shown.push({ args }) - 1,
    done: (at, result) => {
      shown[at].result = result
    },
  })
  expect(shown.map((s) => s.args)).toEqual(['第 1 章（改过，重记）', '第 2 章（改过，重记）'])
  expect(shown[0].result).toBe('没重记成：断网了')
  expect(shown[1].result).toStartWith('记账员重记了第 2 章（改过以后），没有要改的。改了欠款。')
  expect(r.note.split('\n')).toEqual([
    '改过的第 1 章没重记成（断网了）：人物状态、伏笔还是按改之前记的，书架上这章标着「改过」，右键能重新记账。',
    '改过的第 2 章，记账员接着重记了：没有要改的。',
    '后面可能对不上（第 3 章的正文记账员不能改，要不要改请作者定）：',
    '- 第 3 章：「他把三万块的欠条压在枕头底下。」：该是五万',
  ])
  expect(isRecorded(book, 1)).toBe(false)
  expect(isRecorded(book, 2)).toBe(true)
  // 作者点了停：往外抛，让这一轮照停了处理
  const ctrl = new AbortController()
  ctrl.abort()
  put(CH2, chapterText('欠债', `${BODY2}\n\n又加了一大段，祝余去码头找老秦商量还钱的事。`))
  await expect(
    rerecordEdits({ ...envOf(new ScriptedModel([])), signal: ctrl.signal }, [2], { start: () => 0, done: () => {} }),
  ).rejects.toThrow()
})

// ── 整轮跑一遍（run.ts）：模型、服务商、对话存取换成假的 ──

test('runChat：自动模式下主助手 propose_edit 改了记过账的章，一轮跑完程序加一行 update_records 重记，卡片和补的话都在这一轮里', async () => {
  await record(2)
  const llm = new ScriptedModel([
    // 主助手：改两处，再说话
    callTools({
      name: 'propose_edit',
      args: {
        path: CH2,
        edits: [{ find: '祝余欠了老秦三万块。', replace: '祝余欠了老秦五万块，借条上按了手印，利息一个月一分五。' }],
        rationale: '改欠款',
      },
    }),
    callTools({
      name: 'propose_edit',
      args: {
        path: CH2,
        edits: [{ find: '工地上的第1件事照旧', replace: '工地上的第1件事变了样' }],
        rationale: '再改一处',
      },
    }),
    say('改好了，欠款改成了五万。'),
    // 一轮跑完：记账员重记第 2 章
    callTools({
      name: 'propose_edit',
      args: { path: CARD, edits: [{ find: STATE2, replace: '- 第 2 章后：欠老秦五万块' }], rationale: '改成五万' },
    }),
    say('改了祝余的欠款。\n\n后面可能对不上：\n- 第 3 章：「他把三万块的欠条压在枕头底下。」：该是五万'),
  ])
  const saved: unknown[] = []
  mock.module('../src/main/store', () => ({
    getProvider: () => ({
      config: {
        id: 'p',
        name: '假的',
        kind: 'local',
        endpoints: { openai: 'http://127.0.0.1:1' },
        preferred: 'openai',
        models: [{ id: 'm', enabled: true }],
      },
      apiKey: '',
    }),
  }))
  mock.module('../src/main/llm/models', () => ({ createChatModel: () => llm, protocolFor: () => 'openai' }))
  mock.module('../src/main/library', () => ({
    getThread: () => null,
    appendMessages: (_b: string, _t: string, m: unknown[]) => saved.push(...m),
    libraryRoot: () => libRoot,
    setThreadSummary: () => {},
  }))
  mock.module('../src/main/settings', () => ({ readSettings: () => ({}) }))
  const { runChat } = await import('../src/main/agent/run')
  await Bun.sleep(5)
  const events: StreamEvent[] = []
  await runChat(
    {
      requestId: 'r1',
      bookId: 'b1',
      threadId: 't1',
      ref: { providerId: 'p', model: 'm' },
      text: '把第 2 章的欠款改成五万',
      auto: true,
    },
    book,
    (e) => events.push(e),
  )

  expect(events.at(-1)?.type).toBe('done')
  const reply = saved.at(-1) as {
    text: string
    tools: { name: string; args: string; result?: string }[]
    proposals: ProposalCard[]
    error?: string
  }
  expect(reply.error).toBeUndefined()
  // 两处改动只重记一次，记账员的卡片也在这一轮
  const rec = reply.tools.filter((t) => t.name === 'update_records')
  expect(rec.map((t) => t.args)).toEqual(['第 2 章（改过，重记）'])
  expect(rec[0].result).toContain('记账员重记了第 2 章（改过以后），提了 1 条：祝余')
  expect(reply.proposals.map((p) => p.path)).toEqual([CH2, CH2, CARD])
  expect(reply.proposals.every((p) => p.applied)).toBe(true)
  // 进度写在那一行上
  expect(
    events.some(
      (e) => e.type === 'tool' && e.trace.name === 'update_records' && !!e.trace.progress?.startsWith('记账员'),
    ),
  ).toBe(true)
  // 补在回复后面：重记了什么、后面可能对不上的
  expect(reply.text).toStartWith('改好了，欠款改成了五万。')
  expect(reply.text).toEndWith(
    '\n\n改过的第 2 章，记账员接着重记了：提了 1 条、自动应用了 1 条。\n后面可能对不上（第 3 章的正文记账员不能改，要不要改请作者定）：\n- 第 3 章：「他把三万块的欠条压在枕头底下。」：该是五万',
  )
  expect(read(CARD)).toContain('- 第 2 章后：欠老秦五万块')
  expect(recordedText(book, 2)).toContain('五万块，借条上按了手印，利息一个月一分五')
  mock.restore()
})
