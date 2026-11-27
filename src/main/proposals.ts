// AI 的修改提议。AI 没有任何写盘工具，它能做的只是「提议」：
//   propose_edit → 一组 find/replace，每个 find 必须在原文里恰好出现一次
//   propose_new_file → 一个新文件
//   propose_delete → 删一个文件（作者点「删掉」才挪进书的回收站，能撤销、能找回）
// 提议存在 .studio/提议/<id>.json。作者在界面里逐块接受 / 拒绝 / 手改，点「应用」才落盘（applyProposal，只有界面能调）。
//
// rebase：AI 提议期间作者又改了原文，就在新原文上把 find/replace 重新套一遍；套不上的块标成冲突，
//         绝不悄悄应用。
// 作废：作者用了同一文件上的某条提议，别的待审提议一处都套不上了（或者是同一章的另一份整章稿），
//       就标成作废，不再挂着等审（retireSuperseded）。

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { diffArrays } from 'diff'
import {
  KIND_LABEL,
  type Book,
  type Edit,
  type Proposal,
  type ProposalOutcome,
  type ProposalReview,
  type SearchHit,
} from '@shared/types'
import { relOf, safePath } from './paths'
import { saveSnapshot } from './snapshots'
import { trashDoc, untrashDoc } from './content'
import { copiedFrom } from './refs/check'
import { splitSentences } from '@shared/diff'
import { splitFrontmatter } from '@shared/text'
import { formatBody } from '@shared/format'
import { checkProposalLimits, resolveBookLimits } from '@shared/limits'
import { parseTable, replaceTable, TABLE_FILES, tableIssues } from '@shared/table'
import { hashText } from './hash'

export { hashText }

const dirOf = (book: Book) => safePath(book.dir, '.studio/提议', { allowReserved: true })

function count(hay: string, needle: string): number {
  if (!needle) return 0
  let n = 0
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) n++
  return n
}

export class EditError extends Error {}

/**
 * 把一组 find/replace 套到原文上（纯函数）。每个 find 必须恰好出现一次、互不重叠；
 * 不满足就抛 EditError，消息直接回给模型让它改。
 */
export function applyEdits(text: string, edits: Edit[]): string {
  if (!edits.length) throw new EditError('edits 是空的')
  const spans = edits.map((e, i) => {
    if (!e.find) throw new EditError(`第 ${i + 1} 处的 find 是空的`)
    const n = count(text, e.find)
    if (n === 0)
      throw new EditError(
        `第 ${i + 1} 处的 find 在原文里找不到：「${e.find.slice(0, 40)}」。find 必须一字不差地摘自原文（先 read_file 看原文）。`,
      )
    if (n > 1)
      throw new EditError(
        `第 ${i + 1} 处的 find 在原文里出现了 ${n} 次：「${e.find.slice(0, 40)}」。请带上前后文，让它只出现一次。`,
      )
    const from = text.indexOf(e.find)
    return { from, to: from + e.find.length, replace: e.replace, i }
  })
  spans.sort((a, b) => a.from - b.from)
  for (let k = 1; k < spans.length; k++)
    if (spans[k].from < spans[k - 1].to)
      throw new EditError(`第 ${spans[k - 1].i + 1} 处和第 ${spans[k].i + 1} 处改的是同一段，合成一处再提`)
  let out = ''
  let pos = 0
  for (const s of spans) {
    out += text.slice(pos, s.from) + s.replace
    pos = s.to
  }
  return out + text.slice(pos)
}

/**
 * 原文变了：把能套上的 edit 重新套，套不上的记成冲突（纯函数）。
 * 套得上 = find 在现在的原文里还只出现一次，而且它要改的那几句从提议时（base）到现在没被动过、紧挨着也没插进新东西。
 * 光看 find 还在不够：find 常常只是个小标题，别的改动已经在标题下面写满了，再往下插一段就成了两版拼在一起。
 * 按句子比（换行单独算一个）：同一句两边都改了算冲突；有一边是插入的，挨着或者中间只隔着换行也算（谁前谁后说不清）。
 */
export function rebaseEdits(base: string, current: string, edits: Edit[]): { text: string; conflicts: number[] } {
  const tokens = splitSentences(base)
  const starts = [0]
  for (const t of tokens) starts.push(starts[starts.length - 1] + t.length)
  const changed = changedRanges(tokens, splitSentences(current))
  const ok: Edit[] = []
  const conflicts: number[] = []
  edits.forEach((e, i) => {
    const r = editRange(base, starts, e)
    if (r && !changed.some((c) => clash(tokens, r, c)) && count(current, e.find) === 1) ok.push(e)
    else conflicts.push(i)
  })
  // 剩下的互相重叠也算冲突（极少见）
  try {
    return { text: ok.length ? applyEdits(current, ok) : current, conflicts }
  } catch {
    return { text: current, conflicts: edits.map((_, i) => i) }
  }
}

