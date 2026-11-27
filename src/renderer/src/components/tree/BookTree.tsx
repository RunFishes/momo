import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import {
  BookOpen,
  ChevronRight,
  FileText,
  ListTree,
  Plus,
  ScanSearch,
  ScrollText,
  Table2,
  UserRound,
} from 'lucide-react'
import {
  CHAPTER_STATUS,
  CODEX_KINDS,
  type BookTree as Tree,
  type ChapterNode,
  type ChapterStatus,
  type CodexKind,
  type EntryPreset,
  type VolumeNode,
} from '@shared/types'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { cn } from '@/lib/utils'
import s from './BookTree.module.less'
import { emitUi } from '../../hooks/useUiEvent'
import { keys } from '@/lib/platform'

export interface TreeActions {
  /** 执行一个会改树的操作：成功后刷新树、失败弹提示 */
  run<T>(op: () => Promise<T>): Promise<T | undefined>
}

interface Props extends TreeActions {
  bookId: string
  tree: Tree
  activePath: string | null
  /** 单章字数上限，超了标红 */
  maxChars?: number
  /** split = ⌘+点击，在右半屏打开 */
  onOpen(path: string, split?: boolean): void
  /** 改名、排序会让路径变，告诉标签页跟着改 */
  onMoved(moves: { from: string; to: string }[]): void
  onTrashed(path: string): void
  /** 右键「投稿…」 */
  onPublish(path: string): void
}

const OPEN_KEY = 'studio.tree.open'
const loadOpen = (): Record<string, boolean> => {
  try {
    return JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}')
  } catch {
    return {}
  }
}

/** 就地改名用的小输入框：回车提交，Esc 或失焦取消 */
function InlineInput({
  initial,
  placeholder,
  onDone,
}: {
  initial: string
  placeholder?: string
  onDone(v: string | null): void
}) {
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    // 从右键菜单点进来时菜单还开着、焦点被它圈住；推到下一拍、等菜单关了再聚焦，不然输入框一出来就失焦被取消
    const t = setTimeout(() => {
      ref.current?.focus()
      ref.current?.select()
    }, 0)
    return () => clearTimeout(t)
  }, [])
  const finish = (v: string | null) => {
    if (done.current) return
    done.current = true
    onDone(v)
  }
  return (
    <input
      ref={ref}
      className={s.input}
      defaultValue={initial}
      placeholder={placeholder}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') finish(e.currentTarget.value.trim() || null)
        if (e.key === 'Escape') finish(null)
      }}
      onBlur={(e) =>
        finish(
          e.currentTarget.value.trim() && e.currentTarget.value.trim() !== initial
            ? e.currentTarget.value.trim()
            : null,
        )
      }
    />
  )
}

// 右键菜单关掉时默认把焦点还给那一行，刚出来的改名/新建输入框会因此失焦、直接被取消；这里不让它还
const keepFocus = (e: Event) => e.preventDefault()

const CODEX_ICON: Partial<Record<CodexKind, ReactNode>> = { 角色: <UserRound className={s.icon} /> }

