import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Book, ProposalCard } from '../src/shared/types'
import * as c from '../src/main/content'
import { applyProposal, listProposals, proposeNewFile, reviewProposal } from '../src/main/proposals'
import { cleanDraft, runArchivist, runWriter, type DelegateEnv } from '../src/main/agent/delegate'
import { writerSystem } from '../src/main/agent/roles'
import { ScriptedModel, callTools, say } from './scripted-model'

let book: Book
let libRoot: string
const put = (rel: string, text: string) => writeFileSync(join(book.dir, rel), text)
const CH2 = '正文/第01卷/0002-夜里发作.md'

beforeEach(() => {
  libRoot = mkdtempSync(join(tmpdir(), 'studio-lib-'))
  const dir = mkdtempSync(join(tmpdir(), 'studio-delegate-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  appendFileSync(join(book.dir, c.createChapter(book, '第01卷', '头天上工')), '\n祝余进了工地。\n')
  c.createChapter(book, '第01卷', '夜里发作')
  put(c.createOutline(book, 2), '---\nchapter: 2\n---\n## 这章推到哪\n- 祝余夜里发作，老秦撞见\n')
  put(
    c.createEntry(book, '角色', '祝余'),
    '---\nname: 祝余\n---\n## 想要\n活下去\n\n## 当前状态\n- 第 1 章后：刚进工地\n',
  )
})

const envOf = (llm: ScriptedModel, cards: ProposalCard[] = [], progress: string[] = []): DelegateEnv => ({
  book,
  llm,
  protocol: 'openai',
  threadId: 't1',
  onCard: (card) => cards.push(card),
  onProgress: (t) => progress.push(t),
  libraryRoot: libRoot,
})

test('写手的系统提示：带作者要求，但不带禁用词那一节', () => {
  const sys = writerSystem(book)
  expect(sys).toContain('写手')
  expect(sys).toContain('## 长期要求')
  expect(sys).not.toContain('## 禁用词')
  expect(sys).not.toContain('嘴角勾起')
  expect(sys).toContain('底牌里的真相在揭开之前一个字都不能说破')
})

test('写手：只拿写作包、不看会话；交上来的是整章正文提议，去掉多写的标题，禁用词写进回执', async () => {
  const llm = new ScriptedModel([say('第2章 夜里发作\n\n半夜，祝余疼醒了，嘴角勾起。老秦站在门口没说话。')])
  const cards: ProposalCard[] = []
  const r = await runWriter(envOf(llm, cards), 2, '老秦别开口')
  // 输入只有两条：写手的系统提示 + 写作包
  expect(llm.calls.length).toBe(1)
  expect(llm.calls[0].length).toBe(2)
  const brief = String(llm.calls[0][1].content)
  expect(brief).toContain('<这章的章纲')
  expect(brief).toContain('<作者这回交代>\n老秦别开口')
  expect(r.receipt).toContain('写手交稿了')
  expect(r.receipt).toContain('嘴角勾起')
  expect(r.context).toContain('章纲')
  // 提议：整章正文，frontmatter 不动
  expect(cards.length).toBe(1)
  const [p] = listProposals(book, { path: CH2, pending: true })
  expect(p.recompute).toEqual({ type: 'body', body: '半夜，祝余疼醒了，嘴角勾起。老秦站在门口没说话。' })
  expect(p.newText.startsWith('---\n')).toBe(true)
  expect(p.newText.endsWith('老秦站在门口没说话。\n')).toBe(true)
  expect(p.rationale).toContain('有禁用词：嘴角勾起')
  // 作者在写手写的时候又改了这章：审阅时在新原文上重算，不冲突
  appendFileSync(join(book.dir, CH2), '作者自己先写了一句。\n')
  const review = reviewProposal(book, p.id)
  expect(review.conflicts).toEqual([])
  expect(review.proposed.endsWith('老秦站在门口没说话。\n')).toBe(true)
  expect(review.proposed).not.toContain('作者自己先写了一句')
})

test('写手：超了单章上限让它压一次；没章纲又没交代的不写', async () => {
  writeFileSync(
    join(book.dir, 'book.json'),
    JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1, chapterWords: { max: 12 } }),
  )
  const short: Book = { ...book, chapterWords: { max: 12 } }
  const llm = new ScriptedModel([say('祝余半夜疼醒了，一直疼到天亮，老秦一直守着。'), say('祝余半夜疼醒了。')])
  const progress: string[] = []
  const r = await runWriter({ ...envOf(llm, [], progress), book: short }, 2)
  expect(llm.calls.length).toBe(2)
  expect(String(llm.calls[1].at(-1)!.content)).toContain('超过单章上限 12')
  expect(progress.some((t) => t.includes('压一压'))).toBe(true)
  expect(r.receipt).toContain('写手交稿了')

  const none = await runWriter(envOf(new ScriptedModel([])), 1)
  expect(none.receipt).toContain('还没有章纲')
})

