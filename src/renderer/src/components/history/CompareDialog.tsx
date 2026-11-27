import { useMemo, useState } from 'react'
import { diffStats } from '@shared/diff'
import { splitFrontmatter } from '@shared/text'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DiffView } from './DiffView'
import s from './CompareDialog.module.less'

export interface CompareSide {
  label: string
  text: string
}

interface Props {
  title: string
  a: CompareSide
  b: CompareSide
  onClose(): void
}

/** 两版对照，类 GitHub：统一视图 / 并排视图，按句对齐、句内按字高亮 */
export function CompareDialog({ title, a, b, onClose }: Props) {
  const [mode, setMode] = useState<'unified' | 'split'>('unified')
  const [withFront, setWithFront] = useState(false)
  const pick = (t: string) => (withFront ? t : splitFrontmatter(t).body.replace(/^\n/, ''))
  const ta = pick(a.text)
  const tb = pick(b.text)
  const stats = useMemo(() => diffStats(ta, tb), [ta, tb])

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[min(1100px,92vw)] h-[86vh] flex flex-col gap-3">
        <DialogHeader>
          <DialogTitle>对照：{title}</DialogTitle>
          <DialogDescription>
            {a.label} → {b.label}
          </DialogDescription>
        </DialogHeader>
        <div className={s.bar}>
          <span className={s.plus}>+{stats.added} 字</span>
          <span className={s.minus}>−{stats.removed} 字</span>
          <label>
            <input type="checkbox" checked={withFront} onChange={(e) => setWithFront(e.target.checked)} /> 连
            frontmatter 一起比
          </label>
          <span className={s.grow} />
          <Tabs value={mode} onValueChange={(v) => setMode(v as 'unified' | 'split')}>
            <TabsList>
              <TabsTrigger value="unified">统一</TabsTrigger>
              <TabsTrigger value="split">并排</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <div className={s.body}>
          <DiffView a={ta} b={tb} mode={mode} aLabel={a.label} bLabel={b.label} />
        </div>
      </DialogContent>
    </Dialog>
  )
}
