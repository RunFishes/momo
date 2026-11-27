import { docKind, type BookTree, type ChapterNode, type DocKind } from '@shared/types'

export interface DocInfo {
  title: string
  kind: DocKind
  chapter?: ChapterNode
}

export function allChapters(tree: BookTree | null): ChapterNode[] {
  return tree?.volumes.flatMap((v) => v.chapters) ?? []
}

/** 路径 → 标签上显示的名字、文件类型、（是章节的话）章节信息 */
export function docInfo(tree: BookTree | null, path: string): DocInfo {
  const kind = docKind(path)
  const name = path.split('/').pop()!.replace(/\.md$/, '')
  if (!tree) return { title: name, kind }
  const chapter = allChapters(tree).find((c) => c.path === path)
  if (chapter) return { title: `${chapter.num} ${chapter.title}`, kind, chapter }
  const outline = /^大纲\/章纲\/(\d+)\.md$/.exec(path)
  if (outline) return { title: `章纲 ${Number(outline[1])}`, kind }
  const entry = Object.values(tree.codex)
    .flat()
    .find((e) => e.path === path)
  if (entry) return { title: entry.name, kind }
  const link = [tree.outline.main, ...tree.outline.volumes, ...tree.special, ...tree.materials].find(
    (d) => d.path === path,
  )
  return { title: link?.title ?? name, kind }
}

/**
 * 不看导航树、只凭路径给的名字（会话卡片、确认框里用）：章纲、卷纲、章节说清是哪一章，
 * 免得「删除 0005」分不清是章节还是章纲。
 */
export function pathLabel(path: string): string {
  const outline = /^大纲\/章纲\/(\d+)\.md$/.exec(path)
  if (outline) return `第${Number(outline[1])}章章纲`
  const volume = /^大纲\/卷纲\/([^/]+)\.md$/.exec(path)
  if (volume) return `${volume[1]}卷纲`
  const chapter = /^正文\/[^/]+\/(\d+)(?:-([^/]*))?\.md$/.exec(path)
  // 没起章名的章文件名就是「0004-第4章」：章名只是「第N章」时只写一次，别成了「第4章 第4章」
  const name = chapter?.[2]?.trim()
  if (chapter)
    return `第${Number(chapter[1])}章${name && !/^第\s*[0-9零一二三四五六七八九十百千]+\s*章$/.test(name) ? ` ${name}` : ''}`
  return path.split('/').pop()!.replace(/\.md$/, '')
}

/** 这个文件的上一章/下一章（不是章节就返回 null） */
export function neighbor(tree: BookTree | null, path: string, dir: -1 | 1): string | null {
  const list = allChapters(tree)
  const i = list.findIndex((c) => c.path === path)
  if (i < 0) return null
  return list[i + dir]?.path ?? null
}

/** 新建章节放在哪一卷：当前开着的章节所在卷，否则最后一卷 */
export function volumeOf(tree: BookTree | null, path: string | null): string | undefined {
  if (!tree) return undefined
  return tree.volumes.find((v) => v.chapters.some((c) => c.path === path))?.dir ?? tree.volumes.at(-1)?.dir
}
