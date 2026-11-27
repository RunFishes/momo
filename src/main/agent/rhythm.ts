// 碎句：程序数出来的，不靠模型自己觉得。
//
// 写手（模型）爱把叙述切成一串小短句：「她看着那张卡。卡面反着一点光。她没碰。」一句一个动作、一个画面，
// 段尾再落一句「没做什么」的小短句当重音。作者要求里写了「不一句一段往下顿」也拦不住，所以交稿前程序数一遍，
// 数出来的那几段让写手并一并（delegate.ts 的 smoothDraft）。
//
// 只数叙述：引号里的话不算，对话后面的「她问。」「顾承渊说。」也不算。
// 短句本身不是毛病（转折、重击就该短），连着三句以上才算一处。

/** 多短算短句（不算空白和标点） */
export const SHORT_MAX = 8
/** 连着几句短句算一处碎句 */
export const RUN_MIN = 3

const OPEN = '“「『'
const CLOSE = '”」』'
const SENTENCE = /[^。！？!?…]+(?:[。！？!?]+|…+|$)/g
const PUNCT = /[\s，,、；;：:。！？!?…—\-·“”‘’「」『』（）()《》〈〉.~～]/g

/** 一句有多少字（标点、空白不算） */
export const sentenceChars = (s: string) => s.replace(PUNCT, '').length

/**
 * 段尾拿「没做什么」当落点的小短句：「她没碰。」「他没动。」「没人说话。」「他就在那，不动。」
 * 看的是这句话的最后一个分句：「（谁）+ 没/不 + 一两个词」，七个字以内。两种算：
 * - 整句就这么短（九个字以内）；
 * - 句子长，但最后那个分句自己带着主语（「卡面反着一点光，她没碰。」「又看了看光头，光头没敢动。」）：
 *   这是把小短句用逗号接在别人的句子后面，落点还是那句「没做什么」。
 * 同一个人顺下来的不算（「苏念站在门口，手里攥着个布包，没坐。」「嘴唇动了一下，没有出声。」）：那是正常的句子。
 * 「来不及」「差不多」「不一样」这类词里的不、没不算；「上面没有挂件」这种说东西的也不算。
 */
const NEG_TAIL =
  '(?:也|还|都|又|并|再)?(?:没有?|不)(?!及|多|起|住|了|过|错|行|好|对|是|会|能|知|想|要|用|得|少|久|远|大|小|高|低|一样|同|合|死|谈)[^没不]{1,3}$'
// 主语：最多三个字；方位词结尾的（上面、屋里）是在说东西，「也、还、一直」这些是副词，都不算
const SUBJECT = '[^没不]{0,2}[^没不上下里外面边中前后处也还都又并再就才却直终]'
const NEGATED = new RegExp(`^(?:${SUBJECT})?${NEG_TAIL}`)
const NEGATED_WITH_SUBJECT = new RegExp(`^${SUBJECT}${NEG_TAIL}`)
/** 「没…」的小短句最多几个字（整句；最后一个分句最多 TAIL_MAX 个字） */
const BEAT_MAX = 9
const TAIL_MAX = 7
export const isNegatedBeat = (sentence: string) => {
  const t = sentence.trim()
  if (!/。$/.test(t)) return false
  const clauses = t.split(/[，,；;]/)
  const tail = clauses[clauses.length - 1].replace(PUNCT, '')
  if (tail.length > TAIL_MAX || !NEGATED.test(tail)) return false
  return sentenceChars(t) <= BEAT_MAX || NEGATED_WITH_SUBJECT.test(tail)
}

/** 一段里的叙述句：引号里的话拿掉；带对话的段里，剩下的短尾巴（「她问。」「顾承渊说。」）不算 */
function narration(paragraph: string): string[] {
  let out = ''
  let depth = 0
  let spoke = false
  for (const c of paragraph) {
    if (OPEN.includes(c)) {
      depth++
      spoke = true
      // 引号断开前后的叙述，别把两头接成一句
      out += '\u0000'
    } else if (CLOSE.includes(c)) depth = Math.max(0, depth - 1)
    else if (!depth) out += c
  }
  return (
    out
      .split('\u0000')
      .flatMap((part) => part.match(SENTENCE) ?? [])
      .map((s) => s.trim())
      // 「她问。」不算；可贴在台词后面的「顾承渊没动。」照算（不然把小短句挪到台词后面就数不到了）
      .filter((s) => sentenceChars(s) > 0 && !(spoke && sentenceChars(s) <= 6 && !isNegatedBeat(s)))
  )
}

/** 一处碎句：连着的几句短句，落在第几段到第几段（从 0 数，按非空行） */
export interface ChoppyRun {
  from: number
  to: number
  sentences: string[]
}

export interface Choppiness {
  /** 叙述句一共多少句、其中短句多少句 */
  sentences: number
  short: number
  /** 落在碎句串里的句子占叙述句多少（0–1） */
  share: number
  runs: ChoppyRun[]
  /** 段尾的否定小短句，在第几段 */
  beats: { para: number; sentence: string }[]
}

/** 正文切成段（非空行）；和 smoothDraft 用同一种切法，段号才对得上 */
export const paragraphsOf = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

