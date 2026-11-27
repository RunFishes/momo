// 测试用的假模型：按顺序吐出事先写好的回复（可以带工具调用），并记下每次收到的消息。
// LangChain 自带的 FakeStreamingChatModel 永远回第一条，跑不了「调工具 → 再回话」的循环，所以自己写一个。

import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { AIMessage, type BaseMessage } from '@langchain/core/messages'
import type { ChatResult } from '@langchain/core/outputs'

export class ScriptedModel extends BaseChatModel {
  calls: BaseMessage[][] = []
  constructor(private script: AIMessage[]) {
    super({})
  }
  _llmType() {
    return 'scripted'
  }
  // 工具绑上去也还是它自己：回复里的 tool_calls 是写死的
  bindTools(): this {
    return this
  }
  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.calls.push(messages)
    const message = this.script.shift() ?? new AIMessage('')
    return { generations: [{ text: typeof message.content === 'string' ? message.content : '', message }] }
  }
}

export const say = (text: string) => new AIMessage(text)
// 调用 id 全局不重复，和真模型一样：LangGraph 的 ToolNode 见到已经回过的 id 就跳过
let seq = 0
export const callTools = (...calls: { name: string; args: Record<string, unknown> }[]) =>
  new AIMessage({
    content: '',
    tool_calls: calls.map((c) => ({ ...c, id: `call_${seq++}_${c.name}`, type: 'tool_call' as const })),
  })
