// 主进程、preload、界面三边共用的类型。这里不放任何密钥。

import type { PlatformRule } from './publish'
import type { LimitsPatch } from './limits'

/** 模型接口的说法。一家服务商可以同时会说好几种（如 DeepSeek 同时有 OpenAI 和 Anthropic 两个口）。 */
export type Protocol = 'anthropic' | 'openai' | 'gemini'

export const PROTOCOLS: Protocol[] = ['anthropic', 'openai', 'gemini']

export const PROTOCOL_LABEL: Record<Protocol, string> = {
  anthropic: 'Anthropic Messages',
  openai: 'OpenAI Chat',
  gemini: 'Gemini',
}

export type ProviderKind = 'official' | 'relay' | 'local'

export interface ModelItem {
  id: string
  /** 这个模型走哪种协议；不填就用服务商的默认协议 */
  protocol?: Protocol
  enabled: boolean
}

/** 存在 providers.json 里、可以发给界面的那部分（不含 key） */
export interface ProviderConfig {
  id: string
  name: string
  presetId?: string
  kind: ProviderKind
  /** 每种协议一个地址：填了哪个，就说明这家会说哪种（学 magpie） */
  endpoints: Partial<Record<Protocol, string>>
  /** 默认用哪种协议 */
  preferred: Protocol
  /** 额外请求头（中转站的怪癖） */
  headers?: Record<string, string>
  /** 支不支持工具调用（读文件、提修改）；默认支持，关掉后只把上下文贴给它 */
  toolCalling?: boolean
  /** 每次请求额外带上的参数，如 {"reasoning_effort":"low"} */
  extraBody?: Record<string, unknown>
  /** 思考深浅能选哪几档；没填就按预设（认得出这家的话），填成空的就是不调 */
  thinking?: ThinkingConfig
  models: ModelItem[]
  /** 界面只看得到有没有 key、打码后的样子 */
  hasKey: boolean
  keyMasked?: string
}

/** 界面提交保存时用：apiKey 不填表示不改原来的 */
export interface ProviderInput extends Omit<ProviderConfig, 'hasKey' | 'keyMasked'> {
  apiKey?: string
}

export interface ProviderPreset {
  id: string
  name: string
  kind: ProviderKind
  endpoints: Partial<Record<Protocol, string>>
  preferred: Protocol
  defaultModels?: string[]
  extraBody?: Record<string, unknown>
  /** 预设自带的说明，显示在表单里 */
  note?: string
  /** 认得出这家时替作者先填好的思考档位（作者在服务商设置里能改） */
  thinking?: ThinkingConfig
}

/**
 * 一家服务商的思考深浅（服务商设置里「思考深浅」那一栏）：请求体里写哪个字段、能填哪几个值。
 * 档位因家因模型而异（同一个 deepseek-v4-pro，DeepSeek 官方认 low/high/max，阿里只认 high/max），
 * 所以不写死：认得出的先替作者填好，作者自己能改；填了这家不认的，调用会报错，报错里一般写着它认哪几档。
 */
export interface ThinkingConfig {
  /** 字段名，如 reasoning_effort；带点的是嵌套字段，如 reasoning.effort（OpenRouter） */
  field: string
  /** 能选的值，从浅到深，原样发过去，如 low、medium、high。空的 = 这家不调，输入框底下不显示「思考」 */
  levels: string[]
}

export interface ProbeResult {
  protocol: Protocol
  ok: boolean
  ms: number
  error?: string
}

/** 当前选中的模型：服务商 + 模型名 */
export interface ModelRef {
  providerId: string
  model: string
}

// ── 书和对话 ──

