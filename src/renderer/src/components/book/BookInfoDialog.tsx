import { useEffect, useRef, useState } from 'react'
import { Download, ImagePlus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { Book } from '@shared/types'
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
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { TagInput } from '@/components/TagInput'
import { useCover } from '@/hooks/useCover'
import { cn } from '@/lib/utils'
import { resolveBookLimits } from '@shared/limits'
import { CoverCropper, type CropperHandle } from './CoverCropper'
import s from './BookInfoDialog.module.less'

interface Props {
  open: boolean
  book: Book
  onClose(): void
  /** 改了书名、简介、封面后刷新书架 */
  onChanged(): void
  /** 点了「删除这本书」：弹确认框（要输书名），不是直接删 */
  onDelete(): void
}

const err = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** 书籍信息：封面（裁成 3:4）、书名、简介、标签 */
export function BookInfoDialog({ open, book, onClose, onChanged, onDelete }: Props) {
  const cover = useCover(book)
  // 正在裁的图（选完图到点确定之间）
  const [src, setSrc] = useState<string | null>(null)
  const cropper = useRef<CropperHandle>(null)
  const [over, setOver] = useState(false)
  const [name, setName] = useState(book.name)
  const [intro, setIntro] = useState(book.intro ?? '')
  const [tags, setTags] = useState<string[]>(book.tags ?? [])
  const input = useRef<HTMLInputElement>(null)
  // 写作规范：数字先按文字编辑，保存时再转
  const [lim, setLim] = useState<Record<string, string>>({})
  const limitsOf = (b: Book) => {
    const l = resolveBookLimits(b)
    return {
      outline: String(l.outline.maxChars),
      volume: String(l.volumeOutline.maxChars),
      chapterOutline: String(l.chapterOutline.maxChars),
      line: String(l.chapterOutline.maxLineChars),
      min: l.chapter.minChars ? String(l.chapter.minChars) : '',
      max: l.chapter.maxChars ? String(l.chapter.maxChars) : '',
    }
  }

  useEffect(() => {
    if (!open) return
    setSrc(null)
    setName(book.name)
    setIntro(book.intro ?? '')
    setTags(book.tags ?? [])
    setLim(limitsOf(book))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  /** 选进来或拖进来的图：交给系统解码（HEIC 这类也行），拿不到路径时退回浏览器自己读 */
  const pick = async (f: File | undefined) => {
    if (!f)
      return toast.error('没拿到图片文件', { description: '从网页上拖的图要先存到电脑上，再拖进来或点「上传图片」' })
    try {
      const path = window.studio.pathForFile(f)
      setSrc(path ? await window.studio.imageToDataUrl(path) : URL.createObjectURL(f))
    } catch (e) {
      toast.error(err(e))
    }
  }

  const saveCover = async (dataUrl: string) => {
    try {
      await window.studio.setCover(book.id, dataUrl)
      setSrc(null)
      toast.success('封面换好了')
      onChanged()
    } catch (e) {
      toast.error(err(e))
    }
  }

  const removeCover = async () => {
    if (!window.confirm('把封面去掉？（图片文件会删掉）')) return
    await window.studio.removeCover(book.id)
    onChanged()
  }

  const exportCover = async () => {
    const path = await window.studio.exportCover(book.id)
    if (path) toast.success('导出了', { description: path })
  }

  const save = async () => {
    try {
      // 裁剪框还开着：框里调好的封面跟着一起存，不然点了保存封面却没变
      const pending = src ? cropper.current?.exportDataUrl() : null
      if (pending) await window.studio.setCover(book.id, pending)
      if (name.trim() && name.trim() !== book.name) await window.studio.renameBook(book.id, name.trim())
      const num = (v: string | undefined) => {
        const n = Number(v)
        return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined
      }
      await window.studio.updateBook(book.id, {
        intro: intro.trim(),
        tags,
        limits: {
          outline: { maxChars: num(lim.outline) },
          volumeOutline: { maxChars: num(lim.volume) },
          chapterOutline: { maxChars: num(lim.chapterOutline), maxLineChars: num(lim.line) },
        },
        // 单章留空 = 不限（存 0；存 undefined 会退回默认的 2500–3500）
        chapterWords: {
          ...book.chapterWords,
          min: lim.min?.trim() ? num(lim.min) : 0,
          max: lim.max?.trim() ? num(lim.max) : 0,
        },
      })
      toast.success('已保存')
      onChanged()
      onClose()
    } catch (e) {
      toast.error(err(e))
    }
  }

  const introChars = intro.replace(/\s/g, '').length

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[720px]">
        <DialogHeader>
          <DialogTitle>书籍信息</DialogTitle>
          <DialogDescription>
            封面、书名、简介、标签。封面存在书文件夹里（cover.jpg），投稿时可以导出。
          </DialogDescription>
        </DialogHeader>
        <div className={s.body}>
          <div className={s.coverCol}>
            {src ? (
              <CoverCropper ref={cropper} src={src} onDone={(d) => void saveCover(d)} onCancel={() => setSrc(null)} />
            ) : (
              <>
                <div
                  className={cn(s.cover, over && s.drop)}
                  onDragOver={(e) => {
                    e.preventDefault()
                    setOver(true)
                  }}
                  onDragLeave={() => setOver(false)}
                  onDrop={(e) => {
                    e.preventDefault()
                    setOver(false)
                    void pick(e.dataTransfer.files[0])
                  }}
                >
                  {cover ? (
                    <img src={cover} alt="封面" />
                  ) : (
                    <div className={s.placeholder}>
                      <b>{book.name}</b>
                      <small>
                        还没有封面
                        <br />
                        把图片拖进来，或点下面上传
                      </small>
                    </div>
                  )}
                </div>
                <div className={s.coverBtns}>
                  <Button size="sm" variant="outline" onClick={() => input.current?.click()}>
                    <ImagePlus /> {cover ? '换一张' : '上传图片'}
                  </Button>
                  {cover && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => void exportCover()}>
                        <Download /> 导出
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void removeCover()} title="去掉封面">
                        <Trash2 />
                      </Button>
                    </>
                  )}
                </div>
                <input
                  ref={input}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(e) => (void pick(e.target.files?.[0]), (e.target.value = ''))}
                />
              </>
            )}
          </div>
          <div className={s.fields}>
            <div className={s.field}>
              <Label htmlFor="bk-name">书名</Label>
              <Input id="bk-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className={s.field}>
              <Label htmlFor="bk-intro">简介</Label>
              <Textarea
                id="bk-intro"
                rows={8}
                value={intro}
                onChange={(e) => setIntro(e.target.value)}
                placeholder="投稿后台要填的那段简介"
              />
              <span className={s.count}>{introChars} 字</span>
            </div>
            <div className={s.field}>
              <Label>标签</Label>
              <TagInput value={tags} onChange={setTags} placeholder="都市、灵异…回车添加" />
            </div>
            <div className={s.field}>
              <Label>写作规范（给 AI 的字数上限）</Label>
              <div className={s.limits}>
                <span>总纲</span>
                <input
                  type="number"
                  value={lim.outline ?? ''}
                  onChange={(e) => setLim((m) => ({ ...m, outline: e.target.value }))}
                />
                <span>卷纲</span>
                <input
                  type="number"
                  value={lim.volume ?? ''}
                  onChange={(e) => setLim((m) => ({ ...m, volume: e.target.value }))}
                />
                <span>章纲</span>
                <span className={s.pair}>
                  <input
                    type="number"
                    value={lim.chapterOutline ?? ''}
                    onChange={(e) => setLim((m) => ({ ...m, chapterOutline: e.target.value }))}
                  />
                  <small>每行</small>
                  <input
                    type="number"
                    value={lim.line ?? ''}
                    onChange={(e) => setLim((m) => ({ ...m, line: e.target.value }))}
                  />
                </span>
                <span>单章正文</span>
                <span className={s.pair}>
                  <input
                    type="number"
                    value={lim.min ?? ''}
                    placeholder="不限"
                    onChange={(e) => setLim((m) => ({ ...m, min: e.target.value }))}
                  />
                  <small>到</small>
                  <input
                    type="number"
                    value={lim.max ?? ''}
                    placeholder="不限"
                    onChange={(e) => setLim((m) => ({ ...m, max: e.target.value }))}
                  />
                </span>
              </div>
              <span className={s.hint}>
                AI 提的大纲、正文超了会被退回让它重写；只卡字数，不卡内容。「不能写什么」这类红线写在
                作者要求.md，不写进总纲。
              </span>
            </div>
            <div className={s.hint}>
              封面裁成 3:4、导出 900×1200 的 JPG。各平台对封面尺寸和简介字数的要求以作者后台为准。
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" className="mr-auto text-destructive hover:text-destructive" onClick={onDelete}>
            <Trash2 /> 删除这本书
          </Button>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button onClick={() => void save()}>保存</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
