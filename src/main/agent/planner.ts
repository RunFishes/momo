// 章纲编辑：连着写（write_chapters）时下一章还没有章纲，先照上一章实际写出来的样子排一份，写手再照着写。
//
// 一次性模型调用，不看会话、不给工具：程序按固定栏目拼资料（总纲、本卷卷纲、作者要求、前面几章一章一句、
// 上一章的章纲和正文、人物当前状态、没兑现的伏笔、作者这回交代）。连着写最容易丢的是「上一章实际写成了什么样」：
// 主助手连写时手里只有写手的一行回执，同一桩事三章写出三个版本。所以上一章正文整章给它，接着实际停的地方往下排。
// 交回来程序先查（几栏在不在、字数行长），不过关把问题发回去重写一次，还不过就停；章名不合格就不用，不为它停下。
// 三个角色的提示在 roles.ts；章纲编辑只是连着写里的一步，提示放在这里。

import { AIMessage, HumanMessage, SystemMessage, type AIMessageChunk, type BaseMessage } from '@langchain/core/messages'
import { existsSync, readFileSync } from 'node:fs'
import type { Book, ChapterNode, Usage } from '@shared/types'
import { countWords, pad4, splitFrontmatter, withFrontmatter } from '@shared/text'
import { checkLimits, limitsPrompt, resolveBookLimits } from '@shared/limits'
import { hasContent, openForeshadows, sectionOf, stateBefore, stripHints, withoutSection } from '@shared/state'
import { readTree } from '../content'
import { safePath } from '../paths'
import { annotateProposal, EditError, proposeEdit, proposeNewFile } from '../proposals'
import { proposalChecker } from '../refs/check'
import { foreshadowLines, tailOf } from './brief'
import { textOf } from './graph'
import { readRequirements } from './roles'
import type { DelegateEnv } from './delegate'
import { addUsage, usageOf } from './usage'
import { errText } from '../llm/errors'

/** 每一栏给多少字，超了截掉；前面几章最多列多少章、人物状态最多几个人 */
const PLAN = {
  main: 2000,
  volume: 5000,
  prevOutline: 3000,
  prevBody: 6000,
  goal: 80,
  actual: 120,
  next: 300,
  chapters: 30,
  state: 300,
  states: 12,
  foreshadows: 15,
}

/** 章纲的几栏，和 content.ts 里 createOutline 的模板一样 */
export const OUTLINE_HEADINGS = ['这章推到哪', '发生什么', '停在哪', '读者这时最想知道什么（可空）', '伏笔']

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t)
const bodyOf = (text: string) => splitFrontmatter(text).body.trim()
const block = (name: string, inner: string, attrs = '') => `<${name}${attrs}>\n${inner}\n</${name}>`
const chars = (t: string) => countWords(t).chars

function read(book: Book, rel: string): string | null {
  try {
    const full = safePath(book.dir, rel)
    return existsSync(full) ? readFileSync(full, 'utf8') : null
  } catch {
    return null
  }
}

/** 一栏压成一行：去掉标题和列表符号，几条用「；」连起来 */
const oneLine = (t: string, n: number) =>
  clip(
    t
      .split('\n')
      .map((l) => l.replace(/^\s*(?:[-*]|\d+[.、)）])\s*/, '').trim())
      .filter((l) => l && !l.startsWith('#'))
      .join('；'),
    n,
  )

/** 章纲编辑的系统提示：一本书里不变 */
export function plannerSystem(book: Book): string {
  // 章纲那一条和主助手、记账员看到的一字不差（limits.ts）；交上去时 checkLimits 还会硬查一遍
  const rule = limitsPrompt(resolveBookLimits(book))
    .split('\n')
    .find((l) => l.startsWith('- 章纲'))
  return [
    `你是《${book.name}》的章纲编辑。作者让 AI 连着往下写，你只写下一章的章纲。`,
    '接着上一章实际停的地方，照卷纲的节拍往下排。',
    '前文已经定下的事实（住在哪、钱和债、谁知道了什么）照前文，不改，也不重复写。',
    '作者要求里「底牌」的真相不提前说破；「作者这回交代」的照办。',
    '只写发生什么，不写成品句子和台词。',
    rule ? `写作规范（超了会被退回重写）：\n${rule}` : '',
    '输出格式：第一行「章名：……」，2–10 个字，不用标点，不带「第N章」，不剧透这章的结果。然后是这五栏，栏名照抄：',
    ...OUTLINE_HEADINGS.map((h) => `## ${h}`),
    '「这章推到哪」一两行；「发生什么」一行一件事，按先后排；「停在哪」写这章停在哪个场面；「读者这时最想知道什么」可以空着；「伏笔」写这章埋下的、收回的，没有就空着。只输出章名和这五栏。',
  ]
    .filter(Boolean)
    .join('\n')
}