export function choppiness(text: string): Choppiness {
  const paras = paragraphsOf(text)
  const runs: ChoppyRun[] = []
  const beats: Choppiness['beats'] = []
  let sentences = 0
  let short = 0
  let run: ChoppyRun | null = null
  const close = () => {
    if (run && run.sentences.length >= RUN_MIN) runs.push(run)
    run = null
  }
  paras.forEach((p, i) => {
    const ss = narration(p)
    // 整段都是对话：碎句串到这儿断开
    if (!ss.length) return close()
    ss.forEach((s) => {
      sentences++
      if (sentenceChars(s) <= SHORT_MAX) {
        short++
        if (run) {
          run.to = i
          run.sentences.push(s)
        } else run = { from: i, to: i, sentences: [s] }
      } else close()
    })
    const last = ss[ss.length - 1]
    if (p.endsWith(last) && isNegatedBeat(last)) beats.push({ para: i, sentence: last })
  })
  close()
  const inRuns = runs.reduce((n, r) => n + r.sentences.length, 0)
  return { sentences, short, share: sentences ? inRuns / sentences : 0, runs, beats }
}

/** 一章里这种否定小短句留几处不管（偶尔一次是好用的，段段这么收才是毛病） */
export const BEATS_OK = 2
/** 一回最多让写手并几处（再多这一稿就该重写了，不在这里修） */
export const SPOTS_MAX = 12

/** 要让写手并一并的一处：第几段到第几段（从 0 数，按非空行），为什么 */
export interface ChoppySpot {
  from: number
  to: number
  why: string
}

/**
 * 稿子里要并的地方：每一串碎句；否定小短句超过 BEATS_OK 处时，每一处也算。
 * 只有一句的段并不动（没东西可并），往前带一段；挨着、叠着的合成一处。没有要并的返回空数组。
 * 这是全部的；一回只发前 SPOTS_MAX 处（choppySpots），多出来的要跟作者说一声没发。
 */
export function allChoppySpots(text: string): ChoppySpot[] {
  const paras = paragraphsOf(text)
  const c = choppiness(text)
  const raw: ChoppySpot[] = c.runs.map((r) => ({
    from: r.from,
    to: r.to,
    why: `连着 ${r.sentences.length} 句小短句`,
  }))
  if (c.beats.length > BEATS_OK)
    for (const b of c.beats) raw.push({ from: b.para, to: b.para, why: `段尾拿「${b.sentence}」收` })
  const widened = raw
    .map((s) => (s.from === s.to && s.from > 0 && paras[s.from].length <= 12 ? { ...s, from: s.from - 1 } : s))
    .sort((a, b) => a.from - b.from || a.to - b.to)
  const out: ChoppySpot[] = []
  for (const s of widened) {
    const last = out[out.length - 1]
    if (last && s.from <= last.to + 1) {
      last.to = Math.max(last.to, s.to)
      if (!last.why.includes(s.why)) last.why += `；${s.why}`
    } else out.push({ ...s })
  }
  return out
}

/** 这一回发给写手并的那几处：最多 SPOTS_MAX 处 */
export const choppySpots = (text: string): ChoppySpot[] => allChoppySpots(text).slice(0, SPOTS_MAX)

/** 引号里的话（连引号），按出现的先后：并句子的时候台词一个字不许动，拿这个比 */
export function spokenLines(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of text) {
    if (OPEN.includes(ch)) depth++
    if (depth) cur += ch
    if (CLOSE.includes(ch) && depth) {
      depth--
      if (!depth) {
        out.push(cur)
        cur = ''
      }
    }
  }
  return out
}

/**
 * 只是把句号换成了逗号：改好的一句里，连着三个分句都是原来那串小短句，一个字没动。
 * 「她看着那张卡，卡面反着一点光，她没碰。」数句子是不碎了，读起来还是一句一顿。
 */
export function commaSwapped(before: string, after: string): boolean {
  const bare = (x: string) => x.replace(PUNCT, '')
  const shorts = new Set(
    paragraphsOf(before)
      .flatMap(narration)
      .filter((x) => sentenceChars(x) <= SHORT_MAX)
      .map(bare),
  )
  return paragraphsOf(after)
    .flatMap(narration)
    .some((sentence) => {
      let streak = 0
      for (const clause of sentence.split(/[，,；;]/)) {
        streak = shorts.has(bare(clause)) ? streak + 1 : 0
        if (streak >= RUN_MIN) return true
      }
      return false
    })
}

/** 凑长的那句最多几个字：再长就是一句正常的话了 */
const PADDED_MAX = 12

/**
 * 给「没…」的小短句加个宾语凑长：「顾承渊没接。」→「顾承渊没接那份文件。」
 * 字数是过线了，还是单独一句「没做什么」。改好的里面有这样的句子就不算改。
 */
export function paddedBeat(before: string, after: string): boolean {
  const bare = (x: string) => x.replace(PUNCT, '')
  const beats = choppiness(before).beats.map((b) => bare(b.sentence))
  if (!beats.length) return false
  return paragraphsOf(after)
    .flatMap(narration)
    .some((x) => {
      const t = bare(x)
      return !/[，,；;]/.test(x) && t.length <= PADDED_MAX && beats.some((b) => t !== b && t.startsWith(b))
    })
}