export interface Book {
  id: string
  name: string
  /** 书文件夹的绝对路径 */
  dir: string
  createdAt: number
  updatedAt: number
  /** 书文件夹结构版本；老书第一次打开时补齐到 1 */
  schema?: number
  /** 日更目标（字），0 = 不设 */
  dailyGoal?: number
  /** 单章字数上下限（投稿平台的口径），超了标红 */
  chapterWords?: { min?: number; max?: number }
  /** 各平台规则的覆盖（作者在后台核实后填的数） */
  publish?: Record<string, Partial<PlatformRule>>
  /** 封面文件名（书文件夹里），没有就是 undefined */
  cover?: string
  /** 封面最近一次更新的时间（界面拿它判断要不要重读） */
  coverAt?: number
  /** 简介（投稿后台要填的那段） */
  intro?: string
  tags?: string[]
  /** 写作规范（给 AI 的字数上限）的覆盖；没填的用默认值 */
  limits?: LimitsPatch
  /** 这本书参考资料库里的哪几本：文风参考的给写手学，结构、设定参考的给主助手排大纲、搭设定时看（参考书 id） */
  refs?: Partial<Record<RefPart, string[]>>
}

// ── 资料库：参考书 ──

/** 一本参考书能蒸馏出的三份档案 */
export const REF_PARTS = ['文风', '结构', '设定'] as const
export type RefPart = (typeof REF_PARTS)[number]

/** 资料库里的一本参考书（给界面的；原文和目录在主进程里） */
export interface RefBookInfo {
  id: string
  title: string
  author?: string
  /** 导入时的文件名 */
  source: string
  importedAt: number
  encoding: string
  /** 去掉空白后的字数 */
  chars: number
  chapters: number
  volumes: number
  /** 程序数出来的文风指纹，写成一段话 */
  style: string
  /** 每份档案最近写成的时间，没有就是还没蒸馏 */
  profiles: Partial<Record<RefPart, number>>
  distilledWith?: string
  /** 参考书里的专有名词（人名、地名、功法、境界……），稿子里出现会提醒 */
  names: string[]
}

/** 蒸馏进度：第几份（index / total）、这份写了多少字；finished = 整个任务结束了（写完、停了或出错） */
export interface RefProgress {
  id: string
  part: RefPart
  index: number
  total: number
  chars: number
  finished?: boolean
}

/** 参考书目录里的一章（num 从 1 数，「正文前」是 0） */
export interface RefChapterInfo {
  num: number
  title: string
  volume?: string
  chars: number
}

// ── 书内内容 ──

export const CHAPTER_STATUS = ['构思', '草稿', '修改中', '定稿', '已发布'] as const
export type ChapterStatus = (typeof CHAPTER_STATUS)[number]

export const CODEX_KINDS = ['角色', '势力', '地点', '体系', '物品', '词条'] as const
export type CodexKind = (typeof CODEX_KINDS)[number]

/** 新建设定卡的预设：金手指按形态建在体系或物品下，带「金手指」标签，用金手指卡的模板 */
export const ENTRY_PRESETS = ['金手指'] as const
export type EntryPreset = (typeof ENTRY_PRESETS)[number]

export interface ChapterNode {
  /** 书内相对路径，如 正文/第01卷/0001-头天上工.md */
  path: string
  num: number
  title: string
  status: ChapterStatus
  chars: number
  /** 同号章纲（大纲/章纲/0001.md），没有就是 undefined */
  outline?: string
  /** 改过、资料没对：记过账，现在的正文和记账那一版对不上（人物状态、伏笔还是按改之前记的）。没记过账的不标 */
  stale?: boolean
}

export interface VolumeNode {
  /** 卷文件夹名，如 第01卷 */
  dir: string
  title: string
  chapters: ChapterNode[]
}

export interface EntryNode {
  path: string
  name: string
  kind: CodexKind
  aliases: string[]
  /** frontmatter 的 tags，如「金手指」 */
  tags?: string[]
}

export interface DocLink {
  path: string
  title: string
}

/** 章纲写好了、正文还没建的一章（书架「大纲」下面单列，不然作者看不到也删不了） */
export interface PlannedChapter {
  path: string
  num: number
  /** 章纲「这章推到哪」下面第一句，书架上鼠标停上去看 */
  goal: string
}

export interface BookTree {
  volumes: VolumeNode[]
  /** planned：正文还没建的章的章纲，按章号 */
  outline: { main: DocLink; volumes: DocLink[]; planned: PlannedChapter[] }
  codex: Record<CodexKind, EntryNode[]>
  /** 伏笔、时间线、作者要求 */
  special: DocLink[]
  materials: DocLink[]
}

export type SnapshotSource = 'human' | 'milestone' | 'ai' | 'format' | 'import' | 'restore'

