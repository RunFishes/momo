import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Book, ProposalCard } from '../src/shared/types'
import * as c from '../src/main/content'
import {
  annotateProposal,
  autoApply,
  getProposal,
  proposeEdit,
  proposeNewFile,
  reviewProposal,
  revertProposal,
  takeUnreportedOutcomes,
} from '../src/main/proposals'
import { listSnapshots } from '../src/main/snapshots'
import { makeProposeTools } from '../src/main/agent/tools'
import { runWriter } from '../src/main/agent/delegate'
import { ScriptedModel, say } from './scripted-model'

let book: Book
let ch1: string
const read = (rel: string) => readFileSync(join(book.dir, rel), 'utf8')

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  ch1 = c.createChapter(book, '第01卷', '开头')
  appendFileSync(join(book.dir, ch1), '\n苏念进了公司。\n')
  writeFileSync(join(book.dir, c.createOutline(book, 1)), '---\nchapter: 1\n---\n## 这章推到哪\n- 苏念被堵在巷子\n')
})

test('自动应用：和作者点「全部接受、应用」一样落盘、存快照；标成自动、不再在下一轮报', () => {
  const p = proposeEdit(book, ch1, [{ find: '苏念进了公司。', replace: '苏念被堵在巷子里。' }], '改开头', 't1')
  expect(autoApply(book, p.id)).toEqual({ applied: true, retired: 0 })
  expect(read(ch1)).toContain('苏念被堵在巷子里。')
  const done = getProposal(book, p.id)
  expect(done.status).toBe('resolved')
  expect(done.outcome).toMatchObject({ accepted: 1, rejected: 0, auto: true })
  expect(listSnapshots(book, ch1).some((s) => s.label === '自动应用')).toBe(true)
  // 模型在工具结果里已经知道了，下一轮不重复报
  expect(takeUnreportedOutcomes(book, 't1')).toEqual([])
})

test('自动应用：新建文件直接建好', () => {
  const p = proposeNewFile(book, '设定/角色/苏念.md', '---\nname: 苏念\n---\n## 想要\n还债', '新角色', 't1')
  expect(autoApply(book, p.id).applied).toBe(true)
  expect(read('设定/角色/苏念.md')).toContain('还债')
})

test('这几种照旧等作者审：改作者要求、和参考书撞句或用了参考书的名字、已经处理过的', () => {
  const req = proposeEdit(book, '作者要求.md', [{ find: '# 作者要求', replace: '# 作者要求（改）' }], '改规矩', 't1')
  expect(autoApply(book, req.id)).toEqual({ applied: false, why: expect.stringContaining('作者要求是管 AI 的规矩') })
  expect(getProposal(book, req.id).status).toBe('pending')

  const copied = proposeEdit(book, ch1, [{ find: '苏念进了公司。', replace: '照抄的一句。' }], '改', 't1')
  annotateProposal(book, copied.id, {
    refCheck: {
      overlaps: [{ ref: '某书', chapter: 3, chapterTitle: '第三章', text: '照抄的一句', chars: 20 }],
      names: [],
      style: [],
    },
  })
  expect(autoApply(book, copied.id)).toEqual({ applied: false, why: expect.stringContaining('和参考书撞句') })
  expect(read(ch1)).toContain('苏念进了公司。')

  // 用了同一本书 3 个以上的名字（红线）也拦；只用了一两个的照常应用
  const names = proposeNewFile(book, '设定/角色/甲.md', '---\nname: 甲\n---\n', '新角色', 't1')
  annotateProposal(book, names.id, {
    refCheck: { level: 'red', overlaps: [], names: [{ ref: '某书', names: ['甲', '乙', '丙'] }], style: [] },
  })
  expect(autoApply(book, names.id)).toEqual({ applied: false, why: expect.stringContaining('超过红线') })
  const one = proposeNewFile(book, '设定/角色/丁.md', '---\nname: 丁\n---\n', '新角色', 't1')
  annotateProposal(book, one.id, {
    refCheck: { level: 'yellow', overlaps: [], names: [{ ref: '某书', names: ['丁'] }], style: [] },
  })
  expect(autoApply(book, one.id).applied).toBe(true)

  // 只有节奏提醒的不拦
  const styled = proposeEdit(book, ch1, [{ find: '苏念进了公司。', replace: '苏念进了门。' }], '改', 't1')
  annotateProposal(book, styled.id, {
    refCheck: { overlaps: [], names: [], style: [{ ref: '某书', notes: ['句子偏长'] }] },
  })
  expect(autoApply(book, styled.id).applied).toBe(true)
  expect(autoApply(book, styled.id)).toEqual({ applied: false, why: '已经处理过了' })
})