/** 区间都是 base 里第几句到第几句（左闭右开）；纯插入是空区间 [i, i) */
type Span = [number, number]

/** base 到 current 动过的句子；先删后插、先插后删都算换掉那几句 */
function changedRanges(base: string[], current: string[]): Span[] {
  const out: Span[] = []
  let i = 0
  let prev: 'added' | 'removed' | null = null
  for (const part of diffArrays(base, current)) {
    const n = part.count ?? part.value.length
    if (part.removed) {
      if (prev === 'added') out[out.length - 1] = [i, i + n]
      else out.push([i, i + n])
      i += n
      prev = 'removed'
    } else if (part.added) {
      if (prev !== 'removed') out.push([i, i])
      prev = 'added'
    } else {
      i += n
      prev = null
    }
  }
  return out
}

/** 这处 edit 在 base 里真正动到的句子：去掉 find 和 replace 首尾相同的字，再扩到整句；在句子边界上的纯插入是空区间 */
function editRange(base: string, starts: number[], e: Edit): Span | null {
  const from = base.indexOf(e.find)
  if (from < 0 || base.indexOf(e.find, from + 1) >= 0) return null
  const max = Math.min(e.find.length, e.replace.length)
  let pre = 0
  while (pre < max && e.find[pre] === e.replace[pre]) pre++
  let suf = 0
  while (suf < max - pre && e.find[e.find.length - 1 - suf] === e.replace[e.replace.length - 1 - suf]) suf++
  const lo = from + pre
  const hi = from + e.find.length - suf
  // 第几句盖住这个位置（starts 末尾那个是全文长度）
  const at = (pos: number) => {
    let t = 0
    while (t + 2 < starts.length && starts[t + 1] <= pos) t++
    return t
  }
  if (lo === hi) {
    const edge = starts.indexOf(lo)
    return edge >= 0 ? [edge, edge] : [at(lo), at(lo) + 1]
  }
  let end = at(lo) + 1
  while (starts[end] < hi) end++
  return [at(lo), end]
}

function clash(tokens: string[], a: Span, b: Span): boolean {
  if (a[0] < b[1] && b[0] < a[1]) return true
  // 两边都是改句子、又不重叠：各改各的
  if (a[0] < a[1] && b[0] < b[1]) return false
  const [lo, hi] = a[1] <= b[0] ? [a[1], b[0]] : [b[1], a[0]]
  return tokens.slice(lo, hi).every((t) => t === '\n')
}

// ── 存取 ──

