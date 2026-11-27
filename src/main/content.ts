// 书内内容：正文（卷/章）、大纲、设定、伏笔/时间线/作者要求。全是 md + YAML frontmatter，人在 Finder 里也能直接改。
//
//   正文/_卷.json                 [{dir, title}]，数组顺序就是卷顺序
//   正文/<卷dir>/<NNNN>-<标题>.md   章号全书连续，补零 4 位；卷内顺序按章号
//   大纲/总纲.md  大纲/卷纲/<卷dir>.md  大纲/章纲/<NNNN>.md（与正文同号）
//   设定/<类别>/<名字>.md
//   伏笔.md  时间线.md  作者要求.md  材料/
//   .studio/                      机器区：快照、提议、回收站、统计

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
  copyFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  CHAPTER_STATUS,
  CODEX_KINDS,
  ENTRY_PRESETS,
  type Book,
  type BookTree,
  type ChapterNode,
  type ChapterStatus,
  type CodexKind,
  type Doc,
  type DocLink,
  type EntryNode,
  type EntryPreset,
  type PlannedChapter,
  type VolumeNode,
} from '@shared/types'
import { countWords, pad4, patchFrontmatter, safeFileName, splitFrontmatter, withFrontmatter } from '@shared/text'
import { hashText } from './hash'
import { relOf, safePath } from './paths'
import { autoSnapshot } from './snapshots'

const SCHEMA = 1
const VOLUMES_FILE = '正文/_卷.json'

type VolumeMeta = { dir: string; title: string }

// ── 读写小工具 ──

function writeAtomic(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, path)
}

const readText = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '')

function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return fallback
  }
}

const mdFiles = (dir: string) =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md') && !f.startsWith('.')) : []

// ── 模板 ──

/**
 * 新书的作者要求：先给一版通用的，作者照这本书删改。
 * AI 每轮都读整页（在系统提示里，能命中缓存）；「禁用词」一节投稿检查也会读（一行一个或顿号隔开，括号开头的说明行不算）；
 * 拒绝理由会追加到「待确认口味」末尾。改这里只影响以后新建的书，已有的书不动。
 */
export const DEFAULT_REQUIREMENTS = `# 作者要求

（新书默认给的一版通用规矩，照这本书的情况删改。AI 每轮都会读这一页。）

## 长期要求
（写每一章都要守的规矩，一行一条）

### 文风
- 大白话，能直说就直说，不写文艺腔
- 句子长短搭着来：叙述用正常长短的句子，短句留给转折和重击
- 少用比喻；真要用，拿读者见过的东西比，一处一个
- 一段只写一件事，手机上三四行就换段；对话单独成段
- 场景写完就停，不在结尾抒情、感慨、总结
- 少用破折号和省略号制造停顿

### 去 AI 味
- 不写对仗句、排比句，不写金句式的俏皮话
- 不写「真……就……」「要是……就……」这类假设算账的句子
- 不写「不是……而是……」这种先否定再翻转的句子
- 不用逗号挂一串感觉，再拿「却」把两样东西对着比
- 不直接写情绪（他很害怕），写人做了什么、说了什么
- 台词不替作者点题，不回扣前文显摆
- 不把叙述切成一串小短句（她看着卡。卡面反光。她没碰。），不一句一段往下顿
- 段尾不落一句短句点题，不拿「她没碰」「他没动」这种小短句收段
- 也不反过来堆描写：不为了把句子写长去添细节、比喻和心理

### 逻辑
- 人物做事有理由；聪明人不降智，反派不犯蠢送人头
- 证据、推理、笑话要讲得通，不拿不相干的东西硬比
- 跟设定、时间线、伏笔对得上；要加新设定先提出来，作者定了再写

### 人物和对话
- 说话合身份、年纪和处境，几个人说话要听得出区别
- 不借人物的嘴讲大段设定和道理
- 对话后面用「说」「问」就够，不堆「冷冷地说」「淡淡道」

## 红线
（不写的内容、不碰的尺度，一行一条）
- 守投稿平台的规定：不写露骨的性描写，暴力场面点到为止
- 不碰现实政治和敏感事件；不用真实的人名、公司名、机构名

## 禁用词
（叙述里不要出现的词，一行一个或用顿号隔开；投稿检查也会查这些）
嘴角勾起、嘴角微微上扬、闪过一丝、一抹笑意
眸子、深邃、心中一凛、倒吸一口凉气、不由得
难以言喻、莫名的、氤氲、斑驳、静谧、涟漪、交织、宛如

## 待确认口味
（你拒绝 AI 改稿时写的理由先记在这里，确认后挪到上面）

## 底牌
（还不能说破的真相，写明第几章揭开）
`

