// 文风指纹：程序直接数出来的几样，不靠模型的感觉。参考书导入时算一次；写手交稿后也算一遍，和参考书对照。
//
// 只数「形」：句子多长、段落多长、多少段只有一句、对话占多少、几种标点多密。
// 这些数字不能说明写得好不好，只能说明像不像：同一类书差别也很大（有的均句二十几字，有的四十多字），
// 所以只拿来和指定的那本参考书比，不定统一标准。

/** 一段文字的指纹 */
export interface Fingerprint {
  /** 去掉空白后的字数 */
  chars: number
  paragraphs: number
  sentences: number
  /** 平均每句多少字、中位数 */
  sentenceAvg: number
  sentenceMedian: number
  /** 句长分布：10 字以内、11–20、21–35、35 字以上，各占多少（0–1） */
  sentenceSpread: [number, number, number, number]
  /** 平均每段多少字 */
  paragraphAvg: number
  /** 只有一句的段落占多少 */
  oneSentence: number
  /** 引号里的字占全文多少 */
  dialogue: number
  /** 每千字的感叹号、问号、省略号、破折号 */
  per1k: { exclaim: number; question: number; ellipsis: number; dash: number }
}

const OPEN = new Set(['“', '「', '『', '"'])
const CLOSE = new Set(['”', '」', '』', '"'])
/** 句末：句号、问号、叹号、省略号，后面可能跟着右引号 */
const SENTENCE = /[^。！？!?…]+(?:[。！？!?]+|…+|$)[”」』’"]*/g

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d
const len = (s: string) => s.replace(/\s/g, '').length

function median(xs: number[]): number {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** 引号里的字数（引号本身不算；没配对的左引号算到段尾） */
function quoted(paragraph: string): number {
  let inside = false
  let n = 0
  for (const c of paragraph) {
    if (!inside && OPEN.has(c)) inside = true
    else if (inside && CLOSE.has(c)) inside = false
    else if (inside && !/\s/.test(c)) n++
  }
  return n
}

export function fingerprint(text: string): Fingerprint {
  const paras = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const sentences: number[] = []
  let one = 0
  let dialogue = 0
  for (const p of paras) {
    const ss = (p.match(SENTENCE) ?? []).map(len).filter((n) => n > 0)
    if (ss.length <= 1) one++
    sentences.push(...(ss.length ? ss : [len(p)]))
    dialogue += quoted(p)
  }
  const chars = len(text)
  const count = (re: RegExp) => (text.match(re) ?? []).length
  const k = chars / 1000 || 1
  const spread = [0, 0, 0, 0] as [number, number, number, number]
  for (const n of sentences) spread[n <= 10 ? 0 : n <= 20 ? 1 : n <= 35 ? 2 : 3]++
  const total = sentences.length || 1
  return {
    chars,
    paragraphs: paras.length,
    sentences: sentences.length,
    sentenceAvg: round(chars / total),
    sentenceMedian: median(sentences),
    sentenceSpread: spread.map((n) => round(n / total, 2)) as [number, number, number, number],
    paragraphAvg: round(chars / (paras.length || 1)),
    oneSentence: round(one / (paras.length || 1), 2),
    dialogue: round(dialogue / (chars || 1), 2),
    per1k: {
      exclaim: round(count(/[！!]/g) / k),
      question: round(count(/[？?]/g) / k),
      ellipsis: round(count(/…+|\.{3,}/g) / k),
      dash: round(count(/—+/g) / k),
    },
  }
}

const pct = (n: number) => `${Math.round(n * 100)}%`

/** 指纹写成一段话：给模型看，也显示在界面上 */
export function describeFingerprint(f: Fingerprint): string {
  const [a, b, c, d] = f.sentenceSpread
  return [
    `平均每句 ${f.sentenceAvg} 字（中位 ${f.sentenceMedian}）；10 字以内的短句占 ${pct(a)}，11–20 字 ${pct(b)}，21–35 字 ${pct(c)}，35 字以上 ${pct(d)}`,
    `平均每段 ${f.paragraphAvg} 字，只有一句的段落占 ${pct(f.oneSentence)}`,
    `对话（引号里的字）占 ${pct(f.dialogue)}`,
    `每千字：感叹号 ${f.per1k.exclaim}、问号 ${f.per1k.question}、省略号 ${f.per1k.ellipsis}、破折号 ${f.per1k.dash}`,
  ].join('\n')
}

/**
 * 稿子和参考书比，差得多的几项写成一句句提醒（差不多的不说）。
 * 稿子太短（不到 800 字）数字不稳，不比。
 */
export function compareFingerprint(draft: Fingerprint, ref: Fingerprint): string[] {
  if (draft.chars < 800) return []
  const out: string[] = []
  const ratio = draft.sentenceAvg / (ref.sentenceAvg || 1)
  if (ratio > 1.3) out.push(`句子偏长：稿子平均每句 ${draft.sentenceAvg} 字，参考书 ${ref.sentenceAvg} 字`)
  else if (ratio < 0.75) out.push(`句子偏短：稿子平均每句 ${draft.sentenceAvg} 字，参考书 ${ref.sentenceAvg} 字`)
  const para = draft.paragraphAvg / (ref.paragraphAvg || 1)
  if (para > 1.5) out.push(`段落偏长：稿子平均每段 ${draft.paragraphAvg} 字，参考书 ${ref.paragraphAvg} 字`)
  else if (para < 0.6) out.push(`段落偏碎：稿子平均每段 ${draft.paragraphAvg} 字，参考书 ${ref.paragraphAvg} 字`)
  if (Math.abs(draft.dialogue - ref.dialogue) >= 0.15)
    out.push(
      `对话${draft.dialogue > ref.dialogue ? '偏多' : '偏少'}：稿子对话占 ${pct(draft.dialogue)}，参考书 ${pct(ref.dialogue)}`,
    )
  if (draft.oneSentence - ref.oneSentence >= 0.2)
    out.push(`一句一段偏多：稿子 ${pct(draft.oneSentence)} 的段落只有一句，参考书 ${pct(ref.oneSentence)}`)
  return out
}