function write(book: Book, p: Proposal) {
  const dir = dirOf(book)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${p.id}.json`)
  writeFileSync(`${path}.tmp`, JSON.stringify(p, null, 2))
  renameSync(`${path}.tmp`, path)
}

/** 提议存好以后补上和参考书的对照（查重在调用方做，这里只存） */
export function annotateProposal(book: Book, id: string, patch: Pick<Proposal, 'refCheck'>): Proposal {
  const p = { ...getProposal(book, id), ...patch }
  write(book, p)
  return p
}

export function getProposal(book: Book, id: string): Proposal {
  if (!/^[\w-]{8,64}$/.test(id)) throw new Error(`提议 id 不对：${id}`)
  const path = join(dirOf(book), `${id}.json`)
  if (!existsSync(path)) throw new Error('这条提议找不到了')
  return JSON.parse(readFileSync(path, 'utf8')) as Proposal
}

export function listProposals(
  book: Book,
  opts: { path?: string; pending?: boolean; threadId?: string } = {},
): Proposal[] {
  const dir = dirOf(book)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      try {
        return JSON.parse(readFileSync(join(dir, f), 'utf8')) as Proposal
      } catch {
        return null
      }
    })
    .filter((p): p is Proposal => !!p)
    .filter(
      (p) =>
        (!opts.path || p.path === opts.path) &&
        (!opts.pending || p.status === 'pending') &&
        (!opts.threadId || p.threadId === opts.threadId),
    )
    .sort((a, b) => a.createdAt - b.createdAt)
}

// ── 提出（agent 工具调用）──

export function proposeEdit(book: Book, path: string, edits: Edit[], rationale: string, threadId: string): Proposal {
  const full = safePath(book.dir, path)
  if (!existsSync(full)) throw new EditError(`没有这个文件：${path}。要新建文件用 propose_new_file`)
  const base = readFileSync(full, 'utf8')
  const next = applyEdits(base, edits)
  if (next === base) throw new EditError('改完和原文一模一样')
  guardLimits(book, path, base, next)
  guardTables(book, full, base, next)
  const p: Proposal = {
    id: crypto.randomUUID(),
    kind: 'edit',
    path,
    baseHash: hashText(base),
    baseText: base,
    newText: next,
    edits,
    rationale,
    threadId,
    createdAt: Date.now(),
    status: 'pending',
  }
  write(book, p)
  return p
}

/** 字数硬卡（第二层）：超了就退回给模型，消息里说清超多少、怎么改 */
function guardLimits(book: Book, path: string, before: string | null, after: string) {
  const issues = checkProposalLimits(path, before, after, resolveBookLimits(book))
  if (issues.length) throw new EditError(issues.join('；'))
}

/**
 * 表格硬卡：伏笔表、时间线改完程序得认得出（写作包的「没兑现的伏笔」和表格视图都靠它），不然退回，消息里说清怎么改。
 * 只卡 AI 的提议：作者在表格视图里改是直接存盘，不走这里。路径按书内规范写法查，「./伏笔.md」也算。
 */
function guardTables(book: Book, full: string, before: string | null, after: string) {
  const issues = tableIssues(relOf(book.dir, full), before, after)
  if (issues.length) throw new EditError(issues.join('\n'))
}

/**
 * 模型提议新建文件（propose_new_file）。正文下不行：新的一章由写手交稿时出「新建第 N 章」的提议（proposeNewChapter），
 * 模型自己凑的占位文件格式不对，作者接受了也是一章空架子。
 */
export function proposeNewFile(
  book: Book,
  path: string,
  content: string,
  rationale: string,
  threadId: string,
): Proposal {
  if (path.startsWith('正文/'))
    throw new EditError(
      '正文下不能直接新建文件。要写新的一章就调 write_chapter：章节还没建也行，写手照章纲写完会交一条「新建第 N 章」的提议（title 填章名）。',
    )
  if (!/^(大纲|设定|材料)\//.test(path)) throw new EditError('新文件只能放在 大纲/ 设定/ 材料/ 下面')
  return newFileProposal(book, path, content, rationale, threadId)
}

/** 写手给还没建的章交的稿：一条新建章节的提议，文件名和 frontmatter 由 content.ts 的 planChapter / chapterFile 定 */
export function proposeNewChapter(
  book: Book,
  path: string,
  content: string,
  rationale: string,
  threadId: string,
): Proposal {
  if (!/^正文\/[^/]+\/\d{1,6}(-[^/]*)?\.md$/.test(path)) throw new EditError(`不是章节文件的路径：${path}`)
  return newFileProposal(book, path, content, rationale, threadId)
}

function newFileProposal(book: Book, path: string, content: string, rationale: string, threadId: string): Proposal {
  const full = safePath(book.dir, path)
  if (!path.endsWith('.md')) throw new EditError('只能提议新建 .md 文件')
  if (existsSync(full)) throw new EditError(`已经有这个文件了：${path}。要改它用 propose_edit`)
  guardLimits(book, path, null, content)
  guardTables(book, full, null, content)
  const p: Proposal = {
    id: crypto.randomUUID(),
    kind: 'new',
    path,
    baseHash: hashText(''),
    baseText: '',
    newText: content,
    edits: [],
    rationale,
    threadId,
    createdAt: Date.now(),
    status: 'pending',
  }
  write(book, p)
  return p
}

/**
 * 能删的：章节、章纲、卷纲、设定卡、材料。总纲、作者要求、伏笔表、时间线、大纲改动记录这些是书的骨架，
 * 删了界面和写手都要找它，不让删。伏笔表、时间线连行也不让删（guardTables）：伏笔不用了改状态「作废」。
 */
const DELETABLE = /^(正文\/[^/]+\/\d{1,6}(-[^/]*)?\.md|大纲\/(章纲|卷纲)\/[^/]+\.md|设定\/.+\.md|材料\/.+\.md)$/

/** 模型提议删一个文件（propose_delete）：存下删之前的内容，作者点「删掉」才挪进回收站 */
export function proposeDelete(book: Book, path: string, rationale: string, threadId: string): Proposal {
  if (!DELETABLE.test(path))
    throw new EditError(
      `${path} 不能删：只能删章节（正文/卷/章.md）、章纲、卷纲、设定卡、材料。总纲、作者要求、伏笔表、时间线是书的骨架，不能删，要改用 propose_edit。` +
        `伏笔表、时间线里的行也别删：${TABLE_FILES['伏笔.md'].keep}；时间线${TABLE_FILES['时间线.md'].keep}。`,
    )
  const full = safePath(book.dir, path)
  if (!existsSync(full)) throw new EditError(`没有这个文件：${path}（用 list_files 看看路径）`)
  const same = listProposals(book, { path, pending: true }).find((p) => p.kind === 'delete')
  if (same) throw new EditError(`已经提议删 ${path} 了（id=${same.id}），还在等作者审，别重复提`)
  const base = readFileSync(full, 'utf8')
  const p: Proposal = {
    id: crypto.randomUUID(),
    kind: 'delete',
    path,
    baseHash: hashText(base),
    baseText: base,
    newText: '',
    edits: [],
    rationale,
    threadId,
    createdAt: Date.now(),
    status: 'pending',
  }
  write(book, p)
  return p
}

// ── 审阅（界面调）──

/** 给审阅界面：现在的原文、套到现在原文上的提议结果、冲突的块 */
export function reviewProposal(book: Book, id: string): ProposalReview {
  const p = getProposal(book, id)
  const full = safePath(book.dir, p.path)
  const current = existsSync(full) ? readFileSync(full, 'utf8') : ''
  if (p.kind === 'new')
    return { proposal: p, current, proposed: p.newText, currentHash: hashText(current), conflicts: [] }
  // 删文件：待审的给现在的内容（作者看的就是要删的这一版），处理过的给当时的内容
  if (p.kind === 'delete')
    return {
      proposal: p,
      current: p.status === 'pending' ? current : p.baseText,
      proposed: '',
      currentHash: hashText(current),
      conflicts: [],
    }
  if (hashText(current) === p.baseHash)
    return { proposal: p, current, proposed: p.newText, currentHash: p.baseHash, conflicts: [] }
  // 已经处理过的（含自动应用的）：现在的文件就是改完的样子，比不出东西；给当时的原文 → 当时提的
  if (p.status === 'resolved')
    return {
      proposal: p,
      current: p.baseText,
      proposed: appliedText(p),
      currentHash: hashText(p.baseText),
      conflicts: [],
    }
  // 替换、排版：原文变了就在新原文上重算一遍，不存在冲突
  if (p.recompute)
    return {
      proposal: p,
      current,
      proposed: recompute(current, p.recompute),
      currentHash: hashText(current),
      conflicts: [],
    }
  const { text, conflicts } = rebaseEdits(p.baseText, current, p.edits)
  return { proposal: p, current, proposed: text, currentHash: hashText(current), conflicts }
}

/**
 * 应用审阅结果。只有界面能调：agent 那边没有这个函数的引用。
 * expectedHash 是界面打开审阅时文件的样子，对不上说明这期间文件又被改了，拒绝写，让界面重新审。
 * 返回同一文件上因此作废的别的提议有几条（见 retireSuperseded）。
 */
export function applyProposal(
  book: Book,
  id: string,
  finalText: string,
  expectedHash: string,
  outcome: ProposalOutcome,
): number {
  const p = getProposal(book, id)
  if (p.status !== 'pending') throw new Error('这条提议已经处理过了')
  if (p.kind === 'delete') return applyDelete(book, p, expectedHash, outcome)
  const full = safePath(book.dir, p.path)
  const current = existsSync(full) ? readFileSync(full, 'utf8') : ''
  if (hashText(current) !== expectedHash) throw new Error('审阅期间文件又被改过了，请重新打开这条提议')
  if (finalText !== current) {
    if (current) saveSnapshot(book, p.path, 'human', current)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(`${full}.tmp`, finalText)
    renameSync(`${full}.tmp`, full)
    const src = p.source === 'format' ? 'format' : p.source === 'replace' ? 'human' : 'ai'
    saveSnapshot(
      book,
      p.path,
      src,
      finalText,
      p.source === 'replace'
        ? '整书替换'
        : outcome.auto
          ? '自动应用'
          : outcome.rejected
            ? `收${outcome.accepted}拒${outcome.rejected}`
            : undefined,
    )
  }
  write(book, { ...p, status: 'resolved', outcome, resolvedAt: Date.now() })
  if (outcome.reasons.length && (p.source ?? 'ai') === 'ai') noteTaste(book, p.path, outcome.reasons)
  // 大纲是活的，但改了要记一笔：哪天、改了哪个、为什么、收拒几处（程序记，不经模型）
  if (finalText !== current && p.path.startsWith('大纲/')) noteOutlineChange(book, p, outcome)
  return retireSuperseded(book, p.path).length
}

/**
 * 删除提议：outcome.accepted > 0 就删（挪进回收站，记下在回收站里叫什么，撤销时挪回来），否则文件不动。
 * 不存快照：内容在回收站里，提议里也存着删之前的样子（baseText）。文件已经不在了就只把提议标成处理过。
 */
function applyDelete(book: Book, p: Proposal, expectedHash: string, outcome: ProposalOutcome): number {
  const full = safePath(book.dir, p.path)
  const current = existsSync(full) ? readFileSync(full, 'utf8') : null
  if (current !== null && hashText(current) !== expectedHash)
    throw new Error('审阅期间文件又被改过了，请重新打开这条提议')
  const trashedAs = outcome.accepted > 0 && current !== null ? trashDoc(book, p.path) : undefined
  write(book, { ...p, status: 'resolved', outcome, resolvedAt: Date.now(), ...(trashedAs && { trashedAs }) })
  if (!trashedAs) return 0
  if (p.path.startsWith('大纲/')) noteOutlineChange(book, p, outcome)
  return retireSuperseded(book, p.path).length
}

/** 提议当时要把文件改成的样子（在提议时的原文上算） */
function appliedText(p: Proposal): string {
  return p.recompute ? recompute(p.baseText, p.recompute) : p.newText
}

/** 自动模式的结果：应用了，或者为什么没应用（等作者审） */
export type AutoOutcome = { applied: true; retired: number } | { applied: false; why: string }

/**
 * 自动模式：作者在会话里开了「自动」，程序替作者把这条提议整条接受，和作者点「全部接受、应用」一样
 * （改前改后存快照、大纲记一笔、同一文件上用不上的作废）。模型自己还是没有应用的能力，开关在作者手里。
 * 这几种照旧等作者审：改作者要求（那是管 AI 的规矩）、和参考书撞句或改字照抄、照搬超过红线（含用了同一本书 3 个以上的名字）、原文已经对不上、
 * 删章节正文（作者写的东西最金贵，删前让作者自己点一下）。
 * 只用了参考书一两个名字的照常应用，卡片和审阅里看得到提醒。删章纲、设定卡这些照常替作者删（挪进回收站，能一键撤销）。
 */
export function autoApply(book: Book, id: string): AutoOutcome {
  const p = getProposal(book, id)
  if (p.status !== 'pending') return { applied: false, why: '已经处理过了' }
  if (p.path === '作者要求.md') return { applied: false, why: '作者要求是管 AI 的规矩，自动模式也等作者自己审' }
  if (p.kind === 'delete') return autoDelete(book, p)
  if (copiedFrom(p.refCheck))
    return {
      applied: false,
      why: p.refCheck?.level === 'red' ? '照搬参考书超过红线，等作者审' : '和参考书撞句，等作者审',
    }
  const r = reviewProposal(book, id)
  if (r.conflicts.length)
    return { applied: false, why: `有 ${r.conflicts.length} 处要改的原文已经变了，套不上，等作者审` }
  const count = p.kind === 'new' || p.recompute ? 1 : Math.max(1, p.edits.length)
  const retired = applyProposal(book, id, r.proposed, r.currentHash, {
    accepted: count,
    rejected: 0,
    edited: 0,
    reasons: [],
    auto: true,
  })
  // 模型在工具结果里已经知道应用了，下一轮不用再报
  write(book, { ...getProposal(book, id), reported: true })
  return { applied: true, retired }
}

function autoDelete(book: Book, p: Proposal): AutoOutcome {
  if (p.path.startsWith('正文/')) return { applied: false, why: '删章节正文等作者自己点' }
  const full = safePath(book.dir, p.path)
  if (!existsSync(full)) return { applied: false, why: '这个文件已经不在了' }
  if (hashText(readFileSync(full, 'utf8')) !== p.baseHash)
    return { applied: false, why: '提议之后这个文件又改过了，等作者审' }
  const retired = applyProposal(book, p.id, '', p.baseHash, {
    accepted: 1,
    rejected: 0,
    edited: 0,
    reasons: [],
    auto: true,
  })
  write(book, { ...getProposal(book, p.id), reported: true })
  return { applied: true, retired }
}

/**
 * 撤销一条自动应用的提议：文件还是当时应用完的样子才撤（改的回到原文，新建的挪进回收站，删掉的从回收站挪回原处）。
 * 之后又改过（作者手改、AI 又改了）就不撤，让作者去「历史」里挑一版。撤了下一轮告诉主助手。
 * 删掉的文件不管是自动删的还是作者点的，都能一键放回。
 */
export function revertProposal(book: Book, id: string): void {
  const p = getProposal(book, id)
  const undoable =
    p.status === 'resolved' &&
    !!p.outcome &&
    !p.supersededBy &&
    (p.outcome.auto || (p.kind === 'delete' && p.outcome.accepted > 0))
  if (!undoable || !p.outcome) throw new Error('只有自动应用的提议和删掉的文件能一键撤销')
  if (p.outcome.reverted) throw new Error('已经撤销过了')
  if (p.kind === 'delete') {
    const full = safePath(book.dir, p.path)
    if (existsSync(full))
      throw new Error(`${p.path} 后来又有了同名文件，没法放回去；删掉的那份还在回收站（书文件夹 .studio/回收站）`)
    // 回收站里找不到了（作者清过）就用提议里存的、删之前的内容放回去
    if (!(p.trashedAs && untrashDoc(book, p.trashedAs, p.path))) {
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(`${full}.tmp`, p.baseText)
      renameSync(`${full}.tmp`, full)
    }
    write(book, { ...p, outcome: { ...p.outcome, reverted: Date.now() }, reported: false })
    return
  }
  const full = safePath(book.dir, p.path)
  const current = existsSync(full) ? readFileSync(full, 'utf8') : null
  if (current === null || current !== appliedText(p))
    throw new Error('这个文件之后又改过了（你手改的，或者 AI 又改了），没法一键撤销；打开「历史」（⌘⇧H）挑一版退回')
  if (p.kind === 'new') trashDoc(book, p.path)
  else {
    saveSnapshot(book, p.path, 'restore', current, '撤销自动应用前')
    writeFileSync(`${full}.tmp`, p.baseText)
    renameSync(`${full}.tmp`, full)
  }
  write(book, { ...p, outcome: { ...p.outcome, reverted: Date.now() }, reported: false })
}

/**
 * 作者用了一条提议以后，同一个文件上还在待审、已经用不上的提议作废，不再挂在横幅和会话卡片上等审：
 *   - 改原文的：要改的地方都被改过了，一处也套不上（rebaseEdits 全是冲突）
 *   - 新建文件的：文件已经有了
 *   - 写手的整章稿：同一章后来用了另一份整章稿
 *   - 文件被删了（用了删除提议）：之前提的改它、删它的都作废；新建的不算（删了正好能建）
 * 只有提出以后作者又用过同一文件上的别的提议才作废；作者自己手改撞上的不算，审阅时照常标冲突。
 * 排版、整书替换在新原文上重算，不作废；待审的删除不会因为文件被改过就作废。path 不给就整本书查一遍（打开书时整理旧数据）。
 */
export function retireSuperseded(book: Book, path?: string): Proposal[] {
  const all = listProposals(book, path ? { path } : {})
  const retired: Proposal[] = []
  for (const file of new Set(all.filter((p) => p.status === 'pending').map((p) => p.path))) {
    const same = all.filter((p) => p.path === file)
    // 真用上了的（收了或手改了至少一处），按应用的先后排
    const applied = same
      .filter(
        (p) => p.status === 'resolved' && !p.supersededBy && p.outcome && p.outcome.accepted + p.outcome.edited > 0,
      )
      .sort((a, b) => (a.resolvedAt ?? 0) - (b.resolvedAt ?? 0))
    const full = safePath(book.dir, file)
    if (!applied.length) continue
    const gone = !existsSync(full)
    const current = gone ? '' : readFileSync(full, 'utf8')
    for (const p of same.filter((x) => x.status === 'pending')) {
      // 提出以后（同一毫秒也算）用上的
      const later = applied.filter((a) => (a.resolvedAt ?? 0) >= p.createdAt)
      const by = overtakenBy(p, later, gone, current)
      if (!by) continue
      const outcome: ProposalOutcome = { accepted: 0, rejected: Math.max(1, p.edits.length), edited: 0, reasons: [] }
      const done: Proposal = { ...p, status: 'resolved', outcome, resolvedAt: Date.now(), supersededBy: by.id }
      write(book, done)
      retired.push(done)
    }
  }
  return retired
}

/** 待审的 p 被哪条（提出以后用上的）提议顶掉了；没被顶掉是 undefined。gone：文件现在不在了 */
function overtakenBy(p: Proposal, later: Proposal[], gone: boolean, current: string): Proposal | undefined {
  if (gone) return p.kind === 'new' ? undefined : later.filter((a) => a.kind === 'delete').at(-1)
  if (p.kind === 'delete') return undefined
  if (p.kind === 'new') return later.at(-1)
  if (p.recompute)
    return p.recompute.type === 'body' ? later.filter((a) => a.recompute?.type === 'body').at(-1) : undefined
  return p.edits.length && rebaseEdits(p.baseText, current, p.edits).conflicts.length === p.edits.length
    ? later.at(-1)
    : undefined
}

export const OUTLINE_LOG = '大纲改动记录.md'
const LOG_HEAD = ['日期', '文件', '为什么改', '结果']

function noteOutlineChange(book: Book, p: Proposal, o: ProposalOutcome) {
  const full = safePath(book.dir, OUTLINE_LOG)
  const text = existsSync(full)
    ? readFileSync(full, 'utf8')
    : '# 大纲改动记录\n\n（应用大纲的修改提议时自动记一行：哪天、改了哪个文件、为什么改、收拒几处。手改大纲不记，想记可以自己加一行。）\n'
  const rows = parseTable(text)?.rows ?? []
  const d = new Date()
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const result =
    (o.auto ? '自动应用' : '') +
    (p.kind === 'delete'
      ? '删除（挪进回收站）'
      : [o.accepted && `收 ${o.accepted}`, o.rejected && `拒 ${o.rejected}`, o.edited && `手改 ${o.edited}`]
          .filter(Boolean)
          .join('，') || '应用')
  writeFileSync(`${full}.tmp`, replaceTable(text, LOG_HEAD, [...rows, [day, p.path, p.rationale, result]]))
  renameSync(`${full}.tmp`, full)
}

export function discardProposal(book: Book, id: string, reason?: string) {
  const p = getProposal(book, id)
  if (p.status !== 'pending') return
  const outcome: ProposalOutcome = {
    accepted: 0,
    rejected: Math.max(1, p.edits.length),
    edited: 0,
    reasons: reason ? [reason] : [],
  }
  write(book, { ...p, status: 'resolved', outcome, resolvedAt: Date.now() })
  // 不让删的理由（「这章还要」）不是文风口味，不记进作者要求；下一轮照样告诉 AI
  if (reason && p.kind !== 'delete') noteTaste(book, p.path, [reason])
}

/** 拒绝理由先记进 作者要求.md 的「待确认口味」，作者确认后才挪去禁用词/长期要求 */
function noteTaste(book: Book, path: string, reasons: string[]) {
  const file = join(book.dir, '作者要求.md')
  if (!existsSync(file)) return
  const text = readFileSync(file, 'utf8')
  const day = new Date().toLocaleDateString('zh-CN')
  const lines = reasons.map((r) => `- ${day}｜${path.split('/').pop()?.replace(/\.md$/, '')}｜${r}`).join('\n')
  const head = /^##\s*待确认口味.*$/m.exec(text)
  let next: string
  if (head) {
    // 插到这一节的末尾（下一个 ## 之前）
    const after = head.index + head[0].length
    const nextHead = text.slice(after).search(/^##\s/m)
    const at = nextHead < 0 ? text.length : after + nextHead
    next = `${text.slice(0, at).trimEnd()}\n${lines}\n\n${text.slice(at)}`.trimEnd() + '\n'
  } else next = `${text.trimEnd()}\n\n## 待确认口味\n${lines}\n`
  writeFileSync(file, next)
}