export function BookTree({ bookId, tree, activePath, maxChars, onOpen, onMoved, onTrashed, onPublish, run }: Props) {
  const [open, setOpen] = useState<Record<string, boolean>>(loadOpen)
  // 正在就地编辑的东西：改名（路径）或新建（某个类别/卷下）
  const [editing, setEditing] = useState<string | null>(null)
  const [drag, setDrag] = useState<{ path: string } | null>(null)
  const [drop, setDrop] = useState<{ kind: 'before' | 'into'; target: string } | null>(null)

  const isOpen = (key: string, dflt = true) => open[key] ?? dflt
  const toggle = (key: string, dflt = true) =>
    setOpen((o) => {
      const next = { ...o, [key]: !(o[key] ?? dflt) }
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify(next))
      } catch {
        /* 无所谓 */
      }
      return next
    })

  const click = (path: string) => (e: React.MouseEvent) => onOpen(path, e.metaKey || e.ctrlKey)

  // ── 操作 ──

  const newChapter = async (dir?: string) => {
    const path = await run(() => window.studio.createChapter(bookId, dir))
    if (path) {
      onOpen(path)
      setEditing(path) // 建好直接让人改名
    }
  }

  const rename = async (path: string, title: string | null) => {
    setEditing(null)
    if (!title) return
    const next = await run(() => window.studio.renameDoc(bookId, path, title))
    if (next && next !== path) onMoved([{ from: path, to: next }])
  }

  const trash = async (path: string, label: string) => {
    if (!window.confirm(`把「${label}」挪进回收站？\n（在书文件夹 .studio/回收站 里还能找回）`)) return
    await run(() => window.studio.trashDoc(bookId, path))
    onTrashed(path)
  }

  const setStatus = (path: string, status: ChapterStatus) =>
    run(() => window.studio.setChapterStatus(bookId, path, status))

  const openOutline = async (c: ChapterNode) => {
    const path = c.outline ?? (await run(() => window.studio.createOutline(bookId, c.num)))
    if (path) onOpen(path)
  }

  // 卷纲按卷目录命名（大纲/卷纲/第01卷.md），卷改名不影响
  const volumeOutlineOf = (dir: string) => tree.outline.volumes.find((d) => d.path === `大纲/卷纲/${dir}.md`)?.path
  const openVolumeOutline = async (dir: string) => {
    const path = volumeOutlineOf(dir) ?? (await run(() => window.studio.createVolumeOutline(bookId, dir)))
    if (path) onOpen(path)
  }

  // ── 拖拽：章节拖到别的章节前面，或拖到卷标题上放到卷末 ──

  const layoutAfterDrop = (from: string, target: { kind: 'before' | 'into'; target: string }) => {
    const layout = tree.volumes.map((v) => ({
      dir: v.dir,
      chapters: v.chapters.map((c) => c.path).filter((p) => p !== from),
    }))
    if (target.kind === 'into') layout.find((l) => l.dir === target.target)?.chapters.push(from)
    else
      for (const l of layout) {
        const i = l.chapters.indexOf(target.target)
        if (i >= 0) l.chapters.splice(i, 0, from)
      }
    return layout
  }

  const onDrop = async (e: DragEvent) => {
    e.preventDefault()
    const from = drag?.path
    const target = drop
    setDrag(null)
    setDrop(null)
    if (!from || !target || target.target === from) return
    const moves = await run(() => window.studio.reorder(bookId, layoutAfterDrop(from, target)))
    if (moves?.length) onMoved(moves)
  }

  const dragProps = (c: ChapterNode) => ({
    draggable: editing !== c.path,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer.effectAllowed = 'move'
      setDrag({ path: c.path })
    },
    onDragEnd: () => {
      setDrag(null)
      setDrop(null)
    },
    onDragOver: (e: DragEvent) => {
      if (!drag) return
      e.preventDefault()
      if (drop?.target !== c.path) setDrop({ kind: 'before', target: c.path })
    },
    onDrop,
  })

  // ── 渲染 ──

  const section = (key: string, title: string, children: ReactNode, onAdd?: () => void, addTitle?: string) => (
    <div className={s.section}>
      <div className={s.sectionHead} onClick={() => toggle(key)}>
        <ChevronRight className={cn(s.caret, isOpen(key) && s.open)} />
        <span className={s.grow}>{title}</span>
        {onAdd && (
          <span
            className={s.add}
            title={addTitle}
            onClick={(e) => {
              e.stopPropagation()
              if (!isOpen(key)) toggle(key)
              onAdd()
            }}
          >
            <Plus />
          </span>
        )}
      </div>
      {isOpen(key) && <div className={s.sectionBody}>{children}</div>}
    </div>
  )

  const chapterRow = (c: ChapterNode) => {
    const over = !!maxChars && c.chars > maxChars
    const outlineOpen = isOpen(`ol:${c.path}`, false)
    return (
      <div key={c.path}>
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              className={cn(
                s.row,
                s.indent1,
                activePath === c.path && s.active,
                drag?.path === c.path && s.dragging,
                drop?.kind === 'before' && drop.target === c.path && drag?.path !== c.path && s.dropBefore,
              )}
              onClick={click(c.path)}
              {...dragProps(c)}
            >
              <span className={s.dot} data-s={c.status} title={c.status} />
              <span className={s.num}>{c.num}</span>
              {editing === c.path ? (
                <InlineInput initial={c.title} onDone={(v) => void rename(c.path, v)} />
              ) : (
                <span className={s.name}>
                  <span className={s.label}>{c.title}</span>
                  {/* 记过账以后又改过：资料还是按改之前记的，右键能重新记账 */}
                  {c.stale && (
                    <span className={s.stale} title="这章改过，人物状态、伏笔还是按改之前记的">
                      改过
                    </span>
                  )}
                </span>
              )}
              <span className={cn(s.words, over && s.over)} title={over ? `超过单章上限 ${maxChars}` : '字数'}>
                {c.chars}
              </span>
              {/* 审稿：指到这一行（或正打开着）才显出来；交给会话那边的审稿员，清单贴在会话里 */}
              {c.chars > 0 && (
                <span
                  className={s.act}
                  role="button"
                  title="审稿：让审稿员查这章的逻辑漏洞（前后对不上、说不通），只出意见、不改稿"
                  onClick={(e) => {
                    e.stopPropagation()
                    emitUi({ type: 'delegate', bookId, task: { role: 'reviewer', chapter: c.num } })
                  }}
                >
                  <ScanSearch />
                </span>
              )}
              {c.outline && (
                <ChevronRight
                  className={cn(s.caret, outlineOpen && s.open)}
                  onClick={(e) => {
                    e.stopPropagation()
                    toggle(`ol:${c.path}`, false)
                  }}
                />
              )}
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent onCloseAutoFocus={keepFocus}>
            <ContextMenuItem onSelect={() => onOpen(c.path, true)}>在右半屏打开</ContextMenuItem>
            <ContextMenuItem onSelect={() => void openOutline(c)}>
              {c.outline ? '打开章纲' : '新建章纲'}
            </ContextMenuItem>
            <ContextMenuSeparator />
            {/* 交给子角色：会话那边按当前选的模型跑，结果作为提议进审阅 */}
            <ContextMenuItem
              onSelect={() => emitUi({ type: 'delegate', bookId, task: { role: 'writer', chapter: c.num } })}
            >
              交给写手写这章
            </ContextMenuItem>
            <ContextMenuItem
              disabled={c.chars === 0}
              onSelect={() =>
                emitUi({
                  type: 'delegate',
                  bookId,
                  task: { role: 'archivist', chapter: c.num, ...(c.stale && { rerecord: true }) },
                })
              }
            >
              {c.stale ? '重新记账（这章改过）' : '记账（更新章纲、人物、伏笔）'}
            </ContextMenuItem>
            <ContextMenuItem
              disabled={c.chars === 0}
              onSelect={() => emitUi({ type: 'delegate', bookId, task: { role: 'reviewer', chapter: c.num } })}
            >
              交给审稿员查逻辑
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => setEditing(c.path)}>重命名</ContextMenuItem>
            <ContextMenuSub>
              <ContextMenuSubTrigger>状态</ContextMenuSubTrigger>
              <ContextMenuSubContent>
                {CHAPTER_STATUS.map((st) => (
                  <ContextMenuItem key={st} onSelect={() => void setStatus(c.path, st)}>
                    <span className={s.dot} data-s={st} /> {st}
                    {st === c.status && ' ✓'}
                  </ContextMenuItem>
                ))}
              </ContextMenuSubContent>
            </ContextMenuSub>
            <ContextMenuItem onSelect={() => onPublish(c.path)}>投稿…</ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onSelect={() => void trash(c.path, c.title)}>
              删除
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        {c.outline && outlineOpen && (
          <div className={cn(s.row, s.indent2, activePath === c.outline && s.active)} onClick={click(c.outline)}>
            <ListTree className={s.icon} />
            <span className={s.label}>章纲</span>
          </div>
        )}
      </div>
    )
  }

  const volumeBlock = (v: VolumeNode) => {
    const key = `vol:${v.dir}`
    return (
      <div key={v.dir}>
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              className={cn(s.row, drop?.kind === 'into' && drop.target === v.dir && s.dropInto)}
              onClick={() => toggle(key)}
              onDragOver={(e) => {
                if (!drag) return
                e.preventDefault()
                if (drop?.target !== v.dir) setDrop({ kind: 'into', target: v.dir })
              }}
              onDrop={onDrop}
            >
              <ChevronRight className={cn(s.caret, isOpen(key) && s.open)} />
              {editing === `vol:${v.dir}` ? (
                <InlineInput
                  initial={v.title}
                  onDone={(t) => {
                    setEditing(null)
                    if (t) void run(() => window.studio.renameVolume(bookId, v.dir, t))
                  }}
                />
              ) : (
                <span className={s.label}>{v.title}</span>
              )}
              <span className={s.words}>{v.chapters.length} 章</span>
              <span
                className={s.add}
                title={`在这卷新建一章（${keys('mod+n')}）`}
                onClick={(e) => {
                  e.stopPropagation()
                  if (!isOpen(key)) toggle(key)
                  void newChapter(v.dir)
                }}
              >
                <Plus />
              </span>
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent onCloseAutoFocus={keepFocus}>
            <ContextMenuItem onSelect={() => void newChapter(v.dir)}>新建章节</ContextMenuItem>
            <ContextMenuItem onSelect={() => void openVolumeOutline(v.dir)}>
              {volumeOutlineOf(v.dir) ? '打开卷纲' : '新建卷纲'}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => setEditing(`vol:${v.dir}`)}>重命名卷</ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => setEditing('new-volume')}>新建一卷</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        {isOpen(key) &&
          (v.chapters.length ? v.chapters.map(chapterRow) : <div className={s.empty}>空卷，点 + 写第一章</div>)}
      </div>
    )
  }

  const docRow = (path: string, title: string, icon: ReactNode, indent = true) => (
    <ContextMenu key={path}>
      <ContextMenuTrigger asChild>
        <div className={cn(s.row, indent && s.indent1, activePath === path && s.active)} onClick={click(path)}>
          {icon}
          {editing === path ? (
            <InlineInput initial={title} onDone={(v) => void rename(path, v)} />
          ) : (
            <span className={s.label}>{title}</span>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={keepFocus}>
        <ContextMenuItem onSelect={() => onOpen(path, true)}>在右半屏打开</ContextMenuItem>
        {path.startsWith('设定/') && (
          <>
            <ContextMenuItem onSelect={() => setEditing(path)}>重命名</ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onSelect={() => void trash(path, title)}>
              删除
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )

  // 金手指不单开类别：按形态建在体系或物品下（右键这两类的标题），带「金手指」标签和金手指卡模板
  const GOLDEN_KINDS: CodexKind[] = ['体系', '物品']

  const codexKind = (kind: CodexKind) => {
    const key = `codex:${kind}`
    const list = tree.codex[kind]
    const dflt = list.length > 0
    const startNew = (preset?: EntryPreset) => {
      if (!isOpen(key, dflt)) toggle(key, dflt)
      setEditing(preset ? `new:${kind}:${preset}` : `new:${kind}`)
    }
    const creating = editing === `new:${kind}` ? null : editing === `new:${kind}:金手指` ? '金手指' : undefined
    const header = (
      <div className={s.row} onClick={() => toggle(key, dflt)}>
        <ChevronRight className={cn(s.caret, isOpen(key, dflt) && s.open)} />
        <span className={s.label}>{kind}</span>
        <span className={s.words}>{list.length || ''}</span>
        <span
          className={s.add}
          title={`新建${kind}`}
          onClick={(e) => {
            e.stopPropagation()
            startNew()
          }}
        >
          <Plus />
        </span>
      </div>
    )
    return (
      <div key={kind}>
        <ContextMenu>
          <ContextMenuTrigger asChild>{header}</ContextMenuTrigger>
          <ContextMenuContent onCloseAutoFocus={keepFocus}>
            <ContextMenuItem onSelect={() => startNew()}>新建{kind}</ContextMenuItem>
            {GOLDEN_KINDS.includes(kind) && (
              <ContextMenuItem onSelect={() => startNew('金手指')}>新建金手指</ContextMenuItem>
            )}
          </ContextMenuContent>
        </ContextMenu>
        {isOpen(key, dflt) && (
          <>
            {list.length === 0 && creating === undefined && <div className={s.empty}>还没有{kind}，点右边 + 新建</div>}
            {list.map((e) => docRow(e.path, e.name, CODEX_ICON[kind] ?? <FileText className={s.icon} />))}
            {creating !== undefined && (
              <div className={cn(s.row, s.indent1)}>
                <InlineInput
                  initial=""
                  placeholder={creating ? '金手指名字，回车建好' : `${kind}名字，回车建好`}
                  onDone={async (name) => {
                    setEditing(null)
                    if (!name) return
                    const path = await run(() => window.studio.createEntry(bookId, kind, name, creating ?? undefined))
                    if (path) onOpen(path)
                  }}
                />
              </div>
            )}
          </>
        )}
      </div>
    )
  }

  // 章纲写好了、正文还没建的章（AI 往前铺的、作者先列的）：单列一组，能打开、交给写手、删
  const plannedBlock = () => {
    const list = tree.outline.planned
    if (!list.length) return null
    const key = 'outline:planned'
    const last = Math.max(0, ...tree.volumes.flatMap((v) => v.chapters.map((c) => c.num)))
    return (
      <div>
        <div className={s.row} onClick={() => toggle(key)} title="章纲写好了、正文还没建的章">
          <ChevronRight className={cn(s.caret, isOpen(key) && s.open)} />
          <span className={s.label}>还没写的章</span>
          <span className={s.words}>{list.length}</span>
        </div>
        {isOpen(key) &&
          list.map((o) => {
            const label = `第${o.num}章章纲`
            const next = o.num === last + 1
            return (
              <ContextMenu key={o.path}>
                <ContextMenuTrigger asChild>
                  <div
                    className={cn(s.row, s.indent1, activePath === o.path && s.active)}
                    onClick={click(o.path)}
                    title={o.goal ? `这章推到哪：${o.goal}` : undefined}
                  >
                    <ListTree className={s.icon} />
                    <span className={s.label}>{label}</span>
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent onCloseAutoFocus={keepFocus}>
                  <ContextMenuItem onSelect={() => onOpen(o.path, true)}>在右半屏打开</ContextMenuItem>
                  <ContextMenuSeparator />
                  {/* 写手只接着往下写：跳着写的章要先把前面的写完（或者先在卷里建好这章） */}
                  <ContextMenuItem
                    disabled={!next}
                    onSelect={() => emitUi({ type: 'delegate', bookId, task: { role: 'writer', chapter: o.num } })}
                  >
                    {next ? '交给写手写这章' : `交给写手写这章（先写到第 ${o.num - 1} 章）`}
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem variant="destructive" onSelect={() => void trash(o.path, label)}>
                    删除
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            )
          })}
      </div>
    )
  }

  const SPECIAL_ICON: Record<string, ReactNode> = {
    '伏笔.md': <Table2 className={s.icon} />,
    '时间线.md': <Table2 className={s.icon} />,
    '作者要求.md': <ScrollText className={s.icon} />,
    '大纲改动记录.md': <Table2 className={s.icon} />,
  }

  return (
    <div className={s.tree} onDragOver={(e) => drag && e.preventDefault()}>
      {section(
        'body',
        '正文',
        <>
          {tree.volumes.map(volumeBlock)}
          {editing === 'new-volume' && (
            <div className={s.row}>
              <InlineInput
                initial=""
                placeholder="卷名，回车建好"
                onDone={(t) => {
                  setEditing(null)
                  if (t) void run(() => window.studio.createVolume(bookId, t))
                }}
              />
            </div>
          )}
        </>,
        () => void newChapter(),
        `新建一章（${keys('mod+n')}）`,
      )}
      {section(
        'outline',
        '大纲',
        <>
          {docRow(tree.outline.main.path, tree.outline.main.title, <BookOpen className={s.icon} />)}
          {tree.outline.volumes.map((d) => docRow(d.path, d.title, <ListTree className={s.icon} />))}
          {plannedBlock()}
        </>,
      )}
      {section('codex', '设定', <>{CODEX_KINDS.map(codexKind)}</>)}
      {section(
        'special',
        '伏笔 · 时间线 · 要求',
        <>{tree.special.map((d) => docRow(d.path, d.title, SPECIAL_ICON[d.path]))}</>,
      )}
      {tree.materials.length > 0 &&
        section(
          'materials',
          '材料',
          <>{tree.materials.map((d) => docRow(d.path, d.title, <FileText className={s.icon} />))}</>,
        )}
    </div>
  )
}
