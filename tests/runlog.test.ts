import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as c from '../src/main/content'
import { detailFile, logDir, openRunLog, pruneLogs, readRunLog } from '../src/main/runlog'
import { describeLog } from '../src/shared/runlog'
import { runWriter } from '../src/main/agent/delegate'
import type { Book, RunLogLine } from '../src/shared/types'
import { ScriptedModel, say } from './scripted-model'

const newBook = (): Book => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-runlog-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b', name: '书', createdAt: 1, updatedAt: 1 }))
  return c.migrateBook({ id: 'b', name: '书', dir, createdAt: 1, updatedAt: 1 })
}

test('一轮的事一件一行记进当天的文件；按 requestId 读回来，别的轮不混进来', () => {
  const book = newBook()
  const a = openRunLog(book, 'req-a')
  const b = openRunLog(book, 'req-b')
  a.write('turn.start', { model: 'm1', text: '写第一章' })
  b.write('turn.start', { model: 'm2', text: '别的' })
  a.write('model', { n: 1, took: 1200, usage: { input: 100, output: 20 }, tools: ['write_chapter'], chars: 0 })
  a.write('turn.end', { usage: { input: 100, output: 20 }, tools: 1 })
  const lines = readRunLog(book, 'req-a', Date.now())
  expect(lines.map((l) => l.ev)).toEqual(['turn.start', 'model', 'turn.end'])
  expect(lines.every((l) => l.req === 'req-a' && typeof l.ms === 'number')).toBe(true)
  // 详细日志没开：不存完整内容
  a.detail('主助手', { system: '很长' })
  expect(existsSync(detailFile(book, 'req-a'))).toBe(false)
})

test('详细日志开着：发给模型的完整内容存进 详细/<requestId>.json', () => {
  const book = newBook()
  const log = openRunLog(book, 'req-x', true)
  log.detail('主助手', { system: '系统提示全文' })
  log.detail('写手', { brief: '写作包全文' })
  const saved = JSON.parse(readFileSync(detailFile(book, 'req-x'), 'utf8')) as { name: string; payload: unknown }[]
  expect(saved.map((d) => d.name)).toEqual(['主助手', '写手'])
  expect(JSON.stringify(saved)).toContain('写作包全文')
})

test('只留 30 天', () => {
  const book = newBook()
  mkdirSync(logDir(book), { recursive: true })
  writeFileSync(join(logDir(book), '2026-09-01.jsonl'), '')
  writeFileSync(join(logDir(book), '2026-11-01.jsonl'), '')
  pruneLogs(book, new Date('2026-11-05T12:00:00').getTime())
  expect(existsSync(join(logDir(book), '2026-09-01.jsonl'))).toBe(false)
  expect(existsSync(join(logDir(book), '2026-11-01.jsonl'))).toBe(true)
})

test('日志的一行 → 给人看的一句话', () => {
  const l = (ev: RunLogLine['ev'], more: Record<string, unknown>) =>
    describeLog({ at: 0, ms: 0, req: 'r', ev, ...more })
  expect(
    l('model', {
      n: 2,
      took: 3200,
      usage: { input: 9639, output: 120, cacheRead: 5760 },
      tools: ['list_files', 'write_chapter'],
    }),
  ).toEqual({
    label: '调模型 #2',
    text: '3.2s · 输入 9639（缓存 5760） · 输出 120 · 要调：看目录、交给写手',
  })
  expect(l('tool', { who: '记账员', name: 'read_file', result: '【设定/角色/祝余.md】…', took: 40 }).label).toBe(
    '记账员·读文件',
  )
  expect(
    l('tool', {
      name: 'write_chapter',
      args: '{"chapter":1,"title":"苏念被堵在巷子"}',
      result: '写手交稿了',
      took: 25000,
    }).text,
  ).toBe('章号：1，章名：苏念被堵在巷子 · → 写手交稿了 · 25.0s')
  expect(l('prompt', { systemChars: 3035, history: 28, userChars: 643, detailed: false }).text).toContain(
    '没开详细日志',
  )
  expect(l('writer.done', { chars: 2114, compressed: true, banned: ['嘴角勾起'], took: 24800 }).text).toBe(
    '2114 字（超了上限，压过一次） · 禁用词：嘴角勾起 · 24.8s',
  )
  expect(l('turn.end', { ms: 31000, tools: 3, error: '断网了' }).text).toBe('共 31.0s · 调了 3 次工具 · 出错：断网了')
})

test('写手的一次活：开写记了拿了什么、写作包多大，交稿记了多少字、用了多久', async () => {
  const book = newBook()
  const ch = c.createChapter(book, '第01卷', '头天上工')
  writeFileSync(join(book.dir, c.createOutline(book, 1)), '---\nchapter: 1\n---\n## 这章推到哪\n- 祝余进工地\n')
  const log = openRunLog(book, 'req-w')
  await runWriter(
    { book, llm: new ScriptedModel([say('祝余进了工地。')]), protocol: 'openai', threadId: 't', onCard: () => {}, log },
    1,
  )
  const [start, done] = readRunLog(book, 'req-w', Date.now())
  expect(start).toMatchObject({ ev: 'writer.start', chapter: 1, fresh: false, path: ch })
  expect(Number(start.briefChars)).toBeGreaterThan(0)
  expect(done).toMatchObject({ ev: 'writer.done', chars: 7, compressed: false })
  expect(String(done.proposal)).toHaveLength(36)
})
