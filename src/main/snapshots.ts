// 版本快照：先不上 git，用文件存。人在 Finder 里也看得懂。
//
//   .studio/快照/<书内路径>/<时间>-<来源>[-<备注>].md
//
// 来源：human（停笔自动存） milestone（⌘S 里程碑） ai（AI 提议被接受后） format（一键排版）
//       import（导入） restore（还原前的现场）
// 清理：停笔自动存的（human），过了当天每天最多留 3 份；其他来源永远不删。
// 以后要换 git 后端，只改这个文件，界面不动。

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Book, SnapshotMeta, SnapshotSource } from '@shared/types'
import { countWords, splitFrontmatter } from '@shared/text'
import { safePath } from './paths'

const SOURCES: SnapshotSource[] = ['human', 'milestone', 'ai', 'format', 'import', 'restore']
/** 连续码字时，最多隔这么久自动存一份 */
const AUTO_EVERY = 10 * 60 * 1000

const dirOf = (book: Book, rel: string) => safePath(book.dir, `.studio/快照/${rel}`, { allowReserved: true })

// 文件名里的时间用本地时间、去掉冒号，排序即时间序
function stamp(d = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`
}

// 同一毫秒里存第二份（应用提议时「改前」「改后」紧挨着存）：顺延 1 毫秒，文件名不撞、先后排得清
let lastAt = 0
function nextStamp(): string {
  const now = Math.max(Date.now(), lastAt + 1)
  lastAt = now
  return stamp(new Date(now))
}
const NAME = /^(\d{4}-\d{2}-\d{2}T\d{6}-\d{3})-([a-z]+)(?:-(.*))?\.md$/

function parseName(file: string): { at: number; day: string; source: SnapshotSource; label?: string } | null {
  const m = NAME.exec(file)
  if (!m || !SOURCES.includes(m[2] as SnapshotSource)) return null
  const [date, time] = m[1].split('T')
  const at = new Date(`${date}T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4, 6)}.${time.slice(7)}`).getTime()
  return { at, day: date, source: m[2] as SnapshotSource, label: m[3] }
}

export function listSnapshots(book: Book, rel: string): SnapshotMeta[] {
  const dir = dirOf(book, rel)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .map((file): SnapshotMeta | null => {
      const meta = parseName(file)
      if (!meta) return null
      const body = splitFrontmatter(readFileSync(join(dir, file), 'utf8')).body
      return { id: file, at: meta.at, source: meta.source, label: meta.label, chars: countWords(body).chars }
    })
    .filter((x): x is SnapshotMeta => !!x)
    .sort((a, b) => b.at - a.at)
}

export function readSnapshot(book: Book, rel: string, id: string): string {
  if (!NAME.test(id)) throw new Error(`快照名不对：${id}`)
  return readFileSync(join(dirOf(book, rel), id), 'utf8')
}

/** 存一份快照；内容和最近一份一模一样就不存。返回快照 id（没存返回 null） */
export function saveSnapshot(
  book: Book,
  rel: string,
  source: SnapshotSource,
  text?: string,
  label?: string,
): string | null {
  const content = text ?? readFileSync(safePath(book.dir, rel), 'utf8')
  const dir = dirOf(book, rel)
  mkdirSync(dir, { recursive: true })
  const latest = listSnapshots(book, rel)[0]
  if (latest && readSnapshot(book, rel, latest.id) === content) return null
  const clean = label?.replace(/[\\/:*?"<>|\n\r\t.]/g, '_').slice(0, 30)
  const id = `${nextStamp()}-${source}${clean ? `-${clean}` : ''}.md`
  writeFileSync(join(dir, id), content)
  return id
}

/**
 * 存盘前调用：离上一份快照超过 10 分钟（或者还没有快照）就把「改之前」的内容存一份。
 * 这样连续码字时每 10 分钟有一个回退点，又不会每次自动保存都存。
 */
export function autoSnapshot(book: Book, rel: string, before: string) {
  // 刚建的空文件（只有 frontmatter）没什么可存的
  if (!splitFrontmatter(before).body.trim()) return
  const latest = listSnapshots(book, rel)[0]
  if (latest && Date.now() - latest.at < AUTO_EVERY) return
  saveSnapshot(book, rel, 'human', before)
  compact(book, rel)
}

/** 停笔自动存的快照：今天以前的，每天只留 3 份（最早、中间、最晚） */
export function compact(book: Book, rel: string) {
  const dir = dirOf(book, rel)
  if (!existsSync(dir)) return
  const today = stamp().slice(0, 10)
  const byDay = new Map<string, string[]>()
  for (const file of readdirSync(dir).sort()) {
    const meta = parseName(file)
    if (!meta || meta.source !== 'human' || meta.day === today) continue
    byDay.set(meta.day, [...(byDay.get(meta.day) ?? []), file])
  }
  for (const files of byDay.values()) {
    if (files.length <= 3) continue
    const keep = new Set([files[0], files[Math.floor(files.length / 2)], files.at(-1)])
    for (const f of files) if (!keep.has(f)) rmSync(join(dir, f))
  }
}

/** 还原：先把现在的样子存成 restore 快照（还原本身也能撤回），再写回旧版 */
export function restoreSnapshot(book: Book, rel: string, id: string): string {
  const old = readSnapshot(book, rel, id)
  const full = safePath(book.dir, rel)
  if (existsSync(full)) saveSnapshot(book, rel, 'restore', readFileSync(full, 'utf8'), '还原前')
  writeFileSync(full, old)
  return old
}
