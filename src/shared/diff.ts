// 两层中文 diff：先按句子对齐，再在改动的句子里按字比。
// 中文没有空格，按词 diff 不成立；按行 diff 又太粗（网文一段就是一行，改一个字整段标红）。
// 主进程（提议、快照）和界面（审阅、历史比对）共用，纯函数。

import { diffArrays, diffChars } from 'diff'

/** 句末标点；后面紧跟的引号、括号算同一句 */
const END = new Set(['。', '！', '？', '!', '?', '…', '；', ';'])
const CLOSE = new Set(['」', '』', '”', '’', '"', "'", '）', ')', '】', '》'])

/** 切句：所有句子拼起来严格等于原文；换行单独成一个元素 */
export function splitSentences(text: string): string[] {
  const out: string[] = []
  let buf = ''
  const chars = Array.from(text)
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (ch === '\n') {
      if (buf) out.push(buf)
      out.push('\n')
      buf = ''
      continue
    }
    buf += ch
    if (END.has(ch)) {
      // 连着的句末标点（……、！？）和后面的引号括号都吃进来
      while (i + 1 < chars.length && (END.has(chars[i + 1]) || CLOSE.has(chars[i + 1]))) buf += chars[++i]
      out.push(buf)
      buf = ''
    }
  }
  if (buf) out.push(buf)
  return out
}

export type SegKind = 'equal' | 'del' | 'ins'
export interface Seg {
  kind: SegKind
  text: string
}

export interface Hunk {
  id: number
  kind: 'insert' | 'delete' | 'modify'
  /** 在旧文里的字符范围 [fromA, toA) */
  fromA: number
  toA: number
  /** 在新文里的字符范围 [fromB, toB) */
  fromB: number
  toB: number
  aText: string
  bText: string
  /** 这一块内部按字的细分（modify 才有意义；insert/delete 就是一整段） */
  segs: Seg[]
}

/**
 * 字级比对 + 语义清理：两个改动之间只夹着 1–2 个没变的字，就并成一块，
 * 免得「他把符纸按进水里」改成「他把黄符按进碗里」碎成好几截。
 */
export function charSegs(a: string, b: string): Seg[] {
  const raw: Seg[] = diffChars(a, b).map((p) => ({
    kind: p.added ? 'ins' : p.removed ? 'del' : 'equal',
    text: p.value,
  }))
  // 先把「小段相等」吞进前后的改动里
  const merged: Seg[] = []
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i]
    const between = s.kind === 'equal' && Array.from(s.text).length <= 2 && i > 0 && i < raw.length - 1
    if (between && raw[i - 1].kind !== 'equal' && raw[i + 1].kind !== 'equal') {
      merged.push({ kind: 'del', text: s.text }, { kind: 'ins', text: s.text })
    } else merged.push(s)
  }
  // 再把相邻的同类段合并，并把每一串改动整理成「先删后加」
  const out: Seg[] = []
  let del = ''
  let ins = ''
  const flush = () => {
    if (del) out.push({ kind: 'del', text: del })
    if (ins) out.push({ kind: 'ins', text: ins })
    del = ins = ''
  }
  for (const s of merged) {
    if (s.kind === 'del') del += s.text
    else if (s.kind === 'ins') ins += s.text
    else {
      flush()
      const last = out.at(-1)
      if (last?.kind === 'equal') last.text += s.text
      else out.push({ ...s })
    }
  }
  flush()
  return out
}