const TEMPLATES: Record<string, string> = {
  '作者要求.md': DEFAULT_REQUIREMENTS,
  '伏笔.md': `# 伏笔

| 线索 | 埋于 | 计划揭于 | 实揭 | 状态 |
|---|---|---|---|---|
`,
  '时间线.md': `# 时间线

| 故事内时间 | 事件 | 章号 | 涉及 |
|---|---|---|---|
`,
  // 总纲只写方向，会随书调整；金手指在这里只留一句，规则写进设定卡
  '大纲/总纲.md': `# 总纲

## 一句话
（主角是谁、想要什么、谁拦着、输了会怎样）

## 卖点和承诺
- 题材 / 目标读者：
- 卖点（前三章要亮出来）：
- 许给读者的承诺（语气、故事、类型）：

## 主角
- 想要：
- 信错了什么：
- 金手指（一句话：它是什么、把主角往哪推；细节写在设定集）：

## 主线和暗线
- 明线：
- 暗线：

## 结局方向
（结局形式，主角最后变成什么样）

## 分卷
| 卷 | 终点 | 主要对手 | 地图 | 卷末高潮 |
|---|---|---|---|---|
`,
}

/** 设定卡模板：人物先写想要、怕失去、信错了什么，外形放后面；体系每一级写清限制、克制、代价 */
function entryTemplate(kind: CodexKind, name: string, preset?: EntryPreset): string {
  // 金手指不是单独的类别：按形态建在体系或物品下，打上标签；写一章时它常驻上下文
  if (preset === '金手指')
    return withFrontmatter(
      { id: crypto.randomUUID(), name, aliases: [], kind, tags: ['金手指'], related: [] },
      [
        '## 它把主角往哪推\n（「我做 XX 就变强」里的 XX）',
        '## 代价',
        '## 怎么成长\n（分几次解锁、什么时候解锁）',
        '## 规矩',
        '## 自检\n- 拿掉它，主角还能自己挣扎吗？\n- 每次用它要不要做选择？\n- 它能撑多长的篇幅？',
      ].join('\n\n') + '\n',
    )
  if (kind === '角色')
    return withFrontmatter(
      { id: crypto.randomUUID(), name, aliases: [], role: '', tags: [], firstAppear: '', faction: '' },
      [
        '## 身份和出场\n（何时何地遇到主角，和主角谁强谁弱）',
        '## 想要',
        '## 怕失去',
        '## 信错了什么\n（他相信的错事，和为什么信）',
        '## 底线\n- 必守：\n- 可模糊：\n- 绝不碰：',
        '## 性格',
        '## 嘴（说话方式）',
        '## 记忆点',
        '## 外形',
        '## 关系',
        '## 当前状态\n（一行一条：- 第 N 章后：……）',
      ].join('\n\n') + '\n',
    )
  const front = { id: crypto.randomUUID(), name, aliases: [], kind, tags: [], related: [] }
  if (kind === '体系')
    return withFrontmatter(
      front,
      '## 概述\n\n## 规矩\n\n## 每一级\n| 境界 | 晋级条件 | 能做什么 | 做不到什么 | 被什么克制 | 代价 | 这一级的新矛盾 |\n|---|---|---|---|---|---|---|\n',
    )
  return withFrontmatter(front, '## 概述\n\n## 规矩\n\n## 限制和代价\n')
}

