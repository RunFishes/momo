// 给 agent 的上下文。分两层，为了缓存：
//   系统提示（稳定）：角色说明 + 书名 + 作者要求.md。一本书里几乎不变，每轮请求的前缀一样，缓存能命中。
//   本轮附加（易变）：作者当前打开的文件；是章节的话再带「一章的资料」（brief.ts：章纲、点到的设定卡、
//                    人物当前状态、没兑现的伏笔、本卷卷纲、下一章开头）。只贴在这一轮的用户消息前面，
//                    不写进对话历史，所以不会把历史前缀搅乱。

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Book } from '@shared/types'
import { splitFrontmatter } from '@shared/text'
import { limitsPrompt, resolveBookLimits } from '@shared/limits'
import { readTree } from '../content'
import { safePath } from '../paths'
import { chapterMaterials, extraBlocks } from './brief'
import { loadMethods, methodIndex, pinnedMethods, type MethodCard } from '../methods'
import { MAIN_DELEGATION } from './roles'
import { refIndex } from './refTools'

const FOCUS_MAX = 6000
const ENTRY_MAX = 1200
const ENTRIES_MAX = 6

/**
 * 卡住了怎么办，放在系统提示最前面：模型在工具循环里倾向于「再试一次」而不是停下来问人，
 * 缺工具时还会自己凑（比如提一个占位文件），所以要写明，并告诉它作者在界面上能点什么。
 */
export const WHEN_STUCK =
  '卡住了就停下来问作者：缺工具做不了、要的文件不在、同一件事试了两次还不行，就别再自己绕，也别凑占位文件，直接用一两句话说清卡在哪、要作者在界面上做什么。'

/** 作者在界面上能做、模型做不了的事（和书架树的按钮、右键菜单对得上） */
export function authorActions(canDelegate: boolean): string {
  return [
    '作者在界面上能做、你做不了的（需要时告诉作者去点哪里）：',
    `- 建空章节：左边卷名旁的 +，或右键卷「新建章节」${canDelegate ? '（你要写新的一章不用等这个，直接 write_chapter）' : ''}；建卷：右键卷「新建一卷」`,
    '- 章纲、卷纲：右键章节「新建章纲」，右键卷「新建卷纲」',
    '- 设定卡：左边设定分类（角色、势力、地点……）旁的 +；金手指：右键「体系」或「物品」选「新建金手指」',
    '- 审你的提议：点会话里的提议卡片，或编辑区顶上的「审阅 →」，逐处接受或拒绝，点「应用」才生效',
  ].join('\n')
}

