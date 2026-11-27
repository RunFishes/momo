import { beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Book, Edit } from '../src/shared/types'
import * as c from '../src/main/content'
import { applyEdits, EditError, listProposals, proposeEdit } from '../src/main/proposals'
import { openForeshadows } from '../src/shared/state'
import { parseTable, replaceTable, TABLE_FILES, tableIssues } from '../src/shared/table'

const HEAD = '| 线索 | 埋于 | 计划揭于 | 实揭 | 状态 |'
const SEP = '|---|---|---|---|---|'
const EMPTY = `# 伏笔\n\n${HEAD}\n${SEP}\n`
const R1 = '| 顾承渊看苏念的眼神像认识她，不是碰巧路过 | 第 1 章 | 结局（暗线揭破） |  | 未揭 |'
const R2 = '| 顾承渊的契约细到每条路都堵死、期限一年，早查过苏念、早有预谋 | 第 2 章 | 结局（暗线揭破） |  | 未揭 |'
const R3 = '| 苏念抽屉里那张没寄出的信 | 第 3 章 | 第 10 章 |  | 未揭 |'
const FULL = `${EMPTY}${R1}\n${R2}\n`
// 作者真书里记账员提的那处：拿表头当 find，新行插在表头和分隔线中间
const BAD: Edit = { find: HEAD, replace: `${HEAD}\n${R1}\n${R2}` }

const check = (before: string | null, after: string) => tableIssues('伏笔.md', before, after)
const afterEdit = (before: string, ...edits: Edit[]) => check(before, applyEdits(before, edits))

