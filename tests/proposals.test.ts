import { describe, expect, test } from 'bun:test'
import { applyEdits, EditError, rebaseEdits } from '../src/main/proposals'

const text = '六点半开饭。贺师傅戴着线手套。他说：“吃。”大刘说：“吃。”'

describe('applyEdits', () => {
  test('多处替换', () => {
    expect(
      applyEdits(text, [
        { find: '线手套', replace: '胶手套' },
        { find: '六点半', replace: '七点' },
      ]),
    ).toBe('七点开饭。贺师傅戴着胶手套。他说：“吃。”大刘说：“吃。”')
  })
  test('find 出现多次要报错，提示带上下文', () => {
    expect(() => applyEdits(text, [{ find: '“吃。”', replace: '“快吃。”' }])).toThrow(/出现了 2 次/)
  })
  test('find 找不到要报错', () => {
    expect(() => applyEdits(text, [{ find: '不存在', replace: 'x' }])).toThrow(EditError)
  })
  test('两处重叠要报错', () => {
    expect(() =>
      applyEdits(text, [
        { find: '贺师傅戴着', replace: 'a' },
        { find: '戴着线', replace: 'b' },
      ]),
    ).toThrow(/同一段/)
  })
})

describe('rebaseEdits', () => {
  const edits = [
    { find: '线手套', replace: '胶手套' },
    { find: '六点半开饭', replace: '七点开饭' },
  ]
  test('原文改过：套得上的照套，套不上的标冲突', () => {
    const changed = text.replace('六点半开饭', '六点开饭') // 作者自己改了这句
    const r = rebaseEdits(text, changed, edits)
    expect(r.conflicts).toEqual([1])
    expect(r.text).toContain('胶手套')
    expect(r.text).toContain('六点开饭')
  })
  test('find 还在，但紧挨着它已经写进了别的内容：算冲突，不把两版拼在一起', () => {
    const base = '## 一句话\n\n## 主线\n'
    const current = '## 一句话\n苏念欠了债。\n\n## 主线\n'
    const r = rebaseEdits(base, current, [{ find: '## 一句话', replace: '## 一句话\n\n许一要他把账摊开。' }])
    expect(r.conflicts).toEqual([0])
    expect(r.text).toBe(current)
  })
  test('别的段落多了一段、改了几句，不碍事', () => {
    const base = '第一段。\n\n第二段头一句。第二段第二句。\n\n第三段。\n'
    const current = '第一段改了。\n\n新加的一段。\n\n第二段头一句。第二段第二句。\n\n第三段。\n'
    const r = rebaseEdits(base, current, [
      { find: '第二段第二句。', replace: '第二段第二句，改。' },
      { find: '第三段。', replace: '第三段。后面接一句。' },
    ])
    expect(r.conflicts).toEqual([])
    expect(r.text).toBe('第一段改了。\n\n新加的一段。\n\n第二段头一句。第二段第二句，改。\n\n第三段。后面接一句。\n')
  })
})

import { beforeEach } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as content from '../src/main/content'
import { proposeEdit, proposeNewFile } from '../src/main/proposals'
import type { Book } from '../src/shared/types'