// ── 迁移：老书第一次打开时补齐结构，幂等，绝不碰 对话/ ──

export function migrateBook(book: Book): Book {
  const bookFile = join(book.dir, 'book.json')
  const meta = readJson<Record<string, unknown>>(bookFile, {})
  const fresh = meta.schema === SCHEMA

  for (const d of ['正文', '大纲/卷纲', '大纲/章纲', ...CODEX_KINDS.map((k) => `设定/${k}`), '材料', '.studio']) {
    mkdirSync(join(book.dir, d), { recursive: true })
  }
  for (const [rel, text] of Object.entries(TEMPLATES)) {
    const full = join(book.dir, rel)
    if (!existsSync(full)) writeAtomic(full, text)
  }
  const volFile = join(book.dir, VOLUMES_FILE)
  if (!existsSync(volFile)) {
    mkdirSync(join(book.dir, '正文', '第01卷'), { recursive: true })
    writeAtomic(volFile, JSON.stringify([{ dir: '第01卷', title: '第一卷' }], null, 2))
  }
  if (fresh) return book

  // 只在第一次升级时备份并改 book.json
  if (existsSync(bookFile) && !existsSync(`${bookFile}.bak`)) copyFileSync(bookFile, `${bookFile}.bak`)
  const next = { dailyGoal: 0, chapterWords: {}, ...meta, schema: SCHEMA }
  writeAtomic(bookFile, JSON.stringify(next, null, 2))
  return { ...book, ...(next as Partial<Book>), dir: book.dir }
}

// ── 读树 ──

