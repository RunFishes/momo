import { useEffect, useState } from 'react'
import { toast } from 'sonner'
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

interface Props {
  open: boolean
  root: string
  onClose(): void
  onCreate(name: string): Promise<unknown>
}

export function NewBookDialog({ open, root, onClose, onCreate }: Props) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) setName('')
  }, [open])

  const submit = async () => {
    if (!name.trim()) return
    setBusy(true)
    try {
      await onCreate(name)
      onClose()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>新建一本书</DialogTitle>
          <DialogDescription>会在 {root} 下建一个同名文件夹。</DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          value={name}
          placeholder="书名"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void submit()}
        />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button onClick={() => void submit()} disabled={!name.trim() || busy}>
            建好
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
