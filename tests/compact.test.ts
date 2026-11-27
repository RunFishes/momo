import { expect, test } from 'bun:test'
import { HumanMessage } from '@langchain/core/messages'
import {
  historySize,
  historyWithSummary,
  KEEP,
  planCompaction,
  summarize,
  summaryInput,
  toHistory,
  TRIGGER,
} from '../src/main/agent/compact'
import type { StoredMessage, ThreadSummary } from '../src/shared/types'
import { ScriptedModel, say } from './scripted-model'

/** n 轮一问一答，每条 len 字 */
const chat = (n: number, len = 2000): StoredMessage[] =>
  Array.from({ length: n * 2 }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 ? 'assistant' : 'user',
    text: `${i % 2 ? '助手' : '作者'}第${Math.floor(i / 2) + 1}轮`.padEnd(len, '字'),
    at: i,
  }))

test('不长就不压；长了压到某一轮作者说话的地方，最近的原话留着', () => {
  expect(planCompaction(chat(5))).toBeNull()
  const msgs = chat(12) // 48000 字
  expect(historySize(msgs)).toBeGreaterThan(TRIGGER)
  const plan = planCompaction(msgs)!
  expect(msgs[plan.upTo].role).toBe('user')
  const kept = msgs.slice(plan.upTo)
  expect(kept.length).toBeGreaterThanOrEqual(2)
  expect(historySize(kept)).toBeLessThanOrEqual(KEEP)
})

test('已经压过：从上次压到的地方算起，加上纪要本身的长度', () => {
  const msgs = chat(12)
  const summary: ThreadSummary = { text: '纪要'.repeat(500), upTo: 16, at: 1 }
  expect(historySize(msgs, summary)).toBe(1000 + 8 * 2000)
  expect(planCompaction(msgs, summary)).toBeNull()
  const more = chat(20)
  const plan = planCompaction(more, summary)!
  expect(plan.upTo).toBeGreaterThan(16)
})

test('发给模型的历史：纪要并进后面第一条作者的话里，不造假的助手回复', () => {
  const msgs = chat(12)
  const summary: ThreadSummary = { text: '## 定下来的事\n男主叫顾承渊', upTo: 20, at: 1 }
  const out = historyWithSummary(msgs, summary)
  expect(out.length).toBe(4)
  expect(out[0]).toBeInstanceOf(HumanMessage)
  expect(String(out[0].content)).toStartWith(
    '<对话纪要 说明="这段对话前面 20 条已经压缩成这份纪要；要看原话，用 read_threads 读这段对话">\n## 定下来的事\n男主叫顾承渊',
  )
  expect(String(out[0].content)).toContain('作者第11轮')
  expect(historyWithSummary(msgs)).toEqual(toHistory(msgs))
})

test('给写纪要的模型看的：上一份纪要 + 这次要压的那几条（太长的截断，带上提了什么）', () => {
  const msgs: StoredMessage[] = [
    { id: 'a', role: 'user', text: '男主就叫顾承渊', at: 1 },
    {
      id: 'b',
      role: 'assistant',
      text: '好',
      at: 2,
      proposals: [{ id: 'p', path: '设定/角色/顾承渊.md', kind: 'new', count: 1, rationale: '男主卡' }],
    },
    { id: 'c', role: 'user', text: '贴一大段'.repeat(1000), at: 3 },
    { id: 'd', role: 'assistant', text: '收到', at: 4 },
  ]
  const input = summaryInput(msgs, 4, { text: '旧纪要', upTo: 0, at: 0 })
  expect(input).toStartWith('<之前的纪要>\n旧纪要\n</之前的纪要>')
  expect(input).toContain('【作者】男主就叫顾承渊')
  expect(input).toContain('【助手】好\n（提了：新建 设定/角色/顾承渊.md）')
  expect(input).toContain('…（后面还有 1000 字，略）')
  expect(input).toEndWith('把之前的纪要和这段对话合成一份新的纪要。')
})

test('写纪要：一次调用，去掉多套的代码块', async () => {
  const llm = new ScriptedModel([say('```markdown\n## 定下来的事\n男主叫顾承渊\n```')])
  const r = await summarize(llm, chat(3), 4)
  expect(r.text).toBe('## 定下来的事\n男主叫顾承渊')
  expect(String(llm.calls[0][0].content)).toContain('对话做纪要')
})