describe('表格检查', () => {
  test('拿表头当 find 加行：退回，说清分隔线要紧跟表头、该拿哪一行当 find', () => {
    const after = applyEdits(EMPTY, [BAD])
    // 真坏了：程序把最后一行当成了表头，写手一条伏笔都拿不到
    expect(parseTable(after)!.headers).not.toEqual(TABLE_FILES['伏笔.md'].headers)
    expect(openForeshadows(after)).toEqual([])
    const out = check(EMPTY, after)
    expect(out.length).toBe(1)
    expect(out[0]).toContain('伏笔表改完程序认不出了')
    expect(out[0]).toContain(`表头下面一行必须是分隔线 ${SEP}`)
    expect(out[0]).toContain(`find 用分隔线那一行「${SEP}」`)
    expect(out[0]).toContain('别拿表头当 find')
    // 表里已经有行了：直接给出现在的最后一行，模型照抄就能当 find
    expect(afterEdit(FULL, { find: HEAD, replace: `${HEAD}\n${R3}` })[0]).toContain(
      `find 用表里现在的最后一行「${R2}」`,
    )
  })

  test('照规矩加行：空表拿分隔线当 find、有行了拿最后一行当 find，都通过，写手拿得到', () => {
    const one = applyEdits(EMPTY, [{ find: SEP, replace: `${SEP}\n${R1}\n${R2}` }])
    expect(check(EMPTY, one)).toEqual([])
    const two = applyEdits(one, [{ find: R2, replace: `${R2}\n${R3}` }])
    expect(check(one, two)).toEqual([])
    expect(openForeshadows(two).map((f) => f.plantedAt)).toEqual(['第 1 章', '第 2 章', '第 3 章'])
    // 兑现了填实揭、改状态
    expect(
      afterEdit(two, { find: R3, replace: '| 苏念抽屉里那张没寄出的信 | 第 3 章 | 第 10 章 | 第 9 章 | 已揭 |' }),
    ).toEqual([])
  })

  test('改表头、格数不对、竖线没转义、删行：退回，各自说清怎么改', () => {
    const head = afterEdit(FULL, { find: '| 实揭 |', replace: '| 实际揭开 |' })
    expect(head.join('\n')).toContain(`伏笔表的表头不能改，得是 ${HEAD}`)

    const short = afterEdit(FULL, { find: R2, replace: `${R2}\n| 新线索 | 第 3 章 | 结局 | 未揭 |` })
    expect(short).toEqual([expect.stringContaining('伏笔表有 1 行格数不对')])
    expect(short[0]).toContain('是 4 格')
    expect(short[0]).toContain('和表头一样 5 格')

    const pipe = afterEdit(FULL, { find: R2, replace: `${R2}\n| 他说|她在撒谎 | 第 3 章 | 结局 |  | 未揭 |` })
    expect(pipe[0]).toContain('是 6 格')
    expect(pipe[0]).toContain('写成 \\|')
    expect(afterEdit(FULL, { find: R2, replace: `${R2}\n| 他说\\|她在撒谎 | 第 3 章 | 结局 |  | 未揭 |` })).toEqual([])

    const del = afterEdit(FULL, { find: `${R1}\n`, replace: '' })
    expect(del).toEqual([expect.stringContaining('伏笔表改完少了 1 行（原来 2 行，改完 1 行）')])
    expect(del[0]).toContain('状态改成「作废」')
  })

  test('作废一条：改状态不删行，通过；写手那边也不再列它', () => {
    const after = applyEdits(FULL, [{ find: R1, replace: R1.replace('| 未揭 |', '| 作废 |') }])
    expect(check(FULL, after)).toEqual([])
    expect(openForeshadows(after).map((f) => f.plantedAt)).toEqual(['第 2 章'])
  })

  test('表外面隔着空行还有表格行、多了一行分隔线、行首行尾少了竖线：退回', () => {
    const gap = afterEdit(FULL, { find: R2, replace: `${R2}\n\n${R3}` })
    expect(gap).toEqual([expect.stringContaining('伏笔表外面还有 1 行表格行')])
    expect(gap[0]).toContain('中间不能空行')
    // 整张表另起一张
    expect(afterEdit(FULL, { find: R2, replace: `${R2}\n\n${HEAD}\n${SEP}\n${R3}` })[0]).toContain(
      '外面还有 3 行表格行',
    )

    const twoSeps = afterEdit(FULL, { find: R2, replace: `${R2}\n${SEP}\n${R3}` })
    expect(twoSeps).toEqual([expect.stringContaining('伏笔表里多了一行分隔线')])

    // 少了结尾的 | ：表读到它前面就断了；少了开头的 | ：这一行悄悄不算进表。两样都退回
    const noTail = afterEdit(FULL, { find: R2, replace: `${R2}\n${R3.replace(/ \|$/, '')}` })
    expect(noTail).toEqual([expect.stringContaining('伏笔表有 1 行开头或结尾少了 |')])
    const noHead = afterEdit(FULL, { find: R2, replace: `${R2}\n${R3.replace(/^\| /, '')}` })
    expect(noHead).toEqual([expect.stringContaining('开头或结尾少了 |')])
  })

  test('Windows 换行（\\r\\n）的表照样认', () => {
    const crlf = FULL.replace(/\n/g, '\r\n')
    expect(check(crlf, crlf.replace(`${R2}\r\n`, `${R2}\r\n${R3}\r\n`))).toEqual([])
    expect(afterEdit(crlf, { find: HEAD, replace: `${HEAD}\r\n${R3}` })[0]).toContain(
      `find 用表里现在的最后一行「${R2}」`,
    )
  })

  test('改之前就坏了（分隔线在最底下）：改完修好了通过；没修好退回，说清这次一起修', () => {
    const broken = applyEdits(EMPTY, [BAD])
    expect(check(broken, FULL)).toEqual([])
    // 坏表上只加了一行、没修：以模板表头为准，告诉它整张表一起换
    const still = afterEdit(broken, { find: `${R2}\n${SEP}`, replace: `${R2}\n${R3}\n${SEP}` })
    expect(still.length).toBe(1)
    expect(still[0]).toContain('本来就是坏的')
    expect(still[0]).toContain('find 用原文里整张表')
    // 修的时候表头也得是模板的
    expect(check(broken, FULL.replace('| 实揭 |', '| 实际 |')).join('\n')).toContain('表头不能改')
  })

  test('时间线一样卡，分隔线照它的列数说', () => {
    const head = '| 故事内时间 | 事件 | 章号 | 涉及 |'
    const tl = `# 时间线\n\n${head}\n|---|---|---|---|\n`
    const row = '| 签约当晚 | 苏念签了一年的契约 | 2 | 苏念、顾承渊 |'
    const out = tableIssues('时间线.md', tl, applyEdits(tl, [{ find: head, replace: `${head}\n${row}` }]))
    expect(out).toEqual([
      expect.stringContaining('时间线改完程序认不出了：表头下面一行必须是分隔线 |---|---|---|---|。'),
    ])
    expect(
      tableIssues(
        '时间线.md',
        tl,
        applyEdits(tl, [{ find: '|---|---|---|---|', replace: `|---|---|---|---|\n${row}` }]),
      ),
    ).toEqual([])
    expect(tableIssues('时间线.md', `${tl}${row}\n`, tl)[0]).toContain('时间线改完少了 1 行')
  })

  test('只查伏笔表和时间线；表格视图存出来的样子也认', () => {
    expect(tableIssues('大纲/总纲.md', '| 卷 |\n|---|\n', '| 卷 |\n| 一 |\n|---|\n')).toEqual([])
    expect(tableIssues('设定/角色/苏念.md', null, '| 乱 |')).toEqual([])
    // 表格视图存的是 renderTable 的样子：分隔线 |---|，格子里的竖线转义成 \|
    const added = replaceTable(FULL, TABLE_FILES['伏笔.md'].headers, [
      ...parseTable(FULL)!.rows,
      ['他说|她在撒谎', '第 3 章', '', '', '未揭'],
    ])
    expect(added).toContain('他说\\|她在撒谎')
    expect(check(FULL, added)).toEqual([])
  })
})

