// 修稿：照审稿员的意见，只改被点名的那几句，别的一个字不动。
//
// 为什么不交回给写手：写手每次交整章。为了一句话重写三五千字，贵（输出比输入贵）、慢，还会顺手改动别处、改出新毛病。
// 修稿只交几处「原句 → 改后」（edit_draft），程序在稿子里一字不差地找到原句换掉，一处只许一两句。
// 改的是写手刚交、还没交上去的这一稿（在内存里改），改完才交提议：作者看到的就是改过的稿，清单里写着每条改成了什么。
// 改不了的不硬改：要改别的章才说得通的、要作者拍板的（钱到底结没结、秘密什么时候揭开）、要大改情节的，说清为什么，留给作者。

import { tool } from '@langchain/core/tools'
import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages'
import { z } from 'zod'
import type { Book, Usage } from '@shared/types'
import { withoutSection } from '@shared/state'
import { clipCard, type ChapterMaterials } from './brief'
import type { DelegateEnv } from './delegate'
import { buildAgent, recursionLimitFor, textOf } from './graph'
import type { ReviewIssue } from './reviewer'
import { readRequirements } from './roles'
import { isOldReview, makeReadTools, OLD_REVIEW_NOTE } from './tools'
import { addUsage, usageOf } from './usage'

/** 一处改动：第几条意见，原句，改后 */
export interface DraftFix {
  issue: number
  before: string
  after: string
}

export interface FixResult {
  /** 改完的稿子（一处没改上就是原稿） */
  text: string
  fixes: DraftFix[]
  /** 修稿说没改的：第几条 → 为什么 */
  skipped: Map<number, string>
  usage?: Usage
  summary: string
}

/** 一处最多摘多少字：只许改一两句，免得借着修稿把整段重写了 */
export const FIND_MAX = 300
/** 工具回数：一两批改动，有对不上的再交一次，够了 */
const FIX_ROUNDS = 8

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t)

