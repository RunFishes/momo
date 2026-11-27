import { Fragment, useEffect, useRef, useState } from 'react'
import { ArrowUp, Square } from 'lucide-react'
import {
  KIND_LABEL,
  type DelegateTask,
  type ModelRef,
  type Proposal,
  type ProposalCard,
  type ProposalKind,
  type ProviderConfig,
  type StoredMessage,
  type StreamEvent,
  type ThreadSummary,
} from '@shared/types'
import { FilePen, Trash2, Undo2, Zap } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { flushAll } from '@/editor/registry'
import { useAutoMode } from '@/lib/auto'
import { useReviewMode } from '@/lib/review'
import { useThinking } from '@/lib/thinking'
import { cn } from '@/lib/utils'
import { pathLabel } from '@/lib/tree'
import { AutoToggle } from './AutoToggle'
import { ModelPicker } from './ModelPicker'
import { ReviewToggle } from './ReviewToggle'
import { ThinkingPicker } from './ThinkingPicker'
import { Markdown } from './Markdown'
import { RunLogDialog } from './RunLogDialog'
import s from './Chat.module.less'
import { emitUi, useUiEvent } from '../hooks/useUiEvent'
import { isMac } from '@/lib/platform'

type Message = StoredMessage & { pending?: boolean }

const TOOL_LABEL: Record<string, string> = {
  list_files: '看目录',
  read_file: '读文件',
  search: '全书搜索',
  get_context: '取章节上下文',
  propose_edit: '提出修改',
  propose_new_file: '提议新文件',
  propose_delete: '提议删除',
  read_method: '读方法卡',
  write_chapter: '交给写手',
  write_chapters: '连着写',
  update_records: '交给记账员',
  review_chapters: '交给审稿员',
  compress_history: '压缩对话',
  read_proposal: '看提议',
  read_history: '看历史版本',
  read_threads: '看对话',
  read_reference: '读参考书',
  search_reference: '在参考书里找',
}

/** 书架树上「交给写手 / 记账 / 审稿」发来的活，在会话里显示成这样一句 */
const delegateText = (t: DelegateTask) =>
  t.role === 'writer'
    ? `交给写手：写第 ${t.chapter} 章${t.notes ? `（${t.notes}）` : ''}`
    : t.role === 'reviewer'
      ? `交给审稿员：审第 ${t.chapter} 章（只查逻辑）`
      : t.rerecord
        ? `交给记账员：第 ${t.chapter} 章改过了，重新记账`
        : `交给记账员：第 ${t.chapter} 章写完了，记账`

interface Props {
  bookId: string
  /** null = 新对话，发第一句时才生成 id */
  threadId: string | null
  modelRef: ModelRef | null
  /** 输入框底下换模型用：所有服务商（只列勾了的模型） */
  providers: ProviderConfig[]
  onModelChange(ref: ModelRef): void
  /** 当前模型那家服务商能选的思考档（服务商设置里填的，没填按预设）；空的不显示「思考」 */
  thinkingLevels?: string[]
  /** 作者此刻在中间打开的文件，发消息时自动带上 */
  focus?: string | null
  onNeedProvider(): void
  /** 新对话发出第一句后回报 id */
  onThreadStarted(id: string): void
  /** 点提议卡片：在中间打开审阅 */
  onOpenProposal(id: string, path: string): void
  /** 提议状态有变（审阅完）时外面加一，卡片重读状态 */
  proposalsTick?: number
}

const errText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** 卡片右边的状态：待审、收几拒几、已自动应用、已撤销、已作废；删除的说「已删 / 没删」 */
function cardState(kind: ProposalKind, st: Proposal | undefined): string {
  const o = st?.outcome
  if (st?.status !== 'resolved' || !o) return '待审 →'
  if (st.supersededBy) return '已作废'
  if (o.reverted) return kind === 'delete' ? '已放回' : '已撤销'
  if (kind === 'delete') return o.auto ? '已自动删除' : o.accepted ? '已删' : '没删'
  return o.auto ? '已自动应用' : `收 ${o.accepted} 拒 ${o.rejected}`
}

