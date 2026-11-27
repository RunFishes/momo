// 记账标记：哪几章记过账、记的是哪一版正文。存在 .studio/记账.json：{ 章号: { hash: 记账时这章正文的 hash, at: 时间 } }，
// 那一版正文另存在 .studio/记账/NNNN.md（改稿以后重记时拿新旧两版比，只把改了的句子告诉记账员）。
//
// 为什么要记：记账员以前只在作者点头时才跑，作者一路说「继续」，后面的章就一次账都没记，
// 写手拿到的人物状态、伏笔停在很早的章。写新的一章之前看一眼上一章记没记过（write_chapter 的交接、连着写的每章之间）。
// 只认正文：hash 对得上才算记过，作者后来改了这章就要重记；改状态、标发布这些 frontmatter 不算改。
// 「记过」只是说记账员看过这一版、提过该提的，提议有没有被作者收下不管（没审的每轮会告诉主助手）。
// 书架上的「改过、资料没对」也看这里（content.ts 的 readTree：记过账、现在的正文对不上）。读标记的函数放在 content.ts，免得两边互相 import。

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Book } from '@shared/types'
import { diffHunks } from '@shared/diff'
import { splitFrontmatter } from '@shared/text'
import { allChapters, LEDGER_FILE, ledgerTextFile, matchesRecord, readLedger } from '../content'
import { hashText } from '../hash'
import { safePath } from '../paths'

const fileOf = (book: Book) => safePath(book.dir, LEDGER_FILE, { allowReserved: true })
// 正文不放进 记账.json：书架每次刷新都读那个文件，几百章的正文塞进去就太大了
const textFileOf = (book: Book, num: number) => safePath(book.dir, ledgerTextFile(num), { allowReserved: true })

function writeAtomic(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, text)
  renameSync(`${file}.tmp`, file)
}

/** 第 num 章现在的正文（去掉 frontmatter 和首尾空白）：没有这章是 null，建了还没写是空字符串 */
export function chapterBody(book: Book, num: number): string | null {
  const c = allChapters(book).find((x) => x.num === num)
  if (!c) return null
  const full = safePath(book.dir, c.path)
  return existsSync(full) ? splitFrontmatter(readFileSync(full, 'utf8')).body.trim() : null
}

/** 记账员记完第 num 章：记下它看的那一版正文（记账途中作者又改了，下回就对不上、要重记），正文也存一份 */
export function markRecorded(book: Book, num: number, body: string) {
  const text = body.trim()
  writeAtomic(textFileOf(book, num), text)
  writeAtomic(
    fileOf(book),
    JSON.stringify({ ...readLedger(book), [num]: { hash: hashText(text), at: Date.now() } }, null, 2),
  )
}

/** 第 num 章记过账（不管记的是不是现在这一版） */
export const wasRecorded = (book: Book, num: number) => !!readLedger(book)[num]

/** 第 num 章在 since 以后记过账（一轮里已经记过的不再记） */
export const recordedSince = (book: Book, num: number, since: number) => (readLedger(book)[num]?.at ?? 0) >= since

/** 第 num 章上次记账时那一版正文。没记过、或者是只记了 hash 的老标记（那时还不存正文），是 null */
export function recordedText(book: Book, num: number): string | null {
  const mark = readLedger(book)[num]
  if (!mark) return null
  try {
    const text = readFileSync(textFileOf(book, num), 'utf8')
    return hashText(text) === mark.hash ? text : null
  } catch {
    return null
  }
}

/** 第 num 章记过账，而且记的就是现在这一版正文（只差空白、标点的也算：一键排版改不了人物和伏笔） */
export function isRecorded(book: Book, num: number): boolean {
  const mark = readLedger(book)[num]
  const body = chapterBody(book, num)
  return !!mark && body !== null && matchesRecord(book, num, body, mark)
}

/** 写下一章之前要不要先给第 num 章记账：这章在、有正文、还没记过（空章没东西可记） */
export const needsRecords = (book: Book, num: number) => !!chapterBody(book, num) && !isRecorded(book, num)

// ── 改稿以后重记：记账那一版 → 现在这一版改了哪些句子 ──

