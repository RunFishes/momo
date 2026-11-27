// 参考书库：作者导进来的别人的小说，所有书共用，放在书库根目录的「资料库/参考书/<书名>/」：
//
//   书.json    { id, title, author?, source, importedAt, encoding, chars, chapters, fingerprint, profiles, names }
//   原文.txt   清洗过的全文（UTF-8，一段一行，章节标题各占一行）
//   目录.json  切好的章：[{ title, volume?, start, end }]，位置是在 原文.txt 里的
//   文风.md 结构.md 设定.md   蒸馏出来的档案（distill.ts 写，作者可以改）
//
// 资料库/ 下面没有 book.json，书库扫描不会把它当成一本书。原文只给程序和只读工具用，从不整本塞给模型。
// 不 import electron：书库根目录由调用方传进来（和 methods.ts 一样），单测能跑。

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { REF_PARTS, type RefBookInfo, type RefPart } from '@shared/types'
import { chapterText, cleanText, decodeText, guessTitle, splitChapters, type Encoding, type RefChapter } from './text'
import { describeFingerprint, fingerprint, type Fingerprint } from './fingerprint'

export const refsDir = (root: string) => join(root, '资料库', '参考书')

/** 书.json 里存的 */
interface RefMeta {
  id: string
  title: string
  author?: string
  /** 导入时的文件名 */
  source: string
  /** 清洗后全文的 sha1：同一本书换个文件名再导也认得出来 */
  hash: string
  importedAt: number
  encoding: Encoding
  chars: number
  chapters: number
  volumes: number
  fingerprint: Fingerprint
  /** 每份档案最近写成的时间 */
  profiles: Partial<Record<RefPart, number>>
  /** 蒸馏用的哪个模型 */
  distilledWith?: string
  /** 参考书里的人名、地名、功法、境界这些专有名词：稿子里出现就提醒（设定档案里列的） */
  names: string[]
}

export interface RefBook extends RefMeta {
  dir: string
}

const META = '书.json'
const TEXT = '原文.txt'
const INDEX = '目录.json'
/** 单本参考书最大多少字节（几十 MB 的 txt 也就两千万字上下） */
export const MAX_BYTES = 80 * 1024 * 1024

function writeJson(path: string, data: unknown) {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2))
  renameSync(tmp, path)
}

function readMeta(dir: string): RefMeta | null {
  try {
    const m = JSON.parse(readFileSync(join(dir, META), 'utf8')) as RefMeta
    return m?.id ? { ...m, profiles: m.profiles ?? {}, names: m.names ?? [] } : null
  } catch {
    return null
  }
}

export function listRefs(root: string): RefBook[] {
  const base = refsDir(root)
  if (!existsSync(base)) return []
  const out: RefBook[] = []
  for (const e of readdirSync(base, { withFileTypes: true })) {
    if (!e.isDirectory()) continue
    const dir = join(base, e.name)
    const meta = readMeta(dir)
    if (meta) out.push({ ...meta, dir })
  }
  return out.sort((a, b) => b.importedAt - a.importedAt)
}

export function getRef(root: string, id: string): RefBook {
  const ref = listRefs(root).find((r) => r.id === id)
  if (!ref) throw new Error(`资料库里没有这本参考书（${id}）`)
  return ref
}

/** 按 id、书名找（模型调工具时常写书名，带不带书名号都行） */
export function findRef(refs: RefBook[], key: string): RefBook | undefined {
  const k = key.trim().replace(/^《|》$/g, '')
  return (
    refs.find((r) => r.id === k || r.id.startsWith(k)) ??
    refs.find((r) => r.title === k) ??
    refs.find((r) => r.title.includes(k) || k.includes(r.title))
  )
}

