import { EditorView } from '@codemirror/view'

/** 写作主题：比例字体、行高 1.9、正文最多 38 个字宽居中、不显示行号 */
export const writingTheme = EditorView.theme({
  '&': { height: '100%', fontSize: 'var(--editor-font-size, 17px)', backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'var(--editor-font, var(--serif-font))',
    lineHeight: '1.9',
    padding: '32px 0 40vh',
  },
  '.cm-content': { maxWidth: '38em', margin: '0 auto', padding: '0 32px', caretColor: 'var(--foreground)' },
  '.cm-line': { padding: '0' },
  '.cm-para': { textIndent: '2em' },
  '.cm-cursor': { borderLeftWidth: '2px', borderLeftColor: 'var(--foreground)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
    backgroundColor: 'color-mix(in oklch, var(--primary) 18%, transparent) !important',
  },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in oklch, #eab308 35%, transparent)' },
  '.cm-searchMatch-selected': { backgroundColor: 'color-mix(in oklch, #f97316 45%, transparent)' },
  '.cm-panels': { backgroundColor: 'var(--card)', color: 'var(--foreground)', fontFamily: 'inherit' },
  '.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panel.cm-search': { padding: '6px 10px', fontSize: '13px' },
  '.cm-panel.cm-search input, .cm-panel.cm-search button': { fontSize: '13px' },
  '.cm-textfield': {
    border: '1px solid var(--border)',
    borderRadius: '4px',
    background: 'var(--background)',
    color: 'inherit',
  },
  '.cm-button': {
    backgroundImage: 'none',
    background: 'var(--secondary)',
    border: '1px solid var(--border)',
    borderRadius: '4px',
    color: 'inherit',
  },
})

/** 设定、大纲这类 md 文档：等宽一点、行高略紧 */
export const notesTheme = EditorView.theme({
  '&': { height: '100%', fontSize: '15px', backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.75', padding: '24px 0 30vh' },
  '.cm-content': { maxWidth: '46em', margin: '0 auto', padding: '0 28px' },
  '.cm-panels': { backgroundColor: 'var(--card)', color: 'var(--foreground)' },
  '.cm-textfield': {
    border: '1px solid var(--border)',
    borderRadius: '4px',
    background: 'var(--background)',
    color: 'inherit',
  },
  '.cm-button': {
    backgroundImage: 'none',
    background: 'var(--secondary)',
    border: '1px solid var(--border)',
    borderRadius: '4px',
    color: 'inherit',
  },
})
