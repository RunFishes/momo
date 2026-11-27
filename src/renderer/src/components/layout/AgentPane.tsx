import { Check, ChevronDown, PanelRightOpen, Pencil, SquareArrowOutUpRight, SquarePen, Trash2 } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import type { ThreadMeta } from '@shared/types'
import { askText } from '@/components/AskHost'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ago } from '@/lib/time'
import { cn } from '@/lib/utils'
import s from './AgentPane.module.less'
import { keys } from '@/lib/platform'

interface Props {
  threads: ThreadMeta[]
  threadId: string | null
  onSelect(id: string): void
  onNew(): void
  onRename(id: string, title: string): void
  onDelete(id: string): void
  children: ReactNode
  /** 主窗口里：拉成独立窗口 */
  onPopOut?(): void
  /** 独立窗口里：收回主窗口（同时给红绿灯让位、标出是哪本书） */
  onDock?(): void
  bookName?: string
}

/** 右栏：对话切换（下拉）+ 会话本身（换模型在输入框底下）。拉出来以后也是它，独占一个窗口 */
export function AgentPane({
  threads,
  threadId,
  onSelect,
  onNew,
  onRename,
  onDelete,
  children,
  onPopOut,
  onDock,
  bookName,
}: Props) {
  const current = threads.find((t) => t.id === threadId)
  const [open, setOpen] = useState(false)
  // 改名：名字默认取第一句话，这里能改成自己记得住的。
  // 点了铅笔先记下是哪一段、把下拉收起来，等它收完（onCloseAutoFocus）再弹输入框：
  // 下拉还没收完就弹，它收的时候会把焦点从输入框里拿走，光标不在框里
  const renaming = useRef<ThreadMeta | null>(null)
  const rename = async (t: ThreadMeta) => {
    const name = await askText({ title: '给这段对话改名', initial: t.title, placeholder: '对话的名字', ok: '改名' })
    if (name?.trim() && name.trim() !== t.title) onRename(t.id, name.trim())
  }
  return (
    <div className={cn(s.pane, onDock && s.standalone)}>
      <div className={`${s.head} drag`}>
        <DropdownMenu open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger asChild>
            <button className={s.threadBtn} title="切换对话">
              {bookName && <em className={s.book}>{bookName}</em>}
              <span>{current?.title ?? '新对话'}</span>
              <ChevronDown />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="w-72 max-h-[60vh] overflow-y-auto"
            onCloseAutoFocus={(e) => {
              const t = renaming.current
              if (!t) return
              renaming.current = null
              e.preventDefault()
              void rename(t)
            }}
          >
            <DropdownMenuLabel>这本书的对话</DropdownMenuLabel>
            {threads.length === 0 && <DropdownMenuItem disabled>还没有对话</DropdownMenuItem>}
            {threads.map((t) => (
              <DropdownMenuItem key={t.id} onSelect={() => onSelect(t.id)} className="group">
                <span className={s.item}>
                  <b>{t.title}</b>
                  <small>
                    {ago(t.updatedAt)} · {t.messageCount} 条
                  </small>
                </span>
                {t.id === threadId && <Check />}
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 opacity-0 group-hover:opacity-100"
                  title="改名"
                  onClick={(e) => {
                    e.stopPropagation()
                    e.preventDefault()
                    renaming.current = t
                    setOpen(false)
                  }}
                >
                  <Pencil />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 opacity-0 group-hover:opacity-100"
                  title="删除这段对话"
                  onClick={(e) => {
                    e.stopPropagation()
                    e.preventDefault()
                    onDelete(t.id)
                  }}
                >
                  <Trash2 />
                </Button>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onNew}>
              <SquarePen /> 新对话
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="ghost" size="icon" className="size-7" onClick={onNew} title="新对话">
          <SquarePen />
        </Button>
        {onPopOut && (
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={onPopOut}
            title={`拉成独立窗口（${keys('mod+shift+j')}）`}
          >
            <SquareArrowOutUpRight />
          </Button>
        )}
        {onDock && (
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={onDock}
            title={`收回主窗口（${keys('mod+shift+j')}）`}
          >
            <PanelRightOpen />
          </Button>
        )}
      </div>
      {children}
    </div>
  )
}

/** 会话拉出去以后，主窗口右栏留的条子 */
export function AgentElsewhere({ onFocus, onDock }: { onFocus(): void; onDock(): void }) {
  return (
    <div className={s.pane}>
      <div className={`${s.head} drag`} />
      <div className={s.blank}>
        <p>会话在独立窗口里</p>
        <div className={s.blankActions}>
          <Button size="sm" variant="secondary" onClick={onFocus}>
            切过去
          </Button>
          <Button size="sm" variant="ghost" onClick={onDock}>
            <PanelRightOpen /> 收回来
          </Button>
        </div>
      </div>
    </div>
  )
}

/** 会话区没东西可显示时的一句话 */
export function AgentEmpty({ children }: { children: ReactNode }) {
  return <div className={s.blank}>{children}</div>
}
