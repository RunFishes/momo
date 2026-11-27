// 写作 agent 的图：模型 ⇄ 工具，模型不再调工具时结束。
//
// 护栏（模型在工具循环里容易停不下来）：同一轮里一模一样的调用不再真跑（guardRepeats）；
// 调满 maxToolRounds 回就不让再调，让它用文字说清做到哪、卡在哪，不会撞上 LangGraph 的步数上限直接报错。
//
// 对话历史不放在图里：每一轮由调用方从书文件夹里读出整段对话传进来（library.ts 管存），
// 图本身不带状态，关掉应用再开也接得上。用哪家模型每轮传进来，同一段对话可以中途换模型。
//
// 关于缓存：每一轮发出去的都是「固定的系统提示 + 原样的历史 + 新的一句」，前缀一字不变。
//   OpenAI / DeepSeek 这类会自动按前缀命中；Anthropic 要显式打 cache_control，withCacheMarks 负责。
//   作者当前打开的文件这类易变内容只贴在本轮的用户消息上（context.ts），不进系统提示。

import { Annotation, StateGraph, START, END } from '@langchain/langgraph'
import { ToolNode } from '@langchain/langgraph/prebuilt'
import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from '@langchain/core/messages'
import { DynamicStructuredTool, type StructuredToolInterface, type ToolRunnableConfig } from '@langchain/core/tools'
import type { RunnableConfig } from '@langchain/core/runnables'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import type { Protocol } from '@shared/types'
import { errText } from '../llm/errors'

const EPHEMERAL = { type: 'ephemeral' as const }

/**
 * 消息状态：只往后追加。不用 LangGraph 自带的 MessagesAnnotation，它按消息 id 去重——
 * 有的中转每次回同一个 id，上一轮的回复会被顶掉，工具循环就断了。
 */
const State = Annotation.Root({
  messages: Annotation<BaseMessage[]>({
    reducer: (a, b) => a.concat(b),
    default: () => [],
  }),
})

function marked<T extends BaseMessage>(msg: T, make: (content: unknown[]) => T): T {
  const text = typeof msg.content === 'string' ? msg.content : null
  if (text === null) return msg
  return make([{ type: 'text', text, cache_control: EPHEMERAL }])
}

/**
 * Anthropic 的缓存要自己打标记：系统提示一个，最后一条用户消息一个。
 * 下一轮请求时，上一轮那条就成了历史的一部分，前面整段都能从缓存里读。
 */
function withCacheMarks(system: SystemMessage, messages: BaseMessage[], protocol: Protocol): BaseMessage[] {
  if (protocol !== 'anthropic') return [system, ...messages]
  let lastHuman = -1
  messages.forEach((m, i) => {
    if (m instanceof HumanMessage) lastHuman = i
  })
  const out = messages.map((m, i) =>
    i === lastHuman ? marked(m, (content) => new HumanMessage({ content: content as never })) : m,
  )
  return [marked(system, (content) => new SystemMessage({ content: content as never })), ...out]
}

/** 模型回复里的文字（各家的 content 形状不一样） */
export function textOf(msg: { content: unknown }): string {
  if (typeof msg.content === 'string') return msg.content
  if (!Array.isArray(msg.content)) return ''
  return msg.content
    .map((p: { type?: string; text?: unknown }) => (p?.type === 'text' && typeof p.text === 'string' ? p.text : ''))
    .join('')
}

// ── 护栏：模型在工具循环里容易「再试一次」，停不下来 ──

/** 一轮里最多调几回工具。到了就不让再调，让模型用文字说清做到哪、卡在哪 */
export const MAX_TOOL_ROUNDS = 12
/** 跑图时的 recursionLimit：每回工具占两步（模型 + 工具），最后收尾一步，再留点余量。正常走不到，只是最后一道保险 */
export const recursionLimitFor = (rounds = MAX_TOOL_ROUNDS) => rounds * 2 + 4

const WRAP_UP =
  '（程序提示：这一轮调工具的次数用完了，不能再调工具。直接回复作者，两三句话：做到哪了、卡在哪、需要作者做什么。）'
/** 收尾时模型还是只想调工具、一个字没说：用这句代替 */
export const BUDGET_FALLBACK = '这一轮查了很多次还没弄完，先停在这里。说一句「接着做」我接着来，或者告诉我卡在哪。'

