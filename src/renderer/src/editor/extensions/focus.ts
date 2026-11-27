// 专注模式：光标所在段以外的段落变淡；打字机模式：光标所在行停在屏幕中线附近（对标 iA Writer）。

import { RangeSetBuilder } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { isComposing } from './composing'

const dim = Decoration.line({ class: 'cm-dim' })

function build(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>()
  const cur = view.state.doc.lineAt(view.state.selection.main.head).number
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = view.state.doc.lineAt(pos)
      if (line.number !== cur && line.text.trim()) b.add(line.from, line.from, dim)
      pos = line.to + 1
    }
  }
  return b.finish()
}

export const focusDim = [
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = build(view)
      }
      update(u: ViewUpdate) {
        if (isComposing(u.view)) this.decorations = this.decorations.map(u.changes)
        else if (u.docChanged || u.selectionSet || u.viewportChanged) this.decorations = build(u.view)
      }
    },
    { decorations: (v) => v.decorations },
  ),
  EditorView.theme({ '.cm-dim': { opacity: '0.32', transition: 'opacity 0.2s' } }),
]

/** 打字机：光标动了就把它滚到中线；组字中不滚，免得候选框跟着跳 */
export const typewriter = EditorView.updateListener.of((u) => {
  if (!(u.docChanged || u.selectionSet) || isComposing(u.view)) return
  const head = u.state.selection.main.head
  requestAnimationFrame(() => u.view.dispatch({ effects: EditorView.scrollIntoView(head, { y: 'center' }) }))
})
