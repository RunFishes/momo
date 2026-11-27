import { beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Book, ProposalCard } from '../src/shared/types'
import * as c from '../src/main/content'
import { EditError, listProposals, proposeDelete } from '../src/main/proposals'
import { FAILS_PER_FILE, FAILS_PER_TURN, makeProposeTools, type ProposeOptions } from '../src/main/agent/tools'
import { ARCHIVIST_PATHS } from '../src/main/agent/roles'
import { cleanRel } from '../src/main/paths'

let book: Book
const CH1 = '正文/第01卷/0001-头天上工.md'
const CARD = '设定/角色/祝余.md'
const HEAD = '| 线索 | 埋于 | 计划揭于 | 实揭 | 状态 |'
const SEP = '|---|---|---|---|---|'
const ROW = '| 老秦的旧伤 | 第1章 | 第20章 |  | 埋着 |'
const TL_HEAD = '| 故事内时间 | 事件 | 章号 | 涉及 |'
const TL_SEP = '|---|---|---|---|'
const read = (rel: string) => readFileSync(join(book.dir, rel), 'utf8')

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'proposetools-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  writeFileSync(
    join(book.dir, c.createChapter(book, '第01卷', '头天上工')),
    '---\ntitle: 头天上工\n---\n\n祝余进了工地。\n',
  )
  writeFileSync(
    join(book.dir, c.createEntry(book, '角色', '祝余')),
    '---\nname: 祝余\n---\n## 想要\n活下去\n\n## 当前状态\n- 第 1 章后：刚进工地\n',
  )
  c.createOutline(book, 1)
  c.createVolumeOutline(book, '第01卷')
})

/** 记账员那一套（只能改大纲、设定、伏笔、时间线）；main = 主助手那一套（能删） */
const toolsOf = (cards: ProposalCard[] = [], opts: ProposeOptions = { allow: ARCHIVIST_PATHS, who: '记账员' }) => {
  const list = makeProposeTools(book, 't1', (card) => void cards.push(card), opts)
  const call = async (name: string, args: Record<string, unknown>) =>
    String(await list.find((t) => t.name === name)!.invoke(args))
  return {
    edit: (path: string, find: string, replace: string) =>
      call('propose_edit', { path, edits: [{ find, replace }], rationale: '记账' }),
    create: (path: string, content: string) => call('propose_new_file', { path, content, rationale: '建' }),
    remove: (paths: string[]) => call('propose_delete', { paths, rationale: '删' }),
  }
}

test('重试按文件算：伏笔表提错两次就别再提它，时间线照样有两次机会', async () => {
  const t = toolsOf()
  // 拿表头当 find 加行：表格检查退回
  const bad = (n: string) => t.edit('伏笔.md', HEAD, `${HEAD}\n| 线索${n} | 第1章 | 第9章 |  | 埋着 |`)
  const first = await bad('一')
  expect(first).toStartWith('提议没成：')
  expect(first).toEndWith('（改好再提一次）')
  expect(await bad('二')).toEndWith('（伏笔.md 的机会用完了，别再提这个文件，把它的改法写在回复里；别的文件照常能提）')
  expect(await bad('三')).toBe(
    `伏笔.md 这一轮已经提错 ${FAILS_PER_FILE} 次了，别再提这个文件，把它想怎么改直接写在回复里给作者看；别的文件照常能提。`,
  )
  // 照规矩提也不收了：这一轮伏笔表的机会用完了
  expect(await t.edit('伏笔.md', SEP, `${SEP}\n${ROW}`)).toContain('别再提这个文件')
  // 时间线：错一次、改对了，照样提成
  const row = '| 第一天 | 祝余进工地 | 1 | 祝余 |'
  expect(await t.edit('时间线.md', TL_HEAD, `${TL_HEAD}\n${row}`)).toEndWith('（改好再提一次）')
  expect(await t.edit('时间线.md', TL_SEP, `${TL_SEP}\n${row}`)).toContain('已提交给作者审阅')
  expect(listProposals(book).map((p) => p.path)).toEqual(['时间线.md'])
  // 新的一轮（新的一套工具）重新算
  expect(await toolsOf().edit('伏笔.md', SEP, `${SEP}\n${ROW}`)).toContain('已提交给作者审阅')
})

test(`一轮里所有文件合计最多失败 ${FAILS_PER_TURN} 次，用完了哪个文件都别再提`, async () => {
  const t = toolsOf()
  const files = ['伏笔.md', '时间线.md', '大纲/总纲.md', CARD, '大纲/章纲/0001.md']
  const out: string[] = []
  for (const f of files) out.push(await t.edit(f, '原文里没有这句', '改'))
  expect(out.slice(0, -1).every((x) => x.endsWith('（改好再提一次）'))).toBe(true)
  expect(out.at(-1)).toEndWith('（这一轮提议的机会用完了，别再提了，把改法写在回复里）')
  // 还没错过的文件、新建文件也不收了
  expect(await t.edit('大纲/卷纲/第01卷.md', '# 第一卷 卷纲', '# 第一卷')).toBe(
    `这一轮提议已经失败 ${FAILS_PER_TURN} 次了，别再试。把你想怎么改直接写在回复里给作者看。`,
  )
  expect(await t.create('设定/角色/老秦.md', '---\nname: 老秦\n---\n')).toContain('别再试')
  expect(listProposals(book)).toEqual([])
})

