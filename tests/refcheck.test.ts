import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Book, ProposalCard } from '../src/shared/types'
import * as c from '../src/main/content'
import { listProposals } from '../src/main/proposals'
import { importRef, readRefChapter, updateRef, writeProfile, type RefBook } from '../src/main/refs/store'
import { checkAgainstRefs, checkSummary, MIN_RUN, proposalChecker } from '../src/main/refs/check'
import { runWriter, type DelegateEnv } from '../src/main/agent/delegate'
import { styleRefBlock, writerSystem } from '../src/main/agent/roles'
import { makeProposeTools } from '../src/main/agent/tools'
import { ScriptedModel, say } from './scripted-model'

let book: Book
let root: string
let ref: RefBook
// 参考书原文里的一句（去掉标点 20 个字），稿子里照抄它
const COPIED = '火场里那台举升机还烫手，他咬着牙把手按了上去'

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'refcheck-lib-'))
  const para = (s: string, n: number) => Array.from({ length: n }, (_, i) => `${s}，这是第${i}回。`).join('\n')
  const file = join(root, '修车铺.txt')
  writeFileSync(
    file,
    [
      '《修车铺》 作者：示范',
      '第一章 千斤顶',
      para('沈砚蹲在车底下拧螺栓', 40),
      '第二章 老魏',
      para('老魏把警帽往桌上一扔', 40),
      '第三章 车牌',
      `${COPIED}。`,
      para('林禾在门口喊他吃饭', 40),
    ].join('\n'),
  )
  ref = updateRef(importRef(root, file), { names: ['沈砚', '老魏', '林禾'] })
  writeProfile(ref, '文风', '# 《修车铺》文风档案\n## 节奏\n- 短句起头，动作带情绪')

  const dir = mkdtempSync(join(tmpdir(), 'refcheck-book-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '我的书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '我的书', dir, createdAt: 1, updatedAt: 1 })
  appendFileSync(join(book.dir, c.createChapter(book, '第01卷', '开头')), '\n苏念进了公司。\n')
  writeFileSync(join(book.dir, c.createOutline(book, 1)), '---\nchapter: 1\n---\n## 这章推到哪\n- 苏念被堵在巷子\n')
})

const mine = '苏念把包抱在胸前，往巷子深处退了两步。面包车没熄火，排气管一下一下喷着白烟。'.repeat(20)

test('查重：照抄的句子找得到、定位到参考书第几章；用了人家的名字也找得到', () => {
  const draft = `${mine}${COPIED}。老魏看了她一眼。${mine}`
  const r = checkAgainstRefs(root, book, draft)!
  expect(r.overlaps).toHaveLength(1)
  expect(r.overlaps[0]).toMatchObject({ ref: '修车铺', chapter: 3, chapterTitle: '第三章 车牌', text: COPIED })
  expect(r.overlaps[0].chars).toBeGreaterThanOrEqual(MIN_RUN)
  expect(r.names).toEqual([{ ref: '修车铺', names: ['老魏'] }])
  // 21 字一字不差：超过 20 字的红线
  expect(r.level).toBe('red')
  expect(checkSummary(r)).toBe(
    `超过红线：和《修车铺》有 1 处一字不差（最长 ${r.overlaps[0].chars} 字）；用了《修车铺》的名字：老魏`,
  )
})

test('分级：13–19 字、一两个名字是黄的；同一本书的名字 3 个以上是红的', () => {
  const short = COPIED.slice(0, 15) // 「火场里那台举升机还烫手，他咬着」= 14 个字
  const yellow = checkAgainstRefs(root, book, `${mine}${short}${mine}`)!
  expect(yellow.overlaps[0].chars).toBe(14)
  expect(yellow.level).toBe('yellow')
  expect(checkSummary(yellow)).toBe('和《修车铺》有 1 处一字不差（最长 14 字）')
  expect(checkAgainstRefs(root, book, `${mine}沈砚和老魏。`)!.level).toBe('yellow')
  const names = checkAgainstRefs(root, book, `${mine}沈砚、老魏和林禾。`)!
  expect(names.level).toBe('red')
  expect(checkSummary(names)).toBe('超过红线：用了《修车铺》的名字：沈砚、老魏、林禾')
})

test('查重：干净的稿子、没有参考书、没传书库，都是 null', () => {
  expect(checkAgainstRefs(root, book, mine)).toBeNull()
  expect(checkAgainstRefs(mkdtempSync(join(tmpdir(), 'empty-')), book, `${COPIED}`)).toBeNull()
  expect(checkAgainstRefs(undefined, book, `${COPIED}`)).toBeNull()
})

test('查重：勾了文风参考的才对照节奏；只有节奏提醒时一句话总结是空的', () => {
  const long = Array.from(
    { length: 40 },
    () =>
      '苏念慢慢地把那只已经被雨水泡得发软的帆布包抱在胸前，一步一步往巷子最深处退过去，心里想着今天到底还能不能回得了家。',
  ).join('\n')
  expect(checkAgainstRefs(root, book, long)).toBeNull()
  const bound = { ...book, refs: { 文风: [ref.id] } }
  const r = checkAgainstRefs(root, bound, long)!
  expect(r.style[0].ref).toBe('修车铺')
  expect(r.style[0].notes.some((n) => n.startsWith('句子偏长'))).toBe(true)
  expect(checkSummary(r)).toBe('')
})