describe('提议：伏笔表、时间线改坏了就退回', () => {
  let book: Book
  const read = (rel: string) => readFileSync(join(book.dir, rel), 'utf8')

  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), 'tableguard-'))
    writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
    book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  })

  test('对照表和新书模板的表头一致，新书的空表本身就过检查', () => {
    for (const [path, spec] of Object.entries(TABLE_FILES)) {
      expect(parseTable(read(path))!.headers).toEqual(spec.headers)
      expect(tableIssues(path, null, read(path))).toEqual([])
    }
    expect(read('伏笔.md')).toBe(EMPTY)
  })

  test('拿表头当 find：抛 EditError，消息里说分隔线；什么都没存，文件没动', () => {
    expect(() => proposeEdit(book, '伏笔.md', [BAD], '记第 1、2 章的伏笔', 't1')).toThrow(EditError)
    expect(() => proposeEdit(book, '伏笔.md', [BAD], '记第 1、2 章的伏笔', 't1')).toThrow('表头下面一行必须是分隔线')
    // 路径换个写法也卡
    expect(() => proposeEdit(book, './伏笔.md', [BAD], '记第 1、2 章的伏笔', 't1')).toThrow('分隔线')
    const tl = {
      find: '| 故事内时间 | 事件 | 章号 | 涉及 |',
      replace: '| 故事内时间 | 事件 | 章号 | 涉及 |\n| 签约当晚 | 苏念签了契约 | 2 | 苏念 |',
    }
    expect(() => proposeEdit(book, '时间线.md', [tl], '记时间线', 't1')).toThrow('时间线改完程序认不出了')
    expect(listProposals(book)).toEqual([])
    expect(read('伏笔.md')).toBe(EMPTY)
  })

  test('拿分隔线、最后一行当 find：提成了，改完的表写手读得到', () => {
    const p = proposeEdit(book, '伏笔.md', [{ find: SEP, replace: `${SEP}\n${R1}\n${R2}` }], '记第 1、2 章的伏笔', 't1')
    expect(p.status).toBe('pending')
    expect(openForeshadows(p.newText).length).toBe(2)
    expect(listProposals(book, { pending: true }).map((x) => x.id)).toEqual([p.id])

    writeFileSync(join(book.dir, '伏笔.md'), FULL)
    const q = proposeEdit(book, '伏笔.md', [{ find: R2, replace: `${R2}\n${R3}` }], '记第 3 章的伏笔', 't1')
    expect(openForeshadows(q.newText).length).toBe(3)
    // 删行照样退回
    expect(() => proposeEdit(book, '伏笔.md', [{ find: `${R1}\n`, replace: '' }], '删一条', 't1')).toThrow('少了 1 行')
  })
})
