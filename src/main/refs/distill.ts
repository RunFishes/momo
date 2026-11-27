// 蒸馏：从参考书里抽几段，让模型写成三份档案（文风、结构、设定）。
//
// 不读全书：几百万字读一遍太贵，也用不着。按每份档案要看的东西抽样，每份两三万字：
//   文风：第一章 + 全书均匀七处，各取三千字（只读开头误差能到五成，均匀铺开只有一成上下：资料库技术调研的实验 E3），加程序数的指纹
//   结构：简介 + 目录（长书抽着列）+ 前三章 + 全书均匀十二章的结尾
//   设定：简介 + 前三章 + 全书四处各一章 + 目录
// 文风档案的「锚点」由模型按段号挑、程序照原文贴（模型自己抄原文常常抄走样），只给作者看。
// 设定档案最后一节「专有名词」由程序收进 书.json、从档案正文里去掉：名单只给程序查稿子，模型读不到（独创专名不进档案）。
// 写完的档案再对原文查一遍，照抄了原句的行删掉（锚点那一节除外）。
// 不 import electron：模型由调用方建好传进来。

import { HumanMessage, SystemMessage, type AIMessageChunk } from '@langchain/core/messages'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import type { RefPart, Usage } from '@shared/types'
import { describeFingerprint } from './fingerprint'
import { chapterText, type RefChapter } from './text'
import { findOverlaps } from './overlap'
import { MIN_RUN } from './check'
import { refChapters, refText, type RefBook } from './store'

/** 一章最多取多少字 */
const WINDOW = 5000
/** 文风抽样：每处取多少字、全书铺几处（第一章另算） */
const STYLE_WINDOW = 3000
const STYLE_SPREAD = 7
/** 一章结尾取多少字 */
const ENDING = 350
/** 目录最多列多少行 */
const TOC_MAX = 180
/** 锚点最多几段、每段最多多少字 */
const ANCHORS_MAX = 6
const ANCHOR_CHARS = 240

/** 一段文字的前 n 字，在段落边界切 */
function headOf(text: string, n: number): string {
  if (text.length <= n) return text
  const cut = text.lastIndexOf('\n', n)
  return text.slice(0, cut > n * 0.5 ? cut : n)
}

/** 一段文字的最后约 n 字，从一段的开头切 */
function tailOf(text: string, n: number): string {
  if (text.length <= n) return text
  const cut = text.slice(-n)
  const nl = cut.indexOf('\n')
  return nl >= 0 && nl < n * 0.6 ? cut.slice(nl + 1) : cut
}

interface Book {
  text: string
  front: RefChapter | null
  body: RefChapter[]
}

function bookOf(ref: RefBook): Book {
  const chapters = refChapters(ref)
  const front = chapters[0]?.title === '正文前' ? chapters[0] : null
  return {
    text: refText(ref),
    front,
    body: front ? chapters.slice(1) : chapters,
  }
}

/** 全书 at 处（0–1）那一章的下标 */
const at = (b: Book, frac: number) => Math.min(b.body.length - 1, Math.floor(b.body.length * frac))

const label = (b: Book, i: number) => `第${i + 1}章「${b.body[i].title}」`

/** 目录：长书前 60 章全列，后面均匀抽 */
function tocOf(b: Book): string {
  const n = b.body.length
  const rows = (i: number) => `${i + 1}. ${b.body[i].title}（${b.body[i].end - b.body[i].start}字）`
  if (n <= TOC_MAX) return b.body.map((_, i) => rows(i)).join('\n')
  const head = Array.from({ length: 60 }, (_, i) => rows(i))
  const step = (n - 60) / (TOC_MAX - 60)
  const rest = Array.from({ length: TOC_MAX - 60 }, (_, k) => rows(Math.min(n - 1, 60 + Math.floor(k * step))))
  return [...head, `（第 61 章往后每隔约 ${Math.round(step)} 章列一章）`, ...rest].join('\n')
}

function lengths(b: Book): string {
  const xs = b.body.map((c) => c.end - c.start).sort((a, c) => a - c)
  const q = (f: number) => xs[Math.min(xs.length - 1, Math.floor(xs.length * f))]
  return `一共 ${b.body.length} 章；单章字数：四分之一的章不到 ${q(0.25)} 字，一半不到 ${q(0.5)} 字，四分之三不到 ${q(0.75)} 字`
}

const frontText = (b: Book) =>
  b.front ? `<简介和正文前>\n${headOf(chapterText(b.text, b.front), 1500)}\n</简介和正文前>` : ''

// ── 每份档案的写法 ──

