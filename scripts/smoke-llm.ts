// 冒烟：起一个假的模型服务（OpenAI / Anthropic 两种流式格式），验证地址规范化、流式拼接、拉模型列表。
// 不花钱：bun scripts/smoke-llm.ts
import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { normalizeEndpoint } from '../src/main/llm/normalize'
import { createChatModel } from '../src/main/llm/models'
import { fetchModels } from '../src/main/llm/probe'
import { PRESETS } from '../src/main/llm/presets'

const sse = (events: string[]) => new Response(events.join(''), { headers: { 'content-type': 'text/event-stream' } })

const seen: string[] = []
let lastBody: Record<string, any> = {}
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url)
    seen.push(
      `${req.method} ${url.pathname} auth=${req.headers.get('authorization') ? 'bearer' : '-'} xkey=${req.headers.get('x-api-key') ? 'y' : '-'}`,
    )
    if (url.pathname === '/v1/models') return Response.json({ data: [{ id: 'fake-b' }, { id: 'fake-a' }] })
    if (url.pathname === '/v1/chat/completions') {
      lastBody = await req.json()
      const chunk = (delta: object, extra: object = {}) =>
        `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'fake', choices: [{ index: 0, delta, finish_reason: null }], ...extra })}\n\n`
      return sse([
        chunk({ role: 'assistant', content: '' }),
        chunk({ content: '你好，' }),
        chunk({ content: '道长。' }),
        `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'fake', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } })}\n\n`,
        'data: [DONE]\n\n',
      ])
    }
    if (url.pathname === '/v1/messages') {
      const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
      return sse([
        ev('message_start', {
          message: {
            id: 'm',
            type: 'message',
            role: 'assistant',
            model: 'fake',
            content: [],
            stop_reason: null,
            usage: { input_tokens: 7, output_tokens: 0 },
          },
        }),
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '贫道' } }),
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '在此。' } }),
        ev('content_block_stop', { index: 0 }),
        ev('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } }),
        ev('message_stop', {}),
      ])
    }
    return new Response('nope', { status: 404 })
  },
})
const root = `http://127.0.0.1:${server.port}`

const check = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  console.log(
    `${ok ? '✓' : '✗'} ${name}${ok ? '' : `\n   得到 ${JSON.stringify(got)}\n   想要 ${JSON.stringify(want)}`}`,
  )
  if (!ok) process.exitCode = 1
}

check('openai 补 /v1', normalizeEndpoint('openai', 'api.x.com/'), 'https://api.x.com/v1')
check(
  'openai 去 /chat/completions',
  normalizeEndpoint('openai', 'https://a.com/v1/chat/completions'),
  'https://a.com/v1',
)
check('openai 保留 /api/v3', normalizeEndpoint('openai', 'https://a.com/api/v3'), 'https://a.com/api/v3')
check('anthropic 去 /v1', normalizeEndpoint('anthropic', 'https://a.com/v1/'), 'https://a.com')
check('anthropic 去 /v1/messages', normalizeEndpoint('anthropic', 'https://a.com/v1/messages'), 'https://a.com')
check('本地地址补 http', normalizeEndpoint('openai', '127.0.0.1:11434'), 'http://127.0.0.1:11434/v1')
check('gemini 去 /v1beta', normalizeEndpoint('gemini', 'https://g.com/v1beta'), 'https://g.com')

const config = {
  id: 't',
  name: '假服务',
  kind: 'relay' as const,
  preferred: 'openai' as const,
  endpoints: { openai: `${root}/v1`, anthropic: root },
  models: [],
}

const collect = async (protocol: 'openai' | 'anthropic') => {
  const llm = createChatModel(config, 'sk-test', 'fake', protocol)
  let text = ''
  let usage: unknown
  for await (const c of await llm.stream([new HumanMessage('hi')])) {
    if (typeof c.content === 'string') text += c.content
    else for (const p of c.content as { type: string; text?: string }[]) if (p.type === 'text') text += p.text ?? ''
    if (c.usage_metadata) usage = { in: c.usage_metadata.input_tokens, out: c.usage_metadata.output_tokens }
  }
  return { text, usage }
}

check('OpenAI 流式拼接 + 用量', await collect('openai'), { text: '你好，道长。', usage: { in: 5, out: 3 } })
const a = await collect('anthropic')
check('Anthropic 流式拼接', a.text, '贫道在此。')
check('拉模型列表（排序）', await fetchModels(config, 'sk-test'), { protocol: 'openai', models: ['fake-a', 'fake-b'] })
// Command Code 预设：reasoning_effort 原样带上，长度用 max_tokens，system 不改成 developer
const cc = PRESETS.find((p) => p.id === 'commandcode')!
const ccConfig = { ...config, extraBody: cc.extraBody, endpoints: { openai: `${root}/v1` } }
const ccLlm = createChatModel(ccConfig, 'sk-test', 'deepseek/deepseek-v4-pro', 'openai', { maxTokens: 2000 })
for await (const _ of await ccLlm.stream([new SystemMessage('你是写手'), new HumanMessage('hi')])) void _
check(
  'Command Code 请求体',
  {
    model: lastBody.model,
    reasoning_effort: lastBody.reasoning_effort,
    max_tokens: lastBody.max_tokens,
    max_completion_tokens: lastBody.max_completion_tokens,
    roles: lastBody.messages.map((m: { role: string }) => m.role),
  },
  {
    model: 'deepseek/deepseek-v4-pro',
    reasoning_effort: 'low',
    max_tokens: 2000,
    max_completion_tokens: undefined,
    roles: ['system', 'user'],
  },
)
console.log('请求记录：\n  ' + seen.join('\n  '))
server.stop()
