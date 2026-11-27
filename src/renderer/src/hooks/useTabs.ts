import { useCallback, useEffect, useState } from 'react'
import { closeAll, closeOthers, closeRight, closeTab, EMPTY_TABS, moveTabs, openTab, type TabsState } from '@/lib/tabs'

const keyOf = (bookId: string) => `studio.tabs.${bookId}`

function load(bookId: string | null): TabsState {
  if (!bookId) return EMPTY_TABS
  try {
    return { ...EMPTY_TABS, ...JSON.parse(localStorage.getItem(keyOf(bookId)) ?? '{}') }
  } catch {
    return EMPTY_TABS
  }
}

/** 中栏的标签页：每本书各记各的，重开应用还在。怎么变见 lib/tabs.ts */
export function useTabs(bookId: string | null) {
  // 状态带上它属于哪本书：换书那一刻旧状态还在，不能被存到新书名下（否则新书的标签会被清空）
  const [tagged, setTagged] = useState<{ book: string | null; s: TabsState }>(() => ({ book: bookId, s: load(bookId) }))
  const state = tagged.book === bookId ? tagged.s : load(bookId)
  const setState = useCallback(
    (fn: (s: TabsState) => TabsState) =>
      setTagged((t) => ({ book: bookId, s: fn(t.book === bookId ? t.s : load(bookId)) })),
    [bookId],
  )

  useEffect(() => setTagged({ book: bookId, s: load(bookId) }), [bookId])

  useEffect(() => {
    if (!bookId || tagged.book !== bookId) return
    try {
      localStorage.setItem(keyOf(bookId), JSON.stringify(tagged.s))
    } catch {
      /* 存不了就算了 */
    }
  }, [bookId, tagged])

  const open = useCallback((path: string, split = false) => setState((s) => openTab(s, path, split)), [setState])
  const close = useCallback((path: string) => setState((s) => closeTab(s, path)), [setState])
  const closeOthersOf = useCallback((path: string) => setState((s) => closeOthers(s, path)), [setState])
  const closeRightOf = useCallback((path: string) => setState((s) => closeRight(s, path)), [setState])
  const closeEverything = useCallback(() => setState(closeAll), [setState])
  const closeSplit = useCallback(() => setState((s) => ({ ...s, split: null })), [setState])
  const move = useCallback((moves: { from: string; to: string }[]) => setState((s) => moveTabs(s, moves)), [setState])
  /** 文件被删了：关掉它的标签 */
  const drop = close

  return {
    ...state,
    open,
    close,
    closeOthers: closeOthersOf,
    closeRight: closeRightOf,
    closeAll: closeEverything,
    closeSplit,
    move,
    drop,
  }
}

export type Tabs = ReturnType<typeof useTabs>