const RULES = [
  '规矩：',
  '- 只写手法，不复述情节。说明时用「主角」「配角」「对手」「某个势力」代替原书的人名、地名；要举例就自己编一个，别抄原句（原句只在锚点里由程序照贴）。原书具体的情节链、成套的人物关系是人家的东西，写进「别照搬的」，别写成能照着套的样子。',
  '- 写具体、能照着做的。别写「文笔流畅」「节奏紧凑」「人物鲜明」这种空话，要写成「对话几乎不带提示语，一来一回推着局面走」这种拿来就能用的。',
  '- 有依据：下面给的是从全书抽的几段。抽样里看不出的就写「抽样里看不出」，别编。',
  '- 用大白话，每一节写三到六条短句，全篇 1200–2000 字。用文字写，别写数字目标（「平均每句 26 字」这种给模型没用）。只输出档案本身，不要开场白和总结。',
].join('\n')

const TEMPLATE: Record<RefPart, string> = {
  文风: [
    '# 《{title}》文风档案',
    '## 一句话（这本书读起来是什么味道）',
    '## 和 AI 默认写法的差别（五到八条：这本书哪里和 AI 平常写的不一样，照着改就像它；写成能照做的话，不写数字）',
    '## 叙述（谁在讲、离人物多近、讲多少人物心里的事）',
    '## 节奏（句子长短怎么配、段落多长、什么时候一句一段）',
    '## 对话（多不多、带不带提示语、人和人说话怎么区分）',
    '## 描写和动作（写多细、用哪些感官、比喻多不多、什么样的比喻）',
    '## 心理和情绪（直接写还是借动作写，内心独白怎么处理）',
    '## 口气和幽默（叙述的语气、吐槽、冷幽默之类）',
    '## 招牌手法（三到六条：每条写怎么做、用在什么场面）',
    '## 学的时候别学歪（照着学容易学成什么坏样子）',
    '## 锚点',
    '挑四到六处最能代表这本书文风的原文，一行一处，写成「- [段号] 演示：这段演示了什么」，段号连着的写成 [12-14]，一处最多四段。原文由程序按段号照贴，你只写段号和说明。',
  ].join('\n'),
  结构: [
    '# 《{title}》结构档案',
    '## 一句话（这本书靠什么让人一章章往下读）',
    '## 开篇（前三章各干了什么：抛出什么问题、给了什么期待、主角处境怎么变；写功能，不写情节）',
    '## 一章怎么写（多长、通常几个场景、怎么起头、怎么收）',
    '## 章末（常用哪几种收法，各编一个这本书以外的例子）',
    '## 节奏（多少章一个小高潮、多久一个大高潮；爽点怎么铺垫怎么兑现；压抑和释放怎么交替）',
    '## 主线和支线（怎么穿插；从目录看，多久换一次地图、换一个事件）',
    '## 能套用的骨架（写成换个题材也能用的模板，用「主角」「对手」「第一个难关」这种说法）',
  ].join('\n'),
  设定: [
    '# 《{title}》设定档案',
    '## 一句话（这个世界最核心的一条规则）',
    '## 世界分几层（从主角身边到整个世界）',
    '## 力量 / 能力体系（怎么分级、靠什么往上走、要付什么代价、有什么限制；写结构，不抄级别名）',
    '## 设定怎么交代给读者（什么时候说、借谁的眼睛、怎么避免一大段解释）',
    '## 势力和人物关系的格局',
    '## 金手指（是什么类型、怎么设限、怎么随主角成长）',
    '## 能借的思路（换个壳也成立的设计）',
    '## 专有名词',
    '原书里的人名、地名、势力名、功法、境界、物品名，用顿号隔开写成一行一类（如「人名：甲、乙」），尽量列全。作者的书里一个都不能用，程序会拿这张表查稿子。',
  ].join('\n'),
}

export interface DistillInput {
  system: string
  user: string
  /** 文风档案：抽样的段落，锚点按段号从这里取（段号从 1 数） */
  paragraphs: string[]
}