/** 顶掉它的那条是不是删除提议 */
function deletedBy(book: Book, id: string): boolean {
  try {
    return getProposal(book, id).kind === 'delete'
  } catch {
    return false
  }
}

/** 这段对话里处理完、还没告诉 AI 结果的提议；取出后标成已告知 */
export function takeUnreportedOutcomes(book: Book, threadId: string): string[] {
  const done = listProposals(book, { threadId }).filter((p) => p.status === 'resolved' && !p.reported)
  for (const p of done) write(book, { ...p, reported: true })
  return done.map((p) => {
    const o = p.outcome!
    const name = p.path.split('/').pop()?.replace(/\.md$/, '')
    if (p.supersededBy)
      return `${name}：这条没用上，${deletedBy(book, p.supersededBy) ? '这个文件已经删了' : '作者用了同一处的另一条提议'}，这条作废了`
    if (p.kind === 'delete') {
      if (o.reverted)
        return `删 ${p.path}：${o.auto ? '自动模式删了，但作者撤销了' : '作者删了又撤销了'}，文件放回了原处`
      if (o.accepted) return `删 ${p.path}：作者同意了，已经删了（挪进了回收站）`
      return `删 ${p.path}：作者没让删，文件还在${o.reasons.length ? `，理由：${o.reasons.join('；')}` : ''}`
    }
    if (o.reverted) return `${name}：自动应用了，但作者撤销了，文件回到了改之前的样子（新建的挪进了回收站）`
    const parts = [
      `${name}：接受 ${o.accepted} 处、拒绝 ${o.rejected} 处${o.edited ? `、作者手改 ${o.edited} 处` : ''}`,
    ]
    if (o.reasons.length) parts.push(`拒绝理由：${o.reasons.join('；')}`)
    return parts.join('，')
  })
}

