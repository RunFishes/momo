import { useEffect, useState, type ReactNode } from 'react'
import { MessageSquareText, Pencil } from 'lucide-react'
import type { RefBookInfo, RefPart } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Markdown } from '@/components/Markdown'
import s from './ReferenceDialog.module.less'

/** 每份档案写什么（还没蒸馏时显示） */
export const PART_HINT: Record<RefPart, string> = {
  文风: '叙述视角和距离、句子段落的节奏、对话和描写怎么写、口气和幽默、招牌手法，附几段原文锚点（给你看节奏用，写手只拿手法描述，拿不到原文）。',
  结构: '开篇前三章各干了什么、一章怎么起怎么收、章末留什么、爽点和高潮隔多久来一次、主线支线怎么穿插，整理成能套用的骨架。',
  设定: '世界观分几层、力量体系怎么分级定代价、设定怎么交代给读者、势力怎么摆、金手指怎么设限，附一张专有名词表（稿子里出现会提醒）。',
}

/** 「让助手……」：放进会话输入框的话 */
function askText(title: string, part: RefPart): { label: string; text: string } {
  if (part === '文风')
    return {
      label: '让助手照它写这本书的文风要求',
      text: `参考资料库里《${title}》的文风档案（用 read_reference 读），结合这本书的人物和我的口味，提议改作者要求.md 里「### 文风」那一节。只学它的节奏和手法，别搬它的原句、人名和设定。`,
    }
  if (part === '结构')
    return {
      label: '让助手参考它看看大纲',
      text: `参考资料库里《${title}》的结构档案（用 read_reference 读），看看这本书的总纲和卷纲哪里能借它的开篇、节奏和章末的做法。先说你的看法，我同意了再提议改。只借结构，别搬它的情节链和桥段。`,
    }
  return {
    label: '让助手借它的思路看看设定',
    text: `参考资料库里《${title}》的设定档案（用 read_reference 读），看看这本书的设定（体系、势力、金手指）哪里能借它搭设定的思路。先说看法，我同意了再提议。只借思路，名字、具体设定和成套的人物关系一个都别照搬。`,
  }
}

interface Props {
  ref_: RefBookInfo
  part: RefPart
  onSaved(): void
  /** 有打开的书才有：把一句话放进会话输入框 */
  onAsk?(text: string): void
  /** 蒸馏这一份 / 重新蒸馏的按钮（在蒸馏时是 null） */
  action?: ReactNode
}

export function ProfileView({ ref_, part, onSaved, onAsk, action }: Props) {
  const [text, setText] = useState<string | null | undefined>(undefined)
  const [draft, setDraft] = useState<string | null>(null)
  useEffect(() => {
    void window.studio.refProfile(ref_.id, part).then(setText)
  }, [ref_.id, part, ref_.profiles[part]])

  if (text === undefined) return <div className={s.blank}>读取中…</div>
  if (text === null)
    return (
      <div className={s.emptyProfile}>
        <p>
          还没蒸馏「{part}」档案。蒸馏出来会有：{PART_HINT[part]}
        </p>
        {action}
      </div>
    )

  if (draft !== null)
    return (
      <div className={s.editor}>
        <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} className={s.editArea} />
        <div className={s.editBar}>
          <span className={s.note}>这份档案是给模型看的参考，改成你觉得对的样子就行。</span>
          <span className={s.grow} />
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
            取消
          </Button>
          <Button
            size="sm"
            onClick={async () => {
              await window.studio.saveRefProfile(ref_.id, part, draft)
              setText(draft)
              setDraft(null)
              onSaved()
            }}
          >
            保存
          </Button>
        </div>
      </div>
    )

  const a = askText(ref_.title, part)
  return (
    <div className={s.profile}>
      {part === '设定' && <NamesBox ref_={ref_} onSaved={onSaved} />}
      <div className={s.profileBar}>
        {onAsk && (
          <Button size="sm" variant="outline" onClick={() => onAsk(a.text)} title="把这句话放进会话输入框，你看过再发">
            <MessageSquareText /> {a.label}
          </Button>
        )}
        <span className={s.grow} />
        {action}
        <Button size="sm" variant="ghost" onClick={() => setDraft(text)}>
          <Pencil /> 改档案
        </Button>
      </div>
      <div className={s.profileText}>
        <Markdown text={text} />
      </div>
    </div>
  )
}

/**
 * 设定档案下面：参考书的专有名词表。只给程序查稿子用（稿子里出现会提醒，同一本书 3 个以上算红线），模型读不到。
 * 模型抽的表里可能混进「教会」「筑基」这种别的书也常用的词，作者可以删。
 */
function NamesBox({ ref_, onSaved }: { ref_: RefBookInfo; onSaved(): void }) {
  const [draft, setDraft] = useState<string | null>(null)
  if (!ref_.names.length && draft === null) return null
  if (draft !== null)
    return (
      <div className={s.names}>
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className={s.namesArea}
          placeholder="一个一个用顿号隔开"
        />
        <div className={s.editBar}>
          <span className={s.note}>用顿号或换行隔开；两个字以上的才查。</span>
          <span className={s.grow} />
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
            取消
          </Button>
          <Button
            size="sm"
            onClick={async () => {
              await window.studio.updateRef(ref_.id, { names: draft.split(/[、，,\s]+/) })
              setDraft(null)
              onSaved()
            }}
          >
            保存
          </Button>
        </div>
      </div>
    )
  return (
    <div className={s.names}>
      <div className={s.namesHead}>
        <b>专有名词 {ref_.names.length} 个</b>
        <span className={s.note}>
          只给程序查稿子用，模型读不到：稿子里出现会提醒，同一本书 3 个以上算红线。混进了普通词就删掉。
        </span>
        <span className={s.grow} />
        <Button size="sm" variant="ghost" onClick={() => setDraft(ref_.names.join('、'))}>
          <Pencil /> 改名单
        </Button>
      </div>
      <div className={s.namesList}>{ref_.names.join('、')}</div>
    </div>
  )
}
