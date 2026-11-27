// 写作规范：给 AI 的字数约束。两层用法——
//   ① 提示词里讲清楚（context.ts 把 limitsPrompt 写进系统提示）
//   ② 提议工具硬卡：AI 提的总纲、卷纲、章纲、正文超了就退回让它重写（proposals.ts 调 checkLimits）
//
// 只卡字数和格式，不卡内容。「不能写什么、不许碰什么」这类红线只放 作者要求.md：
//   总纲只讲故事；而且程序也分不清禁令和情节（「他天生不能修炼」是情节，不是禁令），硬查只会误伤。

import { splitFrontmatter } from './text'

export interface WritingLimits {
  /** 总纲：全文字数上限 */
  outline: { maxChars: number }
  /** 卷纲：全文字数上限 */
  volumeOutline: { maxChars: number }
  /** 章纲：全文字数上限、每一行字数上限 */
  chapterOutline: { maxChars: number; maxLineChars: number }
  /** 正文：单章字数 */
  chapter: { minChars?: number; maxChars?: number }
}

/** book.json 里存的是部分覆盖 */
export type LimitsPatch = Partial<{ [K in keyof WritingLimits]: Partial<WritingLimits[K]> }>

export const DEFAULT_LIMITS: WritingLimits = {
  outline: { maxChars: 3000 },
  volumeOutline: { maxChars: 1500 },
  chapterOutline: { maxChars: 500, maxLineChars: 50 },
  chapter: { minChars: 2500, maxChars: 3500 },
}

export function resolveLimits(patch?: LimitsPatch): WritingLimits {
  return {
    outline: { ...DEFAULT_LIMITS.outline, ...patch?.outline },
    volumeOutline: { ...DEFAULT_LIMITS.volumeOutline, ...patch?.volumeOutline },
    chapterOutline: { ...DEFAULT_LIMITS.chapterOutline, ...patch?.chapterOutline },
    chapter: { ...DEFAULT_LIMITS.chapter, ...patch?.chapter },
  }
}

/** 一本书实际用的规范：单章字数以书的 chapterWords（投稿设置里也能改）为准 */
export function resolveBookLimits(book: {
  limits?: LimitsPatch
  chapterWords?: { min?: number; max?: number }
}): WritingLimits {
  const l = resolveLimits(book.limits)
  return {
    ...l,
    chapter: {
      minChars: book.chapterWords?.min ?? l.chapter.minChars,
      maxChars: book.chapterWords?.max ?? l.chapter.maxChars,
    },
  }
}

const chars = (s: string) => s.replace(/\s/g, '').length

/** 写进系统提示的那段规矩 */
export function limitsPrompt(l: WritingLimits): string {
  const ch = l.chapter
  const range =
    ch.minChars && ch.maxChars
      ? `${ch.minChars}–${ch.maxChars}`
      : ch.maxChars
        ? `不超过 ${ch.maxChars}`
        : ch.minChars
          ? `不少于 ${ch.minChars}`
          : ''
  return [
    '写作规范（字数超了，你的提议会被直接退回）：',
    `- 总纲（大纲/总纲.md）：不超过 ${l.outline.maxChars} 字。写全书的方向：一句话（主角是谁、想要什么、谁拦着、输了会怎样）、卖点和许给读者的承诺、主线和暗线、结局方向、分卷。金手指只写一句它把主角往哪推，规则写进设定卡。不要往总纲里写「不能写什么、不许碰什么」这类禁令——作者的红线都在作者要求里，总纲只管讲故事。总纲会随书调整。`,
    `- 卷纲（大纲/卷纲/*.md）：不超过 ${l.volumeOutline.maxChars} 字。先写这卷的终点、主要对手、地图、卷末高潮（落在主线上），再一行一件事列节拍。这卷开的线，先开的后关。`,
    `- 章纲（大纲/章纲/NNNN.md）：不超过 ${l.chapterOutline.maxChars} 字；分「这章推到哪」「发生什么」「停在哪」「读者这时最想知道什么（可空）」「伏笔」几栏；一行一件事，一行不超过 ${l.chapterOutline.maxLineChars} 字；人物、物品写全名；只写发生什么，不写成品句子和台词，对话只写聊什么。`,
    range ? `- 正文：单章 ${range} 字。` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * 检查一份文件改完后的整篇文本，返回违规说明（空数组 = 通过）。
 * 只看 frontmatter 以下的正文；标题行（# 开头）和空行不算「一行」。只查字数和行长，不查内容。
 */
export function checkLimits(path: string, text: string, l: WritingLimits): string[] {
  const body = splitFrontmatter(text).body
  const n = chars(body)
  const out: string[] = []
  if (path === '大纲/总纲.md') {
    if (n > l.outline.maxChars) out.push(`总纲 ${n} 字，超过上限 ${l.outline.maxChars}，压短再提`)
  } else if (/^大纲\/卷纲\//.test(path)) {
    if (n > l.volumeOutline.maxChars) out.push(`卷纲 ${n} 字，超过上限 ${l.volumeOutline.maxChars}，压短再提`)
  } else if (/^大纲\/章纲\//.test(path)) {
    if (n > l.chapterOutline.maxChars) out.push(`章纲 ${n} 字，超过上限 ${l.chapterOutline.maxChars}，压短再提`)
    const long = body
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .filter((line) => chars(line) > l.chapterOutline.maxLineChars)
    if (long.length)
      out.push(
        `章纲有 ${long.length} 行超过 ${l.chapterOutline.maxLineChars} 字（如「${long[0].slice(0, 20)}…」），拆成一行一件事`,
      )
  } else if (path.startsWith('正文/')) {
    if (l.chapter.maxChars && n > l.chapter.maxChars) out.push(`这章改完 ${n} 字，超过单章上限 ${l.chapter.maxChars}`)
  }
  return out
}

/**
 * AI 提议用的检查：作者自己写超的不拦。
 * 只有「新建的文件超了」或「改完比原来更长、而且超了」才退回——AI 改个错别字不该被作者原有的长度挡住。
 */
export function checkProposalLimits(path: string, before: string | null, after: string, l: WritingLimits): string[] {
  if (before !== null && chars(splitFrontmatter(after).body) <= chars(splitFrontmatter(before).body)) return []
  return checkLimits(path, after, l)
}
