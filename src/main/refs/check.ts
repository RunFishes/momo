// 交稿后和资料库对照：有没有和参考书一字不差的句子、有没有用人家的名字；勾了文风参考的，再对照节奏。
//
// 资料库里每一本都查，不只是勾了参考的（模型背过的名著也可能被它原样吐出来，导进来的才查得到）。
// 查出来的不拦稿子：写进提议（作者审阅时看得到每一处、在原书第几章）和回执（主助手知道），作者定。
// 不 import electron：书库根目录由调用方传进来。

import type { Book, RefCheck, RefHit } from '@shared/types'
import { compareFingerprint, fingerprint } from './fingerprint'
import { compareText, findNames, type Overlap } from './overlap'
import { chapterAt, listRefs, refText, type RefBook } from './store'

/**
 * 去掉标点空白后连着这么多个字一样，算撞句。
 * 实测（本地 8 本网文两两比，每组抽 60 章、18–43 万字对另一本全书）：13 字以上的巧合一处都没有，12 字的一共 2 处。
 * 所以 13 字基本不会误报；真照抄的一句话通常二三十字。
 */
export const MIN_RUN = 13
/** 一字不差这么多字以上算红线（资料库调研：不相干的书之间巧合最长 15 字，16 字以上一次都没有） */
export const RED_RUN = 20
/** 同一本书黄的这么多处、名字这么多个，也算红线（CopyBench 判「照搬人物」用的是 3 个） */
const RED_COUNT = 3
/** 最多列几处 */
const MAX_OVERLAPS = 8

/**
 * 查一段文字。overlaps=false 只查人名（主助手、记账员改设定大纲时：文字短、扫全书不划算）。
 * 资料库是空的、或什么都没查出来，返回 null。
 */
export function checkAgainstRefs(
  root: string | undefined,
  book: Book,
  text: string,
  opts: { overlaps?: boolean } = {},
): RefCheck | null {
  if (!root || !text.trim()) return null
  const refs = listRefs(root)
  if (!refs.length) return null
  const check: RefCheck = { overlaps: [], chains: [], names: [], style: [] }
  let red = false
  for (const r of refs) {
    const hit = (o: Overlap): RefHit => {
      const c = chapterAt(r, o.refAt)
      return {
        ref: r.title,
        chapter: c.num,
        chapterTitle: c.title,
        text: o.text,
        chars: o.chars,
        start: o.start,
        end: o.end,
      }
    }
    if (opts.overlaps !== false) {
      const { overlaps, chains } = compareText(text, refText(r), { minRun: MIN_RUN })
      check.overlaps.push(...overlaps.map(hit))
      check.chains!.push(...chains.map(hit))
      if (overlaps.some((o) => o.chars >= RED_RUN) || overlaps.length + chains.length >= RED_COUNT) red = true
    }
    const names = findNames(text, r.names)
    if (names.length) check.names.push({ ref: r.title, names })
    if (names.length >= RED_COUNT) red = true
    if (opts.overlaps !== false && book.refs?.文风?.includes(r.id)) {
      const notes = compareFingerprint(fingerprint(text), r.fingerprint)
      if (notes.length) check.style.push({ ref: r.title, notes })
    }
  }
  check.overlaps.sort((a, b) => b.chars - a.chars)
  check.overlaps.splice(MAX_OVERLAPS)
  check.chains!.sort((a, b) => b.chars - a.chars)
  check.chains!.splice(MAX_OVERLAPS)
  if (red) check.level = 'red'
  else if (check.overlaps.length || check.chains!.length || check.names.length) check.level = 'yellow'
  return check.overlaps.length || check.chains!.length || check.names.length || check.style.length ? check : null
}

/** 这份对照算不算照搬了（自动模式不替作者应用、写手要改掉）：撞句、改字照抄、红线 */
export const copiedFrom = (c: RefCheck | null | undefined) =>
  !!c && (c.level === 'red' || c.overlaps.length > 0 || (c.chains?.length ?? 0) > 0)

/** 抄没抄的一句话（写进提议理由和回执）；只有节奏提醒、没有撞句人名的，返回空字符串 */
export function checkSummary(c: RefCheck | null): string {
  if (!c) return ''
  const parts: string[] = []
  const byRef = new Map<string, number[]>()
  for (const o of c.overlaps) byRef.set(o.ref, [...(byRef.get(o.ref) ?? []), o.chars])
  for (const [ref, lens] of byRef)
    parts.push(`和《${ref}》有 ${lens.length} 处一字不差（最长 ${Math.max(...lens)} 字）`)
  const chains = new Map<string, number>()
  for (const o of c.chains ?? []) chains.set(o.ref, (chains.get(o.ref) ?? 0) + 1)
  for (const [ref, n] of chains) parts.push(`${n} 处像是照着《${ref}》改了几个字`)
  for (const n of c.names)
    parts.push(`用了《${n.ref}》的名字：${n.names.slice(0, 6).join('、')}${n.names.length > 6 ? '等' : ''}`)
  if (!parts.length) return ''
  return `${c.level === 'red' ? '超过红线：' : ''}${parts.join('；')}`
}

/**
 * 提议工具用的：正文的改动 60 字以上、别的文件新写的字 120 字以上扫撞句（原句也可能经作者要求、设定卡绕进写作包），
 * 短的只查名字（记账员一章提好几条，每条扫一遍全书不划算）。
 */
export const proposalChecker = (root: string | undefined, book: Book) => (path: string, text: string) => {
  const n = text.replace(/\s/g, '').length
  return checkAgainstRefs(root, book, text, { overlaps: path.startsWith('正文/') ? n >= 60 : n >= 120 })
}
