// 跑一轮对话：读历史 → 搭图（这本书的工具 + 选中的模型）→ 流式推给界面 → 落盘。

import { AIMessage, HumanMessage, ToolMessage, type AIMessageChunk, type BaseMessage } from '@langchain/core/messages'
import type { Book, ChatRequest, ProposalCard, StoredMessage, StreamEvent, ToolTrace, Usage } from '@shared/types'
import * as library from '../library'
import { getProvider } from '../store'
import { createChatModel, protocolFor } from '../llm/models'
import { PRESETS } from '../llm/presets'
import { appliedThinking, thinkingHint, thinkingOf } from '@shared/thinking'
import { GraphRecursionError } from '@langchain/langgraph'
import { BUDGET_FALLBACK, buildAgent, recursionLimitFor } from './graph'
import { focusContext, systemPrompt } from './context'
import { makeProposeTools, makeReadTools } from './tools'
import { makeLookupTools } from './lookup'
import { makeRefTools } from './refTools'
import { proposalChecker } from '../refs/check'
import {
  chaptersToRerecord,
  makeDelegateTools,
  rerecordEdits,
  runArchivist,
  runWriter,
  trackEdits,
  type DelegateEnv,
  type Touched,
} from './delegate'
import { makeReviewTools, runReviewer } from './reviewer'
import { addUsage, usageOf } from './usage'
import { autoApply, pendingNote, takeUnreportedOutcomes, type AutoOutcome } from '../proposals'
import { openRunLog } from '../runlog'
import { historySize, historyWithSummary, planCompaction, summarize } from './compact'
import { readSettings } from '../settings'
import { MAX_TOOL_ROUNDS } from './graph'
import { errText } from '../llm/errors'

/** 自动模式开着时，贴在这一轮作者的话前面 */
export const AUTO_NOTE =
  '（作者开了自动模式：这一轮你和写手、记账员的提议，程序会直接替作者应用，作者不逐处审。所以要更稳：改之前先读原文；方向性的大改先在回复里问一句再动。改作者要求.md、和参考书撞句的、删章节正文的照旧等作者审；删章纲、设定卡会直接删（挪进回收站），作者没说要删的别提；作者能在会话里一键撤销。）'

const running = new Map<string, AbortController>()
/** 正在跑的每一轮是哪本书的：删书之前要问（正在生成的书不给删） */
const runningBooks = new Map<string, string>()
export const isBookRunning = (bookId: string) => [...runningBooks.values()].includes(bookId)
export const abortChat = (requestId: string) => running.get(requestId)?.abort()

/** 正在生成、还没落盘的回复。会话换了窗口时，新窗口读对话会顺带拿到它，接着显示后面的流 */
const live = new Map<string, { bookId: string; threadId: string; reply: StoredMessage }>()
export function liveReply(bookId: string, threadId: string): StoredMessage | undefined {
  for (const l of live.values()) if (l.bookId === bookId && l.threadId === threadId) return structuredClone(l.reply)
  return undefined
}

/** 一块流式输出 → 正文和思考两段文字（各家放的位置不一样） */
function splitChunk(chunk: AIMessageChunk): { text: string; reasoning: string } {
  let text = ''
  let reasoning = ''
  if (typeof chunk.content === 'string') text = chunk.content
  else
    for (const part of chunk.content as Array<Record<string, unknown>>) {
      if (part.type === 'text' && typeof part.text === 'string') text += part.text
      else if (part.type === 'thinking' && typeof part.thinking === 'string') reasoning += part.thinking
      else if (part.type === 'reasoning' && typeof part.reasoning === 'string') reasoning += part.reasoning
    }
  const rc = chunk.additional_kwargs?.reasoning_content
  if (typeof rc === 'string') reasoning += rc
  return { text, reasoning }
}

const brief = (v: unknown, n = 160) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s.length > n ? `${s.slice(0, n)}…` : s
}

