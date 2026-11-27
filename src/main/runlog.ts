// 生成日志：每本书 .studio/日志/<日期>.jsonl，一轮对话里发生的事一件一行（RunLogLine）。
//
// 记的是「这一轮到底发生了什么」：调了几次模型、各用多久多少 token、调了哪些工具和结果开头、
// 写手拿了什么写了多少、护栏有没有触发、出了什么错。会话里每条回复下面的「日志」看的就是这些。
// 「详细日志」开着时，发给模型的完整内容另存到 详细/<requestId>.json（很大，只留 7 天）。
// 只在本机，不记 key。写不了日志不影响生成。不 import electron：要不要详细日志由调用方传进来。

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { Book, RunLogEvent, RunLogLine } from '@shared/types'

const KEEP_DAYS = 30
const KEEP_DETAIL_DAYS = 7
const DAY = 86_400_000

export const logDir = (book: Book) => join(book.dir, '.studio', '日志')
export const detailFile = (book: Book, requestId: string) => join(logDir(book), '详细', `${requestId}.json`)

const dayOf = (t: number) => {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export interface RunLog {
  /** 记一件事 */
  write(ev: RunLogEvent, data?: Record<string, unknown>): void
  /** 详细日志开着时，把完整内容存进 详细/<requestId>.json（同一轮的几份按顺序放在一个文件里） */
  detail(name: string, payload: unknown): void
  readonly detailed: boolean
}

/** 什么都不记的（测试、没有书的时候） */
export const NO_LOG: RunLog = { write() {}, detail() {}, detailed: false }

export function openRunLog(book: Book, requestId: string, detailed = false, now = Date.now): RunLog {
  const dir = logDir(book)
  const start = now()
  const details: { name: string; at: number; payload: unknown }[] = []
  return {
    detailed,
    write(ev, data = {}) {
      try {
        const at = now()
        const file = join(dir, `${dayOf(at)}.jsonl`)
        if (!existsSync(file)) {
          mkdirSync(dir, { recursive: true })
          pruneLogs(book, at)
        }
        const line: RunLogLine = { at, ms: at - start, req: requestId, ev, ...data }
        appendFileSync(file, `${JSON.stringify(line)}\n`)
      } catch {
        /* 日志写不了不影响生成 */
      }
    },
    detail(name, payload) {
      if (!detailed) return
      try {
        details.push({ name, at: now(), payload })
        mkdirSync(join(dir, '详细'), { recursive: true })
        writeFileSync(detailFile(book, requestId), JSON.stringify(details, null, 2))
      } catch {
        /* 同上 */
      }
    },
  }
}

/** 这一轮的日志：at 是回复的时间，从那天读到第二天（一轮可能跨过半夜） */
export function readRunLog(book: Book, requestId: string, at: number): RunLogLine[] {
  const out: RunLogLine[] = []
  for (const d of [dayOf(at), dayOf(at + DAY)]) {
    const file = join(logDir(book), `${d}.jsonl`)
    if (!existsSync(file)) continue
    for (const raw of readFileSync(file, 'utf8').split('\n')) {
      if (!raw.includes(requestId)) continue
      try {
        const l = JSON.parse(raw) as RunLogLine
        if (l.req === requestId) out.push(l)
      } catch {
        /* 半行（写到一半崩了）跳过 */
      }
    }
  }
  return out
}

/** 删掉 30 天前的日志、7 天前的详细日志 */
export function pruneLogs(book: Book, now = Date.now()) {
  const dir = logDir(book)
  if (!existsSync(dir)) return
  const oldest = dayOf(now - KEEP_DAYS * DAY)
  for (const f of readdirSync(dir)) {
    const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(f)
    if (m && m[1] < oldest) rmSync(join(dir, f), { force: true })
  }
  const detail = join(dir, '详细')
  if (!existsSync(detail)) return
  for (const f of readdirSync(detail)) {
    const full = join(detail, f)
    if (now - statSync(full).mtimeMs > KEEP_DETAIL_DAYS * DAY) rmSync(full, { force: true })
  }
}
