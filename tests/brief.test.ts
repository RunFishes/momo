import { beforeEach, expect, test } from 'bun:test'
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Book } from '../src/shared/types'
import * as c from '../src/main/content'
import { chapterMaterials, contextText, tailOf, writerBrief } from '../src/main/agent/brief'

let book: Book
const put = (rel: string, text: string) => writeFileSync(join(book.dir, rel), text)

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-brief-'))
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ id: 'b1', name: '测试书', createdAt: 1, updatedAt: 1 }))
  book = c.migrateBook({ id: 'b1', name: '测试书', dir, createdAt: 1, updatedAt: 1 })
  const ch1 = c.createChapter(book, '第01卷', '头天上工')
  appendFileSync(join(book.dir, ch1), '\n祝余进了工地，扛了一下午水泥。\n\n收工的时候，老秦递来一根烟。\n')
  c.createChapter(book, '第01卷', '夜里发作')
  put(
    c.createOutline(book, 2),
    '---\nchapter: 2\n---\n## 这章推到哪\n- 祝余夜里发作，老秦撞见\n\n## 发生什么\n- 祝余左臂疼得睡不着\n\n## 停在哪\n- 老秦一句话没说\n',
  )
  put(
    c.createOutline(book, 3),
    '---\nchapter: 3\n---\n## 这章推到哪\n- 老秦带祝余去见局里的人\n\n## 发生什么\n- 进局\n',
  )
  put(
    c.createVolumeOutline(book, '第01卷'),
    '# 第一卷 卷纲\n\n## 这卷的终点\n祝余进局\n\n## 主要对手 / 阻力\n工头\n\n## 卷末高潮\n工地塌方\n',
  )
  put(
    c.createEntry(book, '角色', '祝余'),
    '---\nname: 祝余\naliases: [小祝]\n---\n## 想要\n活过这个月\n\n## 当前状态\n- 第 1 章后：刚进工地，没钱\n- 第 5 章后：左臂废了\n',
  )
  c.createEntry(book, '角色', '老秦')
  c.createEntry(book, '体系', '签到系统', '金手指')
  c.createEntry(book, '地点', '码头')
  put(
    '伏笔.md',
    '# 伏笔\n\n| 线索 | 埋于 | 计划揭于 | 实揭 | 状态 |\n|---|---|---|---|---|\n| 老秦的旧伤 | 第1章 | 第20章 |  | 埋着 |\n| 残图 | 第1章 | 第3章 | 第2章 | 已揭 |\n',
  )
})

test('一章的资料：章纲、下一章开头、卷纲、上一章结尾、点到的卡、金手指常驻', () => {
  const m = chapterMaterials(book, 2)!
  expect(m.outline).toContain('祝余夜里发作')
  expect(m.nextHead).toBe('- 老秦带祝余去见局里的人')
  expect(m.volumeHead).toBe('这卷的终点：祝余进局\n主要对手：工头\n卷末高潮：工地塌方')
  expect(m.prevTail).toContain('老秦递来一根烟')
  // 金手指排第一；章纲里点到的老秦、祝余都在；没点到的码头不带
  expect(m.cards.map((x) => x.name)).toEqual(['签到系统', '老秦', '祝余'])
  expect(m.cards[0].golden).toBe(true)
  expect(m.foreshadows.map((f) => f.clue)).toEqual(['老秦的旧伤'])
  expect(chapterMaterials(book, 99)).toBeNull()
})

test('人物状态只给本章之前的；卡里的「当前状态」整节拿掉，不漏后面的剧透', () => {
  const m = chapterMaterials(book, 2)!
  expect(m.states).toEqual([{ name: '祝余', after: 1, text: '刚进工地，没钱' }])
  const zhu = m.cards.find((x) => x.name === '祝余')!
  expect(zhu.text).toContain('别名：小祝')
  expect(zhu.text).toContain('活过这个月')
  expect(zhu.text).not.toContain('左臂废了')
  expect(zhu.text).not.toContain('当前状态')
  for (let i = 0; i < 4; i++) c.createChapter(book, '第01卷')
  put(c.createOutline(book, 6), '## 这章推到哪\n- 祝余养伤\n')
  expect(chapterMaterials(book, 6)!.states[0].text).toBe('左臂废了')
})

test('写作包：长材料在前、任务在后；空章是新写，有稿子是改写', () => {
  const brief = writerBrief(chapterMaterials(book, 2)!, { notes: '这章别让老秦开口', range: '2500–3500 字' })
  const order = [
    '<上一章结尾>',
    '<设定',
    '<人物当前状态>',
    '<没兑现的伏笔>',
    '<本卷卷纲',
    '<下一章开头>',
    '<这章的章纲',
    '<作者这回交代>',
    '写第 2 章',
  ]
  const at = order.map((k) => brief.indexOf(k))
  expect(at.every((i) => i >= 0)).toBe(true)
  expect([...at].sort((a, b) => a - b)).toEqual(at)
  expect(brief).toContain('字数 2500–3500 字')
  expect(brief).not.toContain('<现在的稿子>')
  // 有稿子了：带上稿子，任务变成改写
  appendFileSync(join(book.dir, '正文/第01卷/0002-夜里发作.md'), '\n半夜，祝余疼醒了。\n')
  const again = writerBrief(chapterMaterials(book, 2)!)
  expect(again).toContain('<现在的稿子>\n半夜，祝余疼醒了。')
  expect(again).toContain('改写第 2 章')
})

test('get_context 的文字带章纲路径；没写章纲的章说清楚', () => {
  expect(contextText(chapterMaterials(book, 2)!)).toContain('<这章的章纲 path="大纲/章纲/0002.md">')
  expect(contextText(chapterMaterials(book, 1)!)).toContain('（还没有章纲）')
})

test('取结尾：从一段的开头切', () => {
  expect(tailOf('短', 10)).toBe('短')
  expect(tailOf('第一段很长很长很长\n第二段', 8)).toBe('第二段')
})

test('章纲 frontmatter 点名的方法卡：记下 id，写作包里放在章纲前面', async () => {
  const { loadMethods, pinnedMethods } = await import('../src/main/methods')
  put('大纲/章纲/0002.md', '---\nchapter: 2\n方法: [scene-check]\n---\n## 这章推到哪\n- 祝余夜里发作\n')
  const m = chapterMaterials(book, 2)!
  expect(m.methodKeys).toEqual(['scene-check'])
  const methods = pinnedMethods({ 方法: m.methodKeys }, loadMethods())
  const brief = writerBrief(m, { methods })
  expect(brief).toContain('<方法卡 id="scene-check">')
  expect(brief.indexOf('<方法卡')).toBeLessThan(brief.indexOf('<这章的章纲'))
})
