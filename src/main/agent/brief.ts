// 一章的资料：写这一章要知道的东西，按固定栏目从书里取出来。
//
// 主助手的本轮附加（focusContext）、get_context 工具、写手的写作包、记账员的输入都从这里拿，
// 几个角色看到的是同一份事实，不靠谁转述。只读文件、不调模型；栏目和上限都写死在这里，好测、好查。
//
// 依据（见 docs/多角色写作架构.md）：后面的情节只给下一章「推到哪」一栏（多给会被提前写掉）；
// 设定按名字拉（章纲里也算）、金手指常驻；人物「现在什么样」单独给，且只给本章之前的；总纲不进来。

import { existsSync, readFileSync } from 'node:fs'
import type { Book, ChapterNode, EntryNode } from '@shared/types'
import { pad4, splitFrontmatter } from '@shared/text'
import {
  hasContent,
  openForeshadows,
  sectionOf,
  stateBefore,
  stripHints,
  withoutSection,
  type Foreshadow,
} from '@shared/state'
import { readTree, type ChapterPlan } from '../content'
import { safePath } from '../paths'

/** 每一栏的上限（字）。写手和主助手都按这个裁，超了在末尾标「…」 */
export const BUDGET = {
  body: 6000,
  outline: 2000,
  card: 1200,
  cards: 6,
  prevTail: 600,
  nextHead: 300,
  volumeHead: 800,
  state: 200,
  foreshadows: 15,
  extra: 4000,
}

export interface CardRef {
  name: string
  path: string
  kind: string
  /** 卡的正文：去掉 frontmatter、模板提示和「当前状态」一节（状态单独给，防剧透） */
  text: string
  golden: boolean
}

export interface ChapterMaterials {
  chapter: ChapterNode
  volumeDir: string
  volumeTitle: string
  /** 这章现在的正文，可能是空的 */
  body: string
  /** 本章章纲（去掉 frontmatter 和模板提示）；没写或只是空模板就是 null */
  outline: string | null
  outlinePath: string
  /** 下一章章纲的「这章推到哪」 */
  nextHead: string | null
  /** 本卷卷纲的终点、主要对手、卷末高潮 */
  volumeHead: string | null
  volumePath: string
  /** 上一章最后一段 */
  prevTail: string | null
  /** 章纲 frontmatter「方法」点名的方法卡（id 或名字），调用方用 methods.ts 解析 */
  methodKeys: string[]
  cards: CardRef[]
  states: { name: string; after: number; text: string }[]
  foreshadows: Foreshadow[]
}

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t)
const bodyOf = (text: string) => splitFrontmatter(text).body.trim()

function read(book: Book, rel: string): string | null {
  try {
    const full = safePath(book.dir, rel)
    return existsSync(full) ? readFileSync(full, 'utf8') : null
  } catch {
    return null
  }
}

/** 最后约 n 字，尽量从一段的开头切，别从半句话开始 */
export function tailOf(text: string, n: number): string {
  if (text.length <= n) return text
  const cut = text.slice(-n)
  const nl = cut.indexOf('\n')
  return nl >= 0 && nl < n * 0.6 ? cut.slice(nl + 1).trimStart() : cut
}

const isGolden = (e: EntryNode) => !!e.tags?.includes('金手指')

/**
 * planned：这章还没建（content.ts 的 planChapter 排好了放哪），照样取资料，正文是空的、上一章是现在的最后一章。
 * 没有这章又没给 planned 就是 null。
 */
