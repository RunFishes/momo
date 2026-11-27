// 中栏标签页怎么变：开、关、关其他、关右侧、全关、改名后跟着改。纯函数，useTabs 和测试都用。
//
// 右半屏（⌘+点击打开的那个）算单独一块：关别的标签不动它；关的正好是它那个文件、或者全部关闭时才一起关。

export interface TabsState {
  tabs: string[]
  active: string | null
  /** ⌘+点击打开在右半屏的那个文件 */
  split: string | null
}

export const EMPTY_TABS: TabsState = { tabs: [], active: null, split: null }

export function openTab(s: TabsState, path: string, split = false): TabsState {
  if (split) return { ...s, split: s.split === path ? null : path }
  return { ...s, tabs: s.tabs.includes(path) ? s.tabs : [...s.tabs, path], active: path }
}

/** 关一个：关的是正在看的，就切到它右边那个（没有就左边） */
export function closeTab(s: TabsState, path: string): TabsState {
  if (s.split === path && !s.tabs.includes(path)) return { ...s, split: null }
  const i = s.tabs.indexOf(path)
  const tabs = s.tabs.filter((t) => t !== path)
  const active = s.active === path ? (tabs[Math.min(i, tabs.length - 1)] ?? null) : s.active
  return { ...s, tabs, active, split: s.split === path ? null : s.split }
}

/** 只留这一个，并切到它 */
export function closeOthers(s: TabsState, keep: string): TabsState {
  if (!s.tabs.includes(keep)) return s
  return { ...s, tabs: [keep], active: keep }
}

/** 关掉它右边的；正在看的被关了就切到它 */
export function closeRight(s: TabsState, path: string): TabsState {
  const i = s.tabs.indexOf(path)
  if (i < 0) return s
  const tabs = s.tabs.slice(0, i + 1)
  return { ...s, tabs, active: s.active && tabs.includes(s.active) ? s.active : path }
}

/** 全部关闭，右半屏也关 */
export const closeAll = (): TabsState => EMPTY_TABS

/** 改名、排序后路径变了 */
export function moveTabs(s: TabsState, moves: { from: string; to: string }[]): TabsState {
  const map = new Map(moves.map((m) => [m.from, m.to]))
  const re = (p: string | null) => (p && map.get(p)) ?? p
  return { tabs: s.tabs.map((t) => re(t)!), active: re(s.active), split: re(s.split) }
}
