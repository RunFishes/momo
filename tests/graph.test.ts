import { beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages'
import * as c from '../src/main/content'
import { BUDGET_FALLBACK, buildAgent, recursionLimitFor, textOf } from '../src/main/agent/graph'
import { makeReadTools } from '../src/main/agent/tools'
import type { Book } from '../src/shared/types'
import { ScriptedModel, callTools, say } from './scripted-model'

let book: Book
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-graph-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b', name: '书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b', name: '书', dir, createdAt: 1, updatedAt: 1 })
})

const run = async (llm: ScriptedModel, rounds = 12, onBudget?: () => void) => {
  const agent = buildAgent({
    llm,
    protocol: 'openai',
    system: '系统提示',
    tools: makeReadTools(book),
    maxToolRounds: rounds,
    onBudget,
  })
  const out = await agent.invoke(
    { messages: [new HumanMessage('写第一章')] },
    { recursionLimit: recursionLimitFor(rounds) },
  )
  return out.messages as BaseMessage[]
}
const toolReplies = (msgs: BaseMessage[]) => msgs.filter((m) => m instanceof ToolMessage).map((m) => String(m.content))

test('同一轮里一模一样的调用不再真跑，直接告诉它结果不会变；换了写法、结果一样的也标出来', async () => {
  const llm = new ScriptedModel([
    callTools({ name: 'list_files', args: { dir: '正文' } }),
    callTools({ name: 'list_files', args: { dir: '正文' } }),
    callTools({ name: 'list_files', args: { dir: '正文/' } }),
    say('第 1 章还没建。'),
  ])
  const [first, again, sameResult] = toolReplies(await run(llm))
  expect(first).not.toContain('调过')
  expect(again).toContain('这一轮已经用同样的参数调过 list_files 了')
  expect(sameResult).toContain('和这一轮前面某次 list_files 的结果一模一样')
})

test('工具次数用完：不让再调，让它说清卡在哪；提示不进对话，也不撞 LangGraph 的步数上限', async () => {
  let hit = 0
  const llm = new ScriptedModel([
    callTools({ name: 'read_file', args: { path: '正文/a.md' } }),
    callTools({ name: 'read_file', args: { path: '正文/b.md' } }),
    callTools({ name: 'read_file', args: { path: '正文/c.md' } }),
    say('第 1 章还没建，请在左边卷名旁点 + 建一下。'),
  ])
  const msgs = await run(llm, 3, () => hit++)
  expect(hit).toBe(1)
  expect(String(llm.calls[3].at(-1)!.content)).toContain('调工具的次数用完了')
  expect(String(msgs.at(-1)!.content)).toBe('第 1 章还没建，请在左边卷名旁点 + 建一下。')
  expect(msgs.some((m) => String(m.content).includes('程序提示'))).toBe(false)
})

test('收尾时它还是只想调工具：调用不跑，换成一句固定的话', async () => {
  const llm = new ScriptedModel([
    callTools({ name: 'read_file', args: { path: '正文/a.md' } }),
    callTools({ name: 'read_file', args: { path: '正文/b.md' } }),
  ])
  const msgs = await run(llm, 1)
  expect(toolReplies(msgs).length).toBe(1)
  expect(String(msgs.at(-1)!.content)).toBe(BUDGET_FALLBACK)
})

test('收尾那句话在流里只出一次（界面上不会重复两遍）', async () => {
  const llm = new ScriptedModel([
    callTools({ name: 'read_file', args: { path: '正文/a.md' } }),
    say('卡在第 1 章还没建。'),
  ])
  const agent = buildAgent({
    llm,
    protocol: 'openai',
    system: '系统提示',
    tools: makeReadTools(book),
    maxToolRounds: 1,
  })
  const stream = await agent.stream(
    { messages: [new HumanMessage('写第一章')] },
    { streamMode: 'messages', recursionLimit: recursionLimitFor(1) },
  )
  let said = ''
  for await (const [msg] of stream as AsyncIterable<[BaseMessage]>) if (msg._getType() === 'ai') said += textOf(msg)
  expect(said).toBe('卡在第 1 章还没建。')
})
