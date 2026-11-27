// 用量：一次模型调用花了多少 token，其中多少命中了缓存。
//
// 主助手、写手、记账员、章纲编辑、审稿员、修稿都用这一份：以前子角色各算各的，只加输入输出，
// 命中缓存的数丢了，会话里那一行和日志里看不出子角色省了多少（11-07 翻日志：主助手的输入 87% 命中缓存）。
import type { Usage } from '@shared/types'

interface WithUsage {
  usage_metadata?: { input_tokens: number; output_tokens: number; input_token_details?: { cache_read?: number } }
  response_metadata?: Record<string, unknown>
}

/** 一条回复（或流里带用量的那一块）的用量：LangChain 统一好的字段优先，DeepSeek 自己的 prompt_cache_hit_tokens 兜底 */
export function usageOf(c: WithUsage): Usage | undefined {
  const u = c.usage_metadata
  if (!u) return undefined
  const raw = ((c.response_metadata?.usage ?? {}) as { prompt_cache_hit_tokens?: number }) ?? {}
  const cacheRead = u.input_token_details?.cache_read ?? raw.prompt_cache_hit_tokens
  return { input: u.input_tokens, output: u.output_tokens, ...(cacheRead != null && { cacheRead }) }
}

/** 两份用量加起来；命中缓存的数哪边有就加哪边，两边都没报就不写 */
export function addUsage(prev: Usage | undefined, u: Usage | undefined): Usage | undefined {
  if (!u) return prev
  if (!prev) return u
  const cacheRead =
    u.cacheRead != null || prev.cacheRead != null ? (prev.cacheRead ?? 0) + (u.cacheRead ?? 0) : undefined
  return { input: prev.input + u.input, output: prev.output + u.output, ...(cacheRead != null && { cacheRead }) }
}