export async function runChat(req: ChatRequest, book: Book, send: (e: StreamEvent) => void) {
  const ctrl = new AbortController()
  running.set(req.requestId, ctrl)
  runningBooks.set(req.requestId, req.bookId)
  const { requestId, bookId, threadId } = req
  // 这一轮从什么时候开始：一轮跑完重记改过的章时，这以后记过账的不再记
  const turnAt = Date.now()
  const reply: StoredMessage = {
    id: requestId,
    role: 'assistant',
    text: '',
    providerId: req.ref.providerId,
    model: req.ref.model,
    at: Date.now(),
  }
  // 生成日志：这一轮发生的事一件一行（.studio/日志/），会话里点「日志」看
  const log = openRunLog(book, requestId, !!readSettings().detailedLog)
  // 这一轮真用上的思考档和它的字段名：出错时看报错像不像是这家不认这一档
  let thinking: string | undefined
  let thinkingField = ''
  try {
    // 先把用户这句落盘，中途崩了也不丢
    const thread = library.getThread(bookId, threadId)
    const history = thread?.messages ?? []
    let summary = thread?.summary
    library.appendMessages(bookId, threadId, [
      { id: crypto.randomUUID(), role: 'user', text: req.text, at: Date.now() },
    ])
    live.set(requestId, { bookId, threadId, reply })

    const { config: provider, apiKey } = getProvider(req.ref.providerId)
    const protocol = protocolFor(provider, req.ref.model)
    // 思考深浅：输入框底下选的值，这家列了才传（没列、走 Gemini 就按服务商自己的默认）
    thinking = appliedThinking(provider, PRESETS, req.thinking, protocol)
    thinkingField = thinkingOf(provider, PRESETS)?.field ?? ''
    const toolsOn = provider.toolCalling !== false
    log.write('turn.start', {
      thread: threadId,
      model: req.ref.model,
      provider: provider.name,
      protocol,
      tools: toolsOn,
      text: brief(req.text, 300),
      ...(req.focus && { focus: req.focus }),
      ...(req.delegate && {
        delegate: `${req.delegate.role === 'writer' ? '交给写手' : req.delegate.role === 'reviewer' ? '交给审稿员' : req.delegate.rerecord ? '重新记账' : '记账'} 第 ${req.delegate.chapter} 章`,
      }),
      ...(req.auto && { auto: true }),
      ...(thinking && { thinking }),
    })
    const cards: NonNullable<StoredMessage['proposals']> = []
    reply.proposals = cards
    const traces: ToolTrace[] = []
    reply.tools = traces
    const llm = createChatModel(provider, apiKey, req.ref.model, protocol, { thinking })
    // 提议存好了：会话里出卡片。作者开了自动模式就由程序替作者应用（模型自己没有应用的能力），卡片上标出来
    const onCard = (card: ProposalCard): AutoOutcome | void => {
      const auto = req.auto ? autoApply(book, card.id) : undefined
      const shown: ProposalCard = {
        ...card,
        ...(auto?.applied && { applied: true }),
        ...(auto && !auto.applied && { held: auto.why }),
      }
      cards.push(shown)
      log.write('proposal', {
        id: card.id,
        path: card.path,
        kind: card.kind,
        rationale: brief(card.rationale, 120),
        ...(auto && { auto: auto.applied ? 'applied' : auto.why }),
      })
      send({ requestId, type: 'proposal', card: shown })
      return auto
    }
    // 子角色干活时的进度，写在还没回结果的那一行工具上
    const envFor = (name: string): DelegateEnv => ({
      book,
      llm,
      protocol,
      threadId,
      onCard,
      signal: ctrl.signal,
      libraryRoot: library.libraryRoot(),
      log,
      // 写新的一章前先记上一章的账、连着写，只在自动模式下做（记账员的提议不用等作者审）
      auto: !!req.auto,
      // 输入框底下的「审稿」开着：写手每交一稿，审稿员接着审
      review: !!req.review,
      // 审稿员的清单原样贴进这条回复：作者看得到，下一轮主助手翻历史也看得到（历史里只有文字，没有工具往来）
      onReport: (markdown) => {
        const text = `${reply.text && !reply.text.endsWith('\n') ? '\n\n' : ''}${markdown}\n\n`
        reply.text += text
        send({ requestId, type: 'delta', text })
      },
      onProgress: (text) => {
        let i = traces.length - 1
        while (i >= 0 && !(traces[i].name === name && traces[i].result === undefined)) i--
        if (i < 0) return
        traces[i] = { ...traces[i], progress: text }
        send({ requestId, type: 'tool', trace: traces[i], index: i })
      },
    })

    // 章节右键「写这章」「记账」、章节旁的「审稿」：不经主助手，直接交给子角色；会话里只留这句和回执（审稿是整份清单）
    if (req.delegate) {
      const d = req.delegate
      const name = d.role === 'writer' ? 'write_chapter' : d.role === 'reviewer' ? 'review_chapters' : 'update_records'
      traces.push({ name, args: `第${d.chapter}章${d.notes ? `：${d.notes}` : ''}` })
      send({ requestId, type: 'tool', trace: traces[0], index: 0 })
      const r =
        d.role === 'writer'
          ? await runWriter(envFor(name), d.chapter, d.notes, d.title)
          : d.role === 'reviewer'
            ? await runReviewer(envFor(name), d.chapter)
            : await runArchivist(envFor(name), d.chapter)
      reply.usage = r.usage
      traces[0] = { name, args: traces[0].args, result: brief(r.receipt, 240) }
      send({ requestId, type: 'tool', trace: traces[0], index: 0 })
      reply.context = r.context
      send({ requestId, type: 'context', items: r.context })
      // 写手：回执后面接审稿清单（开着「审稿」时交稿前审过、修过）；审稿员：整份清单
      reply.text = d.role === 'writer' ? [r.receipt, r.report].filter(Boolean).join('\n\n') : (r.report ?? r.receipt)
      send({ requestId, type: 'delta', text: reply.text })
      send({ requestId, type: 'done', usage: reply.usage })
      return
    }

    // 自动模式下主助手自己用 propose_edit 改了正文：记下改过哪几章，一轮跑完各重记一次（不是改一处叫一次记账员）
    const touched: Touched = new Map()
    const mainOnCard = req.auto ? trackEdits(book, onCard, touched) : onCard
    const tools = toolsOn
      ? [
          ...makeReadTools(book, library.libraryRoot()),
          ...makeLookupTools(book, threadId),
          ...makeRefTools(book, library.libraryRoot()),
          ...makeProposeTools(book, threadId, mainOnCard, {
            check: proposalChecker(library.libraryRoot(), book),
            canDelete: true,
          }),
          ...makeDelegateTools(envFor),
          ...makeReviewTools(envFor),
        ]
      : []
    const system = systemPrompt(book, toolsOn, toolsOn, library.libraryRoot())
    const agent = buildAgent({
      llm,
      protocol,
      system,
      tools,
      // 工具次数用完、模型收尾了：会话里这条回复下面给个「接着做」
      onBudget: () => {
        reply.budget = true
        log.write('budget', { rounds: MAX_TOOL_ROUNDS })
      },
    })

    const focus = focusContext(book, req.focus, library.libraryRoot())
    reply.context = focus.items
    send({ requestId, type: 'context', items: focus.items })
    // 上一轮提议的审阅结果告诉 AI（接受几处、拒绝理由），它下次照着调整
    const outcomes = takeUnreportedOutcomes(book, threadId)
    const feedback = outcomes.length
      ? `（你上次的修改提议，作者审阅的结果：\n${outcomes.map((o) => `- ${o}`).join('\n')}）`
      : ''
    // 还没审的也告诉它：没审的不生效，不说它会去翻目录找、或者再提一遍
    const waiting = pendingNote(book, threadId)
    // 自动模式只写在这一轮里（系统提示不变，缓存照常命中）
    const userTurn = [feedback, waiting, req.auto ? AUTO_NOTE : '', focus.text, req.text]
      .filter(Boolean)
      .join('\n\n——\n\n')
    // 会话压缩：历史太长就先把前面的压成纪要（compact.ts）；没压成就照旧带全部历史
    const plan = planCompaction(history, summary)
    if (plan) {
      const before = historySize(history, summary)
      const t0 = Date.now()
      traces.push({
        name: 'compress_history',
        args: `前 ${plan.upTo} 条（${before} 字）`,
        progress: '对话太长，先把前面的压成纪要…',
      })
      send({ requestId, type: 'tool', trace: traces[traces.length - 1], index: traces.length - 1 })
      const at = traces.length - 1
      let result: string
      try {
        const r = await summarize(llm, history, plan.upTo, summary, ctrl.signal)
        if (r.usage) reply.usage = addUsage(reply.usage, r.usage)
        if (r.text) {
          summary = { text: r.text, upTo: plan.upTo, at: Date.now(), model: req.ref.model }
          library.setThreadSummary(bookId, threadId, summary)
          send({ requestId, type: 'compacted', summary })
          result = `压好了：前 ${plan.upTo} 条压成 ${r.text.length} 字的纪要，这一轮带 ${historySize(history, summary)} 字`
        } else result = '模型没写出纪要，这一轮照旧带全部历史'
        log.write('compress', {
          upTo: plan.upTo,
          before,
          after: historySize(history, summary),
          chars: r.text.length,
          usage: r.usage,
          took: Date.now() - t0,
        })
      } catch (e) {
        if (ctrl.signal.aborted) throw e
        result = `没压成（${errText(e)}），这一轮照旧带全部历史`
        log.write('compress', { upTo: plan.upTo, before, error: errText(e), took: Date.now() - t0 })
      }
      traces[at] = { name: 'compress_history', args: traces[at].args, result }
      send({ requestId, type: 'tool', trace: traces[at], index: at })
    }
    if (summary) {
      reply.context = [...(reply.context ?? []), '对话纪要']
      send({ requestId, type: 'context', items: reply.context })
    }

    /**
     * 主助手这一轮改过的章各重记一次（delegate.ts 的 chaptersToRerecord 挑：没记过账的最后一章、改了不到 20 个字的、这一轮已经记过的不记）。
     * 像 compress_history 那样程序自己往这一轮加一行工具记录（update_records），进度、记账员的卡片都在这一轮里看得到；
     * 重记了什么、后面可能对不上的几条补在回复后面（主助手这一轮已经说完，转告不了）。出错不弄坏这一轮的回复。
     */
    const rerecordTouched = async () => {
      const list = touched.size ? chaptersToRerecord(book, touched, turnAt) : []
      if (!list.length) return
      const started = new Map<number, number>()
      const r = await rerecordEdits(envFor('update_records'), list, {
        start: (args) => {
          traces.push({ name: 'update_records', args, progress: '记账员在看改过的地方…' })
          const at = traces.length - 1
          started.set(at, Date.now())
          send({ requestId, type: 'tool', trace: traces[at], index: at })
          return at
        },
        done: (at, result) => {
          traces[at] = { name: 'update_records', args: traces[at].args, result: brief(result, 600) }
          send({ requestId, type: 'tool', trace: traces[at], index: at })
          log.write('tool', {
            name: 'update_records',
            args: traces[at].args,
            result: brief(result, 500),
            took: Date.now() - (started.get(at) ?? Date.now()),
          })
        },
      })
      if (r.usage) reply.usage = addUsage(reply.usage, r.usage)
      if (r.note) {
        const text = `${reply.text && !reply.text.endsWith('\n') ? '\n\n' : ''}${r.note}`
        reply.text += text
        send({ requestId, type: 'delta', text })
      }
    }

    const past = historyWithSummary(history, summary)
    log.write('prompt', {
      systemChars: system.length,
      history: past.length,
      userChars: userTurn.length,
      detailed: log.detailed,
    })
    log.detail('主助手', {
      system,
      history: past.map((m) => ({ role: m._getType(), text: String(m.content) })),
      userTurn,
    })

    // 每次调模型、每步工具各用了多久：按 updates 一个节点跑完的时间算
    let lastAt = Date.now()
    let calls = 0
    let callUsage: Usage | undefined
    const stream = await agent.stream(
      { messages: [...past, new HumanMessage(userTurn)] },
      { streamMode: ['messages', 'updates'], signal: ctrl.signal, recursionLimit: recursionLimitFor() },
    )
    for await (const [mode, payload] of stream as AsyncIterable<[string, unknown]>) {
      if (mode === 'messages') {
        const [chunk, meta] = payload as [AIMessageChunk, { langgraph_node?: string; langgraph_checkpoint_ns?: string }]
        // 子角色（写手、记账员）在工具里跑的模型调用也会冒到这里：用量照算，字不能混进主助手的回复。
        // 记账员的图里也有个 agent 节点，靠命名空间分辨：嵌套在工具里的带「|」
        const nested = meta?.langgraph_node !== 'agent' || String(meta?.langgraph_checkpoint_ns ?? '').includes('|')
        if (nested) {
          const u = usageOf(chunk)
          if (u) reply.usage = addUsage(reply.usage, u)
          continue
        }
        const { text, reasoning } = splitChunk(chunk)
        if (reasoning) {
          reply.reasoning = (reply.reasoning ?? '') + reasoning
          send({ requestId, type: 'reasoning', text: reasoning })
        }
        if (text) {
          reply.text += text
          send({ requestId, type: 'delta', text })
        }
        const u = usageOf(chunk)
        if (u) {
          reply.usage = addUsage(reply.usage, u)
          callUsage = addUsage(callUsage, u)
        }
        continue
      }
      // updates：模型要调哪些工具、工具回了什么
      const update = payload as Record<string, { messages?: BaseMessage[] }>
      for (const m of update.agent?.messages ?? []) {
        if (!(m instanceof AIMessage)) continue
        log.write('model', {
          n: ++calls,
          took: Date.now() - lastAt,
          usage: callUsage,
          tools: (m.tool_calls ?? []).map((c) => c.name),
          chars: String(m.content ?? '').length,
        })
        callUsage = undefined
        lastAt = Date.now()
        // 收尾时模型一个字没说，图里用的固定那句不是流出来的，补上
        if (m.content === BUDGET_FALLBACK) {
          const text = `${reply.text && !reply.text.endsWith('\n') ? '\n\n' : ''}${BUDGET_FALLBACK}`
          reply.text += text
          send({ requestId, type: 'delta', text })
        }
        for (const call of m.tool_calls ?? []) {
          const trace: ToolTrace = { name: call.name, args: brief(call.args, 200) }
          traces.push(trace)
          send({ requestId, type: 'tool', trace, index: traces.length - 1 })
        }
        // 两段文字之间夹了工具调用，补个换行，免得粘在一起
        if (m.tool_calls?.length && reply.text && !reply.text.endsWith('\n')) {
          reply.text += '\n\n'
          send({ requestId, type: 'delta', text: '\n\n' })
        }
      }
      for (const m of update.tools?.messages ?? []) {
        if (!(m instanceof ToolMessage)) continue
        const i = traces.findIndex((t) => t.result === undefined && t.name === m.name)
        if (i < 0) continue
        traces[i] = { ...traces[i], result: brief(m.content, 240) }
        send({ requestId, type: 'tool', trace: traces[i], index: i })
        log.write('tool', {
          name: m.name,
          args: traces[i].args,
          result: brief(m.content, 500),
          took: Date.now() - lastAt,
        })
      }
      if (update.tools) lastAt = Date.now()
    }
    // 重记出了岔子（读不了文件之类）不弄坏这一轮的回复；作者点了停照停了处理
    await rerecordTouched().catch((e) => {
      if (ctrl.signal.aborted) throw e
      log.write('tool', { name: 'update_records', result: `没重记成：${errText(e)}` })
    })
    send({ requestId, type: 'done', usage: reply.usage, budget: reply.budget })
  } catch (e) {
    if (ctrl.signal.aborted) {
      reply.aborted = true
      send({ requestId, type: 'done', usage: reply.usage })
    } else {
      // 选了思考档、服务商不认（报错里提到这个参数）：补一句怎么办，报错里列了它认哪几档就摘出来
      const message = errText(e)
      const hint = thinking ? thinkingHint(message, thinkingField, thinking) : undefined
      // 步数上限是最后一道保险，正常走不到（工具次数用完会先收尾）；真撞上了也说中文
      reply.error =
        e instanceof GraphRecursionError
          ? '这一轮调工具的次数太多，程序先停在这里了。已经提出的提议都还在；说一句「接着做」可以接着来。'
          : hint
            ? `${message}\n\n${hint}`
            : message
      send({ requestId, type: 'error', message: reply.error })
    }
  } finally {
    log.write('turn.end', {
      usage: reply.usage,
      chars: reply.text.length,
      tools: reply.tools?.length ?? 0,
      budget: reply.budget,
      aborted: reply.aborted,
      error: reply.error,
    })
    running.delete(requestId)
    runningBooks.delete(requestId)
    // 没调工具、没提议的，文件里不留空数组
    if (!reply.tools?.length) delete reply.tools
    if (!reply.proposals?.length) delete reply.proposals
    try {
      library.appendMessages(bookId, threadId, [reply])
    } catch {
      /* 书被删了之类，回复就不存了 */
    }
    // 跟落盘在同一段同步代码里：别的窗口读对话，要么拿到这条 live，要么拿到盘上的，不会两头落空
    live.delete(requestId)
  }
}
