import { expect, test } from 'bun:test'
import { cleanText, decodeText, guessTitle, splitChapters, chapterText } from '../src/main/refs/text'
import { compareFingerprint, describeFingerprint, fingerprint } from '../src/main/refs/fingerprint'
import { compareText, findNames, findOverlaps, K } from '../src/main/refs/overlap'

const hex = (h: string) => new Uint8Array(h.match(/../g)!.map((b) => parseInt(b, 16)))

test('解码：UTF-8、GBK、带 BOM 的 UTF-8 和 UTF-16', () => {
  expect(decodeText(new TextEncoder().encode('第一章 你好'))).toEqual({ text: '第一章 你好', encoding: 'utf-8' })
  // 「《测试》 作者：某人」的 GBK 字节
  expect(decodeText(hex('a1b6b2e2cad4a1b720d7f7d5dfa3bac4b3c8cb'))).toEqual({
    text: '《测试》 作者：某人',
    encoding: 'gb18030',
  })
  expect(decodeText(hex('efbbbf' + Buffer.from('你好').toString('hex'))).text).toBe('你好')
  const le = new Uint8Array([0xff, 0xfe, ...new Uint8Array(new Uint16Array([0x4f60, 0x597d]).buffer)])
  expect(decodeText(le)).toEqual({ text: '你好', encoding: 'utf-16le' })
})

test('清洗：去缩进、空行和广告行，一段一行', () => {
  const raw = '　　他推开门。\r\n\r\n\r\n  屋里没人。  \n本书来自www.xxx.com免费txt下载\n\t桌上有茶。'
  expect(cleanText(raw)).toBe('他推开门。\n屋里没人。\n桌上有茶。')
})

const para = (n: number) => '他推开门，屋里没人，桌上的茶还是热的。'.repeat(n)

test('切章：卷、章、正文前的简介；开头的目录不算章', () => {
  const text = [
    '《测试书》 作者：某人',
    '内容简介：',
    '一个修车铺学徒查师父的死因，查着查着把自己也搭进去了，越往下越不对劲。',
    '第一章 山边小村',
    '第二章 进城',
    '第三章 回来',
    '第一卷 七玄门风云',
    '第一章 山边小村',
    para(3),
    '第二章 进城',
    para(4),
    '第二卷 第三章 回来',
    para(2),
  ].join('\n')
  const ch = splitChapters(text)
  expect(ch.map((c) => c.title)).toEqual(['正文前', '第一章 山边小村', '第二章 进城', '第三章 回来'])
  expect(ch.map((c) => c.volume)).toEqual([undefined, '第一卷 七玄门风云', '第一卷 七玄门风云', '第二卷'])
  expect(chapterText(text, ch[1])).toBe(para(3))
  expect(chapterText(text, ch[3])).toBe(para(2))
  // 正文前：简介那几行和目录，没有标题行本身
  expect(chapterText(text, ch[0])).toContain('内容简介')
})

test('切章：「第一回合」「第三章的时候」这种句子不当标题；标题带问号也认', () => {
  const text = [
    '第一章 你是谁？',
    para(2),
    '第一回合下来，他就知道打不过。',
    para(2),
    '第二章 走',
    para(2),
    '第三章 留',
    para(2),
  ].join('\n')
  const ch = splitChapters(text)
  expect(ch.map((c) => c.title)).toEqual(['第一章 你是谁？', '第二章 走', '第三章 留'])
  expect(chapterText(text, ch[0])).toContain('第一回合下来')
})

test('切章：认不出章节标题就按段落切成约 6000 字一段', () => {
  const text = Array.from({ length: 300 }, () => para(10)).join('\n')
  const ch = splitChapters(text)
  expect(ch.length).toBeGreaterThan(5)
  expect(ch[0].title).toBe('第 1 段')
  // 每段都从一段的开头开始
  for (const c of ch) expect(text[c.start - 1] === undefined || text[c.start - 1] === '\n').toBe(true)
  expect(ch.map((c) => chapterText(text, c)).join('\n')).toBe(text)
})

