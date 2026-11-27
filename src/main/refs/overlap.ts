// 查撞句：稿子里有没有和参考书一字不差的一段，或者只改了几个字的一段。纯函数。
//
// 只比「字」：去掉空白和标点，全角半角、大小写统一。
// 做法是滚动哈希：稿子短（几千字），把它每 K 个字的哈希放进一张小表；参考书长（几百万字），从头扫一遍，
// 每挪一个字算一次哈希去表里查，查到了再逐字核对，接成一段段「连着 K 字以上一样」的片段。不用给参考书建索引。
// 几百万字的书扫一遍一百多毫秒（tests/refs.test.ts 量过）。
//
// 拿这些片段判两件事（门槛见 check.ts）：
//   撞句：一段连着 13 字以上一样。
//   改字照抄（种子链）：几段 8 字以上的一样挨得很近，在参考书里也挨着、前后顺序一样，合起来 30 字以上、一半以上的字一样。
//     这是「每隔几个字换一个字」的洗稿：每 8 字改 1 字时，只看 13 字以上的撞句抓得到一半，种子链抓得到九成多
//     （资料库调研的实验 E7；300 个正常窗口上误报 0）。改得更密、调语序、整句意译的，字面查不出来。
// 人名设定照搬另有 findNames。

/** 最短的片段：连着这么多个字一样才记下来 */
export const K = 8

export interface Overlap {
  /** 稿子里撞上的这段（原样，含标点） */
  text: string
  /** 在稿子里的位置 */
  start: number
  end: number
  /** 一样的字数（不算标点空白）；种子链是整段跨度 */
  chars: number
  /** 在参考书全文里从哪开始（定位到第几章用） */
  refAt: number
}

/** 改字照抄：几段一样的挨在一起 */
export interface Chain extends Overlap {
  /** 由几段一样的片段连成 */
  seeds: number
}

/** 算不算「字」：汉字、字母、数字（标点、空白、符号不算） */
function isContent(c: number): boolean {
  return (
    (c >= 0x4e00 && c <= 0x9fff) ||
    (c >= 0x3400 && c <= 0x4dbf) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0x30 && c <= 0x39) ||
    (c >= 0x41 && c <= 0x5a) ||
    (c >= 0x61 && c <= 0x7a) ||
    (c >= 0xff10 && c <= 0xff19) ||
    (c >= 0xff21 && c <= 0xff3a) ||
    (c >= 0xff41 && c <= 0xff5a)
  )
}

/** 全角字母数字转半角，大写转小写 */
function fold(c: number): number {
  if (c >= 0xff01 && c <= 0xff5e) c -= 0xfee0
  if (c >= 0x41 && c <= 0x5a) c += 0x20
  return c
}

const B = 0x01000193
/** B 的 K-1 次方（mod 2^32） */
const BK = (() => {
  let p = 1
  for (let i = 1; i < K; i++) p = Math.imul(p, B)
  return p
})()

/** 一串字太单调（「哈哈哈哈」「啊啊啊」）就不当证据：K 个字里不同的字少于 4 个 */
function dull(codes: ArrayLike<number>, from: number): boolean {
  const seen = new Set<number>()
  for (let t = 0; t < K && seen.size < 4; t++) seen.add(codes[from + t])
  return seen.size < 4
}

/** 一段连着一样的：稿子里第 i 个字起 n 个字，参考书里的位置 = 稿子位置 + d；at 是参考书原文下标 */
interface Run {
  i: number
  n: number
  d: number
  at: number
}

/** 稿子只留字，记住每个字在原文里的位置 */
function contentOf(text: string): { codes: number[]; pos: number[] } {
  const codes: number[] = []
  const pos: number[] = []
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (isContent(c)) {
      codes.push(fold(c))
      pos.push(i)
    }
  }
  return { codes, pos }
}

/** 稿子和参考书所有连着 K 字以上一样的片段（稿子同一处撞上参考书好几处的，都留着） */
function matchRuns(codes: number[], ref: string, maxPairs: number): Run[] {
  if (codes.length < K) return []
  // 稿子每 K 个字的哈希 → 从第几个字开始；再加一张位图，扫参考书时先看位图，绝大多数位置一下就过去了
  const table = new Map<number, number[]>()
  const bits = new Uint32Array(1 << 15)
  let h = 0
  for (let i = 0; i < codes.length; i++) {
    h = i < K ? (Math.imul(h, B) + codes[i]) | 0 : (Math.imul((h - Math.imul(codes[i - K], BK)) | 0, B) + codes[i]) | 0
    if (i < K - 1) continue
    const from = i - K + 1
    if (dull(codes, from)) continue
    const list = table.get(h)
    if (list) list.push(from)
    else table.set(h, [from])
    const b = h >>> 12
    bits[b >>> 5] |= 1 << (b & 31)
  }
  if (!table.size) return []

  // 扫参考书：环形缓冲记最近 K 个字和它们在原文里的位置
  const ring = new Int32Array(K)
  const ringPos = new Int32Array(K)
  // 撞上的：按「参考书第几个字 - 稿子第几个字」分组（同一组里接得上的就是一整段）
  const pairs: { d: number; i: number; at: number }[] = []
  let j = 0
  h = 0
  for (let x = 0; x < ref.length; x++) {
    const raw = ref.charCodeAt(x)
    if (!isContent(raw)) continue
    const c = fold(raw)
    const slot = j % K
    const out = ring[slot]
    ring[slot] = c
    ringPos[slot] = x
    h = j < K ? (Math.imul(h, B) + c) | 0 : (Math.imul((h - Math.imul(out, BK)) | 0, B) + c) | 0
    j++
    if (j < K) continue
    const b = h >>> 12
    if (!(bits[b >>> 5] & (1 << (b & 31)))) continue
    const list = table.get(h)
    if (!list) continue
    // 环里最老的那个字在 j % K
    const head = j % K
    for (const from of list) {
      let same = true
      for (let t = 0; t < K && same; t++) same = codes[from + t] === ring[(head + t) % K]
      if (same && pairs.length < maxPairs) pairs.push({ d: j - K - from, i: from, at: ringPos[head] })
    }
  }
  if (!pairs.length) return []

  // 同一组里稿子位置挨着的接成一段
  pairs.sort((a, b) => a.d - b.d || a.i - b.i)
  const runs: Run[] = []
  for (let p = 0; p < pairs.length;) {
    let q = p
    while (q + 1 < pairs.length && pairs[q + 1].d === pairs[p].d && pairs[q + 1].i === pairs[q].i + 1) q++
    runs.push({ i: pairs[p].i, n: pairs[q].i - pairs[p].i + K, d: pairs[p].d, at: pairs[p].at })
    p = q + 1
  }
  return runs
}

