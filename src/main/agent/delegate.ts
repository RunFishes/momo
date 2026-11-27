// 交给子角色的活：写手写一章、记账员记一章的账、连着写好几章。
//
// 主助手的工具（write_chapter / write_chapters / update_records）和章节右键（ChatRequest.delegate）都走这里。
// 每次都是一次性调用：拼输入 → 跑模型 → 收尾（出提议、查禁用词）→ 交回一行回执。
// 子角色不看会话历史；交回的只是回执，稿子和改动作者在审阅里看，主助手的上下文里不会多出一整章正文。
// 写新的一章之前先交接：上一章没记过账（ledger.ts），写手拿到的人物状态、伏笔就是旧的。

import { tool } from '@langchain/core/tools'
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type AIMessageChunk,
  type BaseMessage,
} from '@langchain/core/messages'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { existsSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import type { Book, ChapterNode, EntryNode, ProposalCard, Protocol, RefCheck, RefHit, Usage } from '@shared/types'
import { countWords, pad4, splitFrontmatter } from '@shared/text'
import { resolveBookLimits } from '@shared/limits'
import { bannedWords } from '@shared/publish'
import { hasContent, stripHints } from '@shared/state'
import { clipTable } from '@shared/table'
import { changedChars } from '@shared/diff'
import { chapterMaterials, clipCard, extraBlocks, writerBrief, type ChapterMaterials } from './brief'
export { clipCard } from './brief'
import {
  ARCHIVIST_PATHS,
  archivistSystem,
  CHAIN_MAX,
  chapterRange,
  readRequirements,
  styleRefs,
  writerSystem,
} from './roles'
import {
  allChoppySpots,
  BEATS_OK,
  choppiness,
  choppySpots,
  commaSwapped,
  paddedBeat,
  paragraphsOf,
  SPOTS_MAX,
  spokenLines,
  type ChoppySpot,
} from './rhythm'
import { buildAgent, recursionLimitFor, textOf } from './graph'
import { makeProposeTools, makeReadTools, submitted, type OnCard } from './tools'
import { annotateProposal, EditError, proposeBody, proposeNewChapter, type AutoOutcome } from '../proposals'
import { checkAgainstRefs, checkSummary, copiedFrom, proposalChecker } from '../refs/check'
import { allChapters, chapterFile, planChapter, readTree, type ChapterPlan } from '../content'
import { loadMethods, pinnedMethods } from '../methods'
import { safePath } from '../paths'
import type { RunLog } from '../runlog'
import {
  bodyChanges,
  chapterBody,
  isRecorded,
  markRecorded,
  needsRecords,
  recordedSince,
  recordedText,
  wasRecorded,
  recordNotes,
  dropRecordNotes,
  type BodyChanges,
  type RecordNote,
} from './ledger'
import { cleanTitle, nameChapter, proposeOutline, runPlanner } from './planner'
import {
  draftReviewLine,
  reviewAndFix,
  reviewOutline,
  reviewRecords,
  type DraftReview,
  type OutlineReview,
  type RecordsCheck,
} from './reviewer'
import { addUsage, usageOf } from './usage'
import { errText } from '../llm/errors'

export interface DelegateEnv {
  book: Book
  llm: BaseChatModel
  protocol: Protocol
  /** 提议挂在哪个会话上：作者处理完，结果会在那个会话的下一轮告诉主助手 */
  threadId: string
  /** 提议存好以后：会话里显示卡片；自动模式下顺手替作者应用，返回结果 */
  onCard: OnCard
  /** 进度：写了多少字、在读哪个文件，显示在会话里那一行工具上 */
  onProgress?: (text: string) => void
  signal?: AbortSignal
  /** 书库根目录：方法资料库里作者自己的卡在这下面；不传就只用内置卡 */
  libraryRoot?: string
  /** 生成日志（runlog.ts）：写手、记账员拿了什么、写了多少、用了多久 */
  log?: RunLog
  /** 这一轮开着自动模式：提议由程序替作者应用。交接时先记上一章的账、连着写，都只在这时候做 */
  auto?: boolean
  /** 审稿员的清单：原样贴进主助手这条回复（作者在会话里看得到，下一轮主助手翻历史也看得到） */
  onReport?: (markdown: string) => void
  /** 开着输入框底下的「审稿」：写手每交一稿，审稿员接着审这一稿；连着写碰到硬伤停在那章 */
  review?: boolean
}

export interface DelegateResult {
  receipt: string
  /** 这次子角色拿到了哪些资料，界面上显示「带了：…」 */
  context: string[]
  usage?: Usage
  /** 写手交上去的稿子：章名、字数；没自动应用的说为什么；notes 是禁用词、参考书这类要提一句的 */
  draft?: { title: string; chars: number; held?: string; notes: string[]; text: string; path: string }
  /** 记账员：提了几条、自动应用了几条；rerecord：这章记过账，这回是重记 */
  records?: { proposals: number; applied: number; rerecord?: boolean }
  /** 重记时记账员查出来的：后面已经写了的章里可能对不上的地方（一条一句，正文它不能改，要转告作者） */
  conflicts?: string[]
  /** 重记时回执里讲后面几章的那一段（对不上的几条，或者「查过，没发现对不上的」），别处转述时整段带上 */
  later?: string
  /** 审稿员：给作者看的完整清单（Markdown）。章节旁「审稿」按钮那条回复就是它 */
  report?: string
  /** 审稿员：一共几条、几条硬伤、「硬伤 1 条、较大 2 条」；写手交稿前审过的，还有修稿改了几条、还剩几条硬伤没改掉 */
  review?: { issues: number; hard: number; counts: string; fixed?: number; openHard?: number }
  /** 连着写：这回写成了几章（作者说一句话最多写 CHAIN_MAX 章，makeDelegateTools 数着） */
  wrote?: number
}

const chars = (t: string) => countWords(t).chars
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t)