/** 前面的章一章一行：「第 k 章 章名：章纲里的这章推到哪」，记账员补过「实际」的也带上 */
function chapterLine(book: Book, c: ChapterNode): string {
  const raw = read(book, `大纲/章纲/${pad4(c.num)}.md`)
  const has = !!raw && hasContent(raw)
  const goal = has ? oneLine(sectionOf(raw!, '这章推到哪') || stripHints(bodyOf(raw!)), PLAN.goal) : ''
  const actual = has ? oneLine(sectionOf(raw!, '实际') ?? '', PLAN.actual) : ''
  const name = /^第\s*\d+\s*章$/.test(c.title) ? '' : ` ${c.title}`
  return `第 ${c.num} 章${name}：${goal || '（没有章纲）'}${actual ? `（实际：${actual}）` : ''}`
}

/**
 * 章纲编辑的输入。长材料在前、任务在后，用标签分块（和 brief.ts 的写作包一个路数）：
 * 总纲 → 本卷卷纲 → 作者要求（去掉禁用词）→ 前面几章 → 上一章的章纲 → 上一章正文 → 人物当前状态 → 没兑现的伏笔
 * →（作者已经排好的下一章章纲）→ 作者这回交代 → 任务
 */
/** 照审稿意见重排：上一版章纲和审稿员挑出的问题（连着写开着「审稿」时） */
export interface OutlineRevision {
  outline: string
  issues: string
}