test('撤销：改的回到原文、新建的挪进回收站；下一轮告诉主助手', () => {
  const edit = proposeEdit(book, ch1, [{ find: '苏念进了公司。', replace: '苏念被堵在巷子里。' }], '改开头', 't1')
  autoApply(book, edit.id)
  revertProposal(book, edit.id)
  expect(read(ch1)).toContain('苏念进了公司。')
  expect(getProposal(book, edit.id).outcome?.reverted).toBeGreaterThan(0)
  expect(() => revertProposal(book, edit.id)).toThrow('已经撤销过了')

  const card = proposeNewFile(book, '设定/角色/苏念.md', '---\nname: 苏念\n---\n## 想要\n还债', '新角色', 't1')
  autoApply(book, card.id)
  revertProposal(book, card.id)
  expect(existsSync(join(book.dir, '设定/角色/苏念.md'))).toBe(false)
  expect(readdirSync(join(book.dir, '.studio', '回收站')).some((f) => f.endsWith('苏念.md'))).toBe(true)

  const told = takeUnreportedOutcomes(book, 't1')
  expect(told).toHaveLength(2)
  expect(told[0]).toContain('作者撤销了')
})

test('撤销：之后文件又改过了就不撤，让作者去历史里挑', () => {
  const p = proposeEdit(book, ch1, [{ find: '苏念进了公司。', replace: '苏念被堵在巷子里。' }], '改开头', 't1')
  autoApply(book, p.id)
  appendFileSync(join(book.dir, ch1), '作者又加了一句。\n')
  expect(() => revertProposal(book, p.id)).toThrow('之后又改过了')
  // 没自动应用的（作者自己审的）不能一键撤销
  const q = proposeEdit(book, ch1, [{ find: '作者又加了一句。', replace: '改了。' }], '改', 't1')
  expect(() => revertProposal(book, q.id)).toThrow('只有自动应用的提议和删掉的文件')
})

test('已处理的提议在审阅里显示当时改了什么（原文 → 改成的样子）', () => {
  const p = proposeEdit(book, ch1, [{ find: '苏念进了公司。', replace: '苏念被堵在巷子里。' }], '改开头', 't1')
  autoApply(book, p.id)
  const r = reviewProposal(book, p.id)
  expect(r.current).toContain('苏念进了公司。')
  expect(r.proposed).toContain('苏念被堵在巷子里。')
  expect(r.conflicts).toEqual([])
})

test('提议工具：自动应用了就照实告诉模型，没应用的说为什么', async () => {
  const cards: ProposalCard[] = []
  const auto = (card: ProposalCard) => {
    cards.push(card)
    return autoApply(book, card.id)
  }
  const [edit, newFile] = makeProposeTools(book, 't1', auto)
  const a = String(
    await edit.invoke({
      path: ch1,
      edits: [{ find: '苏念进了公司。', replace: '苏念被堵在巷子里。' }],
      rationale: '改开头',
    }),
  )
  expect(a).toContain('自动模式：')
  expect(a).toContain('已经直接应用了')
  const b = String(
    await edit.invoke({
      path: '作者要求.md',
      edits: [{ find: '# 作者要求', replace: '# 作者要求（改）' }],
      rationale: '改规矩',
    }),
  )
  expect(b).toContain('已提交给作者审阅（自动模式没直接应用：作者要求是管 AI 的规矩')
  const n = String(
    await newFile.invoke({ path: '设定/角色/顾承渊.md', content: '---\nname: 顾承渊\n---\n', rationale: '男主' }),
  )
  expect(n).toContain('已经直接应用了')
  expect(existsSync(join(book.dir, '设定/角色/顾承渊.md'))).toBe(true)
})

test('写手：自动模式下交稿直接应用，回执里说清楚', async () => {
  const llm = new ScriptedModel([say('苏念被堵在巷口，三个人，一辆没熄火的面包车。')])
  const r = await runWriter(
    { book, llm, protocol: 'openai', threadId: 't1', onCard: (card) => autoApply(book, card.id) },
    1,
  )
  expect(r.receipt).toContain('自动模式：这一稿已经直接应用了')
  expect(read(ch1)).toContain('一辆没熄火的面包车')
})
