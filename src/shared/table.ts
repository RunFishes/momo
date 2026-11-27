// md 表格 ↔ 二维数组。伏笔、时间线的表格视图用它读写，底层仍是普通 md 表格，人在别处改也认。
// 还有 AI 提议的表格检查（tableIssues）：伏笔表、时间线改完程序认不出来的，退回让模型照说明再提。

export interface Table {
  headers: string[]
  rows: string[][]
  /** 表格在原文里占的行（含表头和分隔行），[start, end) */
  start: number
  end: number
}

const isRow = (line: string) => /^\s*\|.*\|\s*$/.test(line)
const isSep = (line: string) => /^\s*\|(\s*:?-{2,}:?\s*\|)+\s*$/.test(line)

function cells(line: string): string[] {
  // 去掉首尾的 |，按没被转义的 | 切开
  const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return inner.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
}

/** 找文本里第一张表 */
export function parseTable(text: string): Table | null {
  const lines = text.split('\n')
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!isRow(lines[i]) || !isSep(lines[i + 1])) continue
    const headers = cells(lines[i])
    let end = i + 2
    const rows: string[][] = []
    while (end < lines.length && isRow(lines[end])) {
      const r = cells(lines[end])
      rows.push(headers.map((_, k) => r[k] ?? ''))
      end++
    }
    return { headers, rows, start: i, end }
  }
  return null
}

const esc = (c: string) => c.replace(/\|/g, '\\|').replace(/\n/g, ' ').trim()

/** 几格的分隔线：|---|---|…| */
const sepLine = (n: number) => `|${Array(n).fill('---').join('|')}|`

export function renderTable(headers: string[], rows: string[][]): string {
  const line = (cs: string[]) => `| ${cs.map(esc).join(' | ')} |`
  return [line(headers), sepLine(headers.length), ...rows.map((r) => line(headers.map((_, k) => r[k] ?? '')))].join(
    '\n',
  )
}

/** 用新的行替换文本里的第一张表；没有表就追加到末尾 */
export function replaceTable(text: string, headers: string[], rows: string[][]): string {
  const t = parseTable(text)
  const rendered = renderTable(headers, rows)
  if (!t) return `${text.trimEnd()}\n\n${rendered}\n`
  const lines = text.split('\n')
  return [...lines.slice(0, t.start), rendered, ...lines.slice(t.end)].join('\n')
}

/**
 * 表太长、要给模型看的时候：表前面的字、表头、分隔线和最后几行原样留着，中间写明略了几行。
 * 记账员加行要拿表里现在的最后一行当 find，从头截就看不到它了。认不出表的从头截。
 */
export function clipTable(text: string, max: number): string {
  if (text.length <= max) return text
  const t = parseTable(text)
  if (!t) return `${text.slice(0, max)}…`
  const lines = text.split('\n')
  const head = lines.slice(0, t.start + 2)
  const rows = lines.slice(t.start + 2, t.end)
  const after = lines.slice(t.end).join('\n')
  const rest = after.length > 300 ? `${after.slice(0, 300)}…` : after
  // 从最后一行往前留，放不下为止；最少留 3 行
  let room = max - head.join('\n').length - rest.length - 40
  let from = rows.length
  while (from > 0 && (rows.length - from < 3 || rows[from - 1].length + 1 <= room)) {
    room -= rows[from - 1].length + 1
    from--
  }
  const skipped = from ? [`（中间略 ${from} 行：要看全表用 read_file）`] : []
  return [...head, ...skipped, ...rows.slice(from), ...(rest ? [rest] : [])].join('\n')
}

// ── AI 提议的表格检查 ──

export interface TableFile {
  /** 退回给模型的话里怎么称呼它 */
  name: string
  headers: string[]
  /** 想删行时该怎么做（行不能删） */
  keep: string
}

/**
 * 程序当表读的文件和它们的表头，和 content.ts 里 TEMPLATES 的模板一致。
 * 写作包里「没兑现的伏笔」（state.ts 的 openForeshadows）和表格视图都按表头找列，表认不出来就什么都读不到。
 */
export const TABLE_FILES: Record<string, TableFile> = {
  '伏笔.md': {
    name: '伏笔表',
    headers: ['线索', '埋于', '计划揭于', '实揭', '状态'],
    keep: '要作废一条伏笔，就把它的状态改成「作废」，行留着',
  },
  '时间线.md': {
    name: '时间线',
    headers: ['故事内时间', '事件', '章号', '涉及'],
    keep: '哪件事记错了，就改那一行的格子',
  },
}

/** 连着的表格行（中间没隔空行或别的字）算一块 */
function rowBlocks(text: string): string[][] {
  const out: string[][] = []
  let prev = false
  for (const line of text.split('\n')) {
    const row = isRow(line)
    if (row && prev) out[out.length - 1].push(line)
    else if (row) out.push([line])
    prev = row
  }
  return out
}

/** 结构对的表：所有表格行连成一块，第一行表头、紧跟一行分隔线，下面没有第二行分隔线。tableIssues 说的「认得出」就是这个 */
function cleanTable(text: string): { head: string; sep: string; rows: string[] } | null {
  const blocks = rowBlocks(text)
  if (blocks.length !== 1) return null
  const [head, sep, ...rows] = blocks[0]
  return sep !== undefined && isSep(sep) && !rows.some(isSep) ? { head, sep, rows } : null
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i])
const filled = (line: string) => cells(line).some(Boolean)
const quote = (line: string) => {
  const t = line.trim()
  return t.length > 30 ? `${t.slice(0, 30)}…` : t
}