export const SNAPSHOT_LABEL: Record<SnapshotSource, string> = {
  human: '自动',
  milestone: '里程碑',
  ai: 'AI 改稿',
  format: '排版',
  import: '导入',
  restore: '还原前',
}

export interface SnapshotMeta {
  /** 快照文件名 */
  id: string
  at: number
  source: SnapshotSource
  label?: string
  chars: number
}

// ── AI 提议 ──

export interface Edit {
  /** 原文里要换掉的一段，必须一字不差、只出现一次 */
  find: string
  replace: string
  reason?: string
}

export interface ProposalOutcome {
  accepted: number
  rejected: number
  edited: number
  /** 作者拒绝时写的理由 */
  reasons: string[]
  /** 自动模式下程序替作者整条接受的（作者没审） */
  auto?: boolean
  /** 自动应用后作者一键撤销的时间 */
  reverted?: number
}

/** 提议的三种：改已有文件、新建文件、删文件（挪进书的回收站） */
export type ProposalKind = 'edit' | 'new' | 'delete'
export const KIND_LABEL: Record<ProposalKind, string> = { edit: '修改', new: '新建', delete: '删除' }

export interface Proposal {
  id: string
  kind: ProposalKind
  path: string
  baseHash: string
  baseText: string
  newText: string
  edits: Edit[]
  rationale: string
  threadId: string
  createdAt: number
  status: 'pending' | 'resolved'
  /** 谁提的：AI、整书替换、一键排版。后两种原文变了会按 recompute 在新原文上重算 */
  source?: 'ai' | 'replace' | 'format'
  /** 原文变了按这个在新原文上重算：整书替换、一键排版、写手交的整章正文（body：frontmatter 不动，正文整段换掉） */
  recompute?: { type: 'replace'; find: string; replace: string } | { type: 'format' } | { type: 'body'; body: string }
  outcome?: ProposalOutcome
  resolvedAt?: number
  /** 结果已经在下一轮告诉过 AI */
  reported?: boolean
  /** 作废了：作者用了同一文件上的这条提议，这条已经用不上（proposals.ts 的 retireSuperseded） */
  supersededBy?: string
  /** 和资料库里参考书的对照：撞句、用了人家的名字、节奏（refs/check.ts） */
  refCheck?: RefCheck
  /** 删除提议应用后，文件在回收站（.studio/回收站）里的名字：撤销时从这里挪回原处 */
  trashedAs?: string
}

/** 撞上参考书的一段：在稿子里的位置、在参考书第几章 */
export interface RefHit {
  ref: string
  chapter: number
  chapterTitle: string
  text: string
  /** 一样的字数（不算标点空白）；改字照抄是整段跨度 */
  chars: number
  start?: number
  end?: number
}

/**
 * 交稿后和资料库里参考书的对照（refs/check.ts）。分两级（资料库调研的阈值）：
 *   黄：一字不差 13–19 字、一段改字照抄、同一本书的名字 1–2 个
 *   红：一字不差 20 字以上、同一本书黄的 3 处以上、同一本书的名字 3 个以上
 */
export interface RefCheck {
  level?: 'red' | 'yellow'
  /** 和参考书一字不差的句子（去掉标点空白比），按长短排 */
  overlaps: RefHit[]
  /** 只改了几个字的照抄（种子链） */
  chains?: RefHit[]
  /** 用了参考书的专有名词 */
  names: { ref: string; names: string[] }[]
  /** 勾了文风参考的：节奏和参考书差得多的几项 */
  style: { ref: string; notes: string[] }[]
}

export interface SearchHit {
  path: string
  count: number
  /** 前几处所在的行 */
  samples: { line: number; text: string }[]
}

export interface ProposalReview {
  proposal: Proposal
  /** 现在盘上的原文 */
  current: string
  /** 套到现在原文上的提议结果（原文没变就是 newText） */
  proposed: string
  currentHash: string
  /** 要改的地方后来被改过（作者手改，或用了别的提议）、套不上的 edit 序号 */
  conflicts: number[]
}

export interface Doc {
  path: string
  text: string
  mtime: number
}

export type DocKind = 'chapter' | 'outline' | 'entry' | 'table' | 'requirements' | 'other'

