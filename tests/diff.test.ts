import { describe, expect, test } from 'bun:test'
import {
  applyHunks,
  diffHunks,
  diffStats,
  inlineDiff,
  splitSentences,
  assembleRows,
  blockText,
  diffRows,
  rowBlocks,
  type DiffRow,
} from '../src/shared/diff'

describe('切句', () => {
  test('拼回去等于原文', () => {
    const t = '他说：“走吧。”她没动……\n\n“真的？！”老秦问。尾巴没句号'
    expect(splitSentences(t).join('')).toBe(t)
  })
  test('引号跟着前一句走，省略号连着', () => {
    expect(splitSentences('他说：“走吧。”她没动……好。')).toEqual(['他说：“走吧。”', '她没动……', '好。'])
  })
  test('换行单独成元素', () => {
    expect(splitSentences('一。\n\n二。')).toEqual(['一。', '\n', '\n', '二。'])
  })
})

describe('两层 diff', () => {
  const para = '六点半开饭，祝余落在最后头。贺师傅戴着线手套。肉在碗里自己长平了口子。'

  test('只改一个字，只亮这一个字', () => {
    const b = para.replace('线手套', '胶手套')
    const segs = inlineDiff(para, b)
    expect(segs.filter((s) => s.kind !== 'equal')).toEqual([
      { kind: 'del', text: '线' },
      { kind: 'ins', text: '胶' },
    ])
  })

  test('长段落改中间一句，前后句不受影响', () => {
    const b = para.replace('贺师傅戴着线手套。', '贺师傅大热天还戴着手套。')
    const hunks = diffHunks(para, b)
    expect(hunks.length).toBe(1)
    expect(hunks[0].kind).toBe('modify')
    expect(hunks[0].aText).toBe('贺师傅戴着线手套。')
    expect(para.slice(0, hunks[0].fromA)).toBe('六点半开饭，祝余落在最后头。')
  })

  test('整句换掉显示成一整块，零碎的相同字并进去', () => {
    const a = '他把符纸按进水里。'
    const b = '他把黄符按进碗里。'
    const segs = inlineDiff(a, b).filter((s) => s.kind !== 'equal')
    // 「按进」两个字夹在中间，并进同一块，不碎成两截
    expect(segs).toEqual([
      { kind: 'del', text: '符纸按进水' },
      { kind: 'ins', text: '黄符按进碗' },
    ])
  })

  test('新增段落、删除段落', () => {
    const a = '第一段。\n\n第二段。'
    const added = diffHunks(a, '第一段。\n\n新插的一段。\n\n第二段。')
    expect(added.map((h) => h.kind)).toEqual(['insert'])
    const removed = diffHunks(a, '第二段。')
    expect(removed.map((h) => h.kind)).toEqual(['delete'])
  })

  test('统计改了多少字', () => {
    expect(diffStats('甲乙丙。', '甲丁丙戊。')).toEqual({ added: 2, removed: 1 })
  })

  test('按块取舍合成结果：收 2 拒 1', () => {
    const a = '一。二。三。四。五。'
    const b = '一改。二。三改。四。五改。'
    const hunks = diffHunks(a, b)
    expect(hunks.length).toBe(3)
    const out = applyHunks(a, hunks, new Set([hunks[0].id, hunks[2].id]))
    expect(out).toBe('一改。二。三。四。五改。')
    const edited = applyHunks(a, hunks, new Set(), new Map([[hunks[1].id, '三手改。']]))
    expect(edited).toBe('一。二。三手改。四。五。')
  })

  test('挨着的改动句合成一块', () => {
    expect(diffHunks('一。二。三。', '一。二改。三改。').length).toBe(1)
  })
})

describe('并排审阅：按段对齐、按处取舍', () => {
  const texts = (rows: DiffRow[], side: 'left' | 'right') => rows.map((r) => r[side]?.text ?? null)

  test('改一段：左右并排，只标改了的字；没改的段两边都在', () => {
    const a = '甲段。\n\n他把符纸按进水里。\n\n丙段。'
    const b = '甲段。\n\n他把黄符按进碗里。\n\n丙段。'
    const rows = diffRows(a, b)
    expect(rows).toHaveLength(5)
    expect(rows.map((r) => r.changed)).toEqual([false, false, true, false, false])
    const r = rows[2]
    expect(
      r
        .left!.segs.filter((s) => s.kind === 'del')
        .map((s) => s.text)
        .join(''),
    ).toContain('符纸')
    expect(
      r
        .right!.segs.filter((s) => s.kind === 'ins')
        .map((s) => s.text)
        .join(''),
    ).toContain('黄符')
    expect([r.left!.no, r.right!.no]).toEqual([3, 3])
  })

  test('中间插一段、删一段：对面留空位，行号各数各的', () => {
    const ins = diffRows('甲\n乙', '甲\n新来的一段\n乙')
    expect(texts(ins, 'left')).toEqual(['甲', null, '乙'])
    expect(texts(ins, 'right')).toEqual(['甲', '新来的一段', '乙'])
    expect(ins[2].left!.no).toBe(2)
    expect(ins[2].right!.no).toBe(3)
    const del = diffRows('甲\n要删的一段\n乙', '甲\n乙')
    expect(texts(del, 'right')).toEqual(['甲', null, '乙'])
  })

  test('改写一段的同时前面插了新段：新段单独一行，改写的段并排', () => {
    const rows = diffRows('老秦凑过来瞅了一眼他的碗。', '天黑了。\n老秦凑过来，瞅了一眼他的碗。')
    expect(texts(rows, 'left')).toEqual([null, '老秦凑过来瞅了一眼他的碗。'])
    expect(texts(rows, 'right')).toEqual(['天黑了。', '老秦凑过来，瞅了一眼他的碗。'])
  })

  test('新文件：左边全空，整篇是一处', () => {
    const rows = diffRows('', '# 总纲\n\n## 一句话\n一个审计员。')
    expect(rows.every((r) => r.left === null && r.changed)).toBe(true)
    expect(rowBlocks(rows)).toEqual([{ id: 0, start: 0, end: 4 }])
  })

  test('按处取舍拼回去：全收 = 新文，全拒 = 旧文，混着来、手改都对得上', () => {
    const a = '一\n\n二\n\n三\n\n四'
    const b = '一改\n\n二\n\n三改\n\n四\n\n五'
    const rows = diffRows(a, b)
    const blocks = rowBlocks(rows)
    expect(blocks).toHaveLength(3)
    expect(assembleRows(rows, blocks, () => ({ kind: 'right' }))).toBe(b)
    expect(assembleRows(rows, blocks, () => ({ kind: 'left' }))).toBe(a)
    expect(assembleRows(rows, blocks, (blk) => ({ kind: blk.id === 1 ? 'right' : 'left' }))).toBe(
      '一\n\n二\n\n三改\n\n四',
    )
    expect(
      assembleRows(rows, blocks, (blk) => (blk.id === 0 ? { kind: 'edit', text: '一（手改）' } : { kind: 'left' })),
    ).toBe('一（手改）\n\n二\n\n三\n\n四')
    expect(blockText(rows, blocks[2], 'right')).toBe('\n五')
    expect(assembleRows(diffRows('', 'x\ny'), rowBlocks(diffRows('', 'x\ny')), () => ({ kind: 'left' }))).toBe('')
  })
})
