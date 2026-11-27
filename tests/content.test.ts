import { beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Book } from '../src/shared/types'
import * as c from '../src/main/content'
import { splitFrontmatter } from '../src/shared/text'
import { bannedWords } from '../src/shared/publish'

let book: Book
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-book-'))
  mkdirSync(join(dir, '对话'))
  writeFileSync(join(dir, '对话', 't1.json'), '{"id":"t1"}')
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = { id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 }
})

describe('迁移', () => {
  test('补齐结构、备份 book.json、不碰对话', () => {
    c.migrateBook(book)
    for (const p of [
      '正文/_卷.json',
      '正文/第01卷',
      '大纲/总纲.md',
      '大纲/章纲',
      '设定/角色',
      '伏笔.md',
      '作者要求.md',
      '.studio',
      'book.json.bak',
    ])
      expect(existsSync(join(book.dir, p))).toBe(true)
    expect(JSON.parse(readFileSync(join(book.dir, 'book.json'), 'utf8')).schema).toBe(1)
    expect(readFileSync(join(book.dir, '对话', 't1.json'), 'utf8')).toBe('{"id":"t1"}')
  })
  test('新书的作者要求带一版通用规矩：禁用词读得出来，说明行不算', () => {
    c.migrateBook(book)
    const req = readFileSync(join(book.dir, '作者要求.md'), 'utf8')
    expect(req).toBe(c.DEFAULT_REQUIREMENTS)
    for (const h of ['## 长期要求', '## 红线', '## 禁用词', '## 待确认口味', '## 底牌']) expect(req).toContain(h)
    const words = bannedWords(req)
    expect(words).toContain('嘴角勾起')
    expect(words).toContain('宛如')
    expect(words.some((w) => /[（）]|红线|待确认/.test(w))).toBe(false)
  })
  test('幂等：第二次不改任何东西', () => {
    c.migrateBook(book)
    writeFileSync(join(book.dir, '作者要求.md'), '我改过了')
    const before = readFileSync(join(book.dir, 'book.json'), 'utf8')
    c.migrateBook(book)
    expect(readFileSync(join(book.dir, 'book.json'), 'utf8')).toBe(before)
    expect(readFileSync(join(book.dir, '作者要求.md'), 'utf8')).toBe('我改过了')
  })
})

