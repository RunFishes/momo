import { expect, test } from 'bun:test'
import { hasContent, openForeshadows, parseStates, sectionOf, stateBefore, stripHints } from '../src/shared/state'

const card = `---
name: 祝余
---
## 想要
活过这个月

## 当前状态
（一行一条：- 第 N 章后：……）
- 第 12 章后：左臂废了；和师门决裂
- 第 30 章后：左臂接回；知道了师父的真实身份
- 第 5 章后：刚进工地
`

test('当前状态：只取 N 小于本章的最新一条，看不到后面的剧透', () => {
  expect(parseStates(card).map((s) => s.after)).toEqual([12, 30, 5])
  expect(stateBefore(card, 5)).toBeNull()
  expect(stateBefore(card, 6)?.text).toBe('刚进工地')
  expect(stateBefore(card, 13)?.text).toBe('左臂废了；和师门决裂')
  expect(stateBefore(card, 12)?.text).toBe('刚进工地')
  expect(stateBefore(card, 99)?.after).toBe(30)
  expect(stateBefore('## 想要\n活着\n', 3)).toBeNull()
})

test('取一节：按标题开头匹配，到下一个二级标题为止，去掉模板提示', () => {
  const outline =
    '## 这章推到哪\n- 祝余进工地\n\n## 读者这时最想知道什么（可空）\n（可空）\n- 老秦为什么不怕\n## 伏笔\n'
  expect(sectionOf(outline, '这章推到哪')).toBe('- 祝余进工地')
  expect(sectionOf(outline, '读者这时最想知道什么')).toBe('- 老秦为什么不怕')
  expect(sectionOf(outline, '伏笔')).toBe('')
  expect(sectionOf(outline, '没有这节')).toBeNull()
  expect(stripHints('（提示）\n正文\n\n\n\n再一行')).toBe('正文\n\n再一行')
})

test('空模板不算有内容', () => {
  expect(hasContent('---\nchapter: 1\n---\n## 这章推到哪\n\n## 停在哪\n')).toBe(false)
  expect(hasContent('## 底线\n- 必守：\n- 可模糊：\n## 节拍\n（一行一件事）\n1. \n')).toBe(false)
  expect(hasContent('## 这章推到哪\n- 祝余进工地\n')).toBe(true)
})

test('伏笔表：实揭空着、状态不是已揭的才算没兑现', () => {
  const md = `# 伏笔

| 线索 | 埋于 | 计划揭于 | 实揭 | 状态 |
|---|---|---|---|---|
| 老秦的旧伤 | 第3章 | 第20章 |  | 埋着 |
| 残图另一半 | 第5章 | 第40章 | 第18章 | 已揭 |
| 师父的信 | 第8章 |  |  | 已揭 |
| 工地夜里的声音 | 第2章 | 第10章 |  |  |
`
  expect(openForeshadows(md).map((f) => f.clue)).toEqual(['老秦的旧伤', '工地夜里的声音'])
  expect(openForeshadows(md)[0]).toEqual({
    clue: '老秦的旧伤',
    plantedAt: '第3章',
    planAt: '第20章',
    revealedAt: '',
    status: '埋着',
  })
  expect(openForeshadows('# 伏笔\n没有表')).toEqual([])
})
