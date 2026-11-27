import { beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as c from '../src/main/content'
import { makeReadTools } from '../src/main/agent/tools'
import type { Book } from '../src/shared/types'

let book: Book
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-tools-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b', name: '书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b', name: '书', dir, createdAt: 1, updatedAt: 1 })
})
const list = (dir?: string) =>
  makeReadTools(book)
    .find((t) => t.name === 'list_files')!
    .invoke(dir ? { dir } : {}) as Promise<string>

test('list_files：空卷写明还没有章节；章纲写了、章节还没建的也列出来', async () => {
  c.createOutline(book, 1)
  const all = await list()
  expect(all).toMatch(/（第01卷）：还没有章节/)
  expect(all).toContain('大纲/章纲/0001.md｜第1章的章纲，这章还没建')
  c.createChapter(book, '第01卷', '头天上工')
  expect(await list()).not.toContain('这章还没建')
})

test('list_files 给了目录：只列这个目录下的，空的直说', async () => {
  expect(await list('正文/第01卷')).toBe('正文/第01卷 下面还没有章节')
  c.createOutline(book, 1)
  expect(await list('大纲/章纲')).toBe('大纲/章纲 下面 1 个文件：\n  大纲/章纲/0001.md')
  const ch = c.createChapter(book, '第01卷', '头天上工')
  expect(await list('正文/第01卷/')).toBe(`正文/第01卷 下面 1 个文件：\n  ${ch}｜第1章 头天上工｜草稿｜0字`)
  expect(await list('正文/第09卷')).toContain('没有 正文/第09卷 这个目录')
})