/** 按路径判断文件类型，决定中间编辑区用哪种视图 */
export function docKind(path: string): DocKind {
  if (path.startsWith('正文/')) return 'chapter'
  if (path.startsWith('大纲/')) return 'outline'
  if (path.startsWith('设定/')) return 'entry'
  if (path === '伏笔.md' || path === '时间线.md') return 'table'
  if (path === '作者要求.md') return 'requirements'
  return 'other'
}

export interface Usage {
  input: number
  output: number
  /** 输入里命中缓存的部分（服务商没报就是 undefined） */
  cacheRead?: number
}

/**
 * 生成日志的一行（每本书 .studio/日志/<日期>.jsonl）。ms：离这一轮开始多久；req：这一轮的 requestId（= 回复的 id）。
 * 别的字段看 ev：见 src/shared/runlog.ts 的 describeLog。
 */
export type RunLogEvent =
  | 'turn.start'
  | 'prompt'
  | 'model'
  | 'tool'
  | 'budget'
  | 'proposal'
  | 'writer.start'
  | 'writer.done'
  | 'writer.scrub'
  | 'writer.smooth'
  | 'archivist.start'
  | 'archivist.done'
  | 'reviewer.start'
  | 'reviewer.done'
  | 'fixer.start'
  | 'fixer.done'
  | 'planner.start'
  | 'planner.done'
  | 'planner.name'
  | 'compress'
  | 'turn.end'
export interface RunLogLine {
  at: number
  ms: number
  req: string
  ev: RunLogEvent
  [k: string]: unknown
}

/** 存进对话文件的一条消息。思考过程只存着给人看，下一轮不回传给模型。 */
export interface StoredMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  reasoning?: string
  providerId?: string
  model?: string
  usage?: Usage
  error?: string
  /** 被用户中途停掉的回复 */
  aborted?: boolean
  /** 这一轮工具次数用完、模型收尾停下的（会话里给个「接着做」） */
  budget?: boolean
  /** 这一轮调过的工具（给人看，不回传给模型） */
  tools?: ToolTrace[]
  /** 这一轮自动带上的上下文 */
  context?: string[]
  /** 这一轮提出的修改 */
  proposals?: ProposalCard[]
  at: number
}

export interface ProposalCard {
  id: string
  path: string
  kind: ProposalKind
  count: number
  rationale: string
  /** 自动模式：已经替作者应用了 */
  applied?: boolean
  /** 自动模式：这条没自动应用、等作者审，为什么 */
  held?: string
}

export interface ToolTrace {
  name: string
  args: string
  /** 工具返回的开头一截 */
  result?: string
  /** 还在跑时的进度（子角色：写了多少字、在读哪个文件） */
  progress?: string
}

export interface ThreadMeta {
  id: string
  bookId: string
  title: string
  createdAt: number
  updatedAt: number
  messageCount: number
}

/** 会话压缩（agent/compact.ts）：前 upTo 条消息压成的纪要。消息本身一条不删，模型只看纪要 + 后面的原话 */
export interface ThreadSummary {
  text: string
  /** 压到第几条（不含）：messages[0..upTo) 由纪要代替 */
  upTo: number
  at: number
  model?: string
}

export interface Thread extends ThreadMeta {
  messages: StoredMessage[]
  summary?: ThreadSummary
  /** 只在读对话时带、不落盘：还在生成的那条回复。会话换了窗口（拉出来、收回去）时，新窗口从这里接着显示 */
  live?: StoredMessage
}

export interface ChatRequest {
  requestId: string
  bookId: string
  /** 新对话也由界面先生成好 id，主进程第一次收到时建文件 */
  threadId: string
  ref: ModelRef
  text: string
  /** 作者此刻在中间打开的文件，自动带进上下文 */
  focus?: string
  /** 不经主助手、直接交给子角色的活（章节右键「写这章」「记账」） */
  delegate?: DelegateTask
  /** 自动模式：这一轮的提议程序直接替作者应用，不等审（作者要求、和参考书撞句的除外） */
  auto?: boolean
  /** 输入框底下的「审稿」：写手每交一稿，审稿员接着审这一稿（连着写碰到硬伤停在那章） */
  review?: boolean
  /** 思考深浅（输入框底下「思考」选的那个值，如 high）：这一轮主助手、写手、记账员、章纲编辑都按它；不带 = 不另外指定 */
  thinking?: string
}

