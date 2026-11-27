// 常用服务商预设。中转站地址各家不同，用「自定义」自己填。

import type { ProviderPreset } from '@shared/types'

export const PRESETS: ProviderPreset[] = [
  {
    id: 'anthropic',
    name: 'Anthropic 官方',
    kind: 'official',
    endpoints: { anthropic: 'https://api.anthropic.com' },
    preferred: 'anthropic',
    defaultModels: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
  },
  {
    id: 'openai',
    name: 'OpenAI 官方',
    kind: 'official',
    endpoints: { openai: 'https://api.openai.com/v1' },
    preferred: 'openai',
    // 几个型号都认的那三档（gpt-5.1 起还有 none，新的还有 xhigh，作者自己加）；不会思考的模型选了会报错，换回「默认」就好
    thinking: { field: 'reasoning_effort', levels: ['low', 'medium', 'high'] },
  },
  {
    id: 'gemini',
    name: 'Google Gemini 官方',
    kind: 'official',
    endpoints: { gemini: 'https://generativelanguage.googleapis.com' },
    preferred: 'gemini',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    kind: 'official',
    endpoints: {
      openai: 'https://api.deepseek.com/v1',
      anthropic: 'https://api.deepseek.com/anthropic',
    },
    preferred: 'openai',
    defaultModels: ['deepseek-chat', 'deepseek-reasoner'],
    // models.dev 的目录里 DeepSeek 官方 v4 系列认这三档（magpie 也按这个）
    thinking: { field: 'reasoning_effort', levels: ['low', 'high', 'max'] },
  },
  {
    id: 'commandcode',
    name: 'Command Code（DeepSeek）',
    kind: 'relay',
    endpoints: { openai: 'https://api.commandcode.ai/provider/v1' },
    preferred: 'openai',
    defaultModels: ['deepseek/deepseek-v4-pro', 'deepseek/deepseek-v4.1-flash'],
    // 思考深浅用 reasoning_effort，忽略 thinking: disabled。认 low/medium/high/xhigh/max，不认 none
    // （magpie 记下的报错：expected one of "low"|"medium"|"high"|"xhigh"|"max"）。
    // 不写的话 deepseek-v4-pro 默认想得很深（实测一次 8000 token 全花在思考上还没出字），所以额外参数先给 low；
    // 输入框底下「思考」选了哪档就按哪档，选「默认」才用这里的
    extraBody: { reasoning_effort: 'low' },
    thinking: { field: 'reasoning_effort', levels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    note: '思考深浅在输入框底下的「思考」里选，能选哪几档在下面「思考深浅」里改；选「默认」时按额外参数里的 reasoning_effort（low）。不认 developer 角色、长度上限用 max_tokens，这两点已自动处理。',
  },
  {
    id: 'moonshot',
    name: 'Kimi（月之暗面）',
    kind: 'official',
    endpoints: {
      openai: 'https://api.moonshot.cn/v1',
      anthropic: 'https://api.moonshot.cn/anthropic',
    },
    preferred: 'openai',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    kind: 'relay',
    endpoints: { openai: 'https://openrouter.ai/api/v1' },
    preferred: 'openai',
    // OpenRouter 统一用 reasoning.effort，再由它转成各家的说法
    thinking: { field: 'reasoning.effort', levels: ['low', 'medium', 'high'] },
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    kind: 'relay',
    endpoints: { openai: 'https://api.siliconflow.cn/v1' },
    preferred: 'openai',
  },
  {
    id: 'ollama',
    name: 'Ollama（本地）',
    kind: 'local',
    endpoints: { openai: 'http://127.0.0.1:11434/v1' },
    preferred: 'openai',
  },
  {
    id: 'custom',
    name: '自定义 / 中转站',
    kind: 'relay',
    endpoints: {},
    preferred: 'openai',
  },
]
