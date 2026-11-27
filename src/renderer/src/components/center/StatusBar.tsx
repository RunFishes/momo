import type { EditorStats, SaveState } from '@/editor/NovelEditor'
import { cn } from '@/lib/utils'
import { useZoom } from '@/hooks/useZoom'
import s from './StatusBar.module.less'
import { keys } from '@/lib/platform'

interface Props {
  showMentions: boolean
  onToggleMentions(): void
  showChanges: boolean
  onToggleChanges(): void
  onToggleHistory(): void
  stats: EditorStats | null
  save: SaveState | null
  today: number
  goal?: number
  maxChars?: number
  isChapter: boolean
}

const SAVE_TEXT: Record<SaveState, string> = {
  saved: '已存',
  dirty: '未存',
  saving: '保存中…',
  error: '保存失败，会自动重试',
}

/** 安静的状态栏：默认只有字数、今日、保存状态；悬停才展开汉字数和进度条 */
export function StatusBar({
  stats,
  save,
  today,
  goal,
  maxChars,
  isChapter,
  showChanges,
  onToggleChanges,
  onToggleHistory,
  showMentions,
  onToggleMentions,
}: Props) {
  const zoom = useZoom()
  const over = isChapter && !!maxChars && !!stats && stats.chars > maxChars
  return (
    <div className={cn(s.bar, 'statusbar')}>
      {stats && (
        <span className={cn(over && s.over)} title={over ? `超过单章上限 ${maxChars}` : '含标点、不含空白'}>
          {stats.chars.toLocaleString()} 字<span className={s.extra}> · 汉字 {stats.han.toLocaleString()}</span>
        </span>
      )}
      {stats && stats.selected > 0 && <span>选中 {stats.selected}</span>}
      <span className={s.grow} />
      {isChapter && (
        <span className={s.goal}>
          今日 {today.toLocaleString()}
          {goal ? (
            <>
              /{goal.toLocaleString()}
              <span className={cn(s.track, s.extra)}>
                <i style={{ width: `${Math.min(100, (today / goal) * 100)}%` }} />
              </span>
            </>
          ) : null}
        </span>
      )}
      {stats && (
        <>
          {isChapter && (
            <button
              className={cn(s.btn, showMentions && s.on)}
              onClick={onToggleMentions}
              title="正文里第一次出现的设定词加虚线，悬停看卡片"
            >
              设定词
            </button>
          )}
          <button
            className={cn(s.btn, showChanges && s.on)}
            onClick={onToggleChanges}
            title="和最近一份快照比，改过的行左边标色条"
          >
            我的改动
          </button>
          <button className={s.btn} onClick={onToggleHistory} title={`版本历史（${keys('mod+shift+h')}）`}>
            历史
          </button>
        </>
      )}
      {save && (
        <span className={s.save} data-s={save}>
          {SAVE_TEXT[save]}
        </span>
      )}
      <span className={s.zoom}>
        <button className={s.btn} onClick={() => void window.studio.stepZoom(-1)} title={`缩小（${keys('mod+-')}）`}>
          −
        </button>
        <button className={s.btn} onClick={() => void window.studio.setZoom(1)} title={`恢复 100%（${keys('mod+0')}）`}>
          {Math.round(zoom * 100)}%
        </button>
        <button className={s.btn} onClick={() => void window.studio.stepZoom(1)} title={`放大（${keys('mod+=')}）`}>
          +
        </button>
      </span>
    </div>
  )
}