function readVolumes(book: Book): VolumeMeta[] {
  const listed = readJson<VolumeMeta[]>(join(book.dir, VOLUMES_FILE), [])
  // 文件夹在、_卷.json 里没写的（比如人在 Finder 里建的），补在后面
  const dirs = readdirSync(join(book.dir, '正文'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
  const known = new Set(listed.map((v) => v.dir))
  return [
    ...listed.filter((v) => dirs.includes(v.dir)),
    ...dirs.filter((d) => !known.has(d)).map((d) => ({ dir: d, title: d })),
  ]
}

const CHAPTER_FILE = /^(\d{1,6})(?:-(.*))?\.md$/

// ── 记账标记（agent/ledger.ts 记）：书架要标出记账以后又改过的章，读放在这里，免得 content 和 ledger 互相 import ──

/** { 章号: { hash: 记账时那一版正文的 hash, at: 记账的时间 } }；那一版正文另存在 .studio/记账/NNNN.md */
export const LEDGER_FILE = '.studio/记账.json'
export type LedgerMark = { hash: string; at: number }

export function readLedger(book: Book): Record<string, LedgerMark> {
  const data = readJson<unknown>(join(book.dir, LEDGER_FILE), {})
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, LedgerMark>) : {}
}

/** 记账那一版正文另存在这里（agent/ledger.ts 写）：改稿以后重记时拿来比 */
export const ledgerTextFile = (num: number) => `.studio/记账/${pad4(num)}.md`

/** 去掉空白、标点以后的字 */
const wordsOf = (t: string) => t.replace(/[\s\p{P}\p{S}]/gu, '')

/**
 * 第 num 章现在的正文（去掉 frontmatter 和首尾空白）还算不算记账那一版：hash 对得上，或者和存下的那一版只差空白、标点。
 * 一键排版、换段改不了人物和伏笔，不该标「改过」，交接也不该为它再花一次记账的钱。只记了 hash 的老标记只认 hash。
 */
export function matchesRecord(book: Book, num: number, body: string, mark: LedgerMark): boolean {
  if (mark.hash === hashText(body)) return true
  const kept = readText(join(book.dir, ledgerTextFile(num)))
  return !!kept && hashText(kept) === mark.hash && wordsOf(kept) === wordsOf(body)
}

function readChapter(book: Book, volDir: string, file: string, marks: Record<string, LedgerMark>): ChapterNode | null {
  const m = CHAPTER_FILE.exec(file)
  if (!m) return null
  const full = join(book.dir, '正文', volDir, file)
  const { data, body } = splitFrontmatter(readText(full))
  const num = Number(m[1])
  const status = CHAPTER_STATUS.includes(data.status as ChapterStatus) ? (data.status as ChapterStatus) : '草稿'
  const outlineRel = `大纲/章纲/${pad4(num)}.md`
  // 记过账、现在的正文又和记账那一版对不上：「改过、资料没对」。没记过账的老章不标，免得满屏都是
  const mark = marks[num]
  const stale = !!mark && !matchesRecord(book, num, body.trim(), mark)
  return {
    path: `正文/${volDir}/${file}`,
    num,
    title: typeof data.title === 'string' && data.title ? data.title : (m[2] ?? `第${num}章`),
    status,
    chars: countWords(body).chars,
    outline: existsSync(join(book.dir, outlineRel)) ? outlineRel : undefined,
    ...(stale && { stale: true }),
  }
}

function titleOf(book: Book, rel: string): string {
  const { data, body } = splitFrontmatter(readText(join(book.dir, rel)))
  if (typeof data.name === 'string' && data.name) return data.name
  if (typeof data.title === 'string' && data.title) return data.title
  const h1 = /^#\s+(.+)$/m.exec(body)
  return h1?.[1].trim() ?? basename(rel, '.md')
}

/** 章纲「这章推到哪」下面第一行（去掉列表符号），书架上给作者认是哪一章 */
function outlineGoal(text: string): string {
  const m = /^##\s*这章推到哪[^\n]*\n+[ \t]*(?:[-*][ \t]*)?([^\n#][^\n]*)/m.exec(splitFrontmatter(text).body)
  return m ? m[1].trim().slice(0, 80) : ''
}

/** 大纲/章纲/ 下面、正文还没建的那几章（built：已经有正文的章号） */
function plannedChapters(book: Book, built: Set<number>): PlannedChapter[] {
  return mdFiles(join(book.dir, '大纲', '章纲'))
    .map((f) => /^(\d{1,6})\.md$/.exec(f))
    .filter((m): m is RegExpExecArray => !!m && !built.has(Number(m[1])))
    .map((m) => {
      const path = `大纲/章纲/${m[0]}`
      return { path, num: Number(m[1]), goal: outlineGoal(readText(join(book.dir, path))) }
    })
    .sort((a, b) => a.num - b.num)
}

export function readTree(book: Book): BookTree {
  const marks = readLedger(book)
  const volumes: VolumeNode[] = readVolumes(book).map((v) => ({
    dir: v.dir,
    title: v.title,
    chapters: mdFiles(join(book.dir, '正文', v.dir))
      .map((f) => readChapter(book, v.dir, f, marks))
      .filter((c): c is ChapterNode => !!c)
      .sort((a, b) => a.num - b.num),
  }))

  const codex = Object.fromEntries(
    CODEX_KINDS.map((kind) => [
      kind,
      mdFiles(join(book.dir, '设定', kind))
        .map((f): EntryNode => {
          const rel = `设定/${kind}/${f}`
          const { aliases, tags } = splitFrontmatter(readText(join(book.dir, rel))).data
          const list = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(Boolean) : [])
          return { path: rel, name: titleOf(book, rel), kind, aliases: list(aliases), tags: list(tags) }
        })
        .sort((a, b) => a.name.localeCompare(b.name, 'zh')),
    ]),
  ) as Record<CodexKind, EntryNode[]>

  const link = (rel: string): DocLink => ({ path: rel, title: titleOf(book, rel) })
  return {
    volumes,
    outline: {
      main: link('大纲/总纲.md'),
      volumes: mdFiles(join(book.dir, '大纲', '卷纲')).map((f) => link(`大纲/卷纲/${f}`)),
      planned: plannedChapters(book, new Set(volumes.flatMap((v) => v.chapters.map((c) => c.num)))),
    },
    codex,
    special: ['伏笔.md', '时间线.md', '作者要求.md', '大纲改动记录.md']
      .filter((f) => existsSync(join(book.dir, f)))
      .map(link),
    materials: mdFiles(join(book.dir, '材料')).map((f) => link(`材料/${f}`)),
  }
}

