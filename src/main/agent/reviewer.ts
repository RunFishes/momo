// 审稿员：只查逻辑漏洞，只出意见，不改稿，也不出修改提议。
//
// 章节旁边的「审稿」按钮（ChatRequest.delegate）、主助手的 review_chapters 都走这里；
// 开着输入框底下的「审稿」时，写手交稿前也先审这一稿，审出的硬伤、较大交给修稿只改那几句（reviewAndFix，修稿在 fixer.ts）。
// 拿到的是程序拼的审稿包：要审的几章全文、紧挨着的前两章全文、章纲、卷纲、总纲、出场人物的设定卡、伏笔表、时间线、
// 作者要求里的「底牌」（以后才揭开的秘密，当下没解释不算漏洞）。更早的章只给目录，要核对用 search / read_file 自己查。
//
// 问题用 report_issues 一批一批交：引的原文程序当场在那一章里对，对不上的退回去让它照原文摘。
// 交到作者手里的「原文」因此都是书里真有的句子（11-07 那次人工审稿，两路各读一遍再合并，凭印象引错的句子不少）。
// 一批交而不是一条一交：每多一回工具调用，整个审稿包就要再发一遍。

import { tool } from '@langchain/core/tools'
import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages'
import { existsSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import type { Book, ChapterNode, Usage } from '@shared/types'
import { hasContent, sectionOf, stripHints } from '@shared/state'
import { clipTable, parseTable } from '@shared/table'
import { allChapters, planChapter } from '../content'
import { safePath } from '../paths'
import { chapterMaterials, clipCard } from './brief'
import type { DelegateEnv, DelegateResult } from './delegate'
import { fixDraft, type DraftFix } from './fixer'
import { buildAgent, recursionLimitFor, textOf } from './graph'
import { addRecordNotes, chapterBody } from './ledger'
import { readRequirements } from './roles'
import { isOldReview, makeReadTools, OLD_REVIEW_NOTE } from './tools'
import { addUsage, usageOf } from './usage'
import { errText } from '../llm/errors'

export const SEVERITIES = ['硬伤', '较大', '小'] as const
export type Severity = (typeof SEVERITIES)[number]

/**
 * 这个漏洞要在哪儿补才圆得上：本章 = 审的这章（或这份章纲）里改一两句；资料 = 设定卡、章纲、伏笔表、时间线跟正文对不上（交给记账员）；
 * 前面的章 = 要回头改前面已经写好的章；作者定 = 故事前提、剧情走向，要作者拍板。修稿只改「本章」的
 */
export const WHERES = ['本章', '资料', '前面的章', '作者定'] as const
export type Where = (typeof WHERES)[number]
const whereOf = (i: { where?: Where }): Where => i.where ?? '本章'

export interface ReviewQuote {
  chapter: number
  text: string
}

export interface ReviewIssue {
  severity: Severity
  quotes: ReviewQuote[]
  problem: string
  suggestion: string
  /** 拿不准是不是作者故意留的（以后才揭开的秘密） */
  intentional?: boolean
  /** 要在哪儿补（「本章」不存，没有就是本章） */
  where?: Where
}

/** 写手刚交、还没进书的稿（或者刚进书的）：审的是它，不是书里那章现在的正文；还没建的章也行 */
export interface DraftText {
  num: number
  title: string
  path: string
  body: string
}

/** 第 n 章的正文：有写手刚交的稿就用稿子 */
const bodyFrom =
  (book: Book, drafts: DraftText[] = []) =>
  (n: number): string | null =>
    drafts.find((d) => d.num === n)?.body ?? chapterBody(book, n)

/** 一次要审的正文最多多少字（十章两三万字，够用；再多一次塞不下，也审不细） */
export const REVIEW_MAX_CHARS = 60_000
/** 紧挨着的前几章给全文，更早的给目录 */
const PREV_FULL = 2
const PREV_MAX = 9000
/** 设定卡最多带几张 */
const CARDS_MAX = 12
/** 一次最多记多少条：再多就是没挑，作者也看不过来 */
export const ISSUES_MAX = 30
/** 审稿员的工具回数：搜几回前文、分两三批交，够了 */
const REVIEW_ROUNDS = 16

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t)

function read(book: Book, rel: string): string | null {
  try {
    const full = safePath(book.dir, rel)
    return existsSync(full) ? readFileSync(full, 'utf8') : null
  } catch {
    return null
  }
}

/** 「第 3 章」「第 3–7 章」 */
export const spanText = (nums: number[]) =>
  nums.length === 1 ? `第 ${nums[0]} 章` : `第 ${nums[0]}–${nums[nums.length - 1]} 章`

