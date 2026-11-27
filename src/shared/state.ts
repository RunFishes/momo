// 写一章要用的「现在是什么样」：人物当前状态、没兑现的伏笔，以及从 md 里取一节、去掉模板提示。
// 全是纯函数，主进程拼写作包和测试都用它。

import { parseTable } from './table'
import { splitFrontmatter } from './text'

/** 模板里的提示行，如「（一行一条：- 第 N 章后：……）」，拼给模型之前去掉 */
const HINT = /^\s*（[^）]*）\s*$/

export function stripHints(text: string): string {
  return text
    .split('\n')
    .filter((l) => !HINT.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 去掉 frontmatter、标题、模板提示、空的「- 必守：」这类行之后还有没有字：没有就当这份文件是空模板 */
export function hasContent(md: string): boolean {
  return splitFrontmatter(md)
    .body.split('\n')
    .map((l) => l.trim())
    .some(
      (l) => l && !l.startsWith('#') && !HINT.test(l) && !/^[-*]\s*[^：:]*[：:]\s*$/.test(l) && !/^\d+\.\s*$/.test(l),
    )
}

/**
 * 取 md 里某个二级标题下面的内容，到下一个一级或二级标题为止；标题按开头匹配
 * （「读者这时最想知道什么」能对上「读者这时最想知道什么（可空）」）。没有这节返回 null。
 */
export function sectionOf(md: string, heading: string): string | null {
  const lines = md.split('\n')
  const start = lines.findIndex(
    (l) =>
      /^##\s+/.test(l) &&
      l
        .replace(/^##\s+/, '')
        .trim()
        .startsWith(heading),
  )
  if (start < 0) return null
  let end = start + 1
  while (end < lines.length && !/^#{1,2}\s+/.test(lines[end])) end++
  return stripHints(lines.slice(start + 1, end).join('\n'))
}

export interface StateEntry {
  /** 「第 N 章后」的 N：第 N 章发生的事已经算进去了 */
  after: number
  text: string
}

/** 角色卡「当前状态」一节：一行一条「- 第 N 章后：……」 */
export function parseStates(card: string): StateEntry[] {
  const sec = sectionOf(card, '当前状态')
  if (!sec) return []
  const out: StateEntry[] = []
  for (const line of sec.split('\n')) {
    const m = /^\s*[-*]\s*第\s*(\d+)\s*章后\s*[:：]\s*(.+)$/.exec(line)
    if (m) out.push({ after: Number(m[1]), text: m[2].trim() })
  }
  return out
}

/** 写第 chapter 章时能看到的状态：只取 N < chapter 的最新一条，回头改前面的章节不会看到后面的剧透 */
export function stateBefore(card: string, chapter: number): StateEntry | null {
  const list = parseStates(card).filter((s) => s.after < chapter)
  return list.length ? list.reduce((a, b) => (b.after >= a.after ? b : a)) : null
}

export interface Foreshadow {
  clue: string
  plantedAt: string
  planAt: string
  revealedAt: string
  status: string
}

const DONE = /已揭|已兑现|已收|作废/

/** 伏笔表（伏笔.md）里还没兑现的：「实揭」空着，状态也不是已揭 */
export function openForeshadows(md: string): Foreshadow[] {
  const t = parseTable(md)
  if (!t) return []
  const col = (name: string) => t.headers.findIndex((h) => h.includes(name))
  const [c, p, plan, real, st] = ['线索', '埋于', '计划揭于', '实揭', '状态'].map(col)
  const at = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '')
  return t.rows
    .map((r) => ({
      clue: at(r, c),
      plantedAt: at(r, p),
      planAt: at(r, plan),
      revealedAt: at(r, real),
      status: at(r, st),
    }))
    .filter((f) => f.clue && !f.revealedAt && !DONE.test(f.status))
}

/** 去掉 md 里某个二级标题那一节（标题连内容），如角色卡的「当前状态」、作者要求的「禁用词」 */
export function withoutSection(md: string, heading: string): string {
  const lines = md.split('\n')
  const start = lines.findIndex(
    (l) =>
      /^##\s+/.test(l) &&
      l
        .replace(/^##\s+/, '')
        .trim()
        .startsWith(heading),
  )
  if (start < 0) return md
  let end = start + 1
  while (end < lines.length && !/^#{1,2}\s+/.test(lines[end])) end++
  return [...lines.slice(0, start), ...lines.slice(end)].join('\n').replace(/\n{3,}/g, '\n\n')
}