describe('增删改', () => {
  beforeEach(() => c.migrateBook(book))

  test('新建章节连号，树里读得出来', () => {
    const a = c.createChapter(book, '第01卷', '头天上工')
    const b = c.createChapter(book)
    expect(a).toBe('正文/第01卷/0001-头天上工.md')
    expect(b).toBe('正文/第01卷/0002-第2章.md')
    const tree = c.readTree(book)
    expect(tree.volumes[0].chapters.map((x) => [x.num, x.title, x.status])).toEqual([
      [1, '头天上工', '草稿'],
      [2, '第2章', '草稿'],
    ])
  })

  test('章节改名：frontmatter 和文件名一起改', () => {
    const p = c.createChapter(book, '第01卷', '旧名')
    const q = c.renameDoc(book, p, '新名')
    expect(q).toBe('正文/第01卷/0001-新名.md')
    expect(splitFrontmatter(readFileSync(join(book.dir, q), 'utf8')).data.title).toBe('新名')
  })

  test('角色卡：模板、改名、删除进回收站', () => {
    const p = c.createEntry(book, '角色', '祝余')
    expect(splitFrontmatter(readFileSync(join(book.dir, p), 'utf8')).data.name).toBe('祝余')
    expect(() => c.createEntry(book, '角色', '祝余')).toThrow()
    const q = c.renameDoc(book, p, '祝鱼')
    expect(c.readTree(book).codex['角色'].map((e) => e.name)).toEqual(['祝鱼'])
    c.trashDoc(book, q)
    expect(c.readTree(book).codex['角色']).toEqual([])
    expect(readdirSync(join(book.dir, '.studio', '回收站')).length).toBe(1)
  })

  test('新文件模板：总纲写方向、章纲五栏、角色卡带当前状态、体系卡每一级写限制代价', () => {
    const main = readFileSync(join(book.dir, '大纲/总纲.md'), 'utf8')
    for (const h of ['## 一句话', '## 卖点和承诺', '## 主角', '## 主线和暗线', '## 结局方向', '## 分卷'])
      expect(main).toContain(h)

    const outline = splitFrontmatter(readFileSync(join(book.dir, c.createOutline(book, 7)), 'utf8'))
    expect(outline.data.chapter).toBe(7)
    expect('hook' in outline.data).toBe(false)
    for (const h of ['## 这章推到哪', '## 发生什么', '## 停在哪', '## 读者这时最想知道什么（可空）', '## 伏笔'])
      expect(outline.body).toContain(h)

    const role = readFileSync(join(book.dir, c.createEntry(book, '角色', '祝余')), 'utf8')
    for (const h of ['## 身份和出场', '## 想要', '## 怕失去', '## 信错了什么', '## 底线', '## 当前状态'])
      expect(role).toContain(h)
    expect(role.indexOf('## 想要')).toBeLessThan(role.indexOf('## 外形'))

    expect(readFileSync(join(book.dir, c.createEntry(book, '体系', '境界')), 'utf8')).toContain(
      '| 境界 | 晋级条件 | 能做什么 | 做不到什么 | 被什么克制 | 代价 | 这一级的新矛盾 |',
    )
    expect(readFileSync(join(book.dir, c.createEntry(book, '物品', '残图')), 'utf8')).toContain('## 限制和代价')
  })

  test('金手指：建在体系或物品下，带「金手指」标签和金手指卡模板', () => {
    const p = c.createEntry(book, '体系', '签到系统', '金手指')
    expect(p).toBe('设定/体系/签到系统.md')
    const { data, body } = splitFrontmatter(readFileSync(join(book.dir, p), 'utf8'))
    expect(data.tags).toEqual(['金手指'])
    for (const h of ['## 它把主角往哪推', '## 代价', '## 怎么成长', '## 自检']) expect(body).toContain(h)
    expect(c.readTree(book).codex['体系'].map((e) => e.name)).toEqual(['签到系统'])
    expect(() => c.createEntry(book, '物品', '戒指', '不存在的预设' as never)).toThrow()
  })

  test('卷纲：按卷目录建，先写终点、对手、卷末高潮；已有的不覆盖', () => {
    const rel = c.createVolumeOutline(book, '第01卷')
    expect(rel).toBe('大纲/卷纲/第01卷.md')
    const text = readFileSync(join(book.dir, rel), 'utf8')
    for (const h of ['## 这卷的终点', '## 主要对手', '## 这卷开的线', '## 卷末高潮', '## 节拍'])
      expect(text).toContain(h)
    expect(c.readTree(book).outline.volumes.map((d) => d.path)).toEqual([rel])
    writeFileSync(join(book.dir, rel), '我写过了')
    expect(c.createVolumeOutline(book, '第01卷')).toBe(rel)
    expect(readFileSync(join(book.dir, rel), 'utf8')).toBe('我写过了')
    expect(() => c.createVolumeOutline(book, '第99卷')).toThrow()
  })

  test('拖拽排序：跨卷移动后全书重编号，章纲跟着走', () => {
    const v2 = c.createVolume(book, '第二卷')
    const a = c.createChapter(book, '第01卷', '甲')
    const b = c.createChapter(book, '第01卷', '乙')
    const d = c.createChapter(book, v2, '丙')
    c.createOutline(book, 1) // 甲的章纲
    // 把「甲」挪到第二卷末尾
    c.reorder(book, [
      { dir: '第01卷', chapters: [b] },
      { dir: v2, chapters: [d, a] },
    ])
    const tree = c.readTree(book)
    expect(tree.volumes.map((v) => v.chapters.map((x) => `${x.num}${x.title}`))).toEqual([['1乙'], ['2丙', '3甲']])
    expect(tree.volumes[1].chapters[1].outline).toBe('大纲/章纲/0003.md')
    expect(splitFrontmatter(readFileSync(join(book.dir, '大纲/章纲/0003.md'), 'utf8')).data.chapter).toBe(3)
  })

  test('正文还没建的章的章纲单列在大纲下（书架和 list_files 用同一份），带「这章推到哪」第一句', () => {
    c.migrateBook(book)
    c.createChapter(book, '第01卷', '甲')
    c.createOutline(book, 1) // 第 1 章有正文：挂在章节下面，不进单列
    writeFileSync(
      join(book.dir, '大纲/章纲/0003.md'),
      '# 第03章\n\n## 这章推到哪\n苏念被关在公寓里坐不住，偷跑出去找工作。\n\n## 发生什么\n- 碰壁\n',
    )
    writeFileSync(join(book.dir, '大纲/章纲/0002.md'), '---\nchapter: 2\n---\n## 这章推到哪\n- 顾承渊出现\n')
    writeFileSync(join(book.dir, '大纲/章纲/草稿.md'), '不是章纲')
    expect(c.readTree(book).outline.planned).toEqual([
      { path: '大纲/章纲/0002.md', num: 2, goal: '顾承渊出现' },
      { path: '大纲/章纲/0003.md', num: 3, goal: '苏念被关在公寓里坐不住，偷跑出去找工作。' },
    ])
    // 第 2 章建了以后就挂回章节下面
    c.createChapter(book, '第01卷', '乙')
    expect(c.readTree(book).outline.planned.map((o) => o.num)).toEqual([3])
  })

  test('读写拒绝跳出书文件夹', () => {
    expect(() => c.readDoc(book, '../x.md')).toThrow()
    expect(() => c.writeDoc(book, '对话/t1.json', 'x')).toThrow()
  })
})