test('这章还没建：写手照章纲写，交一条「新建第 3 章」的提议；接受了章节就建好、正文也填好', async () => {
  put(c.createOutline(book, 3), '---\nchapter: 3\n---\n## 这章推到哪\n- 老秦翻出账本\n')
  const llm = new ScriptedModel([say('老秦把账本摊在桌上。')])
  const cards: ProposalCard[] = []
  const r = await runWriter(envOf(llm, cards), 3, undefined, '第3章 老秦的账本')
  const path = '正文/第01卷/0003-老秦的账本.md'
  expect(String(llm.calls[0][1].content)).toContain('老秦翻出账本')
  expect(r.receipt).toContain('新建第 3 章')
  expect(cards.map((x) => [x.kind, x.path])).toEqual([['new', path]])
  const [p] = listProposals(book, { path, pending: true })
  const review = reviewProposal(book, p.id)
  applyProposal(book, p.id, review.proposed, review.currentHash, { accepted: 1, rejected: 0, edited: 0, reasons: [] })
  // 和在左边点 + 建的一样：章号、标题、状态
  expect(c.readTree(book).volumes[0].chapters.find((x) => x.num === 3)).toMatchObject({
    path,
    title: '老秦的账本',
    status: '草稿',
  })
  expect(readFileSync(join(book.dir, path), 'utf8')).toMatch(
    /^---\nid: .+\ntitle: 老秦的账本\nstatus: 草稿\n---\n\n老秦把账本摊在桌上。\n$/,
  )
})

test('还没建的章：跳着写的、没有章纲的都不写，回话说清下一步', async () => {
  const llm = new ScriptedModel([])
  expect((await runWriter(envOf(llm), 5)).receipt).toContain('现在最后一章是第 2 章')
  expect((await runWriter(envOf(llm), 3)).receipt).toContain('第 3 章还没建，也还没有章纲')
  expect(llm.calls.length).toBe(0)
})

test('主助手指给写手的文件：原文放进写作包；读不到的跳过，回执里说一声', async () => {
  mkdirSync(join(book.dir, '材料'), { recursive: true })
  put('材料/工地规矩.md', '# 工地规矩\n- 六点开饭，迟到没饭\n')
  const llm = new ScriptedModel([say('祝余半夜疼醒了。')])
  const r = await runWriter(envOf(llm), 2, undefined, undefined, ['材料/工地规矩.md', '材料/没有这个.md'])
  const brief = String(llm.calls[0][1].content)
  expect(brief).toContain('<补充资料 path="材料/工地规矩.md">\n# 工地规矩\n- 六点开饭，迟到没饭')
  expect(brief.indexOf('<补充资料')).toBeLessThan(brief.indexOf('<这章的章纲'))
  expect(r.context).toContain('工地规矩')
  expect(r.receipt).toContain('没找到，没给它：材料/没有这个.md')
})

test('模型不能自己往正文下建文件（占位文件），回话指向 write_chapter', () => {
  expect(() => proposeNewFile(book, '正文/第01卷/0003-占位.md', '正文待写', '占位', 't1')).toThrow(/write_chapter/)
})

test('去掉写手多写的标题和代码块', () => {
  const m = { chapter: { num: 2, title: '夜里发作', path: CH2, status: '草稿' as const, chars: 0 } }
  expect(cleanDraft('# 第二章 夜里发作\n正文', m)).toBe('正文')
  expect(cleanDraft('夜里发作\n\n正文', m)).toBe('正文')
  expect(cleanDraft('```\n正文\n```', m)).toBe('正文')
  expect(cleanDraft('他说，第2章的事以后再说。', m)).toBe('他说，第2章的事以后再说。')
})

test('记账员：只能改大纲、设定、伏笔、时间线；提议挂在会话上，回执列出改了哪几个', async () => {
  appendFileSync(join(book.dir, CH2), '\n半夜，祝余疼醒了。老秦站在门口。\n')
  const llm = new ScriptedModel([
    callTools(
      {
        name: 'propose_edit',
        args: {
          path: '设定/角色/祝余.md',
          edits: [
            { find: '- 第 1 章后：刚进工地\n', replace: '- 第 1 章后：刚进工地\n- 第 2 章后：夜里发作，被老秦撞见\n' },
          ],
          rationale: '记人物状态',
        },
      },
      {
        name: 'propose_edit',
        args: { path: CH2, edits: [{ find: '老秦站在门口。', replace: '老秦走了。' }], rationale: '顺手改正文' },
      },
    ),
    say('记了祝余第 2 章后的状态。'),
  ])
  const cards: ProposalCard[] = []
  const progress: string[] = []
  const r = await runArchivist(envOf(llm, cards, progress), 2)
  expect(cards.map((x) => x.path)).toEqual(['设定/角色/祝余.md'])
  expect(listProposals(book, { path: CH2 })).toEqual([])
  expect(r.receipt).toContain('提了 1 条：祝余')
  expect(r.receipt).toContain('记了祝余第 2 章后的状态')
  expect(progress).toContain('记账员提议改 设定/角色/祝余.md')
  // 被拒的那条，模型收到了说明
  const toolReplies = llm.calls[1].filter((m) => m._getType() === 'tool').map((m) => String(m.content))
  expect(toolReplies.some((t) => t.includes('不归你管'))).toBe(true)
  // 输入里给的是原文（带 frontmatter），find 才对得上
  expect(String(llm.calls[0].at(-1)!.content)).toContain('<设定卡 path="设定/角色/祝余.md">\n---\nname: 祝余')
  expect(readFileSync(join(book.dir, '设定/角色/祝余.md'), 'utf8')).not.toContain('第 2 章后')
})

test('记账员：这章没正文就不跑', async () => {
  const llm = new ScriptedModel([])
  const r = await runArchivist(envOf(llm), 2)
  expect(r.receipt).toContain('还没有正文')
  expect(llm.calls.length).toBe(0)
})