export function plannerInput(book: Book, chapter: number, notes?: string, revise?: OutlineRevision): string {
  const tree = readTree(book)
  const all = tree.volumes.flatMap((v) => v.chapters.map((c) => ({ c, v })))
  // 这章在哪一卷：建了还空着的看它在哪，还没建的放最后一卷（和 planChapter 一样）
  const vol = all.find((x) => x.c.num === chapter)?.v ?? tree.volumes.at(-1)
  const before = all.map((x) => x.c).filter((c) => c.num < chapter)
  const prev = before.at(-1)
  const parts: string[] = []

  const main = read(book, '大纲/总纲.md')
  if (main && hasContent(main))
    parts.push(block('总纲', clip(stripHints(bodyOf(main)), PLAN.main), ' path="大纲/总纲.md"'))
  const volPath = vol ? `大纲/卷纲/${vol.dir}.md` : ''
  const volRaw = vol ? read(book, volPath) : null
  if (vol && volRaw && hasContent(volRaw))
    parts.push(block('本卷卷纲', clip(stripHints(bodyOf(volRaw)), PLAN.volume), ` 卷="${vol.title}" path="${volPath}"`))
  const req = withoutSection(readRequirements(book), '禁用词').trim()
  if (req) parts.push(block('作者要求', req))

  const shown = before.slice(-PLAN.chapters)
  if (shown.length) {
    const skipped = before.length - shown.length
    parts.push(
      block(
        '前面几章',
        [skipped ? `（更早的 ${skipped} 章略）` : '', ...shown.map((c) => chapterLine(book, c))]
          .filter(Boolean)
          .join('\n'),
      ),
    )
  }
  const prevOutline = prev ? read(book, `大纲/章纲/${pad4(prev.num)}.md`) : null
  if (prev && prevOutline && hasContent(prevOutline))
    parts.push(block('上一章的章纲', clip(stripHints(bodyOf(prevOutline)), PLAN.prevOutline), ` 章号="${prev.num}"`))
  const prevBody = prev ? bodyOf(read(book, prev.path) ?? '') : ''
  if (prev && prevBody) {
    // 一章通常两三千字，整章给；太长的留后面：接着往下排，最要紧的是它停在哪
    const text = prevBody.length > PLAN.prevBody ? `（前面略）\n${tailOf(prevBody, PLAN.prevBody)}` : prevBody
    parts.push(block('上一章正文', text, ` 章号="${prev.num}" 标题="${prev.title}"`))
  }

  const nextRaw = read(book, `大纲/章纲/${pad4(chapter + 1)}.md`)
  const nextGoal =
    nextRaw && hasContent(nextRaw)
      ? clip(sectionOf(nextRaw, '这章推到哪') || stripHints(bodyOf(nextRaw)), PLAN.next)
      : ''
  // 人物状态：上一章、卷纲、作者交代、下一章章纲里点到名字（或别名）的人，只取这章之前的最新一条
  const hay = [prevBody, prevOutline, volRaw, notes, nextRaw].filter(Boolean).join('\n')
  const states = tree.codex['角色']
    .filter((e) => [e.name, ...e.aliases].some((n) => n && hay.includes(n)))
    .flatMap((e) => {
      const s = stateBefore(read(book, e.path) ?? '', chapter)
      return s ? [{ name: e.name, ...s }] : []
    })
    .sort((a, b) => b.after - a.after)
    .slice(0, PLAN.states)
  if (states.length)
    parts.push(
      block(
        '人物当前状态',
        states.map((s) => `- ${s.name}（第${s.after}章后）：${clip(s.text, PLAN.state)}`).join('\n'),
      ),
    )
  const open = openForeshadows(read(book, '伏笔.md') ?? '').slice(0, PLAN.foreshadows)
  if (open.length) parts.push(block('没兑现的伏笔', foreshadowLines(open)))
  if (nextGoal)
    parts.push(
      block(
        '下一章已有的章纲',
        `${nextGoal}\n（作者已经排好的下一章：这章要接得上它，它的事别在这章写掉）`,
        ` 章号="${chapter + 1}"`,
      ),
    )
  if (notes?.trim()) parts.push(block('作者这回交代', notes.trim()))

  const where = vol ? `（在「${vol.title}」）` : ''
  const from = prev ? `，接着第 ${prev.num} 章实际停的地方往下排` : chapter === 1 ? '，这是全书第一章' : ''
  if (revise) {
    parts.push(block('你上次排的章纲', revise.outline.trim()))
    parts.push(block('审稿员挑出的问题', revise.issues.trim()))
    parts.push(
      `照审稿员挑出的问题改你上次排的第 ${chapter} 章章纲${where}：只改有问题的地方，没点到的别动，别借机改方向。照原来的格式交：第一行「章名：……」，然后是那五栏。`,
    )
  } else parts.push(`写第 ${chapter} 章的章纲${where}${from}。第一行「章名：……」，然后是那五栏。`)
  return parts.join('\n\n')
}

/**
 * 章名合格就返回（顺手去掉多写的「第N章」和外面一对引号括号），不合格是 undefined：2–10 个字，不带标点和空格。
 * 剧不剧透程序看不出来，靠提示。
 */
export function cleanTitle(raw?: string): string | undefined {
  let t = (raw ?? '')
    .trim()
    .replace(/^\*+|\*+$/g, '')
    .trim()
  t = t.replace(/^第\s*[0-9零一二三四五六七八九十百千]+\s*章[\s:：、.·]*/, '').trim()
  const pair = /^[「『“"《【（(](.+)[」』”"》】）)]$/.exec(t)
  if (pair) t = pair[1].trim()
  const n = [...t].length
  return n >= 2 && n <= 10 && !/[\s\p{P}\p{S}]/u.test(t) ? t : undefined
}