/** 稿子里同一段撞上参考书好几处：留最长的；和已经留下的重叠也不要 */
function longest(runs: Run[], min: number): Run[] {
  const kept: Run[] = []
  for (const r of [...runs].sort((a, b) => b.n - a.n || a.i - b.i)) {
    if (r.n < min) break
    if (kept.some((k) => r.i < k.i + k.n && k.i < r.i + r.n)) continue
    kept.push(r)
  }
  return kept
}

/** 种子链的门槛：片段之间稿子里隔不超过 30 字、参考书里错位不超过 15 字；整段 30 字以上、一样的字占一半以上 */
const CHAIN = { gap: 30, drift: 15, span: 30, cover: 0.5 }

/** 把挨得近、在参考书里也挨着的片段连成链；够长、够密的算改字照抄 */
function chainsOf(runs: Run[]): { first: Run; last: Run; seeds: number; span: number }[] {
  const open: { first: Run; last: Run; seeds: number; covered: number }[] = []
  const done: typeof open = []
  for (const r of [...runs].sort((a, b) => a.i - b.i || a.d - b.d)) {
    // 隔得太远的链收起来
    for (let k = open.length - 1; k >= 0; k--)
      if (r.i - (open[k].last.i + open[k].last.n) > CHAIN.gap) done.push(...open.splice(k, 1))
    const fit = open
      .filter((c) => r.i >= c.last.i + c.last.n && Math.abs(r.d - c.last.d) <= CHAIN.drift)
      .sort((a, b) => b.last.i + b.last.n - (a.last.i + a.last.n))[0]
    if (fit) {
      fit.last = r
      fit.seeds++
      fit.covered += r.n
    } else open.push({ first: r, last: r, seeds: 1, covered: r.n })
  }
  done.push(...open)
  return done
    .map((c) => ({ ...c, span: c.last.i + c.last.n - c.first.i }))
    .filter((c) => c.seeds >= 2 && c.span >= CHAIN.span && c.covered / c.span >= CHAIN.cover)
}

/**
 * 稿子对一本参考书：一字不差的段（至少 minRun 个字，默认 13）、改字照抄的段（和一字不差的不重复报）。都按长短排好。
 * maxPairs 防一些特别的稿子（同一句话来回出现）把内存吃满：撞上的位置太多就不再记。
 */
export function compareText(
  draft: string,
  ref: string,
  opts: { minRun?: number; maxPairs?: number } = {},
): { overlaps: Overlap[]; chains: Chain[] } {
  const minRun = Math.max(K, opts.minRun ?? 13)
  const { codes, pos } = contentOf(draft)
  const runs = matchRuns(codes, ref, opts.maxPairs ?? 50_000)
  if (!runs.length) return { overlaps: [], chains: [] }
  const span = (i: number, n: number) => ({ start: pos[i], end: pos[i + n - 1] + 1 })
  const exact = longest(runs, minRun)
  const overlaps = exact.map((r) => {
    const s = span(r.i, r.n)
    return { text: draft.slice(s.start, s.end), ...s, chars: r.n, refAt: r.at }
  })
  const chains = chainsOf(runs)
    .filter((c) => !exact.some((r) => c.first.i < r.i + r.n && r.i < c.first.i + c.span))
    .sort((a, b) => b.span - a.span)
    .map((c) => {
      const s = span(c.first.i, c.span)
      return { text: draft.slice(s.start, s.end), ...s, chars: c.span, refAt: c.first.at, seeds: c.seeds }
    })
  return { overlaps, chains }
}

/** 只要一字不差的段（至少 minRun 个字，默认 13） */
export const findOverlaps = (draft: string, ref: string, opts: { minRun?: number; maxPairs?: number } = {}) =>
  compareText(draft, ref, opts).overlaps

/** 稿子里出现了哪些参考书的名字（人名、地名、功法、境界……两个字以上的才查） */
export function findNames(draft: string, names: string[]): string[] {
  return [...new Set(names.map((n) => n.trim()).filter((n) => n.length >= 2 && draft.includes(n)))]
}
