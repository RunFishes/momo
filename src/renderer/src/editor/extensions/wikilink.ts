// [[名字]] 链接：大纲、设定里写 [[祝余]]，⌘+点击跳到那张卡。正文里不用。

import { RangeSetBuilder } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { isComposing } from './composing'
import { keys } from '@/lib/platform'

const LINK = /\[\[([^[\]\n]{1,40})\]\]/g
const mark = Decoration.mark({ class: 'cm-wikilink', attributes: { title: `${keys('mod')}+点击打开` } })

function build(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>()
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.sliceDoc(from, to)
    for (const m of text.matchAll(LINK)) b.add(from + m.index!, from + m.index! + m[0].length, mark)
  }
  return b.finish()
}

export function wikilinks(open: (name: string) => void) {
  return [
    ViewPlugin.fromClass(
      class {
        decorations: DecorationSet
        constructor(view: EditorView) {
          this.decorations = build(view)
        }
        update(u: ViewUpdate) {
          if (isComposing(u.view)) this.decorations = this.decorations.map(u.changes)
          else if (u.docChanged || u.viewportChanged) this.decorations = build(u.view)
        }
      },
      { decorations: (v) => v.decorations },
    ),
    EditorView.domEventHandlers({
      mousedown(e, view) {
        if (!(e.metaKey || e.ctrlKey)) return false
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY })
        if (pos == null) return false
        const line = view.state.doc.lineAt(pos)
        for (const m of line.text.matchAll(LINK)) {
          const from = line.from + m.index!
          if (pos >= from && pos <= from + m[0].length) {
            e.preventDefault()
            open(m[1].trim())
            return true
          }
        }
        return false
      },
    }),
    EditorView.theme({
      '.cm-wikilink': {
        color: 'var(--primary)',
        textDecoration: 'underline',
        textDecorationStyle: 'dotted',
        textUnderlineOffset: '3px',
      },
    }),
  ]
}