/** 给模型的输入（抽样 + 格式），不调模型；界面估算用量也用它 */
export function distillInput(ref: RefBook, part: RefPart): DistillInput {
  const b = bookOf(ref)
  const title = ref.title
  const system = [
    `你在帮一位网文作者拆一本参考书《${title}》，写成一份「${part}档案」。以后作者写自己的小说时，会让 AI 参考这份档案里的手法。`,
    RULES,
    '',
    '按这个格式写：',
    TEMPLATE[part].replaceAll('{title}', title),
  ].join('\n')
  const paragraphs: string[] = []
  const sections: string[] = []
  const take = (i: number, n: number, numbered: boolean) => {
    const text = headOf(chapterText(b.text, b.body[i]), n)
    if (!numbered) return `<${label(b, i)}>\n${text}\n</${label(b, i)}>`
    const lines = text.split('\n').map((l) => {
      paragraphs.push(l)
      return `[${paragraphs.length}] ${l}`
    })
    return `<${label(b, i)}>\n${lines.join('\n')}\n</${label(b, i)}>`
  }
  const picks = (fracs: number[]) => [...new Set(fracs.map((f) => at(b, f)))]

  if (part === '文风') {
    const idx = [
      ...new Set([0, ...picks(Array.from({ length: STYLE_SPREAD }, (_, k) => (k + 1) / (STYLE_SPREAD + 1)))]),
    ]
    sections.push(`<程序数的指纹（全书均匀抽 40 章）>\n${describeFingerprint(ref.fingerprint)}\n</程序数的指纹>`)
    for (const i of idx) sections.push(take(i, STYLE_WINDOW, true))
  } else if (part === '结构') {
    sections.push(frontText(b), `<目录>\n${lengths(b)}\n${tocOf(b)}\n</目录>`)
    for (const i of [0, 1, 2].filter((i) => i < b.body.length)) sections.push(take(i, WINDOW, false))
    const ends = picks(Array.from({ length: 12 }, (_, k) => 0.08 + (k * 0.9) / 12)).filter((i) => i > 2)
    sections.push(
      `<章末（全书均匀抽 ${ends.length} 章，每章最后一段）>\n${ends.map((i) => `${label(b, i)}结尾：\n${tailOf(chapterText(b.text, b.body[i]), ENDING)}`).join('\n\n')}\n</章末>`,
    )
  } else {
    sections.push(frontText(b))
    for (const i of [0, 1, 2].filter((i) => i < b.body.length)) sections.push(take(i, 4000, false))
    for (const i of picks([0.15, 0.35, 0.55, 0.8]).filter((i) => i > 2)) sections.push(take(i, 3500, false))
    sections.push(`<目录（看设定是怎么一层层展开的）>\n${tocOf(b)}\n</目录>`)
  }
  const user = [...sections.filter(Boolean), `按上面的格式写《${title}》的${part}档案。`].join('\n\n')
  return { system, user, paragraphs }
}

/** 三份档案各要读多少字（给界面估用量） */
export const distillSize = (ref: RefBook, part: RefPart) => {
  const i = distillInput(ref, part)
  return i.system.length + i.user.length
}

// ── 收尾：锚点贴原文、收专有名词 ──

/** 一段原文截到 n 字以内，尽量在句末断 */
function clipQuote(text: string, n: number): string {
  if (text.length <= n) return text
  const cut = text.slice(0, n)
  const end = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('”'))
  return end > n * 0.5 ? cut.slice(0, end + 1) : `${cut}……`
}

/** 「## 锚点」一节：[段号] 换成原文。段号不对的丢掉 */
export function resolveAnchors(profile: string, paragraphs: string[]): string {
  const m = /^##\s*锚点.*$/m.exec(profile)
  if (!m) return profile
  const before = profile.slice(0, m.index).trimEnd()
  const rest = profile.slice(m.index + m[0].length)
  const next = /^##\s/m.exec(rest)
  const body = next ? rest.slice(0, next.index) : rest
  const after = next ? rest.slice(next.index) : ''
  const anchors: string[] = []
  for (const line of body.split('\n')) {
    const a = /\[(\d+)(?:\s*[-–—~～]\s*(\d+))?\]\s*(?:演示)?[：:\s]*(.*)/.exec(line)
    if (!a || anchors.length >= ANCHORS_MAX) continue
    const from = Number(a[1])
    const to = Math.min(Number(a[2] ?? a[1]), from + 3)
    if (from < 1 || to > paragraphs.length || to < from) continue
    const quote = clipQuote(paragraphs.slice(from - 1, to).join('\n'), ANCHOR_CHARS)
    anchors.push(
      `${quote
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n')}\n\n演示：${a[3].trim() || '（没写）'}`,
    )
  }
  const section = anchors.length
    ? `## 锚点\n（程序照原文贴的，给作者看节奏和口气用；写手拿不到这一节，也不许抄进书里）\n\n${anchors.join('\n\n')}`
    : ''
  return [before, section, after.trim()].filter(Boolean).join('\n\n')
}