/** 写手偶尔会多写一行标题或者套一层代码块，交稿前去掉 */
export function cleanDraft(text: string, m: Pick<ChapterMaterials, 'chapter'>): string {
  let t = text
    .trim()
    .replace(/^```[\w-]*\n([\s\S]*?)\n```$/, '$1')
    .trim()
  const first = t.split('\n')[0].trim()
  const title = m.chapter.title.trim()
  if (
    /^#{0,6}\s*第\s*[0-9零一二三四五六七八九十百千]+\s*章/.test(first) ||
    (title && first.replace(/^#+\s*/, '') === title)
  )
    t = t.split('\n').slice(1).join('\n').trim()
  return t
}

/** 资料里带了什么（给界面看） */
export function contextItems(m: ChapterMaterials): string[] {
  const items = [`第${m.chapter.num}章`]
  if (m.outline) items.push('章纲')
  for (const [label] of extraBlocks(m)) items.push(label.replace(/^设定(·金手指)?：/, ''))
  return items
}

// ── 写手 ──

/**
 * 写手写一章。这章还没建也行（新书最常见：章纲有了、章节一个没建）：照章纲写完，交一条「新建第 N 章」的提议，
 * 作者接受一次就建好这章、正文也填好；title 是那时用的章名。
 */
/** 主助手指给写手的文件：最多 3 个，读不到的跳过并说一声 */
function extraFiles(
  book: DelegateEnv['book'],
  paths: string[] = [],
): { files: { path: string; text: string }[]; missing: string[] } {
  const files: { path: string; text: string }[] = []
  const missing: string[] = []
  for (const path of paths.slice(0, 3)) {
    const text = readRaw(book, path)
    if (text === null) missing.push(path)
    else files.push({ path, text })
  }
  return { files, missing }
}

export async function runWriter(
  env: DelegateEnv,
  chapter: number,
  notes?: string,
  title?: string,
  files?: string[],
): Promise<DelegateResult> {
  let plan: ChapterPlan | null = null
  let m = chapterMaterials(env.book, chapter)
  if (!m) {
    const p = planChapter(env.book, chapter, title)
    if ('error' in p) return { receipt: p.error, context: [] }
    plan = p
    m = chapterMaterials(env.book, chapter, p)!
  }
  if (!m.outline && !notes?.trim())
    return {
      receipt: `第 ${chapter} 章${plan ? '还没建，也' : ''}还没有章纲，写手没东西可照着写。先和作者把章纲定下来（或提议一份 ${m.outlinePath}），再交给写手。`,
      context: [],
    }

  const extra = extraFiles(env.book, files)
  // 带了什么给作者看得见：固定栏目、指给它的文件、文风参考
  const context = [
    ...contextItems(m),
    ...extra.files.map((f) => f.path.split('/').pop()!.replace(/\.md$/, '')),
    ...styleRefs(env.book, env.libraryRoot).map((r) => `文风参考《${r.title}》`),
  ]
  const methods = pinnedMethods({ 方法: m.methodKeys }, loadMethods(env.libraryRoot))
  const messages: BaseMessage[] = [
    new SystemMessage(writerSystem(env.book, env.libraryRoot)),
    new HumanMessage(writerBrief(m, { notes, range: chapterRange(env.book), methods, extra: extra.files })),
  ]
  const skipped = extra.missing.length ? `指给写手的这几个文件没找到，没给它：${extra.missing.join('、')}。` : ''
  let usage: Usage | undefined
  const t0 = Date.now()
  const brief = String(messages[1].content)
  env.log?.write('writer.start', {
    chapter,
    fresh: !!plan,
    path: plan?.path ?? m.chapter.path,
    context,
    files: extra.files.map((f) => f.path),
    briefChars: brief.length,
  })
  env.log?.detail('写手', { system: String(messages[0].content), brief })
  let compressed = false
  let hits: string[] = []
  let draft = ''
  const done = (more: Record<string, unknown> = {}) =>
    env.log?.write('writer.done', {
      chapter,
      chars: chars(draft),
      compressed,
      banned: hits,
      usage,
      took: Date.now() - t0,
      ...more,
    })

  const write = async () => {
    let text = ''
    let shown = 0
    const stream = await env.llm.stream(messages, { signal: env.signal })
    for await (const chunk of stream as AsyncIterable<AIMessageChunk>) {
      text += textOf(chunk)
      usage = addUsage(usage, usageOf(chunk))
      if (text.length - shown >= 120) {
        shown = text.length
        env.onProgress?.(`写手在写：已写 ${chars(text)} 字`)
      }
    }
    return cleanDraft(text, m)
  }

  draft = await write()
  // 超了单章上限就让写手压一次（再超就交不上，回执里说清楚）
  const max = resolveBookLimits(env.book).chapter.maxChars
  if (max && chars(draft) > max) {
    env.onProgress?.(`写了 ${chars(draft)} 字，超过上限 ${max}，让写手压一压`)
    messages.push(
      new AIMessage(draft),
      new HumanMessage(`这稿 ${chars(draft)} 字，超过单章上限 ${max}。压到 ${max} 字以内，情节不变，只输出正文。`),
    )
    compressed = true
    draft = await write()
  }
  if (!draft) {
    done({ error: '没写出东西' })
    return { receipt: '写手没写出东西。', context, usage }
  }

  // 碎句：程序数出来连着的小短句、段尾一句「她没碰。」的，只把那几段发回给写手并一并（一轮）。
  // 并出来的每一处程序再量一遍：台词动了的、注水的、还是碎的，那一处不换。出错不拦稿子
  // 没换成的不闷着：哪几处、为什么，记进日志，也贴进会话给作者看
  let smoothed = 0
  let unsmoothed = 0
  if (choppySpots(draft).length) {
    try {
      env.onProgress?.(`有 ${choppySpots(draft).length} 处句子太碎，让写手并一并`)
      const fixed = await smoothDraft(env, messages[0], draft)
      env.log?.write('writer.smooth', {
        chapter,
        spots: fixed.spots,
        merged: fixed.merged,
        left: fixed.left,
        skipped: fixed.skipped,
        usage: fixed.usage,
      })
      usage = addUsage(usage, fixed.usage)
      draft = fixed.text
      smoothed = fixed.merged
      unsmoothed = fixed.left.length + fixed.skipped
      const note = smoothReport(chapter, fixed)
      if (note) env.onReport?.(note)
    } catch (e) {
      if (env.signal?.aborted) throw e
      env.log?.write('writer.smooth', { chapter, error: errText(e) })
    }
  }

  // 和资料库里的参考书对照：一字不差的句子、改字照抄、人家的名字、（勾了文风参考的）节奏。
  // 超过红线的先不交：只让写手把标红的那几句换个说法（最多两轮），再查一遍
  let refCheck = checkAgainstRefs(env.libraryRoot, env.book, draft)
  let scrubbed = 0
  for (let round = 0; round < SCRUB_ROUNDS && refCheck?.level === 'red' && copiedFrom(refCheck); round++) {
    env.onProgress?.(`有 ${refCheck.overlaps.length + (refCheck.chains?.length ?? 0)} 处和参考书太像，让写手换个说法`)
    const fixed = await scrubDraft(env, messages[0], draft, refCheck)
    env.log?.write('writer.scrub', {
      chapter,
      round: round + 1,
      spans: fixed.spans,
      replaced: fixed.replaced,
      usage: fixed.usage,
    })
    usage = addUsage(usage, fixed.usage)
    if (!fixed.replaced) break
    draft = fixed.text
    scrubbed += fixed.replaced
    refCheck = checkAgainstRefs(env.libraryRoot, env.book, draft)
  }
  // 开着「审稿」：交上去之前先审这一稿；审出硬伤、较大的，修稿只改被点名的那几句（在稿子里改，改完才交，作者看到的就是改过的）。
  // 审稿员、修稿出错不拦稿子；作者点了停，这一稿没审就照交（写手已经写完了，别白写）
  let reviewed: DraftReview | null = null
  if (env.review) {
    try {
      env.onProgress?.('审稿员在看这一稿')
      reviewed = await reviewAndFix(env, chapter, {
        num: chapter,
        title: plan?.title ?? m.chapter.title,
        path: plan?.path ?? m.chapter.path,
        body: draft,
      })
      usage = addUsage(usage, reviewed.usage)
      if (reviewed.text !== draft) {
        draft = reviewed.text
        refCheck = checkAgainstRefs(env.libraryRoot, env.book, draft)
      }
    } catch (e) {
      if (!env.signal?.aborted) throw e
      reviewed = { text: draft, report: '审稿被停了：这一稿没审就交了。' }
    }
  }
  const reviewNote = reviewed?.review?.issues
    ? `；审稿查出 ${reviewed.review.issues} 条${reviewed.review.fixed ? `，修稿改了 ${reviewed.review.fixed} 条` : ''}`
    : ''
  const reviewOut = reviewed ? { report: reviewed.report, ...(reviewed.review && { review: reviewed.review }) } : {}
  // 禁用词不在写手提示里，写完对照作者要求的禁用词表查一遍，命中的写进审阅横幅
  hits = bannedWords(readRequirements(env.book)).filter((w) => draft.includes(w))
  const copied = checkSummary(refCheck)
  const rationale = [
    `写手照章纲${m.body.trim() ? '改写' : '写'}的第 ${chapter} 章正文（${chars(draft)} 字）`,
    plan ? '，这章还没建，接受就新建' : '',
    notes?.trim() ? `，作者交代：${clip(notes.trim(), 40)}` : '',
    hits.length ? `；稿子里有禁用词：${hits.join('、')}` : '',
    copied ? `；${copied}` : '',
    smoothed ? `；有 ${smoothed} 处句子太碎，写手并过了` : '',
    unsmoothed ? `；还有 ${unsmoothed} 处太碎的没改成` : '',
    reviewNote,
  ].join('')
  const banned = [
    hits.length ? `稿子里有禁用词：${hits.join('、')}，作者审阅时会看到。` : '',
    scrubbed ? `写手的稿子起先有 ${scrubbed} 处和参考书太像，已经让它换了说法。` : '',
    smoothed ? `稿子里有 ${smoothed} 处句子太碎，已经让写手并过了。` : '',
    unsmoothed
      ? `还有 ${unsmoothed} 处太碎的没改成，稿子里留的是原样${env.onReport ? '；哪几处、为什么已经贴给作者看了，不用再复述' : ''}。`
      : '',
    copied
      ? `注意：${copied}，作者审阅时会看到每一处；作者要改的话，交给写手时把这几处写进 notes 让它换成自己的话。`
      : '',
  ].join('')
  const keep = (id: string) => {
    if (refCheck) annotateProposal(env.book, id, { refCheck })
  }
  // 连着写的回执只要一行：章名、字数，没进书的为什么，禁用词和参考书各一句
  const drafted = (title: string, path: string, auto: AutoOutcome | void): NonNullable<DelegateResult['draft']> => ({
    title,
    path,
    text: draft,
    chars: chars(draft),
    ...(!auto?.applied && { held: auto ? auto.why : '等作者审' }),
    notes: [hits.length ? `有禁用词：${hits.join('、')}` : '', copied].filter(Boolean),
  })
  try {
    if (plan) {
      const p = proposeNewChapter(env.book, plan.path, chapterFile(plan.title, draft), rationale, env.threadId)
      keep(p.id)
      const auto = env.onCard({ id: p.id, path: plan.path, kind: 'new', count: 1, rationale })
      done({
        proposal: p.id,
        ...(copied && { refCheck: copied }),
        ...(auto && { auto: auto.applied ? 'applied' : auto.why }),
        ...(reviewed?.review && { review: reviewed.review.counts || '没发现问题', fixed: reviewed.review.fixed }),
      })
      const how = auto?.applied
        ? '这章还没建，自动模式已经直接建好、正文也填好了（作者能一键撤销）。'
        : `这章还没建，交的是一条「新建第 ${chapter} 章」的提议，作者接受就建好这章、正文也填好了${auto ? `（自动模式没直接应用：${auto.why}）` : ''}。`
      return {
        receipt: `写手交稿了：第 ${chapter} 章「${plan.title}」${chars(draft)} 字。${how}${banned}${skipped}稿子你不用再贴；要看用 read_proposal。`,
        context,
        usage,
        draft: drafted(plan.title, plan.path, auto),
        ...reviewOut,
      }
    }
    const p = proposeBody(env.book, m.chapter.path, draft, rationale, env.threadId)
    keep(p.id)
    const auto = env.onCard({ id: p.id, path: m.chapter.path, kind: 'edit', count: 1, rationale })
    done({
      proposal: p.id,
      ...(copied && { refCheck: copied }),
      ...(auto && { auto: auto.applied ? 'applied' : auto.why }),
      ...(reviewed?.review && { review: reviewed.review.counts || '没发现问题', fixed: reviewed.review.fixed }),
    })
    return {
      receipt: `写手交稿了：第 ${chapter} 章「${m.chapter.title}」${chars(draft)} 字，${submitted(auto, '这一稿')}${banned}${skipped}稿子你不用再贴；要看用 read_proposal。`,
      context,
      usage,
      draft: drafted(m.chapter.title, m.chapter.path, auto),
      ...reviewOut,
    }
  } catch (e) {
    if (!(e instanceof EditError)) throw e
    done({ error: e.message })
    return { receipt: `写手写了 ${chars(draft)} 字，但没交上：${e.message}`, context, usage }
  }
}

// ── 写手交稿前：和参考书太像的几句换个说法 ──

/** 超过红线时最多让写手改几轮 */
const SCRUB_ROUNDS = 2

/**
 * 只改标红的那几句（不整章重写）：把撞上的句子编号发给写手，让它一句句换个说法，程序按位置换回稿子里。
 * 回的句数对不上就不换（交原稿，审阅时作者看得到）。
 */
export async function scrubDraft(
  env: Pick<DelegateEnv, 'llm' | 'signal'>,
  system: BaseMessage,
  draft: string,
  check: RefCheck,
): Promise<{ text: string; spans: number; replaced: number; usage?: Usage }> {
  // 稿子里要换的段：一字不差的和改字照抄的，按位置排好、去掉重叠的
  const spans = [...check.overlaps, ...(check.chains ?? [])]
    .filter((h): h is RefHit & { start: number; end: number } => h.start !== undefined && h.end !== undefined)
    .sort((a, b) => a.start - b.start)
    .filter((h, i, all) => i === 0 || h.start >= all[i - 1].end)
  if (!spans.length) return { text: draft, spans: 0, replaced: 0 }
  const ask = [
    '下面这几句和别人的小说几乎一字不差，这本书里不能用。每句换一个说法：意思、语气、长短大致不变，别用原句里的词组和人名。',
    '按编号一行一句输出改好的句子，别的什么都不要写：',
    ...spans.map((h, i) => `${i + 1}. ${draft.slice(h.start, h.end)}`),
  ].join('\n')
  let raw = ''
  let usage: Usage | undefined
  const stream = await env.llm.stream([system, new HumanMessage(ask)], { signal: env.signal })
  for await (const chunk of stream as AsyncIterable<AIMessageChunk>) {
    raw += textOf(chunk)
    usage = addUsage(usage, usageOf(chunk))
  }
  const lines = new Map<number, string>()
  for (const l of raw.split('\n')) {
    const m = /^\s*(\d{1,2})\s*[.、．:：)）]\s*(.+)$/.exec(l)
    if (m) lines.set(Number(m[1]), m[2].trim())
  }
  if (lines.size !== spans.length || [...lines.keys()].some((k) => k < 1 || k > spans.length))
    return { text: draft, spans: spans.length, replaced: 0, usage }
  let text = draft
  for (let i = spans.length - 1; i >= 0; i--)
    text = text.slice(0, spans[i].start) + lines.get(i + 1)! + text.slice(spans[i].end)
  return { text, spans: spans.length, replaced: spans.length, usage }
}

// ── 写手交稿前：太碎的几段并一并 ──

/** 并完的一处最多比原来长多少（倍数、至少放宽几个字）：并句子不是加描写，长出一截的不要 */
const SMOOTH_GROW = 1.25
const SMOOTH_SLACK = 12
/** 最少留多少：并句子也不是删内容 */
const SMOOTH_SHRINK = 0.6

/**
 * 这一处为什么不换：返回一句给作者看的话；能换的返回 undefined。
 * 台词一个字不许动；不许注水、不许删掉一大截；碎句串、「没…」收尾都得比原来少，光把句号换成逗号的不算。
 */
export function smoothRejects(before: string, after: string): string | undefined {
  if (!after.trim()) return '写手交回来是空的'
  if (after.replace(/\s/g, '') === before.replace(/\s/g, '')) return '写手原样交回来，没改'
  const a = chars(before)
  const b = chars(after)
  if (b > Math.max(a * SMOOTH_GROW, a + SMOOTH_SLACK)) return `改完长了太多（${a} 字写成 ${b} 字）`
  if (b < a * SMOOTH_SHRINK) return `改完删掉太多（${a} 字只剩 ${b} 字）`
  if (spokenLines(before).join('\n') !== spokenLines(after).join('\n')) return '动了引号里的话'
  if (commaSwapped(before, after)) return '只是把句号换成逗号，还是一句一顿'
  if (paddedBeat(before, after)) return '只是给「没……」那句加了几个字凑长'
  const was = choppiness(before)
  const now = choppiness(after)
  const inRuns = (c: typeof was) => c.runs.reduce((n, r) => n + r.sentences.length, 0)
  // 两样都不能比原来多；原来有的那样得少下去（「没…」收尾要么没了、要么少了）
  if (inRuns(now) > inRuns(was)) return '改完连着的小短句反而多了'
  if (now.beats.length > was.beats.length) return '改完「没……」的短句反而多了'
  if (inRuns(was) && inRuns(now) >= inRuns(was)) return '连着的小短句没并掉'
  if (was.beats.length && now.beats.length >= was.beats.length)
    return `段尾还是拿「${now.beats[now.beats.length - 1].sentence}」收`
  return undefined
}

/** 这一处换不换 */
export const smoothAccepts = (before: string, after: string): boolean => !smoothRejects(before, after)

/** 发给写手并、但没换成的一处：原文、当初为什么要并、写手回的（没回、原样交回的就没有）、为什么没换 */
export interface SmoothLeft {
  text: string
  why: string
  tried?: string
  reason: string
}

export interface Smoothed {
  text: string
  /** 发给写手几处 */
  spots: number
  /** 换了几处 */
  merged: number
  /** 没换成的那几处，按稿子里的先后 */
  left: SmoothLeft[]
  /** 数出来要并、但超过一回的上限没发的有几处 */
  skipped: number
  usage?: Usage
}

/**
 * 只动程序数出来的那几处（不整章重写）：把那几段编号发给写手，让它把连着的小短句并成正常的句子，程序按段换回稿子里。
 * 每一处单独过 smoothRejects，不过的那一处留原样、记下为什么；写手回的编号对不上的也留原样。
 */
export async function smoothDraft(
  env: Pick<DelegateEnv, 'llm' | 'signal'>,
  system: BaseMessage,
  draft: string,
): Promise<Smoothed> {
  const spots = choppySpots(draft)
  if (!spots.length) return { text: draft, spots: 0, merged: 0, left: [], skipped: 0 }
  const skipped = allChoppySpots(draft).length - spots.length
  // 稿子按行存着（段和段之间空一行）；非空行就是段，段号 → 行号
  const lines = draft.split('\n')
  const rows = lines.flatMap((l, i) => (l.trim() ? [i] : []))
  const original = (s: ChoppySpot) => lines.slice(rows[s.from], rows[s.to] + 1).join('\n')
  const ask = [
    '你这一稿里下面这几处句子切得太碎：一句一个动作、一个画面，连着好几句小短句；或者拿「她没碰。」「他没动。」这样「没做什么」的小短句收段，一章里用得太多。把每一处改一改：',
    '- 连着的小短句要真的改写成一句正常的话：省掉重复的主语，把先后、因果用「就」「才」「又」「一边」这类词带出来。只把句号换成逗号不算改（「门开了，屋里没开灯，她没进去。」还是一句一顿）',
    `- 「没……」「不……」的小短句，全章最多留 ${BEATS_OK} 处：留给那一下「不做」本身就是戏的（递过去的东西他没接），原样照抄回来。其余的这样改：`,
    '  · 删了读者也明白的，直接删（「苏念没说话。」后面本来就没有她的台词）',
    '  · 是同一个人顺着做下来的，去掉主语接到他自己那句后面（「苏念站在门口，手里攥着个布包。她没坐。」→「苏念站在门口，手里攥着个布包，没坐。」）',
    '  · 是另一个人的反应，别用逗号硬接到前一个人的句子后面：能删就删，不能删就写成他做了什么',
    '  · 不许加个宾语把它凑长（「顾承渊没接那份文件。」），不许换一句别的小短句顶上',
    '- 只改句子，不加东西也不丢东西：不加新的细节、比喻、心理和解释；有用的信息别删（「嘴唇动了一下，没有出声」这种本来就顺的句子不用动）；事情的先后不许调换；每一处的字数跟原来差不多，不许写成一大段描写',
    '- 引号里的话一个字不动；分段照原来的，可以把一句一段的并进上一段',
    '例子：「他把烟掐了。烟灰缸是满的。他没说话。」→「他把烟掐在已经满了的烟灰缸里。」',
    '按编号输出改好的，每处先单独一行写【编号】，下面接改好的段落，别的什么都不要写：',
    ...spots.map((s, i) => `【${i + 1}】（${s.why}）\n${original(s)}`),
  ].join('\n')
  let raw = ''
  let usage: Usage | undefined
  const stream = await env.llm.stream([system, new HumanMessage(ask)], { signal: env.signal })
  for await (const chunk of stream as AsyncIterable<AIMessageChunk>) {
    raw += textOf(chunk)
    usage = addUsage(usage, usageOf(chunk))
  }
  // 【1】…【2】… 切开；编号后面带的括号说明（照抄了我们给的）不算正文
  const answers = new Map<number, string>()
  const marks = [...raw.matchAll(/^[ \t]*【(\d{1,2})】[^\n]*$/gm)]
  marks.forEach((m, i) => {
    const body = raw.slice(m.index! + m[0].length, marks[i + 1]?.index ?? raw.length)
    if (!answers.has(Number(m[1]))) answers.set(Number(m[1]), paragraphsOf(body).join('\n\n'))
  })
  let merged = 0
  const left: SmoothLeft[] = []
  const same = (x: string, y: string) => x.replace(/\s/g, '') === y.replace(/\s/g, '')
  // 从后往前换，前面的行号不会跟着变
  for (let i = spots.length - 1; i >= 0; i--) {
    const after = answers.get(i + 1)
    const before = original(spots[i])
    const reason = after === undefined ? '写手没回这一处' : smoothRejects(before, after)
    if (after === undefined || reason) {
      const tried = after?.trim() && !same(after, before) ? { tried: after } : {}
      left.unshift({ text: before, why: spots[i].why, ...tried, reason: reason! })
      continue
    }
    lines.splice(rows[spots[i].from], rows[spots[i].to] - rows[spots[i].from] + 1, ...after.split('\n'))
    merged++
  }
  return { text: merged ? lines.join('\n') : draft, spots: spots.length, merged, left, skipped, usage }
}

const oneLine = (t: string, n: number) => clip(paragraphsOf(t).join(' / '), n)

/**
 * 并碎句以后还留着原样的那几处，贴给作者看：哪一段、写手改成了什么、为什么没换。都换了就不贴（返回空串）。
 * 程序只挡不改：没换成的作者自己定，留着、手改、还是让写手重写那一段。
 */
export function smoothReport(chapter: number, r: Pick<Smoothed, 'spots' | 'merged' | 'left' | 'skipped'>): string {
  if (!r.left.length && !r.skipped) return ''
  const head = [
    `第 ${chapter} 章写手交的稿子里有 ${r.spots + r.skipped} 处句子太碎，发回去让它并，换了 ${r.merged} 处`,
    r.left.length ? `，有 ${r.left.length} 处没改成（稿子里留的是原样）：` : '。',
  ].join('')
  const rows = r.left.map((x) =>
    x.tried
      ? `- 「${oneLine(x.text, 60)}」写手改成「${oneLine(x.tried, 60)}」，没换：${x.reason}`
      : `- 「${oneLine(x.text, 60)}」${x.reason}`,
  )
  const more = r.skipped ? `另有 ${r.skipped} 处这回没发给写手（一回最多发 ${SPOTS_MAX} 处）。` : ''
  return [head, ...rows, more].filter(Boolean).join('\n')
}

// ── 记账员 ──

function readRaw(book: Book, rel: string): string | null {
  try {
    const full = safePath(book.dir, rel)
    return existsSync(full) ? readFileSync(full, 'utf8') : null
  } catch {
    return null
  }
}

/**
 * 这章记过账，这回是重记（改稿以后、或者又点了一次记账）：要告诉记账员的。
 * 第一次记账的章是 null，照常记。
 */
export interface Rerecord {
  /** 上次记账那一版正文；只记了 hash 的老标记是 null */
  before: string | null
  /** 正文和上次记账那一版一样（又点了一次记账） */
  same: boolean
  /** 那一版 → 现在改了哪些句子；before 是 null 时也是 null（比不出） */
  changes: BodyChanges | null
  /** 这章后面已经写了的章（有正文的）：改了这章，后面几章可能对不上 */
  later: ChapterNode[]
}

/** 后面已经写了的章最多列几章（再多让它用 search 查）；回执里「后面可能对不上」最多列几条 */
const LATER_MAX = 30
const CONFLICTS_MAX = 10

export function rerecordOf(book: Book, num: number, body: string): Rerecord | null {
  if (!wasRecorded(book, num)) return null
  const before = recordedText(book, num)
  return {
    before,
    same: isRecorded(book, num),
    changes: before === null ? null : bodyChanges(before, body),
    later: allChapters(book).filter((c) => c.num > num && c.chars > 0),
  }
}

/** 改之前那一版点到名字、新版里没点到的设定（删掉的那场戏里的人）：他们卡上「第 N 章后」那一行也可能要改 */
function goneCards(book: Book, m: ChapterMaterials, before: string): EntryNode[] {
  const now = `${m.outline ?? ''}\n${m.body}`
  return Object.values(readTree(book).codex)
    .flat()
    .filter(
      (e) =>
        !m.cards.some((c) => c.path === e.path) &&
        [e.name, ...e.aliases].some((n) => n && before.includes(n) && !now.includes(n)),
    )
    .slice(0, 3)
}

const span = (list: ChapterNode[]) =>
  list.length === 1 ? `第 ${list[0].num} 章` : `第 ${list[0].num}–${list.at(-1)!.num} 章`

/**
 * 记账员的输入：给原文（带 frontmatter），它的 find 要一字不差摘自这里。redo：重记时要多告诉它的（rerecordOf）。
 * notesOnly：连着写动笔前改资料，不是记账，只改审稿员挑出的那几条（m 是最近写好的那一章，拿来对照）
 */
export function archivistInput(
  book: Book,
  m: ChapterMaterials,
  redo: Rerecord | null = null,
  notes: RecordNote[] = [],
  notesOnly = false,
): string {
  const n = m.chapter.num
  const parts: string[] = []
  const add = (tag: string, path: string, text: string | null, max = 6000, cut = clip) => {
    if (text !== null) parts.push(`<${tag} path="${path}">\n${cut(text, max)}\n</${tag}>`)
  }
  // 审稿员挑出的资料问题（审稿员自己不改资料，攒在这儿等记账员）
  const noted = notes.length
    ? `<审稿员挑出的资料问题 说明="设定卡、章纲、伏笔表、时间线跟正文对不上的地方">\n${notes
        .map((x) => `- （审第 ${x.chapter} 章时）${x.text}`)
        .join('\n')}\n</审稿员挑出的资料问题>`
    : null
  if (notesOnly) {
    parts.push(
      `<最近写好的一章 path="${m.chapter.path}" 章号="${n}" 标题="${m.chapter.title}">\n${clip(m.body, 9000)}\n</最近写好的一章>`,
    )
    for (const c of m.cards) add('设定卡', c.path, readRaw(book, c.path), 3000, clipCard)
    add('伏笔表', '伏笔.md', readRaw(book, '伏笔.md'), 4000, clipTable)
    add('时间线', '时间线.md', readRaw(book, '时间线.md'), 4000, clipTable)
    if (noted) parts.push(noted)
    parts.push(
      '动笔写下一章之前，审稿员对着已经写好的正文查了一遍资料，挑出上面「审稿员挑出的资料问题」。这回不是记账，只改这几条：先照现在的正文核实（read_file、search；上面没给的设定卡用 read_file 读），资料确实不对的照系统提示的规矩改（表格里那一行改掉别追加，设定卡正文里旧的事实那一句也改）；正文对得上、资料没错的跳过。别的资料不动，正文你不能改。总结里说这几条改了哪几条、跳过了哪几条。',
    )
    return parts.join('\n\n')
  }
  parts.push(
    `<这章正文 path="${m.chapter.path}" 章号="${n}" 标题="${m.chapter.title}">\n${clip(m.body, 9000)}\n</这章正文>`,
  )
  // 重记：只给改了的句子，不塞两版全文
  const changed = redo && !redo.same ? redo.changes : null
  if (redo && !redo.same) {
    if (!changed)
      parts.push(
        '<这次改了这些>\n（上次记账那一版正文没存下来，比不出改了哪里：照上面的新版全文对一遍）\n</这次改了这些>',
      )
    else if (changed.rewritten)
      parts.push(
        '<这次改了这些>\n（改得太多，差不多整章重写了，就不一处处列了：照上面的新版全文重记）\n</这次改了这些>',
      )
    else
      parts.push(
        `<这次改了这些 共 ${changed.lines.length + changed.more} 处>\n${changed.lines.join('\n')}${changed.more ? `\n（还有 ${changed.more} 处没列，照上面的新版全文看）` : ''}\n</这次改了这些>`,
      )
  }
  // 重记时后面已经写了的章：给目录让它去查，章纲不给（写完的章的章纲别动）
  const later = redo && !redo.same ? redo.later : []
  if (later.length)
    parts.push(
      `<后面已经写了的章>\n${later
        .slice(0, LATER_MAX)
        .map((c) => `- 第 ${c.num} 章「${c.title}」：${c.path}`)
        .join(
          '\n',
        )}${later.length > LATER_MAX ? `\n（后面还有 ${later.length - LATER_MAX} 章，用 search 查）` : ''}\n</后面已经写了的章>`,
    )
  add('这章的章纲', m.outlinePath, readRaw(book, m.outlinePath) ?? '（还没有章纲文件，需要的话用 propose_new_file 建）')
  for (let k = 1; k <= 3; k++) {
    if (later.some((c) => c.num === n + k)) continue
    const rel = `大纲/章纲/${pad4(n + k)}.md`
    add('后面的章纲', rel, readRaw(book, rel), 2000)
  }
  add('本卷卷纲', m.volumePath, readRaw(book, m.volumePath), 3000)
  for (const c of m.cards) add('设定卡', c.path, readRaw(book, c.path), 3000, clipCard)
  if (redo?.before && !redo.same)
    for (const e of goneCards(book, m, redo.before)) add('设定卡', e.path, readRaw(book, e.path), 3000, clipCard)
  // 表太长留表头和最后几行：加行要拿最后一行当 find
  add('伏笔表', '伏笔.md', readRaw(book, '伏笔.md'), 4000, clipTable)
  add('时间线', '时间线.md', readRaw(book, '时间线.md'), 4000, clipTable)
  if (noted) parts.push(noted)
  parts.push(
    redo
      ? rerecordTask(n, redo)
      : `第 ${n} 章写完了，照系统提示说的记账。这章出场、但上面没有设定卡的重要人物，可以提议新建一张（设定/角色/名字.md）。`,
  )
  if (notes.length)
    parts.push(
      '上面「审稿员挑出的资料问题」也一并改：先照现在的正文核实（用 read_file、search），资料确实不对的照规矩改；正文已经改了、对得上的就跳过。只改资料，正文你不能改。总结里说这几条改了哪几条。',
    )
  return parts.join('\n\n')
}

/** 重记时最后那段：改掉记过的、别追加；后面已经写了的章只查不改，对不上的单列一段 */
function rerecordTask(n: number, redo: Rerecord): string {
  const lines = [
    redo.same
      ? `第 ${n} 章记过账，正文和上次记账时一样，这回是又对一遍：照系统提示的规矩看，已经对的别动，也别重复加。`
      : `第 ${n} 章记过账以后又改过，这是改稿以后重记：照上面「这次改了这些」和新版全文，把这章记过的资料改对；这次改动没牵扯到的别动。`,
    `- 设定卡里已有的「- 第 ${n} 章后：……」那一行改成新的，别再追加一行；正文里的事实（住在哪、钱和债、谁知道了什么）被这次改动改了的，那一句也改掉`,
    '- 伏笔表、时间线里这章的行改掉，别重复加；改没了的伏笔把状态改成「作废」，别删行',
    '- 章纲的「## 实际」有了就改掉旧的，别再加一节',
    '改出来的重要人物上面没有设定卡的，可以提议新建一张（设定/角色/名字.md）。',
  ]
  const later = redo.same ? [] : redo.later
  if (later.length)
    lines.push(
      `这章后面已经写了${span(later)}（上面「后面已经写了的章」）。用 search 查一查：这次改动牵扯到的事实（人物处境、钱和债、谁知道了什么）在后面几章里有没有对不上的。后面的正文你不能改，只列给作者；后面已经写了的章，章纲也别动。`,
      `人物「当前状态」里比第 ${n} 章晚的那几行（第 ${n + 1} 章后……）别动；受这次改动影响的，在总结里说出来。`,
      '全部提完后，先用一两句话说你提了什么；然后另起一段，第一行写「后面可能对不上：」，下面一行一条「- 第 K 章：那一句原话：为什么对不上」；查过都对得上就写「后面可能对不上：没有」。',
    )
  return lines.join('\n')
}

/**
 * 记账员总结里「后面可能对不上：」那一段：一行一条。写了「没有」是空数组，没写这一段是 null（总结原样给）。
 * text 是这一段前面的话。
 */
export function splitConflicts(summary: string): { text: string; conflicts: string[] | null } {
  const m = /^[ \t>#*-]*\**后面可能对不上\**[ \t]*[:：]\**[ \t]*(.*)$/m.exec(summary)
  if (!m) return { text: summary, conflicts: null }
  const items = [m[1], ...summary.slice(m.index + m[0].length).split('\n')]
    .map((l) =>
      l
        .trim()
        .replace(/^(?:[-*•]|\d+[.、)）])\s*/, '')
        .trim(),
    )
    .filter((l) => l && !/^(没有|无|都对得上)[。.！!]?$/.test(l))
  return { text: summary.slice(0, m.index).trim(), conflicts: items }
}

const describeCall = (call: { name: string; args: Record<string, unknown> }) => {
  const path = typeof call.args.path === 'string' ? call.args.path : ''
  if (call.name === 'propose_edit') return `记账员提议改 ${path}`
  if (call.name === 'propose_new_file') return `记账员提议新建 ${path}`
  if (call.name === 'read_file') return `记账员在读 ${path}`
  return `记账员在${call.name === 'search' ? '全书搜索' : '看目录'}`
}

/**
 * 记账员记第 chapter 章（记过的是重记），审稿员攒下的资料问题一并改。
 * notesOnly：连着写动笔前改资料，只改攒下的那几条，不算记账（不动记账标记）；没有攒下的就不跑
 */
export async function runArchivist(
  env: DelegateEnv,
  chapter: number,
  opts: { notesOnly?: boolean } = {},
): Promise<DelegateResult> {
  const m = chapterMaterials(env.book, chapter)
  if (!m) return { receipt: `第 ${chapter} 章还没建，没有正文可记。`, context: [] }
  if (!m.body.trim()) return { receipt: `第 ${chapter} 章还没有正文，记账员没东西可记。`, context: [] }
  const notesOnly = !!opts.notesOnly
  // 审稿员攒下的资料问题：这回一并交给它，记完就删
  const notes = recordNotes(env.book)
  if (notesOnly && !notes.length)
    return { receipt: '没有要改的资料问题。', context: [], records: { proposals: 0, applied: 0 } }
  const context = contextItems(m)

  const cards: ProposalCard[] = []
  const autos: AutoOutcome[] = []
  const tools = [
    ...makeReadTools(env.book).filter((t) => ['list_files', 'read_file', 'search'].includes(t.name)),
    ...makeProposeTools(
      env.book,
      env.threadId,
      (card) => {
        cards.push(card)
        const auto = env.onCard(card)
        if (auto) autos.push(auto)
        return auto
      },
      { allow: ARCHIVIST_PATHS, who: '记账员', check: proposalChecker(env.libraryRoot, env.book) },
    ),
  ]
  const system = archivistSystem(env.book)
  const agent = buildAgent({ llm: env.llm, protocol: env.protocol, system, tools })
  let summary = ''
  let usage: Usage | undefined
  // 记过账的章是重记：告诉它改了哪些句子、后面已经写了哪几章（只改资料问题的时候不算记账）
  const redo = notesOnly ? null : rerecordOf(env.book, chapter, m.body)
  const input = archivistInput(env.book, m, redo, notes, notesOnly)
  const t0 = Date.now()
  let lastAt = t0
  env.log?.write('archivist.start', {
    chapter,
    inputChars: input.length,
    ...(notes.length && { notes: notes.length }),
    ...(notesOnly && { notesOnly: true }),
    ...(redo && {
      rerecord: redo.same
        ? 'same'
        : redo.changes
          ? redo.changes.rewritten
            ? 'rewritten'
            : redo.changes.lines.length + redo.changes.more
          : 'unknown',
      later: redo.later.length,
    }),
  })
  env.log?.detail('记账员', { system, input })
  // 带上 messages 模式：模型调用走流式（有的中转只认流式），字不往外推，只看 updates
  const stream = await agent.stream(
    { messages: [new HumanMessage(input)] },
    { streamMode: ['updates', 'messages'], recursionLimit: recursionLimitFor(), signal: env.signal },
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
        who: '记账员',
        name: msg.name,
        result: clip(textOf(msg), 300),
        took: Date.now() - lastAt,
      })
    }
    if (update.tools) lastAt = Date.now()
  }
  // 重记、后面又写了几章的：「后面可能对不上」那几条单独成一段，不跟着总结一起截掉（主助手要原样转告作者）
  const later = redo && !redo.same ? redo.later : []
  const { text: said, conflicts } = later.length ? splitConflicts(summary) : { text: summary, conflicts: null }
  env.log?.write('archivist.done', {
    chapter,
    proposals: cards.length,
    paths: cards.map((c) => c.path),
    ...(conflicts && { conflicts: conflicts.length }),
    usage,
    took: Date.now() - t0,
    summary: clip(summary, 200),
  })
  // 跑完了才算记过（中途停了、出错了不记）；记的是开头给它看的那一版正文。只改资料问题的不算记账
  if (!notesOnly) markRecorded(env.book, chapter, m.body)
  dropRecordNotes(env.book, notes)
  const names = [...new Set(cards.map((c) => c.path.split('/').pop()!.replace(/\.md$/, '')))]
  const applied = autos.filter((a) => a.applied).length
  const auto = autos.length
    ? `自动模式直接应用了 ${applied} 条${autos.length > applied ? `，${autos.length - applied} 条等作者审` : ''}。`
    : ''
  const who = notesOnly
    ? `记账员照审稿员查出的 ${notes.length} 条资料问题改资料`
    : !redo
      ? `记账员看完了第 ${chapter} 章`
      : `记账员重记了第 ${chapter} 章${redo.same ? '（正文没改，又对了一遍）' : '（改过以后）'}`
  const head = cards.length
    ? `${who}，提了 ${cards.length} 条：${names.join('、')}。${auto}${said}`
    : `${who}，${notesOnly ? '核实下来' : ''}没有要改的。${said}`
  const tail =
    !later.length || conflicts === null
      ? ''
      : conflicts.length
        ? [
            `后面可能对不上（${span(later)}的正文记账员不能改，要不要改请作者定）：`,
            ...conflicts.slice(0, CONFLICTS_MAX).map((c) => `- ${clip(c, 200)}`),
            ...(conflicts.length > CONFLICTS_MAX ? [`- 还有 ${conflicts.length - CONFLICTS_MAX} 条没列`] : []),
          ].join('\n')
        : `后面${span(later)}查过，没发现对不上的。`
  return {
    receipt: [clip(head, 600), tail].filter(Boolean).join('\n'),
    context,
    usage,
    records: { proposals: cards.length, applied, ...(redo && { rerecord: true }) },
    ...(conflicts?.length ? { conflicts } : {}),
    ...(tail && { later: tail }),
  }
}

