import { Brain } from 'lucide-react'
import { levelLabel } from '@shared/thinking'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import s from './ThinkingPicker.module.less'

const OFF = /^(none|off)$/i
/** 「默认」那一项的值（Radix 的单选项不收空字符串） */
const DEFAULT = '__default__'

/**
 * 输入框底下模型名旁边：思考深浅。列的是服务商设置里「思考深浅」填的值（认得出的服务商预设先填好）；
 * 选「默认」= 不另外指定。这一轮主助手、写手、记账员都按选的这档。
 */
export function ThinkingPicker({
  levels,
  value,
  onChange,
  onDone,
}: {
  levels: string[]
  /** 这家列了的才算；没选或不在单子上就是「默认」 */
  value?: string
  onChange(value: string): void
  /** 菜单关上以后：焦点交回输入框（不然回车会把菜单又打开） */
  onDone?(): void
}) {
  const label = !value ? '思考·默认' : OFF.test(value) ? '不思考' : `思考·${levelLabel(value)}`
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          className={cn(s.pill, value && s.set)}
          title="AI 回答前想多深：想得越深越慢，花的 token 越多。这一轮的主助手、写手、记账员都按这一档"
        >
          <Brain />
          {label}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        className={s.menu}
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          onDone?.()
        }}
      >
        <DropdownMenuLabel>AI 回答前想多深</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value ?? DEFAULT} onValueChange={(v) => onChange(v === DEFAULT ? '' : v)}>
          <DropdownMenuRadioItem value={DEFAULT}>
            <span className={s.name}>默认</span>
            <span className={s.hint}>按服务商设置</span>
          </DropdownMenuRadioItem>
          {levels.map((l) => (
            <DropdownMenuRadioItem key={l} value={l}>
              <span className={s.name}>{levelLabel(l)}</span>
              {levelLabel(l) !== l && <span className={s.hint}>{l}</span>}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <p className={s.foot}>
          这一轮的主助手、写手、记账员都按这一档。能选哪几档在服务商设置的「思考深浅」里改；选了这家不认的，会报错并告诉你它认哪几档。
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
