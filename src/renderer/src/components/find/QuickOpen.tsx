import { useEffect, useMemo, useState } from 'react'
import type { BookTree } from '@shared/types'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import s from './QuickOpen.module.less'
import { keys } from '@/lib/platform'

interface Item {
  path: string
  title: string
  kind: string
  extra?: string
  keys: string
}

interface Props {
  open: boolean
  tree: BookTree | null
  onClose(): void
  onOpen(path: string, split: boolean): void
}

function itemsOf(tree: BookTree | null): Item[] {
  if (!tree) return []
  const out: Item[] = []
  for (const v of tree.volumes)
    for (const c of v.chapters)
      out.push({
        path: c.path,
        title: `第${c.num}章 ${c.title}`,
        kind: '正文',
        extra: v.title,
        keys: `${c.num} ${c.title}`,
      })
  for (const c of tree.volumes.flatMap((v) => v.chapters))
    if (c.outline)
      out.push({ path: c.outline, title: `章纲 ${c.num} ${c.title}`, kind: '章纲', keys: `章纲 ${c.num} ${c.title}` })
  out.push({ path: tree.outline.main.path, title: tree.outline.main.title, kind: '大纲', keys: '总纲 大纲' })
  for (const d of tree.outline.volumes) out.push({ path: d.path, title: d.title, kind: '卷纲', keys: d.title })
  for (const o of tree.outline.planned)
    out.push({
      path: o.path,
      title: `章纲 ${o.num}（正文还没写）`,
      kind: '章纲',
      extra: o.goal,
      keys: `章纲 ${o.num} ${o.goal}`,
    })
  for (const list of Object.values(tree.codex))
    for (const e of list)
      out.push({
        path: e.path,
        title: e.name,
        kind: e.kind,
        extra: e.aliases.join('、'),
        keys: [e.name, ...e.aliases].join(' '),
      })
  for (const d of [...tree.special, ...tree.materials])
    out.push({ path: d.path, title: d.title, kind: '其他', keys: d.title })
  return out
}

/** ⌘P 快速打开：章号、章名、角色名、别名都能搜；⌘↵ 在右半屏打开 */
export function QuickOpen({ open, tree, onClose, onOpen }: Props) {
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const all = useMemo(() => itemsOf(tree), [tree])
  const list = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return (
      words.length ? all.filter((x) => words.every((w) => `${x.keys} ${x.kind}`.toLowerCase().includes(w))) : all
    ).slice(0, 60)
  }, [all, q])

  useEffect(() => {
    if (open) {
      setQ('')
      setI(0)
    }
  }, [open])
  useEffect(() => setI(0), [q])

  const pick = (x: Item | undefined, split: boolean) => {
    if (!x) return
    onOpen(x.path, split)
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[560px] top-[18%] translate-y-0" showCloseButton={false}>
        <DialogTitle className="sr-only">快速打开</DialogTitle>
        <input
          autoFocus
          className={s.input}
          value={q}
          placeholder="章号、章名、人物、设定…"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown') (e.preventDefault(), setI((n) => Math.min(n + 1, list.length - 1)))
            if (e.key === 'ArrowUp') (e.preventDefault(), setI((n) => Math.max(n - 1, 0)))
            if (e.key === 'Enter') pick(list[i], e.metaKey || e.ctrlKey)
          }}
        />
        <div className={s.list}>
          {list.map((x, k) => (
            <div
              key={x.path}
              className={cn(s.item, k === i && s.on)}
              onMouseEnter={() => setI(k)}
              onClick={(e) => pick(x, e.metaKey || e.ctrlKey)}
            >
              <span className={s.kind}>{x.kind}</span>
              <span>{x.title}</span>
              {x.extra && <small>{x.extra}</small>}
            </div>
          ))}
          {list.length === 0 && <div className={s.hint}>没找到</div>}
        </div>
        <div className={s.hint}>
          {keys('enter')} 打开　{keys('mod+enter')} 在右半屏打开　Esc 关闭
        </div>
      </DialogContent>
    </Dialog>
  )
}