// ── 交接：写新的一章之前，上一章的账先记上 ──

/** 记账员的结果，半句话：提了几条、自动应用了几条 */
const recordsText = (r: DelegateResult) =>
  !r.records
    ? '记账员没跑成'
    : r.records.proposals
      ? `提了 ${r.records.proposals} 条、自动应用了 ${r.records.applied} 条`
      : '没有要改的'

/** 子角色的进度前面加一截（如「先给第 7 章记账·」），还是写在主助手调的那一行工具上 */
const prefixed = (env: DelegateEnv, prefix: string): DelegateEnv => ({
  ...env,
  onProgress: (t) => env.onProgress?.(`${prefix}${t}`),
})

/**
 * 主助手的 write_chapter。写新的一章（还没建、接着往下的那一章，或者建了还空着的）之前先交接：
 * 上一章没记过账，自动模式先让记账员记，写手拿到的才是上一章写完以后的人物状态和伏笔；
 * 不是自动模式不跑（记账员的提议要作者审），回执里提醒一句。章节右键「交给写手」不走这里。
 * 改写已有的章不交接，但自动模式下稿子进了书，接着让记账员重记这章（rerecordable），回执多一行。
 */
export async function writeChapter(
  env: DelegateEnv,
  chapter: number,
  notes?: string,
  title?: string,
  files?: string[],
): Promise<DelegateResult> {
  const chapters = allChapters(env.book)
  const here = chapters.find((c) => c.num === chapter)
  const fresh = here ? here.chars === 0 : chapter === Math.max(0, ...chapters.map((c) => c.num)) + 1
  const prev = chapter - 1
  let head = ''
  let tail = ''
  let usage: Usage | undefined
  if (fresh && prev >= 1 && needsRecords(env.book, prev)) {
    if (env.auto) {
      env.onProgress?.(`先给第 ${prev} 章记账`)
      const r = await runArchivist(prefixed(env, `先给第 ${prev} 章记账·`), prev)
      usage = r.usage
      head = `${r.records?.rerecord ? `先重记了第 ${prev} 章（记账以后改过）` : `先记了第 ${prev} 章的账`}：${recordsText(r)}。`
    } else tail = `第 ${prev} 章还没记账，写手拿到的人物状态和伏笔可能是旧的；要先记就调 update_records，作者审完再写。`
  }
  const w = await runWriter(env, chapter, notes, title, files)
  // 开着「审稿」：写手交稿前已经审过、修过；有问题的清单贴进会话，回执多一句
  let reviewed = ''
  if (w.review || w.report) {
    if (w.review?.issues && w.report) env.onReport?.(w.report)
    reviewed = draftReviewLine(w)
  }
  // 改写已有的章：稿子自动应用了（进了书）就接着重记这章，人物状态、伏笔照新稿改；被拦下等审的还没进书，不跑
  let after = ''
  if (!fresh && env.auto && w.draft && !w.draft.held && rerecordable(env.book, chapter)) {
    env.onProgress?.(`稿子进了书，记账员重记第 ${chapter} 章`)
    try {
      const r = await runArchivist(prefixed(env, `重记第 ${chapter} 章·`), chapter)
      usage = addUsage(usage, r.usage)
      after = [`稿子进了书，记账员接着重记了第 ${chapter} 章：${recordsText(r)}。`, r.later].filter(Boolean).join('\n')
    } catch (e) {
      if (env.signal?.aborted) throw e
      after = `稿子进了书，可记账员重记第 ${chapter} 章没跑成（${clip(errText(e), 100)}）：人物状态、伏笔还是按改之前记的，要重记就调 update_records。`
    }
  }
  return {
    ...w,
    receipt: [head, w.receipt, reviewed, after, tail].filter(Boolean).join('\n'),
    usage: addUsage(usage, w.usage),
  }
}