describe('提议的字数硬卡', () => {
  let book: Book
  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-limits-'))
    writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b', name: '书', createdAt: 1, updatedAt: 1 }))
    book = content.migrateBook({ id: 'b', name: '书', dir, createdAt: 1, updatedAt: 1 })
  })

  test('新建章纲超了，退回给模型，说清超多少', () => {
    const long = `---\nchapter: 1\n---\n${'- 一件事一件事一件事\n'.repeat(60)}`
    expect(() => proposeNewFile(book, '大纲/章纲/0001.md', long, '下一章', 't')).toThrow(/章纲 \d+ 字，超过上限 500/)
    expect(
      proposeNewFile(book, '大纲/章纲/0001.md', '---\nchapter: 1\n---\n- 祝余进工地', '下一章', 't').id,
    ).toBeTruthy()
  })

  test('总纲：长了退回，写「不能」照常过', () => {
    expect(() =>
      proposeEdit(
        book,
        '大纲/总纲.md',
        [{ find: '## 主线和暗线\n', replace: `## 主线和暗线\n${'很长'.repeat(1600)}\n` }],
        'r',
        't',
      ),
    ).toThrow(/总纲 \d+ 字/)
    expect(
      proposeEdit(
        book,
        '大纲/总纲.md',
        [{ find: '## 主线和暗线\n', replace: '## 主线和暗线\n主角天生不能修炼。\n' }],
        'r',
        't',
      ).id,
    ).toBeTruthy()
  })

  test('书里改了上限就按书的来', () => {
    const b = { ...book, limits: { chapterOutline: { maxChars: 2000 } } }
    const long = `---\nchapter: 2\n---\n${'- 一件事一件事一件事\n'.repeat(60)}`
    expect(proposeNewFile(b, '大纲/章纲/0002.md', long, '下一章', 't').id).toBeTruthy()
  })
})

describe('拒绝理由记进作者要求', () => {
  test('新书默认的作者要求里，理由落在「待确认口味」，别的节不动', async () => {
    const { readFileSync } = await import('node:fs')
    const { bannedWords } = await import('../src/shared/publish')
    const { discardProposal } = await import('../src/main/proposals')
    const dir = mkdtempSync(join(tmpdir(), 'studio-taste-'))
    writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b', name: '书', createdAt: 1, updatedAt: 1 }))
    const book = content.migrateBook({ id: 'b', name: '书', dir, createdAt: 1, updatedAt: 1 })
    const p = proposeEdit(
      book,
      '大纲/总纲.md',
      [{ find: '## 主线和暗线\n', replace: '## 主线和暗线\n主角下山。\n' }],
      'r',
      't',
    )
    discardProposal(book, p.id, '别让主角这么早下山')
    const req = readFileSync(join(dir, '作者要求.md'), 'utf8')
    const taste = req.slice(req.indexOf('## 待确认口味'), req.indexOf('## 底牌'))
    expect(taste).toContain('别让主角这么早下山')
    expect(bannedWords(req)).toEqual(bannedWords(content.DEFAULT_REQUIREMENTS))
    expect(req.replace(/^- .*别让主角这么早下山\n/m, '')).toBe(content.DEFAULT_REQUIREMENTS)
  })
})

describe('大纲改动记录', () => {
  test('应用大纲的提议时自动记一行；全拒、改正文都不记', async () => {
    const { readFileSync, existsSync } = await import('node:fs')
    const { applyProposal, discardProposal, hashText, OUTLINE_LOG } = await import('../src/main/proposals')
    const dir = mkdtempSync(join(tmpdir(), 'studio-log-'))
    writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b', name: '书', createdAt: 1, updatedAt: 1 }))
    const book = content.migrateBook({ id: 'b', name: '书', dir, createdAt: 1, updatedAt: 1 })
    const p = proposeEdit(
      book,
      '大纲/总纲.md',
      [{ find: '## 主线和暗线\n', replace: '## 主线和暗线\n师兄提前叛变\n' }],
      '第 23 章让师兄提前叛变',
      't',
    )
    applyProposal(book, p.id, p.newText, hashText(p.baseText), { accepted: 1, rejected: 0, edited: 0, reasons: [] })
    const log = readFileSync(join(dir, OUTLINE_LOG), 'utf8')
    expect(log).toContain('| 大纲/总纲.md | 第 23 章让师兄提前叛变 | 收 1 |')
    // 全拒的不记
    const q = proposeEdit(
      book,
      '大纲/总纲.md',
      [{ find: '## 结局方向\n', replace: '## 结局方向\n大团圆\n' }],
      '改结局',
      't',
    )
    discardProposal(book, q.id, '不要大团圆')
    expect(readFileSync(join(dir, OUTLINE_LOG), 'utf8')).toBe(log)
    // 改正文的不记，记录表在书架树「伏笔 · 时间线 · 要求」里能看到
    expect(content.readTree(book).special.map((d) => d.path)).toContain(OUTLINE_LOG)
    expect(existsSync(join(dir, OUTLINE_LOG))).toBe(true)
  })
})

