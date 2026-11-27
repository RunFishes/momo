import { useEffect, useMemo, useState } from 'react'
import { Code2, Table2, X } from 'lucide-react'
import { toast } from 'sonner'
import type { Book, BookTree } from '@shared/types'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { NovelEditor, type EditorStats, type SaveState } from '@/editor/NovelEditor'
import { useHotkeys } from '@/hooks/useHotkeys'
import type { Tabs } from '@/hooks/useTabs'
import { docInfo, neighbor, volumeOf } from '@/lib/tree'
import { cn } from '@/lib/utils'
import { StatusBar } from './StatusBar'
import { EntryForm } from '@/components/codex/EntryForm'
import { HistoryPanel } from '@/components/history/HistoryPanel'
import { ReviewView } from '@/components/review/ReviewView'
import type { Proposal } from '@shared/types'
import { splitFrontmatter } from '@shared/text'
import { flushAll } from '@/editor/registry'
import { TableView } from '@/components/codex/TableView'
import s from './EditorArea.module.less'
import { keys } from '@/lib/platform'

interface Props {
  book: Book
  tree: BookTree | null
  tabs: Tabs
  /** 执行改树的操作（新建章节等） */
  run<T>(op: () => Promise<T>): Promise<T | undefined>
  /** 存盘后刷新树（更新字数），调用方自己节流 */
  onSaved?(): void
  /** 正在审阅的提议 */
  reviewing: { id: string; path: string } | null
  onReview(r: { id: string; path: string } | null): void
  /** 提议有变（新提议、审阅完）时外面加一 */
  proposalsTick: number
  /** 专注模式（⌘.） */
  focusMode: boolean
  /** 点了刷新就加一：开着的编辑器、表单、表格全部按盘上的重新读 */
  reloadTick: number
}

type PaneId = 'main' | 'split'

