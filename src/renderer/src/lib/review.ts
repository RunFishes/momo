// 写完审稿：开着时，写手每交一稿，审稿员接着审这一稿（只查逻辑）；连着写碰到硬伤停在那章。
//
// 跟自动模式一样存在 localStorage：所有书共用，重开应用还在；两个窗口同源，一边改了另一边收到 storage 事件跟着变。
// 默认开着（作者要的）：没存过就是开。每次发消息随 ChatRequest.review 带过去。
import { useEffect, useState } from 'react'

const KEY = 'studio.review'
const EVENT = 'studio:review'

export function loadReview(): boolean {
  try {
    return localStorage.getItem(KEY) !== '0'
  } catch {
    return true
  }
}

export function setReview(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? '1' : '0')
  } catch {
    /* 存不了就只管这一次 */
  }
  window.dispatchEvent(new CustomEvent<boolean>(EVENT, { detail: on }))
}

/** 组件里用：开着没有，和改它的函数（别的窗口改了也跟着变） */
export function useReviewMode(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(loadReview)
  useEffect(() => {
    const local = (e: Event) => setOn((e as CustomEvent<boolean>).detail)
    const other = (e: StorageEvent) => e.key === KEY && setOn(loadReview())
    window.addEventListener(EVENT, local)
    window.addEventListener('storage', other)
    return () => {
      window.removeEventListener(EVENT, local)
      window.removeEventListener('storage', other)
    }
  }, [])
  return [on, setReview]
}