/** 审稿员的系统提示：一本书里不变（缓存能命中） */
export function reviewerSystem(book: Book): string {
  return [
    `你是网络小说《${book.name}》的审稿员。你只查逻辑漏洞，只出意见，不改稿，也不出修改提议。`,
    '要查的：',
    '- 前后矛盾：人物的年龄、身份、关系、长相，钱数，日期、星期、钟点、季节天气，地点，东西在谁手里，伤病，在不同章里对不上；正文跟设定卡、时间线、伏笔表对不上',
    '- 因果说不通：事情发生得没来由；人物做事没动机；聪明人突然犯傻，反派犯蠢送人头；巧合太硬',
    '- 信息来路：人物知道了他不可能知道的事，或者该知道的却不知道',
    '- 证据和推理：查账、对质、推断的链条有缺口；拿不相干的东西当证据；行业常识（财务、法律、医院、公司流程、银行转账）明显不对',
    '- 时间：一天里的事排不开，先后颠倒，过了几天对不上',
    '- 算数：钱、人数、天数加起来对不上',
    '- 伏笔：前面埋下的被后面无意推翻；该有的铺垫没有，后面显得突兀',
    '不要报：文笔、AI 味、用词、节奏、句子长短、描写好坏、标点和格式。正文跟章纲有出入，只有造成漏洞时才报。',
    '作者要求「底牌」里、伏笔表里写明以后才揭开的秘密，当下没解释不算漏洞。拿不准是作者故意留白还是漏洞的，intentional 填 true。',
    '设定卡「当前状态」里比要审的章晚的「第 K 章后」是后面的事，不能拿来当这几章的事实。',
    '怎么交：',
    '- 查完以后用 report_issues 把问题一起交上去，一次交好几条（太多可以分两三次交）。',
    '- 原文从章节里一字不差地摘，每句不超过 40 字，别用省略号把两段接起来；前后对不上的，两边各摘一句。程序会当场对原文，对不上的会退回来。',
    '- 怀疑跟前文对不上，先用 search 搜前文的原话，确认了再报；更早的章用 read_file 读。',
    '- 宁缺毋滥：没把握的不报。同一个问题在几处出现，合成一条。',
    '- 严重程度：硬伤 = 读者一眼能看出来的矛盾或说不通；较大 = 细心的读者会卡住；小 = 抠细节才发现。',
    '- 改法写最省事的那种，一句话：加半句交代、改一个数、删一句、换个说法。',
    '- 每条都要填 where（必填），写这个漏洞要在哪儿补才圆得上：本章（审的这章里改一两句就行，比如补一句动机、交代消息从哪来、改个数）；资料（设定卡、章纲、伏笔表、时间线跟正文对不上，正文没错）；前面的章（要回头在前面已经写好的章里埋一句、改一处才说得通）；作者定（故事前提、剧情走向本身打架，比如钱到底还没还，得作者拍板）。',
    '全部交完后，用一两句话说最要紧的是哪几件事（直接说事，别用编号）。一条都没发现，就说没发现。',
  ].join('\n')
}

/** 要审的章：建了、有正文的；超了字数、一章正文都没有的说为什么 */
export function reviewPlan(
  book: Book,
  from: number,
  to: number = from,
  drafts: DraftText[] = [],
): { chapters: ChapterNode[]; error?: string } {
  const lo = Math.min(from, to)
  const hi = Math.max(from, to)
  const label = spanText(lo === hi ? [lo] : [lo, hi])
  const bodyOf = bodyFrom(book, drafts)
  const tree = allChapters(book).filter((c) => c.num >= lo && c.num <= hi)
  // 还没建的章的稿（写手交的是「新建第 N 章」）：照稿子补一个
  const unbuilt = drafts
    .filter((d) => d.num >= lo && d.num <= hi && !tree.some((c) => c.num === d.num))
    .map((d) => ({ path: d.path, num: d.num, title: d.title, status: '草稿' as const, chars: d.body.length }))
  const inRange = [...tree, ...unbuilt].sort((a, b) => a.num - b.num)
  if (!inRange.length) return { chapters: [], error: `${label}还没建，没东西可审。` }
  const chapters = inRange.filter((c) => !!bodyOf(c.num))
  if (!chapters.length) return { chapters: [], error: `${label}还没有正文，没东西可审。` }
  const total = chapters.reduce((n, c) => n + (bodyOf(c.num) ?? '').length, 0)
  if (total > REVIEW_MAX_CHARS)
    return {
      chapters: [],
      error: `${label}一共 ${total} 字，一次最多审 ${REVIEW_MAX_CHARS / 10_000} 万字：分几次审，每次少几章。`,
    }
  return { chapters }
}

/** 审正文；审章纲（连着写里写手动笔之前）；查资料（连着写动笔之前，设定卡、伏笔表、时间线对已经写好的正文） */
export type ReviewMode = 'text' | 'outline' | 'records'

/** 一章的资料（brief.ts）；还没建的章（写手交的是新建提议）照它要落的位置取 */
export function materialsFor(book: Book, num: number, title: string) {
  const m = chapterMaterials(book, num)
  if (m) return m
  const p = planChapter(book, num, title)
  return 'error' in p ? null : chapterMaterials(book, num, p)
}

/**
 * 审稿包。chapters 来自 reviewPlan；focus 是作者这回特别要查的（原话）；drafts：写手刚交的稿，审它不审书里的。
 *
 * 排的顺序是为了吃缓存：缓存只认开头一字不差的那一段，所以几乎不变的放最前面（总纲、底牌、卷纲、更早的章的目录——
 * 目录只会在末尾多一行），记账以后才变的放中间（设定卡、伏笔表、时间线），每章都变的放最后（章纲、前两章、要审的章）。
 * 连着写时一章接一章地审，前面那一段就能命中缓存。要审的章挨着最后的任务说明，模型也看得最清楚。
 * 查资料（records）时 chapters 是最近写好的那一章，upcoming 是接下来要写的几章（它们的出场人物的设定卡也带上）。
 */
