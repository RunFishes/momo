import { useMemo, useState, type ReactNode } from 'react'
import { inlineDiff, type Seg } from '@shared/diff'
import s from './DiffView.module.less'

interface Props {
  a: string
  b: string
  mode: 'unified' | 'split'
  aLabel?: string
  bLabel?: string
}

/** 没改的长段落折起来，只留前后各一点上下文 */
const KEEP = 60
const FOLD_OVER = 240

function Equal({ text, id, open, onOpen }: { text: string; id: number; open: boolean; onOpen(id: number): void }) {
  const chars = Array.from(text)
  if (open || chars.length <= FOLD_OVER) return <>{text}</>
  return (
    <>
      {chars.slice(0, KEEP).join('')}
      {'\n'}
      <span className={s.fold} onClick={() => onOpen(id)}>
        … 没改的 {chars.length - KEEP * 2} 字，点开 …
      </span>
      {'\n'}
      {chars.slice(-KEEP).join('')}
    </>
  )
}

/** 中文两层 diff 的展示：统一视图（删红加绿夹在一起）或并排视图（左旧右新） */
export function DiffView({ a, b, mode, aLabel = '旧', bLabel = '新' }: Props) {
  const segs = useMemo(() => inlineDiff(a, b), [a, b])
  const [opened, setOpened] = useState<Set<number>>(new Set())
  const open = (id: number) => setOpened((o) => new Set(o).add(id))

  if (!segs.some((x) => x.kind !== 'equal')) return <div className={s.same}>两版一样，没有改动</div>

  const render = (list: Seg[], keep: (k: Seg['kind']) => boolean): ReactNode =>
    list.map((seg, i) => {
      if (!keep(seg.kind)) return null
      if (seg.kind === 'equal') return <Equal key={i} id={i} text={seg.text} open={opened.has(i)} onOpen={open} />
      return (
        <span key={i} className={seg.kind === 'del' ? s.del : s.ins}>
          {seg.text}
        </span>
      )
    })

  if (mode === 'unified') return <div className={s.view}>{render(segs, () => true)}</div>
  return (
    <div className={s.split}>
      <div className={s.view}>
        <div className={s.colHead}>{aLabel}</div>
        {render(segs, (k) => k !== 'ins')}
      </div>
      <div className={s.view}>
        <div className={s.colHead}>{bLabel}</div>
        {render(segs, (k) => k !== 'del')}
      </div>
    </div>
  )
}
