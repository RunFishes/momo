import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { Book, BookTree, ChapterNode } from '@shared/types'
import { splitFrontmatter } from '@shared/text'
import {
  DEFAULT_PLATFORMS,
  bannedWords,
  chapterTitle,
  checkChapter,
  checkNumbers,
  formatForPlatform,
  type Issue,
  type PlatformRule,
} from '@shared/publish'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { flushAll, requestGoto } from '@/editor/registry'
import { cn } from '@/lib/utils'
import s from './PublishPanel.module.less'

interface Props {
  open: boolean
  book: Book
  tree: BookTree | null
  /** 从哪章开始（右键某章进来时） */
  startPath?: string | null
  onClose(): void
  onOpen(path: string): void
  /** 改了书的设置、标了已发布之后刷新 */
  onChanged(): void
}

interface Loaded {
  c: ChapterNode
  body: string
  publishedTo: Record<string, string>
  issues: Issue[]
  chars: number
}

const LAST = 'studio.publish.platform'

/** 平台规则：内置默认 + 书里作者核实后填的覆盖 */
function rulesOf(book: Book): PlatformRule[] {
  return DEFAULT_PLATFORMS.map((r) => ({ ...r, ...(book.publish?.[r.id] ?? {}) }))
}

export function PublishPanel({ open, book, tree, startPath, onClose, onOpen, onChanged }: Props) {
  const chapters = useMemo(() => tree?.volumes.flatMap((v) => v.chapters) ?? [], [tree])
  const rules = useMemo(() => rulesOf(book), [book])
  const [pid, setPid] = useState(() => localStorage.getItem(LAST) ?? 'fanqie')
  const rule = rules.find((r) => r.id === pid) ?? rules[0]
  const [from, setFrom] = useState(0)
  const [to, setTo] = useState(0)
  const [loaded, setLoaded] = useState<Loaded[]>([])
  const [expanded, setExpanded] = useState<string | null>(null)
  const [merge, setMerge] = useState(false)
  const [bom, setBom] = useState(false)
  const [draft, setDraft] = useState<Record<string, Partial<PlatformRule>>>({})
  const [goal, setGoal] = useState('')
  const [maxChars, setMaxChars] = useState('')

  useEffect(() => {
    if (!open) return
    const i = Math.max(
      0,
      chapters.findIndex((c) => c.path === startPath),
    )
    setFrom(i)
    setTo(startPath ? i : chapters.length - 1)
    setDraft(book.publish ?? {})
    setGoal(book.dailyGoal ? String(book.dailyGoal) : '')
    setMaxChars(book.chapterWords?.max ? String(book.chapterWords.max) : '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const picked = useMemo(() => chapters.slice(Math.min(from, to), Math.max(from, to) + 1), [chapters, from, to])

  // 读选中章节的正文、跑检查（正文口径和编辑器一致：去掉 frontmatter 后面那个空行）
  useEffect(() => {
    if (!open || !picked.length) return setLoaded([])
    let alive = true
    void (async () => {
      await flushAll()
      const req = await window.studio
        .readDoc(book.id, '作者要求.md')
        .then((d) => d.text)
        .catch(() => '')
      const banned = bannedWords(req)
      const out = await Promise.all(
        picked.map(async (c): Promise<Loaded> => {
          const { data, body } = splitFrontmatter((await window.studio.readDoc(book.id, c.path)).text)
          const b = body.replace(/^\r?\n/, '')
          const r = checkChapter(b, rule, banned)
          const pub =
            data.publishedTo && typeof data.publishedTo === 'object' ? (data.publishedTo as Record<string, string>) : {}
          return { c, body: b, publishedTo: pub, ...r }
        }),
      )
      if (alive) setLoaded(out)
    })()
    return () => {
      alive = false
    }
  }, [open, picked, rule, book.id])

  const copy = async (text: string, what: string) => {
    await window.studio.copyText(text)
    toast.success(`已复制${what}`, { description: '去平台后台粘贴' })
  }

  const exportTxt = async () => {
    const items = loaded.map((x) => ({
      title: chapterTitle(rule, x.c.num, x.c.title),
      body: formatForPlatform(x.body, rule),
    }))
    const files = merge
      ? [
          {
            name: `${book.name}-${rule.name}-第${picked[0].num}-${picked.at(-1)!.num}章.txt`,
            text: items.map((x) => `${x.title}\n\n${x.body}`).join('\n\n\n'),
          },
        ]
      : items.map((x) => ({ name: `${x.title}.txt`, text: `${x.title}\n\n${x.body}` }))
    const dir = await window.studio.exportTxt(files, bom)
    if (!dir) return
    for (const x of loaded) await window.studio.milestone(book.id, x.c.path, `导出${rule.name}`)
    toast.success(`导出了 ${files.length} 个文件`, { description: dir })
  }

  const mark = async (x: Loaded) => {
    await window.studio.markPublished(book.id, x.c.path, rule.name)
    toast.success(`第${x.c.num}章标记为已发${rule.name}`)
    onChanged()
    setLoaded((l) =>
      l.map((y) =>
        y.c.path === x.c.path
          ? { ...y, publishedTo: { ...y.publishedTo, [rule.name]: new Date().toLocaleDateString('zh-CN') } }
          : y,
      ),
    )
  }

  const goto = (x: Loaded, i: Issue) => {
    onOpen(x.c.path)
    requestGoto(book.id, x.c.path, i.from, i.to)
    onClose()
  }

  const saveSettings = async () => {
    const g = Number(goal)
    const m = Number(maxChars)
    await window.studio.updateBook(book.id, {
      publish: draft,
      dailyGoal: Number.isFinite(g) && g > 0 ? g : 0,
      chapterWords: { ...book.chapterWords, max: Number.isFinite(m) && m > 0 ? m : undefined },
    })
    toast.success('已保存')
    onChanged()
  }

  const setRule = (id: string, k: keyof PlatformRule, v: unknown) =>
    setDraft((d) => ({ ...d, [id]: { ...d[id], [k]: v } }))
  const gaps = checkNumbers(picked.map((c) => c.num))
  const bad = loaded.reduce((n, x) => n + x.issues.filter((i) => i.level === 'error').length, 0)

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[760px]">
        <DialogHeader>
          <DialogTitle>投稿</DialogTitle>
          <DialogDescription>
            按平台格式复制标题和正文，或导出 txt。发之前先过一遍检查，点一条问题直接跳到原文。
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="send">
          <TabsList>
            <TabsTrigger value="send">投稿</TabsTrigger>
            <TabsTrigger value="settings">平台设置</TabsTrigger>
          </TabsList>

          <TabsContent value="send" className="flex flex-col gap-3 pt-2">
            <div className={s.platforms}>
              {rules.map((r) => (
                <button
                  key={r.id}
                  className={cn(r.id === rule.id && s.on)}
                  onClick={() => {
                    setPid(r.id)
                    try {
                      localStorage.setItem(LAST, r.id)
                    } catch {
                      /* 无所谓 */
                    }
                  }}
                >
                  {r.name}
                </button>
              ))}
            </div>
            <div className={s.range}>
              从
              <select value={from} onChange={(e) => setFrom(Number(e.target.value))}>
                {chapters.map((c, i) => (
                  <option key={c.path} value={i}>
                    第{c.num}章 {c.title}
                  </option>
                ))}
              </select>
              到
              <select value={to} onChange={(e) => setTo(Number(e.target.value))}>
                {chapters.map((c, i) => (
                  <option key={c.path} value={i}>
                    第{c.num}章 {c.title}
                  </option>
                ))}
              </select>
              <span>
                共 {picked.length} 章{bad ? `，${bad} 处必须改` : ''}
              </span>
            </div>
            {gaps.length > 0 && <div className={s.global}>章号：{gaps.join('；')}</div>}
            <div className={s.list}>
              {loaded.map((x) => {
                const errs = x.issues.filter((i) => i.level === 'error').length
                const warns = x.issues.length - errs
                const title = chapterTitle(rule, x.c.num, x.c.title)
                return (
                  <div key={x.c.path} className={s.ch}>
                    <div className={s.chHead}>
                      <b>{title}</b>
                      <small>{x.chars} 字</small>
                      {x.publishedTo[rule.name] && <span className={s.done}>已发 {x.publishedTo[rule.name]}</span>}
                      <span className={s.grow} />
                      {errs + warns === 0 ? (
                        <span className={s.ok}>检查通过</span>
                      ) : (
                        <span
                          className={errs ? s.bad : s.warnTxt}
                          onClick={() => setExpanded(expanded === x.c.path ? null : x.c.path)}
                        >
                          {errs ? `${errs} 处必须改` : ''}
                          {errs && warns ? '、' : ''}
                          {warns ? `${warns} 处建议改` : ''} ▾
                        </span>
                      )}
                      <Button size="sm" variant="outline" className="h-7" onClick={() => void copy(title, '标题')}>
                        复制标题
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7"
                        onClick={() => void copy(formatForPlatform(x.body, rule), '正文')}
                      >
                        复制正文
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7"
                        onClick={() => void mark(x)}
                        title={`frontmatter 记下日期，状态改成已发布，存一份快照`}
                      >
                        已发{rule.name}
                      </Button>
                    </div>
                    {expanded === x.c.path && (
                      <ul className={s.issues}>
                        {x.issues.map((i, k) => (
                          <li key={k} onClick={() => goto(x, i)} title="跳到原文">
                            <span className={i.level === 'error' ? s.err : s.warn}>{i.rule}</span>
                            {i.text && <code>{i.text}</code>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )
              })}
            </div>
            <DialogFooter>
              <div className={s.footer}>
                <label>
                  <input type="checkbox" checked={merge} onChange={(e) => setMerge(e.target.checked)} /> 合成一个文件
                </label>
                <label title="有的 Windows 记事本不加 BOM 会乱码">
                  <input type="checkbox" checked={bom} onChange={(e) => setBom(e.target.checked)} /> 带 BOM
                </label>
                <span className={s.grow} />
                {book.intro && (
                  <Button variant="outline" onClick={() => void copy(book.intro!, '简介')}>
                    复制简介
                  </Button>
                )}
                <Button onClick={() => void exportTxt()} disabled={!loaded.length}>
                  导出 txt
                </Button>
              </div>
            </DialogFooter>
          </TabsContent>

          <TabsContent value="settings" className="flex flex-col gap-4 pt-2">
            <div className={s.bookSettings}>
              <label>
                日更目标
                <input type="number" value={goal} placeholder="不设" onChange={(e) => setGoal(e.target.value)} />
              </label>
              <label>
                单章上限（导航和状态栏标红）
                <input
                  type="number"
                  value={maxChars}
                  placeholder="不设"
                  onChange={(e) => setMaxChars(e.target.value)}
                />
              </label>
            </div>
            <div className={s.settings}>
              <span className={s.h}>平台</span>
              <span className={s.h}>
                标题格式（{'{n}'} 章号、{'{title}'} 章名）
              </span>
              <span className={s.h}>段首空格</span>
              <span className={s.h}>段间空行</span>
              <span className={s.h}>字数下限</span>
              <span className={s.h}>字数上限</span>
              {DEFAULT_PLATFORMS.map((d) => {
                const r = { ...d, ...(draft[d.id] ?? {}) }
                return (
                  <div key={d.id} style={{ display: 'contents' }}>
                    <span>{d.name}</span>
                    <input
                      type="text"
                      value={r.titleFormat}
                      onChange={(e) => setRule(d.id, 'titleFormat', e.target.value)}
                    />
                    <input
                      type="checkbox"
                      checked={r.indent}
                      onChange={(e) => setRule(d.id, 'indent', e.target.checked)}
                    />
                    <input
                      type="checkbox"
                      checked={r.blankLine}
                      onChange={(e) => setRule(d.id, 'blankLine', e.target.checked)}
                    />
                    <input
                      type="number"
                      value={r.minChars ?? ''}
                      placeholder="待核实"
                      onChange={(e) => setRule(d.id, 'minChars', e.target.value ? Number(e.target.value) : undefined)}
                    />
                    <input
                      type="number"
                      value={r.maxChars ?? ''}
                      placeholder="待核实"
                      onChange={(e) => setRule(d.id, 'maxChars', e.target.value ? Number(e.target.value) : undefined)}
                    />
                  </div>
                )
              })}
            </div>
            <div className={s.tip}>
              各平台后台的字数口径、单章上下限会变，也没有公开文档，所以默认不填、不查。去你的作者后台看一眼再填，填了检查才会报字数问题。
            </div>
            <DialogFooter>
              <Button onClick={() => void saveSettings()}>保存设置</Button>
            </DialogFooter>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
