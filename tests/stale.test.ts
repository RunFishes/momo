import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Book } from '../src/shared/types'
import * as c from '../src/main/content'
import { runArchivist, type DelegateEnv } from '../src/main/agent/delegate'
import { isRecorded, needsRecords } from '../src/main/agent/ledger'
import { hashText } from '../src/main/hash'
import { makeReadTools } from '../src/main/agent/tools'
import { MAIN_DELEGATION } from '../src/main/agent/roles'
import { ScriptedModel, say } from './scripted-model'

let book: Book
const CH1 = '正文/第01卷/0001-头天上工.md'
const CH2 = '正文/第01卷/0002-夜里发作.md'
const BODY1 = '祝余进了工地，扛了一下午水泥。'

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'stale-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  appendFileSync(join(book.dir, c.createChapter(book, '第01卷', '头天上工')), `\n${BODY1}\n`)
  appendFileSync(join(book.dir, c.createChapter(book, '第01卷', '夜里发作')), '\n半夜，祝余疼醒了。\n')
})

const env = (): DelegateEnv => ({
  book,
  llm: new ScriptedModel([say('没有要改的。')]),
  protocol: 'openai',
  threadId: 't1',
  onCard: () => undefined,
})
const staleOf = () => c.allChapters(book).map((x) => [x.num, !!x.stale])
const setBody = (rel: string, body: string) => {
  const raw = readFileSync(join(book.dir, rel), 'utf8')
  writeFileSync(join(book.dir, rel), raw.replace(/\n\n[\s\S]*$/, `\n\n${body}\n`))
}

test('书架：只在记过账、现在的正文又和记账那一版对不上时标「改过」；没记过账的老章不标', async () => {
  expect(staleOf()).toEqual([
    [1, false],
    [2, false],
  ])
  await runArchivist(env(), 1)
  expect(staleOf()).toEqual([
    [1, false],
    [2, false],
  ])
  // 作者在编辑器里改了第 1 章：标出来；没记过账的第 2 章改了也不标
  setBody(CH1, `${BODY1}收工的时候，老秦递来一根烟。`)
  setBody(CH2, '半夜，祝余疼得睡不着。')
  expect(staleOf()).toEqual([
    [1, true],
    [2, false],
  ])
  expect(isRecorded(book, 1)).toBe(false)
  // 改回记账那一版就不标了；只改状态、标发布（frontmatter）不算改
  setBody(CH1, BODY1)
  c.setChapterStatus(book, CH1, '定稿')
  expect(staleOf()[0]).toEqual([1, false])
  // 重新记账以后也不标了
  setBody(CH1, `${BODY1}老秦没来。`)
  expect(staleOf()[0]).toEqual([1, true])
  await runArchivist(env(), 1)
  expect(staleOf()[0]).toEqual([1, false])
})

test('只改了标点、空白（一键排版、换段）不算改过：不标、交接也不再记；改了字才算。只记了 hash 的老标记只认 hash', async () => {
  await runArchivist(env(), 1)
  setBody(CH1, '祝余进了工地,扛了一下午水泥.\n\n')
  expect(staleOf()[0]).toEqual([1, false])
  expect(isRecorded(book, 1)).toBe(true)
  expect(needsRecords(book, 1)).toBe(false)
  setBody(CH1, '祝余进了工地,扛了一下午沙子.')
  expect(staleOf()[0]).toEqual([1, true])
  expect(needsRecords(book, 1)).toBe(true)
  // a71f632 记的老标记：没存那一版正文，比不出只是排版，照 hash 算改过
  writeFileSync(
    join(book.dir, '.studio/记账.json'),
    JSON.stringify({ 2: { hash: hashText('半夜，祝余疼醒了。'), at: 1 } }),
  )
  setBody(CH2, '半夜,祝余疼醒了.')
  expect(staleOf()[1]).toEqual([2, true])
})

test('list_files 的章节行带上「改过，资料没对」，主助手的提示里说了怎么用', async () => {
  await runArchivist(env(), 1)
  setBody(CH1, `${BODY1}老秦没来。`)
  const list = makeReadTools(book).find((t) => t.name === 'list_files')!
  const all = String(await list.invoke({}))
  expect(all).toContain(`${CH1}｜第1章 头天上工｜草稿｜`)
  expect(all).toMatch(/0001-头天上工\.md｜第1章 头天上工｜草稿｜\d+字｜改过，资料没对/)
  expect(all).not.toMatch(/0002-夜里发作\.md[^\n]*改过/)
  expect(String(await list.invoke({ dir: '正文/第01卷' }))).toMatch(/第1章 头天上工｜草稿｜\d+字｜改过，资料没对/)
  expect(MAIN_DELEGATION).toContain(
    'list_files 里标着「改过，资料没对」的章，是记账以后又改过、人物状态和伏笔还是按改之前记的：提醒作者一句，作者要重记就调 update_records',
  )
})
