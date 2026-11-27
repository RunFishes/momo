import { Zap } from 'lucide-react'
import { toast } from 'sonner'
import { useAutoMode } from '@/lib/auto'
import { cn } from '@/lib/utils'
import s from './AutoToggle.module.less'

/** 输入框底下模型名旁边：自动模式开关。开着时 AI 的提议直接生效，不用一处处点接受 */
export function AutoToggle() {
  const [on, setOn] = useAutoMode()
  const toggle = () => {
    setOn(!on)
    if (!on)
      toast('自动模式开了：AI 的改动直接生效，不用你点接受', {
        description: '改作者要求、和参考书撞句的照旧等你审。每条改动在会话里都能一键撤销，改前改后也都存了快照。',
      })
    else toast('自动模式关了：AI 的改动又要你审过才生效')
  }
  return (
    <button
      className={cn(s.toggle, on && s.on)}
      onClick={toggle}
      aria-pressed={on}
      title={
        on
          ? '自动模式开着：AI 的改动直接生效。点一下关掉'
          : '自动模式：开了以后 AI 的改动直接生效，不用你一处处点接受（改作者要求、和参考书撞句的照旧等你审；每条都能一键撤销）'
      }
    >
      <Zap />
      自动
    </button>
  )
}