// 一轮结束后刷新对话列表、提议横幅这些，由外面 useChatActivity 统一做（会话可能在另一个窗口里跑）
export function Chat({
  bookId,
  threadId: initialThread,
  modelRef,
  providers,
  onModelChange,
  thinkingLevels,
  focus,
  onNeedProvider,
  onThreadStarted,
  onOpenProposal,
  proposalsTick,
}: Props) {
  const [messages, setMessages] = useState<Message[]>([])
  // 只认挂载时给的那段对话：新对话发出第一句后父组件会把 id 传回来，那时不能重读（会冲掉正在流的回复）
  const [opened] = useState(initialThread)
  const [loading, setLoading] = useState(!!opened)
  const threadRef = useRef(opened)
  // 这段对话里提议的处理状态，给卡片显示「待审 / 收 2 拒 1」
  const [proposalState, setProposalState] = useState<Map<string, Proposal>>(new Map())
  // 点了「日志」的那条回复
  const [logOf, setLogOf] = useState<Message | null>(null)
  // 会话压缩的纪要：前 upTo 条压成了它，会话里在那儿画一条分隔线
  const [summary, setSummary] = useState<ThreadSummary | undefined>()
  const [showSummary, setShowSummary] = useState(false)
  useEffect(() => {
    const tid = threadRef.current
    if (!tid) return
    void window.studio
      .listProposals(bookId, { threadId: tid })
      .then((list) => setProposalState(new Map(list.map((p) => [p.id, p]))))
  }, [bookId, proposalsTick])
  const [input, setInput] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)
  // 输入框底下的菜单（模型、思考）选完把焦点交回这里，接着打字、回车就发
  const focusInput = () => inputRef.current?.focus()
  // 自动模式：AI 的提议由程序直接替作者应用（开关在输入框底下模型名旁边）
  const [auto] = useAutoMode()
  // 写完审稿：写手每交一稿，审稿员接着审（开关在「自动」旁边）
  const [review] = useReviewMode()
  // 思考深浅：选的值这家列了才算，不然按「默认」（不另外指定）
  const [pickedThinking, setThinking] = useThinking()
  const thinking = thinkingLevels?.includes(pickedThinking) ? pickedThinking : undefined
  const [running, setRunning] = useState<string | null>(null)
  const runningRef = useRef<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  // 打开一段已有的对话：从书文件夹读回来。
  // 回复还在生成（刚从另一个窗口换过来）：接上那条，后面的流按 requestId 接着拼，停止按钮也照样能用
  useEffect(() => {
    if (!opened) return
    let alive = true
    void window.studio.getThread(bookId, opened).then((t) => {
      if (!alive) return
      const list: Message[] = t?.messages ?? []
      if (t?.live) {
        list.push({ ...t.live, pending: true })
        runningRef.current = t.live.id
        setRunning(t.live.id)
      }
      setMessages(list)
      setSummary(t?.summary)
      setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [bookId, opened])

  // 主进程推回来的流：按 requestId 找到那条回复往上拼
  useEffect(
    () =>
      window.studio.onStream((e: StreamEvent) => {
        // 这一轮开头压了一次（只认这个会话自己发出去的那轮）
        if (e.type === 'compacted' && runningRef.current === e.requestId) setSummary(e.summary)
        setMessages((list) =>
          list.map((m) => {
            if (m.id !== e.requestId) return m
            switch (e.type) {
              case 'delta':
                return { ...m, text: m.text + e.text }
              case 'reasoning':
                return { ...m, reasoning: (m.reasoning ?? '') + e.text }
              case 'done':
                return { ...m, pending: false, usage: e.usage, budget: e.budget }
              case 'compacted':
                return m
              case 'error':
                return { ...m, pending: false, error: e.message }
              case 'context':
                return { ...m, context: e.items }
              case 'proposal':
                return { ...m, proposals: [...(m.proposals ?? []), e.card] }
              case 'tool': {
                const tools = [...(m.tools ?? [])]
                tools[e.index] = e.trace
                return { ...m, tools }
              }
            }
          }),
        )
        if ((e.type === 'done' || e.type === 'error') && runningRef.current === e.requestId) {
          runningRef.current = null
          setRunning(null)
        }
      }),
    [],
  )

  // 用户没往上翻时，跟着新字滚到底
  useEffect(() => {
    const el = scrollRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [messages])

  // 发一轮：作者打的字，或者书架树上交给子角色的活（delegate）
  const dispatch = async (text: string, delegate?: DelegateTask) => {
    if (!modelRef) {
      onNeedProvider()
      return false
    }
    const requestId = crypto.randomUUID()
    const now = Date.now()
    setMessages((list) => [
      ...list,
      { id: crypto.randomUUID(), role: 'user', text, at: now },
      { id: requestId, role: 'assistant', text: '', model: modelRef.model, at: now, pending: true },
    ])
    setRunning(requestId)
    runningRef.current = requestId
    stick.current = true
    let threadId = threadRef.current
    const fresh = !threadId
    if (!threadId) threadId = threadRef.current = crypto.randomUUID()
    // 自动模式会直接改文件：先把编辑器里没存的字存掉，免得被覆盖或者盖掉 AI 的改动
    if (auto) await flushAll()
    await window.studio.chat({
      requestId,
      bookId,
      threadId,
      ref: modelRef,
      text,
      focus: focus ?? undefined,
      delegate,
      ...(auto && { auto: true }),
      ...(review && { review: true }),
      ...(thinking && { thinking }),
    })
    if (fresh) onThreadStarted(threadId)
    return true
  }

  const send = async () => {
    const text = input.trim()
    if (!text || running) return
    setInput('')
    await dispatch(text)
  }

  useUiEvent((e) => {
    // 资料库里点了「让助手……」：话放进输入框，作者看过、改过再发
    if (e.type === 'ask' && e.bookId === bookId) {
      setInput((cur) => (cur.trim() ? `${cur.trim()}\n${e.text}` : e.text))
      setTimeout(() => inputRef.current?.focus(), 0)
      return
    }
    if (e.type !== 'delegate' || e.bookId !== bookId) return
    if (runningRef.current) return void window.alert('会话这边还在回复，等这一轮结束再交过来。')
    void dispatch(delegateText(e.task), e.task)
  })

  const reloadProposals = () => {
    const tid = threadRef.current
    if (tid)
      void window.studio
        .listProposals(bookId, { threadId: tid })
        .then((list) => setProposalState(new Map(list.map((p) => [p.id, p]))))
  }

  // 撤销一条自动应用的提议（或放回删掉的文件）：主进程撤，撤完让编辑器重读、导航刷新（会话可能在独立窗口里，用 emitUi 通知两边）
  const revert = async (id: string, path: string, kind: ProposalKind) => {
    try {
      await flushAll()
      await window.studio.revertProposal(bookId, id)
      // 撤销自动新建的：文件挪进了回收站，关掉它的标签页；别的（含放回删掉的）：编辑器重读
      emitUi({ type: kind === 'new' ? 'doc-removed' : 'doc-changed', bookId, path })
      reloadProposals()
      toast.success(kind === 'delete' ? `放回去了：${pathLabel(path)}` : '撤销了：文件回到这次改之前的样子', {
        description: '下一轮会告诉 AI 你撤了这条',
      })
    } catch (e) {
      toast.error(errText(e))
    }
  }

  // 一条回复里提了好几个删除：一次删掉（和在审阅里一个个点「删掉」一样，挪进回收站，能一个个放回）
  const deleteAll = async (cards: ProposalCard[]) => {
    const names = cards.map((c) => pathLabel(c.path)).join('、')
    if (!window.confirm(`把这 ${cards.length} 个文件挪进回收站？\n${names}\n（每个都能在卡片上一键放回）`)) return
    await flushAll()
    let done = 0
    for (const c of cards) {
      try {
        const r = await window.studio.reviewProposal(bookId, c.id)
        await window.studio.applyProposal(bookId, c.id, '', r.currentHash, {
          accepted: 1,
          rejected: 0,
          edited: 0,
          reasons: [],
        })
        emitUi({ type: 'doc-removed', bookId, path: c.path })
        done++
      } catch (e) {
        toast.error(`${pathLabel(c.path)}：${errText(e)}`)
      }
    }
    reloadProposals()
    if (done) toast.success(`删了 ${done} 个，挪进了回收站`, { description: '下一轮会告诉 AI' })
  }

  const stop = () => {
    if (!running) return
    setMessages((list) => list.map((m) => (m.id === running ? { ...m, aborted: true } : m)))
    void window.studio.abort(running)
  }

  return (
    <div className={s.chat}>
      <div
        ref={scrollRef}
        className={s.scroll}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
      >
        <div className={s.thread}>
          {!loading && messages.length === 0 && (
            <div className={s.welcome}>
              <h2>想写点什么？</h2>
              <p>{modelRef ? `当前模型：${modelRef.model}` : '先在左边添加一个模型服务商'}</p>
            </div>
          )}
          {messages.map((m, i) => (
            <Fragment key={m.id}>
              {summary && i === summary.upTo && (
                <div className={s.compacted}>
                  <span>前面 {summary.upTo} 条已经压成纪要：模型只看纪要和后面的原话，原文都还在</span>
                  <button onClick={() => setShowSummary((v) => !v)}>{showSummary ? '收起' : '看纪要'}</button>
                  {showSummary && <div className={s.summaryText}>{summary.text}</div>}
                </div>
              )}
              {m.role === 'user' ? (
                <div className={s.user}>{m.text}</div>
              ) : (
                <div className={s.assistant}>
                  <div className={s.byline}>
                    {m.model}
                    {m.context && m.context.length > 0 && (
                      <span className={s.ctx} title="这一轮自动带上的内容">
                        带了：{m.context.join('、')}
                      </span>
                    )}
                  </div>
                  {m.tools
                    ?.filter((x) => x.progress && x.result === undefined)
                    .map((x, i) => (
                      <div key={i} className={s.working}>
                        {TOOL_LABEL[x.name] ?? x.name} · {x.progress}
                      </div>
                    ))}
                  {m.tools && m.tools.length > 0 && (
                    <details className={s.tools}>
                      <summary>
                        查了 {m.tools.length} 次：{m.tools.map((x) => TOOL_LABEL[x.name] ?? x.name).join('、')}
                      </summary>
                      {m.tools.map((x, i) => (
                        <div key={i} className={s.tool}>
                          <b>{TOOL_LABEL[x.name] ?? x.name}</b> <code>{x.args}</code>
                          {x.result ? (
                            <div className={s.toolResult}>{x.result}</div>
                          ) : (
                            <div className={s.toolResult}>…</div>
                          )}
                        </div>
                      ))}
                    </details>
                  )}
                  {m.reasoning && (
                    <details className={s.reasoning} open={m.pending && !m.text}>
                      <summary>思考过程</summary>
                      <div>{m.reasoning}</div>
                    </details>
                  )}
                  {m.text && <Markdown text={m.text} />}
                  {m.proposals?.map((c) => {
                    const st = proposalState.get(c.id)
                    const o = st?.outcome
                    const isDelete = c.kind === 'delete'
                    // 自动应用的：卡片标「已自动应用」，下面能一键撤销；撤销过的标「已撤销」。删掉的文件（不管谁点的）都能放回
                    const autoDone = st?.status === 'resolved' && o?.auto
                    const undoable =
                      st?.status === 'resolved' &&
                      !!o &&
                      !st.supersededBy &&
                      !o.reverted &&
                      (o.auto || (isDelete && o.accepted > 0))
                    return (
                      <Fragment key={c.id}>
                        <button
                          className={cn(s.card, autoDone && !o?.reverted && s.cardAuto)}
                          onClick={() => onOpenProposal(c.id, c.path)}
                          title={
                            st?.supersededBy
                              ? '这个文件后来用了另一条提议（或者删了），这条用不上了，不用再审'
                              : autoDone
                                ? `自动模式替你${isDelete ? '删了' : '应用了'}，点开看${isDelete ? '删了什么' : '改了什么'}`
                                : c.held
                                  ? `自动模式没直接应用：${c.held}`
                                  : undefined
                          }
                        >
                          {autoDone ? <Zap size={16} /> : isDelete ? <Trash2 size={16} /> : <FilePen size={16} />}
                          <span className={s.cardMain}>
                            <b>
                              {KIND_LABEL[c.kind]} {pathLabel(c.path)}
                              {c.kind === 'edit' && ` · ${c.count} 处`}
                            </b>
                            <small>{c.held && st?.status !== 'resolved' ? `没自动应用：${c.held}` : c.rationale}</small>
                          </span>
                          <span
                            className={
                              st?.status === 'resolved'
                                ? autoDone && !o?.reverted
                                  ? s.cardAutoText
                                  : s.cardDone
                                : s.cardTodo
                            }
                          >
                            {cardState(c.kind, st)}
                          </span>
                        </button>
                        {undoable && (
                          <button
                            className={s.undo}
                            onClick={() => void revert(c.id, c.path, c.kind)}
                            title={isDelete ? '从回收站放回原处' : '文件回到这次改之前的样子（新建的挪进回收站）'}
                          >
                            <Undo2 size={12} /> {isDelete ? '撤销，放回原处' : '撤销这次改动'}
                          </button>
                        )}
                      </Fragment>
                    )
                  })}
                  {(() => {
                    const dels = (m.proposals ?? []).filter(
                      (c) => c.kind === 'delete' && proposalState.get(c.id)?.status === 'pending',
                    )
                    return dels.length > 1 ? (
                      <button
                        className={s.deleteAll}
                        onClick={() => void deleteAll(dels)}
                        title="一次删掉上面这几个待审的文件（挪进回收站，能一个个放回）"
                      >
                        <Trash2 size={12} /> 全部删掉（{dels.length} 个）
                      </button>
                    ) : null
                  })()}
                  {m.pending && <span className={s.cursor} />}
                  {m.budget && !running && m.id === messages.at(-1)?.id && (
                    // 这一轮工具次数用完、先停下了：点一下就是发「接着做」
                    <button
                      className={s.more}
                      onClick={() => void dispatch('接着做')}
                      title="这一轮调工具的次数用完了，先停在这里；点一下让它接着做"
                    >
                      接着做 →
                    </button>
                  )}
                  {m.error && <div className={s.error}>{m.error}</div>}
                  {m.aborted && <div className={s.usage}>（中途停了）</div>}
                  {!m.pending && (
                    <div className={s.usage}>
                      {m.usage && (
                        <>
                          输入 {m.usage.input}
                          {m.usage.cacheRead != null && <> · 命中缓存 {m.usage.cacheRead}</>} · 输出 {m.usage.output}{' '}
                          tokens
                        </>
                      )}
                      <button
                        className={s.logBtn}
                        onClick={() => setLogOf(m)}
                        title="这一轮调了几次模型、用了哪些工具、各多久"
                      >
                        日志
                      </button>
                    </div>
                  )}
                </div>
              )}
            </Fragment>
          ))}
        </div>
      </div>

      <div className={s.composer}>
        <div className={s.box}>
          <Textarea
            ref={inputRef}
            value={input}
            placeholder={isMac ? '说点什么…（⏎ 发送，⇧⏎ 换行）' : '说点什么…（Enter 发送，Shift+Enter 换行）'}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send()
              }
            }}
          />
          <div className={s.actions}>
            <div className={s.meta}>
              <ModelPicker
                providers={providers}
                value={modelRef}
                onChange={onModelChange}
                onManage={onNeedProvider}
                onDone={focusInput}
              />
              {!!thinkingLevels?.length && (
                <ThinkingPicker levels={thinkingLevels} value={thinking} onChange={setThinking} onDone={focusInput} />
              )}
              <AutoToggle />
              <ReviewToggle />
            </div>
            {running ? (
              <Button size="icon" variant="secondary" className="rounded-full size-6" onClick={stop} title="停止">
                <Square className="fill-current size-2.5" />
              </Button>
            ) : (
              <Button
                size="icon"
                className="rounded-full size-6"
                onClick={() => void send()}
                disabled={!input.trim()}
                title="发送"
              >
                <ArrowUp className="size-3.5" />
              </Button>
            )}
          </div>
        </div>
      </div>
      {logOf && <RunLogDialog bookId={bookId} requestId={logOf.id} at={logOf.at} onClose={() => setLogOf(null)} />}
    </div>
  )
}