// ── 读写单个文件（人写；AI 不走这里） ──

export function readDoc(book: Book, rel: string): Doc {
  const full = safePath(book.dir, rel)
  if (!existsSync(full)) throw new Error(`文件不存在：${rel}`)
  return { path: rel, text: readFileSync(full, 'utf8'), mtime: statSync(full).mtimeMs }
}

export function writeDoc(book: Book, rel: string, text: string): Doc {
  const full = safePath(book.dir, rel)
  if (!rel.endsWith('.md')) throw new Error('只能写 .md 文件')
  autoSnapshot(book, rel, readText(full))
  writeAtomic(full, text)
  return { path: rel, text, mtime: statSync(full).mtimeMs }
}

// ── 新建 ──

export function allChapters(book: Book): ChapterNode[] {
  return readTree(book).volumes.flatMap((v) => v.chapters)
}

export function createVolume(book: Book, title: string): string {
  const vols = readVolumes(book)
  let n = vols.length + 1
  while (existsSync(join(book.dir, '正文', `第${String(n).padStart(2, '0')}卷`))) n++
  const dir = `第${String(n).padStart(2, '0')}卷`
  mkdirSync(join(book.dir, '正文', dir), { recursive: true })
  writeAtomic(join(book.dir, VOLUMES_FILE), JSON.stringify([...vols, { dir, title: title.trim() || dir }], null, 2))
  return dir
}

export interface ChapterPlan {
  num: number
  path: string
  title: string
  volumeDir: string
  volumeTitle: string
}

/**
 * 还没建的第 num 章该放哪、叫什么，不写盘：写手给这章交稿时出一条「新建第 N 章」的提议，作者接受才建出来。
 * 只能是接着往下的那一章（免得章号中间空出来），放在最后一卷；文件名和 createChapter 建的一样。
 * 做不了的返回 error，话是说给模型听的：为什么不行、下一步怎么办。
 */
export function planChapter(book: Book, num: number, title?: string): ChapterPlan | { error: string } {
  const nums = allChapters(book).map((c) => c.num)
  if (nums.includes(num)) return { error: `第 ${num} 章已经有了` }
  const last = Math.max(0, ...nums)
  if (num !== last + 1)
    return {
      error: last
        ? `第 ${num} 章还没建，而且不是接着往下的那一章：现在最后一章是第 ${last} 章。要写新的一章就写第 ${last + 1} 章；要跳着写，请作者先在左边把第 ${num} 章建好。`
        : `第 ${num} 章还没建，书里一章都还没有：从第 1 章写起；要跳着写，请作者先在左边把第 ${num} 章建好。`,
    }
  const vol = readVolumes(book).at(-1)
  if (!vol) return { error: '这本书还没有卷：请作者先在左边建一卷（右键「新建一卷」），再写章节。' }
  // 模型给的章名可能带着「第1章」，去掉，免得标题里出现两遍
  const name =
    title
      ?.trim()
      .replace(/^第\s*[0-9零一二三四五六七八九十百千]+\s*章[\s:：、.]*/, '')
      .trim() || `第${num}章`
  return {
    num,
    path: `正文/${vol.dir}/${pad4(num)}-${safeFileName(name)}.md`,
    title: name,
    volumeDir: vol.dir,
    volumeTitle: vol.title,
  }
}

