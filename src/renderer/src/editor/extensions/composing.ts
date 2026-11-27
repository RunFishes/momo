// 输入法护栏：中文输入法组字（还在选候选词）时，装饰重算、自动保存、字数这类副作用一律往后推，
// 等 compositionend 再补一次。所有扩展都应该用这里的工具，而不是自己判断。

import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'

export const isComposing = (view: EditorView) => view.composing || view.compositionStarted

/**
 * 「停手后」回调：文档变了、且不在组字，debounce 一段时间后调 fn。
 * 组字结束时也会触发一次（组字期间的改动这时才算数）。
 */
export function afterIdle(ms: number, fn: (view: EditorView) => void) {
  return ViewPlugin.fromClass(
    class {
      timer: ReturnType<typeof setTimeout> | null = null
      constructor(readonly view: EditorView) {}
      schedule() {
        if (this.timer) clearTimeout(this.timer)
        this.timer = setTimeout(() => {
          this.timer = null
          if (isComposing(this.view)) return this.schedule()
          fn(this.view)
        }, ms)
      }
      update(u: ViewUpdate) {
        if (u.docChanged) this.schedule()
      }
      destroy() {
        if (this.timer) clearTimeout(this.timer)
      }
    },
    {
      eventHandlers: {
        compositionend() {
          this.schedule()
        },
      },
    },
  )
}