/** 整篇比对，返回改动块（按位置排好） */
export function diffHunks(a: string, b: string): Hunk[] {
  const sa = splitSentences(a)
  const sb = splitSentences(b)
  const parts = diffArrays(sa, sb)
  const hunks: Hunk[] = []
  let posA = 0
  let posB = 0
  let id = 0
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    const text = p.value.join('')
    if (!p.added && !p.removed) {
      posA += text.length
      posB += text.length
      continue
    }
    // 删掉的句子后面紧跟着加的句子 → 合成一块「改」
    if (p.removed && parts[i + 1]?.added) {
      const added = parts[i + 1].value.join('')
      hunks.push({
        id: id++,
        kind: 'modify',
        fromA: posA,
        toA: posA + text.length,
        fromB: posB,
        toB: posB + added.length,
        aText: text,
        bText: added,
        segs: charSegs(text, added),
      })
      posA += text.length
      posB += added.length
      i++
      continue
    }
    if (p.removed) {
      hunks.push({
        id: id++,
        kind: 'delete',
        fromA: posA,
        toA: posA + text.length,
        fromB: posB,
        toB: posB,
        aText: text,
        bText: '',
        segs: [{ kind: 'del', text }],
      })
      posA += text.length
    } else {
      hunks.push({
        id: id++,
        kind: 'insert',
        fromA: posA,
        toA: posA,
        fromB: posB,
        toB: posB + text.length,
        aText: '',
        bText: text,
        segs: [{ kind: 'ins', text }],
      })
      posB += text.length
    }
  }
  return hunks
}

/** 整篇的统一视图片段：没改的照抄，改了的按字展开（给历史比对、提议预览用） */
export function inlineDiff(a: string, b: string): Seg[] {
  const out: Seg[] = []
  let pos = 0
  const push = (s: Seg) => {
    if (!s.text) return
    const last = out.at(-1)
    if (last && last.kind === s.kind) last.text += s.text
    else out.push({ ...s })
  }
  for (const h of diffHunks(a, b)) {
    push({ kind: 'equal', text: a.slice(pos, h.fromA) })
    h.segs.forEach(push)
    pos = h.toA
  }
  push({ kind: 'equal', text: a.slice(pos) })
  return out
}

/** 改了多少字：加了几个、删了几个（不计空白；按原始字级比对算，不受显示时的合并影响） */
export function diffStats(a: string, b: string): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const p of diffChars(a, b)) {
    const n = p.value.replace(/\s/g, '').length
    if (p.added) added += n
    else if (p.removed) removed += n
  }
  return { added, removed }
}

/**
 * 改了几个字，照人说「改了几个字」的算法：换掉的按长的那边算一次（「三万」改「五万」是 1 个字），加的、删的算各自的字数；空白不算。
 * 主助手改了正文以后要不要重记账看它（错别字之类改不到 20 个字就不叫记账员）。
 */
export function changedChars(a: string, b: string): number {
  let n = 0
  let del = 0
  let ins = 0
  for (const p of diffChars(a, b)) {
    const k = p.value.replace(/\s/g, '').length
    if (p.removed) del += k
    else if (p.added) ins += k
    else {
      n += Math.max(del, ins)
      del = ins = 0
    }
  }
  return n + Math.max(del, ins)
}

// ── 并排审阅（左旧右新，像 VS Code 的对比视图）──
// 网文一段就是一行：先按行对齐，改了的行再按字标出改动；连着的改动行算「一处」，按处取舍。

/** 一边的一行。整行新加 / 整行删掉的 segs 只有一段 equal（靠整行底色表示），改了的行才按字标 */
export interface SideLine {
  no: number
  text: string
  segs: Seg[]
}

/** 并排的一行；某一边是 null = 那边没有这一行（画成斜纹空位） */
export interface DiffRow {
  left: SideLine | null
  right: SideLine | null
  changed: boolean
}

/** 两行像不像（相同的字占比）：用来判断是「改写了这一段」还是「删一段、加一段」 */
function similar(x: string, y: string): boolean {
  if (!x.trim() || !y.trim()) return x.trim() === y.trim()
  let same = 0
  for (const p of diffChars(x, y)) if (!p.added && !p.removed) same += p.value.length
  return (2 * same) / (x.length + y.length) >= 0.4
}

const linesOf = (s: string) => (s === '' ? [] : s.split('\n'))

