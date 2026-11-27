// 思考深浅：这家服务商能选哪几档、请求体里怎么写、报错时怎么提示。主进程拼请求、界面列档位都用这里。纯函数。
//
// 学 magpie：档位因家因模型而异，不写死。认得出的服务商由预设先填好，作者在服务商设置里能改；
// 填了这家不认的，调用会报错，报错里一般列着它认哪几档（Command Code：expected one of "low"|"medium"|…），摘出来告诉作者。

import { PROTOCOLS, type ProviderConfig, type ProviderPreset, type Protocol, type ThinkingConfig } from './types'

/** 常见的值叫什么；不认得的值原样显示 */
const LABEL: Record<string, string> = {
  none: '不思考',
  off: '不思考',
  minimal: '最浅',
  low: '浅',
  medium: '中',
  high: '深',
  xhigh: '很深',
  max: '最深',
}

export const levelLabel = (value: string): string => LABEL[value.toLowerCase()] ?? value

type Config = Pick<ProviderConfig, 'presetId' | 'endpoints' | 'preferred' | 'thinking'>

const hostOf = (url?: string): string => {
  if (!url) return ''
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

/**
 * 预设替这家填的档位。先按接口地址认：拿「OpenAI 官方」模板建、地址改成 Command Code 的，按 Command Code 算；
 * 地址认不出，再看建它时用的哪个预设。
 */
export function presetThinking(config: Config, presets: ProviderPreset[]): ThinkingConfig | undefined {
  const sameHost = (p: ProviderPreset) =>
    PROTOCOLS.some((proto) => {
      const host = hostOf(config.endpoints[proto])
      return !!host && host === hostOf(p.endpoints[proto])
    })
  return (
    presets.find((p) => p.thinking && sameHost(p))?.thinking ?? presets.find((p) => p.id === config.presetId)?.thinking
  )
}

/** 这家现在的设置：作者填过就按作者的（填成空的也算），没填过按预设 */
export function thinkingOf(config: Config, presets: ProviderPreset[]): ThinkingConfig | undefined {
  return config.thinking ?? presetThinking(config, presets)
}

/** 认得的值从浅到深的次序；不认得的排在后面，彼此保持作者填的顺序（学 magpie 的 ByStrength） */
const RANK = ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const rankOf = (v: string) => {
  const i = RANK.indexOf(v.toLowerCase())
  return i < 0 ? RANK.length : i
}

/** 输入框底下「思考」能选的值，从浅到深（作者填乱了也照深浅排）。Gemini 的请求体加不了额外参数，不给选 */
export function thinkingChoices(config: Config, presets: ProviderPreset[]): string[] {
  const t = thinkingOf(config, presets)
  if (!t?.field.trim() || config.preferred === 'gemini') return []
  return [...new Set(t.levels.map((l) => l.trim()).filter(Boolean))].sort((a, b) => rankOf(a) - rankOf(b))
}

/** 这一次真用上的值：这家没列这个值、走的是 Gemini，就不传（按服务商自己的默认） */
export function appliedThinking(
  config: Config,
  presets: ProviderPreset[],
  value: string | undefined,
  protocol: Protocol,
): string | undefined {
  return value && protocol !== 'gemini' && thinkingChoices(config, presets).includes(value) ? value : undefined
}

/** 字段名 + 值 → 请求体里的一段：reasoning_effort → { reasoning_effort: v }，reasoning.effort → { reasoning: { effort: v } } */
export function thinkingBody(field: string, value: string): Record<string, unknown> {
  const keys = field
    .split('.')
    .map((k) => k.trim())
    .filter(Boolean)
  if (!keys.length) return {}
  return keys.reduceRight<unknown>((inner, key) => ({ [key]: inner }), value) as Record<string, unknown>
}

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** 两段请求参数合起来，后面的盖前面的；嵌套的对象逐层合（额外参数里 reasoning 下的别的设置留着） */
export function mergeBody(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(over)) out[k] = isPlain(v) && isPlain(out[k]) ? mergeBody(out[k], v) : v
  return out
}

/**
 * 报错里列出来的可选档位，如 Command Code 的 expected one of "low"|"medium"|"high"|"xhigh"|"max"、
 * OpenAI 的 Supported values are: 'none', 'low', 'medium', and 'high'。只认带引号的（句子里的 none 不算），
 * 至少两个才算一张单子。
 */
export function acceptedLevels(error: string): string[] {
  const found: string[] = []
  for (const m of error.matchAll(/\\?["'`](none|off|minimal|low|medium|high|xhigh|max)\\?["'`]/gi)) {
    const v = m[1].toLowerCase()
    if (!found.includes(v)) found.push(v)
  }
  return found.length >= 2 ? found : []
}

/** 选了思考档、调用出错，而且报错像是说这个参数的：补一句怎么办；不像就不补 */
export function thinkingHint(error: string, field: string, value: string): string | undefined {
  const about = new RegExp(`reasoning|effort|thinking|${escapeRe(field)}|["'\`]${escapeRe(value)}["'\`]`, 'i')
  if (!about.test(error)) return undefined
  const ok = acceptedLevels(error).filter((l) => l !== value.toLowerCase())
  return [
    `这一轮「思考」选的是「${levelLabel(value)}」（${value}），这家或这个模型可能不认这一档`,
    ok.length ? `报错里说它认：${ok.join('、')}` : '',
    '换一档、选「默认」，或者去服务商设置的「思考深浅」里改能选的档。',
  ]
    .filter(Boolean)
    .join('；')
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
