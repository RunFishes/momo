import { ChevronDown, Plus } from 'lucide-react'
import { Fragment, useRef } from 'react'
import type { ModelRef, ProviderConfig } from '@shared/types'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import s from './ModelPicker.module.less'

interface Props {
  providers: ProviderConfig[]
  value: ModelRef | null
  onChange(ref: ModelRef): void
  /** 「添加服务商…」 */
  onManage(): void
  /** 菜单关上以后（选了模型或按 Esc）：焦点交回输入框，接着打字、回车就发 */
  onDone?(): void
}

const SEP = '\u0000'

/** 底下地方窄，只显示斜杠后面那段（deepseek/deepseek-v4-pro → deepseek-v4-pro），完整的在菜单和悬停提示里 */
const shortName = (id: string) => id.slice(id.lastIndexOf('/') + 1) || id

/** 输入框底下最左边：当前模型，点开按服务商分组换；最底下能添加服务商 */
export function ModelPicker({ providers, value, onChange, onManage, onDone }: Props) {
  const groups = providers.map((p) => ({ p, models: p.models.filter((m) => m.enabled) })).filter((g) => g.models.length)
  const provider = value && providers.find((p) => p.id === value.providerId)
  // 「添加服务商」要等菜单关干净再开设置框，不然两边抢焦点
  const manage = useRef(false)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          className={s.trigger}
          title={
            value ? `${provider?.name ?? ''} · ${value.model}（点这里换模型）` : '还没选模型：点这里选，或添加服务商'
          }
        >
          <span>{value ? shortName(value.model) : '选个模型'}</span>
          <ChevronDown />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        className={s.menu}
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          if (manage.current) {
            manage.current = false
            onManage()
          } else onDone?.()
        }}
      >
        {groups.length > 0 && (
          <DropdownMenuRadioGroup
            value={value ? `${value.providerId}${SEP}${value.model}` : ''}
            onValueChange={(v) => {
              const [providerId, model] = v.split(SEP)
              onChange({ providerId, model })
            }}
          >
            {groups.map(({ p, models }, i) => (
              <Fragment key={p.id}>
                {i > 0 && <DropdownMenuSeparator />}
                <DropdownMenuLabel className={s.group}>{p.name}</DropdownMenuLabel>
                {models.map((m) => (
                  <DropdownMenuRadioItem key={m.id} value={`${p.id}${SEP}${m.id}`}>
                    <span className={s.id}>{m.id}</span>
                  </DropdownMenuRadioItem>
                ))}
              </Fragment>
            ))}
          </DropdownMenuRadioGroup>
        )}
        {groups.length > 0 && <DropdownMenuSeparator />}
        <DropdownMenuItem onSelect={() => (manage.current = true)}>
          <Plus /> 添加服务商…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