/** 一章的文件内容：frontmatter（和 createChapter 建的一样）+ 正文 */
export const chapterFile = (title: string, body: string) =>
  withFrontmatter({ id: crypto.randomUUID(), title, status: '草稿' }, body.trim() ? `${body.trim()}\n` : '')

export function createChapter(book: Book, volumeDir?: string, title?: string): string {
  const vols = readVolumes(book)
  const dir = volumeDir ?? vols.at(-1)?.dir ?? createVolume(book, '第一卷')
  safePath(book.dir, `正文/${dir}`)
  const num = Math.max(0, ...allChapters(book).map((c) => c.num)) + 1
  const name = title?.trim() || `第${num}章`
  const rel = `正文/${dir}/${pad4(num)}-${safeFileName(name)}.md`
  writeAtomic(safePath(book.dir, rel), chapterFile(name, ''))
  return rel
}

export function createOutline(book: Book, chapterNum: number): string {
  const rel = `大纲/章纲/${pad4(chapterNum)}.md`
  const full = safePath(book.dir, rel)
  if (!existsSync(full))
    writeAtomic(
      full,
      withFrontmatter(
        { chapter: chapterNum, source: '作者', approved: false },
        '## 这章推到哪\n\n## 发生什么\n\n## 停在哪\n\n## 读者这时最想知道什么（可空）\n\n## 伏笔\n',
      ),
    )
  return rel
}

/** 卷纲：大纲/卷纲/<卷目录>.md。卷改名只改标题不改目录，所以文件名不会变。已有的不覆盖 */
export function createVolumeOutline(book: Book, volumeDir: string): string {
  const vol = readVolumes(book).find((v) => v.dir === volumeDir)
  if (!vol) throw new Error(`没有这一卷：${volumeDir}`)
  const rel = `大纲/卷纲/${volumeDir}.md`
  const full = safePath(book.dir, rel)
  if (!existsSync(full))
    writeAtomic(
      full,
      [
        `# ${vol.title} 卷纲`,
        '## 这卷的终点',
        '## 主要对手 / 阻力',
        '## 地图 / 主要场所',
        '## 这卷开的线\n（先开的后关）',
        '## 主角这卷变了什么\n（实力 / 关系 / 想法）',
        '## 卷末高潮\n（落在主线上）',
        '## 节拍\n（一行一件事）\n1. ',
      ].join('\n\n') + '\n',
    )
  return rel
}

export function createEntry(book: Book, kind: CodexKind, name: string, preset?: EntryPreset): string {
  if (!CODEX_KINDS.includes(kind)) throw new Error(`没有这个设定类别：${kind}`)
  if (preset && !ENTRY_PRESETS.includes(preset)) throw new Error(`没有这个预设：${preset}`)
  const clean = name.trim()
  if (!clean) throw new Error('名字不能为空')
  const rel = `设定/${kind}/${safeFileName(clean)}.md`
  const full = safePath(book.dir, rel)
  if (existsSync(full)) throw new Error(`「${clean}」已经有了`)
  writeAtomic(full, entryTemplate(kind, clean, preset))
  return rel
}

// ── 改名 / 状态 / 删除 ──

/** 章节改名：frontmatter title + 文件名一起改；设定改名：name + 文件名；其他只改文件名。返回新路径 */
export function renameDoc(book: Book, rel: string, title: string): string {
  const clean = title.trim()
  if (!clean) throw new Error('名字不能为空')
  const full = safePath(book.dir, rel)
  const text = readText(full)
  let nextRel: string
  if (rel.startsWith('正文/')) {
    const m = CHAPTER_FILE.exec(basename(rel))
    if (!m) throw new Error(`认不出章号：${rel}`)
    writeAtomic(full, patchFrontmatter(text, { title: clean }))
    nextRel = `${dirname(rel)}/${m[1]}-${safeFileName(clean)}.md`
  } else if (rel.startsWith('设定/')) {
    writeAtomic(full, patchFrontmatter(text, { name: clean }))
    nextRel = `${dirname(rel)}/${safeFileName(clean)}.md`
  } else {
    nextRel = `${dirname(rel)}/${safeFileName(clean)}.md`
  }
  if (nextRel !== rel) {
    const target = safePath(book.dir, nextRel)
    if (existsSync(target)) throw new Error(`已经有同名文件了：${nextRel}`)
    renameSync(full, target)
  }
  return nextRel
}

