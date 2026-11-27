import { expect, test } from 'bun:test'
import { ChatAnthropic } from '@langchain/anthropic'
import { ChatOpenAI } from '@langchain/openai'
import { createChatModel } from '../src/main/llm/models'
import { PRESETS } from '../src/main/llm/presets'
import { describeLog } from '../src/shared/runlog'
import {
  acceptedLevels,
  appliedThinking,
  levelLabel,
  mergeBody,
  presetThinking,
  thinkingBody,
  thinkingChoices,
  thinkingHint,
  thinkingOf,
} from '../src/shared/thinking'
import type { ProviderConfig, RunLogLine } from '../src/shared/types'

type Config = Omit<ProviderConfig, 'hasKey' | 'keyMasked'>
const provider = (p: Partial<Config>): Config => ({
  id: 'p',
  name: '测试',
  kind: 'relay',
  endpoints: { openai: 'https://relay.test/v1' },
  preferred: 'openai',
  models: [{ id: 'm', enabled: true }],
  ...p,
})

// 作者那家：拿「OpenAI 官方」模板建、地址改成了 Command Code
const commandcodeByOpenAiTemplate = provider({
  presetId: 'openai',
  kind: 'official',
  endpoints: { openai: 'https://api.commandcode.ai/provider/v1' },
})

test('按接口地址认服务商：OpenAI 模板建的、地址是 Command Code 的，按 Command Code 的档位', () => {
  expect(presetThinking(commandcodeByOpenAiTemplate, PRESETS)?.levels).toEqual([
    'low',
    'medium',
    'high',
    'xhigh',
    'max',
  ])
  // 地址认不出，看建它用的预设
  const moved = provider({ presetId: 'commandcode', endpoints: { openai: 'http://127.0.0.1:18778/v1' } })
  expect(presetThinking(moved, PRESETS)?.field).toBe('reasoning_effort')
  // 自定义的中转：没有预设档位，输入框底下不显示「思考」（作者可以自己在服务商设置里填）
  expect(presetThinking(provider({ presetId: 'custom' }), PRESETS)).toBeUndefined()
  expect(thinkingChoices(provider({ presetId: 'custom' }), PRESETS)).toEqual([])
})

test('作者在服务商设置里填过就按作者的；填成空的就是不调', () => {
  const own = {
    ...commandcodeByOpenAiTemplate,
    thinking: { field: 'reasoning_effort', levels: [' high ', 'max', 'high', ''] },
  }
  expect(thinkingOf(own, PRESETS)?.levels).toEqual([' high ', 'max', 'high', ''])
  expect(thinkingChoices(own, PRESETS)).toEqual(['high', 'max'])
  // 填乱了也照深浅排；不认得的排后面，保持原来的先后
  const messy = {
    ...commandcodeByOpenAiTemplate,
    thinking: { field: 'x', levels: ['turbo', 'high', 'none', 'lite', 'low'] },
  }
  expect(thinkingChoices(messy, PRESETS)).toEqual(['none', 'low', 'high', 'turbo', 'lite'])
  const off = { ...commandcodeByOpenAiTemplate, thinking: { field: 'reasoning_effort', levels: [] } }
  expect(thinkingChoices(off, PRESETS)).toEqual([])
  // 字段名空着也不调
  expect(thinkingChoices({ ...off, thinking: { field: ' ', levels: ['low'] } }, PRESETS)).toEqual([])
})

test('只传这家列了的值；Gemini 的请求体加不了参数，不传', () => {
  expect(appliedThinking(commandcodeByOpenAiTemplate, PRESETS, 'xhigh', 'openai')).toBe('xhigh')
  expect(appliedThinking(commandcodeByOpenAiTemplate, PRESETS, 'none', 'openai')).toBeUndefined()
  expect(appliedThinking(commandcodeByOpenAiTemplate, PRESETS, undefined, 'openai')).toBeUndefined()
  expect(appliedThinking(commandcodeByOpenAiTemplate, PRESETS, 'high', 'gemini')).toBeUndefined()
  const gemini = provider({ preferred: 'gemini', thinking: { field: 'reasoning_effort', levels: ['low'] } })
  expect(thinkingChoices(gemini, PRESETS)).toEqual([])
})