/** 交给子角色的活：写手写一章正文，记账员按写完的一章更新资料 */
export interface DelegateTask {
  /** writer 写这章、archivist 记账、reviewer 审稿（只查逻辑、只出意见） */
  role: 'writer' | 'archivist' | 'reviewer'
  chapter: number
  /** 作者这回交代的话（给写手） */
  notes?: string
  /** 这章还没建时用的章名（重写一份还没建的章，沿用原稿的章名，两份稿子落在同一个文件上） */
  title?: string
  /** 书架上标着「改过」的章右键「重新记账」：只管会话里那句怎么写；是不是重记，记账员看记账标记自己知道 */
  rerecord?: boolean
}

export type StreamEvent =
  | { requestId: string; type: 'delta'; text: string }
  | { requestId: string; type: 'reasoning'; text: string }
  | { requestId: string; type: 'context'; items: string[] }
  | { requestId: string; type: 'tool'; trace: ToolTrace; index: number }
  | { requestId: string; type: 'proposal'; card: ProposalCard }
  | { requestId: string; type: 'done'; usage?: Usage; budget?: boolean }
  /** 这一轮开始前把前面的对话压成了纪要（会话里画分隔线） */
  | { requestId: string; type: 'compacted'; summary: ThreadSummary }
  | { requestId: string; type: 'error'; message: string }

/**
 * 窗口之间的通知（会话可以拉成独立窗口）。
 * 界面发的：focus（主窗口当前的书和文件）、agent-ready（会话窗口刚打开，要一次 focus）；
 * 主进程发的：会话窗口开了 / 收回了、有提议在主窗口打开、服务商 / 书 / 提议在别的窗口改过了。
 */
export type UiEvent =
  | { type: 'focus'; bookId: string | null; path: string | null }
  | { type: 'agent-ready' }
  | { type: 'agent-out' }
  | { type: 'agent-docked' }
  | { type: 'open-proposal'; bookId: string; id: string; path: string }
  | { type: 'proposals'; bookId: string }
  | { type: 'providers' }
  | { type: 'books' }
  /** 书架树上点了「写这章」「记账」「审稿」：交给会话那边按当前选的模型去跑 */
  | { type: 'delegate'; bookId: string; task: DelegateTask }
  /** 资料库里的参考书变了（导入、删除、蒸馏完、改了档案） */
  | { type: 'refs' }
  /** 书里一个文件在编辑器外被改了（撤销了自动应用的提议）：开着它的编辑器重读、导航刷新 */
  | { type: 'doc-changed'; bookId: string; path: string }
  /** 书里一个文件在编辑器外被删了（删除提议应用了、撤销了自动新建的）：关掉它的标签页、导航刷新 */
  | { type: 'doc-removed'; bookId: string; path: string }
  /** 资料库里点了「让助手……」：把这句话放进会话输入框，作者看过再发 */
  | { type: 'ask'; bookId: string; text: string }