/** 改了的句子最多列这么多字，再多就只说还有几处；一处一边最多这么多字 */
const CHANGES_MAX = 3000
const SIDE_MAX = 300
/** 改动的字数超过两版里长的那版的这么多，算差不多整章重写：一处处列反而看不清，让记账员照新版全文重记 */
const REWRITE_SHARE = 0.6

export interface BodyChanges {
  /** 一处一行：「- 原：… → 现：…」「- 加了：…」「- 删了：…」 */
  lines: string[]
  /** 列不下、没列出来的还有几处 */
  more: number
  /** 改得太多，差不多整章重写了（lines 是空的） */
  rewritten: boolean
}

/**
 * 两版正文按句子比（@shared/diff 的 diffHunks：先按句子对齐，删了紧跟着加的合成「改」）。只算字，换段、空白不算改。
 * 给记账员的只是改了的句子，不塞两版全文：它照这些改资料，新版全文另外给它摘 find。
 */
export function bodyChanges(before: string, after: string): BodyChanges {
  const size = (t: string) => t.replace(/\s/g, '').length
  const flat = (t: string) => {
    const s = t.replace(/\s*\n\s*/g, ' ').trim()
    return s.length > SIDE_MAX ? `${s.slice(0, SIDE_MAX)}…` : s
  }
  const hunks = diffHunks(before, after).filter((h) => h.aText.replace(/\s/g, '') !== h.bText.replace(/\s/g, ''))
  const changed = hunks.reduce((n, h) => n + Math.max(size(h.aText), size(h.bText)), 0)
  if (changed > Math.max(size(before), size(after), 1) * REWRITE_SHARE) return { lines: [], more: 0, rewritten: true }
  const lines: string[] = []
  let used = 0
  for (const h of hunks) {
    const a = flat(h.aText)
    const b = flat(h.bText)
    const line = !a ? `- 加了：${b}` : !b ? `- 删了：${a}` : `- 原：${a} → 现：${b}`
    if (lines.length && used + line.length > CHANGES_MAX) break
    lines.push(line)
    used += line.length
  }
  return { lines, more: hunks.length - lines.length, rewritten: false }
}

// ── 审稿员挑出的资料问题：等记账员下次记账时一并改 ──
//
// 审稿员查出「设定卡、章纲、伏笔表、时间线跟正文对不上」的，资料归记账员管（改表格加行、设定卡旧事实这些规矩在它那儿），
// 审稿员自己不改。先记在 .studio/审稿待改.json，下一回记账（哪一章都行）一并交给记账员，记完就删。
// 稿子还在等作者审、后来被拒了的，记账员照当时的正文核实，对不上的跳过。

/** 一条待改的资料问题：哪一章审出来的、什么时候、怎么说的 */
export interface RecordNote {
  at: number
  chapter: number
  text: string
}

const NOTES_FILE = '.studio/审稿待改.json'
/** 最多攒多少条：再多就是好几章没记账了，记账员一回也看不过来 */
const NOTES_MAX = 20
const notesFileOf = (book: Book) => safePath(book.dir, NOTES_FILE, { allowReserved: true })

export function recordNotes(book: Book): RecordNote[] {
  try {
    const file = notesFileOf(book)
    if (!existsSync(file)) return []
    const list = JSON.parse(readFileSync(file, 'utf8')) as RecordNote[]
    return Array.isArray(list) ? list.filter((n) => n && typeof n.text === 'string') : []
  } catch {
    return []
  }
}

/** 记下几条（同样的话不重复记），最多留最新的 NOTES_MAX 条 */
export function addRecordNotes(book: Book, items: { chapter: number; text: string }[]) {
  if (!items.length) return
  const now = Date.now()
  const list = recordNotes(book)
  for (const it of items) if (!list.some((n) => n.text === it.text)) list.push({ at: now, ...it })
  writeAtomic(notesFileOf(book), JSON.stringify(list.slice(-NOTES_MAX), null, 1))
}

/** 记账员看过了：删掉这几条（按记下的时间和话对，记账途中新记的留着） */
export function dropRecordNotes(book: Book, done: RecordNote[]) {
  if (!done.length) return
  const left = recordNotes(book).filter((n) => !done.some((d) => d.at === n.at && d.text === n.text))
  writeAtomic(notesFileOf(book), JSON.stringify(left, null, 1))
}
