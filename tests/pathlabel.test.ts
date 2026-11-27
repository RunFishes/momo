import { expect, test } from 'bun:test'
import { pathLabel } from '../src/renderer/src/lib/tree'

test('卡片上的名字：章名只是「第N章」时只写一次，起了章名的照写', () => {
  expect(pathLabel('正文/第01卷/0004-第4章.md')).toBe('第4章')
  expect(pathLabel('正文/第01卷/0004-第四章.md')).toBe('第4章')
  expect(pathLabel('正文/第01卷/0004.md')).toBe('第4章')
  expect(pathLabel('正文/第01卷/0004-夜探码头.md')).toBe('第4章 夜探码头')
  // 名字里带着「第N章」但不止这些的，照写
  expect(pathLabel('正文/第01卷/0004-第4章的秘密.md')).toBe('第4章 第4章的秘密')
  expect(pathLabel('大纲/章纲/0004.md')).toBe('第4章章纲')
  expect(pathLabel('大纲/卷纲/第01卷.md')).toBe('第01卷卷纲')
})