import { appendFileSync, readFileSync as readText } from 'node:fs'
import {
  applyProposal,
  getProposal,
  listProposals,
  pendingNote,
  proposeBody,
  reviewProposal,
  takeUnreportedOutcomes,
} from '../src/main/proposals'

describe('同一个文件上的几条提议', () => {
  const PATH = '大纲/总纲.md'
  const TEMPLATE = '# 总纲\n\n## 一句话\n\n## 主线\n\n## 结局方向\n'
  let book: Book
  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-supersede-'))
    writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b', name: '书', createdAt: 1, updatedAt: 1 }))
    book = content.migrateBook({ id: 'b', name: '书', dir, createdAt: 1, updatedAt: 1 })
    writeFileSync(join(dir, PATH), TEMPLATE)
  })
  /** 照审阅界面的样子：全部接受，再点应用 */
  const accept = (id: string) => {
    const r = reviewProposal(book, id)
    return applyProposal(book, id, r.proposed, r.currentHash, { accepted: 1, rejected: 0, edited: 0, reasons: [] })
  }
  /** 昨天那条：在小标题下面各插一段（find 只是小标题）；今天那条：从模板整段写满。两条都是对着模板提的 */
  const twoVersions = () => {
    const old = proposeEdit(
      book,
      PATH,
      [
        { find: '## 一句话', replace: '## 一句话\n\n许一要他把账摊开。' },
        { find: '## 主线', replace: '## 主题\n\n被人当真。\n\n## 主线\n\n许一查账，江衍拦着。' },
      ],
      '旧版',
      't',
    )
    const now = proposeEdit(
      book,
      PATH,
      [
        {
          find: '## 一句话\n\n## 主线\n\n## 结局方向',
          replace: '## 一句话\n苏念欠了债。\n\n## 主线\n苏念签了契约。\n\n## 结局方向\nHE。',
        },
      ],
      '新版',
      't',
    )
    return { old, now }
  }

  test('用了今天那条，昨天同一处那条就作废，不再挂着待审；审阅它也不会把两版拼在一起', () => {
    const { old, now } = twoVersions()
    accept(now.id)
    expect(listProposals(book, { path: PATH, pending: true })).toEqual([])
    expect(getProposal(book, old.id).supersededBy).toBe(now.id)
    // 审阅作废的那条：看的是它当时对着原文想改成什么，不和后来用上的那版拼在一起
    const r = reviewProposal(book, old.id)
    expect(r.conflicts).toEqual([])
    expect(r.current).toBe(old.baseText)
    expect(r.proposed).toContain('许一')
    expect(r.proposed).not.toContain('苏念')
    // 告诉 AI 的：作废的那条说没用上，不算作者拒绝了它
    const told = takeUnreportedOutcomes(book, 't')
    expect(told.some((l) => l.includes('作废'))).toBe(true)
    expect(told.join('\n')).not.toContain('拒绝 2 处')
  })

  test('应用时告诉界面作废了几条', () => {
    const { now } = twoVersions()
    expect(accept(now.id)).toBe(1)
  })

  test('改的是别处的照样待审，审阅时照常套到新原文上', () => {
    writeFileSync(
      join(book.dir, PATH),
      '# 总纲\n\n## 一句话\n苏念欠了债。\n\n## 主线\n苏念签了契约。\n\n## 结局方向\nHE。\n',
    )
    const ending = proposeEdit(book, PATH, [{ find: 'HE。', replace: 'HE，但她先走了一趟。' }], '改结局', 't')
    const line = proposeEdit(book, PATH, [{ find: '苏念欠了债。', replace: '苏念家里欠了一大笔债。' }], '改一句话', 't')
    expect(accept(line.id)).toBe(0)
    expect(listProposals(book, { path: PATH, pending: true }).map((p) => p.id)).toEqual([ending.id])
    const r = reviewProposal(book, ending.id)
    expect(r.conflicts).toEqual([])
    expect(r.proposed).toContain('苏念家里欠了一大笔债。')
    expect(r.proposed).toContain('HE，但她先走了一趟。')
  })

  test('作者自己手改撞上的：不作废（没有用过别的提议），审阅时标冲突', async () => {
    const { retireSuperseded } = await import('../src/main/proposals')
    const p = proposeEdit(
      book,
      PATH,
      [{ find: '## 一句话', replace: '## 一句话\n\n许一要他把账摊开。' }],
      '写一句话',
      't',
    )
    writeFileSync(join(book.dir, PATH), '# 总纲\n\n## 一句话\n苏念欠了债。\n\n## 主线\n\n## 结局方向\n')
    expect(retireSuperseded(book)).toEqual([])
    expect(getProposal(book, p.id).status).toBe('pending')
    const r = reviewProposal(book, p.id)
    expect(r.conflicts).toEqual([0])
    expect(r.proposed).not.toContain('许一')
  })

  test('新建同一个文件的两条：建了一条，另一条作废', () => {
    const a = proposeNewFile(book, '大纲/卷纲/第01卷.md', '# 第一卷\n旧版\n', '旧', 't')
    const b = proposeNewFile(book, '大纲/卷纲/第01卷.md', '# 第一卷\n新版\n', '新', 't')
    accept(b.id)
    expect(getProposal(book, a.id).supersededBy).toBe(b.id)
  })

  test('同一章两份整章稿：用了一份，另一份作废；只改了一句的不顶掉整章稿', () => {
    const ch = content.createChapter(book, '第01卷', '头一章')
    appendFileSync(join(book.dir, ch), '\n祝余进了工地。\n')
    const d1 = proposeBody(book, ch, '第一稿。', '写手', 't')
    const small = proposeEdit(
      book,
      ch,
      [{ find: '祝余进了工地。', replace: '祝余进了工地，天还没亮。' }],
      '改一句',
      't',
    )
    accept(small.id)
    expect(getProposal(book, d1.id).status).toBe('pending')
    const d2 = proposeBody(book, ch, '第二稿。', '写手', 't')
    accept(d2.id)
    expect(getProposal(book, d1.id).supersededBy).toBe(d2.id)
  })

  test('打开书时整理一次：旧版本留下的、同一处已经用了别的提议还挂着待审的，作废', async () => {
    const { retireSuperseded } = await import('../src/main/proposals')
    const { old, now } = twoVersions()
    accept(now.id)
    // 模拟旧版本的数据：那时候不作废，旧的一直是待审
    const file = join(book.dir, '.studio', '提议', `${old.id}.json`)
    const { supersededBy: _, outcome: __, resolvedAt: ___, ...raw } = JSON.parse(readText(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...raw, status: 'pending' }))
    expect(getProposal(book, old.id).status).toBe('pending')
    expect(retireSuperseded(book).map((p) => p.id)).toEqual([old.id])
    expect(getProposal(book, old.id).supersededBy).toBe(now.id)
  })
})

describe('每轮告诉主助手还有哪些提议在等审', () => {
  test('只列这段对话里还没审的；审完的、别的对话的不列；全审完就不说', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-pending-'))
    writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b', name: '书', createdAt: 1, updatedAt: 1 }))
    const book = content.migrateBook({ id: 'b', name: '书', dir, createdAt: 1, updatedAt: 1 })
    const card = proposeNewFile(book, '设定/角色/苏念.md', '---\nname: 苏念\n---\n', '女主卡', 't')
    proposeNewFile(book, '设定/角色/顾承渊.md', '---\nname: 顾承渊\n---\n', '别的对话提的', 'other')
    const note = pendingNote(book, 't')
    expect(note).toContain('- 新建 设定/角色/苏念.md：女主卡')
    expect(note).not.toContain('顾承渊')
    expect(note).toContain('别重复提')
    applyProposal(book, card.id, card.newText, reviewProposal(book, card.id).currentHash, {
      accepted: 1,
      rejected: 0,
      edited: 0,
      reasons: [],
    })
    expect(pendingNote(book, 't')).toBe('')
  })
})
