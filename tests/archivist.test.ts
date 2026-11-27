import { beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Book } from '../src/shared/types'
import * as c from '../src/main/content'
import { archivistSystem } from '../src/main/agent/roles'

let book: Book

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'archivist-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
})

test('记账员的系统提示：表格加行接在最后一行（空表接在分隔线）后面，别拿表头当 find', () => {
  const sys = archivistSystem(book)
  expect(sys).toContain(
    'find 用表里现在的最后一行（表还空着就用分隔线 |---|---|…| 那一行），replace 写成那一行、换行、再接新行',
  )
  expect(sys).toContain('别拿表头当 find：新行会插到表头和分隔线中间')
  expect(sys).toContain('每行的格数和表头一样')
  expect(sys).toContain('格子里的竖线写成 \\|')
  // 和程序的硬卡一致：作废改状态，不删行
  expect(sys).toContain('作废的伏笔把状态改成「作废」，别删行')
})

test('记账员的系统提示：设定卡正文里的旧事实也要改掉，不能只追加当前状态，并说清为什么', () => {
  const sys = archivistSystem(book)
  expect(sys).toContain(
    '设定卡正文里写的事实（住在哪、欠多少钱、做什么工作、和谁什么关系……）被这章改了的，那一句也要改成现在的样子',
  )
  expect(sys).toContain('不能只在「## 当前状态」里追加一行')
  expect(sys).toContain('写手每章都看设定卡，旧事实会把它带偏')
  // 原来的规矩还在
  expect(sys).toContain('在「## 当前状态」里追加一行「- 第 N 章后：……」')
})