export function EditorArea({
  book,
  tree,
  tabs,
  run,
  onSaved,
  reviewing,
  onReview,
  proposalsTick,
  focusMode,
  reloadTick,
}: Props) {
  const [focused, setFocused] = useState<PaneId>('main')
  const [stats, setStats] = useState<Record<PaneId, EditorStats | null>>({ main: null, split: null })
  const [save, setSave] = useState<Record<PaneId, SaveState | null>>({ main: null, split: null })
  const [today, setToday] = useState(0)
  // 伏笔/时间线切到源码看的那几个
  const [sourceMode, setSourceMode] = useState<Set<string>>(new Set())
  const [historyOpen, setHistoryOpen] = useState(false)
  const [showChanges, setShowChanges] = useState(() => localStorage.getItem('studio.showChanges') === '1')
  // 「显示我的改动」的基准：每个开着的文件最近一份快照（按编辑器口径切好）
  const [bases, setBases] = useState<Record<string, string | null>>({})
  const [baseTick, setBaseTick] = useState(0)
  const [showMentions, setShowMentions] = useState(() => localStorage.getItem('studio.mentions') !== '0')
  // 设定词：卡片名字和别名（两个字以上，免得单字满篇标）
  const mentionTerms = useMemo(
    () =>
      showMentions
        ? Object.values(tree?.codex ?? {})
            .flat()
            .flatMap((e) =>
              [e.name, ...e.aliases]
                .filter((x) => x && x.length >= 2)
                .map((term) => ({ term, name: e.name, path: e.path })),
            )
        : [],
    [tree, showMentions],
  )
  // 当前主栏文件的待审提议（编辑区顶上的横幅）
  const [pending, setPending] = useState<Proposal[]>([])
  useEffect(() => {
    if (!tabs.active) return setPending([])
    void window.studio.listProposals(book.id, { path: tabs.active, pending: true }).then(setPending)
  }, [book.id, tabs.active, proposalsTick])

  useEffect(() => {
    void window.studio.stats(book.id).then((r) => setToday(r.today))
  }, [book.id])

  // 同一个文件不在两边同时开两个编辑器（各自自动保存会互相覆盖）
  const paths: Record<PaneId, string | null> = {
    main: tabs.active,
    split: tabs.split === tabs.active ? null : tabs.split,
  }
  const pane = focused === 'split' && tabs.split ? 'split' : 'main'
  const focusedPath = paths[pane]

  const newChapter = async () => {
    const path = await run(() => window.studio.createChapter(book.id, volumeOf(tree, tabs.active)))
    if (path) tabs.open(path)
  }

  const modeOf = (path: string): 'chapter' | 'notes' | 'full' => {
    const info = docInfo(tree, path)
    return info.kind === 'chapter' ? 'chapter' : info.kind === 'entry' || /^大纲\/章纲\//.test(path) ? 'notes' : 'full'
  }

  useEffect(() => {
    try {
      localStorage.setItem('studio.showChanges', showChanges ? '1' : '0')
    } catch {
      /* 无所谓 */
    }
    if (!showChanges) return setBases({})
    const open = [paths.main, paths.split].filter((x): x is string => !!x)
    void Promise.all(
      open.map(async (p) => {
        const list = await window.studio.listSnapshots(book.id, p)
        if (!list[0]) return [p, null] as const
        const text = await window.studio.readSnapshot(book.id, p, list[0].id)
        return [p, modeOf(p) === 'full' ? text : splitFrontmatter(text).body.replace(/^\r?\n/, '')] as const
      }),
    ).then((pairs) => setBases(Object.fromEntries(pairs)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showChanges, paths.main, paths.split, book.id, baseTick, reloadTick])

  const milestone = async (path: string) => {
    const id = await window.studio.milestone(book.id, path)
    toast[id ? 'success' : 'message'](id ? '已存里程碑，历史里能看到' : '和上一版一样，没有重复存')
    setBaseTick((n) => n + 1)
  }

  useHotkeys(
    useMemo(
      () => ({
        'mod+shift+h': () => setHistoryOpen((o) => !o),
        'mod+shift+l': () => {
          if (!focusedPath) return
          void flushAll()
            .then(() => window.studio.proposeFormat(book.id, focusedPath))
            .then((id) => (id ? onReview({ id, path: focusedPath }) : toast('格式没什么要改的')))
        },
        'mod+w': () => focusedPath && tabs.close(focusedPath),
        // 和 Safari 一样：⌥⌘W 关掉其他标签
        'mod+alt+w': () => tabs.active && tabs.closeOthers(tabs.active),
        'mod+n': () => void newChapter(),
      }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [focusedPath, tabs, tree, book.id],
    ),
  )

  /** [[名字]] → 设定卡（名字或别名对得上），在右半屏打开 */
  const openLink = (name: string) => {
    const hit = Object.values(tree?.codex ?? {})
      .flat()
      .find((e) => e.name === name || e.aliases.includes(name))
    if (hit) tabs.open(hit.path, true)
    else toast(`设定里没有「${name}」`, { description: '在左边设定里点 + 建一张卡' })
  }

  const renameEntry = async (path: string, name: string) => {
    const next = await run(() => window.studio.renameDoc(book.id, path, name))
    if (next && next !== path) tabs.move([{ from: path, to: next }])
  }

  const editor = (id: PaneId) => {
    const path = paths[id]
    if (!path) return null
    const info = docInfo(tree, path)
    const isChapter = info.kind === 'chapter'
    const hasForm = info.kind === 'entry' || /^大纲\/章纲\//.test(path)
    const isTable = info.kind === 'table'
    const showSource = sourceMode.has(path)
    const toggleSource = () =>
      setSourceMode((m) => {
        const n = new Set(m)
        if (n.has(path)) n.delete(path)
        else n.add(path)
        return n
      })
    const go = (dir: -1 | 1) => {
      const next = neighbor(tree, path, dir)
      if (!next) return
      if (id === 'main') tabs.open(next)
      else tabs.open(next, true)
    }
    return (
      <div className={s.pane}>
        {id === 'split' && (
          <div className={s.paneHead}>
            <span>{info.title}</span>
            <button className={s.close} onClick={tabs.closeSplit} title="关掉右半屏">
              <X />
            </button>
          </div>
        )}
        {id === 'main' && reviewing?.path !== path && pending.length > 0 && (
          <div className={s.banner}>
            <b>
              {pending[0].source === 'format'
                ? '排版建议'
                : pending[0].source === 'replace'
                  ? '替换待审'
                  : pending[0].kind === 'delete'
                    ? 'AI 提议删掉这个文件'
                    : 'AI 提议'}
            </b>
            <span className={s.bannerWhy}>
              {pending.length > 1 ? `${pending.length} 条待审 · ` : ''}
              {pending[0].rationale}
            </span>
            <button onClick={() => onReview({ id: pending[0].id, path })}>审阅 →</button>
          </div>
        )}
        {isTable && (
          <div className={s.paneHead}>
            <span>{showSource ? '源码（md 表格）' : '表格视图'}</span>
            <button className={s.close} onClick={toggleSource} title={showSource ? '切回表格' : '看源码'}>
              {showSource ? <Table2 /> : <Code2 />}
            </button>
          </div>
        )}
        {hasForm && (
          <EntryForm
            key={`form:${path}:${reloadTick}`}
            bookId={book.id}
            path={path}
            onRename={(n) => void renameEntry(path, n)}
          />
        )}
        {isChapter && info.chapter && (
          <div className={s.chapterHead}>
            <h1>
              第{info.chapter.num}章　{info.chapter.title}
            </h1>
            <small>{info.chapter.status}</small>
          </div>
        )}
        {id === 'main' && reviewing?.path === path ? (
          <ReviewView
            key={reviewing.id}
            bookId={book.id}
            proposalId={reviewing.id}
            onDone={() => {
              // 新建文件的提议被整条拒掉：文件不存在，把标签也关了
              void window.studio.readDoc(book.id, path).catch(() => tabs.close(path))
              onReview(null)
              onSaved?.()
              setBaseTick((n) => n + 1)
            }}
          />
        ) : isTable && !showSource ? (
          <TableView
            key={`table:${path}:${reloadTick}`}
            bookId={book.id}
            path={path}
            title={info.title}
            onSaved={onSaved}
          />
        ) : (
          <NovelEditor
            key={`${book.id}:${path}:${showSource}:${reloadTick}`}
            bookId={book.id}
            path={path}
            mode={isChapter ? 'chapter' : hasForm ? 'notes' : 'full'}
            onLink={openLink}
            onMilestone={() => void milestone(path)}
            focusMode={focusMode}
            mentionTerms={isChapter ? mentionTerms : undefined}
            onOpenPath={(p) => tabs.open(p, true)}
            changeBase={showChanges ? (bases[path] ?? null) : null}
            onStats={(st) => setStats((m) => ({ ...m, [id]: st }))}
            onSaveState={(st) => {
              setSave((m) => ({ ...m, [id]: st }))
              if (st === 'saved') onSaved?.()
            }}
            onToday={setToday}
            onPrevDoc={() => go(-1)}
            onNextDoc={() => go(1)}
            onFocus={() => setFocused(id)}
          />
        )}
      </div>
    )
  }

  const focusedInfo = focusedPath ? docInfo(tree, focusedPath) : null

  return (
    <div className={s.area}>
      <div className={`${s.tabbar} drag`}>
        {tabs.tabs.map((p, i) => (
          <ContextMenu key={p}>
            <ContextMenuTrigger asChild>
              <div
                role="tab"
                aria-selected={p === tabs.active}
                className={cn(s.tab, p === tabs.active && s.active)}
                onClick={() => tabs.open(p)}
                onAuxClick={(e) => e.button === 1 && tabs.close(p)}
                title={p}
              >
                <span>{docInfo(tree, p).title}</span>
                <button
                  className={s.close}
                  onClick={(e) => {
                    e.stopPropagation()
                    tabs.close(p)
                  }}
                  title={`关闭（${keys('mod+w')}）`}
                >
                  <X />
                </button>
              </div>
            </ContextMenuTrigger>
            {/* 右键：关这个、关其他、关右边、全关；关掉的都是存好了的（编辑器边写边存） */}
            <ContextMenuContent onCloseAutoFocus={(e) => e.preventDefault()}>
              <ContextMenuItem onSelect={() => tabs.close(p)}>
                关闭<ContextMenuShortcut>{keys('mod+w')}</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem disabled={tabs.tabs.length < 2} onSelect={() => tabs.closeOthers(p)}>
                关闭其他标签{p === tabs.active && <ContextMenuShortcut>{keys('alt+mod+w')}</ContextMenuShortcut>}
              </ContextMenuItem>
              <ContextMenuItem disabled={i === tabs.tabs.length - 1} onSelect={() => tabs.closeRight(p)}>
                关闭右侧标签
              </ContextMenuItem>
              <ContextMenuItem onSelect={tabs.closeAll}>全部关闭</ContextMenuItem>
              <ContextMenuSeparator />
              {/* 正在看的那个不能再在右边开一份（同一个文件两个编辑器会互相覆盖） */}
              <ContextMenuItem disabled={p === tabs.active} onSelect={() => tabs.open(p, true)}>
                {tabs.split === p ? '关掉右半屏' : '在右半屏打开'}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        ))}
      </div>

      {!tabs.active && !tabs.split ? (
        <div className={s.empty}>
          <h2>{book.name}</h2>
          <div>
            {tree && tree.volumes.every((v) => v.chapters.length === 0)
              ? '还没有章节：在左边卷名旁点 + 写第一章，或者先在右边跟 AI 把大纲聊出来'
              : `从左边点开一章开始写，${keys('mod')}+点击在右半屏对照打开`}
          </div>
          <div>
            <kbd>{keys('mod+n')}</kbd> 新建一章　<kbd>{keys('alt+↑↓')}</kbd> 换章　<kbd>{keys('mod+f')}</kbd> 查找
          </div>
          <div>
            <kbd>{keys('mod+\\')}</kbd> 收起导航　<kbd>{keys('mod+j')}</kbd> 收起会话　<kbd>{keys('mod+.')}</kbd> 专注
          </div>
        </div>
      ) : (
        <div className={s.body}>
          <ResizablePanelGroup orientation="horizontal" className={s.panes}>
            <ResizablePanel id="main" minSize="30%">
              {editor('main') ?? <div className={s.empty}>左边点开一个文件</div>}
            </ResizablePanel>
            {paths.split && (
              <>
                <ResizableHandle />
                <ResizablePanel id="split" minSize="25%" defaultSize="45%">
                  {editor('split')}
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>
          {historyOpen && focusedPath && (
            <HistoryPanel
              key={focusedPath}
              bookId={book.id}
              path={focusedPath}
              title={docInfo(tree, focusedPath).title}
              onClose={() => setHistoryOpen(false)}
              onRestored={() => {
                onSaved?.()
                setBaseTick((n) => n + 1)
              }}
            />
          )}
        </div>
      )}

      <StatusBar
        // 没开文件时状态栏空着，不显示上一本书留下的字数
        stats={focusedPath ? stats[pane] : null}
        save={focusedPath ? save[pane] : null}
        today={today}
        goal={book.dailyGoal}
        maxChars={book.chapterWords?.max}
        isChapter={focusedInfo?.kind === 'chapter'}
        showMentions={showMentions}
        onToggleMentions={() =>
          setShowMentions((v) => {
            try {
              localStorage.setItem('studio.mentions', v ? '0' : '1')
            } catch {
              /* 无所谓 */
            }
            return !v
          })
        }
        showChanges={showChanges}
        onToggleChanges={() => setShowChanges((v) => !v)}
        onToggleHistory={() => setHistoryOpen((o) => !o)}
      />
    </div>
  )
}