/** preload 暴露给界面的接口 */
export interface Bridge {
  /** 界面按哪个系统的样子来（darwin / win32 / linux），见 shared/platform.ts */
  platform: string
  presets(): Promise<ProviderPreset[]>
  listProviders(): Promise<ProviderConfig[]>
  saveProvider(input: ProviderInput): Promise<ProviderConfig>
  deleteProvider(id: string): Promise<void>
  fetchModels(input: ProviderInput): Promise<{ protocol: Protocol; models: string[] }>
  testProvider(input: ProviderInput, model: string): Promise<ProbeResult[]>
  tree(bookId: string): Promise<BookTree>
  readDoc(bookId: string, path: string): Promise<Doc>
  writeDoc(bookId: string, path: string, text: string): Promise<Doc>
  /** 只换正文，frontmatter 保持盘上最新；返回今日码字 */
  writeBody(bookId: string, path: string, body: string): Promise<{ doc: Doc; today: number }>
  stats(bookId: string): Promise<{ today: number }>
  /** 生成日志：这一轮（回复 id、回复时间）记了些什么 */
  runLog(bookId: string, requestId: string, at: number): Promise<RunLogLine[]>
  /** 在访达里打开这本书的日志文件夹 */
  openLogFolder(bookId: string): Promise<void>
  /** 打开这一轮的详细日志（发给模型的完整内容）；没开详细日志时没有，返回 false */
  openDetailLog(bookId: string, requestId: string): Promise<boolean>
  getDetailedLog(): Promise<boolean>
  setDetailedLog(on: boolean): Promise<void>
  /** 外观：让滚动条、系统弹窗、右键菜单也跟着深浅色（纸张算浅色） */
  setNativeTheme(source: 'system' | 'light' | 'dark'): Promise<void>
  // 资料库：参考书（所有书共用）
  listRefs(): Promise<RefBookInfo[]>
  /** 弹出选文件，导入一本或几本 txt / md */
  importRefs(): Promise<{ imported: RefBookInfo[]; errors: string[] }>
  refChapters(id: string): Promise<RefChapterInfo[]>
  refChapter(id: string, n: number): Promise<{ title: string; volume?: string; text: string } | null>
  refProfile(id: string, part: RefPart): Promise<string | null>
  saveRefProfile(id: string, part: RefPart, text: string): Promise<RefBookInfo>
  /** 改书名、作者、专有名词表 */
  updateRef(id: string, patch: { title?: string; author?: string; names?: string[] }): Promise<RefBookInfo>
  /** 进系统废纸篓 */
  deleteRef(id: string): Promise<void>
  revealRef(id: string): Promise<void>
  /** 三份档案各要读多少字 */
  estimateDistill(id: string): Promise<{ part: RefPart; chars: number }[]>
  /** 用这个模型写几份档案，写完返回；stopped = 作者点了停止（写好的留着） */
  distillRef(
    id: string,
    model: ModelRef,
    parts: RefPart[],
  ): Promise<{ done: RefPart[]; usage?: Usage; stopped?: boolean; removed: number }>
  abortDistill(id: string): Promise<void>
  /** 正在蒸馏的（关掉资料库再打开接上进度） */
  runningDistills(): Promise<RefProgress[]>
  onRefProgress(cb: (p: RefProgress) => void): () => void
  patchFront(bookId: string, path: string, patch: Record<string, unknown>): Promise<Doc>
  listSnapshots(bookId: string, path: string): Promise<SnapshotMeta[]>
  readSnapshot(bookId: string, path: string, id: string): Promise<string>
  /** ⌘S：存一个里程碑 */
  milestone(bookId: string, path: string, label?: string): Promise<string | null>
  /** 还原到某一版（还原前的样子也会存一份，能撤回） */
  restoreSnapshot(bookId: string, path: string, id: string): Promise<void>
  listProposals(bookId: string, opts?: { path?: string; pending?: boolean; threadId?: string }): Promise<Proposal[]>
  reviewProposal(bookId: string, id: string): Promise<ProposalReview>
  /** 返回同一文件上因此作废的旧提议有几条 */
  applyProposal(
    bookId: string,
    id: string,
    finalText: string,
    expectedHash: string,
    outcome: ProposalOutcome,
  ): Promise<number>
  /** 撤销一条自动应用的提议（文件还是应用完的样子才撤） */
  revertProposal(bookId: string, id: string): Promise<void>
  discardProposal(bookId: string, id: string, reason?: string): Promise<void>
  /** 整书查找：给替换前预览用 */
  searchBook(bookId: string, query: string, scope?: string): Promise<SearchHit[]>
  /** 把替换做成每个文件一条提议，返回 [路径, 提议 id] */
  proposeReplace(bookId: string, find: string, replace: string, paths: string[]): Promise<[string, string][]>
  /** 一键排版做成提议；没什么可排的返回 null */
  proposeFormat(bookId: string, path: string): Promise<string | null>
  createVolume(bookId: string, title: string): Promise<string>
  createChapter(bookId: string, volumeDir?: string, title?: string): Promise<string>
  createOutline(bookId: string, chapterNum: number): Promise<string>
  /** 卷纲：大纲/卷纲/<卷目录>.md，已有就直接返回路径 */
  createVolumeOutline(bookId: string, volumeDir: string): Promise<string>
  createEntry(bookId: string, kind: CodexKind, name: string, preset?: EntryPreset): Promise<string>
  renameDoc(bookId: string, path: string, title: string): Promise<string>
  renameVolume(bookId: string, dir: string, title: string): Promise<void>
  trashDoc(bookId: string, path: string): Promise<void>
  /** 拖拽排序后的整本章节顺序：卷顺序 + 每卷章节路径，主进程按新顺序重编章号 */
  reorder(bookId: string, layout: { dir: string; chapters: string[] }[]): Promise<{ from: string; to: string }[]>
  setChapterStatus(bookId: string, path: string, status: ChapterStatus): Promise<void>
  libraryRoot(): Promise<string>
  /** 整个窗口的缩放比例（1 = 100%） */
  getZoom(): Promise<number>
  setZoom(factor: number): Promise<number>
  /** 放大或缩小一档 */
  stepZoom(dir: 1 | -1): Promise<number>
  onZoom(cb: (factor: number) => void): () => void
  /** 改书的设置（日更目标、单章字数、平台规则覆盖） */
  updateBook(
    id: string,
    patch: Partial<Pick<Book, 'dailyGoal' | 'chapterWords' | 'publish' | 'intro' | 'tags' | 'limits' | 'refs'>>,
  ): Promise<Book>
  /** 封面：data URL（没有返回 null） */
  readCover(id: string): Promise<string | null>
  /** 拖进来、选进来的文件在磁盘上的路径；拿不到返回空字符串 */
  pathForFile(file: File): string
  /** 用系统解码一张图片（HEIC 等也行），返回 JPEG data URL */
  imageToDataUrl(path: string): Promise<string>
  /** 存封面：界面裁好的 JPEG data URL */
  setCover(id: string, dataUrl: string): Promise<Book>
  removeCover(id: string): Promise<Book>
  /** 导出封面到作者选的位置；取消返回 null */
  exportCover(id: string): Promise<string | null>
  copyText(text: string): Promise<void>
  /** 导出 txt：让作者选个文件夹，写进去；返回文件夹路径（取消返回 null） */
  exportTxt(files: { name: string; text: string }[], bom: boolean): Promise<string | null>
  /** 标记已发到某平台：frontmatter 记日期、状态改成已发布、存一份快照 */
  markPublished(bookId: string, path: string, platform: string): Promise<void>
  listBooks(): Promise<Book[]>
  createBook(name: string): Promise<Book>
  renameBook(id: string, name: string): Promise<Book>
  revealBook(id: string): Promise<void>
  /** 这本书写了几章、多少字，是不是正在生成（删书之前给作者看） */
  bookSummary(id: string): Promise<import('./bookdelete').BookSummary>
  /** 删书：整个文件夹挪进系统废纸篓。typed 是作者输的书名，对不上、或者这本书正在生成，都不删（抛错） */
  deleteBook(id: string, typed: string): Promise<void>
  listThreads(bookId: string): Promise<ThreadMeta[]>
  getThread(bookId: string, threadId: string): Promise<Thread | null>
  /** 给对话改名（空的不改）；对话不存在返回 null */
  renameThread(bookId: string, threadId: string, title: string): Promise<ThreadMeta | null>
  deleteThread(bookId: string, threadId: string): Promise<void>
  chat(req: ChatRequest): Promise<void>
  abort(requestId: string): Promise<void>
  /** 流式回复：所有窗口都收得到，各自按 requestId 认领 */
  onStream(cb: (e: StreamEvent) => void): () => void
  /** 会话是不是拉成了独立窗口 */
  agentOut(): Promise<boolean>
  /** 把会话拉成独立窗口（已经开着就切过去） */
  popAgent(): Promise<void>
  /** 关掉会话窗口，收回主窗口右栏 */
  dockAgent(): Promise<void>
  focusAgent(): Promise<void>
  /** 会话窗口里点了提议卡片：在主窗口打开审阅，并把主窗口提到前面 */
  openProposalInMain(e: { bookId: string; id: string; path: string }): Promise<void>
  /** 发给别的窗口 */
  broadcast(e: UiEvent): void
  onUiEvent(cb: (e: UiEvent) => void): () => void
}
