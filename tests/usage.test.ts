import { expect, test } from 'bun:test'
import { AIMessage } from '@langchain/core/messages'
import { addUsage, usageOf } from '../src/main/agent/usage'
import { runWriter, type DelegateEnv } from '../src/main/agent/delegate'
import { mkdtempSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as c from '../src/main/content'
import { ScriptedModel } from './scripted-model'

test('用量：LangChain 统一的 cache_read 优先，DeepSeek 自己的 prompt_cache_hit_tokens 兜底；没报就不写', () => {
  expect(
    usageOf({ usage_metadata: { input_tokens: 100, output_tokens: 10, input_token_details: { cache_read: 80 } } }),
  ).toEqual({
    input: 100,
    output: 10,
    cacheRead: 80,
  })
  expect(
    usageOf({
      usage_metadata: { input_tokens: 100, output_tokens: 10 },
      response_metadata: { usage: { prompt_cache_hit_tokens: 64 } },
    }),
  ).toEqual({ input: 100, output: 10, cacheRead: 64 })
  expect(usageOf({ usage_metadata: { input_tokens: 100, output_tokens: 10 } })).toEqual({ input: 100, output: 10 })
  expect(usageOf({})).toBeUndefined()
})

test('加起来：命中缓存的数哪边有就加哪边，两边都没报就不写', () => {
  expect(addUsage(undefined, { input: 1, output: 2 })).toEqual({ input: 1, output: 2 })
  expect(addUsage({ input: 1, output: 2 }, undefined)).toEqual({ input: 1, output: 2 })
  expect(addUsage({ input: 10, output: 2, cacheRead: 8 }, { input: 5, output: 1 })).toEqual({
    input: 15,
    output: 3,
    cacheRead: 8,
  })
  expect(addUsage({ input: 10, output: 2 }, { input: 5, output: 1, cacheRead: 4 })).toEqual({
    input: 15,
    output: 3,
    cacheRead: 4,
  })
  expect(addUsage({ input: 10, output: 2 }, { input: 5, output: 1 })).toEqual({ input: 15, output: 3 })
})

test('写手的用量带上命中缓存的数（以前子角色只记输入输出）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'usage-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  const book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  appendFileSync(join(book.dir, c.createChapter(book, '第01卷', '头天')), '\n祝余进了工地。\n')
  writeFileSync(join(book.dir, c.createOutline(book, 1)), '---\nchapter: 1\n---\n## 这章推到哪\n- 进工地\n')
  const reply = new AIMessage({ content: '祝余扛了一下午水泥。' })
  reply.usage_metadata = {
    input_tokens: 5000,
    output_tokens: 300,
    total_tokens: 5300,
    input_token_details: { cache_read: 4096 },
  }
  const env: DelegateEnv = {
    book,
    llm: new ScriptedModel([reply]),
    protocol: 'openai',
    threadId: 't',
    onCard: () => undefined,
  }
  const r = await runWriter(env, 1)
  expect(r.usage).toEqual({ input: 5000, output: 300, cacheRead: 4096 })
})
