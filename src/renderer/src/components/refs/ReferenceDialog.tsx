import { useCallback, useEffect, useState } from 'react'
import { BookMarked, FolderOpen, Pencil, Plus, Sparkles, Square, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { REF_PARTS, type Book, type ModelRef, type RefBookInfo, type RefPart, type RefProgress } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { emitUi, useUiEvent } from '@/hooks/useUiEvent'
import { cn } from '@/lib/utils'
import { ProfileView } from './ProfileView'
import { TocView } from './TocView'
import s from './ReferenceDialog.module.less'
import { words } from '@/lib/platform'

interface Props {
  open: boolean
  /** 当前打开的书：在这里勾它参考哪本、让助手照着做 */
  book: Book | null
  /** 会话里选的模型：蒸馏用它 */
  modelRef: ModelRef | null
  onClose(): void
  /** 改了这本书参考谁（book.json 的 refs） */
  onBookChanged(): void
}

type Tab = RefPart | '指纹' | '目录'
const TABS: Tab[] = [...REF_PARTS, '指纹', '目录']

/** 勾上以后谁用：一句话说清楚 */
const USE: Record<RefPart, string> = {
  文风: '写手写正文时照着学',
  结构: '主助手排大纲时看',
  设定: '主助手搭设定时看',
}

const wan = (n: number) => (n >= 10_000 ? `${Math.round(n / 10_000)} 万字` : `${n} 字`)

/** 资料库：作者导进来的别人的小说。只学手法，不搬内容；所有书共用 */
export function ReferenceDialog({ open, book, modelRef, onClose, onBookChanged }: Props) {
  const [refs, setRefs] = useState<RefBookInfo[]>([])
  const [sel, setSel] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('文风')
  const [importing, setImporting] = useState(false)
  const [renaming, setRenaming] = useState<{ title: string; author: string } | null>(null)

  const reload = useCallback(async () => {
    const list = await window.studio.listRefs()
    setRefs(list)
    setSel((cur) => (cur && list.some((r) => r.id === cur) ? cur : (list[0]?.id ?? null)))
  }, [])
  useEffect(() => {
    if (open) void reload()
  }, [open, reload])
  useUiEvent((e) => {
    if (e.type === 'refs' && open) void reload()
  })

  const ref = refs.find((r) => r.id === sel) ?? null
  useEffect(() => setRenaming(null), [sel])

  // 蒸馏：进度从主进程推过来（关掉资料库也在跑，再打开接上）
  const [running, setRunning] = useState<Record<string, RefProgress>>({})
  const [sizes, setSizes] = useState<Partial<Record<RefPart, number>>>({})
  useEffect(() => {
    if (!open) return
    void window.studio.runningDistills().then((list) => setRunning(Object.fromEntries(list.map((p) => [p.id, p]))))
    return window.studio.onRefProgress((p) =>
      setRunning((m) => {
        const next = { ...m }
        if (p.finished) delete next[p.id]
        else next[p.id] = p
        return next
      }),
    )
  }, [open])
  useEffect(() => {
    if (!ref) return
    void window.studio
      .estimateDistill(ref.id)
      .then((list) => setSizes(Object.fromEntries(list.map((x) => [x.part, x.chars]))))
  }, [ref?.id])

  const distill = async (r: RefBookInfo, parts: RefPart[]) => {
    if (!modelRef) return void toast('先在右边会话里选一个模型，蒸馏用它')
    setRunning((m) => ({ ...m, [r.id]: { id: r.id, part: parts[0], index: 0, total: parts.length, chars: 0 } }))
    try {
      const res = await window.studio.distillRef(r.id, modelRef, parts)
      const used = res.usage ? `，用了输入 ${res.usage.input}、输出 ${res.usage.output} token` : ''
      const cleaned = res.removed ? { description: `档案里有 ${res.removed} 行照抄了原句，已经删掉` } : undefined
      if (res.stopped) toast(`停了${res.done.length ? `，${res.done.join('、')}档案已经写好` : ''}`, cleaned)
      else toast.success(`《${r.title}》的${res.done.join('、')}档案写好了${used}`, cleaned)
    } catch (err) {
      toast.error(
        `蒸馏没成：${err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err)}`,
      )
    } finally {
      setRunning((m) => {
        const next = { ...m }
        delete next[r.id]
        return next
      })
      await reload()
    }
  }

  const importBooks = async () => {
    setImporting(true)
    try {
      const { imported, errors } = await window.studio.importRefs()
      for (const err of errors) toast.error(err)
      if (imported.length) {
        toast.success(
          imported.length === 1
            ? `导入了《${imported[0].title}》：${wan(imported[0].chars)}，${imported[0].chapters} 章`
            : `导入了 ${imported.length} 本`,
        )
        await reload()
        setSel(imported[0].id)
        setTab('目录')
      }
    } finally {
      setImporting(false)
    }
  }

  const remove = async (r: RefBookInfo) => {
    if (
      !window.confirm(
        `把《${r.title}》从资料库里删掉？\n（挪进系统${words.trash}，蒸馏出的档案一起删；参考了它的书会取消勾选）`,
      )
    )
      return
    await window.studio.deleteRef(r.id)
    onBookChanged()
    await reload()
  }

  const saveName = async () => {
    if (!ref || !renaming) return
    await window.studio.updateRef(ref.id, { title: renaming.title, author: renaming.author })
    setRenaming(null)
    await reload()
  }

  const bound = (part: RefPart) => !!ref && !!book?.refs?.[part]?.includes(ref.id)
  const toggleBind = async (part: RefPart, on: boolean) => {
    if (!book || !ref) return
    const ids = (book.refs?.[part] ?? []).filter((x) => x !== ref.id)
    await window.studio.updateBook(book.id, { refs: { ...book.refs, [part]: on ? [...ids, ref.id] : ids } })
    onBookChanged()
  }

  /** 把一句话放进会话输入框（作者看过再发），关掉资料库 */
  const ask = (text: string) => {
    if (!book) return
    emitUi({ type: 'ask', bookId: book.id, text })
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={cn('sm:max-w-[1040px]', s.dialog)}>
        <DialogHeader>
          <DialogTitle>资料库 · 参考书</DialogTitle>
          <DialogDescription>
            导进别人的小说，蒸馏成文风、结构、设定三份档案，所有书共用。只学手法不搬内容：人名、设定、情节和原句都不许用，写手交稿后程序会查有没有照抄。
          </DialogDescription>
        </DialogHeader>
        <div className={s.body}>
          <div className={s.side}>
            <div className={s.list}>
              {refs.length === 0 && <div className={s.empty}>还没有参考书。导入一本 txt 试试（GBK、UTF-8 都行）。</div>}
              {refs.map((r) => (
                <button key={r.id} className={cn(s.item, r.id === sel && s.active)} onClick={() => setSel(r.id)}>
                  <span className={s.itemTitle}>
                    <BookMarked /> 《{r.title}》
                  </span>
                  <span className={s.itemMeta}>
                    {r.author ? `${r.author} · ` : ''}
                    {wan(r.chars)}
                  </span>
                  <span className={s.badges}>
                    {REF_PARTS.map((p) => (
                      <span
                        key={p}
                        className={cn(s.badge, r.profiles[p] && s.done)}
                        title={r.profiles[p] ? `${p}档案已蒸馏` : `${p}档案还没蒸馏`}
                      >
                        {p}
                      </span>
                    ))}
                  </span>
                </button>
              ))}
            </div>
            <Button
              variant="outline"
              size="sm"
              className={s.importBtn}
              disabled={importing}
              onClick={() => void importBooks()}
            >
              {importing ? <Upload className="animate-pulse" /> : <Plus />} {importing ? '导入中…' : '导入 txt / md…'}
            </Button>
          </div>

          {ref ? (
            <div className={s.detail}>
              <div className={s.head}>
                {renaming ? (
                  <div className={s.rename}>
                    <Input
                      value={renaming.title}
                      placeholder="书名"
                      onChange={(e) => setRenaming({ ...renaming, title: e.target.value })}
                    />
                    <Input
                      value={renaming.author}
                      placeholder="作者（可空）"
                      onChange={(e) => setRenaming({ ...renaming, author: e.target.value })}
                    />
                    <Button size="sm" onClick={() => void saveName()}>
                      保存
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setRenaming(null)}>
                      取消
                    </Button>
                  </div>
                ) : (
                  <div className={s.titleRow}>
                    <h3>《{ref.title}》</h3>
                    <span className={s.author}>{ref.author ?? '作者没认出来'}</span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      title="改书名、作者"
                      onClick={() => setRenaming({ title: ref.title, author: ref.author ?? '' })}
                    >
                      <Pencil />
                    </Button>
                    <span className={s.grow} />
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      title={`在${words.files}中显示`}
                      onClick={() => void window.studio.revealRef(ref.id)}
                    >
                      <FolderOpen />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      title="从资料库删掉"
                      onClick={() => void remove(ref)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                )}
                <div className={s.meta}>
                  {wan(ref.chars)} · {ref.chapters} 章{ref.volumes ? ` · ${ref.volumes} 卷` : ''} ·{' '}
                  {ref.encoding.toUpperCase()} · 来自 {ref.source}
                </div>
              </div>

              {book && (
                <div className={s.bind}>
                  <span className={s.bindLabel}>《{book.name}》参考它的：</span>
                  {REF_PARTS.map((p) => (
                    <label key={p} className={s.bindItem} title={USE[p]}>
                      <Checkbox checked={bound(p)} onCheckedChange={(v) => void toggleBind(p, v === true)} />
                      {p}
                      <small>{USE[p]}</small>
                    </label>
                  ))}
                </div>
              )}

              <DistillBar
                ref_={ref}
                progress={running[ref.id]}
                sizes={sizes}
                model={modelRef?.model}
                onStart={(parts) => void distill(ref, parts)}
                onStop={() => void window.studio.abortDistill(ref.id)}
              />

              <div className={s.tabs} role="tablist">
                {TABS.map((t) => (
                  <button
                    key={t}
                    role="tab"
                    aria-selected={tab === t}
                    className={cn(s.tab, tab === t && s.tabOn)}
                    onClick={() => setTab(t)}
                  >
                    {t}
                    {REF_PARTS.includes(t as RefPart) && !ref.profiles[t as RefPart] && (
                      <span className={s.dot} title="还没蒸馏" />
                    )}
                  </button>
                ))}
              </div>

              <div className={s.pane}>
                {tab === '目录' ? (
                  <TocView key={ref.id} refId={ref.id} />
                ) : tab === '指纹' ? (
                  <div className={s.fingerprint}>
                    <p className={s.note}>
                      程序从全书均匀抽 40 章数出来的，不靠模型的感觉。写手交稿后会拿稿子的同样几样数字和它比。
                    </p>
                    <ul>
                      {ref.style.split('\n').map((l) => (
                        <li key={l}>{l}</li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <ProfileView
                    key={`${ref.id}:${tab}`}
                    ref_={ref}
                    part={tab}
                    onSaved={() => void reload()}
                    onAsk={book ? ask : undefined}
                    action={
                      running[ref.id] ? null : (
                        <Button
                          size="sm"
                          variant={ref.profiles[tab] ? 'ghost' : 'default'}
                          onClick={() => void distill(ref, [tab])}
                          title={`从全书抽样读约 ${wan(sizes[tab] ?? 0)}`}
                        >
                          <Sparkles />{' '}
                          {ref.profiles[tab] ? '重新蒸馏这份' : `蒸馏这一份（读约 ${wan(sizes[tab] ?? 0)}）`}
                        </Button>
                      )
                    }
                  />
                )}
              </div>
            </div>
          ) : (
            <div className={cn(s.detail, s.blank)}>左边导入一本参考书。</div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** 蒸馏这一行：没蒸过的说清读多少、用哪个模型；在蒸的显示进度和停止 */
function DistillBar({
  ref_,
  progress,
  sizes,
  model,
  onStart,
  onStop,
}: {
  ref_: RefBookInfo
  progress?: RefProgress
  sizes: Partial<Record<RefPart, number>>
  model?: string
  onStart(parts: RefPart[]): void
  onStop(): void
}) {
  const missing = REF_PARTS.filter((p) => !ref_.profiles[p])
  if (progress)
    return (
      <div className={cn(s.distill, s.distilling)}>
        <Sparkles className="animate-pulse" />
        <span>
          正在写第 {progress.index + 1}/{progress.total} 份：{progress.part}档案
          {progress.chars ? `，已写 ${progress.chars} 字` : '，在读抽样…'}
        </span>
        <span className={s.grow} />
        <Button size="sm" variant="outline" onClick={onStop}>
          <Square /> 停止
        </Button>
      </div>
    )
  if (!missing.length)
    return (
      <div className={cn(s.distill, s.quiet)}>
        三份档案都有了{ref_.distilledWith ? `（用 ${ref_.distilledWith} 蒸馏）` : ''}
        。每份右上角能重新蒸馏，也能直接改。
      </div>
    )
  const total = missing.reduce((n, p) => n + (sizes[p] ?? 0), 0)
  return (
    <div className={s.distill}>
      <span>
        {missing.length === 3 ? '还没蒸馏。' : `还差${missing.join('、')}档案。`}
        从全书抽样读约 {wan(total)}（全书的 {Math.max(1, Math.round((total / ref_.chars) * 100))}%），
        {model ? `用会话里选的模型 ${model} 写` : '先在右边会话里选一个模型'}。
      </span>
      <span className={s.grow} />
      <Button size="sm" disabled={!model} onClick={() => onStart(missing)}>
        <Sparkles /> 蒸馏{missing.length === 3 ? '三份档案' : missing.join('、')}
      </Button>
    </div>
  )
}
