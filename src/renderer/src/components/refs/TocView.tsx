import { Fragment, useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { RefChapterInfo } from '@shared/types'
import { Button } from '@/components/ui/button'
import s from './ReferenceDialog.module.less'

/** 参考书的目录，点一章读原文（只读） */
export function TocView({ refId }: { refId: string }) {
  const [list, setList] = useState<RefChapterInfo[] | null>(null)
  const [reading, setReading] = useState<{ num: number; title: string; volume?: string; text: string } | null>(null)
  useEffect(() => {
    void window.studio.refChapters(refId).then(setList)
  }, [refId])

  const open = async (num: number) => {
    const c = await window.studio.refChapter(refId, num)
    if (c) setReading({ num, ...c })
  }

  if (!list) return <div className={s.blank}>读取中…</div>
  if (reading) {
    const i = list.findIndex((c) => c.num === reading.num)
    return (
      <div className={s.reader}>
        <div className={s.readerBar}>
          <Button size="sm" variant="ghost" onClick={() => setReading(null)}>
            <ChevronLeft /> 目录
          </Button>
          <span className={s.readerTitle}>
            {reading.volume ? `${reading.volume} · ` : ''}
            {reading.title}
          </span>
          <span className={s.grow} />
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            disabled={i <= 0}
            onClick={() => void open(list[i - 1].num)}
            title="上一章"
          >
            <ChevronLeft />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            disabled={i >= list.length - 1}
            onClick={() => void open(list[i + 1].num)}
            title="下一章"
          >
            <ChevronRight />
          </Button>
        </div>
        <div className={s.readerText}>
          {reading.text.split('\n').map((l, i) => (
            <p key={i}>{l}</p>
          ))}
        </div>
      </div>
    )
  }
  let vol: string | undefined
  return (
    <div className={s.toc}>
      {list.map((c) => {
        const head = c.volume && c.volume !== vol ? c.volume : null
        vol = c.volume
        return (
          <Fragment key={c.num}>
            {head && <div className={s.tocVol}>{head}</div>}
            <button className={s.tocRow} onClick={() => void open(c.num)}>
              <span className={s.tocNum}>{c.num}</span>
              <span className={s.tocTitle}>{c.title}</span>
              <span className={s.tocChars}>{c.chars}</span>
            </button>
          </Fragment>
        )
      })}
    </div>
  )
}
