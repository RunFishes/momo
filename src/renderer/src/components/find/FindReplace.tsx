import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { SearchHit } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { flushAll } from '@/editor/registry'
import { cn } from '@/lib/utils'
import s from './FindReplace.module.less'

interface Props {
  open: boolean
  bookId: string
  titleOf(path: string): string
  onClose(): void
  /** 生成提议后：打开第一个文件的审阅 */
  onProposed(items: [string, string][]): void
  onOpen(path: string): void
}

const SCOPES: [string, string | undefined][] = [
  ['全书', undefined],
  ['正文', '正文'],
  ['设定', '设定'],
  ['大纲', '大纲'],
]

/** ⌘⇧F 整书查找替换：先预览，勾选文件，生成的替换是一条条提议，在 diff 里审过才改 */
export function FindReplace({ open, bookId, titleOf, onClose, onProposed, onOpen }: Props) {
  const [find, setFind] = useState('')
  const [replace, setReplace] = useState('')
  const [scope, setScope] = useState<string | undefined>(undefined)
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (open) setHits(null)
  }, [open])

  const search = async () => {
    if (!find) return
    await flushAll()
    const r = await window.studio.searchBook(bookId, find, scope)
    setHits(r)
    setPicked(new Set(r.map((h) => h.path)))
  }

  const propose = async () => {
    if (!hits) return
    const paths = hits.map((h) => h.path).filter((p) => picked.has(p))
    const items = await window.studio.proposeReplace(bookId, find, replace, paths)
    toast.success(`给 ${items.length} 个文件生成了替换提议，挨个在 diff 里审`, {
      description: '每个文件顶上的紫色横幅点「审阅」',
    })
    onProposed(items)
    onClose()
  }

  const total = hits?.filter((h) => picked.has(h.path)).reduce((n, h) => n + h.count, 0) ?? 0
  const mark = (text: string) => {
    const parts = text.split(find)
    return parts.flatMap((p, i) => (i ? [<mark key={i}>{find}</mark>, p] : [p]))
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle>整书查找替换</DialogTitle>
          <DialogDescription>
            替换不会直接改文件：每个文件生成一条提议，你在 diff 里逐处看过再应用，改前改后都留快照。
          </DialogDescription>
        </DialogHeader>
        <div className={s.row}>
          <Input
            autoFocus
            value={find}
            placeholder="找什么"
            onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => !e.nativeEvent.isComposing && e.key === 'Enter' && void search()}
          />
          <Input value={replace} placeholder="换成什么（可空）" onChange={(e) => setReplace(e.target.value)} />
          <Button variant="outline" onClick={() => void search()}>
            查找
          </Button>
        </div>
        <div className={s.scope}>
          范围：
          {SCOPES.map(([label, v]) => (
            <button key={label} className={cn(scope === v && s.on)} onClick={() => setScope(v)}>
              {label}
            </button>
          ))}
        </div>
        {hits && (
          <>
            <div className={s.summary}>{hits.length ? `${hits.length} 个文件，勾选的共 ${total} 处` : '没找到'}</div>
            {hits.length > 0 && (
              <div className={s.results}>
                {hits.map((h) => (
                  <div key={h.path} className={s.file}>
                    <label>
                      <Checkbox
                        checked={picked.has(h.path)}
                        onCheckedChange={(c) =>
                          setPicked((p) => {
                            const n = new Set(p)
                            if (c) n.add(h.path)
                            else n.delete(h.path)
                            return n
                          })
                        }
                      />
                      <span onClick={() => onOpen(h.path)}>{titleOf(h.path)}</span>
                      <small>{h.count} 处</small>
                    </label>
                    {h.samples.map((x) => (
                      <div key={x.line} className={s.sample}>
                        {x.line}：{mark(x.text)}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        <DialogFooter>
          <Button disabled={!hits?.length || !picked.size || find === replace} onClick={() => void propose()}>
            生成替换提议（{picked.size} 个文件）
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
