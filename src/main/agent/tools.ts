// agent 的工具。这一组全是只读的：读书里的文件、搜全书、取一章的上下文。
// 所有路径都过 safePath：只认书文件夹里的相对路径，../、绝对路径、机器区一律拒绝。
// 没有任何写盘工具——改稿只能走「提议」（下面的 makeProposeTools），由作者在界面里点接受才落盘。

import { tool } from '@langchain/core/tools'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { z } from 'zod'
import type { Book, ChapterNode } from '@shared/types'
import { countWords, splitFrontmatter } from '@shared/text'
import { readTree } from '../content'
import { cleanRel, safePath } from '../paths'
import { annotateProposal, EditError, proposeDelete, proposeEdit, proposeNewFile, type AutoOutcome } from '../proposals'
import { checkSummary } from '../refs/check'
import { chapterMaterials, contextText } from './brief'
import { findMethod, loadMethods } from '../methods'
import { readTrash, trashEntries } from './lookup'
import type { ProposalCard, RefCheck } from '@shared/types'

const MAX_READ = 12_000

function walk(book: Book, dir = ''): string[] {
  const full = dir ? safePath(book.dir, dir) : book.dir
  const out: string[] = []
  for (const e of readdirSync(full, { withFileTypes: true })) {
    if (e.name.startsWith('.') || (!dir && ['对话', 'book.json', 'book.json.bak'].includes(e.name))) continue
    const rel = dir ? `${dir}/${e.name}` : e.name
    if (e.isDirectory()) out.push(...walk(book, rel))
    else if (e.name.endsWith('.md')) out.push(rel)
  }
  return out
}

// 记账以后又改过的章带上「改过，资料没对」：主助手看得到，好提醒作者重新记账
const chapterLine = (c: ChapterNode) =>
  `${c.path}｜第${c.num}章 ${c.title}｜${c.status}｜${c.chars}字${c.stale ? '｜改过，资料没对' : ''}`

/** list_files 给了目录：只列这个目录下的文件（章节带上章号、标题、状态、字数），空的就直说 */
function listDir(book: Book, dir: string): string {
  const full = safePath(book.dir, dir)
  if (!existsSync(full)) return `没有 ${dir} 这个目录。不填 dir 看全书`
  if (!statSync(full).isDirectory()) return `${dir} 是文件，不是目录：用 read_file 读它`
  const files = walk(book, dir)
  if (!files.length) return dir.startsWith('正文/') ? `${dir} 下面还没有章节` : `${dir} 下面还没有文件`
  const chapters = new Map(readTree(book).volumes.flatMap((v) => v.chapters.map((c) => [c.path, c] as const)))
  return [
    `${dir} 下面 ${files.length} 个文件：`,
    ...files.map((f) => `  ${chapters.has(f) ? chapterLine(chapters.get(f)!) : f}`),
  ].join('\n')
}

/**
 * 以前的审稿报告（材料/ 下文件名带「审稿」「审查」「review」的）：审稿员、修稿看不到。
 * 材料里别的照样能看（作者查来的资料、笔记，判断行业常识用得上）。
 * 藏起来是因为 11-08 真跑时审稿员搜到旧报告就照抄，交上来的 30 条差不多就是那份报告：看不出它自己能查出什么，
 * 旧报告还是对着旧稿写的（照它摘的引文被退回了 6 条）。提示词里叫它别抄只是劝，看不到才拦得住。
 */
export const isOldReview = (rel: string) =>
  rel.startsWith('材料/') && /审稿|审查|review/i.test(rel.split('/').pop() ?? '')
export const OLD_REVIEW_NOTE = '这是以前的审稿报告，审稿时不看：它对着旧稿写的，照抄就不是另一双眼睛了。自己审。'

/** 读的工具藏起哪些文件（审稿员、修稿藏起以前的审稿报告）；hideNote 是读到藏起来的文件时回的那句 */
export interface ReadOptions {
  hide?: (rel: string) => boolean
  hideNote?: string
}

