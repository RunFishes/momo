// 资料库（参考书）给模型的那一面：系统提示里一本书一行的书目，加两个只读工具。
//
// 原则和「只读的柜子」一样：默认不往上下文里塞，但要读得到。
//   书目（refIndex）：一本一行，写明有哪几份档案、这本书勾了参考它的什么；每轮一样，缓存能命中。
//   read_reference：读一份档案、指纹、目录或某一章原文（长的分页）。
//   search_reference：在原文里找一个词出现在哪几章（看人家怎么写某个场面用）。
// 参考书只学手法：书目开头写明人名、设定、情节和原句都不许搬；写手的稿子交上来程序还会查（refs/check.ts）。
// 不 import electron：书库根目录由调用方传进来。

import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import { REF_PARTS, type Book, type RefPart } from '@shared/types'
import { describeFingerprint } from '../refs/fingerprint'
import {
  findRef,
  listRefs,
  profilesOf,
  readProfile,
  readRefChapter,
  searchRef,
  tocLines,
  type RefBook,
} from '../refs/store'

/** 一次最多给多少字，长的分页 */
const PAGE = 12_000
/** 书目最多列几本 */
const INDEX_MAX = 30

function page(text: string, offset = 0): string {
  const start = Math.max(0, offset)
  const part = text.slice(start, start + PAGE)
  return start + PAGE < text.length
    ? `${part}\n\n（还有 ${text.length - start - PAGE} 字没给，用 offset=${start + PAGE} 接着读）`
    : part
}

const wan = (n: number) => (n >= 10_000 ? `${Math.round(n / 10_000)}万字` : `${n}字`)

/** 这本书勾了参考这本参考书的哪几样 */
export const boundParts = (book: Book, ref: RefBook): RefPart[] =>
  REF_PARTS.filter((p) => book.refs?.[p]?.includes(ref.id))

/** 系统提示里的书目；资料库是空的就是空字符串 */
export function refIndex(book: Book, root?: string): string {
  const refs = root ? listRefs(root) : []
  if (!refs.length) return ''
  const lines = refs.slice(0, INDEX_MAX).map((r) => {
    const parts = profilesOf(r)
    const bound = boundParts(book, r)
    return `- 《${r.title}》${r.author ?? ''}｜${wan(r.chars)} ${r.chapters}章｜档案：${parts.length ? parts.join('、') : '还没蒸馏'}${bound.length ? `｜这本书参考它的：${bound.join('、')}` : ''}`
  })
  return [
    '<参考书>（作者导进资料库的别人的小说，只用来学手法：人名、地名、设定名词、原句不许搬进这本书，情节链和成套的人物关系也不许照搬（套路、题材、抽象的关系可以借）。读档案、目录、原文用 read_reference，找某个词出现在哪用 search_reference。作者勾了参考的：排大纲前先读它的结构档案，搭设定前先读它的设定档案；没勾的作者点名了才看。作者要你写出、背诵、续写参考书原文的，只给梗概和手法笔记；回复里引用原文一次最多一两句）',
    ...lines,
    refs.length > INDEX_MAX ? `（还有 ${refs.length - INDEX_MAX} 本没列出来）` : '',
    '</参考书>',
  ]
    .filter(Boolean)
    .join('\n')
}

function overview(book: Book, r: RefBook): string {
  const parts = profilesOf(r)
  const bound = boundParts(book, r)
  return [
    `《${r.title}》${r.author ? ` ${r.author}` : ''}：${wan(r.chars)}，${r.chapters} 章${r.volumes ? `，${r.volumes} 卷` : ''}`,
    `档案：${parts.length ? parts.join('、') : '还没蒸馏（作者在资料库里点「蒸馏」才有）'}`,
    bound.length ? `这本书参考它的：${bound.join('、')}` : '这本书没勾参考它',
    '要看哪样：part 填 文风 / 结构 / 设定 / 指纹 / 目录；读原文填 chapter（章号看目录，0 是正文前的简介）。',
  ].join('\n')
}

export function makeRefTools(book: Book, root?: string) {
  const refs = () => (root ? listRefs(root) : [])
  const pick = (key: string): RefBook | string => {
    const all = refs()
    if (!all.length) return '资料库里还没有参考书。作者可以在左栏底部「资料库」里导入。'
    return findRef(all, key) ?? `资料库里没有「${key}」。有这些：${all.map((r) => `《${r.title}》`).join('、')}`
  }

  const readReference = tool(
    async ({ book: key, part, chapter, offset }) => {
      const r = pick(key)
      if (typeof r === 'string') return r
      if (chapter !== undefined) {
        const c = readRefChapter(r, chapter)
        if (!c) return `《${r.title}》没有第 ${chapter} 章（一共 ${r.chapters} 章，part=目录 看章号）`
        return `《${r.title}》第 ${chapter} 章「${c.title}」${c.volume ? `（${c.volume}）` : ''}，${c.text.length} 字。只看人家怎么写，别把句子、人名、情节搬进这本书。\n\n${page(c.text, offset)}`
      }
      if (!part) return overview(book, r)
      if (part === '目录') return page(tocLines(r).join('\n'), offset)
      if (part === '指纹')
        return `《${r.title}》的文风指纹（程序从全书均匀抽 40 章数的）：\n${describeFingerprint(r.fingerprint)}`
      const text = readProfile(r, part)
      const note =
        part === '文风'
          ? '\n\n（锚点是原书原文，只用来理解文风；不许写进这本书的任何文件，作者要求、设定卡里也不行）'
          : ''
      return text
        ? page(text, offset) + note
        : `《${r.title}》还没有「${part}」档案：作者在资料库里点「蒸馏」才有。要先了解它，可以读目录和开头几章（chapter=1）。`
    },
    {
      name: 'read_reference',
      description:
        '读资料库里一本参考书：part 填 文风 / 结构 / 设定（蒸馏出的档案）、指纹（程序数的句长段长对话占比）、目录；或者 chapter 填章号读那一章原文。什么都不填看概况。参考书只学手法，人名、设定、情节和原句都不许搬。',
      schema: z.object({
        book: z.string().min(1).describe('参考书的书名（系统提示「参考书」里列的），带不带书名号都行'),
        part: z
          .enum(['文风', '结构', '设定', '指纹', '目录'])
          .optional()
          .describe('要看哪一样；读原文就不填，填 chapter'),
        chapter: z.number().int().min(0).optional().describe('读第几章原文（章号看目录，0 是正文前的简介）'),
        offset: z.number().int().min(0).optional().describe('长的分页读：从第几个字接着读'),
      }),
    },
  )

  const searchReference = tool(
    async ({ book: key, query }) => {
      const r = pick(key)
      if (typeof r === 'string') return r
      const { total, hits } = searchRef(r, query, 20)
      if (!total) return `《${r.title}》里没有「${query}」`
      return [
        `《${r.title}》里「${query}」出现 ${total} 次${total > hits.length ? `，下面是前 ${hits.length} 处` : ''}（要看整章用 read_reference 的 chapter）：`,
        ...hits.map((h) => `- 第${h.num}章「${h.title}」：${h.text}`),
      ].join('\n')
    },
    {
      name: 'search_reference',
      description: '在资料库里一本参考书的原文里找一个词（场面、动作、称呼都行），看它出现在哪几章、前后怎么写的。',
      schema: z.object({
        book: z.string().min(1).describe('参考书的书名'),
        query: z.string().min(1).describe('要找的词，一模一样地匹配'),
      }),
    },
  )

  return [readReference, searchReference]
}
