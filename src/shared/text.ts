// 文本小工具：frontmatter 拆合、字数、章号。主进程和界面共用，纯函数。

import { parseDocument, stringify } from 'yaml'

export interface Split {
  /** frontmatter 解析结果（没有就是 {}） */
  data: Record<string, unknown>
  /** --- 之间的原文（不含分隔线），没有 frontmatter 时为 null */
  rawFront: string | null
  /** 正文部分 */
  body: string
}

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/

export function splitFrontmatter(text: string): Split {
  const m = FRONT.exec(text)
  if (!m) return { data: {}, rawFront: null, body: text }
  let data: Record<string, unknown> = {}
  try {
    const parsed = parseDocument(m[1]).toJS()
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed as Record<string, unknown>
  } catch {
    /* frontmatter 写坏了就当没有，正文照样能编辑 */
  }
  return { data, rawFront: m[1], body: text.slice(m[0].length) }
}

/**
 * 改 frontmatter 的几个字段，尽量保留原来的注释和顺序（用 yaml 的 Document API）。
 * value 为 undefined 表示删掉这个字段。
 */
export function patchFrontmatter(text: string, patch: Record<string, unknown>): string {
  const m = FRONT.exec(text)
  const doc = parseDocument(m ? m[1] : '')
  if (doc.contents === null) doc.contents = doc.createNode({}) as never
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) doc.delete(k)
    else doc.set(k, v)
  }
  const front = doc.toString().trimEnd()
  const body = m ? text.slice(m[0].length) : text
  return `---\n${front}\n---\n${body.startsWith('\n') ? body : `\n${body}`}`
}

export function withFrontmatter(data: Record<string, unknown>, body: string): string {
  return `---\n${stringify(data).trimEnd()}\n---\n\n${body}`
}

/**
 * 字数，两种口径：
 *   chars：去掉所有空白后的字符数（含标点），接近多数平台后台的口径
 *   han：只数汉字
 */
export function countWords(body: string): { chars: number; han: number } {
  const chars = body.replace(/\s/g, '').length
  const han = (body.match(/[㐀-鿿豈-﫿]/g) ?? []).length
  return { chars, han }
}

export const pad4 = (n: number) => String(n).padStart(4, '0')

/** 文件名里不能有的字符换掉 */
export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\n\r\t]/g, '_').trim() || '未命名'
}
