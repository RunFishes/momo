import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { Book } from '@shared/types'
import { deleteBookBlock, describeBookSize, type BookSummary } from '@shared/bookdelete'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useChatActivity } from '@/hooks/useUiEvent'
import { words } from '@/lib/platform'

interface Props {
  /** 要删的那本；null = 关着 */
  book: Book | null
  onClose(): void
  /** 删之前：把编辑器里没存的字存掉（进废纸篓的是最新的一版） */
  onBeforeDelete?(): Promise<void>
  /** 删完：书架刷新、换到别的书 */
  onDeleted(id: string): void
}

const err = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/**
 * 删一本书：先说清楚这本书写了多少，要一个字一个字输对书名才给删；正在生成的不给删。
 * 删是把整个书文件夹挪进系统废纸篓，不直接抹掉。
 */
export function DeleteBookDialog({ book, onClose, onBeforeDelete, onDeleted }: Props) {
  const [summary, setSummary] = useState<BookSummary | null>(null)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setTyped('')
    setSummary(null)
    setBusy(false)
    if (!book) return
    let alive = true
    void window.studio
      .bookSummary(book.id)
      .then((s) => alive && setSummary(s))
      .catch((e: unknown) => alive && toast.error(err(e)))
    return () => {
      alive = false
    }
  }, [book?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // 开着这个框的时候那一轮跑完了（或者被停了）：重读一遍，「正在生成」那句换成输入框，不用关了再开
  useChatActivity({
    onTurnEnd: () => book && void window.studio.bookSummary(book.id).then(setSummary, () => undefined),
  })

  if (!book) return null
  const block = summary ? deleteBookBlock(book.name, typed, summary.running) : '正在数这本书写了多少'
  const remove = async () => {
    if (block || busy) return
    setBusy(true)
    try {
      await onBeforeDelete?.()
      await window.studio.deleteBook(book.id, typed)
      toast.success(`《${book.name}》挪进${words.trash}了`, {
        description: `想找回，去系统${words.trash}里把它放回原处`,
      })
      onDeleted(book.id)
      onClose()
    } catch (e) {
      toast.error('没删成', { description: err(e) })
      // 多半是这会儿开始生成了：重读一遍状态
      void window.studio.bookSummary(book.id).then(setSummary, () => undefined)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>删除《{book.name}》</DialogTitle>
          <DialogDescription>
            这本书{summary ? describeBookSize(summary) : '……'}
            。删除会把整本书的文件夹挪进系统{words.trash}：正文、大纲、设定、对话、历史版本都在里面。清空{words.trash}
            之前还能放回原处。
          </DialogDescription>
        </DialogHeader>
        {summary?.running ? (
          <p className="text-sm text-destructive">这本书正在生成，等它跑完或者点停止以后才能删。</p>
        ) : (
          <div className="grid gap-2">
            <Label htmlFor="del-book-name">
              输入书名确认：<b className="select-all font-semibold">{book.name}</b>
            </Label>
            <Input
              id="del-book-name"
              autoFocus
              value={typed}
              placeholder={book.name}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => !e.nativeEvent.isComposing && e.key === 'Enter' && void remove()}
            />
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="destructive" disabled={!!block || busy} title={block} onClick={() => void remove()}>
            删除这本书
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
