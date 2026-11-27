import { useState } from 'react'
import { X } from 'lucide-react'
import s from './TagInput.module.less'

/** 别名、标签这类列表：小圆片 + 输入框，回车或逗号添加，退格删最后一个 */
export function TagInput({
  value,
  onChange,
  placeholder,
}: {
  value: string[]
  onChange(v: string[]): void
  placeholder?: string
}) {
  const [draft, setDraft] = useState('')
  const add = (raw: string) => {
    const items = raw
      .split(/[,，、]/)
      .map((x) => x.trim())
      .filter((x) => x && !value.includes(x))
    if (items.length) onChange([...value, ...items])
    setDraft('')
  }
  return (
    <div className={s.tags}>
      {value.map((v) => (
        <span key={v} className={s.chip}>
          {v}
          <button onClick={() => onChange(value.filter((x) => x !== v))} title="去掉">
            <X />
          </button>
        </span>
      ))}
      <input
        value={draft}
        placeholder={value.length ? '' : placeholder}
        onChange={(e) => {
          const v = e.target.value
          if (/[,，、]$/.test(v)) add(v)
          else setDraft(v)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') add(draft)
          if (e.key === 'Backspace' && !draft && value.length) onChange(value.slice(0, -1))
        }}
        onBlur={() => draft && add(draft)}
      />
    </div>
  )
}
