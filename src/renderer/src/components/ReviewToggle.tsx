import { ScanSearch } from 'lucide-react'
import { toast } from 'sonner'
import { useReviewMode } from '@/lib/review'
import { cn } from '@/lib/utils'
import s from './ReviewToggle.module.less'

/** 输入框底下「自动」旁边：写完审稿开关。开着时写手每交一稿，审稿员接着查一遍逻辑 */
export function ReviewToggle() {
  const [on, setOn] = useReviewMode()
  const toggle = () => {
    setOn(!on)
    if (!on)
      toast('写完审稿开了：写手交稿前，审稿员先查一遍逻辑', {
        description:
          '只查前后对不上、说不通，不管文笔。硬伤、较大的由修稿只改那几句，别的一个字不动；资料的问题交给记账员。连着写动笔前先查一遍设定卡、伏笔表、时间线，记错的记账员先改好；每章再先审章纲后写，改不掉的硬伤、要你拍板的会停下先给你看。',
      })
    else toast('写完审稿关了：要审就点书架上章节旁边的放大镜')
  }
  return (
    <button
      className={cn(s.pill, on && s.on)}
      onClick={toggle}
      aria-pressed={on}
      title={
        on
          ? '写完审稿开着：写手交稿前，审稿员先查一遍逻辑，硬伤、较大的由修稿只改那几句（多花的主要是审稿员读一遍资料，后面几回大多命中缓存）。点一下关掉'
          : '写完审稿：开了以后写手交稿前，审稿员先查一遍逻辑，硬伤、较大的由修稿只改那几句，清单贴在会话里'
      }
    >
      <ScanSearch />
      审稿
    </button>
  )
}
