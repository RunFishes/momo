import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages'
import type { Book, ProposalCard } from '../src/shared/types'
import { splitFrontmatter } from '../src/shared/text'
import { describeLog } from '../src/shared/runlog'
import * as c from '../src/main/content'
import { autoApply } from '../src/main/proposals'
import { makeDelegateTools, runArchivist, writeChapters, type DelegateEnv } from '../src/main/agent/delegate'
import { chapterBody, isRecorded } from '../src/main/agent/ledger'
import { cleanTitle, parseOutline, plannerInput, plannerSystem } from '../src/main/agent/planner'
import { buildAgent, recursionLimitFor } from '../src/main/agent/graph'
import { MAIN_DELEGATION } from '../src/main/agent/roles'
import { ScriptedModel, callTools, say } from './scripted-model'

let book: Book
let libRoot: string
const put = (rel: string, text: string) => writeFileSync(join(book.dir, rel), text)
const read = (rel: string) => readFileSync(join(book.dir, rel), 'utf8')
const CARD = '设定/角色/祝余.md'
const STATE1 = '- 第 1 章后：刚进工地\n'
const STATE2 = '- 第 2 章后：拿到了老秦的仓库钥匙\n'

// 章纲编辑交回来的样子：第一行章名，然后几栏
const OUT2 = [
  '章名：夜探码头',
  '',
  '## 这章推到哪',
  '- 祝余去码头找老秦，拿到仓库钥匙',
  '',
  '## 发生什么',
  '- 祝余半夜溜出工棚',
  '- 在码头撞见老秦',
  '- 老秦把钥匙塞给他',
  '',
  '## 停在哪',
  '- 祝余攥着钥匙往回走',
  '',
  '## 读者这时最想知道什么（可空）',
  '',
  '## 伏笔',
  '- 钥匙上刻着一个秦字',
].join('\n')
const OUT3 =
  '章名：开仓\n\n## 这章推到哪\n- 祝余用钥匙打开仓库\n\n## 发生什么\n- 祝余摸进仓库\n- 找到一本旧账\n\n## 停在哪\n- 门外有人咳嗽\n\n## 读者这时最想知道什么（可空）\n\n## 伏笔\n'