test('认书名作者：文件名和开头几行', () => {
  expect(guessTitle('庆余年.txt', '第一卷 在澹州')).toEqual({ title: '庆余年' })
  expect(guessTitle('《斗破苍穹》作者：天蚕土豆.txt', '')).toEqual({ title: '斗破苍穹', author: '天蚕土豆' })
  // 正文开头的「《书名》 作者：」比文件名可靠
  expect(guessTitle('全本.txt', '《书名：斗破苍穹》 作者：天蚕土豆\n内容简介')).toEqual({
    title: '斗破苍穹',
    author: '天蚕土豆',
  })
  expect(guessTitle('doupo.txt', '第一章 落魄天才')).toEqual({ title: 'doupo' })
  expect(guessTitle('诡秘之主(精校版).txt', '《诡秘之主》 作者：爱潜水的乌贼')).toEqual({
    title: '诡秘之主',
    author: '爱潜水的乌贼',
  })
})

test('指纹：句长、段长、一句一段、对话、标点', () => {
  const text = [
    '他推开门。屋里没人！',
    '“有人吗？”他问。',
    '没人回答……桌上的茶还是热的，杯子边上压着一张纸条——字是师父的。',
  ].join('\n')
  const f = fingerprint(text)
  expect(f.paragraphs).toBe(3)
  expect(f.sentences).toBe(6)
  expect(f.oneSentence).toBe(0)
  expect(f.dialogue).toBeGreaterThan(0.05)
  expect(f.per1k.question).toBeGreaterThan(0)
  expect(describeFingerprint(f)).toContain('平均每句')
})

test('指纹对照：差得多才提醒，稿子太短不比', () => {
  const ref = fingerprint(Array.from({ length: 80 }, () => '他走了。她没拦。').join('\n'))
  const long = fingerprint(
    Array.from({ length: 40 }, () => '他慢慢地推开那扇已经有些年头的木门，屋里的灯还亮着，桌上的茶也还是热的。').join(
      '\n',
    ),
  )
  expect(compareFingerprint(long, ref).some((s) => s.startsWith('句子偏长'))).toBe(true)
  expect(compareFingerprint(ref, ref)).toEqual([])
  expect(compareFingerprint(fingerprint('短稿。'), ref)).toEqual([])
})

// 一本「参考书」：用固定种子随机拼汉字，几十万字里不会有巧合的 12 连字
function fakeBook(n: number, seed = 7): string {
  let s = seed
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0
    out.push(i % 37 === 36 ? '。\n' : String.fromCharCode(0x4e00 + (s % 3000)))
  }
  return out.join('')
}

test('撞句：照抄的一句找得到，标点、空白、全角半角不一样也算', () => {
  const ref = fakeBook(200_000)
  const copied = ref.slice(50_000, 50_040).replace(/\n/g, '')
  // 稿子里抄的那句加了标点和空格，数字换成全角
  const mangled = `${copied.slice(0, 10)}，${copied.slice(10, 20)} ${copied.slice(20)}`
  const draft = `${para(20)}${mangled}${para(20)}`
  const hits = findOverlaps(draft, ref, { minRun: 13 })
  expect(hits).toHaveLength(1)
  expect(hits[0].chars).toBe(copied.replace(/[。\n]/g, '').length)
  expect(hits[0].text).toBe(mangled)
  expect(draft.slice(hits[0].start, hits[0].end)).toBe(mangled)
  // refAt 指到参考书里那句开头
  expect(ref.slice(hits[0].refAt, hits[0].refAt + 5)).toBe(copied.slice(0, 5))
})