/**
 * 改过的章要不要接着重记：记过账的要（资料是按改之前记的）；没记过账的老章也要（交接不会回头记它）。
 * 没记过账、又是写到的最后一章的不记：写下一章前的交接会记它，作者可能还要接着改，每改一次记一次是白花钱。
 */
export function rerecordable(book: Book, num: number): boolean {
  if (wasRecorded(book, num)) return true
  const last = Math.max(
    0,
    ...allChapters(book)
      .filter((c) => c.chars > 0)
      .map((c) => c.num),
  )
  return num < last
}

// ── 主助手自己用 propose_edit 改了正文：一轮跑完，改过的章各重记一次（不是改一处叫一次） ──

/** 一轮里对一章的改动合计不到这么多字（错别字之类）就不重记 */
export const RERECORD_MIN = 20

/** 这一轮主助手自动应用改过的正文：路径 → 这一轮第一次改之前的正文 */
export type Touched = Map<string, string>

function bodyAt(book: Book, rel: string): string | null {
  const raw = readRaw(book, rel)
  return raw === null ? null : splitFrontmatter(raw).body.trim()
}

/** 包一层 onCard（只包主助手自己的提议工具）：改正文的提议自动应用了，记下这章这一轮第一次改之前的正文 */
export function trackEdits(book: Book, onCard: OnCard, touched: Touched): OnCard {
  return (card) => {
    const before =
      card.kind === 'edit' && card.path.startsWith('正文/') && !touched.has(card.path) ? bodyAt(book, card.path) : null
    const auto = onCard(card)
    if (before !== null && auto?.applied) touched.set(card.path, before)
    return auto
  }
}

