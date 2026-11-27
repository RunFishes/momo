import { beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Book, ProposalCard } from '../src/shared/types'
import { describeLog } from '../src/shared/runlog'
import * as c from '../src/main/content'
import { autoApply } from '../src/main/proposals'
import { hashText } from '../src/main/hash'
import { makeDelegateTools, runArchivist, splitConflicts, type DelegateEnv } from '../src/main/agent/delegate'
import { bodyChanges, isRecorded, recordedSince, recordedText, wasRecorded } from '../src/main/agent/ledger'
import { archivistSystem, MAIN_DELEGATION } from '../src/main/agent/roles'
import { ScriptedModel, callTools, say } from './scripted-model'

let book: Book
const put = (rel: string, text: string) => writeFileSync(join(book.dir, rel), text)
const read = (rel: string) => readFileSync(join(book.dir, rel), 'utf8')
const CH1 = '正文/第01卷/0001-欠债.md'
const CARD = '设定/角色/祝余.md'
const STATE1 = '- 第 1 章后：欠老秦三万块'
// 一章里没改的那些段：改的只是其中几句，不算整章重写
const FILLER = Array.from({ length: 12 }, (_, i) => `工地上的第${i + 1}件事照旧，水泥一袋一袋往上扛。`).join('\n\n')
const OLD1 = `祝余欠了老秦三万块。\n\n${FILLER}\n\n阿七在门口望风。`
const NEW1 = `祝余欠了老秦五万块。\n\n${FILLER}\n\n他把欠条塞进了枕头底下。`
const chapterText = (title: string, body: string) => `---\nid: x\ntitle: ${title}\nstatus: 草稿\n---\n\n${body}\n`

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'rerecord-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  put(c.createChapter(book, '第01卷', '欠债'), chapterText('欠债', OLD1))
  put(c.createChapter(book, '第01卷', '数钱'), chapterText('数钱', '祝余数了数，还差老秦三万。'))
  put(c.createChapter(book, '第01卷', '欠条'), chapterText('欠条', '他把三万块的欠条压在枕头底下。'))
  put(c.createEntry(book, '角色', '祝余'), `---\nname: 祝余\n---\n## 想要\n还清债\n\n## 当前状态\n${STATE1}\n`)
  put(
    c.createEntry(book, '角色', '阿七'),
    '---\nname: 阿七\n---\n## 想要\n跟着祝余混\n\n## 当前状态\n- 第 1 章后：在门口望风\n',
  )
  for (const n of [2, 4]) put(c.createOutline(book, n), `---\nchapter: ${n}\n---\n## 这章推到哪\n- 第 ${n} 章的事\n`)
})

const envOf = (llm: ScriptedModel, cards: ProposalCard[] = []): DelegateEnv => ({
  book,
  llm,
  protocol: 'openai',
  threadId: 't1',
  auto: true,
  onCard: (card) => {
    cards.push(card)
    return autoApply(book, card.id)
  },
})
const recordFirst = () => runArchivist(envOf(new ScriptedModel([say('没有要改的。')])), 1)
const edit1 = () => put(CH1, chapterText('欠债', NEW1))
const inputOf = (llm: ScriptedModel) => String(llm.calls[0].at(-1)!.content)

test('记账时把那一版正文也存下来：.studio/记账/0001.md；记账.json 照旧只记 hash 和时间', async () => {
  expect(wasRecorded(book, 1)).toBe(false)
  expect(recordedText(book, 1)).toBeNull()
  const t0 = Date.now()
  await recordFirst()
  expect(read('.studio/记账/0001.md')).toBe(OLD1)
  expect(recordedText(book, 1)).toBe(OLD1)
  expect(JSON.parse(read('.studio/记账.json'))['1']).toEqual({ hash: hashText(OLD1), at: expect.any(Number) })
  expect(wasRecorded(book, 1)).toBe(true)
  expect(recordedSince(book, 1, t0)).toBe(true)
  expect(recordedSince(book, 1, Date.now() + 1000)).toBe(false)
  // 只记了 hash 的老标记（那时还不存正文）、存的正文对不上 hash 的：都当比不出
  writeFileSync(join(book.dir, '.studio/记账/0001.md'), '别的东西')
  expect(recordedText(book, 1)).toBeNull()
})

