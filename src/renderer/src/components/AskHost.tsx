import { useEffect, useState } from 'react'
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

// Electron 里没有 window.prompt（永远返回 null），用这个代替：askText(...) 返回输入的文字，取消返回 null。

interface Ask {
  title: string
  description?: string
  placeholder?: string
  initial?: string
  ok?: string
  resolve(v: string | null): void
}

let show: ((a: Ask) => void) | null = null

export function askText(opts: Omit<Ask, 'resolve'>): Promise<string | null> {
  return new Promise((resolve) => {
    if (!show) return resolve(null)
    show({ ...opts, resolve })
  })
}

/** 挂在 App 里一次 */
export function AskHost() {
  const [ask, setAsk] = useState<Ask | null>(null)
  const [value, setValue] = useState('')

  useEffect(() => {
    show = (a) => {
      setValue(a.initial ?? '')
      setAsk(a)
    }
    return () => {
      show = null
    }
  }, [])

  const close = (v: string | null) => {
    ask?.resolve(v)
    setAsk(null)
  }

  return (
    <Dialog open={!!ask} onOpenChange={(o) => !o && close(null)}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>{ask?.title}</DialogTitle>
          {ask?.description && <DialogDescription>{ask.description}</DialogDescription>}
        </DialogHeader>
        <Input
          autoFocus
          value={value}
          placeholder={ask?.placeholder}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => !e.nativeEvent.isComposing && e.key === 'Enter' && close(value)}
        />
        <DialogFooter>
          <Button variant="outline" onClick={() => close(null)}>
            取消
          </Button>
          <Button onClick={() => close(value)}>{ask?.ok ?? '好'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
