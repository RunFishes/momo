// 服务商配置 → LangChain 聊天模型。官方和中转的区别只在 baseUrl 和请求头。

import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { ChatAnthropic } from '@langchain/anthropic'
import { ChatOpenAI } from '@langchain/openai'
import { ChatGoogleGenerativeAI } from '@langchain/google-genai'
import type { ProviderConfig, Protocol } from '@shared/types'
import { appliedThinking, mergeBody, thinkingBody, thinkingOf } from '@shared/thinking'
import { PRESETS } from './presets'

type Config = Omit<ProviderConfig, 'hasKey' | 'keyMasked'>

export interface ModelOptions {
  maxTokens?: number
  temperature?: number
  /** 思考深浅（服务商设置里列的值之一，如 high）；这家没列这个值、走 Gemini 就不传 */
  thinking?: string
}

/** 这个模型走哪种协议：模型自己标了就用它的，否则用服务商的默认，默认没地址就挑第一个有地址的 */
export function protocolFor(config: Config, model: string): Protocol {
  const tagged = config.models.find((m) => m.id === model)?.protocol
  if (tagged && config.endpoints[tagged]) return tagged
  if (config.endpoints[config.preferred]) return config.preferred
  const first = (Object.keys(config.endpoints) as Protocol[])[0]
  if (!first) throw new Error(`「${config.name}」还没填接口地址`)
  return first
}

export function createChatModel(
  config: Config,
  apiKey: string,
  model: string,
  protocol: Protocol = protocolFor(config, model),
  opts: ModelOptions = {},
): BaseChatModel {
  const url = config.endpoints[protocol]
  if (!url) throw new Error(`「${config.name}」没有 ${protocol} 接口地址`)
  if (!apiKey && config.kind !== 'local') throw new Error(`「${config.name}」还没填 API Key`)
  const headers = config.headers ?? {}
  // 选了思考档就盖过额外参数里的同名字段（Command Code 预设里那个 low 只在「默认」时用）
  const think = appliedThinking(config, PRESETS, opts.thinking, protocol)
  const field = thinkingOf(config, PRESETS)?.field ?? ''
  const extra = mergeBody(config.extraBody ?? {}, think ? thinkingBody(field, think) : {})
  const maxRetries = 2

  switch (protocol) {
    case 'anthropic':
      return new ChatAnthropic({
        model,
        apiKey: apiKey || 'local',
        anthropicApiUrl: url,
        maxTokens: opts.maxTokens ?? 8192,
        temperature: opts.temperature,
        maxRetries,
        invocationKwargs: extra,
        // 有些中转只认 Bearer，两种头都带上（magpie 的默认做法）
        clientOptions: {
          defaultHeaders: { Authorization: `Bearer ${apiKey}`, ...headers },
        },
      })
    case 'openai':
      return new ChatOpenAI({
        model,
        apiKey: apiKey || 'local',
        maxTokens: opts.maxTokens,
        temperature: opts.temperature,
        maxRetries,
        streamUsage: true,
        modelKwargs: extra,
        configuration: { baseURL: url, defaultHeaders: headers },
      })
    case 'gemini':
      return new ChatGoogleGenerativeAI({
        model,
        apiKey,
        baseUrl: url,
        maxOutputTokens: opts.maxTokens,
        temperature: opts.temperature,
        maxRetries,
        // 中转站多半认 x-goog-api-key 头而不是 ?key= 参数
        customHeaders: { 'x-goog-api-key': apiKey, ...headers },
      })
  }
}