/** 给界面的：去掉指纹原始数，换成一段话 */
export function refInfo(r: RefBook): RefBookInfo {
  return {
    id: r.id,
    title: r.title,
    ...(r.author && { author: r.author }),
    source: r.source,
    importedAt: r.importedAt,
    encoding: r.encoding,
    chars: r.chars,
    chapters: r.chapters,
    volumes: r.volumes,
    style: describeFingerprint(r.fingerprint),
    profiles: r.profiles,
    ...(r.distilledWith && { distilledWith: r.distilledWith }),
    names: r.names,
  }
}

function freeDirName(base: string, name: string): string {
  const clean = name.replace(/[\\/:*?"<>|\n\r\t]/g, '_').trim() || '未命名参考书'
  let candidate = clean
  for (let i = 2; existsSync(join(base, candidate)); i++) candidate = `${clean} (${i})`
  return candidate
}

/** 指纹按全书抽样算：均匀取 40 章，几百万字的书不用全数 */
function sampleForFingerprint(text: string, chapters: RefChapter[]): string {
  const body = chapters.filter((c) => c.title !== '正文前')
  if (body.length <= 40) return body.map((c) => chapterText(text, c)).join('\n')
  const step = body.length / 40
  return Array.from({ length: 40 }, (_, i) => chapterText(text, body[Math.floor(i * step)])).join('\n')
}

/**
 * 导入一个 txt / md：解码、清洗、切章、算指纹，存进资料库。返回存好的参考书。
 * 内容一样的已经有了（换了文件名也算）就不再导，报错让作者知道。
 */
export function importRef(root: string, file: string, now = Date.now()): RefBook {
  const buf = readFileSync(file)
  if (buf.length > MAX_BYTES)
    throw new Error(
      `这个文件太大了（${Math.round(buf.length / 1024 / 1024)}MB），单本最多 ${MAX_BYTES / 1024 / 1024}MB`,
    )
  const { text: raw, encoding } = decodeText(buf)
  const text = cleanText(raw)
  if (text.replace(/\s/g, '').length < 2000) throw new Error('这个文件里的字太少了（不到两千字），不像一本书')
  const chapters = splitChapters(text)
  const { title, author } = guessTitle(basename(file), text)
  const chars = text.replace(/\s/g, '').length
  const hash = createHash('sha1').update(text).digest('hex')
  const base = refsDir(root)
  const same = listRefs(root).find((r) => r.hash === hash)
  if (same) throw new Error(`这本书已经在资料库里了（《${same.title}》）`)
  mkdirSync(base, { recursive: true })
  const dir = join(base, freeDirName(base, title))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, TEXT), text)
  writeJson(join(dir, INDEX), chapters)
  const meta: RefMeta = {
    id: crypto.randomUUID(),
    title,
    ...(author && { author }),
    source: basename(file),
    hash,
    importedAt: now,
    encoding,
    chars,
    chapters: chapters.filter((c) => c.title !== '正文前').length,
    volumes: new Set(chapters.map((c) => c.volume).filter(Boolean)).size,
    fingerprint: fingerprint(sampleForFingerprint(text, chapters)),
    profiles: {},
    names: [],
  }
  writeJson(join(dir, META), meta)
  return { ...meta, dir }
}

/** 改书名、作者（导入时没认对的话），记下蒸馏结果 */
export function updateRef(
  ref: RefBook,
  patch: Partial<Pick<RefMeta, 'title' | 'author' | 'profiles' | 'distilledWith' | 'names'>>,
): RefBook {
  const { dir, ...meta } = ref
  const next = { ...meta, ...patch }
  writeJson(join(dir, META), next)
  return { ...next, dir }
}

// ── 原文和目录：最近用过的三本留在内存里（查撞句、读章都要用，几百万字每次读盘太慢） ──

const cache = new Map<string, { text: string; chapters: RefChapter[] }>()

function loaded(ref: RefBook): { text: string; chapters: RefChapter[] } {
  const hit = cache.get(ref.dir)
  if (hit) {
    cache.delete(ref.dir)
    cache.set(ref.dir, hit)
    return hit
  }
  const entry = {
    text: readFileSync(join(ref.dir, TEXT), 'utf8'),
    chapters: JSON.parse(readFileSync(join(ref.dir, INDEX), 'utf8')) as RefChapter[],
  }
  cache.set(ref.dir, entry)
  while (cache.size > 3) cache.delete(cache.keys().next().value!)
  return entry
}