/** libraryRoot：书库根目录，read_method 要读作者自己的方法卡；不传就只有内置卡。opts.hide：这几个文件目录不列、读不到、搜不到 */
export function makeReadTools(book: Book, libraryRoot?: string, opts: ReadOptions = {}) {
  // 先把路径理顺再认（「./材料/x」「材料/../材料/x」都算）；回收站里的按删之前的路径认
  const hidden = (rel: string) => {
    if (!opts.hide) return false
    const p = cleanRel(rel) ?? rel
    const from = p.startsWith('回收站/') ? trashEntries(book).find((t) => t.name === p)?.from : undefined
    return opts.hide(from ?? p)
  }
  // 目录里藏起来的那几行不列（行里带着它的路径）
  const unlisted = (text: string) => {
    if (!opts.hide) return text
    const gone = walk(book).filter(hidden)
    return text
      .split('\n')
      .filter((l) => !gone.some((p) => l.includes(p)))
      .join('\n')
  }
  const listFiles = tool(
    async ({ dir }) => {
      if (dir?.replace(/\/+$/, '')) return unlisted(listDir(book, dir.replace(/\/+$/, '')))
      const tree = readTree(book)
      const lines: string[] = [`书：《${book.name}》`]
      if (book.intro?.trim()) lines.push(`  简介：${book.intro.trim().slice(0, 300)}`)
      if (book.tags?.length) lines.push(`  标签：${book.tags.join('、')}`)
      lines.push('正文：')
      for (const v of tree.volumes) {
        lines.push(`  ${v.title}（${v.dir}）${v.chapters.length ? '' : '：还没有章节'}`)
        for (const c of v.chapters) lines.push(`    ${chapterLine(c)}${c.outline ? '｜有章纲' : ''}`)
      }
      if (!tree.volumes.length) lines.push('  还没有卷')
      // 章纲写了、章节还没建的也列出来（和书架「大纲 › 还没写的章」是同一份）：写手照样能写（write_chapter），交稿时新建这章
      lines.push('大纲：', `  ${tree.outline.main.path}`, ...tree.outline.volumes.map((d) => `  ${d.path}`))
      lines.push(...tree.outline.planned.map((o) => `  ${o.path}｜第${o.num}章的章纲，这章还没建`))
      lines.push('设定：')
      for (const [kind, list] of Object.entries(tree.codex))
        if (list.length)
          lines.push(
            `  ${kind}：${list.map((e) => `${e.name}${e.aliases.length ? `（又叫${e.aliases.join('、')}）` : ''} → ${e.path}`).join('；')}`,
          )
      lines.push(
        '其他：',
        ...tree.special.map((d) => `  ${d.path}`),
        ...tree.materials.filter((d) => !hidden(d.path)).map((d) => `  ${d.path}`),
      )
      // 回收站：删掉的章节和卡片，read_file 能读
      const trash = trashEntries(book).filter((t) => !hidden(t.name))
      if (trash.length)
        lines.push(
          `回收站（${trash.length} 个，read_file 能读）：`,
          ...trash.slice(0, 10).map((t) => `  ${t.name}｜原来是 ${t.from}｜${t.at} 删的`),
        )
      return lines.join('\n')
    },
    {
      name: 'list_files',
      description:
        '列出这本书的全部文件：卷章（路径、章号、标题、状态、字数）、大纲、设定条目（名字、别名、路径）、伏笔/时间线/作者要求。先用它找路径。',
      schema: z.object({ dir: z.string().optional().describe('只看某个目录，如 正文/第01卷；不填看全部') }),
    },
  )

  const readFile = tool(
    async ({ path, offset }) => {
      if (hidden(path)) return opts.hideNote ?? `「${path}」这回不给看`
      const trashed = path.startsWith('回收站/') ? readTrash(book, path) : undefined
      if (trashed === null) return `回收站里没有这个：${path}（list_files 末尾列着回收站里有什么）`
      const full = trashed === undefined ? safePath(book.dir, path) : ''
      if (trashed === undefined && !existsSync(full)) return `没有这个文件：${path}（用 list_files 看看路径）`
      const text = trashed ?? readFileSync(full, 'utf8')
      const start = Math.max(0, offset ?? 0)
      const part = text.slice(start, start + MAX_READ)
      const more =
        start + MAX_READ < text.length
          ? `\n\n（文件还有 ${text.length - start - MAX_READ} 字没读，用 offset=${start + MAX_READ} 接着读）`
          : ''
      return `【${path}】共 ${countWords(splitFrontmatter(text).body).chars} 字\n${part}${more}`
    },
    {
      name: 'read_file',
      description:
        '读书里的一个文件（正文章节、大纲、设定卡、伏笔表等），也能读 list_files 列出的回收站里的文件。长文件分段读。',
      schema: z.object({
        path: z.string().describe('书内相对路径，如 正文/第01卷/0001-头天上工.md'),
        offset: z.number().int().optional().describe('从第几个字开始读，默认 0'),
      }),
    },
  )

  const search = tool(
    async ({ query, scope }) => {
      const files = walk(book).filter((f) => (!scope || f.startsWith(scope)) && !hidden(f))
      const hits: string[] = []
      for (const f of files) {
        const lines = readFileSync(safePath(book.dir, f), 'utf8').split('\n')
        lines.forEach((line, i) => {
          if (hits.length < 60 && line.includes(query)) hits.push(`${f}:${i + 1}：${line.trim().slice(0, 120)}`)
        })
      }
      if (!hits.length) return `全书没找到「${query}」`
      return `找到 ${hits.length}${hits.length >= 60 ? '+' : ''} 处（按文件顺序；正文按章号排）：\n${hits.join('\n')}`
    },
    {
      name: 'search',
      description: '在全书里搜一个词（原文精确匹配），返回 文件:行号：那一行。找人物第一次出场、某个设定在哪写过时用。',
      schema: z.object({
        query: z.string().min(1).describe('要搜的词'),
        scope: z.string().optional().describe('只搜某个目录，如 正文/ 或 设定/角色/'),
      }),
    },
  )

  // 和作者打开章节时附带的、写手拿到的是同一份「一章的资料」（brief.ts）；作者要求已经在系统提示里，不重复
  const getContext = tool(
    async ({ chapter }) => {
      const m = chapterMaterials(book, chapter)
      return m
        ? contextText(m)
        : `第 ${chapter} 章还没建（list_files 能看到有哪些章）。要写这章就调 write_chapter，章节还没建也能写。`
    },
    {
      name: 'get_context',
      description:
        '取某一章的资料：章纲、点到的设定卡、人物当前状态、没兑现的伏笔、本卷卷纲、下一章开头。商量或改某章之前先调它。',
      schema: z.object({ chapter: z.number().int().positive().describe('章号') }),
    },
  )

  // 方法资料库：系统提示里只有目录，要用时读整张卡（卡里有正面例子）
  const readMethod = tool(
    async ({ id }) => {
      const cards = loadMethods(libraryRoot)
      const c = findMethod(cards, id)
      return c ? c.text : `没有这张方法卡：${id}。有这些：${cards.map((x) => `${x.id}（${x.name}）`).join('、')}`
    },
    {
      name: 'read_method',
      description: '读方法资料库里的一张卡（怎么做、正面例子、容易用错）。系统提示里的「方法资料库」目录列了有哪些卡。',
      schema: z.object({ id: z.string().min(1).describe('卡的 id 或名字，如 seven-point、金手指卡') }),
    },
  )

  return [listFiles, readFile, search, getContext, readMethod]
}

