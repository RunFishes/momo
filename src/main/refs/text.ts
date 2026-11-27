// 参考书的原文：解码、清洗、认书名作者、切章。纯函数，导入和测试都用。
//
// 网上下的 txt 大多是 GBK 或 UTF-8，少数 UTF-16；先认 BOM，再按 UTF-8 试，坏字太多就当 GB18030（GBK 的超集）。
// 清洗后一段一行、没有空行，章节标题自己占一行；切出来的目录记的是在清洗后全文里的位置。

export type Encoding = 'utf-8' | 'gb18030' | 'utf-16le' | 'utf-16be'

export function decodeText(buf: Uint8Array): { text: string; encoding: Encoding } {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf)
    return { text: new TextDecoder('utf-8').decode(buf.subarray(3)), encoding: 'utf-8' }
  if (buf[0] === 0xff && buf[1] === 0xfe)
    return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), encoding: 'utf-16le' }
  if (buf[0] === 0xfe && buf[1] === 0xff)
    return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), encoding: 'utf-16be' }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' }
  } catch {
    // 个别坏字节的 UTF-8（下载截断、拼接）：坏字很少就还按 UTF-8，不然是 GBK
    const loose = new TextDecoder('utf-8').decode(buf)
    const bad = (loose.match(/�/g) ?? []).length
    if (bad < loose.length / 2000) return { text: loose, encoding: 'utf-8' }
    return { text: new TextDecoder('gb18030').decode(buf), encoding: 'gb18030' }
  }
}

/** txt 站塞进去的广告行：短，带网址或者「下载」「最新章节」这类字眼 */
const AD =
  /(https?:\/\/|www\.|\.(com|net|org|cc|cn|la|info)\b|txt.{0,6}下载|下载.{0,6}txt|最新章节|手机阅读|电子书下载|本书来自|更多精彩|请记住本站|加入书签|免费阅读)/i

/** 换行统一、每行去掉首尾空白（含全角空格缩进）、去广告行和空行：一段一行 */
export function cleanText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[   　\t]/g, (c) => (c === '\t' ? ' ' : '　'))
    .split('\n')
    .map((l) => l.replace(/^[\s　]+|[\s　]+$/g, ''))
    .filter((l) => l && !(l.length < 80 && AD.test(l)))
    .join('\n')
}

const NUM = '[0-9０-９零〇一二两三四五六七八九十百千万]{1,9}'
/** 章节标题：第N章/节/回（「第一回合」不算），或者楔子、序章、尾声、番外这些；后面跟标题 */
const CHAPTER = new RegExp(
  `^(?:正文\\s*)?(?:第${NUM}(?:章|节|回(?!合))|楔子|序章|序言|序幕|引子|尾声|后记|终章|大结局|番外|chapter\\s*\\d+)`,
  'i',
)
/** 卷标题：第N卷/部/集/篇 */
const VOLUME = new RegExp(`^(?:正文\\s*)?第${NUM}[卷部集篇]`)
/** 标题行不长，也不以句号收尾 */
const isHeadLine = (l: string) => l.length <= 50 && !/[。，]$/.test(l)

export interface RefChapter {
  /** 章节标题行（原样） */
  title: string
  /** 所在的卷（有卷标题的书才有） */
  volume?: string
  /** 正文在全文里从哪到哪（不含标题行） */
  start: number
  end: number
}

/** 没认出章节标题的书：按段落切成这么长一段 */
const CHUNK = 6000

interface Head {
  kind: 'chapter' | 'volume'
  title: string
  volume?: string
  /** 标题行在全文里的位置、正文从哪开始 */
  at: number
  next: number
}