/**
 * 这段对话里还在等作者审的提议，每轮开头告诉主助手。没审的不生效，文件里看不到：
 * 不说的话它会以为没提上，去翻目录找，或者再提一遍。
 */
export function pendingNote(book: Book, threadId: string): string {
  const list = listProposals(book, { threadId, pending: true })
  if (!list.length) return ''
  const shown = list
    .slice(-8)
    .map(
      (p) =>
        `- ${KIND_LABEL[p.kind]} ${p.path}：${p.rationale.length > 40 ? `${p.rationale.slice(0, 40)}…` : p.rationale}`,
    )
  const more = list.length > 8 ? `\n- 还有更早的 ${list.length - 8} 条` : ''
  return `（你之前提的、作者还没审的提议。没审的不生效，文件里看不到；别重复提，要用到它们就请作者先去审：\n${shown.join('\n')}${more}）`
}

// ── 作者自己发起的批量改动（整书替换、一键排版）也走提议，统一在 diff 里审 ──

function recompute(current: string, spec: NonNullable<Proposal['recompute']>): string {
  if (spec.type === 'replace') return current.split(spec.find).join(spec.replace)
  // 排版、整章正文都只动正文，frontmatter 原样
  const { rawFront, body } = splitFrontmatter(current)
  const head = rawFront === null ? '' : current.slice(0, current.length - body.length)
  if (spec.type === 'body') return withBody(head, spec.body)
  // 正文开头和 frontmatter 之间那几个换行原样留着
  const lead = /^\n*/.exec(body)![0]
  return head + lead + formatBody(body.slice(lead.length))
}