// ── 提议工具：不写盘，只生成一条待作者审阅的提议 ──

/**
 * 一轮里提议没成（find 不唯一、表格改坏了之类）能退回重提几次，免得烧额度。按文件算：
 * 记账员同一轮常常伏笔表、时间线各提错一次，一共只给两次的话，后提错的那个就再没机会改了。
 */
export const FAILS_PER_FILE = 2
/** 一轮里所有文件合计最多失败几次 */
export const FAILS_PER_TURN = 5

export interface ProposeOptions {
  /** 只许提议这些路径（记账员只能动大纲、设定、伏笔、时间线） */
  allow?: RegExp
  /** 被拒时说「X 只能改……」里的 X */
  who?: string
  /** 提议存好后和资料库里的参考书对照（调用方传进来，refs/check.ts）：查出来的存进提议、告诉模型 */
  check?: (path: string, text: string) => RefCheck | null
  /** 给不给 propose_delete（只有主助手有：作者跟它说要删什么；记账员只管记账，不删东西） */
  canDelete?: boolean
}

/** 提议存好以后交给调用方：会话里显示卡片；自动模式下调用方顺手替作者应用，告诉这里结果 */
export type OnCard = (card: ProposalCard) => AutoOutcome | void

/** 提议交上去以后回给模型的话：自动模式应用了就照实说，没应用说为什么 */
export function submitted(auto: AutoOutcome | void, what: string): string {
  if (auto?.applied) return `自动模式：${what}已经直接应用了，作者没审（改前改后都存了快照，作者能一键撤销）。`
  if (auto) return `${what}已提交给作者审阅（自动模式没直接应用：${auto.why}）。`
  return `${what}已提交给作者审阅。`
}

