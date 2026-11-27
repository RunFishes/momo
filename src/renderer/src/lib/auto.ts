// 自动模式：开着时，AI（主助手、写手、记账员）的提议由程序直接替作者应用，不用一处处点接受。
//
// 存在 localStorage：所有书共用，重开应用还在；两个窗口同源，一边改了另一边收到 storage 事件跟着变。
// 真正的应用在主进程（proposals.autoApply），这里只管开关；每次发消息随 ChatRequest.auto 带过去。
import { useEffect, useState } from 'react'

const KEY = 'studio.auto'
const EVENT = 'studio:auto'

export function loadAuto(): boolean {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function setAuto(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? '1' : '0')
  } catch {
    /* 存不了就只管这一次 */
  }
  window.dispatchEvent(new CustomEvent<boolean>(EVENT, { detail: on }))
}

/** 组件里用：开着没有，和改它的函数（别的窗口改了也跟着变） */
export function useAutoMode(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(loadAuto)
  useEffect(() => {
    const local = (e: Event) => setOn((e as CustomEvent<boolean>).detail)
    const other = (e: StorageEvent) => e.key === KEY && setOn(loadAuto())
    window.addEventListener(EVENT, local)
    window.addEventListener('storage', other)
    return () => {
      window.removeEventListener(EVENT, local)
      window.removeEventListener('storage', other)
    }
  }, [])
  return [on, setAuto]
}