/** frontmatter 后面空一行接正文，末尾留一个换行（和编辑器存的样子一致） */
const withBody = (head: string, body: string) => `${head}${head ? '\n' : ''}${body.trim()}\n`

function proposeDerived(
  book: Book,
  path: string,
  spec: { type: 'replace'; find: string; replace: string } | { type: 'format' },
  rationale: string,
): Proposal | null {
  const full = safePath(book.dir, path)
  if (!existsSync(full)) return null
  const base = readFileSync(full, 'utf8')
  const next = recompute(base, spec)
  if (next === base) return null
  const p: Proposal = {
    id: crypto.randomUUID(),
    kind: 'edit',
    path,
    baseHash: hashText(base),
    baseText: base,
    newText: next,
    edits: [],
    rationale,
    threadId: '',
    createdAt: Date.now(),
    status: 'pending',
    source: spec.type,
    recompute: spec,
  }
  write(book, p)
  return p
}

export function proposeReplace(book: Book, find: string, replace: string, paths: string[]): [string, string][] {
  if (!find) throw new Error('要找的内容不能为空')
  return paths
    .map(
      (path) =>
        [
          path,
          proposeDerived(book, path, { type: 'replace', find, replace }, `整书替换：「${find}」→「${replace}」`),
        ] as const,
    )
    .filter((x): x is readonly [string, Proposal] => !!x[1])
    .map(([path, p]) => [path, p.id])
}

