// 书库：一本书一个文件夹，书和书互不相干。
//
//   <书库>/
//     <书名>/
//       book.json          { id, name, createdAt, updatedAt }
//       对话/<threadId>.json  一段对话一个文件，人能直接打开看
//
// 书的身份是 book.json 里的 id，不是文件夹名：以后改书名只改 book.json，文件夹不动。

import { app } from 'electron'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSettings } from './settings'
import { LIBRARY_PATH } from '@shared/brand'
import type { Book, StoredMessage, Thread, ThreadMeta, ThreadSummary } from '@shared/types'

const BOOK_FILE = 'book.json'
const THREAD_DIR = '对话'

// ── 书库在哪 ──

export function libraryRoot(): string {
  // 没另外指定就放「文档/墨墨/novels」。问系统「文档」在哪，不自己拼：Windows 的可能被 OneDrive 挪到别处
  const root = readSettings().libraryRoot || join(app.getPath('documents'), ...LIBRARY_PATH)
  if (!existsSync(root)) mkdirSync(root, { recursive: true })
  return root
}

function writeJson(path: string, data: unknown) {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2))
  renameSync(tmp, path)
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}

// ── 书 ──

type BookFile = Omit<Book, 'dir'>

export function listBooks(): Book[] {
  const root = libraryRoot()
  const books: Book[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = join(root, entry.name)
    const meta = readJson<BookFile>(join(dir, BOOK_FILE))
    if (meta?.id) books.push({ ...meta, dir })
  }
  return books.sort((a, b) => b.updatedAt - a.updatedAt)
}

export function getBook(id: string): Book {
  const book = listBooks().find((b) => b.id === id)
  if (!book) throw new Error(`书库里找不到这本书（${id}）`)
  return book
}