test('删除：伏笔表、时间线不能删，说清别删行、伏笔不用了改「作废」；工具说明也这么写', async () => {
  expect(() => proposeDelete(book, '伏笔.md', '删', 't1')).toThrow(EditError)
  const msg = (() => {
    try {
      proposeDelete(book, '时间线.md', '删', 't1')
      return ''
    } catch (e) {
      return (e as Error).message
    }
  })()
  expect(msg).toContain('时间线.md 不能删')
  expect(msg).toContain('伏笔表、时间线里的行也别删')
  expect(msg).toContain('状态改成「作废」')
  expect(msg).not.toContain('清空')
  const list = makeProposeTools(book, 't1', () => undefined, { canDelete: true })
  const desc = list.find((t) => t.name === 'propose_delete')!.description
  expect(desc).toContain('伏笔表、时间线里的行也别删，伏笔不用了就把状态改成「作废」')
  expect(desc).not.toContain('清空')
})

test('删除也按文件算：同一个文件删错两次就不再收；一次列了好几个错的只算这一轮失败一次', async () => {
  const t = toolsOf([], { canDelete: true })
  const once = await t.remove(['伏笔.md', '时间线.md', '设定/角色/没这个人.md'])
  expect(once).toContain('提成了 0 个')
  expect(await t.remove(['伏笔.md'])).toContain('提成了 0 个')
  expect(await t.remove(['伏笔.md'])).toContain(
    `伏笔.md：没提成，这个文件这一轮已经提错 ${FAILS_PER_FILE} 次了，别再提`,
  )
  // 能删的照样删得了：前面算了 3 次，没用完
  expect(await t.remove([CARD])).toContain('提成了 1 个')
})

test('路径先规范化：绕路进正文的记账员提议被拒；./ 和反斜杠存成规范写法；跑出书外的直接拒', async () => {
  const cards: ProposalCard[] = []
  const t = toolsOf(cards)
  const sneaky = await t.edit(`大纲/../${CH1}`, '祝余进了工地。', '祝余没去工地。')
  expect(sneaky).toBe(`记账员只能对 大纲/、设定/、伏笔.md、时间线.md 提议修改，${CH1} 不归你管。`)
  expect(read(CH1)).toContain('祝余进了工地。')
  expect(await t.create('大纲/../正文/第01卷/0002-偷建.md', '偷建的一章')).toContain('不归你管')
  expect(await t.edit('../别的书/伏笔.md', HEAD, HEAD)).toBe(
    '路径不能跳出书文件夹：../别的书/伏笔.md。用书内的相对路径，如 设定/角色/名字.md',
  )
  expect(await t.edit('大纲/../../伏笔.md', HEAD, HEAD)).toContain('路径不能跳出书文件夹')
  // 绕一圈还是在大纲、设定下的照样收，存的是规范写法
  await t.edit(`./设定//角色/../角色/祝余.md`, '- 第 1 章后：刚进工地\n', '- 第 1 章后：刚进工地，手里只剩二十块\n')
  await t.create('设定\\角色\\老秦.md', '---\nname: 老秦\n---\n')
  expect(cards.map((x) => x.path)).toEqual([CARD, '设定/角色/老秦.md'])
  expect(
    listProposals(book)
      .map((p) => p.path)
      .sort(),
  ).toEqual([CARD, '设定/角色/老秦.md'].sort())
  // 拒掉的不算失败次数
  expect(await t.edit('伏笔.md', SEP, `${SEP}\n${ROW}`)).toContain('已提交给作者审阅')

  // 主助手没有路径限制，但规范化以后照样走正文的规矩：正文下不能直接新建
  const main = toolsOf([], {})
  expect(await main.create('大纲/../正文/第01卷/0002-偷建.md', '偷建的一章')).toContain('正文下不能直接新建文件')
})

test('cleanRel：去掉 ./、多余斜杠和绕路，反斜杠当斜杠；跑出书外、绝对路径是 null', () => {
  expect(cleanRel('./伏笔.md')).toBe('伏笔.md')
  expect(cleanRel(' 大纲//章纲/./0001.md ')).toBe('大纲/章纲/0001.md')
  expect(cleanRel('大纲/../正文/第01卷/0001-x.md')).toBe('正文/第01卷/0001-x.md')
  expect(cleanRel('设定\\角色\\祝余.md')).toBe('设定/角色/祝余.md')
  for (const bad of ['../x.md', '大纲/../../x.md', '/etc/passwd', 'C:\\x.md', '..', '.', ''])
    expect(cleanRel(bad)).toBeNull()
})