export const refText = (ref: RefBook) => loaded(ref).text
export const refChapters = (ref: RefBook) => loaded(ref).chapters
/** 删了参考书之后清掉缓存 */
export const forgetRef = (ref: RefBook) => void cache.delete(ref.dir)

/** 第 n 章（从 1 数，「正文前」算第 0 章） */
export function readRefChapter(ref: RefBook, n: number): { title: string; volume?: string; text: string } | null {
  const { text, chapters } = loaded(ref)
  const hasFront = chapters[0]?.title === '正文前'
  const c = chapters[hasFront ? n : n - 1]
  if (!c || (n === 0 && !hasFront)) return null
  return { title: c.title, ...(c.volume && { volume: c.volume }), text: chapterText(text, c) }
}

/** 全文里这个位置在第几章（同 readRefChapter 的数法） */
export function chapterAt(ref: RefBook, at: number): { num: number; title: string } {
  const chapters = refChapters(ref)
  const hasFront = chapters[0]?.title === '正文前'
  let lo = 0
  let hi = chapters.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (chapters[mid].start <= at) lo = mid
    else hi = mid - 1
  }
  return { num: hasFront ? lo : lo + 1, title: chapters[lo]?.title ?? '' }
}

/** 目录（给界面）：章号同 readRefChapter 的数法 */
export function chapterList(ref: RefBook): { num: number; title: string; volume?: string; chars: number }[] {
  const chapters = refChapters(ref)
  const hasFront = chapters[0]?.title === '正文前'
  return chapters.map((c, i) => ({
    num: hasFront ? i : i + 1,
    title: c.title,
    ...(c.volume && { volume: c.volume }),
    chars: c.end - c.start,
  }))
}

/** 目录：一章一行「第 n 章 标题（多少字）」，卷名在卷的第一章前面 */
export function tocLines(ref: RefBook): string[] {
  const chapters = refChapters(ref)
  const hasFront = chapters[0]?.title === '正文前'
  const out: string[] = []
  let vol: string | undefined
  chapters.forEach((c, i) => {
    if (c.volume && c.volume !== vol) out.push(`【${c.volume}】`)
    vol = c.volume
    out.push(`${hasFront ? i : i + 1}. ${c.title}（${c.end - c.start} 字）`)
  })
  return out
}

/** 在原文里找一个词：前后各带一点上下文，最多 limit 处 */
export function searchRef(
  ref: RefBook,
  query: string,
  limit = 20,
): { total: number; hits: { num: number; title: string; text: string }[] } {
  const q = query.trim()
  if (!q) return { total: 0, hits: [] }
  const text = refText(ref)
  const hits: { num: number; title: string; text: string }[] = []
  let total = 0
  for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + q.length)) {
    total++
    if (hits.length < limit) {
      const from = Math.max(0, at - 60)
      const to = Math.min(text.length, at + q.length + 60)
      hits.push({
        ...chapterAt(ref, at),
        text: `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\n/g, ' ')}${to < text.length ? '…' : ''}`,
      })
    }
  }
  return { total, hits }
}

// ── 档案 ──

export const profilePath = (ref: RefBook, part: RefPart) => join(ref.dir, `${part}.md`)

export function readProfile(ref: RefBook, part: RefPart): string | null {
  const p = profilePath(ref, part)
  return existsSync(p) ? readFileSync(p, 'utf8') : null
}

export function writeProfile(ref: RefBook, part: RefPart, text: string): RefBook {
  writeFileSync(profilePath(ref, part), text.trim() + '\n')
  return updateRef(ref, { profiles: { ...ref.profiles, [part]: Date.now() } })
}

/** 有哪几份档案 */
export const profilesOf = (ref: RefBook): RefPart[] => REF_PARTS.filter((p) => existsSync(profilePath(ref, p)))