test('句子级比对：改的、加的、删的各一行，换段不算改；改得太多算整章重写；列不下的说还有几处', () => {
  const ch = bodyChanges(OLD1, NEW1)
  expect(ch.rewritten).toBe(false)
  expect(ch.lines).toEqual([
    '- 原：祝余欠了老秦三万块。 → 现：祝余欠了老秦五万块。',
    '- 原：阿七在门口望风。 → 现：他把欠条塞进了枕头底下。',
  ])
  expect(bodyChanges(`甲。\n\n${FILLER}`, `甲。\n\n${FILLER}\n\n新加的一句。`).lines).toEqual(['- 加了：新加的一句。'])
  expect(bodyChanges(`甲。乙。\n\n${FILLER}`, `甲。\n\n${FILLER}`).lines).toEqual(['- 删了：乙。'])
  // 只是换了段、多了空格
  expect(bodyChanges(`甲。乙。\n\n${FILLER}`, `甲。\n乙。\n\n${FILLER}`).lines).toEqual([])
  expect(bodyChanges(OLD1, '整章都换了。完全不一样的故事。').rewritten).toBe(true)
  // 一处一边最多 300 字；合计最多 3000 字，再多只说还有几处
  const many = Array.from({ length: 40 }, (_, i) => `第${i}句${'很长'.repeat(60)}。`)
  const big = bodyChanges(
    `${many.join('\n')}\n${FILLER.repeat(20)}`,
    `${many.map((s) => s.replace('很长', '改了')).join('\n')}\n${FILLER.repeat(20)}`,
  )
  expect(big.rewritten).toBe(false)
  expect(big.lines.length).toBeLessThan(40)
  expect(big.more).toBe(40 - big.lines.length)
})

test('改稿以后重记：记账员拿到改了的句子和新版全文，后面已经写了的章给目录不给章纲；规矩是改掉记过的、别追加', async () => {
  await recordFirst()
  edit1()
  const llm = new ScriptedModel([
    callTools({
      name: 'propose_edit',
      args: {
        path: CARD,
        edits: [{ find: STATE1, replace: '- 第 1 章后：欠老秦五万块' }],
        rationale: '第 1 章改成欠五万',
      },
    }),
    say(
      '把祝余第 1 章后的状态改成欠五万。\n\n后面可能对不上：\n- 第 2 章：「祝余数了数，还差老秦三万。」：第 1 章改成欠五万了\n- 第 3 章：「他把三万块的欠条压在枕头底下。」：欠条上该是五万',
    ),
  ])
  const r = await runArchivist(envOf(llm), 1)
  const input = inputOf(llm)
  // 新版全文照旧给（它要从里面摘 find），改了的句子单给，旧版全文不给
  expect(input).toContain(`<这章正文 path="${CH1}" 章号="1" 标题="欠债">\n${NEW1}\n</这章正文>`)
  expect(input).toContain(
    '<这次改了这些 共 2 处>\n- 原：祝余欠了老秦三万块。 → 现：祝余欠了老秦五万块。\n- 原：阿七在门口望风。 → 现：他把欠条塞进了枕头底下。\n</这次改了这些>',
  )
  expect(input).not.toContain(OLD1)
  expect(input).toContain(
    '<后面已经写了的章>\n- 第 2 章「数钱」：正文/第01卷/0002-数钱.md\n- 第 3 章「欠条」：正文/第01卷/0003-欠条.md\n</后面已经写了的章>',
  )
  // 写完了的第 2 章的章纲不给；还没写的第 4 章的照给
  expect(input).not.toContain('<后面的章纲 path="大纲/章纲/0002.md">')
  expect(input).toContain('<后面的章纲 path="大纲/章纲/0004.md">')
  // 新版里没了的阿七（删掉的那句里的人），他的卡也给
  expect(input).toContain('<设定卡 path="设定/角色/阿七.md">')
  const task = input.slice(input.lastIndexOf('</时间线>') + '</时间线>'.length).trim()
  expect(task.startsWith('第 1 章记过账以后又改过，这是改稿以后重记')).toBe(true)
  expect(task).toContain('设定卡里已有的「- 第 1 章后：……」那一行改成新的，别再追加一行')
  expect(task).toContain('伏笔表、时间线里这章的行改掉，别重复加')
  expect(task).toContain('章纲的「## 实际」有了就改掉旧的，别再加一节')
  expect(task).toContain('这章后面已经写了第 2–3 章')
  expect(task).toContain('用 search 查一查')
  expect(task).toContain('后面的正文你不能改，只列给作者')
  expect(task).toContain('人物「当前状态」里比第 1 章晚的那几行（第 2 章后……）别动')
  expect(task).toContain('第一行写「后面可能对不上：」')

  // 回执：头一段照旧截短；「后面可能对不上」单独成一段，一条不少
  const lines = r.receipt.split('\n')
  expect(lines[0]).toBe(
    '记账员重记了第 1 章（改过以后），提了 1 条：祝余。自动模式直接应用了 1 条。把祝余第 1 章后的状态改成欠五万。',
  )
  expect(lines.slice(1)).toEqual([
    '后面可能对不上（第 2–3 章的正文记账员不能改，要不要改请作者定）：',
    '- 第 2 章：「祝余数了数，还差老秦三万。」：第 1 章改成欠五万了',
    '- 第 3 章：「他把三万块的欠条压在枕头底下。」：欠条上该是五万',
  ])
  expect(r.conflicts).toHaveLength(2)
  expect(r.records).toEqual({ proposals: 1, applied: 1, rerecord: true })
  expect(read(CARD)).toContain('- 第 1 章后：欠老秦五万块\n')
  expect(read(CARD)).not.toContain('三万')
  // 记下的是这回看的新版
  expect(isRecorded(book, 1)).toBe(true)
  expect(recordedText(book, 1)).toBe(NEW1)
})