test('撞句：不到门槛的不算；不相干的稿子一处都没有；单调的「哈哈哈」不算', () => {
  const ref = fakeBook(100_000) + '哈'.repeat(50)
  const short = ref.slice(30_000, 30_000 + K)
  expect(findOverlaps(`${para(5)}${short}${para(5)}`, ref, { minRun: 15 })).toEqual([])
  expect(findOverlaps(`${para(5)}${short}${para(5)}`, ref, { minRun: K })).toHaveLength(1)
  expect(findOverlaps(para(50), ref)).toEqual([])
  expect(findOverlaps(`他笑了：${'哈'.repeat(30)}`, ref)).toEqual([])
})

test('撞句：好几处分开报，按长短排；同一段撞上参考书两处只报一次', () => {
  const piece = fakeBook(30, 99).replace(/[。\n]/g, '')
  const ref = `${fakeBook(50_000)}${piece}${fakeBook(50_000, 3)}${piece}`
  const other = ref.slice(10_000, 10_060).replace(/[。\n]/g, '')
  const draft = `${para(3)}${piece}${para(3)}${other}${para(3)}`
  const hits = findOverlaps(draft, ref, { minRun: 13 })
  expect(hits.map((h) => h.chars)).toEqual([other.length, piece.length].sort((a, b) => b - a))
})

test('撞句：三百万字的参考书扫一遍不到一秒半', () => {
  const ref = fakeBook(3_000_000)
  const draft = `${para(100)}${ref.slice(2_000_000, 2_000_030)}`
  findOverlaps(draft, ref.slice(0, 100_000)) // 预热
  const t0 = performance.now()
  const hits = findOverlaps(draft, ref)
  const took = performance.now() - t0
  expect(hits).toHaveLength(1)
  expect(took).toBeLessThan(1500)
})

test('改字照抄（种子链）：每隔几个字换一个字也抓得到，不和一字不差的重复报', () => {
  const ref = fakeBook(200_000, 11)
  const orig = ref
    .slice(80_000, 80_200)
    .replace(/[。\n]/g, '')
    .slice(0, 120)
  // 每 12 个字换掉 1 个：剩下的一样的段只有 11 字，不到 13 字的撞句门槛
  const swapped = [...orig].map((ch, i) => (i % 12 === 11 ? '换' : ch)).join('')
  const draft = `${para(10)}${swapped}${para(10)}`
  const r = compareText(draft, ref)
  expect(r.overlaps).toEqual([])
  expect(r.chains).toHaveLength(1)
  expect(r.chains[0].seeds).toBeGreaterThanOrEqual(2)
  expect(r.chains[0].chars).toBeGreaterThanOrEqual(100)
  expect(draft.slice(r.chains[0].start, r.chains[0].end)).toBe(r.chains[0].text)
  // 原样照抄的那段只报一字不差，不再报种子链
  const whole = compareText(`${para(10)}${orig}${para(10)}`, ref)
  expect(whole.overlaps).toHaveLength(1)
  expect(whole.chains).toEqual([])
})

test('改字照抄：随机每 8 字换 1 字，大多数抓得到；不相干的稿子一条都没有', () => {
  const ref = fakeBook(300_000, 5)
  let seed = 3
  const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32
  let hit = 0
  for (let k = 0; k < 40; k++) {
    const at = 1000 + Math.floor(rnd() * 250_000)
    const orig = ref
      .slice(at, at + 160)
      .replace(/[。\n]/g, '')
      .slice(0, 120)
    const chars = [...orig]
    for (let b = 0; b < chars.length; b += 8) chars[b + Math.floor(rnd() * 8)] = '换'
    const r = compareText(`${para(10)}${chars.join('')}${para(10)}`, ref)
    if (r.chains.length || r.overlaps.length) hit++
  }
  expect(hit).toBeGreaterThanOrEqual(30)
  expect(compareText(para(200), ref).chains).toEqual([])
})

test('人名：两个字以上的才查，去重', () => {
  expect(findNames('范闲推开门，范闲笑了。京都很大。', ['范闲', '京都', '叶', ' 五竹 '])).toEqual(['范闲', '京都'])
})