/**
 * 一轮跑完要重记哪几章：主助手这一轮改过的，rerecordable 的（没记过账的最后一章留给交接），
 * 这一轮还没记过的（write_chapter 改写完已经重记了、主助手自己调了 update_records 的不再记），
 * 这一轮对它的改动合计够 RERECORD_MIN 字的（只改了几个错别字的不花这个钱，书架上照样会标「改过」）。
 */
export function chaptersToRerecord(book: Book, touched: Touched, since: number): number[] {
  const chapters = allChapters(book)
  const out: number[] = []
  for (const [path, before] of touched) {
    const c = chapters.find((x) => x.path === path)
    if (!c || !rerecordable(book, c.num) || recordedSince(book, c.num, since)) continue
    if (changedChars(before, bodyAt(book, path) ?? '') >= RERECORD_MIN) out.push(c.num)
  }
  return out.sort((a, b) => a - b)
}

/**
 * 一轮跑完，chaptersToRerecord 挑出来的章各重记一次。show 在这一轮的会话里加一行 update_records（参数「第 N 章（改过，重记）」），
 * 进度写在那一行上（env.onProgress），跑完把回执写上去。出错的那章写明没重记成、不往外抛：这一轮的回复已经好了。作者点了停照样往外抛。
 * 返回补在这一轮回复后面的话（重记了哪几章、后面可能对不上的几条：主助手这一轮已经说完了，转告不了）和用量。
 */