export function renameVolume(book: Book, dir: string, title: string) {
  const vols = readVolumes(book).map((v) => (v.dir === dir ? { ...v, title: title.trim() || v.title } : v))
  writeAtomic(join(book.dir, VOLUMES_FILE), JSON.stringify(vols, null, 2))
}

export function setChapterStatus(book: Book, rel: string, status: ChapterStatus) {
  if (!CHAPTER_STATUS.includes(status)) throw new Error(`没有这个状态：${status}`)
  const full = safePath(book.dir, rel)
  writeAtomic(full, patchFrontmatter(readText(full), { status }))
}

const TRASH_DIR = join('.studio', '回收站')

/** 删除 = 挪进 .studio/回收站，文件名带上时间，随时能捞回来。返回在回收站里的文件名（文件本来就没有就是 undefined） */
export function trashDoc(book: Book, rel: string): string | undefined {
  const full = safePath(book.dir, rel)
  if (!existsSync(full)) return undefined
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  let name = `${stamp}-${rel.replace(/\//g, '__')}`
  // 同一毫秒删两次同一路径（删了、建了、又删）：名字后面加序号，别把前一份盖掉
  for (let n = 2; existsSync(join(book.dir, TRASH_DIR, name)); n++) name = `${stamp}-${n}-${rel.replace(/\//g, '__')}`
  const target = join(book.dir, TRASH_DIR, name)
  mkdirSync(dirname(target), { recursive: true })
  renameSync(full, target)
  return name
}

/** 把回收站里的一个文件挪回原处（撤销删除用）。回收站里没有了（作者清过）就返回 false；原处已经有文件就抛错 */
export function untrashDoc(book: Book, name: string, rel: string): boolean {
  if (!name || name.includes('/') || name.includes('..')) return false
  const from = join(book.dir, TRASH_DIR, name)
  if (!existsSync(from)) return false
  const full = safePath(book.dir, rel)
  if (existsSync(full)) throw new Error(`原处已经有 ${rel} 了，没法放回去`)
  mkdirSync(dirname(full), { recursive: true })
  renameSync(from, full)
  return true
}

// ── 拖拽排序：按新顺序重编全书章号，同号章纲跟着走 ──