describe('编辑器存正文', () => {
  beforeEach(() => c.migrateBook(book))
  test('只换正文，frontmatter 用盘上最新的，今日码字只记净增', () => {
    const p = c.createChapter(book, '第01卷', '甲')
    c.setChapterStatus(book, p, '定稿') // 编辑器开着时在树里改了状态
    const r1 = c.writeBody(book, p, '\n一二三四五')
    expect(splitFrontmatter(readFileSync(join(book.dir, p), 'utf8')).data.status).toBe('定稿')
    expect(r1.today).toBe(5)
    const r2 = c.writeBody(book, p, '\n一二三')
    expect(r2.today).toBe(5)
    const r3 = c.writeBody(book, p, '\n一二三四五六七')
    expect(r3.today).toBe(9)
  })
})

import * as snap from '../src/main/snapshots'

describe('快照', () => {
  beforeEach(() => c.migrateBook(book))
  test('第一次存盘前自动存一份旧的；内容相同不重复存；还原能撤回', () => {
    const p = c.createChapter(book, '第01卷', '甲')
    c.writeBody(book, p, '\n第一版')
    // 新建的空章没正文，不存；写了第一版以后再改，旧的第一版被存下来
    c.writeBody(book, p, '\n第二版')
    let list = snap.listSnapshots(book, p)
    expect(list.length).toBe(1)
    expect(snap.readSnapshot(book, p, list[0].id)).toContain('第一版')
    // 10 分钟内再改不自动存
    c.writeBody(book, p, '\n第三版')
    expect(snap.listSnapshots(book, p).length).toBe(1)
    // 里程碑：内容和最近一份不同就存
    expect(snap.saveSnapshot(book, p, 'milestone', undefined, '交稿前')).toBeTruthy()
    expect(snap.saveSnapshot(book, p, 'milestone')).toBeNull()
    // 还原到第一版，现场存成 restore
    list = snap.listSnapshots(book, p)
    const first = list.find((s) => s.source === 'human')!
    snap.restoreSnapshot(book, p, first.id)
    expect(readFileSync(join(book.dir, p), 'utf8')).toContain('第一版')
    const after = snap.listSnapshots(book, p)
    // 还原前的「第三版」还能找回来（这里它刚被存成里程碑，所以 restore 那份去重没再存）
    expect(after.some((s) => snap.readSnapshot(book, p, s.id).includes('第三版'))).toBe(true)
    // 还原后再改，还原前那份不重复时会存成 restore
    c.writeDoc(book, p, readFileSync(join(book.dir, p), 'utf8') + '加一句')
    snap.restoreSnapshot(book, p, first.id)
    expect(snap.listSnapshots(book, p).some((s) => s.source === 'restore')).toBe(true)
  })
})