/** 去掉 md 里某个二级标题那一节（到下一个二级标题为止） */
function dropSection(md: string, heading: string): string {
  const m = new RegExp(`^##\\s*${heading}.*$`, 'm').exec(md)
  if (!m) return md
  const rest = md.slice(m.index + m[0].length)
  const next = /^##\s/m.exec(rest)
  return `${md.slice(0, m.index).trimEnd()}${next ? `\n\n${rest.slice(next.index)}` : ''}`.trim()
}

/**
 * 档案对原文查一遍：模型偶尔把原句写进说明里。有一字不差 13 字以上的行删掉（锚点那一节是程序照贴的，不查）。
 * 扫一遍原文，按位置找回是哪几行。
 */
export function dropCopied(profile: string, refText: string): { text: string; removed: number } {
  const lines = profile.split('\n')
  let anchor = false
  const checkable = lines.map((l) => {
    if (/^##\s/.test(l)) anchor = /^##\s*锚点/.test(l)
    return anchor || /^#/.test(l) ? '' : l
  })
  const hits = findOverlaps(checkable.join('\n'), refText, { minRun: MIN_RUN })
  if (!hits.length) return { text: profile, removed: 0 }
  const starts: number[] = []
  let at = 0
  for (const l of checkable) {
    starts.push(at)
    at += l.length + 1
  }
  const bad = new Set<number>()
  for (const h of hits)
    for (let i = 0; i < lines.length; i++)
      if (checkable[i] && starts[i] < h.end && h.start < starts[i] + checkable[i].length) bad.add(i)
  return {
    text: lines.filter((_, i) => !bad.has(i)).join('\n'),
    removed: bad.size,
  }
}

/** 「## 专有名词」一节里的名字（两到八个字），去重 */
export function parseNames(profile: string): string[] {
  const m = /^##\s*专有名词.*$/m.exec(profile)
  if (!m) return []
  const rest = profile.slice(m.index + m[0].length)
  const next = /^##\s/m.exec(rest)
  const body = next ? rest.slice(0, next.index) : rest
  const names = body
    .split('\n')
    .map((l) => l.replace(/^[-*\s]*/, '').replace(/^[^：:]{1,8}[：:]/, ''))
    .flatMap((l) => l.split(/[、，,；;\s/|]+/))
    .map((n) => n.replace(/[「」『』“”"'（）()《》【】.。…]/g, '').trim())
    .filter((n) => n.length >= 2 && n.length <= 8 && !/^(人名|地名|势力|功法|境界|物品|其他|等)$/.test(n))
  return [...new Set(names)].slice(0, 400)
}

// ── 调模型 ──

export interface DistillResult {
  text: string
  usage?: Usage
  /** 设定档案里收的专有名词（收进 书.json，档案正文里去掉了） */
  names?: string[]
  /** 照抄了原句、删掉的行数 */
  removed: number
}

/**
 * 写一份档案：一次调用，流式（有的中转只认流式）。onChars 报已经写了多少字。
 * 写不出东西抛错，调用方不存。
 */
export async function distillPart(
  llm: BaseChatModel,
  ref: RefBook,
  part: RefPart,
  opts: { signal?: AbortSignal; onChars?: (n: number) => void } = {},
): Promise<DistillResult> {
  const input = distillInput(ref, part)
  let raw = ''
  let usage: Usage | undefined
  let shown = 0
  const stream = await llm.stream([new SystemMessage(input.system), new HumanMessage(input.user)], {
    signal: opts.signal,
  })
  for await (const chunk of stream as AsyncIterable<AIMessageChunk>) {
    const c = chunk.content
    raw +=
      typeof c === 'string'
        ? c
        : Array.isArray(c)
          ? c.map((x) => (typeof x === 'string' ? x : 'text' in x ? String(x.text) : '')).join('')
          : ''
    const u = chunk.usage_metadata
    if (u)
      usage = {
        input: (usage?.input ?? 0) + u.input_tokens,
        output: (usage?.output ?? 0) + u.output_tokens,
      }
    if (raw.length - shown >= 80) {
      shown = raw.length
      opts.onChars?.(raw.length)
    }
  }
  let text = raw
    .trim()
    .replace(/^```[\w-]*\n([\s\S]*?)\n```$/, '$1')
    .trim()
  if (text.length < 200) throw new Error(`模型只写了 ${text.length} 个字，没写成档案`)
  const names = part === '设定' ? parseNames(text) : undefined
  if (part === '设定') text = dropSection(text, '专有名词')
  const checked = dropCopied(text, refText(ref))
  text = checked.text
  if (part === '文风') text = resolveAnchors(text, input.paragraphs)
  return { text, usage, removed: checked.removed, ...(names && { names }) }
}