export async function rerecordEdits(
  env: DelegateEnv,
  chapters: number[],
  show: { start(args: string): number; done(at: number, result: string): void },
): Promise<{ note: string; usage?: Usage }> {
  const notes: string[] = []
  let usage: Usage | undefined
  for (const n of chapters) {
    const at = show.start(`第 ${n} 章（改过，重记）`)
    try {
      const r = await runArchivist(env, n)
      usage = addUsage(usage, r.usage)
      show.done(at, r.receipt)
      notes.push([`改过的第 ${n} 章，记账员接着重记了：${recordsText(r)}。`, r.later].filter(Boolean).join('\n'))
    } catch (e) {
      if (env.signal?.aborted) throw e
      const why = clip(errText(e), 100)
      show.done(at, `没重记成：${why}`)
      notes.push(
        `改过的第 ${n} 章没重记成（${why}）：人物状态、伏笔还是按改之前记的，书架上这章标着「改过」，右键能重新记账。`,
      )
    }
  }
  return { note: notes.join('\n'), usage }
}

// ── 连着写：一章一章来，章纲 → 写手 → 记账员，再下一章 ──

/** 写到上限停下时回执里那句 */
const capNote = (to: number, end: number, before: number) =>
  `作者说一句话最多写 ${CHAIN_MAX} 章${before ? `（这一轮前面已经写了 ${before} 章）` : ''}：作者要写到第 ${to} 章，这次写到第 ${end} 章先停下。把回执告诉作者，作者看过、说接着写再往下写，这一轮别再调 write_chapters、write_chapter。`

