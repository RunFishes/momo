import { Plus } from 'lucide-react'
import type { ProviderConfig } from '@shared/types'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import s from './ProviderListDialog.module.less'

interface Props {
  open: boolean
  providers: ProviderConfig[]
  onClose(): void
  onAdd(): void
  onEdit(p: ProviderConfig): void
}

export function ProviderListDialog({ open, providers, onClose, onAdd, onEdit }: Props) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>模型服务商</DialogTitle>
          <DialogDescription>所有书共用。点一家编辑，绿点表示 key 和模型都配好了。</DialogDescription>
        </DialogHeader>
        <div className={s.list}>
          {providers.length === 0 && <div className={s.empty}>还没有服务商。</div>}
          {providers.map((p) => {
            const enabled = p.models.filter((m) => m.enabled).length
            return (
              <button key={p.id} className={s.row} onClick={() => onEdit(p)}>
                <span className={cn(s.dot, (p.hasKey || p.kind === 'local') && enabled > 0 && s.ok)} />
                <span className={s.name}>{p.name}</span>
                <span className={s.meta}>{enabled} 个模型</span>
              </button>
            )
          })}
        </div>
        <DialogFooter>
          <Button onClick={onAdd}>
            <Plus /> 添加服务商
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