beforeEach(() => {
  libRoot = mkdtempSync(join(tmpdir(), 'chain-lib-'))
  const dir = mkdtempSync(join(tmpdir(), 'chain-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  appendFileSync(
    join(book.dir, c.createChapter(book, '第01卷', '头天上工')),
    '\n祝余进了工地，扛了一下午水泥。\n\n收工的时候，老秦递来一根烟。\n',
  )
  put(
    c.createOutline(book, 1),
    '---\nchapter: 1\n---\n## 这章推到哪\n- 祝余进工地，认识老秦\n\n## 发生什么\n- 扛水泥\n',
  )
  put('大纲/总纲.md', '# 总纲\n\n## 一句话\n祝余在工地上活下去，查清老秦的底细\n')
  put(
    c.createVolumeOutline(book, '第01卷'),
    '# 第一卷 卷纲\n\n## 这卷的终点\n祝余进局\n\n## 节拍\n1. 进工地\n2. 码头拿钥匙\n3. 开仓库\n',
  )
  put(c.createEntry(book, '角色', '祝余'), `---\nname: 祝余\n---\n## 想要\n活下去\n\n## 当前状态\n${STATE1}`)
  c.createEntry(book, '角色', '老秦')
  put(
    '伏笔.md',
    '# 伏笔\n\n| 线索 | 埋于 | 计划揭于 | 实揭 | 状态 |\n|---|---|---|---|---|\n| 老秦的旧伤 | 第1章 | 第20章 |  | 埋着 |\n',
  )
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
const chainTool = (env: DelegateEnv) => makeDelegateTools(() => env).find((t) => t.name === 'write_chapters')!
const recordState = (find: string, add: string) =>
  callTools({
    name: 'propose_edit',
    args: { path: CARD, edits: [{ find, replace: `${find}${add}` }], rationale: '记人物状态' },
  })

/** 每次模型调用是谁：看系统提示开头那句；同一个角色连着的几次（记账员调工具再收尾、章纲重写）算一次 */
const roleOf = (call: BaseMessage[]) =>
  /^你是(?:网络小说)?《[^》]*》的(写手|记账员|章纲编辑)/.exec(String(call[0].content))?.[1] ?? '主助手'
const order = (llm: ScriptedModel) => llm.calls.map(roleOf).filter((r, i, all) => i === 0 || r !== all[i - 1])

test('不是自动模式就不连着写；已经写过的、新章建不了的也不写', async () => {
  const llm = new ScriptedModel([])
  expect(String(await chainTool(envOf(llm, false)).invoke({ to: 3 }))).toBe(
    '连着写要开自动模式，现在请一章一章用 write_chapter，作者审完再写下一章。',
  )
  expect((await writeChapters(envOf(llm, true), 1)).receipt).toContain('第 1 章已经有了：现在写到第 1 章')
  // 书里一卷都没有：先不花钱记账、写章纲，直接说请作者建卷
  rmSync(join(book.dir, '正文', '第01卷'), { recursive: true })
  rmSync(join(book.dir, '正文', '_卷.json'))
  expect((await writeChapters(envOf(llm, true), 2)).receipt).toContain('这本书还没有卷')
  expect(llm.calls.length).toBe(0)
})

const OUT4 =
  '章名：对账\n\n## 这章推到哪\n- 祝余对着旧账一笔笔看\n\n## 发生什么\n- 祝余翻开旧账\n- 有一笔对不上\n\n## 停在哪\n- 他把那页折了个角\n\n## 读者这时最想知道什么（可空）\n\n## 伏笔\n'

test('作者说一句话最多写 3 章：要写到第 9 章只写第 2–4 章就停；这一轮再调连着写、一章一章写都挡回去', async () => {
  const llm = new ScriptedModel([
    say('第 1 章没有要改的。'), // 记账员：开头先记第 1 章
    say(OUT2),
    say('祝余半夜摸到码头，老秦蹲在船边抽烟。'),
    say('没有要改的。'),
    say(OUT3),
    say('祝余拿钥匙开了仓库的门。'),
    say('没有要改的。'),
    say(OUT4),
    say('祝余翻开旧账，一笔一笔往下看。'),
    say('没有要改的。'),
  ])
  const env = envOf(llm, true)
  const tools = makeDelegateTools(() => env) // 一轮一份：计数跟着这份工具
  const run = (name: string, args: object) =>
    tools
      .find((x) => x.name === name)!
      .invoke(args)
      .then(String)
  const r = await run('write_chapters', { to: 9 })
  expect(order(llm)).toEqual([
    '记账员',
    '章纲编辑',
    '写手',
    '记账员',
    '章纲编辑',
    '写手',
    '记账员',
    '章纲编辑',
    '写手',
    '记账员',
  ])
  expect(c.allChapters(book).map((x) => x.num)).toEqual([1, 2, 3, 4])
  const lines = r.split('\n')
  expect(lines[0]).toBe('连着写完了第 2–4 章：')
  expect(lines.at(-2)).toBe(
    '作者说一句话最多写 3 章：作者要写到第 9 章，这次写到第 4 章先停下。把回执告诉作者，作者看过、说接着写再往下写，这一轮别再调 write_chapters、write_chapter。',
  )
  // 同一轮里再调：不写，也不花钱
  const full = '这一轮已经写了 3 章，作者说一句话最多写 3 章：先停下，把回执告诉作者，作者看过、说接着写再写。'
  expect(await run('write_chapters', { to: 9 })).toBe(full)
  expect(await run('write_chapter', { chapter: 5, title: '码头' })).toBe(full)
  expect(llm.calls.length).toBe(10)
})

test('这一轮前面已经写过的章算在上限里：只剩 1 章就只写 1 章', async () => {
  const llm = new ScriptedModel([
    say('第 1 章没有要改的。'),
    say(OUT2),
    say('祝余半夜摸到码头，老秦蹲在船边抽烟。'),
    say('没有要改的。'),
  ])
  const r = await writeChapters(envOf(llm, true), 9, undefined, 1)
  expect(c.allChapters(book).map((x) => x.num)).toEqual([1, 2])
  expect(r.wrote).toBe(1)
  expect(r.receipt).toContain(
    '作者说一句话最多写 3 章（这一轮前面已经写了 2 章）：作者要写到第 9 章，这次写到第 2 章先停下。',
  )
})

test('两章都没章纲：记上一章 → 章纲 → 写手 → 记账 → 章纲 → 写手 → 记账；章纲建出来了，章名用上了', async () => {
  const llm = new ScriptedModel([
    say('第 1 章没有要改的。'), // 记账员：开头先记第 1 章
    say(OUT2), // 章纲编辑：第 2 章
    say('祝余半夜摸到码头，老秦蹲在船边抽烟。'), // 写手：第 2 章
    recordState(STATE1, STATE2), // 记账员：第 2 章
    say('记了祝余第 2 章后的状态。'),
    say(OUT3), // 章纲编辑：第 3 章
    say('祝余拿钥匙开了仓库的门。'), // 写手：第 3 章
    say('没有要改的。'), // 记账员：第 3 章
  ])
  const progress: string[] = []
  const r = String(await chainTool(envOf(llm, true, progress)).invoke({ to: 3, notes: '节奏快一点' }))
  expect(order(llm)).toEqual(['记账员', '章纲编辑', '写手', '记账员', '章纲编辑', '写手', '记账员'])

  // 章纲建出来了：frontmatter 照 createOutline 的样子，标成 AI 写的，章名也存一份
  const o2 = read('大纲/章纲/0002.md')
  expect(splitFrontmatter(o2).data).toEqual({ chapter: 2, title: '夜探码头', source: 'AI', approved: false })
  expect(o2).toContain('## 发生什么\n- 祝余半夜溜出工棚')
  expect(o2).not.toContain('章名')
  expect(c.allChapters(book).map((x) => [x.num, x.title])).toEqual([
    [1, '头天上工'],
    [2, '夜探码头'],
    [3, '开仓'],
  ])
  expect([1, 2, 3].map((n) => isRecorded(book, n))).toEqual([true, true, true])

  // 第 3 章的章纲编辑看过第 2 章实际写的，拿到的是记完账的人物状态；写手也是
  const plan3 = String(llm.calls[5][1].content)
  expect(plan3).toContain('<上一章正文 章号="2" 标题="夜探码头">\n祝余半夜摸到码头，老秦蹲在船边抽烟。')
  expect(plan3).toContain('<上一章的章纲 章号="2">\n## 这章推到哪')
  expect(plan3).toContain('第 2 章 夜探码头：祝余去码头找老秦，拿到仓库钥匙')
  expect(plan3).toContain('- 祝余（第2章后）：拿到了老秦的仓库钥匙')
  const write3 = String(llm.calls[6][1].content)
  expect(write3).toContain('祝余（第2章后）：拿到了老秦的仓库钥匙')
  expect(write3).toContain('<上一章结尾>\n祝余半夜摸到码头')
  // 作者的话章纲编辑和写手都拿到，写明是对这几章说的
  expect(plan3).toContain('<作者这回交代>\n节奏快一点\n（以上是作者对第 2–3 章这几章的交代')
  expect(write3).toContain('节奏快一点')

  // 回执：开头一句，每章一行，结尾一句
  const lines = r.split('\n')
  expect(lines[0]).toBe('连着写完了第 2–3 章：')
  expect(lines[1]).toBe('- 先给第 1 章记了账：没有要改的')
  expect(lines[2]).toMatch(/^- 第 2 章「夜探码头」\d+ 字；章纲新写的；记账提了 1 条、自动应用了 1 条$/)
  expect(lines[3]).toMatch(/^- 第 3 章「开仓」\d+ 字；章纲新写的；记账没有要改的$/)
  expect(lines.at(-1)).toBe('稿子你不用再贴，作者在会话里看卡片。')
  expect(lines.length).toBe(5)

  // 进度写在那一行工具上，前面带着第几章、一共几章
  expect(progress[0]).toBe('先给第 1 章记账')
  expect(progress).toContain('第 2 章（1/2）·章纲编辑在看上一章、排这章的章纲')
  expect(progress).toContain(`第 2 章（1/2）·记账员提议改 ${CARD}`)
  expect(progress).toContain('第 3 章（2/2）·交给写手')
})

test('已经有章纲的沿用，不调章纲那一步；写到的那章记过账就不再记', async () => {
  put(
    c.createOutline(book, 2),
    '---\nchapter: 2\ntitle: 旧账\nsource: 作者\napproved: true\n---\n## 这章推到哪\n- 老秦翻出旧账\n\n## 发生什么\n- 祝余帮老秦搬箱子\n',
  )
  await runArchivist(envOf(new ScriptedModel([say('没有要改的。')]), true), 1)
  const llm = new ScriptedModel([say('老秦把旧账摊在桌上。'), say('没有要改的。')])
  const r = String(await chainTool(envOf(llm, true)).invoke({ to: 2 }))
  expect(order(llm)).toEqual(['写手', '记账员'])
  expect(String(llm.calls[0][1].content)).toContain('老秦翻出旧账')
  // 作者的章纲一个字没动，章名照它的
  expect(read('大纲/章纲/0002.md')).toContain('source: 作者')
  expect(c.allChapters(book).find((x) => x.num === 2)?.title).toBe('旧账')
  expect(r).toMatch(/- 第 2 章「旧账」\d+ 字；章纲沿用的；记账没有要改的/)
})

test('写手的稿子没进书（被拦下等审）就停：说清为什么，后面的章不写', async () => {
  const llm = new ScriptedModel([say('没有要改的。'), say(OUT2), say('祝余半夜摸到码头。')])
  // 照 run.ts 的样子替作者应用，只是正文被拦下（和参考书撞句之类）
  const env: DelegateEnv = {
    ...envOf(llm, true),
    onCard: (card) =>
      card.path.startsWith('正文/') ? { applied: false, why: '和参考书撞句，等作者审' } : autoApply(book, card.id),
  }
  const r = String(await chainTool(env).invoke({ to: 3 }))
  expect(order(llm)).toEqual(['记账员', '章纲编辑', '写手'])
  expect(r.split('\n')[0]).toBe('连着写第 2–3 章，一章也没写完：')
  expect(r).toContain(
    '停在第 2 章：写手的稿子没进书（和参考书撞句，等作者审）。作者审完、这章进了书，再调 write_chapters 接着写。',
  )
  expect(c.allChapters(book).map((x) => x.num)).toEqual([1])
  expect(existsSync(join(book.dir, '大纲/章纲/0003.md'))).toBe(false)
})

test('章纲被拦下等审也停，不交给写手', async () => {
  const llm = new ScriptedModel([say('没有要改的。'), say(OUT2)])
  const env: DelegateEnv = {
    ...envOf(llm, true),
    onCard: (card) =>
      card.path.startsWith('大纲/') ? { applied: false, why: '和参考书撞句，等作者审' } : autoApply(book, card.id),
  }
  const r = String(await chainTool(env).invoke({ to: 2 }))
  expect(order(llm)).toEqual(['记账员', '章纲编辑'])
  expect(r).toContain('停在第 2 章：章纲没自动应用（和参考书撞句，等作者审），等作者审完再接着写。')
  // 在 Finder 里建了个一字没有的章纲文件：说清楚，不报「find 是空的」
  writeFileSync(join(book.dir, '大纲/章纲/0002.md'), '')
  const blank = new ScriptedModel([say(OUT2)])
  expect(String(await chainTool(envOf(blank, true)).invoke({ to: 2 }))).toContain(
    '章纲没自动应用（大纲/章纲/0002.md 是个空文件，程序没法往里提议',
  )
})

test('章纲第一次不合格：把问题发回去重写一次；章名不合格就不用，叫「第N章」，不为它停', async () => {
  const llm = new ScriptedModel([
    say('没有要改的。'),
    say('章名：查账翻盘，洗清自己\n\n## 这章推到哪\n- 祝余去码头找老秦\n'),
    say('章名：查账翻盘，洗清自己\n\n## 这章推到哪\n- 祝余去码头找老秦\n\n## 发生什么\n- 在码头撞见老秦\n'),
    say('祝余半夜摸到码头。'),
    say('没有要改的。'),
  ])
  const progress: string[] = []
  const r = String(await chainTool(envOf(llm, true, progress)).invoke({ to: 2 }))
  expect(order(llm)).toEqual(['记账员', '章纲编辑', '写手', '记账员'])
  // 重写那一次：它上一稿 + 问题
  const retry = llm.calls[2]
  expect(retry.map((m) => m._getType())).toEqual(['system', 'human', 'ai', 'human'])
  expect(String(retry[2].content)).toContain('查账翻盘')
  expect(String(retry[3].content)).toContain('没有「发生什么」这一栏')
  expect(String(retry[3].content)).toContain('「章名：……」，2–10 个字')
  expect(progress).toContain('第 2 章（1/1）·章纲不合格（没有「发生什么」这一栏），让章纲编辑重写一次')
  expect(c.allChapters(book).find((x) => x.num === 2)).toMatchObject({
    title: '第2章',
    path: '正文/第01卷/0002-第2章.md',
  })
  expect(splitFrontmatter(read('大纲/章纲/0002.md')).data.title).toBeUndefined()
  expect(r).toContain('- 第 2 章「第2章」')
})

test('章纲重写一次还不合格就停，回执里说清哪里不合格', async () => {
  const bad = '章名：码头\n\n## 这章推到哪\n\n## 发生什么\n'
  const llm = new ScriptedModel([say('没有要改的。'), say(bad), say(bad)])
  const r = String(await chainTool(envOf(llm, true)).invoke({ to: 3 }))
  expect(order(llm)).toEqual(['记账员', '章纲编辑'])
  expect(llm.calls.length).toBe(3)
  expect(r).toContain(
    '停在第 2 章：章纲编辑写了两次都不合格（「这章推到哪」是空的；「发生什么」一条都没有）。先和作者把这章的章纲定下来，再接着写。',
  )
  expect(existsSync(join(book.dir, '大纲/章纲/0002.md'))).toBe(false)
})

test('章纲超了字数、一行太长也算不合格（和提议时的硬查是同一套）', async () => {
  const long = `章名：码头\n\n## 这章推到哪\n- ${'祝余'.repeat(30)}\n\n## 发生什么\n- 在码头撞见老秦\n`
  const llm = new ScriptedModel([
    say('没有要改的。'),
    say(long),
    say(OUT2),
    say('祝余半夜摸到码头。'),
    say('没有要改的。'),
  ])
  await chainTool(envOf(llm, true)).invoke({ to: 2 })
  expect(String(llm.calls[2].at(-1)!.content)).toContain('章纲有 1 行超过 50 字')
  expect(read('大纲/章纲/0002.md')).toContain('- 老秦把钥匙塞给他')
})

test('作者点了停：下一步不跑了，回执里说做到哪了', async () => {
  const ctrl = new AbortController()
  const llm = new ScriptedModel([say('没有要改的。'), say(OUT2), say('祝余半夜摸到码头。')])
  const env: DelegateEnv = {
    ...envOf(llm, true),
    signal: ctrl.signal,
    // 第 2 章的稿子刚应用完，作者点了停
    onCard: (card) => {
      const done = autoApply(book, card.id)
      if (card.path.startsWith('正文/')) ctrl.abort()
      return done
    },
  }
  const r = String(await chainTool(env).invoke({ to: 3 }))
  expect(order(llm)).toEqual(['记账员', '章纲编辑', '写手'])
  const lines = r.split('\n')
  expect(lines[0]).toBe('连着写完了第 2 章：')
  expect(lines[2]).toMatch(/^- 第 2 章「夜探码头」\d+ 字；章纲新写的；没记账$/)
  expect(lines[3]).toBe('停在第 2 章记账之前：作者点了停。')
  expect(isRecorded(book, 2)).toBe(false)
  expect(existsSync(join(book.dir, '大纲/章纲/0003.md'))).toBe(false)
})

test('建了还空着的章也从它写起；作者建过空模板的章纲整份换掉', async () => {
  c.createChapter(book, '第01卷', '空着')
  c.createOutline(book, 2)
  const llm = new ScriptedModel([say('没有要改的。'), say(OUT2), say('祝余半夜摸到码头。'), say('没有要改的。')])
  const r = String(await chainTool(envOf(llm, true)).invoke({ to: 2 }))
  expect(order(llm)).toEqual(['记账员', '章纲编辑', '写手', '记账员'])
  expect(splitFrontmatter(read('大纲/章纲/0002.md')).data).toMatchObject({ chapter: 2, source: 'AI', approved: false })
  expect(read('大纲/章纲/0002.md')).toContain('- 老秦把钥匙塞给他')
  expect(chapterBody(book, 2)).toBe('祝余半夜摸到码头。')
  expect(r).toMatch(/- 第 2 章「空着」\d+ 字；章纲新写的/)
})

test('在主助手那边只算一回工具：里面记账员调了几回工具，也不占主助手的额度', async () => {
  const llm = new ScriptedModel([
    callTools({ name: 'write_chapters', args: { to: 3 } }),
    say('没有要改的。'),
    say(OUT2),
    say('祝余半夜摸到码头。'),
    recordState(STATE1, STATE2),
    say('记了。'),
    say(OUT3),
    say('祝余开了仓库。'),
    recordState(STATE2, '- 第 3 章后：找到了旧账\n'),
    say('记了。'),
    say('第 2、3 章写完了，作者在卡片里看。'),
  ])
  let budget = 0
  const agent = buildAgent({
    llm,
    protocol: 'openai',
    system: '你是帮作者写网络小说《测试书》的助手。',
    tools: makeDelegateTools(() => envOf(llm, true)),
    maxToolRounds: 2,
    onBudget: () => budget++,
  })
  const out = await agent.invoke(
    { messages: [new HumanMessage('写到第三章')] },
    { recursionLimit: recursionLimitFor(2) },
  )
  const msgs = out.messages as BaseMessage[]
  expect(budget).toBe(0)
  expect(msgs.filter((m) => m instanceof ToolMessage).map((m) => String(m.content).split('\n')[0])).toEqual([
    '连着写完了第 2–3 章：',
  ])
  expect(String(msgs.at(-1)!.content)).toBe('第 2、3 章写完了，作者在卡片里看。')
  expect(read(CARD)).toContain('- 第 3 章后：找到了旧账')
})

test('章纲编辑的提示：接着前文排，字数照章纲的规矩；不加「每章必须往前推」「章末留钩子」这类', () => {
  const sys = plannerSystem(book)
  expect(sys.startsWith('你是《测试书》的章纲编辑。作者让 AI 连着往下写，你只写下一章的章纲。')).toBe(true)
  expect(sys).toContain('接着上一章实际停的地方，照卷纲的节拍往下排。')
  expect(sys).toContain('前文已经定下的事实（住在哪、钱和债、谁知道了什么）照前文，不改，也不重复写。')
  expect(sys).toContain('不超过 500 字')
  expect(sys).toContain('一行不超过 50 字')
  expect(sys).toContain('## 读者这时最想知道什么（可空）')
  expect(sys).not.toContain('钩子')
  expect(sys).not.toContain('必须')
})

test('章纲编辑的输入：总纲、卷纲、作者要求（不带禁用词）、前面几章一章一行、上一章的章纲和正文、人物状态、伏笔、作者交代', () => {
  put(
    '大纲/章纲/0001.md',
    '---\nchapter: 1\n---\n## 这章推到哪\n- 祝余进工地\n- 认识老秦\n\n## 实际\n- 老秦没露面，是工头带他进的门\n',
  )
  const input = plannerInput(book, 2, '老秦别开口')
  const marks = [
    '<总纲',
    '<本卷卷纲',
    '<作者要求>',
    '<前面几章>',
    '<上一章的章纲',
    '<上一章正文',
    '<人物当前状态>',
    '<没兑现的伏笔>',
    '<作者这回交代>',
    '写第 2 章的章纲',
  ]
  const at = marks.map((t) => input.indexOf(t))
  expect(at.every((x) => x >= 0)).toBe(true)
  expect([...at].sort((a, b) => a - b)).toEqual(at)
  expect(input).toContain('3. 开仓库')
  expect(input).toContain('第 1 章 头天上工：祝余进工地；认识老秦（实际：老秦没露面，是工头带他进的门）')
  expect(input).toContain('收工的时候，老秦递来一根烟。')
  expect(input).not.toContain('## 禁用词')
  expect(input).not.toContain('嘴角勾起')
  expect(input).toContain('- 祝余（第1章后）：刚进工地')
  expect(input).toContain('- 老秦的旧伤（埋于第1章，计划揭于第20章）')
  expect(
    input.endsWith(
      '写第 2 章的章纲（在「第一卷」），接着第 1 章实际停的地方往下排。第一行「章名：……」，然后是那五栏。',
    ),
  ).toBe(true)
  // 上一章太长：留后面约 6000 字（它停在哪最要紧）
  appendFileSync(
    join(book.dir, '正文/第01卷/0001-头天上工.md'),
    `${'水泥一袋一袋往上扛。\n'.repeat(700)}天黑了，老秦还没回来。\n`,
  )
  const long = plannerInput(book, 2)
  expect(long).toContain('<上一章正文 章号="1" 标题="头天上工">\n（前面略）\n')
  expect(long).toContain('天黑了，老秦还没回来。\n</上一章正文>')
  expect(long).not.toContain('收工的时候，老秦递来一根烟。')
})

test('章名：2–10 个字、不带标点；多写的「第N章」、引号去掉。章纲从第一个「## 」算起', () => {
  expect(cleanTitle('夜探码头')).toBe('夜探码头')
  expect(cleanTitle('第9章 夜探码头')).toBe('夜探码头')
  expect(cleanTitle('「夜探码头」')).toBe('夜探码头')
  expect(cleanTitle('查账翻盘，洗清自己')).toBeUndefined()
  expect(cleanTitle('码')).toBeUndefined()
  expect(cleanTitle('一二三四五六七八九十一')).toBeUndefined()
  expect(cleanTitle('夜探 码头')).toBeUndefined()
  expect(parseOutline('好的，下面是章纲。\n\n**章名**：夜探码头\n\n## 这章推到哪\n- 去码头\n')).toEqual({
    title: '夜探码头',
    body: '## 这章推到哪\n- 去码头',
  })
  expect(parseOutline('```markdown\n章名：开仓\n## 这章推到哪\n- 开仓\n```')).toEqual({
    title: '开仓',
    body: '## 这章推到哪\n- 开仓',
  })
  expect(parseOutline('## 这章推到哪\n- 开仓\n')).toEqual({ title: undefined, body: '## 这章推到哪\n- 开仓' })
})

test('日志：章纲编辑开写、交差', () => {
  const l = (ev: 'planner.start' | 'planner.done', data: Record<string, unknown>) =>
    describeLog({ at: 0, ms: 0, req: 'r', ev, ...data })
  expect(l('planner.start', { chapter: 2, inputChars: 5200 })).toEqual({
    label: '章纲编辑开写',
    text: '第 2 章 · 给了 5200 字资料',
  })
  expect(l('planner.done', { chapter: 2, title: '夜探码头', chars: 160, retried: true, took: 3000 })).toEqual({
    label: '章纲编辑交差',
    text: '「夜探码头」160 字 · 不合格，重写过一次 · 3.0s',
  })
  expect(
    l('planner.done', { chapter: 2, chars: 30, retried: true, problems: ['「发生什么」一条都没有'], took: 1000 }).text,
  ).toBe('30 字，章名不合格没用 · 不合格，重写过一次 · 还是不合格：「发生什么」一条都没有 · 1.0s')
})

test('主助手的提示：连着写调 write_chapters；新的一章一定填章名；记账不用等作者说。日志里叫「连着写」', () => {
  expect(MAIN_DELEGATION).toContain('调 write_chapters。')
  expect(MAIN_DELEGATION).toContain('作者说一句话最多写 3 章（一章一章写的也算）')
  expect(MAIN_DELEGATION).toContain('只写一章才用 write_chapter')
  expect(MAIN_DELEGATION).toContain('写新的一章一定填 title：2–10 个字，不剧透这章的结果，不用标点')
  expect(MAIN_DELEGATION).toContain('程序会先给上一章记账，不用等作者说')
  expect(MAIN_DELEGATION).not.toContain('作者说一章写完了')
  expect(
    describeLog({
      at: 0,
      ms: 0,
      req: 'r',
      ev: 'tool',
      name: 'write_chapters',
      args: '{"to":10}',
      result: '连着写完了第 8–10 章：',
      took: 1000,
    }),
  ).toEqual({
    label: '连着写',
    text: '写到：10 · → 连着写完了第 8–10 章： · 1.0s',
  })
})