/**
 * 主助手的 write_chapters：从写到的那章的下一章写到第 to 章，每章三步（开着「审稿」时四步）——
 *   章纲：已经有内容的沿用（作者可能自己写过、审过）；没有就让章纲编辑照上一章实际写的排一份（planner.ts），提议后自动应用；
 *   写手：照章纲写正文，写完查这章真进了书（撞了参考书之类被拦下等审的，就停在这）；
 *   审稿员（开着「审稿」时，在写手那一步里交稿前）：审这一稿，硬伤、较大的修稿只改那几句；还有没改掉的硬伤就停在这章、先不记账，错的事实别记进人物状态往后带；
 *   记账员：照这章实际写的记账，下一章的章纲编辑和写手拿到的就是这章写完以后的人物状态、伏笔。这就是「交接」。
 * 只在自动模式下跑：中间不停下来等作者，提议由程序替作者应用。回执进主助手的上下文，每章只给一行。
 * 「写到的那章」是最后一章有正文的：后面建了还空着的章（左边点 + 建的）也算没写，从它开始。
 */
export async function writeChapters(
  env: DelegateEnv,
  to: number,
  notes?: string,
  /** 这一轮还能写几章（前面用 write_chapter 写过的不算在里面） */
  max: number = CHAIN_MAX,
): Promise<DelegateResult> {
  if (!env.auto)
    return { receipt: '连着写要开自动模式，现在请一章一章用 write_chapter，作者审完再写下一章。', context: [] }
  const chapters = allChapters(env.book)
  const last = Math.max(0, ...chapters.filter((c) => c.chars > 0).map((c) => c.num))
  if (to <= last)
    return {
      receipt: `第 ${to} 章已经有了：现在写到第 ${last} 章。要接着往下写，to 填 ${last} 以后的章号；要改已有的章用 write_chapter。`,
      context: [],
    }
  const from = last + 1
  // 超了上限只写前几章，停下给作者看（回执最后一句说清）
  const end = Math.min(to, from + Math.max(1, max) - 1)
  const total = end - from + 1
  // 第一章就建不了（比如还没有卷）：别先花钱记账、写章纲
  if (!chapters.some((c) => c.num === from)) {
    const p = planChapter(env.book, from)
    if ('error' in p) return { receipt: p.error, context: [] }
  }
  // 作者的话是对这几章说的，每章的章纲编辑和写手都拿到；写明不一定都是这一章的事，免得后面的事提前写掉。
  // 原话在前、说明在后：写手的提议理由只截 notes 开头几十个字，会话卡片上得是作者的话
  const said = notes?.trim()
  const told =
    said && total > 1
      ? `${said}\n（以上是作者对第 ${from}–${to} 章这几章的交代，原话照录；不一定都是这一章的事，挑这章用得上的）`
      : said || undefined

  const lines: string[] = []
  const written: number[] = []
  let usage: Usage | undefined
  let stop = ''
  /** 跑一步：作者点了停就不跑了；出了错记下停在哪，前面写好的照样报 */
  const step = async <T>(where: string, run: () => Promise<T>): Promise<T | null> => {
    if (env.signal?.aborted) {
      stop = `停在${where}之前：作者点了停。`
      return null
    }
    try {
      return await run()
    } catch (e) {
      stop = env.signal?.aborted ? `停在${where}：作者点了停。` : `停在${where}：出错了（${clip(errText(e), 100)}）。`
      return null
    }
  }

  // 开头先交接：写到的那章没记过账就先记，第一章的章纲和写手才拿得到它写完以后的样子
  if (last && needsRecords(env.book, last)) {
    const r = await step(`第 ${last} 章记账`, () => {
      env.onProgress?.(`先给第 ${last} 章记账`)
      return runArchivist(prefixed(env, `先给第 ${last} 章记账·`), last)
    })
    if (r) {
      usage = addUsage(usage, r.usage)
      lines.push(`- 先给第 ${last} 章${r.records?.rerecord ? '重记了账（记账以后改过）' : '记了账'}：${recordsText(r)}`)
    }
  }

  // 0. 动笔之前查一遍资料（开着「审稿」、前面写过章时）：设定卡、伏笔表、时间线跟已经写好的正文对不对得上。
  //    章纲编辑、写手都把资料当真，记错一处就一路错下去。资料记错的（硬伤、较大），记账员先改好再动笔，小的等下次记账；
  //    要回头改前面的章、要作者拍板的硬伤，停下等作者（资料那几条照样记着，记账员下次记账时一并改）。没查成照常写
  if (env.review && last && !stop) {
    let rc: RecordsCheck | null = null
    if (env.signal?.aborted) stop = '停在动笔前查资料之前：作者点了停。'
    else
      try {
        env.onProgress?.('动笔前查资料·审稿员在对设定卡、伏笔表、时间线')
        rc = await reviewRecords(
          prefixed(env, '动笔前查资料·'),
          last,
          Array.from({ length: total }, (_, k) => from + k),
        )
        usage = addUsage(usage, rc.usage)
      } catch (e) {
        if (env.signal?.aborted) stop = '停在动笔前查资料：作者点了停。'
        else lines.push(`- 动笔前查资料没查成（${clip(errText(e), 100)}），照常往下写`)
      }
    if (rc?.skipped) lines.push(`- 动笔前查资料没查成（${clip(rc.skipped, 100)}），照常往下写`)
    else if (rc) {
      if (rc.report) env.onReport?.(rc.report)
      const head = `- 动笔前查了一遍资料：${rc.issues ? rc.counts : '没发现问题'}`
      if (rc.blocking) {
        lines.push(head)
        stop = `停在动笔之前：审稿员查资料时查出 ${rc.blocking} 条硬伤要回头改前面的章、或者要作者拍板（清单贴在会话里）。作者定了再接着写。`
      } else if (rc.urgent) {
        const fx = await step('动笔前改资料', () => {
          env.onProgress?.('动笔前改资料·记账员在改审稿员查出的资料问题')
          return runArchivist(prefixed(env, '动笔前改资料·'), last, { notesOnly: true })
        })
        if (fx) usage = addUsage(usage, fx.usage)
        lines.push(`${head}；资料记错的先交给记账员改：${fx ? recordsText(fx) : '没改成'}`)
      } else lines.push(rc.records ? `${head}（资料的小问题记账员下次记账时一并改）` : head)
    }
  }

  for (let n = from; n <= end && !stop; n++) {
    const sub = prefixed(env, `第 ${n} 章（${n - from + 1}/${total}）·`)
    // 1. 章纲
    const existing = readRaw(env.book, `大纲/章纲/${pad4(n)}.md`)
    const reuse = !!existing && hasContent(existing)
    let title = reuse ? cleanTitle(String(splitFrontmatter(existing!).data.title ?? '')) : undefined
    // 沿用的章纲没写章名、这章也还没建：只让章纲编辑起个章名（不合格就叫「第N章」，不为它停）。建了的章用它自己的名字
    if (reuse && !title && !chapters.some((c) => c.num === n)) {
      const named = await step(`第 ${n} 章的章名`, () =>
        nameChapter(sub, n, stripHints(splitFrontmatter(existing!).body)),
      )
      if (!named) break
      usage = addUsage(usage, named.usage)
      title = named.title
    }
    // 这章用的章纲：沿用的是书里那份，没有就让章纲编辑排一份（fresh：这回排的，要提议进书）
    let outlineText = reuse ? stripHints(splitFrontmatter(existing!).body) : ''
    let fresh = false
    if (!reuse) {
      const plan = await step(`第 ${n} 章的章纲`, () => runPlanner(sub, n, told))
      if (!plan) break
      usage = addUsage(usage, plan.usage)
      if (plan.body === null) {
        stop = `停在第 ${n} 章：章纲编辑写了两次都不合格（${plan.problems.join('；')}）。先和作者把这章的章纲定下来，再接着写。`
        break
      }
      outlineText = plan.body
      title = plan.title
      fresh = true
    }
    // 1.5 审章纲（开着「审稿」时）：写手动笔之前先查这份计划。章纲编辑排的（这回排的、以前 AI 排的）有漏洞，让它照着重排一次；
    //     作者自己写的章纲不替他改，有硬伤就停下；要回头改前面的章、要作者拍板的硬伤，章纲重排也圆不上，也停
    let outlineNote = ''
    if (env.review && outlineText) {
      const byAI = fresh || splitFrontmatter(existing ?? '').data.source === 'AI'
      let ro: OutlineReview | null = null
      if (env.signal?.aborted) {
        stop = `停在第 ${n} 章的审章纲之前：作者点了停。`
        break
      }
      try {
        sub.onProgress?.('审稿员在看这章的章纲')
        ro = await reviewOutline(sub, n, title ?? `第${n}章`, outlineText)
        usage = addUsage(usage, ro.usage)
      } catch (e) {
        if (env.signal?.aborted) {
          stop = `停在第 ${n} 章的审章纲：作者点了停。`
          break
        }
        outlineNote = '（审章纲没审成）'
      }
      if (ro) {
        if (ro.report) env.onReport?.(ro.report)
        // 停下之前，这回排的章纲先进书：作者要看、要改的就是它
        const keep = () => fresh && proposeOutline(env, n, outlineText, title)
        if (ro.blocking) {
          keep()
          stop = `停在第 ${n} 章的章纲：审稿员查出 ${ro.blocking} 条硬伤要回头改前面的章、或者要作者拍板（清单贴在会话里），章纲重排也圆不上。作者定了再接着写。`
          break
        }
        if (!byAI && ro.hardHere) {
          stop = `停在第 ${n} 章的章纲：这份章纲是作者写的，审稿员查出 ${ro.hardHere} 条硬伤（清单贴在会话里），不替作者改。作者看过、改好了再接着写。`
          break
        }
        if (byAI && ro.fixable) {
          const again = await step(`第 ${n} 章重排章纲`, () =>
            runPlanner(sub, n, told, { outline: outlineText, issues: ro!.fixable }),
          )
          if (!again) break
          usage = addUsage(usage, again.usage)
          if (again.body) {
            outlineText = again.body
            title = again.title ?? title
            fresh = true
            outlineNote = '（审过，照审稿意见重排了一次）'
            env.onReport?.(`章纲编辑照上面的审稿意见把第 ${n} 章的章纲重排了一次，进书的是重排以后的那份。`)
          } else outlineNote = '（审过，重排的没过格式检查，用的原来那份）'
        } else outlineNote = ro.issues ? `（审过：${ro.counts}）` : '（审过，没发现问题）'
      }
    }
    if (fresh) {
      const put = proposeOutline(env, n, outlineText, title)
      if (!put.applied) {
        stop = `停在第 ${n} 章：章纲没自动应用（${put.why}），等作者审完再接着写。`
        break
      }
    }
    // 2. 写手：写完这章得真在书里（自动应用了），下一章才接得上
    const w = await step(`第 ${n} 章的写手`, () => {
      sub.onProgress?.('交给写手')
      return runWriter(sub, n, told, title)
    })
    if (!w) break
    usage = addUsage(usage, w.usage)
    const body = chapterBody(env.book, n)
    if (!body) {
      stop = `停在第 ${n} 章：写手的稿子没进书（${w.draft?.held ?? clip(w.receipt, 120)}）。作者审完、这章进了书，再调 write_chapters 接着写。`
      break
    }
    written.push(n)
    const notesLine = w.draft?.notes.length ? `；${w.draft.notes.join('；')}` : ''
    const line = (rest: string) =>
      `- 第 ${n} 章「${w.draft?.title ?? `第${n}章`}」${w.draft?.chars ?? countWords(body).chars} 字；章纲${reuse ? '沿用的' : '新写的'}${outlineNote}；${rest}${notesLine}`
    // 3. 审稿（开着「审稿」时，写手那一步交稿前已经审过、修过）：有问题的清单贴进会话；
    //    还有没改掉的硬伤就停在这章、先不记账——错的事实别记进人物状态往后带；下一章开写前会先给这章记账
    let reviewed = ''
    if (w.review || w.report) {
      if (w.review?.issues && w.report) env.onReport?.(w.report)
      reviewed = !w.review
        ? '审稿没审成；'
        : !w.review.issues
          ? '审稿没发现问题；'
          : `审稿：${w.review.counts}${w.review.fixed ? `，修稿改了 ${w.review.fixed} 条` : ''}；`
      if (w.review?.openHard) {
        lines.push(line(`${reviewed}没记账`))
        stop = `停在第 ${n} 章：审稿员查出的硬伤还有 ${w.review.openHard} 条修稿没改掉（清单贴在会话里了）。这章先不记账：作者看完、改好了，再调 write_chapters 接着写（下一章开写前会先给这章记账）。`
        break
      }
    }
    // 4. 记账员
    const r = await step(`第 ${n} 章记账`, () => {
      sub.onProgress?.('记账员在看这章')
      return runArchivist(sub, n)
    })
    if (r) usage = addUsage(usage, r.usage)
    lines.push(line(`${reviewed}${r ? `记账${recordsText(r)}` : '没记账'}`))
  }

  const range = (a: number, b: number) => (a === b ? `第 ${a} 章` : `第 ${a}–${b} 章`)
  const head = written.length
    ? `连着写完了${range(written[0], written.at(-1)!)}：`
    : `连着写${range(from, end)}，一章也没写完：`
  if (!stop && end < to) stop = capNote(to, end, CHAIN_MAX - max)
  return {
    receipt: [head, ...lines, stop, '稿子你不用再贴，作者在会话里看卡片。'].filter(Boolean).join('\n'),
    context: [],
    usage,
    wrote: written.length,
  }
}

