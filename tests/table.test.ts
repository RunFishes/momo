import { expect, test } from 'bun:test'
import { parseTable, replaceTable } from '../src/shared/table'

const doc = `# 伏笔

前言一句。

| 线索 | 埋于 | 状态 |
|---|---|---|
| 白冷藏车 | 2 | 埋着 |
| 带\\|竖线 | 3 | |

后记。
`

test('读表', () => {
  const t = parseTable(doc)!
  expect(t.headers).toEqual(['线索', '埋于', '状态'])
  expect(t.rows).toEqual([
    ['白冷藏车', '2', '埋着'],
    ['带|竖线', '3', ''],
  ])
})

test('改表只动表格，前后文字不变', () => {
  const out = replaceTable(
    doc,
    ['线索', '埋于', '状态'],
    [
      ['白冷藏车', '2', '已揭'],
      ['新线', '5', '埋着'],
    ],
  )
  expect(out.startsWith('# 伏笔\n\n前言一句。\n\n')).toBe(true)
  expect(out.endsWith('\n\n后记。\n')).toBe(true)
  expect(parseTable(out)!.rows).toEqual([
    ['白冷藏车', '2', '已揭'],
    ['新线', '5', '埋着'],
  ])
})

test('没有表就追加', () => {
  expect(parseTable(replaceTable('# 空', ['a'], [['1']]))!.rows).toEqual([['1']])
})
