// 书内路径的安全检查。所有从界面或 agent 来的路径都要先过这里：只认书文件夹里的相对路径。
import { isAbsolute, join, normalize, posix, relative, sep } from 'node:path'

/** 机器区和对话不让当「内容」读写 */
const RESERVED = ['.studio', '对话', 'book.json', 'book.json.bak']

export function safePath(bookDir: string, rel: string, opts: { allowReserved?: boolean } = {}): string {
  if (!rel || typeof rel !== 'string') throw new Error('路径为空')
  if (isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) throw new Error(`只能用书内的相对路径：${rel}`)
  const norm = normalize(rel).replace(/\\/g, '/')
  if (norm.split('/').some((seg) => seg === '..')) throw new Error(`路径不能跳出书文件夹：${rel}`)
  const full = join(bookDir, norm)
  const back = relative(bookDir, full)
  if (back.startsWith('..') || isAbsolute(back)) throw new Error(`路径不能跳出书文件夹：${rel}`)
  if (!opts.allowReserved && RESERVED.includes(back.split(sep)[0])) throw new Error(`这里不能当内容读写：${rel}`)
  return full
}

/**
 * 模型给的书内路径的规范写法：反斜杠当斜杠，去掉 ./、多余的斜杠和「大纲/../正文」这种绕路；跑出书文件夹的（../、绝对路径）是 null。
 * 提议工具先过这里，再查归不归它管、再存进提议：不然「大纲/../正文/0001-x.md」能绕过记账员只能改大纲的限制。
 */
export function cleanRel(rel: string): string | null {
  const p = posix.normalize(rel.trim().replace(/\\/g, '/'))
  if (p === '.' || p === '..' || p.startsWith('../') || p.startsWith('/') || /^[a-zA-Z]:/.test(p)) return null
  return p
}

/** 绝对路径 → 书内相对路径（统一用 /） */
export function relOf(bookDir: string, full: string): string {
  return relative(bookDir, full).split(sep).join('/')
}