// ── 主助手调子角色用的工具 ──

/** envFor 按工具名给环境：几个工具的进度各自写在自己那一行上 */
export function makeDelegateTools(
  envFor: (tool: 'write_chapter' | 'write_chapters' | 'update_records') => DelegateEnv,
) {
  // 这一轮（作者说一句话）写了几章：到 CHAIN_MAX 就不再写，停下给作者看。工具每轮新建一份，计数也跟着清零
  let wrote = 0
  const full = () =>
    wrote >= CHAIN_MAX
      ? `这一轮已经写了 ${wrote} 章，作者说一句话最多写 ${CHAIN_MAX} 章：先停下，把回执告诉作者，作者看过、说接着写再写。`
      : null
  const writeOne = tool(
    async ({ chapter, notes, title, files }) => {
      const no = full()
      if (no) return no
      const r = await writeChapter(envFor('write_chapter'), chapter, notes, title, files)
      if (r.draft) wrote++
      return r.receipt
    },
    {
      name: 'write_chapter',
      description:
        '把一章正文交给写手去写（这章已有稿子就是改写：自动模式下稿子进了书，记账员接着重记这章，回执里多一行）。这章还没建也行：写手照章纲写完，交一条「新建第 N 章」的提议，作者接受就建好这章、正文也填好，不用先建占位文件。写手只看章纲和书里的资料（设定卡、人物当前状态、伏笔、卷纲、上一章结尾），看不到我们的对话：作者在对话里对这章定下的要求，原话写进 notes。写新的一章时上一章还没记账的，自动模式下程序先交给记账员记，不是自动模式回执里提醒你。写完会作为提议交给作者审阅，你只收到一行回执。连着写好几章用 write_chapters。',
      schema: z.object({
        chapter: z.number().int().positive().describe('章号'),
        notes: z.string().optional().describe('作者在对话里对这章定下的要求，原话照抄；没有就不填'),
        title: z
          .string()
          .optional()
          .describe(
            '这章还没建时用的章名：2–10 个字，不带「第N章」，不用标点，不剧透这章的结果，如：苏念被堵在巷子。写新的一章一定要填，不填就叫「第N章」',
          ),
        files: z
          .array(z.string())
          .max(3)
          .optional()
          .describe(
            '额外给写手看的文件（书内路径，最多 3 个），原文放进写作包：比如章纲没点到名字的设定卡、要呼应的某一章、材料。写手的固定栏目里已经有的不用再给',
          ),
      }),
    },
  )
  // 里面一章一章跑写手、记账员，在主助手这边只算一回工具：回执短，额度也只占一回
  const writeMany = tool(
    async ({ to, notes }) => {
      const no = full()
      if (no) return no
      const r = await writeChapters(envFor('write_chapters'), to, notes, CHAIN_MAX - wrote)
      wrote += r.wrote ?? 0
      return r.receipt
    },
    {
      name: 'write_chapters',
      description: `连着写好几章（作者说「写到第 N 章」「连着写」「别停」时用）：从现在写到的那章的下一章，一直写到第 to 章。开着「审稿」时动笔之前先查一遍资料（设定卡、伏笔表、时间线跟写好的正文对不对得上：记错的记账员先改好，要作者拍板的就停下）。然后程序一章一章来：没章纲先写一份章纲 →（开着「审稿」时）审稿员先审章纲，章纲编辑排的有漏洞就重排一次 → 写手写正文 →（开着「审稿」时）审稿员审这一稿、修稿只改被点名的那几句，还有没改掉的硬伤就停在这章 → 记账员记账 → 下一章，中间不停下来等作者，你也不用自己去读每一章，最后收到一份每章一行的回执。只在自动模式下能用。作者说一句话最多写 ${CHAIN_MAX} 章（一章一章写的也算在里面）：作者说写到更后面，程序写满 ${CHAIN_MAX} 章就停，回执里会说；写完把回执告诉作者，作者看过、说接着写再写下一批。只写一章用 write_chapter。`,
      schema: z.object({
        to: z.number().int().positive().describe('写到第几章'),
        notes: z.string().optional().describe('作者对这几章的要求，原话照抄；没有就不填'),
      }),
    },
  )
  const updateRecords = tool(async ({ chapter }) => (await runArchivist(envFor('update_records'), chapter)).receipt, {
    name: 'update_records',
    description:
      '交给记账员：按某一章实际写出来的内容，提议更新章纲（实际）、人物当前状态、伏笔表、时间线、后面几章的章纲。写新的一章时程序会先给上一章记账，不用你调；作者改过某章、要重新对资料时再调（记过账的章是重记：程序告诉记账员改了哪些句子，它改掉记过的那几行，后面已经写了的章它会查有没有对不上的）。改动作为提议交给作者审阅（自动模式直接应用），你只收到回执；回执里「后面可能对不上」那几条原样转告作者。',
    schema: z.object({ chapter: z.number().int().positive().describe('要记账的那一章的章号') }),
  })
  return [writeOne, writeMany, updateRecords]
}