function findHeads(text: string): Head[] {
  const heads: Head[] = []
  let volume: string | undefined
  let at = 0
  for (const line of text.split('\n')) {
    const next = at + line.length + 1
    if (isHeadLine(line)) {
      const vol = VOLUME.exec(line)
      if (vol) {
        // 「第一卷 第一章 惊蛰」：卷和章写在一行
        const rest = line.slice(vol[0].length).replace(/^[\s:：、.．·]+/, '')
        if (CHAPTER.test(rest)) {
          volume = vol[0]
          heads.push({ kind: 'chapter', title: rest, volume, at, next })
        } else {
          volume = line
          heads.push({ kind: 'volume', title: line, at, next })
        }
      } else if (CHAPTER.test(line)) heads.push({ kind: 'chapter', title: line, volume, at, next })
    }
    at = next
  }
  // 只有「第N集」这种卷式标题、没有章：拿它们当章
  if (!heads.some((h) => h.kind === 'chapter') && heads.length >= 3)
    return heads.map((h) => ({ ...h, kind: 'chapter', volume: undefined }))
  return heads
}

/**
 * 切章。认不出三个以上章节时按段落切成约 6000 字一段。
 * 全书开头的目录（一串标题挨着、中间没正文）会切出一堆空章，丢掉；正文前的简介、前言（三十字以上）单独算一章「正文前」。
 */
export function splitChapters(text: string): RefChapter[] {
  const heads = findHeads(text)
  const chapters: RefChapter[] = []
  if (heads.filter((h) => h.kind === 'chapter').length >= 3) {
    const first = heads[0].at
    if (text.slice(0, first).replace(/\s/g, '').length >= 30)
      chapters.push({ title: '正文前', start: 0, end: Math.max(0, first - 1) })
    heads.forEach((h, i) => {
      if (h.kind === 'volume') return
      const end = Math.max(h.next, (heads[i + 1]?.at ?? text.length + 1) - 1)
      // 目录里的一行、重复的标题：没有正文，丢掉
      if (text.slice(h.next, end).replace(/\s/g, '').length < 20) return
      chapters.push({ title: h.title, ...(h.volume && { volume: h.volume }), start: h.next, end })
    })
    if (chapters.filter((c) => c.title !== '正文前').length >= 3) return chapters
    chapters.length = 0
  }
  // 按段落切
  let start = 0
  let n = 1
  while (start < text.length) {
    let end = Math.min(text.length, start + CHUNK)
    if (end < text.length) {
      const nl = text.indexOf('\n', end)
      end = nl < 0 ? text.length : nl
    }
    if (text.slice(start, end).trim()) chapters.push({ title: `第 ${n++} 段`, start, end })
    start = end + 1
  }
  return chapters
}

/**
 * 从文件名和开头几行认书名、作者。
 * 文件名常见：「庆余年.txt」「《庆余年》作者：猫腻.txt」「庆余年_猫腻」「庆余年(精校版全本)」；
 * 开头常见：「《斗破苍穹》 作者：天蚕土豆」「《书名：斗破苍穹》」「作者：猫腻」。
 */
export function guessTitle(fileName: string, text: string): { title: string; author?: string } {
  const AUTHOR = /(?:作\s*者|著\s*者)\s*[：:]\s*([^\s，,。（(《》)）]{1,20})/
  const QUOTED = /《(?:书名[：:])?\s*([^》]{1,30})》/
  const head = text.slice(0, 2000).split('\n').slice(0, 20)
  // 正文开头「《书名》 作者：某某」这一行最可靠（文件名常是「xxx(校对版全本)」「doupo」这种）
  const banner = head.slice(0, 5).find((l) => QUOTED.test(l) && AUTHOR.test(l))
  let name = fileName.replace(/\.[^.]+$/, '').trim()
  let author = banner ? AUTHOR.exec(banner)![1] : AUTHOR.exec(name)?.[1]
  if (AUTHOR.test(name)) name = name.slice(0, name.search(/作\s*者|著\s*者/))
  let title = banner
    ? QUOTED.exec(banner)![1]
    : (QUOTED.exec(name)?.[1] ??
      name
        .replace(/[（(【[][^）)】\]]*[）)】\]]/g, '')
        .replace(/[_\-－—\s]+$/, '')
        .trim())
  for (const l of head) {
    if (!author) author = AUTHOR.exec(l)?.[1]
    if (!title) title = QUOTED.exec(l)?.[1] ?? ''
  }
  return { title: title.trim() || '未命名参考书', ...(author && { author }) }
}

/** 一章的正文 */
export const chapterText = (text: string, c: RefChapter) => text.slice(c.start, c.end)