export function reviewerInput(
  book: Book,
  chapters: ChapterNode[],
  focus?: string,
  drafts: DraftText[] = [],
  mode: ReviewMode = 'text',
  upcoming: number[] = [],
): { input: string; context: string[] } {
  const all = allChapters(book)
  const bodyOf = bodyFrom(book, drafts)
  const isDraft = (n: number) => drafts.some((d) => d.num === n)
  const first = chapters[0].num
  // 只带有真东西的：新书的总纲、伏笔表、时间线都是空模板，带上只是占地方
  const block = (tag: string, path: string, text: string | null, max: number, cut = clip): string | null => {
    const real = !!text && (cut === clipTable ? !!parseTable(text)?.rows.length : hasContent(text))
    return real ? `<${tag} path="${path}">\n${cut(text!.trim(), max)}\n</${tag}>` : null
  }
  const materials = [
    ...chapters.map((c) => materialsFor(book, c.num, c.title)),
    ...(mode === 'records' ? upcoming.map((n) => materialsFor(book, n, `第${n}章`)) : []),
  ].filter((m): m is NonNullable<typeof m> => !!m)

  // ① 几乎不变的
  const outline = block('总纲', '大纲/总纲.md', read(book, '大纲/总纲.md'), 4000)
  const secretText = stripHints(sectionOf(readRequirements(book), '底牌') ?? '')
  const secret = secretText
    ? `<作者要求里的底牌 说明="以后才揭开的真相：当下没解释不算漏洞">\n${clip(secretText, 3000)}\n</作者要求里的底牌>`
    : null
  const volumes = [...new Set(materials.map((m) => m.volumePath))].map((v) => block('卷纲', v, read(book, v), 3000))
  const earlier = all.filter((c) => c.num < first - PREV_FULL && c.chars > 0)
  const earlierList = earlier.length
    ? `<更早的章 说明="只有目录：要核对用 search 搜原话，或者 read_file 读">\n${earlier
        .map((c) => `- 第 ${c.num} 章「${c.title}」：${c.path}`)
        .join('\n')}\n</更早的章>`
    : null
  // ② 记账以后才变的。出场人物的设定卡整张给（带「当前状态」：比要审的章晚的那几行，系统提示里说了不能当事实）
  const cards = [...new Map(materials.flatMap((m) => m.cards).map((c) => [c.path, c])).values()]
    .slice(0, CARDS_MAX)
    .map((c) => ({ name: c.name, text: block('设定卡', c.path, read(book, c.path), 3000, clipCard) }))
  // 查资料时这两张表就是要查的，多给些行
  const tableMax = mode === 'records' ? 12_000 : 6000
  const foreshadow = block('伏笔表', '伏笔.md', read(book, '伏笔.md'), tableMax, clipTable)
  const timeline = block('时间线', '时间线.md', read(book, '时间线.md'), tableMax, clipTable)
  // ③ 每章都变的。紧挨着的前两章给全文：衔接处最容易对不上
  // 审章纲时要审的就是这几章的章纲（在 drafts 里），书里那份不再另给；查资料不管章纲（动笔前每章还会单独审章纲）
  const outlines =
    mode === 'text' ? materials.map((m) => block('章纲', m.outlinePath, read(book, m.outlinePath), 2500)) : []
  const prev = all.filter((c) => c.num < first && c.num >= first - PREV_FULL && chapterBody(book, c.num))
  const prevText = prev.map(
    (c) =>
      `<前面的章 章号="${c.num}" 标题="${c.title}" path="${c.path}">\n${clip(chapterBody(book, c.num)!, PREV_MAX)}\n</前面的章>`,
  )
  const targets = chapters.map((c) =>
    mode === 'outline'
      ? `<要审的章纲 章号="${c.num}" 标题="${c.title}" 说明="这章还没写，审的是章纲">\n${bodyOf(c.num)}\n</要审的章纲>`
      : mode === 'records'
        ? `<最近写好的章 章号="${c.num}" 标题="${c.title}" path="${c.path}">\n${bodyOf(c.num)}\n</最近写好的章>`
        : `<要审的章 章号="${c.num}" 标题="${c.title}" path="${c.path}"${isDraft(c.num) ? ' 说明="写手刚交的这一稿"' : ''}>\n${bodyOf(c.num)}\n</要审的章>`,
  )
  const label = spanText(chapters.map((c) => c.num))
  const next = upcoming.length ? spanText(upcoming) : `第 ${first + 1} 章`
  const task =
    mode === 'records'
      ? [
          `动笔写${next}之前，先查一遍资料本身：上面的设定卡（尤其「当前状态」）、伏笔表、时间线，跟已经写好的正文对不对得上。章纲编辑排章纲、写手写下一章，都把这些资料当真，记错一处就一路错下去。`,
          '- 正文为准：资料跟正文对不上（记错了、状态没跟上、漏了后面要用的要紧事实——钱和债、伤病、谁知道了什么、东西在谁手里），where 填「资料」，改法写清哪个文件、哪一行该怎么改。',
          '- 写好的几章自己前后打架（比如钱到底还没还），资料照哪边记都不对，where 填「作者定」；要回头在前面的章里补一句才圆得上的，填「前面的章」。',
          '- 原文从正文里摘：「最近写好的章」「前面的章」，更早的章用 search、read_file 查到了再摘；资料那一边写在问题里（哪个文件、原来写的什么）。',
          '- 章纲不归这回查（动笔前每章还会单独审章纲）；正文自己的文笔、节奏不管；资料里没写的细节不算错，只报写错了的、跟正文打架的、漏了马上要用的。',
          '用 report_issues 交。',
        ].join('\n')
      : mode === 'outline'
        ? `审${label}的章纲：这章还没写，查的是这份计划本身——事情的前因后果、人物为什么这么做、谁这时候知道什么，跟前文、设定卡、伏笔表、时间线、底牌对不对得上，跟卷纲、总纲的方向对不对得上。章纲只写了要发生什么，细节（钱数、钟点、措辞）还没定，别拿缺细节当问题。用 report_issues 交，原文从「要审的章纲」或前面的章里摘；这份章纲里改得了的，where 填「本章」。`
        : `审${label}：照系统提示查逻辑漏洞，用 report_issues 交。要审的是上面「要审的章」；「前面的章」和更早的章只拿来对照——它们跟要审的章对不上要报，它们自己内部的毛病不用报。${drafts.length ? '标着「写手刚交的这一稿」的还没进书（或者刚进书）：书里那一章用 read_file、search 读到的可能是旧的，不算数，就审上面给的这一稿，原文也从这一稿里摘。' : ''}`

  const parts = [
    outline,
    secret,
    ...volumes,
    earlierList,
    ...cards.map((c) => c.text),
    foreshadow,
    timeline,
    ...outlines,
    ...prevText,
    ...targets,
    focus?.trim() ? `<作者这回交代>\n${focus.trim()}\n</作者这回交代>` : null,
    task,
  ].filter((p): p is string => !!p)

  // 界面上「带了：…」照人看的顺序列
  const context = [
    ...chapters.map(
      (c) =>
        `第${c.num}章${mode === 'outline' ? '的章纲' : mode === 'records' ? '（最近写好的）' : isDraft(c.num) ? '（新稿）' : ''}`,
    ),
    ...(prev.length ? [`前${prev.length}章`] : []),
    ...(outline ? ['总纲'] : []),
    ...(volumes.some(Boolean) ? ['卷纲'] : []),
    ...(outlines.some(Boolean) ? ['章纲'] : []),
    ...cards.filter((c) => c.text).map((c) => c.name),
    ...(foreshadow ? ['伏笔表'] : []),
    ...(timeline ? ['时间线'] : []),
    ...(secret ? ['底牌'] : []),
  ]
  return { input: parts.join('\n\n'), context }
}

