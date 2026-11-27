import { useEffect, useMemo, useState } from 'react'
import { Check, Columns2, Pencil, Rows3, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import type { ProposalReview } from '@shared/types'
import {
  assembleRows,
  blockText,
  diffRows,
  rowBlocks,
  type BlockChoice,
  type DiffRow,
  type RowBlock,
  type Seg,
  type SideLine,
} from '@shared/diff'
import { splitFrontmatter } from '@shared/text'
import { Button } from '@/components/ui/button'
import { flushAll, notifyDocChanged } from '@/editor/registry'
import { useHotkeys } from '@/hooks/useHotkeys'
import { emitUi } from '@/hooks/useUiEvent'
import { askText } from '@/components/AskHost'
import { cn } from '@/lib/utils'
import { pathLabel } from '@/lib/tree'
import { RefCheckPanel } from './RefCheckPanel'
import s from './ReviewView.module.less'
import { keys } from '@/lib/platform'

interface Props {
  bookId: string
  proposalId: string
  /** 处理完（应用或整条放弃）以后 */
  onDone(): void
}

type Decision = 'accept' | 'reject' | 'edit'
type Mode = 'split' | 'unified'
const QUICK_REASONS = ['AI 味', '太书面', '不合人设', '改坏剧情', '没必要改']
const MODE_KEY = 'studio.reviewMode'
/** 每处改动前后各留几行没改的，再多就折起来 */
const CTX = 2

const loadMode = (): Mode => {
  try {
    return localStorage.getItem(MODE_KEY) === 'unified' ? 'unified' : 'split'
  } catch {
    return 'split'
  }
}

/**
 * 正文这类文件 frontmatter 两边一样时，只比正文，免得审阅时看到一堆元数据。
 * 写手交的新章节也只看正文：frontmatter（id、标题、状态）是程序生成的。
 */
function splitForReview(current: string, proposed: string, newChapter: boolean) {
  const a = splitFrontmatter(current)
  const b = splitFrontmatter(proposed)
  if (a.rawFront !== null && a.rawFront === b.rawFront) {
    const head = current.slice(0, current.length - a.body.length)
    return { head, a: a.body, b: b.body }
  }
  if (newChapter && current === '' && b.rawFront !== null)
    return { head: proposed.slice(0, proposed.length - b.body.length), a: '', b: b.body }
  return { head: '', a: current, b: proposed }
}

/** 删文件：章节只看正文（frontmatter 是程序生成的），别的整个文件都给作者看 */
function deleteParts(current: string, path: string) {
  const a = splitFrontmatter(current)
  if (path.startsWith('正文/') && a.rawFront !== null)
    return { head: current.slice(0, current.length - a.body.length), a: a.body, b: '' }
  return { head: '', a: current, b: '' }
}

type Item =
  | { kind: 'row'; row: number }
  | { kind: 'fold'; from: number; to: number; key: string }
  | { kind: 'block'; block: RowBlock }

/** 排版：每处改动整块显示，中间没改的只留前后各 CTX 行，其余折起来（点开就全显示） */
function layout(rows: DiffRow[], blocks: RowBlock[], opened: Set<string>): Item[] {
  const items: Item[] = []
  const filled = (from: number, to: number) =>
    rows.slice(from, to).filter((r) => (r.left ?? r.right)!.text.trim()).length
  const run = (from: number, to: number, keepHead: number, keepTail: number) => {
    const key = `${from}-${to}`
    // 藏起来的不到 3 段就不折了：折叠条本身也占一行
    if (opened.has(key) || to - from <= keepHead + keepTail || filled(from + keepHead, to - keepTail) < 3) {
      for (let r = from; r < to; r++) items.push({ kind: 'row', row: r })
      return
    }
    for (let r = from; r < from + keepHead; r++) items.push({ kind: 'row', row: r })
    items.push({ kind: 'fold', from: from + keepHead, to: to - keepTail, key })
    for (let r = to - keepTail; r < to; r++) items.push({ kind: 'row', row: r })
  }
  let prev = 0
  blocks.forEach((b, i) => {
    if (b.start > prev) run(prev, b.start, i === 0 ? 0 : CTX, CTX)
    items.push({ kind: 'block', block: b })
    prev = b.end
  })
  if (prev < rows.length && blocks.length) run(prev, rows.length, CTX, 0)
  return items
}

const Segs = ({ segs }: { segs: Seg[] }) => (
  <>
    {segs.map((g, k) =>
      g.kind === 'equal' ? (
        <span key={k}>{g.text}</span>
      ) : (
        <span key={k} className={g.kind === 'del' ? s.delChars : s.insChars}>
          {g.text}
        </span>
      ),
    )}
  </>
)

/** 并排的半边：行号 + 文字；没有这一行就是斜纹空位 */
function Half({ line, side, changed }: { line: SideLine | null; side: 'left' | 'right'; changed: boolean }) {
  if (!line) return <div className={cn(s.half, s.filler)} />
  return (
    <div className={cn(s.half, changed && (side === 'left' ? s.old : s.new), !line.text && s.blankLine)}>
      <span className={s.no}>{line.text ? line.no : ''}</span>
      <span className={s.text}>
        <Segs segs={line.segs} />
      </span>
    </div>
  )
}

/** 合并看的一行：旧行号、新行号、文字 */
function ULine({ line, side }: { line: SideLine; side: 'left' | 'right' | 'both' }) {
  return (
    <div className={cn(s.urow, side === 'left' && s.old, side === 'right' && s.new, !line.text && s.blankLine)}>
      <span className={s.no}>{line.text ? line.no : ''}</span>
      <span className={s.no}>{side === 'both' || !line.text ? '' : side === 'left' ? '−' : '+'}</span>
      <span className={s.text}>
        <Segs segs={line.segs} />
      </span>
    </div>
  )
}

/**
 * AI 提议的审阅（对标 VS Code 的对比视图）：左边原文、右边 AI 改的，按段对齐、只标改了的字；
 * 连着的改动段算一处，每处 ✓ 接受 / ✗ 拒绝（可附理由）/ ✎ 手改。「合并」切成单栏（窄的时候用）。
 * ⌘↵ 接受当前这处、⌘⌫ 拒绝、⌥] ⌥[ 换处。全部处理完点「应用」才写盘。
 */
export function ReviewView({ bookId, proposalId, onDone }: Props) {
  const [review, setReview] = useState<ProposalReview | null>(null)
  const [decisions, setDecisions] = useState<Map<number, Decision>>(new Map())
  const [edited, setEdited] = useState<Map<number, string>>(new Map())
  const [reasons, setReasons] = useState<Map<number, string>>(new Map())
  const [cursor, setCursor] = useState(0)
  const [opened, setOpened] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [mode, setModeState] = useState<Mode>(loadMode)
  const setMode = (m: Mode) => {
    setModeState(m)
    try {
      localStorage.setItem(MODE_KEY, m)
    } catch {
      /* 存不了就算了 */
    }
  }

  useEffect(() => {
    let alive = true
    void flushAll()
      .then(() => window.studio.reviewProposal(bookId, proposalId))
      .then((r) => alive && setReview(r))
      .catch((e) => toast.error((e as Error).message))
    return () => {
      alive = false
    }
  }, [bookId, proposalId])

  const parts = useMemo(
    () =>
      !review
        ? null
        : review.proposal.kind === 'delete'
          ? deleteParts(review.current, review.proposal.path)
          : splitForReview(
              review.current,
              review.proposed,
              review.proposal.kind === 'new' && review.proposal.path.startsWith('正文/'),
            ),
    [review],
  )
  const rows = useMemo(() => (parts ? diffRows(parts.a, parts.b) : []), [parts])
  const blocks = useMemo(() => rowBlocks(rows), [rows])
  const items = useMemo(() => layout(rows, blocks, opened), [rows, blocks, opened])
  // 新文件左边全空、删文件右边全空，并排没意义，只看单栏
  const isDelete = review?.proposal.kind === 'delete'
  const isNew = !isDelete && (review?.proposal.kind === 'new' || parts?.a === '')
  const view: Mode = isNew || isDelete ? 'unified' : mode
  const isChapter = review?.proposal.path.startsWith('正文/')

  // 手改从哪儿开始改：AI 有新写法就从新写法改；这处是整段删掉的，就从原文改（连段落之间的空行一起，排版不乱）
  const editStart = (b: RowBlock) =>
    rows.slice(b.start, b.end).some((r) => r.right?.text.trim())
      ? blockText(rows, b, 'right')
      : blockText(rows, b, 'left')

  const decide = (id: number, d: Decision) => {
    setDecisions((m) => new Map(m).set(id, d))
    const b = blocks.find((x) => x.id === id)
    if (d === 'edit' && b) setEdited((m) => (m.has(id) ? m : new Map(m).set(id, editStart(b))))
    const i = blocks.findIndex((x) => x.id === id)
    if (d !== 'edit' && i >= 0) setCursor(Math.min(i + 1, blocks.length - 1))
  }
  const all = (d: Decision) => setDecisions(new Map(blocks.map((b) => [b.id, d])))

  const done = blocks.filter((b) => decisions.has(b.id)).length
  const current = blocks[cursor]

  useHotkeys(
    useMemo(
      () => ({
        'mod+enter': () =>
          review?.proposal.status === 'pending' && !isDelete && current && decide(current.id, 'accept'),
        'mod+backspace': () =>
          review?.proposal.status === 'pending' && !isDelete && current && decide(current.id, 'reject'),
        'alt+]': () => setCursor((c) => Math.min(c + 1, blocks.length - 1)),
        'alt+[': () => setCursor((c) => Math.max(c - 1, 0)),
      }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [current, blocks, review, isDelete],
    ),
  )

  useEffect(() => {
    document.getElementById(`block-${cursor}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [cursor])

  if (!review || !parts) return <div className={s.empty}>读取提议…</div>
  const p = review.proposal

  // 撤销自动模式替作者应用的这条（删掉的文件放回原处）
  const revert = async () => {
    try {
      await flushAll()
      await window.studio.revertProposal(bookId, p.id)
      // 撤销自动新建的：文件挪进了回收站，关掉它的标签页；别的（含放回删掉的）：编辑器重读
      emitUi({ type: p.kind === 'new' ? 'doc-removed' : 'doc-changed', bookId, path: p.path })
      toast.success(isDelete ? `放回去了：${pathLabel(p.path)}` : '撤销了：文件回到这次改之前的样子', {
        description: '下一轮会告诉 AI 你撤了这条',
      })
      onDone()
    } catch (e) {
      toast.error((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }

  // 删文件：点「删掉」挪进回收站（会话卡片上能一键放回）
  const remove = async () => {
    setBusy(true)
    try {
      await flushAll()
      await window.studio.applyProposal(bookId, p.id, '', review.currentHash, {
        accepted: 1,
        rejected: 0,
        edited: 0,
        reasons: [],
      })
      emitUi({ type: 'doc-removed', bookId, path: p.path })
      toast.success(`删了：${pathLabel(p.path)}，挪进了回收站`, { description: '会话里这张卡片上能一键放回' })
      onDone()
    } catch (e) {
      toast.error((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setBusy(false)
    }
  }

  const keep = async () => {
    const reason = await askText({
      title: '不删了',
      description: '说一句为什么，下一轮告诉 AI（可不填）',
      placeholder: '比如：这章纲我还要',
      ok: '不删',
    })
    if (reason === null) return
    await window.studio.discardProposal(bookId, p.id, reason || undefined)
    onDone()
  }

  const apply = async () => {
    // 照搬参考书超过红线的：应用前再问一次
    if (
      p.refCheck?.level === 'red' &&
      !window.confirm(
        '这条照搬参考书超过了红线（顶上列着每一处）。确定要应用吗？\n（可以先手改掉那几处，或者点「让写手重写，避开这几处」）',
      )
    )
      return
    const undecided = blocks.length - done
    if (undecided && !window.confirm(`还有 ${undecided} 处没处理，没处理的按「拒绝」算？`)) return
    setBusy(true)
    try {
      const choose = (b: RowBlock): BlockChoice => {
        const d = decisions.get(b.id)
        if (d === 'edit') return { kind: 'edit', text: edited.get(b.id) ?? editStart(b) }
        return { kind: d === 'accept' ? 'right' : 'left' }
      }
      const body = assembleRows(rows, blocks, choose)
      // 新建的文件全拒了就不建，连 frontmatter 也不留
      const finalText = !review.current && !body.trim() ? '' : parts.head + body
      const rejected = blocks.filter((b) => !decisions.has(b.id) || decisions.get(b.id) === 'reject')
      const outcome = {
        accepted: blocks.filter((b) => decisions.get(b.id) === 'accept').length,
        rejected: rejected.length + review.conflicts.length,
        edited: blocks.filter((b) => decisions.get(b.id) === 'edit').length,
        reasons: rejected.map((b) => reasons.get(b.id)).filter((r): r is string => !!r),
      }
      await flushAll()
      const retired = await window.studio.applyProposal(bookId, p.id, finalText, review.currentHash, outcome)
      notifyDocChanged(bookId, p.path)
      toast.success(
        `已应用：收 ${outcome.accepted}、拒 ${outcome.rejected}${outcome.edited ? `、手改 ${outcome.edited}` : ''}，改前改后都存了快照`,
        {
          description: retired ? `这个文件上另外 ${retired} 条提议要改的地方已经改过了，用不上，已作废` : undefined,
        },
      )
      onDone()
    } catch (e) {
      toast.error((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setBusy(false)
    }
  }

  const discard = async () => {
    const reason = await askText({
      title: '整条不要了',
      description: '说一句为什么，AI 下次会照着调整（可不填）',
      placeholder: '比如：AI 味太重',
      ok: '不要了',
    })
    if (reason === null) return
    await window.studio.discardProposal(bookId, p.id, reason || undefined)
    onDone()
  }

  const renderRow = (r: number) => {
    const row = rows[r]
    const blank = !(row.left ?? row.right)!.text
    return view === 'split' ? (
      <div key={`r${r}`} className={cn(s.row, blank && s.blankRow)}>
        <Half line={row.left} side="left" changed={false} />
        <Half line={row.right} side="right" changed={false} />
      </div>
    ) : (
      <div key={`r${r}`} className={cn(blank && s.blankRow)}>
        <ULine line={row.left!} side="both" />
      </div>
    )
  }

  const renderBlock = (b: RowBlock, i: number) => {
    const d = decisions.get(b.id)
    const reason = reasons.get(b.id)
    const inBlock = rows.slice(b.start, b.end)
    const lefts = inBlock.map((r) => r.left).filter((l): l is SideLine => !!l)
    const rights = inBlock.map((r) => r.right).filter((l): l is SideLine => !!l)
    const editor = (
      <textarea
        className={s.editBox}
        value={edited.get(b.id) ?? editStart(b)}
        onChange={(e) => setEdited((m) => new Map(m).set(b.id, e.target.value))}
        onClick={(e) => e.stopPropagation()}
      />
    )
    let body: React.ReactNode
    if (view === 'split') {
      body =
        d === 'edit' ? (
          <div className={s.row}>
            <div className={cn(s.stack, s.old)}>
              {lefts.map((l) => (
                <div key={l.no} className={s.half}>
                  <span className={s.no}>{l.no}</span>
                  <span className={s.text}>
                    <Segs segs={l.segs} />
                  </span>
                </div>
              ))}
            </div>
            <div className={s.editHalf}>{editor}</div>
          </div>
        ) : (
          inBlock.map((row, k) => (
            <div key={k} className={s.row}>
              <Half line={row.left} side="left" changed />
              <Half line={row.right} side="right" changed />
            </div>
          ))
        )
    } else {
      body = (
        <>
          {lefts.map((l) => (
            <ULine key={`l${l.no}`} line={l} side="left" />
          ))}
          {d === 'edit' ? (
            <div className={s.editHalf}>{editor}</div>
          ) : (
            rights.map((l) => <ULine key={`r${l.no}`} line={l} side="right" />)
          )}
        </>
      )
    }
    return (
      <div
        key={`b${b.id}`}
        id={`block-${i}`}
        className={cn(
          s.block,
          i === cursor && !isDelete && s.current,
          d === 'accept' && s.isAccept,
          d === 'reject' && s.isReject,
        )}
      >
        <div className={s.blockHead} onClick={() => setCursor(i)}>
          <span className={s.blockNo}>
            {isDelete ? (p.status === 'pending' ? '要删掉的内容' : '删掉的内容') : isNew ? '新文件' : `第 ${i + 1} 处`}
          </span>
          {d && (
            <span className={cn(s.state, s[d])}>
              {d === 'accept' ? '已接受' : d === 'reject' ? '已拒绝' : '手改中'}
            </span>
          )}
          <span className={s.grow} />
          {/* 已经处理过的（自动应用的、作废的）只能看；删文件只有整个删或不删，在顶上点 */}
          {p.status === 'pending' && !isDelete && (
            <>
              <button className={s.okBtn} title={`接受（${keys('mod+enter')}）`} onClick={() => decide(b.id, 'accept')}>
                <Check size={13} /> 接受
              </button>
              <button
                className={s.rejectBtn}
                title={`拒绝（${keys('mod+backspace')}）`}
                onClick={() => decide(b.id, 'reject')}
              >
                <X size={13} /> 拒绝
              </button>
              <button title="手改：在 AI 的改法上自己改" onClick={() => decide(b.id, 'edit')}>
                <Pencil size={12} /> 手改
              </button>
            </>
          )}
        </div>
        {body}
        {d === 'reject' && (
          <div className={s.reasons}>
            <span>为什么不要（AI 下次会注意，可不选）：</span>
            {QUICK_REASONS.map((r) => (
              <button
                key={r}
                className={cn(reason === r && s.on)}
                onClick={() => setReasons((m) => new Map(m).set(b.id, r))}
              >
                {r}
              </button>
            ))}
            <input
              placeholder="自己写…"
              defaultValue={reason && !QUICK_REASONS.includes(reason) ? reason : ''}
              onBlur={(e) => e.target.value.trim() && setReasons((m) => new Map(m).set(b.id, e.target.value.trim()))}
            />
          </div>
        )}
      </div>
    )
  }

  const renderItem = (it: Item) =>
    it.kind === 'row' ? (
      renderRow(it.row)
    ) : it.kind === 'fold' ? (
      <div key={it.key} className={s.fold}>
        <button onClick={() => setOpened((o) => new Set(o).add(it.key))}>
          ⋯ {rows.slice(it.from, it.to).filter((r) => (r.left ?? r.right)!.text.trim()).length} 段没改，点开 ⋯
        </button>
      </div>
    ) : (
      renderBlock(it.block, blocks.indexOf(it.block))
    )

  if (isDelete)
    return (
      <div className={s.wrap}>
        <div className={s.bar}>
          <b>
            <Trash2 size={13} className={s.barIcon} />
            AI 提议删除{pathLabel(p.path)}
          </b>
          <span className={cn(s.grow, s.why)} title={p.rationale}>
            · {p.rationale}
          </span>
          {p.status === 'pending' ? (
            review.current ? (
              <>
                <Button size="sm" variant="outline" onClick={() => void keep()}>
                  不删
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => void remove()}
                  disabled={busy}
                  title="挪进这本书的回收站，会话卡片上能一键放回"
                >
                  删掉
                </Button>
              </>
            ) : (
              <Button size="sm" variant="outline" onClick={() => void keep()}>
                不用删了
              </Button>
            )
          ) : (
            <>
              <span>
                {p.supersededBy
                  ? '已作废'
                  : p.outcome?.reverted
                    ? '删了又放回去了'
                    : p.outcome?.auto
                      ? '自动模式替你删了，下面是删掉的内容（在回收站里）'
                      : p.outcome?.accepted
                        ? '已删掉，下面是删掉的内容（在回收站里）'
                        : '你没让删'}
              </span>
              {!!p.outcome?.accepted && !p.outcome.reverted && !p.supersededBy && (
                <Button size="sm" variant="outline" onClick={() => void revert()} title="从回收站放回原处">
                  放回原处
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={onDone}>
                关掉
              </Button>
            </>
          )}
        </div>
        <div className={s.scroll}>
          {!review.current && p.status === 'pending' ? (
            <div className={s.empty}>这个文件已经不在了（可能已经在左边删过），不用再删</div>
          ) : (
            <div className={cn(s.diff, s.unified, isChapter ? s.prose : s.notes)}>{items.map(renderItem)}</div>
          )}
        </div>
      </div>
    )

  return (
    <div className={s.wrap}>
      <div className={s.bar}>
        <b>
          {p.source === 'format' ? '排版' : p.source === 'replace' ? '替换' : 'AI 提议'}
          {isNew ? '新建文件' : ` ${blocks.length} 处`}
        </b>
        <span className={cn(s.grow, s.why)} title={p.rationale}>
          · {p.rationale}
        </span>
        {!isNew && (
          <span className={s.modes}>
            <button
              className={cn(view === 'split' && s.on)}
              onClick={() => setMode('split')}
              title="并排：左原文、右 AI 改的"
            >
              <Columns2 size={14} />
            </button>
            <button
              className={cn(view === 'unified' && s.on)}
              onClick={() => setMode('unified')}
              title="合并：一栏看，旧的红、新的绿（窄的时候用）"
            >
              <Rows3 size={14} />
            </button>
          </span>
        )}
        {p.status === 'pending' ? (
          <>
            <span>
              已处理 {done}/{blocks.length}
            </span>
            <Button size="sm" variant="outline" onClick={() => all('accept')}>
              全部接受
            </Button>
            <Button size="sm" variant="outline" onClick={() => all('reject')}>
              全部拒绝
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void discard()}>
              整条不要
            </Button>
            <Button
              size="sm"
              onClick={() => void apply()}
              disabled={busy || (!blocks.length && !review.conflicts.length)}
            >
              应用
            </Button>
          </>
        ) : (
          // 从会话卡片点开已经处理过的：只能看，不能再应用；下面是当时的原文 → 当时改成的样子
          <>
            <span>
              {p.supersededBy
                ? '已作废：这个文件用了另一条提议'
                : p.outcome?.reverted
                  ? '自动应用后你撤销了'
                  : p.outcome?.auto
                    ? '自动模式替你应用了，下面是当时改的'
                    : p.outcome
                      ? `已处理：收 ${p.outcome.accepted}、拒 ${p.outcome.rejected}`
                      : '已处理'}
            </span>
            {p.outcome?.auto && !p.outcome.reverted && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void revert()}
                title="文件回到这次改之前的样子（新建的挪进回收站）"
              >
                撤销这次改动
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={onDone}>
              关掉
            </Button>
          </>
        )}
      </div>
      <div className={s.scroll}>
        <RefCheckPanel bookId={bookId} proposal={p} />
        {review.conflicts.length > 0 && (
          <div className={s.conflicts}>
            <h4>
              这 {review.conflicts.length} 处要改的地方后来被改过了（你手改的，或用了别的提议），没法自动套，不会应用：
            </h4>
            <ul>
              {review.conflicts.map((i) => (
                <li key={i}>
                  <del>{p.edits[i].find}</del> → <ins>{p.edits[i].replace}</ins>
                </li>
              ))}
            </ul>
          </div>
        )}
        {blocks.length === 0 && !review.conflicts.length && <div className={s.empty}>和现在的原文没有区别</div>}
        {blocks.length > 0 && (
          <div className={cn(s.diff, view === 'split' ? s.split : s.unified, isChapter ? s.prose : s.notes)}>
            {view === 'split' && !isNew && (
              <div className={cn(s.row, s.sides)}>
                <span>原文</span>
                <span>AI 改的</span>
              </div>
            )}
            {items.map(renderItem)}
          </div>
        )}
      </div>
    </div>
  )
}