/** root：书库根目录，方法资料库里作者自己的卡在那下面（不从 library.ts 取，这个文件就不碰 electron，能单测） */
export function systemPrompt(book: Book, canPropose: boolean, toolsOn: boolean, root?: string): string {
  const req = join(book.dir, '作者要求.md')
  const requirements = existsSync(req) ? readFileSync(req, 'utf8').trim() : ''
  return [
    `你是帮作者写网络小说《${book.name}》的助手。说话直接、用大白话，别客套。`,
    toolsOn
      ? '你能用工具读这本书的任何文件、全书搜索、取某章上下文，还能看提议（写手交的稿子也在里面，不会自动给你）、文件的历史版本、别的对话和回收站，以及资料库里的参考书。回答涉及书里的内容时先查再说，别凭印象。'
      : '当前模型不支持工具调用：你只能看到下面贴给你的内容，看不到的就直说看不到。',
    WHEN_STUCK,
    authorActions(canPropose && toolsOn),
    canPropose
      ? '你不能直接改文件。要改，就调用 propose_edit / propose_new_file 提出修改；作者要删文件（章节、章纲、设定卡……）就调 propose_delete，作者没说要删的别提。都是作者在界面里看过、点了接受才会生效。提议时 find 要原样摘自原文，并带够前后文保证在文件里只出现一次。'
      : '你不能改任何文件。作者要你改时，把改好的段落写在回复里给他看。',
    canPropose ? '大纲是活的：写的过程中发现大纲不合适，就提议改大纲，rationale 里写清为什么改。' : '',
    canPropose && toolsOn ? MAIN_DELEGATION : '',
    '写正文时守作者要求里的规矩、红线和禁用词；底牌里的真相在揭开之前一个字都不能说破。',
    limitsPrompt(resolveBookLimits(book)),
    toolsOn ? methodIndex(loadMethods(root)) : '',
    toolsOn ? refIndex(book, root) : '',
    requirements ? `\n<作者要求>\n${requirements}\n</作者要求>` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

export interface FocusContext {
  text: string
  /** 界面上显示「带了哪些文件」 */
  items: string[]
}

const clip = (t: string, n: number) =>
  t.length > n ? `${t.slice(0, n)}\n…（后面还有 ${t.length - n} 字，要看用 read_file）` : t

export function focusContext(book: Book, focus?: string, root?: string): FocusContext {
  const items: string[] = ['作者要求']
  if (!focus) return { text: '', items }
  let full: string
  try {
    full = safePath(book.dir, focus)
  } catch {
    return { text: '', items }
  }
  if (!existsSync(full)) return { text: '', items }

  const tree = readTree(book)
  const chapter = tree.volumes.flatMap((v) => v.chapters).find((c) => c.path === focus)
  const raw = readFileSync(full, 'utf8')
  const body = splitFrontmatter(raw).body.trim()
  const blocks: string[] = []

  if (chapter) {
    // 章节：正文 + 「一章的资料」（章纲、点到的设定卡、人物当前状态、没兑现的伏笔、本卷卷纲、下一章开头），和写手看到的是同一份
    items.push(`第${chapter.num}章`)
    blocks.push(
      `<当前打开的章节 path="${focus}" 章号="${chapter.num}" 标题="${chapter.title}" 状态="${chapter.status}">\n${clip(body, FOCUS_MAX)}\n</当前打开的章节>`,
    )
    const m = chapterMaterials(book, chapter.num)
    if (m?.outline) {
      items.push('章纲')
      blocks.push(`<这章的章纲 path="${m.outlinePath}">\n${m.outline}\n</这章的章纲>`)
    }
    for (const [label, text] of m ? extraBlocks(m) : []) {
      items.push(label.replace(/^设定(·金手指)?：/, ''))
      blocks.push(text)
    }
    if (m?.methodKeys.length) pushMethods(pinnedMethods({ 方法: m.methodKeys }, loadMethods(root)), items, blocks)
    return {
      text: `（以下是作者此刻打开的内容，供参考）\n${blocks.join('\n\n')}`,
      items,
    }
  }

  items.push(focus.split('/').pop()!.replace(/\.md$/, ''))
  blocks.push(`<当前打开的文件 path="${focus}">\n${clip(raw, FOCUS_MAX)}\n</当前打开的文件>`)
  pushMethods(pinnedMethods(splitFrontmatter(raw).data, loadMethods(root)), items, blocks)

  // 打开的是别的文件（大纲、设定卡…）：带上里面提到的设定卡（按名字或别名命中），最多几张
  const mentioned = Object.values(tree.codex)
    .flat()
    .filter((e) => e.path !== focus && [e.name, ...e.aliases].some((n) => n && body.includes(n)))
    .slice(0, ENTRIES_MAX)
  for (const e of mentioned) {
    items.push(e.name)
    blocks.push(
      `<设定 name="${e.name}" path="${e.path}">\n${clip(readFileSync(safePath(book.dir, e.path), 'utf8'), ENTRY_MAX)}\n</设定>`,
    )
  }

  return {
    text: `（以下是作者此刻打开的内容，供参考）\n${blocks.join('\n\n')}`,
    items,
  }
}

/** 作者在 frontmatter「方法」里点名的方法卡，整张贴进本轮附加 */
function pushMethods(cards: MethodCard[], items: string[], blocks: string[]) {
  for (const c of cards) {
    items.push(c.name)
    blocks.push(`<方法卡 id="${c.id}">\n${c.text}\n</方法卡>`)
  }
}
