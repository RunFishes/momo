// 方法资料库：写大纲、设定、正文时可以参考的方法卡。
//
// 内置卡在 methods/cards.ts（随应用打包）；作者自己的卡放在书库根目录的「资料库/方法/*.md」，所有书共用，
// 和内置卡同 id 的会盖掉内置卡。这个文件夹没有 book.json，书库扫描不会把它当成一本书。
//
// 模型怎么用：系统提示里只放一张目录（一张卡一行，每轮一样，缓存能命中）；要用时调 read_method 读整张卡。
// 作者在卷纲、章纲的 frontmatter 写「方法: seven-point」时，那张卡直接贴进本轮附加和写作包。
// 方法是参考，不是规定：目录的说明里写明了作者没点名时模型自己判断用不用。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { splitFrontmatter } from '@shared/text'
import { BUILTIN_CARDS } from './methods/cards'

export interface MethodCard {
  id: string
  name: string
  /** 用在哪一层：总纲、卷纲、章纲、设定、人物卡、正文 */
  usedIn: string[]
  when: string
  /** 整张卡（含 frontmatter），read_method 原样返回 */
  text: string
  origin: '内置' | '资料库'
  path?: string
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

export function parseCard(text: string, origin: MethodCard['origin'], path?: string): MethodCard | null {
  const { data } = splitFrontmatter(text)
  const id = str(data.id)
  if (!id) return null
  const used = data['用在']
  return {
    id,
    name: str(data.name) || id,
    usedIn: Array.isArray(used) ? used.map(String) : str(used) ? [str(used)] : [],
    when: str(data['什么时候用']),
    text: text.trim(),
    origin,
    path,
  }
}

export const methodsDir = (libraryRoot: string) => join(libraryRoot, '资料库', '方法')

/** 内置卡 + 资料库里作者的卡（同 id 盖掉内置的）。资料库里写坏的卡跳过，不影响别的 */
export function loadMethods(libraryRoot?: string): MethodCard[] {
  const cards = new Map<string, MethodCard>()
  for (const t of BUILTIN_CARDS) {
    const c = parseCard(t, '内置')
    if (c) cards.set(c.id, c)
  }
  const dir = libraryRoot ? methodsDir(libraryRoot) : null
  if (dir && existsSync(dir))
    for (const f of readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .sort()) {
      try {
        const c = parseCard(readFileSync(join(dir, f), 'utf8'), '资料库', join(dir, f))
        if (c) cards.set(c.id, c)
      } catch {
        /* 读不了的卡跳过 */
      }
    }
  return [...cards.values()]
}

/** 系统提示里的目录：一张卡一行 */
export function methodIndex(cards: MethodCard[]): string {
  if (!cards.length) return ''
  return [
    '<方法资料库>（写大纲、设定、正文时的参考。作者没点名时你自己判断用不用；要用先调 read_method 读整张卡，卡里有正面例子）',
    ...cards.map((c) => `- ${c.id} ${c.name}｜${c.usedIn.join('、')}｜${c.when}`),
    '</方法资料库>',
  ].join('\n')
}

/** 按 id、名字、名字里的字找卡 */
export function findMethod(cards: MethodCard[], key: string): MethodCard | undefined {
  const k = key.trim()
  if (!k) return undefined
  return cards.find((c) => c.id === k) ?? cards.find((c) => c.name === k) ?? cards.find((c) => c.name.includes(k))
}

/** frontmatter 里「方法」那一栏：可以是一个 id，也可以是一串 */
export function pinnedMethods(data: Record<string, unknown>, cards: MethodCard[]): MethodCard[] {
  const v = data['方法']
  const keys = Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/[,，、\s]+/) : []
  return keys.map((k) => findMethod(cards, k)).filter((c): c is MethodCard => !!c)
}