export function makeProposeTools(book: Book, threadId: string, onCard: OnCard, opts: ProposeOptions = {}) {
  // 这一轮每个文件失败了几次、一共失败了几次（按规范化以后的路径记）
  const fails = new Map<string, number>()
  let total = 0
  const failsOf = (path: string) => fails.get(path) ?? 0
  const failed = (path: string) => fails.set(path, failsOf(path) + 1)
  const turnOver = () => total >= FAILS_PER_TURN
  const fileOver = (path: string) => failsOf(path) >= FAILS_PER_FILE

  /** 路径先规范化：查归不归它管、存进提议都用规范化以后的；跑出书外的直接拒 */
  const where = (raw: string): { path: string } | { denied: string } => {
    const path = cleanRel(raw)
    if (!path) return { denied: `路径不能跳出书文件夹：${raw}。用书内的相对路径，如 设定/角色/名字.md` }
    if (opts.allow && !opts.allow.test(path))
      return { denied: `${opts.who ?? '你'}只能对 大纲/、设定/、伏笔.md、时间线.md 提议修改，${path} 不归你管。` }
    return { path }
  }
  const guard = <T>(path: string, fn: () => T): T | string => {
    if (turnOver()) return `这一轮提议已经失败 ${total} 次了，别再试。把你想怎么改直接写在回复里给作者看。`
    if (fileOver(path))
      return `${path} 这一轮已经提错 ${FAILS_PER_FILE} 次了，别再提这个文件，把它想怎么改直接写在回复里给作者看；别的文件照常能提。`
    try {
      return fn()
    } catch (e) {
      if (!(e instanceof EditError)) throw e
      failed(path)
      total++
      const left = turnOver()
        ? '（这一轮提议的机会用完了，别再提了，把改法写在回复里）'
        : fileOver(path)
          ? `（${path} 的机会用完了，别再提这个文件，把它的改法写在回复里；别的文件照常能提）`
          : '（改好再提一次）'
      return `提议没成：${e.message}${left}`
    }
  }

  /** 和参考书对照：查出来的存进提议，返回给模型的一句提醒 */
  const noted = (id: string, path: string, text: string) => {
    const c = opts.check?.(path, text)
    if (!c) return ''
    annotateProposal(book, id, { refCheck: c })
    const s = checkSummary(c)
    return s ? `\n注意：${s}。作者审阅时会看到；参考书只学手法，人名和原句要换成这本书自己的。` : ''
  }

  const edit = tool(
    async ({ path: raw, edits, rationale }) => {
      const w = where(raw)
      if ('denied' in w) return w.denied
      const { path } = w
      return guard(path, () => {
        const p = proposeEdit(book, path, edits, rationale, threadId)
        const warn = noted(p.id, path, edits.map((e) => e.replace).join('\n'))
        const auto = onCard({ id: p.id, path, kind: 'edit', count: edits.length, rationale })
        const done = submitted(auto, `${path} 的 ${edits.length} 处修改（id=${p.id}）`)
        return `${done}${auto?.applied ? '' : '作者会逐处接受或拒绝，结果下一轮告诉你。'}不用再贴一遍改动。${warn}`
      })
    },
    {
      name: 'propose_edit',
      description:
        '提议修改书里一个已有文件（正文、大纲、设定…）。不会直接改，作者看过逐处接受才生效。每处 find 必须一字不差摘自原文且在文件里只出现一次（带够前后文）；replace 是改成什么。一次提一个文件，改多处就给多个 edit。',
      schema: z.object({
        path: z.string().describe('书内相对路径'),
        edits: z
          .array(
            z.object({
              find: z.string().min(1),
              replace: z.string(),
              reason: z.string().optional().describe('这一处为什么这么改，一句话'),
            }),
          )
          .min(1)
          .max(30),
        rationale: z.string().describe('整体为什么改，一句话，作者会在审阅横幅上看到'),
      }),
    },
  )

  const newFile = tool(
    async ({ path: raw, content, rationale }) => {
      const w = where(raw)
      if ('denied' in w) return w.denied
      const { path } = w
      return guard(path, () => {
        const p = proposeNewFile(book, path, content, rationale, threadId)
        const warn = noted(p.id, path, content)
        const auto = onCard({ id: p.id, path, kind: 'new', count: 1, rationale })
        return `${submitted(auto, `新文件 ${path}（id=${p.id}）`)}${warn}`
      })
    },
    {
      name: 'propose_new_file',
      description:
        '提议新建一个文件，如新角色卡（设定/角色/名字.md）、下一章章纲（大纲/章纲/0012.md）。作者看过点接受才建。正文下的新章节不用它：调 write_chapter，章节还没建也能写。',
      schema: z.object({
        path: z.string().describe('书内相对路径，必须在 大纲/ 设定/ 材料/ 下，以 .md 结尾'),
        content: z.string().describe('完整内容（设定卡带 frontmatter）'),
        rationale: z.string().describe('为什么建，一句话'),
      }),
    },
  )

  const remove = tool(
    async ({ paths, rationale }) => {
      if (turnOver())
        return `这一轮提议已经失败 ${total} 次了，别再试。告诉作者要删哪几个文件，让作者自己在左边右键删。`
      const lines: string[] = []
      const list: string[] = []
      for (const raw of new Set(paths.map((x) => x.trim()).filter(Boolean))) {
        const w = where(raw)
        if ('denied' in w) lines.push(`- ${raw}：没提成，${w.denied}`)
        else if (!list.includes(w.path)) list.push(w.path)
      }
      let ok = 0
      for (const path of list) {
        if (fileOver(path)) {
          lines.push(`- ${path}：没提成，这个文件这一轮已经提错 ${FAILS_PER_FILE} 次了，别再提`)
          continue
        }
        try {
          const p = proposeDelete(book, path, rationale, threadId)
          ok++
          const auto = onCard({ id: p.id, path, kind: 'delete', count: 1, rationale })
          const state = auto?.applied
            ? '自动模式直接删了（挪进了回收站，作者能一键撤销）'
            : auto
              ? `等作者审（自动模式没直接删：${auto.why}）`
              : '等作者审'
          lines.push(`- ${path}：${state}（id=${p.id}）`)
        } catch (e) {
          if (!(e instanceof EditError)) throw e
          failed(path)
          lines.push(`- ${path}：没提成，${e.message}`)
        }
      }
      // 一个都没提成算这一轮失败一次（一次列了好几个错的，不一下子把额度用光）
      if (!ok) total++
      return [
        `提议删除 ${list.length} 个文件，提成了 ${ok} 个：`,
        ...lines,
        ok
          ? '删除都是挪进这本书的回收站，能找回。等作者审的，作者点了「删掉」才删，结果下一轮告诉你；没删之前文件还在。'
          : '',
      ]
        .filter(Boolean)
        .join('\n')
    },
    {
      name: 'propose_delete',
      description:
        '提议删除书里的文件：章节（正文/卷/章.md）、章纲、卷纲、设定卡、材料。不会直接删，作者看过点「删掉」才删，删了挪进回收站能找回。一次可以列好几个。只在作者要你删、或者问过作者同意了才用。总纲、作者要求、伏笔表、时间线不能删；伏笔表、时间线里的行也别删，伏笔不用了就把状态改成「作废」。删章节时它的章纲不会跟着删，要删一起列上。',
      schema: z.object({
        paths: z
          .array(z.string().min(1))
          .min(1)
          .max(30)
          .describe('要删的文件，书内相对路径（list_files 里列的），一次可以好几个'),
        rationale: z.string().describe('为什么删，一句话，作者审阅时看到'),
      }),
    },
  )

  return opts.canDelete ? [edit, newFile, remove] : [edit, newFile]
}
