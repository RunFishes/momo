import { useEffect, useRef, useState } from 'react'
import { Compartment, EditorState, Prec } from '@codemirror/state'
import { EditorView, keymap, drawSelection, highlightActiveLine } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { search, searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { markdown } from '@codemirror/lang-markdown'
import { countWords, splitFrontmatter } from '@shared/text'
import { afterIdle } from './extensions/composing'
import { paragraphIndent } from './extensions/indent'
import { notesTheme, writingTheme } from './extensions/theme'
import { zhPhrases } from './extensions/zh'
import { wikilinks } from './extensions/wikilink'
import { changeMarks, setChangeBase } from './extensions/changes'
import { focusDim, typewriter } from './extensions/focus'
import { mentions, setMentionTerms, type MentionTerm } from './extensions/mentions'
import { registerEditor, takeGoto } from './registry'
import s from './NovelEditor.module.less'

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error'

export interface EditorStats {
  chars: number
  han: number
  /** 选中部分的字数（没选就是 0） */
  selected: number
}

interface Props {
  bookId: string
  path: string
  /**
   * chapter = 正文章节：只编辑 frontmatter 以下的正文，写作主题；
   * notes = 设定/章纲：只编辑正文，frontmatter 交给上面的表单；
   * full = 整个文件当 markdown 编辑
   */
  mode: 'chapter' | 'notes' | 'full'
  /** ⌘+点击 [[名字]] */
  onLink?(name: string): void
  /** ⌘S：存盘后存一个里程碑 */
  onMilestone?(): void
  /** 「显示我的改动」的比较基准（和编辑器里的文本同一口径）；null = 不显示 */
  changeBase?: string | null
  /** 专注模式：别的段落变淡 + 打字机滚动 */
  focusMode?: boolean
  /** 正文里要标出来的设定词；空数组 = 不标 */
  mentionTerms?: MentionTerm[]
  /** 打开某个文件（设定词 ⌘+点击） */
  onOpenPath?(path: string): void
  onStats?(s: EditorStats): void
  onSaveState?(s: SaveState): void
  onToday?(n: number): void
  onPrevDoc?(): void
  onNextDoc?(): void
  onFocus?(): void
}

const SAVE_DELAY = 800

/** 设定卡摘要：定位/标签 + 正文开头一截 */
async function cardPreview(bookId: string, path: string): Promise<string> {
  try {
    const { data, body } = splitFrontmatter((await window.studio.readDoc(bookId, path)).text)
    const head = [data.role, data.kind, ...(Array.isArray(data.tags) ? data.tags : [])].filter(Boolean).join(' · ')
    const text = body
      .replace(/^#+.*$/gm, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140)
    return [head, text || '（卡片还是空的）'].filter(Boolean).join('\n')
  } catch {
    return '读不到这张卡'
  }
}

/**
 * 一个文件一个编辑器实例（key 用路径）。停手 800ms 自动保存，组字期间不存；
 * 卸载、切走、树里改名之前都会先把没存的存掉。
 */
export function NovelEditor(p: Props) {
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const focusComp = useRef(new Compartment())
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState<string | null>(null)
  const retry = useRef<(() => void) | null>(null)
  const cb = useRef(p)
  cb.current = p

  useEffect(() => {
    const { bookId, path, mode } = p
    let alive = true
    let dirty = false
    let saving: Promise<void> | null = null
    // 正文模式下，frontmatter 后面那个空行不放进编辑器，存的时候补回去
    let leading = ''

    const stats = (view: EditorView) => {
      const sel = view.state.selection.main
      const text = view.state.doc.toString()
      const { chars, han } = countWords(text)
      cb.current.onStats?.({
        chars,
        han,
        selected: sel.empty ? 0 : countWords(view.state.sliceDoc(sel.from, sel.to)).chars,
      })
    }

    const save = async () => {
      const view = viewRef.current
      if (!view || !dirty) return
      if (saving) await saving
      dirty = false
      cb.current.onSaveState?.('saving')
      const text = view.state.doc.toString()
      saving = (async () => {
        try {
          if (mode !== 'full') {
            const r = await window.studio.writeBody(bookId, path, leading + text)
            cb.current.onToday?.(r.today)
          } else await window.studio.writeDoc(bookId, path, text)
          cb.current.onSaveState?.(dirty ? 'dirty' : 'saved')
        } catch {
          dirty = true
          cb.current.onSaveState?.('error')
        }
      })()
      await saving
      saving = null
    }

    const load = async () => {
      const doc = await window.studio.readDoc(bookId, path)
      if (!alive) return null
      if (mode === 'full') return doc.text
      const body = splitFrontmatter(doc.text).body
      leading = /^\r?\n/.exec(body)?.[0] ?? ''
      return body.slice(leading.length)
    }

    let unregister = () => {}
    // 第一次打开可能失败（比如文件那时还没建好）：不能一直挂着「打开中…」，显示原因，文件出现或点重试时再开
    let failedOnce = false
    const start = () =>
      load()
        .then((text) => {
          if (text === null || !host.current || viewRef.current) return
          const state = EditorState.create({
            doc: text,
            extensions: [
              zhPhrases,
              history(),
              drawSelection(),
              EditorView.lineWrapping,
              search({ top: true }),
              highlightSelectionMatches(),
              Prec.highest(
                keymap.of([
                  // ⌥↑/⌥↓ 换章（默认是挪行，写小说用不上）
                  { key: 'Alt-ArrowUp', run: () => (cb.current.onPrevDoc?.(), true) },
                  { key: 'Alt-ArrowDown', run: () => (cb.current.onNextDoc?.(), true) },
                  { key: 'Mod-s', run: () => (void save().then(() => cb.current.onMilestone?.()), true) },
                ]),
              ),
              keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
              focusComp.current.of(cb.current.focusMode ? [focusDim, typewriter] : []),
              ...(mode === 'chapter'
                ? [
                    writingTheme,
                    paragraphIndent,
                    mentions({
                      open: (path) => cb.current.onOpenPath?.(path),
                      preview: (path) => cardPreview(bookId, path),
                    }),
                  ]
                : [notesTheme, markdown(), highlightActiveLine(), wikilinks((name) => cb.current.onLink?.(name))]),
              changeMarks,
              afterIdle(SAVE_DELAY, () => void save()),
              EditorView.updateListener.of((u) => {
                if (u.docChanged) {
                  dirty = true
                  cb.current.onSaveState?.('dirty')
                }
                if (u.docChanged || u.selectionSet) {
                  // 字数放到空闲时算，长章节打字不卡
                  const ric = window.requestIdleCallback ?? ((f: () => void) => setTimeout(f, 50))
                  ric(() => viewRef.current && stats(viewRef.current))
                }
                if (u.focusChanged && u.view.hasFocus) cb.current.onFocus?.()
              }),
            ],
          })
          const view = new EditorView({ state, parent: host.current })
          viewRef.current = view
          if (cb.current.changeBase != null) view.dispatch({ effects: setChangeBase.of(cb.current.changeBase) })
          if (mode === 'chapter' && cb.current.mentionTerms?.length)
            view.dispatch({ effects: setMentionTerms.of(cb.current.mentionTerms) })
          setLoading(false)
          setFailed(null)
          stats(view)
          cb.current.onSaveState?.('saved')
          unregister = registerEditor(`${bookId}:${path}`, save)
          goto()
        })
        .catch((e: unknown) => {
          if (!alive) return
          failedOnce = true
          setLoading(false)
          // 去掉 Electron 包的那层「Error invoking remote method …」，只留主进程说的原因
          setFailed(
            (e instanceof Error ? e.message : String(e)).replace(
              /^Error invoking remote method '[^']+': (Error: )?/,
              '',
            ),
          )
        })
    retry.current = () => {
      setFailed(null)
      setLoading(true)
      void start()
    }
    void start()

    // 文件在外面被改了：没有未存的改动就直接重读；之前没打开成功的，趁这时再开一次
    const onChanged = async (e: Event) => {
      const d = (e as CustomEvent<{ bookId: string; path: string }>).detail
      if (d.bookId !== bookId || d.path !== path) return
      const view = viewRef.current
      if (!view) {
        if (failedOnce) retry.current?.()
        return
      }
      if (dirty) return
      const text = await load()
      if (text === null || text === view.state.doc.toString()) return
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
      dirty = false
      cb.current.onSaveState?.('saved')
    }
    window.addEventListener('studio:doc-changed', onChanged)

    // 跳到某一处（投稿检查）：选中那一截，滚到中间
    const goto = () => {
      const view = viewRef.current
      const g = view && takeGoto(bookId, path)
      if (!view || !g) return
      const len = view.state.doc.length
      view.dispatch({
        selection: { anchor: Math.min(g.from, len), head: Math.min(g.to, len) },
        effects: EditorView.scrollIntoView(Math.min(g.from, len), { y: 'center' }),
      })
      view.focus()
    }
    const onGoto = (e: Event) => {
      const d = (e as CustomEvent<{ bookId: string; path: string }>).detail
      if (d.bookId === bookId && d.path === path) goto()
    }
    window.addEventListener('studio:goto', onGoto)

    return () => {
      alive = false
      window.removeEventListener('studio:doc-changed', onChanged)
      window.removeEventListener('studio:goto', onGoto)
      unregister()
      const view = viewRef.current
      void save().finally(() => view?.destroy())
      viewRef.current = null
    }
    // 一个实例只管一个文件；换文件由外面换 key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 改动基准变了（开关「显示我的改动」、存了新快照）
  useEffect(() => {
    viewRef.current?.dispatch({ effects: setChangeBase.of(p.changeBase ?? null) })
  }, [p.changeBase])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: focusComp.current.reconfigure(p.focusMode ? [focusDim, typewriter] : []) })
  }, [p.focusMode])

  useEffect(() => {
    if (p.mode === 'chapter') viewRef.current?.dispatch({ effects: setMentionTerms.of(p.mentionTerms ?? []) })
  }, [p.mentionTerms, p.mode])

  return (
    <div className={s.wrap}>
      <div ref={host} style={{ height: '100%' }} />
      {loading && <div className={s.loading}>打开中…</div>}
      {failed && (
        <div className={s.loading}>
          <span>打不开这个文件：{failed}</span>
          <button type="button" className={s.retry} onClick={() => retry.current?.()}>
            重试
          </button>
        </div>
      )}
    </div>
  )
}
