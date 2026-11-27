import { useEffect, useLayoutEffect, useRef } from 'react'
import type { ProposalCard, UiEvent } from '@shared/types'

/** 拿最新的回调，但只订阅一次 */
function useLatest<T>(value: T) {
  const ref = useRef(value)
  useLayoutEffect(() => {
    ref.current = value
  })
  return ref
}

/** 别的窗口、主进程发来的通知（会话拉成独立窗口后，两个窗口靠它对齐）；emitUi 在本窗口发的也收得到 */
export function useUiEvent(handler: (e: UiEvent) => void) {
  const latest = useLatest(handler)
  useEffect(() => {
    const off = window.studio.onUiEvent((e) => latest.current(e))
    const local = (e: Event) => latest.current((e as CustomEvent<UiEvent>).detail)
    window.addEventListener('studio:ui', local)
    return () => {
      off()
      window.removeEventListener('studio:ui', local)
    }
  }, [latest])
}

/**
 * 发一条界面通知：本窗口和别的窗口都收得到。
 * 比如书架树上点「交给写手」：会话可能就在本窗口，也可能拉出去成了独立窗口，哪边挂着会话哪边接。
 */
export function emitUi(e: UiEvent) {
  window.dispatchEvent(new CustomEvent<UiEvent>('studio:ui', { detail: e }))
  window.studio.broadcast(e)
}

/**
 * 任何窗口里的会话：出了新提议（onProposal），或一轮回复结束（onTurnEnd，成功、出错、被停都算）。
 * 流式回复发给所有窗口，所以会话拉出去以后，主窗口照样知道该刷新提议横幅。
 */
export function useChatActivity(on: { onProposal?(card: ProposalCard): void; onTurnEnd?(): void }) {
  const latest = useLatest(on)
  useEffect(
    () =>
      window.studio.onStream((e) => {
        if (e.type === 'proposal') latest.current.onProposal?.(e.card)
        else if (e.type === 'done' || e.type === 'error') latest.current.onTurnEnd?.()
      }),
    [latest],
  )
}