export function proposeFormat(book: Book, path: string): string | null {
  return proposeDerived(book, path, { type: 'format' }, '一键排版：全角标点、省略号破折号、引号、段间空行')?.id ?? null
}

/** 整书搜索（替换前预览） */
export function searchBook(book: Book, query: string, scope?: string): SearchHit[] {
  if (!query) return []
  const walk = (dir: string): string[] =>
    existsSync(join(book.dir, dir))
      ? readdirSync(join(book.dir, dir), { withFileTypes: true }).flatMap((e) =>
          e.name.startsWith('.')
            ? []
            : e.isDirectory()
              ? walk(`${dir}/${e.name}`)
              : e.name.endsWith('.md')
                ? [`${dir}/${e.name}`]
                : [],
        )
      : []
  const roots = scope ? [scope.replace(/\/$/, '')] : ['正文', '大纲', '设定', '材料']
  const files = [
    ...roots.flatMap(walk),
    ...(scope ? [] : ['伏笔.md', '时间线.md', '作者要求.md', OUTLINE_LOG].filter((f) => existsSync(join(book.dir, f)))),
  ]
  return files
    .map((path): SearchHit => {
      const lines = readFileSync(safePath(book.dir, path), 'utf8').split('\n')
      const samples: SearchHit['samples'] = []
      let n = 0
      lines.forEach((line, i) => {
        const c = line.split(query).length - 1
        if (!c) return
        n += c
        if (samples.length < 3) samples.push({ line: i + 1, text: line.trim().slice(0, 100) })
      })
      return { path, count: n, samples }
    })
    .filter((h) => h.count > 0)
}