const clip = (t: string, n = 600) => (t.length > n ? `${t.slice(0, n)}…` : t)

/**
 * 同一轮里一模一样的调用（同一个工具、同样的参数）不再真跑，直接告诉模型刚才的结果：
 * 一轮里模型改不了文件，结果不会变，再跑只是绕圈。结果和前面某次一模一样的，也在后面标一句。
 */
export function guardRepeats(tools: StructuredToolInterface[]): StructuredToolInterface[] {
  const seen = new Map<string, string>()
  const outputs = new Map<string, Set<string>>()
  return tools.map(
    (t) =>
      new DynamicStructuredTool({
        name: t.name,
        description: t.description,
        schema: t.schema as never,
        func: async (args: unknown, _run, config) => {
          const key = `${t.name} ${JSON.stringify(args)}`
          const before = seen.get(key)
          if (before !== undefined)
            return `这一轮已经用同样的参数调过 ${t.name} 了，结果不会变：\n${clip(before)}\n别再重复调；换个办法，或者停下来问作者。`
          // 带着 toolCall 调，里面的工具会把结果包成 ToolMessage；外面这层才是 ToolNode 看到的工具
          const { toolCall: _, ...inner } = (config ?? {}) as ToolRunnableConfig
          let out: unknown
          try {
            out = await t.invoke(args as never, inner)
          } catch (e) {
            seen.set(key, `出错了：${errText(e)}`)
            throw e
          }
          const text = typeof out === 'string' ? out : JSON.stringify(out)
          seen.set(key, text)
          const same = outputs.get(t.name) ?? new Set<string>()
          const repeated = same.has(text)
          same.add(text)
          outputs.set(t.name, same)
          return repeated
            ? `${text}\n（和这一轮前面某次 ${t.name} 的结果一模一样，再查也一样；换个办法，或者停下来问作者。）`
            : text
        },
      }),
  )
}

export interface AgentSetup {
  llm: BaseChatModel
  protocol: Protocol
  system: string
  tools: StructuredToolInterface[]
  /** 一轮里最多调几回工具，默认 MAX_TOOL_ROUNDS */
  maxToolRounds?: number
  /** 工具次数用完、让模型收尾的时候（会话里据此显示「接着做」） */
  onBudget?: () => void
}

/** 每轮按这本书、这家模型现搭一张图（很便宜）：工具绑定的是这本书 */
export function buildAgent({
  llm,
  protocol,
  system,
  tools: raw,
  maxToolRounds = MAX_TOOL_ROUNDS,
  onBudget,
}: AgentSetup) {
  const tools = guardRepeats(raw)
  const model = tools.length && llm.bindTools ? llm.bindTools(tools) : llm
  const sys = new SystemMessage(system)

  async function agentNode(state: typeof State.State, config: RunnableConfig) {
    const rounds = state.messages.filter((m) => m instanceof AIMessage && m.tool_calls?.length).length
    if (tools.length && rounds >= maxToolRounds) {
      // 工具次数用完：提示只发这一次、不进状态；它还是要调工具的，调用不跑，只留它说的话
      onBudget?.()
      const reply = await model.invoke(
        [...withCacheMarks(sys, state.messages, protocol), new HumanMessage(WRAP_UP)],
        config,
      )
      // 沿用模型回复的 id：LangGraph 的 messages 流按 id 去重，换个新 id 它会把已经流过的话再发一遍
      return {
        messages: [
          new AIMessage({
            content: textOf(reply).trim() || BUDGET_FALLBACK,
            id: reply.id,
          }),
        ],
      }
    }
    const reply = await model.invoke(withCacheMarks(sys, state.messages, protocol), config)
    return { messages: [reply] }
  }

  const route = (state: typeof State.State) => {
    const last = state.messages.at(-1)
    return last instanceof AIMessage && last.tool_calls?.length ? 'tools' : END
  }

  const g = new StateGraph(State).addNode('agent', agentNode).addEdge(START, 'agent')
  if (!tools.length) return g.addEdge('agent', END).compile()
  return g
    .addNode('tools', new ToolNode(tools, { handleToolErrors: true }))
    .addConditionalEdges('agent', route, ['tools', END])
    .addEdge('tools', 'agent')
    .compile()
}