/** 模型交回来的：「章名：……」一行，然后几栏。多写的开场白、标题、代码块去掉，章纲从第一个「## 」算起 */
export function parseOutline(raw: string): { title?: string; body: string } {
  const text = raw
    .trim()
    .replace(/^```[\w-]*\n([\s\S]*?)\n```$/, '$1')
    .trim()
  const m = /^[ \t>*#-]*章名\**[ \t]*[:：][ \t]*(.*)$/m.exec(text)
  const rest = m ? text.slice(0, m.index) + text.slice(m.index + m[0].length) : text
  const at = rest.search(/^##[ \t]/m)
  return {
    title: m ? cleanTitle(m[1]) : undefined,
    body: (at >= 0 ? rest.slice(at) : rest).trim().replace(/\n{3,}/g, '\n\n'),
  }
}

// ── 只起章名：连着写沿用的章纲没写章名时 ──

/** 只起章名时给多少字：这章的章纲、上一章结尾 */
const NAMING = { outline: 1500, prevTail: 400 }

/** 只起章名的系统提示：规矩和 plannerSystem 里章名那一条一样 */
export function namerSystem(book: Book): string {
  return [
    `你是《${book.name}》的章纲编辑。这一章的章纲已经定了，你只给它起个章名。`,
    '只回一行「章名：……」：2–10 个字，不用标点，不带「第N章」，不剧透这章的结果，别拿章纲里的句子压短了当章名。',
  ].join('\n')
}

/**
 * 连着写沿用的章纲没写章名（作者自己写的章纲常常不填 title）：只起个章名，不然建出来的章就叫「第N章」。
 * 给这章的章纲和上一章结尾几百字，回一行「章名：……」，按 cleanTitle 查。不合格就算了，不重试；出错了也不为它停下（返回空的）。
 */
export async function nameChapter(
  env: DelegateEnv,
  chapter: number,
  outline: string,
): Promise<{ title?: string; usage?: Usage }> {
  const tree = readTree(env.book)
  const prev = tree.volumes
    .flatMap((v) => v.chapters)
    .filter((c) => c.num < chapter)
    .at(-1)
  const prevBody = prev ? bodyOf(read(env.book, prev.path) ?? '') : ''
  const input = [
    prev && prevBody ? block('上一章结尾', tailOf(prevBody, NAMING.prevTail), ` 章号="${prev.num}"`) : '',
    block('这章的章纲', clip(outline.trim(), NAMING.outline), ` 章号="${chapter}"`),
    `给第 ${chapter} 章起个章名，只回一行「章名：……」。`,
  ]
    .filter(Boolean)
    .join('\n\n')
  const t0 = Date.now()
  let usage: Usage | undefined
  env.onProgress?.('章纲是现成的，没写章名，章纲编辑起个章名')
  try {
    let raw = ''
    const stream = await env.llm.stream([new SystemMessage(namerSystem(env.book)), new HumanMessage(input)], {
      signal: env.signal,
    })
    for await (const chunk of stream as AsyncIterable<AIMessageChunk>) {
      raw += textOf(chunk)
      usage = addUsage(usage, usageOf(chunk))
    }
    // 「章名：……」一行；只回了章名本身也认
    const one = raw.trim()
    const title = parseOutline(one).title ?? (one.includes('\n') ? undefined : cleanTitle(one))
    env.log?.write('planner.name', {
      chapter,
      ...(title ? { title } : { raw: clip(one, 40) }),
      usage,
      took: Date.now() - t0,
    })
    return { title, usage }
  } catch (e) {
    env.log?.write('planner.name', { chapter, error: errText(e), took: Date.now() - t0 })
    return { usage }
  }
}

/** 程序能查的：「这章推到哪」有字、「发生什么」至少一条、字数行长过得了 checkLimits。返回说给模型听的问题，空的就是过了 */
export function outlineProblems(book: Book, chapter: number, body: string): string[] {
  const out: string[] = []
  const goal = sectionOf(body, '这章推到哪')
  if (goal === null) out.push('没有「这章推到哪」这一栏')
  else if (!goal.trim()) out.push('「这章推到哪」是空的')
  const happen = sectionOf(body, '发生什么')
  if (happen === null) out.push('没有「发生什么」这一栏')
  else if (!oneLine(happen, Infinity)) out.push('「发生什么」一条都没有')
  out.push(...checkLimits(`大纲/章纲/${pad4(chapter)}.md`, body, resolveBookLimits(book)))
  return out
}

/** 章纲文件：frontmatter 和 createOutline 建的一样，标成 AI 写的、作者还没认可；章名也存一份，作者审完接着写时还用它 */
export const outlineFile = (chapter: number, body: string, title?: string) =>
  withFrontmatter({ chapter, ...(title ? { title } : {}), source: 'AI', approved: false }, `${body.trim()}\n`)

export interface PlannerResult {
  /** 过了检查的章纲（几栏，不带 frontmatter）；重写一次还没过是 null */
  body: string | null
  /** 合格的章名；不合格是 undefined，建章时程序叫它「第N章」 */
  title?: string
  /** 最后一稿还有的问题（body 是 null 时就是停下的原因） */
  problems: string[]
  usage?: Usage
}

/** 章纲编辑写第 chapter 章的章纲：写一次，不过关把问题发回去重写一次。revise：照审稿意见改上一版 */
export async function runPlanner(
  env: DelegateEnv,
  chapter: number,
  notes?: string,
  revise?: OutlineRevision,
): Promise<PlannerResult> {
  const system = plannerSystem(env.book)
  const input = plannerInput(env.book, chapter, notes, revise)
  const messages: BaseMessage[] = [new SystemMessage(system), new HumanMessage(input)]
  let usage: Usage | undefined
  const t0 = Date.now()
  env.log?.write('planner.start', { chapter, inputChars: input.length, ...(revise && { revise: true }) })
  env.log?.detail('章纲', { system, input })
  env.onProgress?.(revise ? '章纲编辑照审稿意见重排这章的章纲' : '章纲编辑在看上一章、排这章的章纲')

  const ask = async () => {
    let text = ''
    let shown = 0
    const stream = await env.llm.stream(messages, { signal: env.signal })
    for await (const chunk of stream as AsyncIterable<AIMessageChunk>) {
      text += textOf(chunk)
      usage = addUsage(usage, usageOf(chunk))
      if (text.length - shown >= 120) {
        shown = text.length
        env.onProgress?.(`章纲编辑在写：已写 ${chars(text)} 字`)
      }
    }
    return text
  }

  let raw = await ask()
  let draft = parseOutline(raw)
  let problems = outlineProblems(env.book, chapter, draft.body)
  const firstTitle = draft.title
  if (problems.length) {
    env.onProgress?.(`章纲不合格（${problems[0]}），让章纲编辑重写一次`)
    // 反正要重写，章名不合格也顺带说一声（只为章名不会让它重写）
    const ask2 = [...problems, ...(draft.title ? [] : ['第一行要写「章名：……」，2–10 个字、不用标点'])]
    messages.push(
      new AIMessage(raw),
      new HumanMessage(`这份章纲不合格：${ask2.join('；')}。照原来的格式重写一份：第一行「章名：……」，然后是那五栏。`),
    )
    raw = await ask()
    draft = parseOutline(raw)
    problems = outlineProblems(env.book, chapter, draft.body)
  }
  const title = draft.title ?? firstTitle
  env.log?.write('planner.done', {
    chapter,
    title,
    chars: chars(draft.body),
    retried: messages.length > 2,
    ...(problems.length ? { problems } : {}),
    usage,
    took: Date.now() - t0,
  })
  return { body: problems.length ? null : draft.body, title, problems, usage }
}

/**
 * 章纲编辑写的章纲交上去：没有这个文件就新建；作者建过空模板（右键「新建章纲」）就整份换掉。
 * 和别的提议一样对照参考书，撞了句的自动模式照旧等作者审。返回自动模式应用了没有、没应用为什么。
 */
export function proposeOutline(
  env: Pick<DelegateEnv, 'book' | 'threadId' | 'onCard' | 'libraryRoot'>,
  chapter: number,
  body: string,
  title?: string,
): { applied: true } | { applied: false; why: string } {
  const path = `大纲/章纲/${pad4(chapter)}.md`
  const before = read(env.book, path)
  // 一个字都没有的文件（在 Finder 里建的）没法用 find/replace 整份换掉，说清楚，别让作者看「find 是空的」
  if (before !== null && !before.trim())
    return { applied: false, why: `${path} 是个空文件，程序没法往里提议：请作者删掉它，或者自己写上章纲` }
  const text = outlineFile(chapter, body, title)
  const rationale = `连着写：章纲编辑${chapter > 1 ? `接着第 ${chapter - 1} 章实际写到的地方` : ''}排的第 ${chapter} 章章纲`
  try {
    const p =
      before === null
        ? proposeNewFile(env.book, path, text, rationale, env.threadId)
        : proposeEdit(env.book, path, [{ find: before, replace: text }], rationale, env.threadId)
    const check = proposalChecker(env.libraryRoot, env.book)(path, body)
    if (check) annotateProposal(env.book, p.id, { refCheck: check })
    const auto = env.onCard({ id: p.id, path, kind: p.kind, count: 1, rationale })
    return auto?.applied ? { applied: true } : { applied: false, why: auto ? auto.why : '没开自动模式，等作者审' }
  } catch (e) {
    if (!(e instanceof EditError)) throw e
    return { applied: false, why: e.message }
  }
}
