// 思考深浅：输入框底下「思考」选的那个值（如 high；空 = 默认，不另外指定）。
//
// 跟自动模式一样存在 localStorage：所有书共用，重开应用还在；两个窗口同源，一边改了另一边收到 storage 事件跟着变。
// 这家服务商没列这个值时按「默认」算（Chat 里对一下）；每次发消息随 ChatRequest.thinking 带过去。
import { useEffect, useState } from 'react'

const KEY = 'studio.thinking'
const EVENT = 'studio:thinking'

export function loadThinking(): string {
  try {
    return localStorage.getItem(KEY) ?? ''
  } catch {
    return ''
  }
}

export function setThinking(value: string) {
  try {
    localStorage.setItem(KEY, value)
  } catch {
    /* 存不了就只管这一次 */
  }
  window.dispatchEvent(new CustomEvent<string>(EVENT, { detail: value }))
}

/** 组件里用：选的值和改它的函数（别的窗口改了也跟着变） */
export function useThinking(): [string, (value: string) => void] {
  const [value, setValue] = useState(loadThinking)
  useEffect(() => {
    const local = (e: Event) => setValue((e as CustomEvent<string>).detail)
    const other = (e: StorageEvent) => e.key === KEY && setValue(loadThinking())
    window.addEventListener(EVENT, local)
    window.addEventListener('storage', other)
    return () => {
      window.removeEventListener(EVENT, local)
      window.removeEventListener('storage', other)
    }
  }, [])
  return [value, setThinking]
}
