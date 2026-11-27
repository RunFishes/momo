import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ToolMessage } from '@langchain/core/messages'
import type { Book } from '../src/shared/types'
import * as c from '../src/main/content'
import type { DelegateEnv } from '../src/main/agent/delegate'
import { fixDraft } from '../src/main/agent/fixer'
import { runReviewer } from '../src/main/agent/reviewer'
import { isOldReview, makeReadTools, OLD_REVIEW_NOTE } from '../src/main/agent/tools'
import { ScriptedModel, callTools, say } from './scripted-model'

// 审稿员、修稿看不到「材料」里以前的审稿报告（11-08 真跑：搜到旧报告就照抄）；材料里别的照样能看

let book: Book
const REPORT = '材料/逻辑审稿-第1到10章-1107.md'
const put = (rel: string, text: string) => writeFileSync(join(book.dir, rel), text)

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'old-review-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  appendFileSync(join(book.dir, c.createChapter(book, '第01卷', '雨夜')), '\n苏念卡里还剩不到三百块。债主走了。\n')
  mkdirSync(join(book.dir, '材料'), { recursive: true })
  put(REPORT, '# 逻辑审稿\n- 苏念卡里还剩不到三百块：钱对不上\n')
  put('材料/行业笔记.md', '# 行业笔记\n- 苏念卡里还剩不到三百块的时候，银行不会放贷\n')
})

const env = (llm: ScriptedModel): DelegateEnv => ({
  book,
  llm,
  protocol: 'openai',
  threadId: 't',
  onCard: () => undefined,
})

const runner = (tools: ReturnType<typeof makeReadTools>) => (name: string, args: object) =>
  tools
    .find((t) => t.name === name)!
    .invoke(args)
    .then(String)

test('以前的审稿报告：材料/ 下文件名带审稿、审查、review 的才算', () => {
  expect(isOldReview(REPORT)).toBe(true)
  expect(isOldReview('材料/审稿报告-第1到10章.md')).toBe(true)
  expect(isOldReview('材料/第3章审查意见.md')).toBe(true)
  expect(isOldReview('材料/Review-ch1.md')).toBe(true)
  expect(isOldReview('材料/行业笔记.md')).toBe(false)
  expect(isOldReview('正文/第01卷/0001-审稿.md')).toBe(false)
})

test('藏起旧报告：目录不列、读不到、搜不到；材料里别的照样能读能搜', async () => {
  const run = runner(makeReadTools(book, undefined, { hide: isOldReview, hideNote: OLD_REVIEW_NOTE }))
  const list = await run('list_files', {})
  expect(list).toContain('材料/行业笔记.md')
  expect(list).not.toContain('逻辑审稿')
  const dir = await run('list_files', { dir: '材料' })
  expect(dir).toContain('材料/行业笔记.md')
  expect(dir).not.toContain('逻辑审稿')
  expect(await run('read_file', { path: REPORT })).toBe(OLD_REVIEW_NOTE)
  expect(await run('read_file', { path: '材料/行业笔记.md' })).toContain('银行不会放贷')
  const found = await run('search', { query: '苏念卡里还剩不到三百块' })
  expect(found).toContain('材料/行业笔记.md')
  expect(found).toContain('0001')
  expect(found).not.toContain('逻辑审稿')
})

test('路径绕一下也读不到', async () => {
  const run = runner(makeReadTools(book, undefined, { hide: isOldReview, hideNote: OLD_REVIEW_NOTE }))
  // 「/材料/…」这种绝对路径本来就被 safePath 拒掉，不用这里管
  for (const path of [`./${REPORT}`, `材料/../${REPORT}`, `材料//逻辑审稿-第1到10章-1107.md`])
    expect(await run('read_file', { path })).toBe(OLD_REVIEW_NOTE)
})

test('删进回收站的旧报告：回收站那栏不列，读回收站里的也读不到', async () => {
  const name = c.trashDoc(book, REPORT)!
  c.trashDoc(book, '材料/行业笔记.md')
  const run = runner(makeReadTools(book, undefined, { hide: isOldReview, hideNote: OLD_REVIEW_NOTE }))
  const list = await run('list_files', {})
  expect(list).toContain('原来是 材料/行业笔记.md')
  expect(list).not.toContain('逻辑审稿')
  expect(await run('read_file', { path: `回收站/${name}` })).toBe(OLD_REVIEW_NOTE)
})

test('不藏的时候照旧都看得到（主助手、写手、记账员用的就是这个）', async () => {
  const run = runner(makeReadTools(book))
  expect(await run('list_files', { dir: '材料' })).toContain('逻辑审稿')
  expect(await run('read_file', { path: REPORT })).toContain('钱对不上')
  expect(await run('search', { query: '苏念卡里还剩不到三百块' })).toContain('逻辑审稿')
})

test('审稿员去读旧报告，回给它的是「自己审」那句', async () => {
  const llm = new ScriptedModel([callTools({ name: 'read_file', args: { path: REPORT } }), say('没发现问题。')])
  await runReviewer(env(llm), 1)
  const back = llm.calls[1].filter((m) => m instanceof ToolMessage).map((m) => String(m.content))
  expect(back).toEqual([OLD_REVIEW_NOTE])
})

test('修稿去读旧报告，也读不到', async () => {
  const llm = new ScriptedModel([callTools({ name: 'read_file', args: { path: REPORT } }), say('没有要改的。')])
  await fixDraft(
    env(llm),
    1,
    '雨夜',
    '苏念卡里还剩不到三百块。',
    [
      {
        n: 1,
        issue: {
          severity: '较大',
          quotes: [{ chapter: 1, text: '苏念卡里还剩不到三百块' }],
          problem: '钱',
          suggestion: '改',
        },
      },
    ],
    null,
  )
  const back = llm.calls[1].filter((m) => m instanceof ToolMessage).map((m) => String(m.content))
  expect(back).toEqual([OLD_REVIEW_NOTE])
})