/**
 * 写手交的整章正文：frontmatter 不动，正文整段换成写手写的。作者在审阅里照常逐处收拒、手改。
 * 作者在写手写的时候又改了这章，审阅时在新原文上重算（recompute: body），不会冲突。
 * 字数照样硬卡：超了抛 EditError，调用方决定要不要让写手压一压再交。
 */
export function proposeBody(book: Book, path: string, body: string, rationale: string, threadId: string): Proposal {
  if (!path.startsWith('正文/')) throw new EditError(`整章正文只能交给 正文/ 下的章节：${path}`)
  const full = safePath(book.dir, path)
  if (!existsSync(full)) throw new EditError(`没有这个章节：${path}`)
  if (!body.trim()) throw new EditError('正文是空的')
  const base = readFileSync(full, 'utf8')
  const spec = { type: 'body' as const, body: body.trim() }
  const next = recompute(base, spec)
  if (next === base) throw new EditError('写出来和现在的正文一模一样')
  guardLimits(book, path, base, next)
  const p: Proposal = {
    id: crypto.randomUUID(),
    kind: 'edit',
    path,
    baseHash: hashText(base),
    baseText: base,
    newText: next,
    edits: [],
    rationale,
    threadId,
    createdAt: Date.now(),
    status: 'pending',
    source: 'ai',
    recompute: spec,
  }
  write(book, p)
  return p
}