/** 文件夹名里不能有的字符换掉；重名就加 (2)、(3) */
function freeDirName(root: string, name: string): string {
  const base = name.replace(/[\\/:*?"<>|\n\r\t]/g, '_').trim() || '未命名'
  let candidate = base
  for (let i = 2; existsSync(join(root, candidate)); i++) candidate = `${base} (${i})`
  return candidate
}

export function createBook(name: string): Book {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('书名不能为空')
  const root = libraryRoot()
  const dir = join(root, freeDirName(root, trimmed))
  mkdirSync(join(dir, THREAD_DIR), { recursive: true })
  const now = Date.now()
  const meta: BookFile = { id: crypto.randomUUID(), name: trimmed, createdAt: now, updatedAt: now }
  writeJson(join(dir, BOOK_FILE), meta)
  return { ...meta, dir }
}

export function renameBook(id: string, name: string): Book {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('书名不能为空')
  const book = getBook(id)
  const { dir, ...meta } = book
  const next: BookFile = { ...meta, name: trimmed, updatedAt: Date.now() }
  writeJson(join(dir, BOOK_FILE), next)
  return { ...next, dir }
}

function touchBook(book: Book) {
  const { dir, ...meta } = book
  writeJson(join(dir, BOOK_FILE), { ...meta, updatedAt: Date.now() })
}

// ── 对话 ──

const threadDir = (book: Book) => {
  const d = join(book.dir, THREAD_DIR)
  if (!existsSync(d)) mkdirSync(d, { recursive: true })
  return d
}

// threadId 由界面生成，落盘前确认它只是个 id，不能拿来跳出书文件夹
const safeId = (id: string) => {
  if (!/^[\w-]{8,64}$/.test(id)) throw new Error(`对话 id 不合法：${id}`)
  return id
}

const threadPath = (book: Book, threadId: string) => join(threadDir(book), `${safeId(threadId)}.json`)

const metaOf = ({ messages, summary: _, ...meta }: Thread): ThreadMeta => ({ ...meta, messageCount: messages.length })

export function listThreads(bookId: string): ThreadMeta[] {
  const book = getBook(bookId)
  const dir = threadDir(book)
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => readJson<Thread>(join(dir, f)))
    .filter((t): t is Thread => !!t?.id)
    .map(metaOf)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export function getThread(bookId: string, threadId: string): Thread | null {
  return readJson<Thread>(threadPath(getBook(bookId), threadId))
}

/** 往对话末尾追加消息；对话不存在就新建，标题取第一句话 */
export function appendMessages(bookId: string, threadId: string, messages: StoredMessage[]): Thread {
  const book = getBook(bookId)
  const path = threadPath(book, threadId)
  const now = Date.now()
  const thread: Thread = readJson<Thread>(path) ?? {
    id: threadId,
    bookId,
    title: titleFrom(messages.find((m) => m.role === 'user')?.text ?? '新对话'),
    createdAt: now,
    updatedAt: now,
    messageCount: 0,
    messages: [],
  }
  thread.messages.push(...messages)
  thread.messageCount = thread.messages.length
  thread.updatedAt = now
  writeJson(path, thread)
  touchBook(book)
  return thread
}

/** 存会话压缩的纪要（compact.ts）：只改 summary，按盘上最新的读，不碰消息 */
export function setThreadSummary(bookId: string, threadId: string, summary: ThreadSummary) {
  const path = threadPath(getBook(bookId), threadId)
  const thread = readJson<Thread>(path)
  if (!thread) return
  writeJson(path, { ...thread, summary })
}

/** 对话的名字最长多少字：下拉里一行放得下 */
export const THREAD_TITLE_MAX = 40

/**
 * 给对话改名：只改 title，按盘上最新的读，不碰消息。不动 updatedAt（改个名字不该让它跳到列表最前面）。
 * 名字压成一行、去掉两头空白，太长截掉；空的不改。对话不存在返回 null。
 */
export function renameThread(bookId: string, threadId: string, title: string): ThreadMeta | null {
  const path = threadPath(getBook(bookId), threadId)
  const thread = readJson<Thread>(path)
  if (!thread) return null
  const name = title.replace(/\s+/g, ' ').trim().slice(0, THREAD_TITLE_MAX)
  if (name && name !== thread.title) writeJson(path, { ...thread, title: name })
  return metaOf({ ...thread, title: name || thread.title })
}

export function deleteThread(bookId: string, threadId: string) {
  rmSync(threadPath(getBook(bookId), threadId), { force: true })
}

function titleFrom(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 24 ? `${line.slice(0, 24)}…` : line || '新对话'
}

export function updateBook(
  id: string,
  patch: Partial<Pick<Book, 'dailyGoal' | 'chapterWords' | 'publish' | 'intro' | 'tags' | 'limits' | 'refs'>>,
): Book {
  const book = getBook(id)
  const { dir, ...meta } = book
  const next = { ...meta, ...patch, updatedAt: Date.now() }
  writeJson(join(dir, BOOK_FILE), next)
  return { ...next, dir }
}

// ── 封面：书文件夹里的 cover.jpg，book.json 记文件名和更新时间 ──

const COVER = 'cover.jpg'

export function readCover(id: string): string | null {
  const book = getBook(id)
  if (!book.cover) return null
  const path = join(book.dir, book.cover)
  if (!existsSync(path)) return null
  return `data:image/jpeg;base64,${readFileSync(path).toString('base64')}`
}

export function setCover(id: string, dataUrl: string): Book {
  const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(dataUrl)
  if (!m) throw new Error('封面图片格式不对')
  const buf = Buffer.from(m[2], 'base64')
  if (buf.length > 8 * 1024 * 1024) throw new Error('封面太大了（超过 8MB）')
  const book = getBook(id)
  const tmp = join(book.dir, `${COVER}.tmp`)
  writeFileSync(tmp, buf)
  renameSync(tmp, join(book.dir, COVER))
  const { dir, ...meta } = book
  const next = { ...meta, cover: COVER, coverAt: Date.now(), updatedAt: Date.now() }
  writeJson(join(dir, BOOK_FILE), next)
  return { ...next, dir }
}

export function removeCover(id: string): Book {
  const book = getBook(id)
  if (book.cover) rmSync(join(book.dir, book.cover), { force: true })
  const { dir, cover: _c, coverAt: _a, ...meta } = book
  const next = { ...meta, updatedAt: Date.now() }
  writeJson(join(dir, BOOK_FILE), next)
  return { ...next, dir }
}
