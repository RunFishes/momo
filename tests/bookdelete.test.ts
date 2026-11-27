import { expect, test } from 'bun:test'
import { deleteBookBlock, describeBookSize } from '../src/shared/bookdelete'

// 删一本书：要输对书名，正在生成的不给删；删之前说清楚这本书写了多少

test('输的书名一个字不差才给删；两头的空白不算；正在生成的输对了也不给删', () => {
  expect(deleteBookBlock('测试书', '', false)).toBe('输入书名才能删')
  expect(deleteBookBlock('测试书', '   ', false)).toBe('输入书名才能删')
  expect(deleteBookBlock('测试书', '测试', false)).toBe('输入的书名对不上')
  expect(deleteBookBlock('测试书', '测试书2', false)).toBe('输入的书名对不上')
  expect(deleteBookBlock('Test Book', 'test book', false)).toBe('输入的书名对不上')
  expect(deleteBookBlock('测试书', '测试书', false)).toBeUndefined()
  expect(deleteBookBlock('测试书', ' 测试书 ', false)).toBeUndefined()
  expect(deleteBookBlock('测试书', '测试书', true)).toBe('这本书正在生成，等它跑完或者点停止以后才能删')
  expect(deleteBookBlock('测试书', '', true)).toBe('这本书正在生成，等它跑完或者点停止以后才能删')
})

test('写了多少：有字的章才算写了；建了没写的另外说', () => {
  expect(describeBookSize({ chapters: 0, written: 0, chars: 0 })).toBe('正文还一章都没有')
  expect(describeBookSize({ chapters: 3, written: 0, chars: 0 })).toBe('正文建了 3 章，都还没写')
  expect(describeBookSize({ chapters: 5, written: 5, chars: 10601 })).toBe('已经写了 5 章，共 10601 字')
  expect(describeBookSize({ chapters: 7, written: 5, chars: 10601 })).toBe(
    '已经写了 5 章，共 10601 字（另有 2 章建了还没写）',
  )
})
