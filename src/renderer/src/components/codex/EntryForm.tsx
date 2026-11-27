import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { splitFrontmatter } from '@shared/text'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { TagInput } from '@/components/TagInput'
import s from './EntryForm.module.less'

interface Props {
  bookId: string
  path: string
  /** 改名字：要连文件名一起改，交给外面（会刷新树、挪标签） */
  onRename(name: string): void
}

const LABEL: Record<string, string> = {
  aliases: '别名',
  role: '定位',
  tags: '标签',
  firstAppear: '首次出场',
  faction: '所属势力',
  kind: '类别',
  related: '相关条目',
  chapter: '章号',
  hook: '章末钩子',
  source: '来源',
  approved: '作者认可',
  pov: '视角',
}
const HIDDEN = new Set(['id', 'name', 'title'])
const READONLY = new Set(['kind', 'chapter'])
const CHOICES: Record<string, string[]> = { source: ['作者', 'AI'] }

/** 设定卡、章纲上方的表单：改的是 frontmatter，保留注释和顺序；下面的正文由编辑器管 */
export function EntryForm({ bookId, path, onRename }: Props) {
  const [data, setData] = useState<Record<string, unknown> | null>(null)
  const [name, setName] = useState('')
  const titleKey = useRef<'name' | 'title' | null>(null)

  useEffect(() => {
    let alive = true
    void window.studio.readDoc(bookId, path).then((d) => {
      if (!alive) return
      const front = splitFrontmatter(d.text).data
      titleKey.current = 'name' in front ? 'name' : 'title' in front ? 'title' : null
      setName(String(front.name ?? front.title ?? ''))
      setData(front)
    })
    return () => {
      alive = false
    }
  }, [bookId, path])

  if (!data) return null

  const patch = async (key: string, value: unknown) => {
    setData((d) => ({ ...d, [key]: value }))
    try {
      await window.studio.patchFront(bookId, path, { [key]: value })
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const commitName = () => {
    const v = name.trim()
    const old = String(data.name ?? data.title ?? '')
    if (!v || v === old) return setName(old)
    if (path.startsWith('设定/')) onRename(v)
    else if (titleKey.current) void patch(titleKey.current, v)
  }

  const field = (key: string) => {
    const v = data[key]
    if (READONLY.has(key)) return <span className={s.readonly}>{String(v ?? '')}</span>
    if (Array.isArray(v))
      return <TagInput value={v.map(String)} onChange={(next) => void patch(key, next)} placeholder="回车添加" />
    if (typeof v === 'boolean') return <Checkbox checked={v} onCheckedChange={(c) => void patch(key, c === true)} />
    if (CHOICES[key])
      return (
        <Select value={String(v ?? '')} onValueChange={(next) => void patch(key, next)}>
          <SelectTrigger size="sm" className="w-32">
            <SelectValue placeholder="选一个" />
          </SelectTrigger>
          <SelectContent>
            {CHOICES[key].map((c) => (
              <SelectItem key={c} value={c}>
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )
    return (
      <Input
        key={`${path}:${key}`}
        className="h-8"
        defaultValue={v == null ? '' : String(v)}
        onBlur={(e) => {
          const next = typeof v === 'number' ? Number(e.target.value) : e.target.value
          if (next !== v) void patch(key, next)
        }}
        onKeyDown={(e) => !e.nativeEvent.isComposing && e.key === 'Enter' && e.currentTarget.blur()}
      />
    )
  }

  const keys = Object.keys(data).filter((k) => !HIDDEN.has(k))

  return (
    <div className={s.form}>
      {titleKey.current && (
        <div className={s.title}>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => !e.nativeEvent.isComposing && e.key === 'Enter' && e.currentTarget.blur()}
          />
          {typeof data.kind === 'string' && <small>{data.kind}</small>}
        </div>
      )}
      {keys.map((k) => (
        <div key={k} style={{ display: 'contents' }}>
          <span className={s.label}>{LABEL[k] ?? k}</span>
          <div className={s.value}>{field(k)}</div>
        </div>
      ))}
    </div>
  )
}
