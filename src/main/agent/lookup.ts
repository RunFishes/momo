// 只读的「柜子」：程序自己存的东西（提议、历史版本、对话），整理成好读的样子给主助手看。
//
// 原则：默认不往上下文里塞，但要读得到。这些文件在 .studio/ 和 对话/ 下面，read_file 照旧不让碰
// （原样是程序存的 JSON，又长又乱，也不能让模型去改它们）；这里只读、只给整理过的文字。
// 不 import library.ts（会带进 electron，单测跑不了）：对话文件直接从书文件夹里读。

import { tool } from '@langchain/core/tools'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  KIND_LABEL,
  type Book,
  type Proposal,
  type SnapshotSource,
  type StoredMessage,
  type Thread,
} from '@shared/types'
import { countWords, splitFrontmatter } from '@shared/text'
import { safePath } from '../paths'
import { listProposals, reviewProposal } from '../proposals'
import { listSnapshots, readSnapshot } from '../snapshots'

/** 一次最多给多少字，长的分段读 */
const PAGE = 12_000
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t)
const when = (t: number) => {
  const d = new Date(t)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
/** 长文字分段：从 offset 开始给一页，后面还有就说怎么接着读 */
function page(text: string, offset = 0): string {
  const start = Math.max(0, offset)
  const part = text.slice(start, start + PAGE)
  return start + PAGE < text.length
    ? `${part}\n\n（还有 ${text.length - start - PAGE} 字没给，用 offset=${start + PAGE} 接着读）`
    : part
}

// ── 提议 ──

export function proposalStatus(p: Proposal): string {
  if (p.status === 'pending') return '待审'
  if (p.supersededBy) return '作废'
  const o = p.outcome
  if (p.kind === 'delete') return o?.reverted ? '删了又撤销' : o?.accepted ? '删了' : '没删'
  return o ? `收${o.accepted}拒${o.rejected}${o.edited ? `手改${o.edited}` : ''}` : '已处理'
}

function proposalLine(p: Proposal, threadId: string): string {
  const from = !p.threadId ? '作者发起' : p.threadId === threadId ? '这段对话' : '别的对话'
  return `- ${p.id.slice(0, 8)}｜${proposalStatus(p)}｜${KIND_LABEL[p.kind]} ${p.path}｜${clip(p.rationale, 40)}｜${when(p.createdAt)}｜${from}`
}

/** 一条提议的全文：写手的稿子、新文件的内容、或者一处处的原文 → 改成 */
export function proposalText(book: Book, p: Proposal): string {
  const head = [
    `提议 ${p.id.slice(0, 8)}｜${proposalStatus(p)}｜${KIND_LABEL[p.kind]} ${p.path}｜${when(p.createdAt)}`,
    `理由：${p.rationale}`,
    p.outcome?.reasons.length ? `作者拒绝的理由：${p.outcome.reasons.join('；')}` : '',
    p.supersededBy ? `作废了：作者用了同一文件上的另一条提议（${p.supersededBy.slice(0, 8)}）` : '',
  ].filter(Boolean)
  let body: string
  if (p.recompute?.type === 'body')
    body = `写手的稿子（${countWords(p.recompute.body).chars} 字）：\n${p.recompute.body}`
  else if (p.recompute?.type === 'replace') body = `整书替换：「${p.recompute.find}」→「${p.recompute.replace}」`
  else if (p.recompute?.type === 'format') body = '一键排版：全角标点、省略号破折号、引号、段间空行'
  else if (p.kind === 'delete')
    body = `删掉这个文件（挪进回收站）。删之前的内容（${countWords(splitFrontmatter(p.baseText).body).chars} 字）：\n${clip(p.baseText, 1200)}`
  else if (p.kind === 'new') {
    const text = p.path.startsWith('正文/') ? splitFrontmatter(p.newText).body.trim() : p.newText
    body = `新文件的内容（${countWords(splitFrontmatter(p.newText).body).chars} 字）：\n${text}`
  } else {
    // 还在待审的，顺带说哪几处现在已经套不上（原文后来改过）
    const conflicts = p.status === 'pending' ? new Set(reviewProposal(book, p.id).conflicts) : new Set<number>()
    body = p.edits
      .map(
        (e, i) =>
          `第 ${i + 1} 处${conflicts.has(i) ? '（现在套不上了：原文后来改过）' : ''}：\n- 原文：${clip(e.find, 600)}\n+ 改成：${clip(e.replace, 1200)}`,
      )
      .join('\n\n')
  }
  return `${head.join('\n')}\n\n${body}`
}

/** id 可以只给前几位（列表里给的是前 8 位） */
function findProposal(book: Book, id: string): Proposal | string {
  const key = id.trim()
  const hits = listProposals(book).filter((p) => p.id.startsWith(key))
  if (!key || !hits.length) return `没有这条提议：${id}。不填 id 先看列表`
  if (hits.length > 1) return `「${id}」对上了 ${hits.length} 条，多给几位`
  return hits[0]
}

// ── 历史版本 ──

const SOURCE: Record<SnapshotSource, string> = {
  human: '作者写的',
  ai: '用了 AI 提议后',
  format: '排版后',
  milestone: '里程碑',
  import: '导入的',
  restore: '恢复旧版后',
}

// ── 对话 ──

function threads(book: Book): Thread[] {
  const dir = join(book.dir, '对话')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .flatMap((f) => {
      try {
        const t = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Thread
        return t?.id && Array.isArray(t.messages) ? [t] : []
      } catch {
        return []
      }
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

const who = (m: StoredMessage) => (m.role === 'user' ? '作者' : '助手')

function threadText(t: Thread): string {
  return t.messages
    .map((m, i) => {
      const cards = m.proposals?.length
        ? `\n（提了：${m.proposals.map((c) => `${KIND_LABEL[c.kind]} ${c.path}`).join('、')}）`
        : ''
      return `【第 ${i + 1} 条 · ${who(m)} · ${when(m.at)}】\n${m.text.trim() || (m.error ? `（出错：${m.error}）` : '（没有文字）')}${cards}`
    })
    .join('\n\n')
}

/** threadId：现在这段对话（列表里标出来，读它时提醒「就是现在这段」） */
export function makeLookupTools(book: Book, threadId: string) {
  const readProposal = tool(
    async ({ id, status, offset }) => {
      if (id) {
        const p = findProposal(book, id)
        return typeof p === 'string' ? p : page(proposalText(book, p), offset)
      }
      const all = listProposals(book).reverse()
      const list = all.filter(
        (p) =>
          !status ||
          status === '全部' ||
          (status === '待审'
            ? p.status === 'pending'
            : status === '作废'
              ? !!p.supersededBy
              : p.status === 'resolved' && !p.supersededBy),
      )
      if (!list.length) return status && status !== '全部' ? `没有「${status}」的提议` : '这本书还没有提议'
      const shown = list.slice(0, 30)
      return [
        `这本书的提议（新的在前，共 ${list.length} 条${list.length > 30 ? '，只列最近 30 条' : ''}）：`,
        ...shown.map((p) => proposalLine(p, threadId)),
        '要看哪条的全文，把 id 传进来。',
      ].join('\n')
    },
    {
      name: 'read_proposal',
      description:
        '看这本书的提议：不填 id 列出全部（待审、已处理、作废），填 id 读一条的全文——写手交的稿子、新文件的内容、改动的原文和改成什么、作者收拒和理由。写手的稿子不会自动给你，要看就用它；被拒的稿子也能找回来。',
      schema: z.object({
        id: z.string().optional().describe('提议 id，列表里的前 8 位就行；不填就列表'),
        status: z.enum(['待审', '已处理', '作废', '全部']).optional().describe('列表只看哪种，默认全部'),
        offset: z.number().int().optional().describe('全文太长时从第几个字接着读'),
      }),
    },
  )

  const readHistory = tool(
    async ({ path, version, offset }) => {
      safePath(book.dir, path)
      const list = listSnapshots(book, path)
      if (!list.length) return `${path} 还没有存过历史版本（应用提议、点里程碑、恢复旧版时才会存）`
      if (!version) {
        return [
          `${path} 的历史版本（新的在前，共 ${list.length} 份）：`,
          ...list
            .slice(0, 30)
            .map(
              (s, i) =>
                `- ${i + 1}｜${when(s.at)}｜${SOURCE[s.source] ?? s.source}${s.label ? `｜${s.label}` : ''}｜${s.chars} 字｜${s.id}`,
            ),
          '要读哪一版，把序号或文件名传给 version。',
        ].join('\n')
      }
      const n = Number(version)
      const snap = Number.isInteger(n) && n >= 1 && n <= list.length ? list[n - 1] : list.find((s) => s.id === version)
      if (!snap) return `没有这一版：${version}。不填 version 先看列表`
      const text = readSnapshot(book, path, snap.id)
      return page(
        `【${path} · ${when(snap.at)} · ${SOURCE[snap.source] ?? snap.source}${snap.label ? ` · ${snap.label}` : ''}】\n${text}`,
        offset,
      )
    },
    {
      name: 'read_history',
      description:
        '看一个文件的历史版本（快照）：不填 version 列出有哪几版，填序号或文件名读那一版。作者说「回到上一版的写法」「昨天改之前是什么样」时用。',
      schema: z.object({
        path: z.string().describe('书内路径，如 正文/第01卷/0001-头天上工.md'),
        version: z.string().optional().describe('列表里的序号（1 是最新的）或快照文件名；不填就列表'),
        offset: z.number().int().optional().describe('太长时从第几个字接着读'),
      }),
    },
  )

  const readThreads = tool(
    async ({ thread, query, offset }) => {
      const all = threads(book)
      if (thread) {
        const hits = all.filter((t) => t.id.startsWith(thread.trim()))
        if (hits.length !== 1)
          return hits.length ? `「${thread}」对上了 ${hits.length} 段对话，多给几位` : `没有这段对话：${thread}`
        const t = hits[0]
        const self = t.id === threadId ? '（就是现在这段对话）' : ''
        return page(`对话「${t.title}」${self}，${t.messages.length} 条：\n\n${threadText(t)}`, offset)
      }
      if (query?.trim()) {
        const q = query.trim()
        const found: string[] = []
        for (const t of all)
          t.messages.forEach((m, i) => {
            const at = m.text.indexOf(q)
            if (at < 0 || found.length >= 30) return
            const s = m.text.slice(Math.max(0, at - 40), at + q.length + 60).replace(/\s+/g, ' ')
            found.push(`- 「${t.title}」（${t.id.slice(0, 8)}）第 ${i + 1} 条 · ${who(m)}：…${s}…`)
          })
        return found.length
          ? [`对话里找到「${q}」${found.length} 处${found.length >= 30 ? '（只列前 30 处）' : ''}：`, ...found].join(
              '\n',
            )
          : `所有对话里都没有「${q}」`
      }
      if (!all.length) return '这本书还没有对话'
      return [
        `这本书的对话（最近的在前，共 ${all.length} 段）：`,
        ...all
          .slice(0, 30)
          .map(
            (t) =>
              `- ${t.id.slice(0, 8)}｜${t.title}｜${t.messages.length} 条｜最后 ${when(t.updatedAt)}${t.id === threadId ? '｜现在这段' : ''}`,
          ),
        '要读哪段，把 id 传给 thread；要找某句话，用 query。',
      ].join('\n')
    },
    {
      name: 'read_threads',
      description:
        '看这本书别的对话：不填参数列出所有对话，query 按关键词搜对话内容，thread 读一段对话（只有文字）。作者说「之前聊过」「上次定的」时用。',
      schema: z.object({
        thread: z.string().optional().describe('对话 id，列表里的前 8 位就行'),
        query: z.string().optional().describe('要找的词'),
        offset: z.number().int().optional().describe('对话太长时从第几个字接着读'),
      }),
    },
  )

  return [readProposal, readHistory, readThreads]
}

// ── 回收站（list_files 列出来，read_file 能读） ──

const TRASH = join('.studio', '回收站')

/** 回收站里的东西：显示名「回收站/<文件名>」，原来在哪，什么时候删的（文件名开头是删除时间） */
export function trashEntries(book: Book): { name: string; from: string; at: string }[] {
  const dir = join(book.dir, TRASH)
  if (!existsSync(dir)) return []
  // 文件名开头是 toISOString() 把 : . 换成 - 的删除时间（UTC），换回本地时间显示
  return readdirSync(dir)
    .map((f) => /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-(.+)$/.exec(f))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({
      name: `回收站/${m[0]}`,
      from: m[6].replace(/__/g, '/'),
      at: when(Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`)),
    }))
    .sort((a, b) => b.name.localeCompare(a.name))
}

/** read_file 读「回收站/<文件名>」：只认回收站里真有的文件名，别的路径照旧不让碰 */
export function readTrash(book: Book, name: string): string | null {
  const file = name.replace(/^回收站\//, '')
  if (!file || file.includes('/') || file.includes('..')) return null
  const full = join(book.dir, TRASH, file)
  return existsSync(full) ? readFileSync(full, 'utf8') : null
}