test('字段名带点的写成嵌套；和额外参数合起来，同名的盖掉、旁边的留着', () => {
  expect(thinkingBody('reasoning_effort', 'high')).toEqual({ reasoning_effort: 'high' })
  expect(thinkingBody('reasoning.effort', 'low')).toEqual({ reasoning: { effort: 'low' } })
  expect(thinkingBody('', 'low')).toEqual({})
  expect(mergeBody({ reasoning_effort: 'low', top_k: 5 }, { reasoning_effort: 'high' })).toEqual({
    reasoning_effort: 'high',
    top_k: 5,
  })
  expect(mergeBody({ reasoning: { exclude: true } }, { reasoning: { effort: 'low' } })).toEqual({
    reasoning: { exclude: true, effort: 'low' },
  })
})

test('建模型：选了档就写进请求体，盖过额外参数里的 low；没选就照额外参数', () => {
  const cc = { ...commandcodeByOpenAiTemplate, extraBody: { reasoning_effort: 'low', foo: 1 } }
  const high = createChatModel(cc, 'k', 'deepseek/deepseek-v4-pro', 'openai', { thinking: 'high' }) as ChatOpenAI
  expect(high.modelKwargs).toEqual({ reasoning_effort: 'high', foo: 1 })
  const plain = createChatModel(cc, 'k', 'deepseek/deepseek-v4-pro', 'openai') as ChatOpenAI
  expect(plain.modelKwargs).toEqual({ reasoning_effort: 'low', foo: 1 })
  // 这家没列的值不传
  const odd = createChatModel(cc, 'k', 'deepseek/deepseek-v4-pro', 'openai', { thinking: 'turbo' }) as ChatOpenAI
  expect(odd.modelKwargs).toEqual({ reasoning_effort: 'low', foo: 1 })
  // Anthropic 口：作者填了 output_config.effort 就按嵌套写
  const claude = provider({
    endpoints: { anthropic: 'https://relay.test' },
    preferred: 'anthropic',
    thinking: { field: 'output_config.effort', levels: ['low', 'high'] },
  })
  const a = createChatModel(claude, 'k', 'm', 'anthropic', { thinking: 'high' }) as ChatAnthropic
  expect(a.invocationKwargs).toEqual({ output_config: { effort: 'high' } })
})

test('报错里列的可选档摘出来：只认带引号的，至少两个', () => {
  expect(acceptedLevels(`400 Invalid reasoning_effort: expected one of "low"|"medium"|"high"|"xhigh"|"max"`)).toEqual([
    'low',
    'medium',
    'high',
    'xhigh',
    'max',
  ])
  expect(
    acceptedLevels(
      `400 Unsupported value: 'minimal' is not supported with the 'gpt-5.1' model. Supported values are: 'none', 'low', 'medium', and 'high'.`,
    ),
  ).toEqual(['minimal', 'none', 'low', 'medium', 'high'])
  // JSON 里转义过的引号也认
  expect(acceptedLevels(`{"message":"expected one of \\"low\\"|\\"high\\""}`)).toEqual(['low', 'high'])
  expect(acceptedLevels('there is none left, try a high level')).toEqual([])
})

test('出错时的提示：报错像是说思考参数才补，列出它认的几档（去掉选的那档）', () => {
  const err = `400 Invalid reasoning_effort: expected one of "low"|"medium"|"high"|"xhigh"|"max"`
  const hint = thinkingHint(err, 'reasoning_effort', 'none')!
  expect(hint).toContain('「不思考」（none）')
  expect(hint).toContain('报错里说它认：low、medium、high、xhigh、max')
  expect(hint).toContain('服务商设置的「思考深浅」')
  expect(thinkingHint('Upstream stream ended before terminal chunk', 'reasoning_effort', 'high')).toBeUndefined()
  expect(thinkingHint(`400 Unknown parameter: 'foo'`, 'reasoning_effort', 'high')).toBeUndefined()
  expect(levelLabel('xhigh')).toBe('很深')
  expect(levelLabel('turbo')).toBe('turbo')
})

test('日志的「开始」那行写上这一轮的思考档', () => {
  const line = { at: 1, ms: 0, req: 'r', ev: 'turn.start', model: 'm', provider: '测试', thinking: 'high', text: '写' }
  expect(describeLog(line as RunLogLine).text).toContain('思考：深（high）')
})
