// 「显示我的改动」：和最近一份快照比，改过的行左边画一道色条（蓝 = 改、绿 = 新加、红 = 这里删过东西）。
// 和 VS Code 显示未提交改动一个意思。base 为 null 时什么都不画。

import { RangeSetBuilder, StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { diffHunks } from '@shared/diff'
import { isComposing } from './composing'

export const setChangeBase = StateEffect.define<string | null>()

const baseField = StateField.define<string | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setChangeBase)) return e.value
    return v
  },
})

const mod = Decoration.line({ class: 'cm-chg-mod' })
const add = Decoration.line({ class: 'cm-chg-add' })
const del = Decoration.line({ class: 'cm-chg-del' })

function build(view: EditorView): DecorationSet {
  const base = view.state.field(baseField)
  const b = new RangeSetBuilder<Decoration>()
  if (base === null) return b.finish()
  const doc = view.state.doc
  const marks = new Map<number, Decoration>()
  for (const h of diffHunks(base, doc.toString())) {
    const deco = h.kind === 'insert' ? add : h.kind === 'delete' ? del : mod
    // 块两头的换行不算：新加一段时块是「\n\n新段」，不该标到上一段
    let fb = h.fromB
    let tb = h.toB
    while (fb < tb && h.bText[fb - h.fromB] === '\n') fb++
    while (tb > fb && h.bText[tb - 1 - h.fromB] === '\n') tb--
    const from = doc.lineAt(Math.min(fb, doc.length)).number
    const to = doc.lineAt(Math.min(Math.max(tb - 1, fb), doc.length)).number
    for (let n = from; n <= to; n++) if (!marks.has(n) || deco === mod) marks.set(n, deco)
  }
  for (const n of [...marks.keys()].sort((x, y) => x - y)) b.add(doc.line(n).from, doc.line(n).from, marks.get(n)!)
  return b.finish()
}

export const changeMarks = [
  baseField,
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = build(view)
      }
      update(u: ViewUpdate) {
        const baseChanged = u.transactions.some((tr) => tr.effects.some((e) => e.is(setChangeBase)))
        if (isComposing(u.view)) this.decorations = this.decorations.map(u.changes)
        else if (u.docChanged || baseChanged) this.decorations = build(u.view)
      }
    },
    { decorations: (v) => v.decorations },
  ),
  EditorView.theme({
    '.cm-chg-mod': { boxShadow: 'inset 3px 0 0 #3b82f6' },
    '.cm-chg-add': { boxShadow: 'inset 3px 0 0 #22c55e' },
    '.cm-chg-del': { boxShadow: 'inset 3px 0 0 #ef4444' },
  }),
]
