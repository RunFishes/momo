// 会话压缩：对话太长时，把前面的部分让模型压成一份「对话纪要」，之后每轮发给模型的是「纪要 + 最近几轮原话」。
//
// 什么时候压：要带的历史（纪要 + 纪要之后的原话）超过 TRIGGER 字。压完只留最近约 KEEP 字的原话，
//   而且从某一轮作者说话的地方切开（一问一答不拆）。压完历史只剩几千字，要再聊两万多字才压下一次：
//   很少压，缓存也只在压的那一轮断一次。
// 压成什么：分栏的纪要（定下来的事、作者的口味、做过的事、还没定的）；再压时把上一份纪要并进来，不越滚越长。
// 原始对话一条不删：纪要存在对话文件的 summary 里，作者在会话里照样看得到全部；模型要原话用 read_threads 翻。

import { AIMessage, HumanMessage, SystemMessage, type AIMessageChunk, type BaseMessage } from '@langchain/core/messages'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { KIND_LABEL, type StoredMessage, type ThreadSummary, type Usage } from '@shared/types'
import { textOf } from './graph'
import { addUsage, usageOf } from './usage'

/** 要带的历史超过这么多字就压 */
export const TRIGGER = 30_000
/** 压完留最近这么多字的原话（至少两条） */
export const KEEP = 8_000
/** 给写纪要的模型看的每条消息最多这么长：作者贴进来的长文，纪要用不着全文 */
const CLIP_EACH = 3_000

/** 存着的对话 → 发给模型的历史。出错、空的回复不带；思考过程、工具往来不回传 */
export function toHistory(messages: StoredMessage[]): BaseMessage[] {
  return messages.flatMap((m): BaseMessage[] => {
    if (m.role === 'user') return [new HumanMessage(m.text)]
    return m.text.trim() ? [new AIMessage(m.text)] : []
  })
}

/** 这些消息发给模型时有多少字（只有文字会发过去） */
const size = (messages: StoredMessage[]) =>
  messages.reduce((n, m) => n + (m.role === 'user' || m.text.trim() ? m.text.length : 0), 0)

/** 要带的历史有多少字：纪要 + 纪要之后的原话 */
export const historySize = (messages: StoredMessage[], summary?: ThreadSummary) =>
  (summary?.text.length ?? 0) + size(messages.slice(summary?.upTo ?? 0))

/** 要不要压、压到第几条（不含）；不用压返回 null */
export function planCompaction(messages: StoredMessage[], summary?: ThreadSummary): { upTo: number } | null {
  const from = summary?.upTo ?? 0
  if (historySize(messages, summary) <= TRIGGER) return null
  // 从后往前留，留到 KEEP 字为止，至少两条
  let i = messages.length
  let kept = 0
  while (i > from) {
    const next = size([messages[i - 1]])
    if (messages.length - i >= 2 && kept + next > KEEP) break
    kept += next
    i--
  }
  // 一问一答不拆：留下的从作者说话那条开始
  while (i < messages.length && messages[i].role !== 'user') i++
  // 压不出东西（要压的不到两条），或者一条都没留
  if (i - from < 2 || i >= messages.length) return null
  return { upTo: i }
}

const SYSTEM = [
  '你在给一段写小说的对话做纪要。作者和助手聊了很久，前面这部分要压缩；以后接着聊，助手只看这份纪要和最近几轮原话。',
  '按下面四栏写，只写对后面有用的，别复述过程、别客套，总共不超过 1500 字：',
  '## 定下来的事',
  '作者拍板的设定、人名、关系、故事方向、规矩；关键的地方用作者原话（加引号）。',
  '## 作者的口味',
  '喜欢什么、不要什么，被拒过的写法和理由。',
  '## 做过的事',
  '改了、新建了哪些文件（提议收了还是拒了），交给写手写了哪几章。',
  '## 还没定 / 下一步',
  '还在商量的、说好接下来做的。',
  '已经写进书里文件（设定卡、大纲、作者要求）的内容，只写一句在哪个文件，不用抄。只输出纪要本身。',
].join('\n')

const render = (m: StoredMessage) => {
  const text = m.text.trim()
  const body =
    text.length > CLIP_EACH
      ? `${text.slice(0, CLIP_EACH)}…（后面还有 ${text.length - CLIP_EACH} 字，略）`
      : text || (m.error ? `（出错：${m.error}）` : '（没有文字）')
  const cards = m.proposals?.length
    ? `\n（提了：${m.proposals.map((c) => `${KIND_LABEL[c.kind]} ${c.path}`).join('、')}）`
    : ''
  return `【${m.role === 'user' ? '作者' : '助手'}】${body}${cards}`
}

/** 给写纪要的模型的输入：上一份纪要（有的话）+ 这次要压的那几条 */
export function summaryInput(messages: StoredMessage[], upTo: number, prev?: ThreadSummary): string {
  const folded = messages.slice(prev?.upTo ?? 0, upTo)
  return [
    prev ? `<之前的纪要>\n${prev.text}\n</之前的纪要>` : '',
    `<要压缩的对话 条数="${folded.length}">\n${folded.map(render).join('\n\n')}\n</要压缩的对话>`,
    prev ? '把之前的纪要和这段对话合成一份新的纪要。' : '把这段对话写成纪要。',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * 让模型写纪要（一次调用，字不流给界面）。走流式：有的中转只认流式（写手、记账员也是这样）。
 * 写不出来返回空字符串，调用方照旧带全部历史。
 */
export async function summarize(
  llm: BaseChatModel,
  messages: StoredMessage[],
  upTo: number,
  prev?: ThreadSummary,
  signal?: AbortSignal,
): Promise<{ text: string; usage?: Usage }> {
  let raw = ''
  let usage: Usage | undefined
  const stream = await llm.stream([new SystemMessage(SYSTEM), new HumanMessage(summaryInput(messages, upTo, prev))], {
    signal,
  })
  for await (const chunk of stream as AsyncIterable<AIMessageChunk>) {
    raw += textOf(chunk)
    usage = addUsage(usage, usageOf(chunk))
  }
  const text = raw
    .trim()
    .replace(/^```[\w-]*\n([\s\S]*?)\n```$/, '$1')
    .trim()
  return { text, usage }
}

/**
 * 发给模型的历史：有纪要就是「纪要 + 后面的原话」。纪要并进后面第一条作者的话里，不造一条假的助手回复；
 * 纪要不变，这一段每轮都一字不差，缓存照常命中。
 */
export function historyWithSummary(messages: StoredMessage[], summary?: ThreadSummary): BaseMessage[] {
  if (!summary) return toHistory(messages)
  const tail = toHistory(messages.slice(summary.upTo))
  const note = `<对话纪要 说明="这段对话前面 ${summary.upTo} 条已经压缩成这份纪要；要看原话，用 read_threads 读这段对话">\n${summary.text}\n</对话纪要>`
  const [first, ...rest] = tail
  if (first instanceof HumanMessage) return [new HumanMessage(`${note}\n\n——\n\n${String(first.content)}`), ...rest]
  return [new HumanMessage(note), ...tail]
}
