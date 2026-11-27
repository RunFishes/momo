// 拉模型列表、测连接。
// 拉列表学 cc-switch：一个地址不行就换下一个；测连接学 magpie：对每个协议发一条最小的真请求，鉴权和模型名一次验完。

import { HumanMessage } from '@langchain/core/messages'
import type { ProbeResult, Protocol } from '@shared/types'
import type { ProviderConfig } from '@shared/types'
import { createChatModel } from './models'
import { errText } from './errors'

type Config = Omit<ProviderConfig, 'hasKey' | 'keyMasked'>

const TIMEOUT = 15_000

async function getJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(TIMEOUT),
  })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}：${(await res.text()).slice(0, 200)}`)
  return res.json()
}

/** 兼容 data[].id / models[].id / models[].name（Gemini 是 models/xxx） */
function pickIds(body: unknown): string[] {
  const b = body as {
    data?: { id?: string }[]
    models?: { id?: string; name?: string; slug?: string }[]
  }
  const list = b.data ?? b.models ?? []
  return list
    .map((m) => m.id ?? (m as { slug?: string }).slug ?? (m as { name?: string }).name ?? '')
    .map((id) => id.replace(/^models\//, ''))
    .filter(Boolean)
}

function candidates(
  protocol: Protocol,
  url: string,
): { url: string; headers: (k: string) => Record<string, string> }[] {
  switch (protocol) {
    case 'openai':
      return [
        {
          url: `${url}/models`,
          headers: (k) => ({ Authorization: `Bearer ${k}` }),
        },
      ]
    case 'anthropic': {
      const h = (k: string) => ({
        'x-api-key': k,
        Authorization: `Bearer ${k}`,
        'anthropic-version': '2023-06-01',
      })
      // 「/anthropic」这类兼容子路径，原生列表常在去掉后缀的 OpenAI 口上
      const root = url.replace(/\/(anthropic|claude|claudecode|api\/anthropic)$/i, '')
      const list = [{ url: `${url}/v1/models`, headers: h }]
      if (root !== url) list.push({ url: `${root}/v1/models`, headers: h })
      return list
    }
    case 'gemini':
      return [
        {
          url: `${url}/v1beta/models`,
          headers: (k) => ({ 'x-goog-api-key': k }),
        },
      ]
  }
}

export async function fetchModels(config: Config, apiKey: string): Promise<{ protocol: Protocol; models: string[] }> {
  const order = [config.preferred, ...(Object.keys(config.endpoints) as Protocol[])].filter(
    (p, i, a) => config.endpoints[p] && a.indexOf(p) === i,
  )
  const errors: string[] = []
  for (const protocol of order) {
    for (const c of candidates(protocol, config.endpoints[protocol]!)) {
      try {
        const ids = pickIds(
          await getJson(c.url, {
            ...c.headers(apiKey),
            ...(config.headers ?? {}),
          }),
        )
        if (ids.length) return { protocol, models: [...new Set(ids)].sort() }
      } catch (e) {
        errors.push(`${c.url} → ${errText(e)}`)
      }
    }
  }
  throw new Error(`拉不到模型列表，可以手动填模型名。\n${errors.join('\n')}`)
}

export async function testProvider(config: Config, apiKey: string, model: string): Promise<ProbeResult[]> {
  const protocols = Object.keys(config.endpoints) as Protocol[]
  return Promise.all(
    protocols.map(async (protocol): Promise<ProbeResult> => {
      const started = Date.now()
      try {
        const llm = createChatModel(config, apiKey, model, protocol, {
          maxTokens: 16,
        })
        await llm.invoke([new HumanMessage('ping，回一个字')], {
          signal: AbortSignal.timeout(TIMEOUT * 2),
        })
        return { protocol, ok: true, ms: Date.now() - started }
      } catch (e) {
        return {
          protocol,
          ok: false,
          ms: Date.now() - started,
          error: errText(e).slice(0, 300),
        }
      }
    }),
  )
}
