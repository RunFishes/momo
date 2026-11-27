// 段首缩进：不往文本里插全角空格，只给非空行加一个 class，用 CSS text-indent 做视觉缩进。
// 落盘的正文因此是干净的，导出投稿时再按平台补两个全角空格。

import { RangeSetBuilder } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { isComposing } from './composing'

const para = Decoration.line({ class: 'cm-para' })

function build(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>()
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = view.state.doc.lineAt(pos)
      if (line.text.trim()) b.add(line.from, line.from, para)
      pos = line.to + 1
    }
  }
  return b.finish()
}

export const paragraphIndent = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = build(view)
    }
    update(u: ViewUpdate) {
      // 组字期间只做位置映射，不重建，免得候选框跳
      if (isComposing(u.view)) this.decorations = this.decorations.map(u.changes)
      else if (u.docChanged || u.viewportChanged) this.decorations = build(u.view)
    }
  },
  { decorations: (v) => v.decorations },
)
