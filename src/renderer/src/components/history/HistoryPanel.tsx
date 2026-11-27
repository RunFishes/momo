import { useCallback, useEffect, useState } from 'react'
import { Flag, X } from 'lucide-react'
import { toast } from 'sonner'
import { SNAPSHOT_LABEL, type SnapshotMeta } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { flushAll, notifyDocChanged } from '@/editor/registry'
import { ago } from '@/lib/time'
import { askText } from '@/components/AskHost'
import { CompareDialog, type CompareSide } from './CompareDialog'
import s from './HistoryPanel.module.less'
import { keys } from '@/lib/platform'

interface Props {
  bookId: string
  path: string
  title: string
  onClose(): void
  /** 还原后刷新树（字数会变） */
  onRestored?(): void
}

const fmt = (at: number) =>
  new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** 版本历史：时间线、和现在比、任选两版比、还原（还原本身也能撤回） */
export function HistoryPanel({ bookId, path, title, onClose, onRestored }: Props) {
  const [list, setList] = useState<SnapshotMeta[]>([])
  const [picked, setPicked] = useState<string[]>([])
  const [compare, setCompare] = useState<{ a: CompareSide; b: CompareSide } | null>(null)

  const refresh = useCallback(async () => {
    await flushAll()
    setList(await window.studio.listSnapshots(bookId, path))
  }, [bookId, path])

  useEffect(() => {
    setPicked([])
    void refresh()
  }, [refresh])

  const label = (m: SnapshotMeta) => `${fmt(m.at)} ${SNAPSHOT_LABEL[m.source]}${m.label ? `「${m.label}」` : ''}`
  const side = async (m: SnapshotMeta): Promise<CompareSide> => ({
    label: label(m),
    text: await window.studio.readSnapshot(bookId, path, m.id),
  })
  const current = async (): Promise<CompareSide> => {
    await flushAll()
    return { label: '现在', text: (await window.studio.readDoc(bookId, path)).text }
  }

  const withNow = async (m: SnapshotMeta) => setCompare({ a: await side(m), b: await current() })

  const two = async () => {
    const [x, y] = picked.map((id) => list.find((m) => m.id === id)!).sort((p, q) => p.at - q.at)
    setCompare({ a: await side(x), b: await side(y) })
  }

  const restore = async (m: SnapshotMeta) => {
    if (!window.confirm(`把「${title}」还原到 ${label(m)}？\n现在的样子会先存一份，还能再撤回来。`)) return
    await flushAll()
    await window.studio.restoreSnapshot(bookId, path, m.id)
    notifyDocChanged(bookId, path)
    toast.success('已还原，现在的样子存成了「还原前」')
    onRestored?.()
    void refresh()
  }

  const milestone = async () => {
    await flushAll()
    const name = await askText({
      title: '存一个里程碑',
      description: '给这一版起个名，以后在历史里好找（可不填）',
      placeholder: '比如：交稿前',
      ok: '存',
    })
    if (name === null) return
    const id = await window.studio.milestone(bookId, path, name || undefined)
    toast[id ? 'success' : 'message'](id ? '已存里程碑' : '和上一版一样，没有重复存')
    void refresh()
  }

  return (
    <div className={s.panel}>
      <div className={s.head}>
        <span>历史 · {title}</span>
        <Button
          variant="ghost"
          size="icon"
          className="size-6"
          onClick={onClose}
          title={`关闭（${keys('mod+shift+h')}）`}
        >
          <X />
        </Button>
      </div>
      <div className={s.tools}>
        <Button size="sm" variant="outline" onClick={() => void milestone()} title={keys('mod+s')}>
          <Flag /> 存里程碑
        </Button>
        <Button size="sm" variant="outline" disabled={picked.length !== 2} onClick={() => void two()}>
          比较勾选的两版
        </Button>
      </div>
      <div className={s.list}>
        {list.length === 0 && (
          <div className={s.empty}>
            还没有历史版本。
            <br />
            写着写着每 10 分钟会自动存一份，{keys('mod+s')} 手动存里程碑，接受 AI 改稿时也会存。
          </div>
        )}
        {list.map((m) => (
          <div key={m.id} className={s.item}>
            <span className={s.check}>
              <Checkbox
                checked={picked.includes(m.id)}
                onCheckedChange={(c) =>
                  setPicked((p) => (c ? [...p.filter((x) => x !== m.id), m.id].slice(-2) : p.filter((x) => x !== m.id)))
                }
              />
            </span>
            <div className={s.line1}>
              <span className={s.src} data-s={m.source}>
                {SNAPSHOT_LABEL[m.source]}
              </span>
              <span>{m.label ?? fmt(m.at)}</span>
            </div>
            <div className={s.meta}>
              {ago(m.at)} · {m.chars} 字
            </div>
            <div className={s.actions}>
              <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => void withNow(m)}>
                和现在比
              </Button>
              <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => void restore(m)}>
                还原
              </Button>
            </div>
          </div>
        ))}
      </div>
      {compare && <CompareDialog title={title} a={compare.a} b={compare.b} onClose={() => setCompare(null)} />}
    </div>
  )
}