/** 整篇按行对齐成并排的行 */
export function diffRows(a: string, b: string): DiffRow[] {
  const rows: DiffRow[] = []
  let noA = 1
  let noB = 1
  const same = (text: string) =>
    rows.push({
      left: { no: noA++, text, segs: [{ kind: 'equal', text }] },
      right: { no: noB++, text, segs: [{ kind: 'equal', text }] },
      changed: false,
    })
  const delOnly = (text: string) =>
    rows.push({ left: { no: noA++, text, segs: [{ kind: 'equal', text }] }, right: null, changed: true })
  const addOnly = (text: string) =>
    rows.push({ left: null, right: { no: noB++, text, segs: [{ kind: 'equal', text }] }, changed: true })
  const pair = (x: string, y: string) => {
    const segs = charSegs(x, y)
    rows.push({
      left: { no: noA++, text: x, segs: segs.filter((s) => s.kind !== 'ins') },
      right: { no: noB++, text: y, segs: segs.filter((s) => s.kind !== 'del') },
      changed: true,
    })
  }

  const parts = diffArrays(linesOf(a), linesOf(b))
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k]
    if (!p.added && !p.removed) {
      p.value.forEach(same)
      continue
    }
    const removed = p.removed ? p.value : []
    const added = p.added ? p.value : p.removed && parts[k + 1]?.added ? parts[++k].value : []
    // 删掉的行和加的行配对：像的并排放（改写），往后看一眼认出插进来 / 整段删掉的
    let i = 0
    let j = 0
    while (i < removed.length && j < added.length) {
      if (similar(removed[i], added[j])) pair(removed[i++], added[j++])
      else if (j + 1 < added.length && similar(removed[i], added[j + 1])) addOnly(added[j++])
      else if (i + 1 < removed.length && similar(removed[i + 1], added[j])) delOnly(removed[i++])
      else pair(removed[i++], added[j++]) // 都不像：当成整段改写，照位置并排
    }
    while (i < removed.length) delOnly(removed[i++])
    while (j < added.length) addOnly(added[j++])
  }
  return rows
}

/** 连着的改动行 = 一处；rows[start, end) */
export interface RowBlock {
  id: number
  start: number
  end: number
}

export function rowBlocks(rows: DiffRow[]): RowBlock[] {
  const blocks: RowBlock[] = []
  for (let i = 0; i < rows.length; i++) {
    if (!rows[i].changed) continue
    const start = i
    while (i + 1 < rows.length && rows[i + 1].changed) i++
    blocks.push({ id: blocks.length, start, end: i + 1 })
  }
  return blocks
}

/** 一处在某一边的原文（多行用换行接起来） */
export const blockText = (rows: DiffRow[], b: RowBlock, side: 'left' | 'right') =>
  rows
    .slice(b.start, b.end)
    .map((r) => r[side])
    .filter((l): l is SideLine => !!l)
    .map((l) => l.text)
    .join('\n')

export type BlockChoice = { kind: 'left' | 'right' } | { kind: 'edit'; text: string }

/** 按每处的取舍拼出结果：right = 用新的，left = 留旧的，edit = 用手改的（改成空 = 这几行删掉） */
export function assembleRows(rows: DiffRow[], blocks: RowBlock[], choose: (b: RowBlock) => BlockChoice): string {
  const out: string[] = []
  let r = 0
  for (const b of blocks) {
    for (; r < b.start; r++) out.push((rows[r].left ?? rows[r].right)!.text)
    const c = choose(b)
    if (c.kind === 'edit') {
      if (c.text !== '') out.push(...c.text.split('\n'))
    } else
      for (let k = b.start; k < b.end; k++) {
        const line = rows[k][c.kind]
        if (line) out.push(line.text)
      }
    r = b.end
  }
  for (; r < rows.length; r++) out.push((rows[r].left ?? rows[r].right)!.text)
  return out.join('\n')
}

/** 按块的取舍把旧文和新文合成结果：accepted 里的块用新文，其余用旧文 */
export function applyHunks(
  a: string,
  hunks: Hunk[],
  accepted: Set<number>,
  edited: Map<number, string> = new Map(),
): string {
  let out = ''
  let pos = 0
  for (const h of [...hunks].sort((x, y) => x.fromA - y.fromA)) {
    out += a.slice(pos, h.fromA)
    out += edited.has(h.id) ? edited.get(h.id)! : accepted.has(h.id) ? h.bText : h.aText
    pos = h.toA
  }
  return out + a.slice(pos)
}
