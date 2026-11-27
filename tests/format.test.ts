import { expect, test } from 'bun:test'
import { formatBody } from '../src/shared/format'

test('半角标点、省略号、引号、空行', () => {
  const raw = '　　他说,"走吧."\n她没动...\n\n\n\n老秦问:真的?!!!\n'
  expect(formatBody(raw)).toBe('他说，“走吧。”\n\n她没动……\n\n老秦问：真的？！！\n')
})

test('英文和数字不动', () => {
  expect(formatBody('他看了眼 iPhone 15, 3.5 寸屏。')).toBe('他看了眼 iPhone 15, 3.5 寸屏。')
})

test('已经规范的文本不变', () => {
  const ok = '六点半开饭，祝余落在最后头。\n\n“吃。”他说。'
  expect(formatBody(ok)).toBe(ok)
})