export function chapterMaterials(book: Book, num: number, planned?: ChapterPlan): ChapterMaterials | null {
  const tree = readTree(book)
  const all = tree.volumes.flatMap((v) => v.chapters.map((c) => ({ c, v: { dir: v.dir, title: v.title } })))
  const idx = all.findIndex((x) => x.c.num === num)
  if (idx < 0 && !planned) return null
  const { c: chapter, v: vol } =
    idx >= 0
      ? all[idx]
      : {
          c: {
            path: planned!.path,
            num,
            title: planned!.title,
            status: '草稿' as const,
            chars: 0,
          },
          v: { dir: planned!.volumeDir, title: planned!.volumeTitle },
        }
  const body = idx >= 0 ? bodyOf(read(book, chapter.path) ?? '') : ''

  const outlinePath = `大纲/章纲/${pad4(num)}.md`
  const outlineRaw = read(book, outlinePath)
  const outline = outlineRaw && hasContent(outlineRaw) ? clip(stripHints(bodyOf(outlineRaw)), BUDGET.outline) : null
  const pin = outlineRaw ? splitFrontmatter(outlineRaw).data['方法'] : undefined
  const methodKeys = Array.isArray(pin)
    ? pin.map(String)
    : typeof pin === 'string'
      ? pin.split(/[,，、\s]+/).filter(Boolean)
      : []

  const nextRaw = read(book, `大纲/章纲/${pad4(num + 1)}.md`)
  const nextHead =
    nextRaw && hasContent(nextRaw)
      ? clip(sectionOf(nextRaw, '这章推到哪') || stripHints(bodyOf(nextRaw)), BUDGET.nextHead) || null
      : null

  const volumePath = `大纲/卷纲/${vol.dir}.md`
  const volRaw = read(book, volumePath)
  let volumeHead: string | null = null
  if (volRaw && hasContent(volRaw)) {
    const parts = ['这卷的终点', '主要对手', '卷末高潮']
      .map((h) => [h, sectionOf(volRaw, h)] as const)
      .filter(([, s]) => s)
      .map(([h, s]) => `${h}：${s}`)
    volumeHead = clip(parts.length ? parts.join('\n') : stripHints(bodyOf(volRaw)), BUDGET.volumeHead)
  }

  const prev = idx > 0 ? all[idx - 1].c : idx < 0 ? (all.at(-1)?.c ?? null) : null
  const prevBody = prev ? bodyOf(read(book, prev.path) ?? '') : ''
  const prevTail = prevBody ? tailOf(prevBody, BUDGET.prevTail) : null

  // 设定卡：正文或本章章纲里点到名字（或别名）的，加上带「金手指」标签的常驻卡，金手指排前面
  const hay = `${outline ?? ''}\n${body}`
  const named = (e: EntryNode) => [e.name, ...e.aliases].some((n) => n && hay.includes(n))
  const picked = Object.values(tree.codex)
    .flat()
    .filter((e) => isGolden(e) || named(e))
    .sort((a, b) => Number(isGolden(b)) - Number(isGolden(a)))
    .slice(0, BUDGET.cards)
  const raws = new Map(picked.map((e) => [e.path, read(book, e.path) ?? '']))
  const cards: CardRef[] = picked.map((e) => {
    const alias = e.aliases.length ? `别名：${e.aliases.join('、')}\n` : ''
    const text = stripHints(withoutSection(bodyOf(raws.get(e.path)!), '当前状态'))
    return {
      name: e.name,
      path: e.path,
      kind: e.kind,
      text: clip(alias + text, BUDGET.card),
      golden: isGolden(e),
    }
  })

  const states = picked
    .filter((e) => e.kind === '角色')
    .flatMap((e) => {
      const s = stateBefore(raws.get(e.path)!, num)
      return s ? [{ name: e.name, after: s.after, text: clip(s.text, BUDGET.state) }] : []
    })

  const foreshadows = openForeshadows(read(book, '伏笔.md') ?? '').slice(0, BUDGET.foreshadows)

  return {
    chapter,
    volumeDir: vol.dir,
    volumeTitle: vol.title,
    body,
    outline,
    outlinePath,
    nextHead,
    volumeHead,
    volumePath,
    prevTail,
    methodKeys,
    cards,
    states,
    foreshadows,
  }
}

// ── 拼成给模型的文字 ──

const block = (name: string, inner: string, attrs = '') => `<${name}${attrs}>\n${inner}\n</${name}>`

export function foreshadowLines(list: Foreshadow[]): string {
  return list
    .map((f) => {
      const when = [f.plantedAt && `埋于${f.plantedAt}`, f.planAt && `计划揭于${f.planAt}`].filter(Boolean).join('，')
      return `- ${f.clue}${when ? `（${when}）` : ''}`
    })
    .join('\n')
}

/**
 * 补充资料的几栏（不含正文和本章章纲，那两样调用方自己贴）：设定卡、人物当前状态、没兑现的伏笔、
 * 本卷卷纲、下一章开头。返回 [栏目名, 文字] 按写作包的顺序排好。
 */
