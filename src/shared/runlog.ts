// 生成日志的一行 → 给人看的一句话（会话里「日志」点开看的就是这些）。纯函数，界面和单测共用。

import { KIND_LABEL, type ProposalKind, type RunLogLine, type Usage } from './types'
import { levelLabel } from './thinking'

const TOOL: Record<string, string> = {
  list_files: '看目录',
  read_file: '读文件',
  search: '全书搜索',
  get_context: '取章节资料',
  read_method: '读方法卡',
  read_proposal: '看提议',
  read_history: '看历史版本',
  read_threads: '看对话',
  read_reference: '读参考书',
  search_reference: '在参考书里找',
  propose_edit: '提出修改',
  propose_new_file: '提议新文件',
  propose_delete: '提议删除',
  write_chapter: '交给写手',
  write_chapters: '连着写',
  update_records: '交给记账员',
  review_chapters: '交给审稿员',
  report_issues: '交审稿意见',
  edit_draft: '修稿改几句',
  compress_history: '压缩对话',
}

const sec = (ms: unknown) => `${(Number(ms) / 1000).toFixed(1)}s`
const usage = (u: unknown) => {
  const x = u as Usage | undefined
  if (!x) return ''
  return `输入 ${x.input}${x.cacheRead != null ? `（缓存 ${x.cacheRead}）` : ''} · 输出 ${x.output}`
}
/** 日志里引一段稿子：压成一行，只留开头 */
const flat = (t: unknown) => String(t).replace(/\s+/g, ' ').slice(0, 30)
const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : [])
const join = (...parts: (string | false | undefined | null)[]) => parts.filter(Boolean).join(' · ')

const ARG: Record<string, string> = {
  chapter: '章号',
  to: '写到',
  title: '章名',
  notes: '交代',
  files: '附带',
  path: '路径',
  dir: '目录',
  query: '找',
  id: 'id',
  version: '版本',
  thread: '对话',
  status: '状态',
  book: '参考书',
  part: '看',
}
/** 工具参数（JSON）→「章号：1，章名：…」；不是 JSON（被截断了）就原样 */
function args(raw: string): string {
  try {
    const o = JSON.parse(raw) as Record<string, unknown>
    if (!o || typeof o !== 'object' || Array.isArray(o)) return raw
    const parts = Object.entries(o).map(([k, v]) => `${ARG[k] ?? k}：${typeof v === 'string' ? v : JSON.stringify(v)}`)
    return parts.length ? parts.join('，') : '（没给参数）'
  } catch {
    return raw
  }
}

/** 记账员这回是不是重记（delegate.ts 的 archivist.start 记的 rerecord）：改了几处、整章重写、比不出、正文没改 */
function rerecordText(v: unknown): string {
  if (v === undefined) return ''
  if (v === 'same') return '记过账，正文没改，又对一遍'
  if (v === 'rewritten') return '改过以后重记（差不多整章重写）'
  if (v === 'unknown') return '改过以后重记（上次那一版没存，比不出改了哪里）'
  return `改过以后重记：改了 ${v} 处`
}

