import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { RunLogLine } from '@shared/types'
import { describeLog } from '@shared/runlog'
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
import { cn } from '@/lib/utils'
import s from './RunLogDialog.module.less'

interface Props {
  bookId: string
  /** 回复的 id（就是这一轮的 requestId） */
  requestId: string
  /** 回复的时间：日志按天存，从那天找 */
  at: number
  onClose(): void
}

/** 一轮生成的日志：调了几次模型、各多久多少 token、工具、写手、护栏、出错（runlog.ts 记的） */
export function RunLogDialog({ bookId, requestId, at, onClose }: Props) {
  const [lines, setLines] = useState<RunLogLine[] | null>(null)
  const [detailed, setDetailed] = useState(false)
  useEffect(() => {
    void window.studio.runLog(bookId, requestId, at).then(setLines)
    void window.studio.getDetailedLog().then(setDetailed)
  }, [bookId, requestId, at])

  const toggleDetailed = (on: boolean) => {
    setDetailed(on)
    void window.studio.setDetailedLog(on)
    toast(on ? '详细日志开了：以后每一轮发给模型的完整内容也会存下来（只留 7 天）' : '详细日志关了')
  }
  const openDetail = async () => {
    if (!(await window.studio.openDetailLog(bookId, requestId))) toast('这一轮生成时没开详细日志，没存完整内容')
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[760px]">
        <DialogHeader>
          <DialogTitle>这一轮的日志</DialogTitle>
          <DialogDescription>
            调了几次模型、各用多久和多少
            token、调了哪些工具、写手拿了什么写了多少、护栏有没有触发。左边是离这一轮开始过了多久。
          </DialogDescription>
        </DialogHeader>
        <div className={s.list}>
          {lines === null ? (
            <div className={s.empty}>读取中…</div>
          ) : lines.length === 0 ? (
            <div className={s.empty}>这条回复没有日志（是加日志之前生成的，或者超过 30 天删掉了）</div>
          ) : (
            lines.map((l, i) => {
              const d = describeLog(l)
              return (
                <div
                  key={i}
                  className={cn(
                    s.row,
                    (l.ev === 'turn.start' || l.ev === 'turn.end') && s.edge,
                    (l.error || l.ev === 'budget') && s.warn,
                  )}
                >
                  <span className={s.time}>+{(l.ms / 1000).toFixed(1)}s</span>
                  <b className={s.label}>{d.label}</b>
                  <span className={s.text}>{d.text}</span>
                </div>
              )
            })
          )}
        </div>
        <DialogFooter className={s.footer}>
          <label className={s.check}>
            <Checkbox checked={detailed} onCheckedChange={(v) => toggleDetailed(v === true)} />
            详细日志：以后把发给模型的完整内容也存下来（排查问题时开）
          </label>
          <span className={s.grow} />
          <Button size="sm" variant="ghost" onClick={() => void openDetail()}>
            完整提示词
          </Button>
          <Button size="sm" variant="outline" onClick={() => void window.studio.openLogFolder(bookId)}>
            打开日志文件夹
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
