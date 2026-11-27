import { useEffect, useRef, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { parseTable, replaceTable } from '@shared/table'
import { Button } from '@/components/ui/button'
import { registerEditor } from '@/editor/registry'
import s from './TableView.module.less'

interface Props {
  bookId: string
  path: string
  title: string
  onSaved?(): void
}

const HINTS: Record<string, string> = {
  '伏笔.md': '每条线索埋在哪章、打算哪章揭、实际哪章揭。AI 写章前会看这张表，别让它提前说破。',
  '时间线.md': '故事里的时间顺序。AI 对钟点、先后时会参考。',
}

/** 伏笔、时间线的表格视图：改格子就是改 md 表格，表格外的文字原样保留 */
export function TableView({ bookId, path, title, onSaved }: Props) {
  const [headers, setHeaders] = useState<string[] | null>(null)
  const [rows, setRows] = useState<string[][]>([])
  const textRef = useRef('')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pending = useRef<string[][] | null>(null)

  useEffect(() => {
    let alive = true
    void window.studio.readDoc(bookId, path).then((d) => {
      if (!alive) return
      textRef.current = d.text
      const t = parseTable(d.text)
      setHeaders(t?.headers ?? ['内容'])
      setRows(t?.rows ?? [])
    })
    return () => {
      alive = false
    }
  }, [bookId, path])

  const flush = async () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    const next = pending.current
    if (!next || !headers) return
    pending.current = null
    try {
      const text = replaceTable(textRef.current, headers, next)
      await window.studio.writeDoc(bookId, path, text)
      textRef.current = text
      onSaved?.()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  // 切走、改名前也要存
  useEffect(() => registerEditor(`${bookId}:${path}:table`, flush))
  useEffect(() => () => void flush(), []) // eslint-disable-line react-hooks/exhaustive-deps

  const update = (next: string[][]) => {
    setRows(next)
    pending.current = next
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush(), 600)
  }

  if (!headers) return null

  return (
    <div className={s.wrap}>
      <div className={s.inner}>
        <div className={s.title}>{title}</div>
        <div className={s.hint}>{HINTS[path] ?? '表格视图，底层是普通 md 表格。'}</div>
        <table className={s.table}>
          <thead>
            <tr>
              {headers.map((h) => (
                <th key={h}>{h}</th>
              ))}
              <th style={{ width: 36 }} />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {headers.map((_, k) => (
                  <td key={k}>
                    <textarea
                      className={s.cell}
                      rows={1}
                      value={r[k] ?? ''}
                      onChange={(e) =>
                        update(
                          rows.map((row, ri) => (ri === i ? row.map((c, ci) => (ci === k ? e.target.value : c)) : row)),
                        )
                      }
                    />
                  </td>
                ))}
                <td className={s.rowTools}>
                  <button title="删掉这一行" onClick={() => update(rows.filter((_, ri) => ri !== i))}>
                    <Trash2 />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Button variant="outline" size="sm" className={s.add} onClick={() => update([...rows, headers.map(() => '')])}>
          <Plus /> 加一行
        </Button>
      </div>
    </div>
  )
}
