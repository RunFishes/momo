// 外观：跟随系统 / 浅色 / 深色 / 纸张。没选过就是深色。
//
// 存在 localStorage：启动时同步读，第一帧就是对的颜色，不闪；两个窗口同源，一边改了另一边收到 storage 事件跟着变。
// 同时告诉主进程设 nativeTheme（纸张算浅色），滚动条、系统弹窗、右键菜单也跟着变；
// 设成浅色 / 深色以后，页面里的 prefers-color-scheme 也跟着 nativeTheme 走。
import { useEffect, useState } from 'react'

export type ThemeChoice = 'system' | 'light' | 'dark' | 'paper'

export const THEMES: { id: ThemeChoice; name: string; hint?: string }[] = [
  { id: 'system', name: '跟随系统', hint: '系统是深色就深色' },
  { id: 'light', name: '浅色' },
  { id: 'dark', name: '深色' },
  { id: 'paper', name: '纸张', hint: '米黄底、深灰字，久写不累眼' },
]

const KEY = 'studio.theme'
const EVENT = 'studio:theme'
const media = window.matchMedia('(prefers-color-scheme: dark)')
/** 没选过（或者存着的值认不得）时用哪个 */
const DEFAULT: ThemeChoice = 'dark'

export function loadTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY)
    return THEMES.some((t) => t.id === v) ? (v as ThemeChoice) : DEFAULT
  } catch {
    return DEFAULT
  }
}

function apply(choice: ThemeChoice) {
  const dark = choice === 'dark' || (choice === 'system' && media.matches)
  const root = document.documentElement
  root.classList.toggle('dark', dark)
  root.classList.toggle('paper', choice === 'paper')
  root.style.colorScheme = dark ? 'dark' : 'light'
}

const native = (choice: ThemeChoice) => void window.studio.setNativeTheme(choice === 'paper' ? 'light' : choice)

export function setTheme(choice: ThemeChoice) {
  try {
    localStorage.setItem(KEY, choice)
  } catch {
    /* 存不了就只管这一次 */
  }
  apply(choice)
  native(choice)
  window.dispatchEvent(new CustomEvent<ThemeChoice>(EVENT, { detail: choice }))
}

/** 启动时调一次：马上按存着的上色，再跟着系统深浅色和别的窗口变 */
export function watchTheme() {
  const now = loadTheme()
  apply(now)
  native(now)
  media.addEventListener('change', () => apply(loadTheme()))
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY) return
    apply(loadTheme())
    window.dispatchEvent(new CustomEvent<ThemeChoice>(EVENT, { detail: loadTheme() }))
  })
}

/** 组件里用：现在选的是哪个，和改它的函数 */
export function useTheme(): [ThemeChoice, (t: ThemeChoice) => void] {
  const [choice, setChoice] = useState(loadTheme)
  useEffect(() => {
    const on = (e: Event) => setChoice((e as CustomEvent<ThemeChoice>).detail)
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [])
  return [choice, setTheme]
}