test('后面几章查过都对得上：回执里说一句；没写那一段就照总结原样给', async () => {
  await recordFirst()
  edit1()
  const ok = await runArchivist(envOf(new ScriptedModel([say('没什么要改的。\n\n后面可能对不上：没有')])), 1)
  expect(ok.receipt).toBe(
    '记账员重记了第 1 章（改过以后），没有要改的。没什么要改的。\n后面第 2–3 章查过，没发现对不上的。',
  )
  expect(ok.conflicts).toBeUndefined()
  put(CH1, chapterText('欠债', `${NEW1}\n\n又加了一句。`))
  const forgot = await runArchivist(envOf(new ScriptedModel([say('看过了，不用改。')])), 1)
  expect(forgot.receipt).toBe('记账员重记了第 1 章（改过以后），没有要改的。看过了，不用改。')
})

test('拆总结：「后面可能对不上：」后面一行一条，列表符号去掉；「没有」是空的；没这一段是 null', () => {
  expect(
    splitConflicts('改了状态。\n\n**后面可能对不上：**\n1. 第 2 章：「…」：钱数不对\n- 第 3 章：「…」：欠条'),
  ).toEqual({
    text: '改了状态。',
    conflicts: ['第 2 章：「…」：钱数不对', '第 3 章：「…」：欠条'],
  })
  expect(splitConflicts('改了。\n后面可能对不上：没有。')).toEqual({ text: '改了。', conflicts: [] })
  expect(splitConflicts('改了状态。')).toEqual({ text: '改了状态。', conflicts: null })
})

test('只记了 hash 的老标记：比不出改了哪里，让它照新版全文对一遍；正文没改又点了一次：说清是又对一遍', async () => {
  // a71f632 那一版记的账：只有 hash，没存正文
  put('.studio/记账.json', JSON.stringify({ 1: { hash: hashText(OLD1), at: 1 } }))
  edit1()
  const llm = new ScriptedModel([say('对过了。')])
  await runArchivist(envOf(llm), 1)
  expect(inputOf(llm)).toContain(
    '<这次改了这些>\n（上次记账那一版正文没存下来，比不出改了哪里：照上面的新版全文对一遍）\n</这次改了这些>',
  )
  expect(existsSync(join(book.dir, '.studio/记账/0001.md'))).toBe(true)

  const again = new ScriptedModel([say('都对得上。')])
  const r = await runArchivist(envOf(again), 1)
  const input = inputOf(again)
  expect(input).not.toContain('<这次改了这些')
  expect(input).not.toContain('<后面已经写了的章>')
  expect(input).toContain('第 1 章记过账，正文和上次记账时一样，这回是又对一遍')
  expect(r.receipt).toBe('记账员重记了第 1 章（正文没改，又对了一遍），没有要改的。都对得上。')
})

