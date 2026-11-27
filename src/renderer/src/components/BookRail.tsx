import { Plus, Trash2 } from 'lucide-react'
import type { Book } from '@shared/types'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { useCover } from '@/hooks/useCover'
import s from './BookRail.module.less'

interface Props {
  books: Book[]
  current: string | null
  onSelect(id: string): void
  onCreate(): void
  /** 右键「删除这本书」：弹确认框（要输书名），不是直接删 */
  onDelete(book: Book): void
}

export function BookRail({ books, current, onSelect, onCreate, onDelete }: Props) {
  return (
    <nav className={s.rail}>
      {books.map((b) => (
        <RailBook
          key={b.id}
          book={b}
          active={b.id === current}
          onClick={() => onSelect(b.id)}
          onDelete={() => onDelete(b)}
        />
      ))}
      <Tooltip>
        <TooltipTrigger asChild>
          <button className={cn(s.book, s.add)} onClick={onCreate}>
            <Plus size={18} />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">新建一本书</TooltipContent>
      </Tooltip>
    </nav>
  )
}

/** 有封面显示封面，没有就显示书名第一个字；右键能删 */
function RailBook({
  book,
  active,
  onClick,
  onDelete,
}: {
  book: Book
  active: boolean
  onClick(): void
  onDelete(): void
}) {
  const cover = useCover(book)
  return (
    <ContextMenu>
      <Tooltip>
        <ContextMenuTrigger asChild>
          <TooltipTrigger asChild>
            <button className={cn(s.book, cover && s.withCover, active && s.active)} onClick={onClick}>
              {cover ? <img src={cover} alt="" /> : Array.from(book.name)[0]}
            </button>
          </TooltipTrigger>
        </ContextMenuTrigger>
        <TooltipContent side="right">{book.name}</TooltipContent>
      </Tooltip>
      <ContextMenuContent>
        <ContextMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2 /> 删除《{book.name}》…
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