test('提议工具的查重：正文 60 字以上、别的文件 120 字以上才扫撞句，短的只查名字', () => {
  const check = proposalChecker(root, book)
  expect(check('设定/角色/苏念.md', `${COPIED}，沈砚`)).toMatchObject({ overlaps: [], names: [{ names: ['沈砚'] }] })
  expect(check('正文/第01卷/0001-开头.md', `${mine}${COPIED}`)!.overlaps).toHaveLength(1)
  // 作者要求、设定卡写长了照样扫：原句别经这些文件绕进写作包
  expect(check('作者要求.md', `${mine.slice(0, 120)}${COPIED}`)!.overlaps).toHaveLength(1)
})

test('提议工具：查出来的存进提议，回给模型一句提醒', async () => {
  const cards: ProposalCard[] = []
  const tools = makeProposeTools(book, 't1', (x) => cards.push(x), { check: proposalChecker(root, book) })
  const newFile = tools.find((t) => t.name === 'propose_new_file')!
  const out = String(
    await newFile.invoke({
      path: '设定/角色/林禾.md',
      content: '---\nname: 林禾\n---\n## 想要\n去省城',
      rationale: '新角色',
    }),
  )
  expect(out).toContain('注意：用了《修车铺》的名字：林禾')
  expect(listProposals(book, { path: '设定/角色/林禾.md' })[0].refCheck?.names).toEqual([
    { ref: '修车铺', names: ['林禾'] },
  ])
})

test('写手的文风参考不带锚点原文：别人的原文不当写作素材', () => {
  writeProfile(
    ref,
    '文风',
    '# 《修车铺》文风档案\n## 节奏\n- 短句起头\n## 锚点\n> 沈砚蹲在车底下拧螺栓\n\n演示：开门见山\n## 学的时候别学歪\n- 别句句短',
  )
  const sys = writerSystem({ ...book, refs: { 文风: [ref.id] } }, root)
  expect(sys).toContain('短句起头')
  expect(sys).toContain('别句句短')
  expect(sys).not.toContain('## 锚点')
  expect(sys).not.toContain('沈砚蹲在车底下拧螺栓')
  expect(sys).toContain('人物关系')
})

test('写手的系统提示：勾了文风参考的带上档案和指纹，没勾的不带', () => {
  expect(styleRefBlock(book, root)).toBe('')
  expect(writerSystem(book, root)).not.toContain('<文风参考')
  const bound = { ...book, refs: { 文风: [ref.id] } }
  const sys = writerSystem(bound, root)
  expect(sys).toContain('<文风参考 书="《修车铺》">')
  expect(sys).toContain('短句起头，动作带情绪')
  // 指纹数字不给写手（数字形式的风格特征对模型没用），只交稿后对照
  expect(sys).not.toContain('平均每句')
  expect(sys).toContain('一个都不许用')
  // 作者要求在最后（冲突时按作者要求）
  expect(sys.indexOf('<作者要求>')).toBeGreaterThan(sys.indexOf('<文风参考'))
})

test('写手交稿：超过红线的先让写手只改那几句；改好了照常交，回执里说一声', async () => {
  const llm = new ScriptedModel([
    say(`${mine}\n\n${COPIED}。\n\n${mine}`),
    say('1. 火场里那台机器还热着，他咬咬牙，还是把手放了上去'),
  ])
  const env: DelegateEnv = { book, llm, protocol: 'openai', threadId: 't1', onCard: () => {}, libraryRoot: root }
  const r = await runWriter(env, 1)
  // 第二次调用只发那一句，不是整章
  expect(String(llm.calls[1][1].content)).toContain(`1. ${COPIED}`)
  expect(String(llm.calls[1][1].content)).not.toContain(mine.slice(0, 20))
  expect(r.receipt).toContain('起先有 1 处和参考书太像，已经让它换了说法')
  expect(r.receipt).not.toContain('一字不差')
  const p = listProposals(book, { pending: true })[0]
  expect(p.recompute?.type === 'body' && p.recompute.body).toContain('火场里那台机器还热着')
  expect(p.recompute?.type === 'body' && p.recompute.body).not.toContain(COPIED)
  expect(p.refCheck).toBeUndefined()
})

test('写手交稿：改了还超红线（写手回的对不上），照原稿交，提议理由、回执里都写明，提议里存着每一处', async () => {
  const llm = new ScriptedModel([say(`${mine}\n\n${COPIED}。\n\n${mine}`), say('好的，我改一下')])
  const env: DelegateEnv = { book, llm, protocol: 'openai', threadId: 't1', onCard: () => {}, libraryRoot: root }
  const r = await runWriter(env, 1)
  expect(r.receipt).toContain('注意：超过红线：和《修车铺》有 1 处一字不差')
  expect(r.context).not.toContain('文风参考《修车铺》')
  // 勾了文风参考：「带了」里写明
  const bound = await runWriter(
    { ...env, book: { ...book, refs: { 文风: [ref.id] } }, llm: new ScriptedModel([say(mine)]) },
    1,
  )
  expect(bound.context).toContain('文风参考《修车铺》')
  const p = listProposals(book, { pending: true })[0]
  expect(p.rationale).toContain('和《修车铺》有 1 处一字不差')
  expect(p.refCheck?.overlaps[0]).toMatchObject({ ref: '修车铺', chapter: 3, text: COPIED })
  // 参考书原文第 3 章确实有这句
  expect(readRefChapter(ref, 3)!.text).toContain(COPIED)
})