/**
 * AI 对 伏笔.md、时间线.md 的提议，改完的表格对不对（别的文件一律通过）。返回退回给模型的话，空数组 = 通过：
 *   a. 表头下面紧跟一行分隔线（parseTable 才认得出）
 *   b. 表头没改：改之前认得出就以改之前的为准，认不出（本来就坏了）以模板为准
 *   c. 所有表格行连成一张表：表外面隔着空行不能再有表格行，表里不能有第二行分隔线
 *   d. 每行格数和表头一样
 *   e. 改之前认得出的，改完不能少行
 * 每条都说清怎么改，让模型一次改对：重提的机会就一两次。
 * 真出过的事：记账员拿表头当 find 加行，新行插在表头和分隔线中间，程序把最后一行当成了表头，伏笔一条都读不出来。
 */
export function tableIssues(path: string, before: string | null, after: string): string[] {
  const spec = Object.hasOwn(TABLE_FILES, path) ? TABLE_FILES[path] : undefined
  if (!spec) return []
  const { name } = spec
  const prev = before === null ? null : cleanTable(before)
  const headers = prev ? cells(prev.head) : spec.headers
  const n = headers.length
  const head = `| ${headers.join(' | ')} |`
  const sep = sepLine(n)
  const blocks = rowBlocks(after)
  if (!blocks.length)
    return [`${name}改完整张表都没了：${path} 里要留着这张表，第一行表头 ${head}，下面紧跟分隔线 ${sep}，再一行一条。`]

  // 哪一块是表：表头对得上的；都对不上就取下面紧跟分隔线的；再没有就取第一块
  const main =
    blocks.find((b) => same(cells(b[0]), headers)) ?? blocks.find((b) => b[1] !== undefined && isSep(b[1])) ?? blocks[0]
  const out: string[] = []
  if (main[1] === undefined || !isSep(main[1])) {
    const must = `表头下面一行必须是分隔线 ${sep}。`
    const wrongFind = '别拿表头当 find，新行会插到表头和分隔线中间。'
    // find 照原文给出来：模型直接抄，不用自己再找
    if (prev && prev.rows.length)
      out.push(
        `${name}改完程序认不出了：${must}新的行加在表的最后一行后面：find 用表里现在的最后一行「${prev.rows[prev.rows.length - 1].trim()}」，replace 写成这一行、换行、再接新行。${wrongFind}`,
      )
    else if (prev)
      out.push(
        `${name}改完程序认不出了：${must}表还空着，新的行接在分隔线后面：find 用分隔线那一行「${prev.sep.trim()}」，replace 写成分隔线、换行、再接新行。${wrongFind}`,
      )
    else if (before !== null && rowBlocks(before).length)
      out.push(
        `${name}改完程序还是认不出：${must}原文里这张表本来就是坏的，这次一起修好：find 用原文里整张表（所有 | 开头的行连同中间的空行，一字不差），replace 写成修好的整张表：表头、分隔线，再一行一条，原来的行一行不少。`,
      )
    else out.push(`${name}改完程序认不出了：${must}原文里还没有这张表，先写表头 ${head}，下面紧跟分隔线，再一行一条。`)
  }
  if (!same(cells(main[0]), headers))
    out.push(`${name}的表头不能改，得是 ${head}，一字不差：程序按表头找列。要记的东西写进下面的行里。`)
  if (main[1] !== undefined && isSep(main[1])) {
    if (cells(main[1]).length !== n) out.push(`${name}的分隔线要和表头一样 ${n} 格：${sep}。`)
    const extra = main.findIndex((l, i) => i > 1 && isSep(l))
    if (extra > 0)
      out.push(
        `${name}里多了一行分隔线（在「${quote(main[extra - 1])}」下面）：分隔线只能有一行，紧跟在表头下面，多的删掉。`,
      )
  }
  const strays = blocks.filter((b) => b !== main).flat()
  if (strays.length)
    out.push(
      `${name}外面还有 ${strays.length} 行表格行（比如「${quote(strays[0])}」），和表之间隔着空行或别的字，程序只认表头往下连着的行。${path} 里只能有一张表：新的行紧接在表的最后一行下面，中间不能空行；不是表里的字别用 | 开头。`,
    )
  // 开头或结尾少了 | 的：程序不当它是表格行，要么表读到它前面就断了，要么这一行悄悄不算进表
  const half = after.split('\n').filter((l) => /^\s*\|/.test(l) !== /\|\s*$/.test(l))
  if (half.length)
    out.push(
      `${name}有 ${half.length} 行开头或结尾少了 |（比如「${quote(half[0])}」），程序不认它是表格行：每行开头结尾都要有 |。`,
    )
  const bad = main.slice(1).filter((l) => !isSep(l) && cells(l).length !== n)
  if (bad.length)
    out.push(
      `${name}有 ${bad.length} 行格数不对（比如「${quote(bad[0])}」是 ${cells(bad[0]).length} 格）：每行都要和表头一样 ${n} 格，空着的格子也留着（写成 |  |）；格子里的字要用竖线就写成 \\|，不然会被当成分格。`,
    )
  if (prev) {
    // 挪到表外面的行也算上（那条另有一句说），这里只管删没删；全空的行不算
    const was = prev.rows.filter(filled).length
    const now = blocks
      .flatMap((b) => b.filter((l, i) => !isSep(l) && (b === main ? i > 0 : !same(cells(l), headers))))
      .filter(filled).length
    if (now < was)
      out.push(
        `${name}改完少了 ${was - now} 行（原来 ${was} 行，改完 ${now} 行）：表里的行不能删，${spec.keep}；作者真要删，请作者在表格视图里自己删。`,
      )
  }
  return out
}
