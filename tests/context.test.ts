import { expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as c from '../src/main/content'
import { authorActions, systemPrompt, WHEN_STUCK } from '../src/main/agent/context'

test('主助手的系统提示一开头就写明：卡住了停下来问作者，以及作者在界面上能点什么', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-context-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b', name: '书', createdAt: 1, updatedAt: 1 }))
  const book = c.migrateBook({ id: 'b', name: '书', dir, createdAt: 1, updatedAt: 1 })
  const lines = systemPrompt(book, false, false).split('\n')
  expect(lines.slice(0, 3)).toContain(WHEN_STUCK)
  expect(lines[3]).toStartWith('作者在界面上能做、你做不了的')
  // 能交给写手时提醒它新章节不用等作者建；没有工具时不提工具名
  expect(authorActions(true)).toContain('直接 write_chapter')
  expect(authorActions(false)).not.toContain('write_chapter')
  expect(authorActions(false)).toContain('左边卷名旁的 +')
})
