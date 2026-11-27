// 多平台投稿：按平台格式化正文、发布前检查。纯函数，主进程和界面共用。
// 平台规则没有公开文档、也会变：字数上下限默认留空（不查），由作者在后台核实后填进书的设置里。

export interface PlatformRule {
  id: string
  name: string
  /** 标题格式：{n} 章号、{title} 章名 */
  titleFormat: string
  /** 段首两个全角空格 */
  indent: boolean
  /** 段与段之间空一行 */
  blankLine: boolean
  minChars?: number
  maxChars?: number
  /** 作者备注 */
  note?: string
}

export const DEFAULT_PLATFORMS: PlatformRule[] = [
  { id: 'fanqie', name: '番茄', titleFormat: '第{n}章 {title}', indent: true, blankLine: true },
  { id: 'qidian', name: '起点', titleFormat: '第{n}章 {title}', indent: true, blankLine: true },
  { id: 'qimao', name: '七猫', titleFormat: '第{n}章 {title}', indent: true, blankLine: true },
  { id: 'jjwxc', name: '晋江', titleFormat: '第{n}章 {title}', indent: true, blankLine: false },
]

export function chapterTitle(rule: PlatformRule, num: number, title: string): string {
  return rule.titleFormat.replace('{n}', String(num)).replace('{title}', title).trim()
}

/** 正文按平台排好：去掉空行重新分段，段首补全角空格，段间空行看平台 */
export function formatForPlatform(body: string, rule: PlatformRule): string {
  const paras = body
    .split(/\n+/)
    .map((p) => p.replace(/^[\s　]+|[\s　]+$/g, ''))
    .filter(Boolean)
  return paras.map((p) => (rule.indent ? `　　${p}` : p)).join(rule.blankLine ? '\n\n' : '\n')
}

export interface Issue {
  rule: string
  /** 在正文（编辑器里看到的那段文字）里的位置 */
  from: number
  to: number
  /** 命中的那一截 */
  text: string
  level: 'error' | 'warn'
}

const CHECKS: { rule: string; level: Issue['level']; re: RegExp }[] = [
  { rule: '网址', level: 'error', re: /(https?:\/\/|www\.)[^\s，。]+|[a-z0-9-]+\.(com|cn|net|org|top|xyz)\b/gi },
  { rule: 'QQ / 微信 / 群号', level: 'error', re: /(q\s*q|扣扣|企鹅|微信|v\s*x|wx|群)\s*[:：号]?\s*[0-9a-z_-]{5,}/gi },
  { rule: '手机号', level: 'error', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
  { rule: '中文里的半角标点', level: 'warn', re: /(?<=[㐀-鿿])[,.?!:;]|[,?!:;](?=[㐀-鿿])/g },
  { rule: '连续空行', level: 'warn', re: /\n{3,}/g },
  { rule: '作者的话残留', level: 'warn', re: /(作者[注按]|作者有话说|ps[:：]|求月票|求推荐票|求收藏|求打赏)/gi },
]

/** 发布前检查一章：字数、联系方式、标点、空行、作者的话、禁用词 */
export function checkChapter(
  body: string,
  rule: PlatformRule | null,
  banned: string[],
): { issues: Issue[]; chars: number } {
  const issues: Issue[] = []
  const chars = body.replace(/\s/g, '').length
  for (const c of CHECKS)
    for (const m of body.matchAll(c.re))
      issues.push({
        rule: c.rule,
        level: c.level,
        from: m.index!,
        to: m.index! + m[0].length,
        text: m[0].replace(/\n/g, '⏎'),
      })
  for (const w of banned) {
    if (!w) continue
    for (let i = body.indexOf(w); i >= 0; i = body.indexOf(w, i + w.length))
      issues.push({ rule: `禁用词「${w}」`, level: 'warn', from: i, to: i + w.length, text: w })
  }
  if (rule?.minChars && chars < rule.minChars)
    issues.unshift({
      rule: `字数 ${chars}，低于${rule.name}下限 ${rule.minChars}`,
      level: 'error',
      from: 0,
      to: 0,
      text: '',
    })
  if (rule?.maxChars && chars > rule.maxChars)
    issues.unshift({
      rule: `字数 ${chars}，超过${rule.name}上限 ${rule.maxChars}`,
      level: 'error',
      from: 0,
      to: 0,
      text: '',
    })
  return { issues: issues.sort((a, b) => a.from - b.from), chars }
}

/** 选中的章号断没断、重没重 */
export function checkNumbers(nums: number[]): string[] {
  const out: string[] = []
  const sorted = [...nums].sort((a, b) => a - b)
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === sorted[i - 1]) out.push(`第 ${sorted[i]} 章重复`)
    else if (sorted[i] !== sorted[i - 1] + 1) out.push(`第 ${sorted[i - 1]} 章和第 ${sorted[i]} 章之间断号`)
  }
  return out
}

/** 从 作者要求.md 的「禁用词」一节读词表：一行一个，（括号说明）不算 */
export function bannedWords(requirements: string): string[] {
  const m = /^##\s*禁用词[^\n]*\n([\s\S]*?)(?=^##\s|$(?![\s\S]))/m.exec(requirements)
  if (!m) return []
  return m[1]
    .split('\n')
    .map((l) => l.replace(/^[-*]\s*/, '').trim())
    .filter((l) => l && !/^[（(]/.test(l))
    .flatMap((l) => l.split(/[、，,]/).map((x) => x.trim()))
    .filter(Boolean)
}