/** 修稿的系统提示：一本书里不变（缓存能命中）。带作者要求（去掉禁用词那节）：改出来的句子也得守这本书的规矩 */
export function fixerSystem(book: Book): string {
  const req = withoutSection(readRequirements(book), '禁用词').trim()
  return [
    `你是网络小说《${book.name}》的修稿。写手刚交了一章，审稿员挑出了几处逻辑问题。你只改被点名的那几处，别的一个字不动：不润色、不改文风、不顺手改别处。`,
    '怎么改：',
    '- 用 edit_draft 改：find 从稿子里一字不差地摘要改的那一两句（不超过 300 字，在稿子里只出现一次），replace 写改好的样子。一次可以交好几处。',
    '- 改动越小越好：加半句交代、改一个数、删一句、换个说法。照审稿意见里的「改法」改；那个改法不合适，就换个更小的。',
    '- 每处改动标上是第几条意见（issue），编号照审稿意见里的。',
    '- 改不了的别硬改：要改别的章才说得通的、要作者拍板的（钱到底结没结、某个秘密什么时候揭开）、要大改情节的。',
    '- 改的时候守住这本书的事实：拿不准的用 search 查前文，read_file 读设定卡。',
    '全部改完，用一两句话说改了哪几条；没改的每条另起一行写「- 第 N 条：为什么没改」。不要输出整章。',
    req ? `\n<作者要求>\n${req}\n</作者要求>` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/** 审稿意见一条一段：编号照审稿员的清单 */
const issueText = (n: number, i: ReviewIssue) =>
  [
    `${n}. [${i.severity}] 原文：${i.quotes.map((q) => `「${q.text}」（第 ${q.chapter} 章）`).join('／')}`,
    `   问题：${i.problem}`,
    `   改法：${i.suggestion}`,
  ].join('\n')

/** 修稿的输入：稿子、要改的那几条意见、这章的章纲和出场人物的设定卡 */
export function fixerInput(
  chapter: number,
  title: string,
  draft: string,
  issues: { n: number; issue: ReviewIssue }[],
  m: ChapterMaterials | null,
): string {
  const parts = [
    `<稿子 章号="${chapter}" 标题="${title}">\n${draft}\n</稿子>`,
    `<审稿意见 说明="只改这几条，编号照审稿员的清单">\n${issues.map(({ n, issue }) => issueText(n, issue)).join('\n')}\n</审稿意见>`,
  ]
  if (m?.outline) parts.push(`<这章的章纲 path="${m.outlinePath}">\n${m.outline}\n</这章的章纲>`)
  for (const c of m?.cards.slice(0, 6) ?? [])
    parts.push(`<设定卡 path="${c.path}">\n${clipCard(c.text, 2000)}\n</设定卡>`)
  parts.push(
    '照上面的审稿意见改这一稿：用 edit_draft 只改被点名的那几句；全部改完用一两句话说改了哪几条，没改的每条一行「- 第 N 条：为什么」。',
  )
  return parts.join('\n\n')
}

/** edit_draft：一批「原句 → 改后」，在稿子里一字不差地找到原句、只出现一次才换 */
export function makeEditTool(state: { text: string }, fixes: DraftFix[], numbers: Set<number>) {
  return tool(
    async ({ edits }) => {
      const done: string[] = []
      const back: string[] = []
      edits.forEach((e, k) => {
        const tag = `第 ${k + 1} 处（第 ${e.issue} 条）`
        if (!numbers.has(e.issue)) return void back.push(`${tag}：审稿意见里没有第 ${e.issue} 条要你改的`)
        if (!e.find.trim()) return void back.push(`${tag}：find 是空的`)
        if (e.find.length > FIND_MAX) return void back.push(`${tag}：一处只改一两句，find 别超过 ${FIND_MAX} 字`)
        if (e.find === e.replace) return void back.push(`${tag}：改前改后一样`)
        const count = state.text.split(e.find).length - 1
        if (!count) return void back.push(`${tag}：稿子里找不到「${clip(e.find, 30)}」，要一字不差地摘原文`)
        if (count > 1)
          return void back.push(`${tag}：「${clip(e.find, 20)}」在稿子里有 ${count} 处，多带几个字让它只出现一次`)
        // 换的时候用函数：replace 里的 $ 不当特殊字符
        state.text = state.text.replace(e.find, () => e.replace)
        fixes.push({ issue: e.issue, before: e.find, after: e.replace })
        done.push(tag)
      })
      return [
        done.length ? `改好了：${done.join('、')}。` : '这批一处都没改上。',
        back.length ? `没改上的：\n${back.map((b) => `- ${b}`).join('\n')}\n改好了只把这几处再交一次。` : '',
      ]
        .filter(Boolean)
        .join('\n')
    },
    {
      name: 'edit_draft',
      description:
        '改稿子里的一两句：find 一字不差摘自稿子、只出现一次，replace 是改好的样子；issue 是第几条审稿意见。一次可以交好几处，对不上的会退回来说为什么。',
      schema: z.object({
        edits: z
          .array(
            z.object({
              issue: z.number().int().positive().describe('第几条审稿意见'),
              find: z.string().describe('稿子里的原句，一字不差，300 字以内'),
              replace: z.string().describe('改好的样子'),
            }),
          )
          .min(1),
      }),
    },
  )
}

/** 修稿总结里「- 第 N 条：为什么没改」那几行 */
export function parseSkipped(summary: string): Map<number, string> {
  const out = new Map<number, string>()
  for (const line of summary.split('\n')) {
    const m = /^[\s>*-]*第\s*(\d+)\s*条\s*[:：]\s*(.+)$/.exec(line.trim())
    if (m) out.set(Number(m[1]), m[2].trim())
  }
  return out
}

/** 照审稿意见改这一稿（issues 是要改的那几条，n 是审稿员清单里的编号） */
export async function fixDraft(
  env: DelegateEnv,
  chapter: number,
  title: string,
  draft: string,
  issues: { n: number; issue: ReviewIssue }[],
  m: ChapterMaterials | null,
): Promise<FixResult> {
  const state = { text: draft }
  const fixes: DraftFix[] = []
  const tools = [
    ...makeReadTools(env.book, undefined, { hide: isOldReview, hideNote: OLD_REVIEW_NOTE }).filter((t) =>
      ['read_file', 'search'].includes(t.name),
    ),
    makeEditTool(state, fixes, new Set(issues.map((i) => i.n))),
  ]
  const system = fixerSystem(env.book)
  const input = fixerInput(chapter, title, draft, issues, m)
  const agent = buildAgent({ llm: env.llm, protocol: env.protocol, system, tools, maxToolRounds: FIX_ROUNDS })
  const t0 = Date.now()
  let lastAt = t0
  let summary = ''
  let usage: Usage | undefined
  env.log?.write('fixer.start', { chapter, issues: issues.map((i) => i.n), inputChars: input.length })
  env.log?.detail('修稿', { system, input })
  const stream = await agent.stream(
    { messages: [new HumanMessage(input)] },
    { streamMode: ['updates', 'messages'], recursionLimit: recursionLimitFor(FIX_ROUNDS), signal: env.signal },
  )
  for await (const [mode, payload] of stream as AsyncIterable<[string, unknown]>) {
    if (mode !== 'updates') continue
    const update = payload as Record<string, { messages?: BaseMessage[] }>
    for (const msg of update.agent?.messages ?? []) {
      if (!(msg instanceof AIMessage)) continue
      usage = addUsage(usage, usageOf(msg))
      const text = textOf(msg).trim()
      if (text) summary = text
      for (const call of msg.tool_calls ?? [])
        env.onProgress?.(
          call.name === 'edit_draft'
            ? `修稿在改 ${Array.isArray(call.args.edits) ? call.args.edits.length : 0} 处`
            : call.name === 'search'
              ? `修稿在全书搜「${String(call.args.query ?? '')}」`
              : `修稿在读 ${String(call.args.path ?? '')}`,
        )
      lastAt = Date.now()
    }
    for (const msg of update.tools?.messages ?? []) {
      if (!(msg instanceof ToolMessage)) continue
      env.log?.write('tool', { who: '修稿', name: msg.name, result: clip(textOf(msg), 300), took: Date.now() - lastAt })
    }
    if (update.tools) lastAt = Date.now()
  }
  const fixed = new Set(fixes.map((f) => f.issue))
  const skipped = new Map([...parseSkipped(summary)].filter(([n]) => !fixed.has(n)))
  env.log?.write('fixer.done', {
    chapter,
    fixed: [...fixed],
    edits: fixes.length,
    skipped: [...skipped.keys()],
    usage,
    took: Date.now() - t0,
  })
  return { text: state.text, fixes, skipped, usage, summary }
}