/** label：这一行是什么事（短）；text：细节 */
export function describeLog(l: RunLogLine): { label: string; text: string } {
  switch (l.ev) {
    case 'turn.start':
      return {
        label: '开始',
        text: join(
          `${l.model}${l.provider ? `（${l.provider}）` : ''}${l.thinking ? `，思考：${levelLabel(String(l.thinking))}（${l.thinking}）` : ''}`,
          l.delegate ? `章节右键：${l.delegate}` : `作者：${l.text}`,
          l.focus ? `开着 ${l.focus}` : '',
        ),
      }
    case 'prompt':
      return {
        label: '提示词',
        text: `系统提示 ${l.systemChars} 字、历史 ${l.history} 条、这一轮 ${l.userChars} 字${l.detailed ? '；完整内容存进了详细日志' : '（没开详细日志，完整内容没存）'}`,
      }
    case 'model': {
      const tools = list(l.tools)
      return {
        label: `调模型 #${l.n}`,
        text: join(
          sec(l.took),
          usage(l.usage),
          tools.length ? `要调：${tools.map((t) => TOOL[t] ?? t).join('、')}` : `回了 ${l.chars} 字`,
        ),
      }
    }
    case 'tool':
      return {
        label: `${l.who ? `${l.who}·` : ''}${TOOL[String(l.name)] ?? String(l.name)}`,
        text: join(l.args ? args(String(l.args)) : '', `→ ${l.result}`, sec(l.took)),
      }
    case 'budget':
      return { label: '护栏', text: `调满 ${l.rounds} 回工具，不让再调，让它收尾说清卡在哪` }
    case 'proposal':
      return {
        label: '提议',
        text: join(
          `${KIND_LABEL[l.kind as ProposalKind] ?? '修改'} ${l.path}`,
          String(l.rationale ?? ''),
          l.auto === 'applied' ? '自动应用了' : typeof l.auto === 'string' ? `没自动应用：${l.auto}` : '',
        ),
      }
    case 'writer.start':
      return {
        label: '写手开写',
        text: join(
          `第 ${l.chapter} 章${l.fresh ? '（这章还没建）' : ''}`,
          list(l.context).length ? `资料：${list(l.context).join('、')}` : '',
          `写作包 ${l.briefChars} 字`,
        ),
      }
    case 'writer.scrub':
      return {
        label: '换掉撞句',
        text: join(
          `第 ${l.round} 轮：${l.spans} 处和参考书太像`,
          l.replaced ? `换了 ${l.replaced} 处` : '写手回的对不上，没换',
          usage(l.usage),
        ),
      }
    case 'writer.smooth':
      return {
        label: '并碎句',
        text: join(
          typeof l.error === 'string'
            ? `没并成：${l.error}`
            : `${l.spots} 处句子太碎，${l.merged ? `并了 ${l.merged} 处` : '写手回的都没过，没换'}`,
          ...(Array.isArray(l.left) ? (l.left as { text: string; tried?: string; reason: string }[]) : []).map(
            (x) => `没换：「${flat(x.text)}」${x.tried ? `→「${flat(x.tried)}」` : ''}${x.reason}`,
          ),
          Number(l.skipped) > 0 && `另有 ${l.skipped} 处超过一回的上限没发`,
          usage(l.usage),
        ),
      }
    case 'writer.done':
      return {
        label: '写手交稿',
        text: join(
          `${l.chars} 字${l.compressed ? '（超了上限，压过一次）' : ''}`,
          typeof l.refCheck === 'string' ? `参考书：${l.refCheck}` : '',
          l.auto === 'applied' ? '自动应用了' : typeof l.auto === 'string' ? `没自动应用：${l.auto}` : '',
          typeof l.review === 'string' ? `审稿：${l.review}${l.fixed ? `，修稿改了 ${l.fixed} 条` : ''}` : '',
          list(l.banned).length ? `禁用词：${list(l.banned).join('、')}` : '',
          l.error ? `没交上：${l.error}` : '',
          usage(l.usage),
          sec(l.took),
        ),
      }
    case 'archivist.start':
      return {
        label: '记账员开始',
        text: join(
          `第 ${l.chapter} 章`,
          rerecordText(l.rerecord),
          l.later ? `后面已经写了 ${l.later} 章` : '',
          l.notes ? `带了审稿员挑出的 ${l.notes} 条资料问题` : '',
          `给了 ${l.inputChars} 字资料`,
        ),
      }
    case 'archivist.done':
      return {
        label: '记账员交差',
        text: join(
          `提了 ${l.proposals} 条${list(l.paths).length ? `：${list(l.paths).join('、')}` : ''}`,
          typeof l.conflicts === 'number'
            ? l.conflicts
              ? `后面可能对不上 ${l.conflicts} 条`
              : '后面几章查过，都对得上'
            : '',
          usage(l.usage),
          sec(l.took),
        ),
      }
    case 'reviewer.start':
      return {
        label: '审稿员开始',
        text: join(l.from === l.to ? `第 ${l.from} 章` : `第 ${l.from}–${l.to} 章`, `给了 ${l.inputChars} 字资料`),
      }
    case 'reviewer.done':
      return {
        label: '审稿员交差',
        text: join(
          l.issues ? `${l.issues} 条：${l.counts}` : '没发现问题',
          l.rejected ? `${l.rejected} 条原文没对上、退回去重摘` : '',
          usage(l.usage),
          sec(l.took),
        ),
      }
    case 'fixer.start':
      return {
        label: '修稿开始',
        text: join(`第 ${l.chapter} 章`, `改第 ${list(l.issues).join('、')} 条`, `给了 ${l.inputChars} 字资料`),
      }
    case 'fixer.done':
      return {
        label: '修稿交差',
        text: join(
          list(l.fixed).length ? `改了第 ${list(l.fixed).join('、')} 条（${l.edits} 处）` : '一处都没改上',
          list(l.skipped).length ? `第 ${list(l.skipped).join('、')} 条没改` : '',
          usage(l.usage),
          sec(l.took),
        ),
      }
    case 'planner.start':
      return { label: '章纲编辑开写', text: join(`第 ${l.chapter} 章`, `给了 ${l.inputChars} 字资料`) }
    case 'planner.done':
      return {
        label: '章纲编辑交差',
        text: join(
          l.title ? `「${l.title}」${l.chars} 字` : `${l.chars} 字，章名不合格没用`,
          l.retried ? '不合格，重写过一次' : '',
          list(l.problems).length ? `还是不合格：${list(l.problems).join('；')}` : '',
          usage(l.usage),
          sec(l.took),
        ),
      }
    case 'planner.name':
      return {
        label: '起章名',
        text: join(
          `第 ${l.chapter} 章`,
          l.title
            ? `「${l.title}」`
            : l.error
              ? `没起成（${l.error}），叫「第${l.chapter}章」`
              : `回的不合格${l.raw ? `（${l.raw}）` : ''}，叫「第${l.chapter}章」`,
          usage(l.usage),
          sec(l.took),
        ),
      }
    case 'compress':
      return {
        label: '压缩对话',
        text: l.error
          ? join(`前 ${l.upTo} 条没压成：${l.error}`, '这一轮照旧带全部历史', sec(l.took))
          : join(
              `前 ${l.upTo} 条压成 ${l.chars} 字的纪要`,
              `带的历史 ${l.before} 字 → ${l.after} 字`,
              usage(l.usage),
              sec(l.took),
            ),
      }
    case 'turn.end':
      return {
        label: '结束',
        text: join(
          `共 ${sec(l.ms)}`,
          usage(l.usage),
          `调了 ${l.tools ?? 0} 次工具`,
          l.budget ? '工具次数用完收尾' : '',
          l.aborted ? '中途停了' : '',
          l.error ? `出错：${l.error}` : '',
        ),
      }
  }
  return { label: String(l.ev), text: '' }
}
