import { useImperativeHandle, useRef, useState, type Ref } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import s from './CoverCropper.module.less'

export interface CropperHandle {
  /** 按现在框里的样子出图；图还没加载好返回 null */
  exportDataUrl(): string | null
}

interface Props {
  /** 要裁的图（data URL 或 blob URL） */
  src: string
  onDone(dataUrl: string): void
  onCancel(): void
  /** 弹窗右下角「保存」也能把框里调好的图一起存上 */
  ref?: Ref<CropperHandle>
}

// 预览框 240×320（3:4，网文封面常见比例），导出 900×1200 的 JPEG
const FW = 240
const FH = 320
const OUT_W = 900
const OUT_H = 1200

/** 封面裁剪：图片铺满 3:4 的框，拖动挪位置、滑块放大 */
export function CoverCropper({ src, onDone, onCancel, ref }: Props) {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [zoom, setZoom] = useState(1)
  const [pos, setPos] = useState({ x: 0, y: 0 })
  const imgRef = useRef<HTMLImageElement>(null)
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null)

  // 缩放到刚好铺满框，再乘滑块倍数
  const scale = natural ? Math.max(FW / natural.w, FH / natural.h) * zoom : 1
  const clamp = (x: number, y: number) => {
    if (!natural) return { x, y }
    const w = natural.w * scale
    const h = natural.h * scale
    return { x: Math.min(0, Math.max(FW - w, x)), y: Math.min(0, Math.max(FH - h, y)) }
  }

  // 缩放时以框中心为准，保持画面中心不跳
  const changeZoom = (z: number) => {
    if (!natural) return setZoom(z)
    const old = Math.max(FW / natural.w, FH / natural.h) * zoom
    const next = Math.max(FW / natural.w, FH / natural.h) * z
    const cx = (FW / 2 - pos.x) / old
    const cy = (FH / 2 - pos.y) / old
    setZoom(z)
    setPos(() => {
      const w = natural.w * next
      const h = natural.h * next
      const x = FW / 2 - cx * next
      const y = FH / 2 - cy * next
      return { x: Math.min(0, Math.max(FW - w, x)), y: Math.min(0, Math.max(FH - h, y)) }
    })
  }

  const exportDataUrl = (): string | null => {
    const img = imgRef.current
    if (!img || !natural) return null
    const canvas = document.createElement('canvas')
    canvas.width = OUT_W
    canvas.height = OUT_H
    const ctx = canvas.getContext('2d')!
    const k = OUT_W / FW
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, OUT_W, OUT_H)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, pos.x * k, pos.y * k, natural.w * scale * k, natural.h * scale * k)
    return canvas.toDataURL('image/jpeg', 0.92)
  }

  useImperativeHandle(ref, () => ({ exportDataUrl }))

  const confirm = () => {
    const d = exportDataUrl()
    if (d) onDone(d)
  }

  return (
    <div className={s.wrap}>
      <div
        className={s.frame}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX, y: e.clientY, px: pos.x, py: pos.y }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (d) setPos(clamp(d.px + e.clientX - d.x, d.py + e.clientY - d.y))
        }}
        onPointerUp={() => (drag.current = null)}
        onWheel={(e) => changeZoom(Math.min(3, Math.max(1, zoom - e.deltaY / 500)))}
      >
        {src && (
          <img
            ref={imgRef}
            src={src}
            alt=""
            style={{ transform: `translate(${pos.x}px, ${pos.y}px) scale(${scale})` }}
            onError={() => {
              toast.error('这张图显示不出来，换成 JPG 或 PNG 试试')
              onCancel()
            }}
            onLoad={(e) => {
              const n = { w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight }
              setNatural(n)
              const k = Math.max(FW / n.w, FH / n.h)
              // 一开始居中
              setPos({ x: (FW - n.w * k) / 2, y: (FH - n.h * k) / 2 })
            }}
          />
        )}
      </div>
      <label className={s.zoom}>
        缩放
        <input
          type="range"
          min={1}
          max={3}
          step={0.01}
          value={zoom}
          onChange={(e) => changeZoom(Number(e.target.value))}
        />
      </label>
      <div className={s.hint}>拖动调整位置，滚轮或滑块缩放。调好点「确定封面」，或者直接点右下角「保存」</div>
      <div className={s.actions}>
        <Button variant="outline" size="sm" onClick={onCancel}>
          取消
        </Button>
        <Button size="sm" onClick={confirm} disabled={!natural}>
          确定封面
        </Button>
      </div>
    </div>
  )
}