export function reorder(book: Book, layout: { dir: string; chapters: string[] }[]): { from: string; to: string }[] {
  const vols = readVolumes(book)
  const byDir = new Map(vols.map((v) => [v.dir, v]))
  if (layout.some((l) => !byDir.has(l.dir))) throw new Error('排序里有不认识的卷')
  const current = allChapters(book)
  const known = new Map(current.map((c) => [c.path, c]))
  const listed = layout.flatMap((l) => l.chapters)
  if (listed.length !== current.length || listed.some((p) => !known.has(p)))
    throw new Error('排序和现有章节对不上，刷新一下再拖')

  // 先全部挪到临时名，再挪到新位置，避免互相覆盖
  type Move = { from: string; tmp: string; to: string; outlineFrom?: string; outlineTmp?: string; outlineTo?: string }
  const moves: Move[] = []
  let n = 0
  for (const l of layout) {
    for (const path of l.chapters) {
      n++
      const c = known.get(path)!
      const m = CHAPTER_FILE.exec(basename(path))!
      const to = `正文/${l.dir}/${pad4(n)}${m[2] ? `-${m[2]}` : ''}.md`
      const move: Move = { from: path, tmp: `${path}.reorder-tmp`, to }
      if (c.outline && c.num !== n)
        Object.assign(move, {
          outlineFrom: c.outline,
          outlineTmp: `${c.outline}.reorder-tmp`,
          outlineTo: `大纲/章纲/${pad4(n)}.md`,
        })
      moves.push(move)
    }
  }
  const abs = (rel: string) => safePath(book.dir, rel)
  for (const m of moves) {
    if (m.from !== m.to) renameSync(abs(m.from), abs(m.tmp))
    if (m.outlineFrom) renameSync(abs(m.outlineFrom), abs(m.outlineTmp!))
  }
  for (const m of moves) {
    if (m.from !== m.to) {
      mkdirSync(dirname(abs(m.to)), { recursive: true })
      renameSync(abs(m.tmp), abs(m.to))
    }
    if (m.outlineFrom) {
      const text = readText(abs(m.outlineTmp!))
      renameSync(abs(m.outlineTmp!), abs(m.outlineTo!))
      writeAtomic(abs(m.outlineTo!), patchFrontmatter(text, { chapter: Number(basename(m.outlineTo!, '.md')) }))
    }
  }
  // 卷顺序也按拖完的样子存
  writeAtomic(
    join(book.dir, VOLUMES_FILE),
    JSON.stringify(
      layout.map((l) => byDir.get(l.dir)!),
      null,
      2,
    ),
  )
  return moves.flatMap((m) => [
    ...(m.from !== m.to ? [{ from: m.from, to: m.to }] : []),
    ...(m.outlineFrom ? [{ from: m.outlineFrom, to: m.outlineTo! }] : []),
  ])
}

export { relOf }

// ── 编辑器存正文：只换正文，frontmatter 用盘上最新的（树里改状态不会被编辑器冲掉）；顺手记今日码字 ──

const STATS_FILE = '.studio/统计.json'
const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function readStats(book: Book): { today: number } {
  const stats = readJson<Record<string, number>>(join(book.dir, STATS_FILE), {})
  return { today: stats[today()] ?? 0 }
}

export function writeBody(book: Book, rel: string, body: string): { doc: Doc; today: number } {
  const full = safePath(book.dir, rel)
  if (!rel.endsWith('.md')) throw new Error('只能写 .md 文件')
  const before = readText(full)
  const old = splitFrontmatter(before)
  const text = old.rawFront === null ? body : `---\n${old.rawFront}\n---\n${body}`
  autoSnapshot(book, rel, before)
  writeAtomic(full, text)

  // 今日码字只记正文章节、只记净增（删字不倒扣，免得改稿日显示负数）
  let todayCount = readStats(book).today
  if (rel.startsWith('正文/')) {
    const delta = countWords(body).chars - countWords(old.body).chars
    if (delta > 0) {
      const statsPath = join(book.dir, STATS_FILE)
      const stats = readJson<Record<string, number>>(statsPath, {})
      todayCount = (stats[today()] ?? 0) + delta
      stats[today()] = todayCount
      writeAtomic(statsPath, JSON.stringify(stats, null, 2))
    }
  }
  return { doc: { path: rel, text, mtime: statSync(full).mtimeMs }, today: todayCount }
}

/** 表单改 frontmatter：只动给的字段，保留注释和顺序 */
export function patchFront(book: Book, rel: string, patch: Record<string, unknown>): Doc {
  const full = safePath(book.dir, rel)
  const text = patchFrontmatter(readText(full), patch)
  writeAtomic(full, text)
  return { path: rel, text, mtime: statSync(full).mtimeMs }
}

export function markPublished(book: Book, rel: string, platform: string) {
  const full = safePath(book.dir, rel)
  const { data } = splitFrontmatter(readText(full))
  const prev =
    data.publishedTo && typeof data.publishedTo === 'object' ? (data.publishedTo as Record<string, string>) : {}
  const day = new Date().toLocaleDateString('zh-CN')
  writeAtomic(full, patchFrontmatter(readText(full), { publishedTo: { ...prev, [platform]: day }, status: '已发布' }))
}