test('第一次记账照旧：不说重记，也不列后面的章', async () => {
  const llm = new ScriptedModel([say('记好了。')])
  const r = await runArchivist(envOf(llm), 1)
  const input = inputOf(llm)
  expect(input).not.toContain('<这次改了这些')
  expect(input).not.toContain('<后面已经写了的章>')
  expect(
    input.endsWith(
      '第 1 章写完了，照系统提示说的记账。这章出场、但上面没有设定卡的重要人物，可以提议新建一张（设定/角色/名字.md）。',
    ),
  ).toBe(true)
  expect(r.receipt).toBe('记账员看完了第 1 章，没有要改的。记好了。')
})

test('交接遇上改过的上一章：写新章前先重记它（给改了的句子），回执里说是重记', async () => {
  // 只留第 1 章：后面的删掉，第 2 章是新写的
  for (const p of ['正文/第01卷/0002-数钱.md', '正文/第01卷/0003-欠条.md']) c.trashDoc(book, p)
  await recordFirst()
  edit1()
  const llm = new ScriptedModel([say('改了状态。'), say('祝余去找老秦。')])
  const write = makeDelegateTools(() => envOf(llm)).find((t) => t.name === 'write_chapter')!
  const r = String(await write.invoke({ chapter: 2, title: '找老秦' }))
  expect(r.split('\n')[0]).toBe('先重记了第 1 章（记账以后改过）：没有要改的。')
  expect(inputOf(llm)).toContain('<这次改了这些 共 2 处>')
  expect(inputOf(llm)).not.toContain('<后面已经写了的章>')
})

test('记账员的规矩：这章已经记过的改那一行，别再追加；主助手要原样转告「后面可能对不上」', () => {
  expect(archivistSystem(book)).toContain(
    '这章已经记过的（设定卡里有「- 第 N 章后」那一行、伏笔表和时间线里有这章的行、章纲里有「## 实际」），改那一行、那一节，别再追加一份',
  )
  expect(MAIN_DELEGATION).toContain('回执里「后面可能对不上」的几条（第几章、哪句、为什么），原样转告作者')
  const desc = makeDelegateTools(() => envOf(new ScriptedModel([]))).find(
    (t) => t.name === 'update_records',
  )!.description
  expect(desc).toContain('回执里「后面可能对不上」那几条原样转告作者')
})

test('日志：重记的记账员开始、交差', () => {
  const l = (ev: 'archivist.start' | 'archivist.done', data: Record<string, unknown>) =>
    describeLog({ at: 0, ms: 0, req: 'r', ev, ...data })
  expect(l('archivist.start', { chapter: 5, inputChars: 9000, rerecord: 3, later: 4 }).text).toBe(
    '第 5 章 · 改过以后重记：改了 3 处 · 后面已经写了 4 章 · 给了 9000 字资料',
  )
  expect(l('archivist.start', { chapter: 5, inputChars: 9000, rerecord: 'unknown', later: 0 }).text).toBe(
    '第 5 章 · 改过以后重记（上次那一版没存，比不出改了哪里） · 给了 9000 字资料',
  )
  expect(l('archivist.start', { chapter: 5, inputChars: 9000 }).text).toBe('第 5 章 · 给了 9000 字资料')
  expect(l('archivist.done', { proposals: 1, paths: [CARD], conflicts: 2, took: 1000 }).text).toBe(
    `提了 1 条：${CARD} · 后面可能对不上 2 条 · 1.0s`,
  )
  expect(l('archivist.done', { proposals: 0, paths: [], conflicts: 0, took: 1000 }).text).toBe(
    '提了 0 条 · 后面几章查过，都对得上 · 1.0s',
  )
})
