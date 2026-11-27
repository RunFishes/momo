// 设定词提及：正文里出现设定卡的名字或别名，第一次出现处加虚下划线，悬停看卡片摘要，⌘+点击打开卡片。
// 克制：每个词每章只标第一次；可以在状态栏关掉。

import { RangeSetBuilder, StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, hoverTooltip, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { isComposing } from './composing'
import { keys } from '@/lib/platform'

export interface MentionTerm {
  /** 正文里出现的字面（名字或别名） */
  term: string
  /** 卡片名字 */
  name: string
  path: string
}

export const setMentionTerms = StateEffect.define<MentionTerm[]>()

const termsField = StateField.define<MentionTerm[]>({
  create: () => [],
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setMentionTerms)) return e.value
    return v
  },
})

const mark = (t: MentionTerm) =>
  Decoration.mark({ class: 'cm-mention', attributes: { 'data-path': t.path, 'data-name': t.name } })

/** 每个词第一次出现的位置（长词优先，避免「祝余」和「余」重叠） */
function firstHits(doc: string, terms: MentionTerm[]): { from: number; to: number; t: MentionTerm }[] {
  const hits: { from: number; to: number; t: MentionTerm }[] = []
  const seen = new Set<string>()
  for (const t of [...terms].sort((a, b) => b.term.length - a.term.length)) {
    if (seen.has(t.path)) continue
    const at = doc.indexOf(t.term)
    if (at < 0 || hits.some((h) => at < h.to && at + t.term.length > h.from)) continue
    seen.add(t.path)
    hits.push({ from: at, to: at + t.term.length, t })
  }
  return hits.sort((a, b) => a.from - b.from)
}

function build(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>()
  for (const h of firstHits(view.state.doc.toString(), view.state.field(termsField))) b.add(h.from, h.to, mark(h.t))
  return b.finish()
}

export function mentions(opts: { open(path: string): void; preview(path: string): Promise<string> }) {
  return [
    termsField,
    ViewPlugin.fromClass(
      class {
        decorations: DecorationSet
        constructor(view: EditorView) {
          this.decorations = build(view)
        }
        update(u: ViewUpdate) {
          const changed = u.transactions.some((tr) => tr.effects.some((e) => e.is(setMentionTerms)))
          if (isComposing(u.view)) this.decorations = this.decorations.map(u.changes)
          else if (u.docChanged || changed) this.decorations = build(u.view)
        }
      },
      { decorations: (v) => v.decorations },
    ),
    hoverTooltip(async (view, pos) => {
      const el = view.domAtPos(pos).node.parentElement?.closest('.cm-mention') as HTMLElement | null
      if (!el) return null
      const path = el.dataset.path!
      const text = await opts.preview(path)
      return {
        pos,
        create() {
          const dom = document.createElement('div')
          dom.className = 'cm-mention-card'
          const h = document.createElement('b')
          h.textContent = el.dataset.name ?? ''
          const p = document.createElement('div')
          p.textContent = text
          const tip = document.createElement('small')
          tip.textContent = `${keys('mod')}+点击打开卡片`
          dom.append(h, p, tip)
          return { dom }
        },
      }
    }),
    EditorView.domEventHandlers({
      mousedown(e) {
        if (!(e.metaKey || e.ctrlKey)) return false
        const el = (e.target as HTMLElement).closest('.cm-mention') as HTMLElement | null
        if (!el) return false
        e.preventDefault()
        opts.open(el.dataset.path!)
        return true
      },
    }),
    EditorView.theme({
      '.cm-mention': {
        textDecoration: 'underline dotted',
        textDecorationColor: 'color-mix(in oklch, var(--muted-foreground) 70%, transparent)',
        textUnderlineOffset: '4px',
      },
      '.cm-tooltip.cm-tooltip-hover': {
        border: '1px solid var(--border)',
        borderRadius: '8px',
        background: 'var(--popover)',
        boxShadow: '0 6px 24px rgb(0 0 0 / 0.12)',
      },
      '.cm-mention-card': {
        maxWidth: '300px',
        padding: '10px 12px',
        fontFamily: 'var(--ui-font)',
        fontSize: '13px',
        lineHeight: '1.6',
      },
      '.cm-mention-card b': { display: 'block', marginBottom: '4px' },
      '.cm-mention-card small': {
        display: 'block',
        marginTop: '6px',
        color: 'var(--muted-foreground)',
        fontSize: '11px',
      },
    }),
  ]
}
