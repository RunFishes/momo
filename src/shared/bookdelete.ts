// 删一本书之前的两道闸：输的书名得对上、这本书不能正在生成。
// 界面拿它决定按钮亮不亮、提示写什么；主进程动手之前再问一遍（界面拦不住的也拦得住）。

/** 一本书写了多少：删之前给作者看一眼 */
export interface BookSummary {
  /** 正文里建了几章 */
  chapters: number
  /** 其中有字的几章 */
  written: number
  /** 正文一共多少字 */
  chars: number
  /** 这本书是不是正在生成（主助手、写手、记账员、审稿员哪个在跑都算） */
  running: boolean
}

/** 这本书为什么现在不能删：返回一句给作者看的话；能删返回 undefined */
export function deleteBookBlock(name: string, typed: string, running: boolean): string | undefined {
  if (running) return '这本书正在生成，等它跑完或者点停止以后才能删'
  if (!typed.trim()) return '输入书名才能删'
  if (typed.trim() !== name.trim()) return '输入的书名对不上'
  return undefined
}

/** 「已经写了 5 章，共 10601 字」；建了没写的另外说，一章没有的直说 */
export function describeBookSize(s: Pick<BookSummary, 'chapters' | 'written' | 'chars'>): string {
  if (!s.chapters) return '正文还一章都没有'
  const empty = s.chapters - s.written
  if (!s.written) return `正文建了 ${s.chapters} 章，都还没写`
  return `已经写了 ${s.written} 章，共 ${s.chars} 字${empty ? `（另有 ${empty} 章建了还没写）` : ''}`
}