export function extraBlocks(m: ChapterMaterials): [string, string][] {
  const out: [string, string][] = []
  for (const c of m.cards)
    out.push([
      c.golden ? `设定·金手指：${c.name}` : `设定：${c.name}`,
      block('设定', c.text, ` name="${c.name}" path="${c.path}"${c.golden ? ' 金手指="是"' : ''}`),
    ])
  if (m.states.length)
    out.push([
      '人物当前状态',
      block('人物当前状态', m.states.map((s) => `- ${s.name}（第${s.after}章后）：${s.text}`).join('\n')),
    ])
  if (m.foreshadows.length) out.push(['没兑现的伏笔', block('没兑现的伏笔', foreshadowLines(m.foreshadows))])
  if (m.volumeHead) out.push(['本卷卷纲', block('本卷卷纲', m.volumeHead, ` 卷="${m.volumeTitle}"`)])
  if (m.nextHead)
    out.push(['下一章开头', block('下一章开头', `${m.nextHead}\n（只是告诉你下一章往哪走，这些事别在本章写掉）`)])
  return out
}

export interface WriterBriefOptions {
  /** 章纲点名的方法卡全文（写手照着用） */
  methods?: { id: string; text: string }[]
  /** 作者在对话里交代、主助手原话转来的（可空） */
  notes?: string
  /** 字数范围的说法，如「2500–3500 字」 */
  range?: string
  /** 主助手额外指给写手看的文件（原文），放在固定栏目后面、章纲前面 */
  extra?: { path: string; text: string }[]
}

/**
 * 写手的用户消息（写作包）。长材料在前、任务在后，用标签分块：
 * 上一章结尾 → 设定 → 人物当前状态 → 没兑现的伏笔 → 本卷卷纲 → 下一章开头 → 这章的章纲 →（现在的稿子）→ 作者这回交代 → 任务
 */
export function writerBrief(m: ChapterMaterials, opts: WriterBriefOptions = {}): string {
  const parts: string[] = []
  if (m.prevTail) parts.push(block('上一章结尾', m.prevTail))
  for (const [, text] of extraBlocks(m)) parts.push(text)
  for (const c of opts.methods ?? []) parts.push(block('方法卡', c.text, ` id="${c.id}"`))
  for (const f of opts.extra ?? []) parts.push(block('补充资料', clip(f.text, BUDGET.extra), ` path="${f.path}"`))
  parts.push(block('这章的章纲', m.outline ?? '（这章没有章纲）', ` 章号="${m.chapter.num}" 标题="${m.chapter.title}"`))
  const rewrite = m.body.trim().length > 0
  if (rewrite) parts.push(block('现在的稿子', clip(m.body, BUDGET.body)))
  if (opts.notes?.trim()) parts.push(block('作者这回交代', opts.notes.trim()))
  parts.push(
    [
      rewrite
        ? `改写第 ${m.chapter.num} 章「${m.chapter.title}」：按章纲和作者交代改，现在的稿子里写得好的地方留着。`
        : `写第 ${m.chapter.num} 章「${m.chapter.title}」的正文。`,
      opts.range ? `字数 ${opts.range}。` : '',
      '只输出正文本身：不要标题、不要章号、不要解释，也不要把章纲里的话原样抄进来。',
    ]
      .filter(Boolean)
      .join(''),
  )
  return parts.join('\n\n')
}

/** 给主助手 get_context 工具的文字：章纲 + 补充资料，正文太长不贴（要看用 read_file） */
export function contextText(m: ChapterMaterials): string {
  const head = `第${m.chapter.num}章 ${m.chapter.title}（${m.chapter.status}，${m.chapter.chars}字）路径：${m.chapter.path}；在「${m.volumeTitle}」`
  return [
    head,
    block('这章的章纲', m.outline ?? '（还没有章纲）', ` path="${m.outlinePath}"`),
    ...extraBlocks(m).map(([, t]) => t),
  ].join('\n\n')
}

/**
 * 设定卡太长：开头和结尾留着，中间写明略了多少字。「## 当前状态」在卡的最后，记账员要在那儿加、改「第 N 章后」那一行，
 * 从头截就看不到最近几章的状态了（主角的卡一章加一行，几十章就过 3000 字）。
 */
export function clipCard(text: string, max: number): string {
  if (text.length <= max) return text
  const tail = tailOf(text, Math.floor(max * 0.4))
  let head = text.slice(0, max - tail.length)
  const nl = head.lastIndexOf('\n')
  if (nl > head.length * 0.6) head = head.slice(0, nl)
  return `${head}\n（中间略 ${text.length - head.length - tail.length} 字：要看全文用 read_file）\n${tail}`
}