/** 对原文时不管空白和引号：模型常把 “” 写成 「」 */
const loose = (s: string) => s.replace(/[\s“”「」『』"'‘’]/g, '')

export type QuoteCheck = { ok: true; chapter: number } | { ok: false; why: string }

/**
 * 引的这句在第 q.chapter 章里有没有。那章没有、别的章里正好一章有，就认那一章（章号写错了常有）。
 * bodyOf：某章正文（已经 loose 过），调用方缓存。
 */
export function checkQuote(q: ReviewQuote, nums: number[], bodyOf: (n: number) => string): QuoteCheck {
  const text = loose(q.text)
  if (text.length < 4) return { ok: false, why: `「${q.text}」太短，摘一整句（4–40 字）` }
  if (text.length > 60) return { ok: false, why: `「${clip(q.text, 20)}」太长，摘最要紧的一句，40 字以内` }
  if (bodyOf(q.chapter).includes(text)) return { ok: true, chapter: q.chapter }
  const hits = nums.filter((n) => n !== q.chapter && bodyOf(n).includes(text))
  if (hits.length === 1) return { ok: true, chapter: hits[0] }
  const elided = /…|\.\.\./.test(q.text)
  return {
    ok: false,
    why: `第 ${q.chapter} 章里找不到「${q.text}」${elided ? '：别用省略号把两段接起来，摘连着的一句' : '：要一字不差地摘原文，别改字、别概括'}`,
  }
}

const quoteSchema = z.object({
  chapter: z.number().int().positive().describe('这句在第几章'),
  text: z.string().describe('原文，一字不差，40 字以内'),
})

const issueSchema = z.object({
  severity: z
    .enum(SEVERITIES)
    .describe('硬伤 = 读者一眼能看出来的矛盾或说不通；较大 = 细心的读者会卡住；小 = 抠细节才发现'),
  quotes: z.array(quoteSchema).min(1).max(3).describe('原文；前后对不上的两边各摘一句'),
  problem: z.string().describe('哪里说不通、为什么，一两句大白话'),
  suggestion: z.string().describe('最省事的改法，一句'),
  intentional: z.boolean().optional().describe('拿不准是不是作者故意留的（以后才揭开的秘密）就填 true'),
  // 必填：选填的时候 DeepSeek 一条都不填（11-08 真跑两回 38 条），全按「本章」算，资料、要作者拍板的分不出来
  where: z
    .enum(WHERES)
    .describe('必填，要在哪儿补才圆得上：本章、资料（设定卡章纲伏笔表时间线跟正文对不上）、前面的章、作者定'),
})

/** report_issues：一批问题，原文当场对；对上的记下，对不上的退回去说为什么 */
export function makeReportTool(
  book: Book,
  issues: ReviewIssue[],
  onReject?: (n: number) => void,
  drafts: DraftText[] = [],
) {
  const raw = bodyFrom(book, drafts)
  const cache = new Map<number, string>()
  const bodyOf = (n: number) => {
    if (!cache.has(n)) cache.set(n, loose(raw(n) ?? ''))
    return cache.get(n)!
  }
  return tool(
    async ({ issues: batch }) => {
      const nums = [...new Set([...allChapters(book).map((c) => c.num), ...drafts.map((d) => d.num)])]
      const kept: string[] = []
      const back: string[] = []
      batch.forEach((it, k) => {
        if (issues.length >= ISSUES_MAX) return void back.push(`第 ${k + 1} 条：已经记了 ${ISSUES_MAX} 条，不再收了`)
        const quotes: ReviewQuote[] = []
        const moved: string[] = []
        for (const q of it.quotes) {
          const r = checkQuote(q, nums, bodyOf)
          if (!r.ok) return void back.push(`第 ${k + 1} 条：${r.why}`)
          if (r.chapter !== q.chapter) moved.push(`「${clip(q.text, 12)}」在第 ${r.chapter} 章，章号改过了`)
          quotes.push({ chapter: r.chapter, text: q.text.trim() })
        }
        if (!it.problem.trim()) return void back.push(`第 ${k + 1} 条：问题没写`)
        issues.push({
          severity: it.severity,
          quotes,
          problem: it.problem.trim(),
          suggestion: it.suggestion.trim(),
          ...(it.intentional && { intentional: true }),
          ...(it.where && it.where !== '本章' && { where: it.where }),
        })
        kept.push(`第 ${k + 1} 条${moved.length ? `（${moved.join('；')}）` : ''}`)
      })
      if (back.length) onReject?.(back.length)
      return [
        kept.length ? `记下了 ${kept.join('、')}，一共记了 ${issues.length} 条。` : '这批一条都没记上。',
        back.length ? `没记上的：\n${back.map((b) => `- ${b}`).join('\n')}\n改好了只把这几条再交一次。` : '',
      ]
        .filter(Boolean)
        .join('\n')
    },
    {
      name: 'report_issues',
      description:
        '交一批逻辑问题（可以分两三次交）。每条的原文程序会当场在那一章里对：一字不差才记，对不上的会退回来说为什么。',
      schema: z.object({ issues: z.array(issueSchema).min(1).describe('这一批问题') }),
    },
  )
}

const ORDER: readonly Severity[] = SEVERITIES

const chaptersOf = (i: ReviewIssue) => [...new Set(i.quotes.map((q) => q.chapter))].sort((a, b) => a - b)
const chapterLabel = (nums: number[]) => `第 ${nums.join('、')} 章`

/** 按严重程度排，同一档里按章节先后 */
export function sortIssues(issues: ReviewIssue[]): ReviewIssue[] {
  return ORDER.flatMap((s) =>
    issues.filter((i) => i.severity === s).sort((a, b) => chaptersOf(a)[0] - chaptersOf(b)[0]),
  )
}

const countText = (issues: ReviewIssue[]) =>
  ORDER.map((s) => [s, issues.filter((i) => i.severity === s).length] as const)
    .filter(([, n]) => n)
    .map(([s, n]) => `${s} ${n} 条`)
    .join('、')

/** 修稿改了哪几条（编号照清单）：交给它的、改上了的（那几处改动）、它说没改的（为什么）；没跑成就是 error */
export interface FixMarks {
  tried: Set<number>
  fixed: Map<number, DraftFix[]>
  skipped: Map<number, string>
  error?: string
}

/** 清单开头那句后面跟的：修稿改了几条、剩几条 */
function fixHead(total: number, fix: FixMarks): string {
  if (fix.error) return `修稿没跑成（${clip(fix.error, 60)}），清单上的都没改。`
  const rest = total - fix.fixed.size
  if (!fix.fixed.size) return '修稿一条都没改上，你看。'
  return `修稿按清单改了 ${fix.fixed.size} 条（标着「已改」，改好的已经在稿子里）${rest ? `，剩下 ${rest} 条你看` : ''}。`
}

/** 清单上「本章」以外的标法 */
const WHERE_TAG: Record<Where, string> = { 本章: '', 资料: '交给记账员', 前面的章: '要改前面的章', 作者定: '要你拍板' }

/** 资料的问题记给记账员的那一句 */
const noteOf = (i: ReviewIssue) =>
  clip(
    `${chapterLabel(chaptersOf(i))}：${i.quotes.map((q) => `「${q.text}」`).join('／')}：${i.problem}（改法：${i.suggestion}）`,
    300,
  )

/** 审出来的资料问题记下来，等记账员下次记账时一并改；返回记了几条 */
function handRecords(book: Book, chapter: number, issues: ReviewIssue[]): number {
  const records = issues.filter((i) => whereOf(i) === '资料')
  addRecordNotes(
    book,
    records.map((i) => ({ chapter, text: noteOf(i) })),
  )
  return records.length
}

/**
 * 给作者看的清单（Markdown）：按严重程度分组，编号从头到尾连着（作者说「照第 3 条改」不会指错）。fix：修稿改过的标出来。
 * recordsNow：资料的问题记账员马上就改（连着写动笔前查资料），不是等下次记账
 */
export function formatReport(
  label: string,
  issues: ReviewIssue[],
  summary = '',
  fix?: FixMarks,
  recordsNow = false,
): string {
  const said = summary.trim()
  if (!issues.length) return `审稿员看完了${label}，没发现逻辑上对不上的地方。${said ? `\n\n${said}` : ''}`
  const sorted = sortIssues(issues)
  const records = sorted.filter((i) => whereOf(i) === '资料').length
  const lines = [
    `审稿员看完了${label}：${countText(sorted)}。${fix ? fixHead(sorted.length, fix) : ''}${records ? `资料的问题 ${records} 条交给记账员，${recordsNow ? '动笔前先改好' : '下次记账时一并改'}。` : ''}`,
  ]
  if (said) lines.push('', said)
  let n = 0
  for (const sev of ORDER) {
    const group = sorted.filter((i) => i.severity === sev)
    if (!group.length) continue
    lines.push('', `**${sev}**`, '')
    for (const i of group) {
      const nums = chaptersOf(i)
      const quotes = i.quotes.map((q) => `「${q.text}」${nums.length > 1 ? `（第 ${q.chapter} 章）` : ''}`).join('／')
      const k = ++n
      const done = fix?.fixed.get(k)
      const tried = !done && fix?.tried.has(k)
      const tags = [
        done ? '已改' : tried ? '修稿没改' : '',
        WHERE_TAG[whereOf(i)],
        i.intentional ? '可能是故意留的' : '',
      ].filter(Boolean)
      lines.push(`${k}. **${chapterLabel(nums)}**${tags.length ? `（${tags.join('，')}）` : ''}：${quotes}`)
      lines.push(`   - 问题：${i.problem}`)
      lines.push(`   - 改法：${i.suggestion}`)
      for (const d of done ?? []) lines.push(`   - 改成：「${clip(d.after, 160)}」`)
      if (tried && !fix?.error) lines.push(`   - 没改：${fix?.skipped.get(k) ?? '修稿没说为什么'}`)
    }
  }
  return lines.join('\n')
}

/** 交回主助手的回执：清单已经原样贴进会话了，这里每条一行，够它接着办事 */
export function reviewReceipt(label: string, issues: ReviewIssue[]): string {
  if (!issues.length) return `审稿员看完了${label}，没发现逻辑上对不上的地方（这句已经贴在会话里了）。`
  const sorted = sortIssues(issues)
  return [
    `审稿员看完了${label}：${countText(sorted)}。带原文和改法的完整清单已经原样贴在会话里，作者看得到：别复述，最多点一句最要紧的；作者说照哪几条改再动手（小处用 propose_edit；要大改就 write_chapter，把那几条原样写进 notes）。${sorted.some((i) => whereOf(i) === '资料') ? '标着「交给记账员」的资料问题已经记下，记账员下次记账时一并改；作者要现在改就调 update_records。' : ''}`,
    ...sorted.map(
      (i, k) =>
        `${k + 1}. [${i.severity}${whereOf(i) === '本章' ? '' : `·${WHERE_TAG[whereOf(i)]}`}] ${chapterLabel(chaptersOf(i))}：${clip(i.problem, 120)}（改法：${clip(i.suggestion, 80)}）`,
    ),
  ].join('\n')
}

const describeCall = (call: { name: string; args: Record<string, unknown> }) => {
  if (call.name === 'report_issues') {
    const n = Array.isArray(call.args.issues) ? call.args.issues.length : 0
    return `审稿员交了 ${n} 条`
  }
  if (call.name === 'read_file') return `审稿员在读 ${String(call.args.path ?? '')}`
  if (call.name === 'search') return `审稿员在全书搜「${String(call.args.query ?? '')}」`
  return '审稿员在看目录'
}

/** 审出来的：清单（已经按严重程度排好）、审稿员最后那一两句、带了什么、用量 */
interface Found {
  label: string
  issues: ReviewIssue[]
  summary: string
  context: string[]
  usage?: Usage
}

/** 审第 from–to 章：跑审稿员，拿回排好的问题。没东西可审的说为什么 */
async function reviewIssues(
  env: DelegateEnv,
  from: number,
  to: number,
  focus: string | undefined,
  drafts: DraftText[],
  mode: ReviewMode = 'text',
  upcoming: number[] = [],
): Promise<Found | { error: string }> {
  const plan = reviewPlan(env.book, from, to, drafts)
  if (plan.error) return { error: plan.error }
  const nums = plan.chapters.map((c) => c.num)
  const label =
    mode === 'records'
      ? '动笔前的资料（设定卡、伏笔表、时间线）'
      : mode === 'outline'
        ? `${spanText(nums)}的章纲`
        : `${spanText(nums)}${drafts.length ? '（写手刚交的这一稿）' : ''}`
  const { input, context } = reviewerInput(env.book, plan.chapters, focus, drafts, mode, upcoming)

  const issues: ReviewIssue[] = []
  let rejected = 0
  const tools = [
    ...makeReadTools(env.book, undefined, { hide: isOldReview, hideNote: OLD_REVIEW_NOTE }).filter((t) =>
      ['list_files', 'read_file', 'search'].includes(t.name),
    ),
    makeReportTool(env.book, issues, (n) => (rejected += n), drafts),
  ]
  const system = reviewerSystem(env.book)
  const agent = buildAgent({ llm: env.llm, protocol: env.protocol, system, tools, maxToolRounds: REVIEW_ROUNDS })
  const t0 = Date.now()
  let lastAt = t0
  let summary = ''
  let usage: Usage | undefined
  env.log?.write('reviewer.start', {
    from: nums[0],
    to: nums[nums.length - 1],
    inputChars: input.length,
    ...(drafts.length && { draft: true }),
    ...(mode === 'outline' && { outline: true }),
    ...(mode === 'records' && { records: true }),
  })
  env.log?.detail('审稿员', { system, input })
  // 跟记账员一样带上 messages 模式：模型调用走流式（有的中转只认流式），字不往外推，只看 updates
  const stream = await agent.stream(
    { messages: [new HumanMessage(input)] },
    { streamMode: ['updates', 'messages'], recursionLimit: recursionLimitFor(REVIEW_ROUNDS), signal: env.signal },
  )
  for await (const [mode, payload] of stream as AsyncIterable<[string, unknown]>) {
    if (mode !== 'updates') continue
    const update = payload as Record<string, { messages?: BaseMessage[] }>
    for (const msg of update.agent?.messages ?? []) {
      if (!(msg instanceof AIMessage)) continue
      usage = addUsage(usage, usageOf(msg))
      const text = textOf(msg).trim()
      if (text) summary = text
      for (const call of msg.tool_calls ?? []) env.onProgress?.(describeCall(call))
      lastAt = Date.now()
    }
    for (const msg of update.tools?.messages ?? []) {
      if (!(msg instanceof ToolMessage)) continue
      env.log?.write('tool', {
        who: '审稿员',
        name: msg.name,
        result: clip(textOf(msg), 300),
        took: Date.now() - lastAt,
      })
    }
    if (update.tools) lastAt = Date.now()
  }
  const sorted = sortIssues(issues)
  env.log?.write('reviewer.done', {
    issues: issues.length,
    counts: countText(sorted),
    rejected,
    usage,
    took: Date.now() - t0,
    summary: clip(summary, 200),
  })
  return { label, issues: sorted, summary: clip(summary, 400), context, usage }
}

const hardOf = (issues: ReviewIssue[]) => issues.filter((i) => i.severity === '硬伤').length

/** 审第 from–to 章（只给 from 就是一章）。focus：作者这回特别要查的 */
export async function runReviewer(
  env: DelegateEnv,
  from: number,
  to: number = from,
  focus?: string,
  drafts: DraftText[] = [],
): Promise<DelegateResult> {
  const r = await reviewIssues(env, from, to, focus, drafts)
  if ('error' in r) return { receipt: r.error, context: [] }
  handRecords(env.book, Math.max(from, to), r.issues)
  return {
    receipt: reviewReceipt(r.label, r.issues),
    report: formatReport(r.label, r.issues, r.summary),
    context: r.context,
    usage: r.usage,
    review: { issues: r.issues.length, hard: hardOf(r.issues), counts: countText(r.issues) },
  }
}

/** 写手交稿前审过、修过的结果：改完的稿、给作者的清单、几条几条 */
export interface DraftReview {
  /** 改完的稿（一处没改就是原稿） */
  text: string
  /** 给作者看的清单；没审成就是那一句 */
  report: string
  review?: NonNullable<DelegateResult['review']>
  usage?: Usage
}

/**
 * 写手交稿前（开着「审稿」时）：审这一稿；硬伤、较大（拿不准是不是故意留的不算）交给修稿，只改被点名的那几句。
 * 小毛病、可能是故意留的、修稿说改不了的，留在清单上给作者看。审稿员、修稿出错都不拦稿子；作者点了停就往外抛。
 */
export async function reviewAndFix(env: DelegateEnv, chapter: number, draft: DraftText): Promise<DraftReview> {
  let usage: Usage | undefined
  try {
    const r = await reviewIssues(env, chapter, chapter, undefined, [draft])
    if ('error' in r) return { text: draft.body, report: `审稿员没审成：${r.error}` }
    usage = r.usage
    const numbered = r.issues.map((issue, k) => ({ n: k + 1, issue }))
    handRecords(env.book, chapter, r.issues)
    const fixable = numbered.filter(
      ({ issue }) => issue.severity !== '小' && !issue.intentional && whereOf(issue) === '本章',
    )
    let text = draft.body
    let marks: FixMarks | undefined
    if (fixable.length) {
      const tried = new Set(fixable.map((f) => f.n))
      env.onProgress?.(`修稿在改 ${fixable.length} 条`)
      try {
        const fx = await fixDraft(
          env,
          chapter,
          draft.title,
          draft.body,
          fixable,
          materialsFor(env.book, chapter, draft.title),
        )
        usage = addUsage(usage, fx.usage)
        text = fx.text
        const fixed = new Map<number, DraftFix[]>()
        for (const d of fx.fixes) fixed.set(d.issue, [...(fixed.get(d.issue) ?? []), d])
        marks = { tried, fixed, skipped: fx.skipped }
      } catch (e) {
        if (env.signal?.aborted) throw e
        marks = { tried, fixed: new Map(), skipped: new Map(), error: errText(e) }
      }
    }
    const fixed = marks?.fixed ?? new Map<number, DraftFix[]>()
    return {
      text,
      report: formatReport(r.label, r.issues, r.summary, marks),
      review: {
        issues: r.issues.length,
        hard: hardOf(r.issues),
        counts: countText(r.issues),
        fixed: fixed.size,
        // 资料的硬伤交给记账员了，不算没改掉
        openHard: numbered.filter(
          ({ n, issue }) => issue.severity === '硬伤' && whereOf(issue) !== '资料' && !fixed.has(n),
        ).length,
      },
      usage,
    }
  } catch (e) {
    if (env.signal?.aborted) throw e
    return { text: draft.body, report: `审稿员没审成（${clip(errText(e), 100)}），稿子照常交了。`, usage }
  }
}

/** 审章纲的结果：清单、交给章纲编辑重排的那几条、要不要停下等作者 */
export interface OutlineReview {
  /** 给作者看的清单（没有问题就是 null） */
  report: string | null
  /** 交给章纲编辑重排的：「本章」的硬伤、较大（不算可能是故意留的），一条一段，编号照清单 */
  fixable: string
  /** 「本章」的硬伤几条：作者自己写的章纲有这个就停，不替作者改 */
  hardHere: number
  /** 要回头改前面的章、要作者拍板的硬伤几条：章纲重排也圆不上，停下等作者 */
  blocking: number
  issues: number
  counts: string
  usage?: Usage
}

/**
 * 连着写里写手动笔之前审这一章的章纲（开着「审稿」时）：改一份章纲比改一章正文便宜，也免得正文按着有漏洞的计划写。
 * 资料的问题照样记给记账员。审稿员出错往外抛，调用的地方决定停不停。
 */
export async function reviewOutline(
  env: DelegateEnv,
  chapter: number,
  title: string,
  outline: string,
): Promise<OutlineReview> {
  const path = `大纲/章纲/${String(chapter).padStart(4, '0')}.md`
  const r = await reviewIssues(
    env,
    chapter,
    chapter,
    undefined,
    [{ num: chapter, title, path, body: outline }],
    'outline',
  )
  if ('error' in r) return { report: null, fixable: '', hardHere: 0, blocking: 0, issues: 0, counts: '' }
  handRecords(env.book, chapter, r.issues)
  const numbered = r.issues.map((issue, k) => ({ n: k + 1, issue }))
  const here = numbered.filter(({ issue }) => whereOf(issue) === '本章' && !issue.intentional)
  const fixable = here.filter(({ issue }) => issue.severity !== '小')
  return {
    report: r.issues.length ? formatReport(r.label, r.issues, r.summary) : null,
    fixable: fixable
      .map(({ n, issue }) =>
        [
          `${n}. [${issue.severity}] 原文：${issue.quotes.map((q) => `「${q.text}」（第 ${q.chapter} 章${q.chapter === chapter ? '的章纲' : ''}）`).join('／')}`,
          `   问题：${issue.problem}`,
          `   改法：${issue.suggestion}`,
        ].join('\n'),
      )
      .join('\n'),
    hardHere: here.filter(({ issue }) => issue.severity === '硬伤').length,
    blocking: numbered.filter(
      ({ issue }) =>
        issue.severity === '硬伤' &&
        !issue.intentional &&
        (whereOf(issue) === '前面的章' || whereOf(issue) === '作者定'),
    ).length,
    issues: r.issues.length,
    counts: countText(r.issues),
    usage: r.usage,
  }
}

/** 动笔前查资料的结果 */
export interface RecordsCheck {
  /** 给作者看的清单（没有问题就是 null） */
  report: string | null
  /** 资料记错的几条（已经记给记账员） */
  records: number
  /** 其中要马上改的（硬伤、较大）：调用的地方让记账员动笔前就改；只有小的，等下次记账一并改 */
  urgent: number
  /** 要回头改前面的章、要作者拍板的硬伤几条：停下等作者 */
  blocking: number
  issues: number
  counts: string
  /** 没查成：为什么 */
  skipped?: string
  usage?: Usage
}

/**
 * 连着写动笔之前（开着「审稿」、前面写过章时）查一遍资料本身：设定卡、伏笔表、时间线跟已经写好的正文对不对得上。
 * 审章纲、写手都把这些当真用，记错一处就一路错下去。last：最近写好的那一章；upcoming：接下来要写的几章。
 * 资料的问题照样记给记账员（handRecords），调用的地方决定让它马上改；要作者拍板的硬伤调用的地方停下。
 * 这回没有「本章」可改：标了「本章」的是已经写好的正文要改，算「前面的章」。审稿员出错往外抛。
 */
export async function reviewRecords(env: DelegateEnv, last: number, upcoming: number[]): Promise<RecordsCheck> {
  const r = await reviewIssues(env, last, last, undefined, [], 'records', upcoming)
  if ('error' in r) return { report: null, records: 0, urgent: 0, blocking: 0, issues: 0, counts: '', skipped: r.error }
  for (const i of r.issues) if (whereOf(i) === '本章') i.where = '前面的章'
  const records = handRecords(env.book, last, r.issues)
  const urgent = r.issues.filter((i) => whereOf(i) === '资料' && i.severity !== '小').length
  const blocking = r.issues.filter(
    (i) => i.severity === '硬伤' && !i.intentional && (whereOf(i) === '前面的章' || whereOf(i) === '作者定'),
  ).length
  return {
    report: r.issues.length ? formatReport(r.label, r.issues, r.summary, undefined, !blocking && urgent > 0) : null,
    records,
    urgent,
    blocking,
    issues: r.issues.length,
    counts: countText(r.issues),
    usage: r.usage,
  }
}

/** 写手回执后面跟的那句（给主助手）：审出几条、修稿改了几条、还剩几条；还有没改掉的硬伤就先停下给作者看 */
export function draftReviewLine(r: DelegateResult): string {
  const v = r.review
  if (!v) return r.report ?? ''
  if (!v.issues) return '审稿员审了这一稿，没发现逻辑问题。'
  const rest = v.issues - (v.fixed ?? 0)
  return [
    `审稿员审了这一稿：${v.counts}；`,
    v.fixed ? `修稿按清单改了 ${v.fixed} 条，已经改进稿子里了` : '没有自动改',
    rest ? `，还有 ${rest} 条要作者看` : '',
    '。带原文和改法的清单已经贴在会话里，别复述；资料的问题记账员记账时一并改。',
    v.openHard ? '还有没改掉的硬伤：先告诉作者，作者说怎么改再改，别接着写下一章。' : '',
  ].join('')
}

/** 主助手的 review_chapters。清单原样贴进主助手这条回复（env.onReport），主助手只收到每条一行的回执 */
export function makeReviewTools(envFor: (tool: 'review_chapters') => DelegateEnv) {
  const review = tool(
    async ({ from, to, focus }) => {
      const env = envFor('review_chapters')
      const r = await runReviewer(env, from, to ?? from, focus)
      if (r.report) env.onReport?.(r.report)
      return r.receipt
    },
    {
      name: 'review_chapters',
      description: `交给审稿员查逻辑漏洞（作者说「审一下」「有没有漏洞」「前后对得上吗」时用）：前后矛盾、因果说不通、人物知道了不该知道的、钱数日期算不拢、查案推理有缺口。只查逻辑，不管文笔；只出意见，不改稿。审第 from 章到第 to 章（只审一章就只填 from），一次最多 ${REVIEW_MAX_CHARS / 10_000} 万字正文。带原文和改法的清单程序会原样贴进你这条回复，作者看得到，你别复述。`,
      schema: z.object({
        from: z.number().int().positive().describe('从第几章审起'),
        to: z.number().int().positive().optional().describe('审到第几章；只审一章不填'),
        focus: z.string().optional().describe('作者这回特别要查的，原话照抄，如「钱数对不对」；没有就不填'),
      }),
    },
  )
  return [review]
}
